import { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, View } from 'react-native';

import type { DeviceSummary } from '@socio/shared/device-sign-in';

import { useSay } from '../i18n/use-t';
import type { Words } from '../i18n/words';
import { useWorkspaceScope } from '../live';
import { useNativeBar } from '../navigation/native-bar';
import type { AuthedFetch } from '../net/authed-fetch';
import { endDevice, readDevices } from '../net/devices';
import { AbortedError } from '../net/errors';
import { signOut, signOutEverywhere, unsentItems } from '../platform/sign-out';
import {
    actionButton,
    type DeviceRow,
    deviceRows,
    DEVICES_PAGE,
    type Ending,
    endedLine,
    endQuestion,
    SESSIONS,
} from '../shell/devices';
import { Banner, Button, RowSeparator, Screen, separatorInset, Text } from '../ui';

import { useRouteSheet } from './route-sheet';
import { PageIntro, Section } from './shell-parts';

// Settings → My devices (the web's Settings → Account, DevicesCard.tsx and Sign out everywhere):
// the person's devices with the app, this phone first and marked, each with its line (platform,
// how it signed in, last seen, since; src/shell/devices.ts). A signed-in device has Sign out and
// Sign out and erase (`DELETE /api/auth/devices/:id`, `?erase=1`); this phone only Sign out, which
// is the app's own sign-out (src/platform/sign-out.ts: the logout, the wipe, the signing-out
// screen). Sign out everywhere ends every session (`POST /api/auth/revoke-sessions`), then signs
// this phone out the same way, as one run that outlives the page once confirmed
// (src/data/sign-out-everywhere.ts). Every one asks first in a native sheet (Cancel, then the
// destructive action), with the unsent items this phone would lose. Failures are worded by the
// web's keys, never the server's text. The list is read as the page opens and after each change.

/** What the confirm sheet holds: the ending, and this phone's unsent count it says. */
interface Asking {
    readonly ending: Ending;
    readonly unsent: number | null;
}

type ListState =
    | { readonly kind: 'loading' }
    | { readonly kind: 'ready'; readonly devices: readonly DeviceSummary[] }
    | { readonly kind: 'failed' };

/** The list's next state, or null once `signal` stopped it. */
async function readList(fetch: AuthedFetch, signal: AbortSignal): Promise<ListState | null> {
    try {
        const read = await readDevices(fetch, signal);
        if (signal.aborted) {
            return null;
        }
        return read.kind === 'devices' ? { kind: 'ready', devices: read.devices } : { kind: 'failed' };
    } catch (error) {
        return error instanceof AbortedError || signal.aborted ? null : { kind: 'failed' };
    }
}

/**
 * Signs another device out, or out and erases it: whether the server took it, or null once `signal`
 * stopped it (the screen went), so a late answer changes nothing. Never rejects.
 */
async function endNow(
    fetch: AuthedFetch,
    ending: Extract<Ending, { kind: 'device' }>,
    signal: AbortSignal,
): Promise<boolean | null> {
    try {
        const done = await endDevice(fetch, ending.id, ending.erase, signal);
        return signal.aborted ? null : done.ok;
    } catch (error) {
        return error instanceof AbortedError || signal.aborted ? null : false;
    }
}

