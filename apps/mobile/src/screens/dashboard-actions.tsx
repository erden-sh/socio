import { useNavigation } from '@react-navigation/native';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { View } from 'react-native';

import type { DashboardSummary } from '@socio/shared/dashboards/api';
import type { DashboardCheckResult } from '@socio/shared/dashboards/evaluate';
import type { Space } from '@socio/shared/types';

import { ACTIONS, saidMenu } from '../chat/long-press';
import { useSay } from '../i18n/use-t';
import { type Words, webDashboards } from '../i18n/words';
import { useCollections, useLiveQuery } from '../live';
import type { BarButton } from '../navigation/native-bar';
import { approvalFeedback } from '../platform/approval-feedback';
import {
    COUNTING,
    DASHBOARD_CHANGED,
    DASHBOARD_DONE,
    DASHBOARD_MENU,
    dashboardActionError,
    dashboardMenu,
    dashboardQuestion,
    dashboardSpace,
    editedSpaces,
    menuAction,
    PUBLISH,
    shareLines,
} from '../shell/dashboard-actions';
import { checkLine } from '../shell/dashboards';
import { MENU_TAKES_TAP } from '../shell/native-menu';
import { spacesQuery } from '../shell/queries';
import { type DashboardReader, type DashboardReadState, mayAct } from '../sync/dashboard-reader';
import type { DashboardAction } from '../sync/dashboard-source';
import { Banner, Button, Text } from '../ui';
import { useAnnouncement } from '../ui/use-announcement';

import { UndoToast, useActionMenu } from './action-menu';
import { Choices } from './choices';
import { Card, CheckRow } from './dashboard-blocks';
import { useRouteSheet } from './route-sheet';

// What a person may do to the dashboard on the screen: Publish on a draft, and
// Return to draft, Unshare and Share to a Space in the bar's ⋯, each only when
// the server says they may. Each reads the dashboard again and counts who sees
// it (`ask`), confirms in the system's own dialog, then goes (`act`). Share
// picks its Space in a sheet, which says who gains access and confirms. Online only: with no
// answer a toast says so, and nothing waits to be sent. The checks that stop a
// publish or a share are listed with their figures until the next try or a newer version.

/** A target is at least 48 pt tall; the button draws 44. */
const TOUCH = { top: 2, bottom: 2 };

interface Failing {
    readonly action: DashboardAction;
    readonly version: number;
    readonly checks: readonly DashboardCheckResult[];
}

