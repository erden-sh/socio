import { type ReactNode, useEffect, useState } from 'react';
import { View } from 'react-native';

import MASCOT from '../../assets/icon-512.png';
import { useSay } from '../i18n/use-t';
import { APP_LOCK_OS, appLock, useAppLockState } from '../platform/app-lock';
import { APP_LOCK_COPY, type AppLockState, type AppLockWorkspace, unmetCopy } from '../shell/app-lock';
import { type RemoveWorkspaceQuestion, removeRowLabel } from '../shell/workspaces';
import { Button, Screen, SquircleImage, Text } from '../ui';
import { announce } from '../ui/announce';

import { CoverLayer } from './cover-layer';
import { removeWorkspace, removeWorkspaceAsk } from './remove-workspace';

// The app lock's cover (src/shell/app-lock.ts), over everything in src/app.tsx:
// the workspace, Add workspace, signing out and the notices. Not the session's
// lock screen (lock.tsx, an Ended or Expired copy): this one signs nothing
// out. The screens stay mounted underneath and take no touch or screen
// reader's focus (cover-layer.tsx, a FullWindowOverlay on iOS).
// - covered (in the background with the lock on): the mascot alone, which the
//   app switcher's picture shows;
// - locked: the mascot, "Socio is locked" and Unlock. It asks by itself once
//   as it appears (each lock is a new `episode`, so a new screen), Unlock asks
//   again, and a cancel or a failure says so and stays;
// - unmet: a workspace requires the lock and the phone has nothing to unlock
//   with: what to do (set a passcode, then Check again), and each requiring
//   workspace's Remove from this device, which asks first, within the cover
//   (RemoveAsk): the cover hides the system's dialogs while it is closed
//   (platform/cover-dialogs.ts, socio-179), so nothing it shows is an Alert,
//   a Modal or a date picker.

/**
 * The lock's cover over `children`, only while `launched`: a launch that failed shows nothing of a
 * workspace, and its Try again must stay in reach (the lock is disposed with it too).
 */
export function AppLockLayer({ children, launched }: { children: ReactNode; launched: boolean }) {
    const state = useAppLockState();
    return (
        <CoverLayer closed={launched && state.kind !== 'open'} cover={<AppLockCover state={state} />} testID="app-lock">
            {children}
        </CoverLayer>
    );
}

export function AppLockCover({ state }: { state: AppLockState }) {
    switch (state.kind) {
        case 'locked':
            return <AppLockScreen key={state.episode} asking={state.asking} failed={state.failed} />;
        case 'unmet':
            return <AppLockUnmet workspaces={state.workspaces} />;
        case 'covered':
            return (
                <Screen testID="app-lock-covered" centered>
                    <Mascot />
                </Screen>
            );
        case 'open':
            return null;
    }
}

/** The bundled mascot, hidden from screen readers: the heading names the screen. */
function Mascot() {
    return (
        <View className="items-center" importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
            <SquircleImage size={96} source={MASCOT} testID="app-lock-mascot" />
        </View>
    );
}

export function AppLockScreen({ asking, failed }: { asking: boolean; failed: boolean }) {
    const say = useSay();
    const prompt = say(APP_LOCK_COPY.prompt);
    useEffect(() => {
        appLock.appeared(prompt);
    }, [prompt]);
    return (
        <Screen testID="app-lock-screen" centered>
            <Mascot />
            <Text accessibilityRole="header" variant="heading" className="text-center">
                {say(APP_LOCK_COPY.title)}
            </Text>
            {failed ? (
                <Text variant="subheadline" tone="muted" className="text-center" testID="app-lock-failed">
                    {say(APP_LOCK_COPY.failed)}
                </Text>
            ) : null}
            <Button
                label={say(APP_LOCK_COPY.unlock)}
                icon="lock-keyhole"
                busy={asking}
                onPress={() => void appLock.unlock(prompt)}
                testID="app-lock-unlock"
            />
        </Screen>
    );
}

export function AppLockUnmet({ workspaces }: { workspaces: readonly AppLockWorkspace[] }) {
    const say = useSay();
    const copy = unmetCopy(APP_LOCK_OS, workspaces);
    return (
        <Screen testID="app-lock-unmet" scroll>
            <Mascot />
            <Text accessibilityRole="header" variant="heading">
                {say(copy.title)}
            </Text>
            <Text testID="app-lock-unmet-body">{say(copy.body)}</Text>
            <Button
                label={say(copy.check)}
                icon="refresh-cw"
                onPress={() => void appLock.refresh()}
                testID="app-lock-check-again"
            />
            {workspaces.map((workspace) => (
                <RemoveRow key={workspace.id} workspace={workspace} />
            ))}
        </Screen>
    );
}

/**
 * A requiring workspace's Remove from this device: the button, then, in its place, the question
 * Settings and the drawer ask in an alert (its title, what goes, Cancel and the destructive Remove),
 * said to the screen reader as it shows. Remove signs out of the workspace and reads the lock again.
 */
function RemoveRow({ workspace }: { workspace: AppLockWorkspace }) {
    const say = useSay();
    const [question, setQuestion] = useState<RemoveWorkspaceQuestion | null>(null);
    const [busy, setBusy] = useState(false);
    const id = `app-lock-remove-${workspace.id}`;
    const ask = () => {
        setBusy(true);
        removeWorkspaceAsk(workspace.id, workspace.name)
            .then(
                (asked) => {
                    setQuestion(asked);
                    announce(`${say(asked.title)} ${say(asked.message)}`, { cover: true });
                },
                (error: unknown) => console.warn('[app-lock] the removal question was not read', error),
            )
            .finally(() => setBusy(false));
    };
    const remove = () => {
        setBusy(true);
        removeWorkspace(workspace.id)
            .then(
                () => appLock.refresh(),
                (error: unknown) => console.warn('[app-lock] not removed', error),
            )
            .finally(() => {
                setBusy(false);
                setQuestion(null);
            });
    };
    if (question === null) {
        return (
            <Button
                variant="destructive"
                icon="log-out"
                label={say(removeRowLabel(workspace.name))}
                busy={busy}
                onPress={ask}
                testID={id}
            />
        );
    }
    return (
        <View className="gap-3" testID={`${id}-ask`}>
            <Text accessibilityRole="header" variant="headline">
                {say(question.title)}
            </Text>
            <Text>{say(question.message)}</Text>
            <Button
                variant="secondary"
                label={say(question.cancel)}
                disabled={busy}
                onPress={() => setQuestion(null)}
                testID={`${id}-cancel`}
            />
            <Button
                variant="destructive"
                label={say(question.confirm)}
                busy={busy}
                onPress={remove}
                testID={`${id}-confirm`}
            />
        </View>
    );
}