export function DevicesScreen() {
    const say = useSay();
    const scope = useWorkspaceScope();
    const workspaceId = scope.workspace.id;
    useNativeBar({ title: say(DEVICES_PAGE.title) });
    const [list, setList] = useState<ListState>({ kind: 'loading' });
    const [asking, setAsking] = useState<Asking | null>(null);
    const [busy, setBusy] = useState(false);
    const [problem, setProblem] = useState<Words | null>(null);
    const alive = useRef(new AbortController());
    const acting = useRef(false);

    const load = async (signal: AbortSignal) => {
        const next = await readList(scope.fetch, signal);
        if (next !== null) {
            setList(next);
        }
    };

    useEffect(() => {
        const controller = new AbortController();
        alive.current = controller;
        void readList(scope.fetch, controller.signal).then((next) => {
            if (next !== null) {
                setList(next);
            }
        });
        return () => controller.abort();
    }, [scope]);

    const ask = async (ending: Ending) => {
        setProblem(null);
        // Only this phone's own sign-out loses what it holds.
        const unsent = ending.kind === 'device' ? 0 : await unsentItems(workspaceId);
        setAsking({ ending, unsent });
    };

    const confirm = async (ending: Ending) => {
        setAsking(null);
        // One action at a time: a second tap on the sheet's button, or a late answer, does nothing more.
        if (acting.current) {
            return;
        }
        acting.current = true;
        const signal = alive.current.signal;
        if (ending.kind === 'this-device') {
            // The app's own sign-out, as the account sheet's: the signing-out screen takes over.
            await signOut(workspaceId);
            acting.current = false;
            return;
        }
        setBusy(true);
        if (ending.kind === 'everywhere') {
            // Outlives this screen (src/platform/sign-out.ts): once the server took it, this phone signs
            // out whatever became of the page; here only a refusal or no answer is said.
            const outcome = await signOutEverywhere(workspaceId);
            if (outcome !== 'signed-out' && !signal.aborted) {
                setProblem(SESSIONS.failed);
            }
        } else {
            const done = await endNow(scope.fetch, ending, signal);
            if (done === true) {
                AccessibilityInfo.announceForAccessibility(say(endedLine(ending.label, ending.erase)));
            } else if (done === false) {
                setProblem(DEVICES_PAGE.signOutFailed);
            }
            if (done !== null) {
                await load(signal);
            }
        }
        acting.current = false;
        if (!signal.aborted) {
            setBusy(false);
        }
    };

    const question = asking === null ? null : endQuestion(asking.ending, asking.unsent);
    useRouteSheet(
        asking === null || question === null
            ? null
            : {
                  testID: question.testID,
                  title: say(question.title),
                  body: (
                      <ConfirmBody
                          body={say(question.body)}
                          confirm={say(question.confirm)}
                          cancel={say(question.cancel)}
                          onConfirm={() => void confirm(asking.ending)}
                          onCancel={() => setAsking(null)}
                          testID={question.testID}
                      />
                  ),
              },
        () => setAsking(null),
    );

    const rows = list.kind === 'ready' ? deviceRows(list.devices, Date.now()) : [];
    return (
        <Screen testID="devices-screen" edges={['right', 'bottom', 'left']} grouped>
            <PageIntro subtitle={say(DEVICES_PAGE.intro)} subtitleLines={0} testID="devices-intro" />
            {problem === null ? null : (
                <View className="px-4 pb-2">
                    <Banner tone="error" testID="devices-problem">
                        {say(problem)}
                    </Banner>
                </View>
            )}
            <Section title={say(DEVICES_PAGE.list)} testID="devices-list">
                {list.kind === 'loading' ? null : list.kind === 'failed' ? (
                    <View className="gap-2 p-3">
                        <Text variant="footnote" tone="muted" testID="devices-load-failed">
                            {say(DEVICES_PAGE.loadFailed)}
                        </Text>
                        <Button
                            variant="secondary"
                            label={say(DEVICES_PAGE.tryAgain)}
                            onPress={() => void load(alive.current.signal)}
                            testID="devices-try-again"
                        />
                    </View>
                ) : rows.length === 0 ? (
                    <View className="p-3">
                        <Text variant="footnote" tone="muted" testID="devices-empty">
                            {say(DEVICES_PAGE.empty)}
                        </Text>
                    </View>
                ) : (
                    rows.map((row, index) => (
                        <DeviceRowView
                            key={row.id}
                            row={row}
                            first={index === 0}
                            disabled={busy}
                            onAction={(action) =>
                                void ask(
                                    row.current
                                        ? { kind: 'this-device', label: row.label }
                                        : { kind: 'device', id: row.id, label: row.label, erase: action === 'erase' },
                                )
                            }
                        />
                    ))
                )}
            </Section>
            <Section title={say(SESSIONS.title)} testID="devices-sessions" footer={say(SESSIONS.description)}>
                <View className="p-3">
                    <Button
                        variant="destructive"
                        label={say(SESSIONS.button)}
                        onPress={() => void ask({ kind: 'everywhere' })}
                        disabled={busy}
                        testID="devices-sign-out-everywhere"
                    />
                </View>
            </Section>
        </Screen>
    );
}

function DeviceRowView({
    row,
    first,
    disabled,
    onAction,
}: {
    row: DeviceRow;
    first: boolean;
    disabled: boolean;
    onAction: (action: 'sign-out' | 'erase') => void;
}) {
    const say = useSay();
    const details = row.details.map((part) => say(part)).join(' · ');
    const name = row.current ? `${row.label} ${say(DEVICES_PAGE.current)}` : row.label;
    return (
        <View className="gap-2 p-3" testID={row.testID}>
            {first ? null : <RowSeparator inset={separatorInset(0)} />}
            <View accessible accessibilityLabel={`${name}, ${details}`} className="gap-0.5">
                <Text testID={`${row.testID}-name`}>{name}</Text>
                <Text variant="footnote" tone="muted" testID={`${row.testID}-details`}>
                    {details}
                </Text>
            </View>
            {row.actions.length === 0 ? null : (
                <View className="flex-row flex-wrap gap-2">
                    {row.actions.map((action) => {
                        const button = actionButton(action, row.label);
                        return (
                            <Button
                                key={action}
                                variant="secondary"
                                label={say(button.label)}
                                accessibilityHint={say(button.a11y)}
                                onPress={() => onAction(action)}
                                disabled={disabled}
                                testID={`${row.testID}-${action}`}
                            />
                        );
                    })}
                </View>
            )}
        </View>
    );
}

/** The confirm sheet's body: what happens, then the destructive action and Cancel. */
export function ConfirmBody(props: {
    body: string;
    confirm: string;
    cancel: string;
    onConfirm: () => void;
    onCancel: () => void;
    testID: string;
}) {
    return (
        <View className="gap-3">
            <Text testID={`${props.testID}-body`}>{props.body}</Text>
            <Button
                variant="destructive"
                label={props.confirm}
                onPress={props.onConfirm}
                testID={`${props.testID}-confirm`}
            />
            <Button
                variant="secondary"
                label={props.cancel}
                onPress={props.onCancel}
                testID={`${props.testID}-cancel`}
            />
        </View>
    );
}