export function useDashboardActions(
    reader: DashboardReader | null,
    state: DashboardReadState,
): {
    /** The bar's ⋯; none when it would hold nothing. */
    readonly menu: BarButton | null;
    /** Publish, and the checks that stopped it or a share. */
    readonly publish: ReactNode;
    readonly toast: ReactNode;
} {
    const say = useSay();
    const navigation = useNavigation();
    const confirm = useActionMenu();
    const { data: spaces } = useLiveQuery({ query: spacesQuery(useCollections()) });
    const [busy, setBusy] = useState<DashboardAction | null>(null);
    const [toast, setToast] = useState<Words | null>(null);
    /** The dashboard whose Space is being picked. */
    const [sharing, setSharing] = useState<DashboardSummary | null>(null);
    const [failing, setFailing] = useState<Failing | null>(null);
    const live = useRef(true);
    useEffect(() => {
        live.current = true;
        return () => {
            live.current = false;
        };
    }, []);
    const dashboard = state.dashboard?.dashboard ?? null;
    const edited = editedSpaces(spaces);

    const failed = (line: Words | null) => {
        approvalFeedback('error');
        setToast(line);
        setBusy(null);
    };
    const go = async (action: DashboardAction, version: number, to?: Space) => {
        // The question stayed up while the screen went to another dashboard, or closed.
        if (!live.current) {
            return;
        }
        setBusy(action);
        const outcome = await reader!.act(action, version, to?.id);
        if (!live.current) {
            return;
        }
        if (outcome.status === 'done') {
            approvalFeedback('success');
            setToast(
                action === 'share' ? webDashboards('share.shared', { space: to?.name ?? '' }) : DASHBOARD_DONE[action],
            );
            setBusy(null);
        } else if (outcome.error.checks.length > 0) {
            setFailing({ action, version, checks: outcome.error.checks });
            failed(null);
        } else {
            // One the person can't see now says so in the figures' place.
            failed(reader!.state().refused === null ? dashboardActionError(outcome.error) : null);
        }
    };
    const start = async (action: DashboardAction) => {
        if (reader === null || busy !== null) {
            return;
        }
        setBusy(action);
        setFailing(null);
        setToast(action === 'publish' || action === 'share' ? null : COUNTING);
        const asked = await reader.ask(action);
        if (!live.current) {
            return;
        }
        if (asked.status === 'failed') {
            failed(reader.state().refused === null ? dashboardActionError(asked.error) : null);
            return;
        }
        if (asked.status === 'changed') {
            failed(DASHBOARD_CHANGED);
            return;
        }
        setToast(null);
        setBusy(null);
        // Another screen is over this one: nothing is asked out of place.
        if (!navigation.isFocused()) {
            return;
        }
        if (action === 'share') {
            setSharing(asked.dashboard);
            return;
        }
        const question = dashboardQuestion(action, asked.dashboard, dashboardSpace(asked.dashboard, spaces), asked);
        confirm.open({
            title: say(question.title),
            message: question.message.map(say).join(' '),
            actions: [{ name: action, label: say(question.confirm) }],
            onAction: () => void go(action, asked.dashboard.version),
        });
    };

    const items =
        dashboard === null ? [] : dashboardMenu(dashboard, dashboardSpace(dashboard, spaces), edited.length > 0);
    const publishes = dashboard !== null && !state.unreadable && mayAct(dashboard, 'publish');
    const checks = dashboard !== null && failing?.version === dashboard.version ? failing.checks : [];
    useRouteSheet(
        sharing === null
            ? null
            : {
                  testID: 'dashboard-share',
                  title: say(webDashboards('share.title')),
                  tall: true,
                  body: (
                      <ShareSheet
                          spaces={edited}
                          draft={sharing.status === 'draft'}
                          gain={(spaceId) => reader?.gain(spaceId) ?? Promise.resolve(null)}
                          onCancel={() => setSharing(null)}
                          onShare={(to) => {
                              setSharing(null);
                              void go('share', sharing.version, to);
                          }}
                      />
                  ),
              },
        () => setSharing(null),
    );
    return {
        menu:
            items.length === 0
                ? null
                : {
                      id: 'dashboard-menu',
                      label: say(DASHBOARD_MENU),
                      symbol: 'ellipsis',
                      icon: 'ellipsis',
                      iconOnly: true,
                      disabled: busy !== null,
                      onPress: MENU_TAKES_TAP,
                      menu: {
                          actions: saidMenu(items, say),
                          onAction: (name) => {
                              const action = menuAction(name);
                              if (action !== null) {
                                  void start(action);
                              }
                          },
                      },
                  },
        publish:
            !publishes && checks.length === 0 ? null : (
                <View className="gap-3">
                    {publishes ? (
                        <Button
                            label={say(PUBLISH)}
                            busy={busy === 'publish'}
                            disabled={busy !== null}
                            hitSlop={TOUCH}
                            onPress={() => void start('publish')}
                            testID="dashboard-publish"
                        />
                    ) : null}
                    {checks.length === 0 ? null : (
                        <>
                            <Banner tone="error" testID="dashboard-not-published">
                                {say(webDashboards(failing?.action === 'share' ? 'failing.share' : 'failing.publish'))}
                            </Banner>
                            <Card name="failing" title={say(webDashboards('failing.title'))} description={null}>
                                {checks.map((check) => (
                                    <CheckRow
                                        key={check.name}
                                        status={check.status}
                                        label={check.label}
                                        line={say(checkLine(check))}
                                    />
                                ))}
                            </Card>
                        </>
                    )}
                </View>
            ),
        toast: toast === null ? null : <UndoToast key={toast.key} text={say(toast)} onHide={() => setToast(null)} />,
    };
}

/** The Space to share to, who gains access there, and Share: the web's ShareDashboard, in a sheet. */
function ShareSheet(props: {
    spaces: readonly Space[];
    draft: boolean;
    gain: DashboardReader['gain'];
    onCancel: () => void;
    onShare: (to: Space) => void;
}) {
    const { spaces, draft, gain } = props;
    const say = useSay();
    const [to, setTo] = useState<string | null>(spaces.length === 1 ? spaces[0]!.id : null);
    /** The latest count, with the Space it is for. */
    const [counted, setCounted] = useState<{ to: string; gain: Awaited<ReturnType<typeof gain>> } | null>(null);
    const latest = useRef(gain);
    useEffect(() => {
        latest.current = gain;
    });
    useEffect(() => {
        if (draft || to === null) {
            return;
        }
        let live = true;
        void latest.current(to).then((answer) => live && setCounted({ to, gain: answer }));
        return () => {
            live = false;
        };
    }, [draft, to]);
    const space = spaces.find((choice) => choice.id === to);
    const known = counted !== null && counted.to === to ? counted.gain : undefined;
    const lines =
        space === undefined
            ? undefined
            : shareLines(draft, space.name, known)
                  .map((line) => say(line))
                  .join(' ');
    useAnnouncement(lines, { onAppear: true });
    return (
        <>
            <Text variant="subheadline" tone="muted">
                {say(webDashboards('share.description'))}
            </Text>
            <Choices
                title={say(webDashboards('share.space'))}
                choices={spaces.map((choice) => ({ id: choice.id, label: choice.name, depth: 0 }))}
                chosen={to ?? ''}
                onChoose={setTo}
                testID="dashboard-share-space"
            />
            {lines === undefined ? null : (
                <Text accessibilityLiveRegion="polite" testID="dashboard-share-gain">
                    {lines}
                </Text>
            )}
            <View className="flex-row justify-end gap-3">
                <Button label={say(ACTIONS.cancel)} variant="ghost" hitSlop={TOUCH} onPress={props.onCancel} />
                <Button
                    label={say(webDashboards('share.action'))}
                    disabled={space === undefined || (!draft && known === undefined)}
                    hitSlop={TOUCH}
                    onPress={() => {
                        if (space !== undefined) {
                            props.onShare(space);
                        }
                    }}
                    testID="dashboard-share-save"
                />
            </View>
        </>
    );
}
