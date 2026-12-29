import { useNavigation } from '@react-navigation/native';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { View } from 'react-native';

import type { DashboardCheckResult } from '@socio/shared/dashboards/evaluate';

import { saidMenu } from '../chat/long-press';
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
    menuAction,
    PUBLISH,
} from '../shell/dashboard-actions';
import { checkLine } from '../shell/dashboards';
import { MENU_TAKES_TAP } from '../shell/native-menu';
import { spacesQuery } from '../shell/queries';
import { type DashboardReader, type DashboardReadState, mayAct } from '../sync/dashboard-reader';
import type { DashboardAction } from '../sync/dashboard-source';
import { Banner, Button } from '../ui';

import { UndoToast, useActionMenu } from './action-menu';
import { Card, CheckRow } from './dashboard-blocks';

// What a person may do to the dashboard on the screen: Publish on a draft, and
// Return to draft and Unshare in the bar's ⋯, each only when the server says
// they may. Each reads the dashboard again and counts who sees it (`ask`),
// confirms in the system's own dialog, then goes (`act`). Online only: with no
// answer a toast says so, and nothing waits to be sent. The checks that stop a
// publish are listed with their figures until the next try or a newer version.

/** A target is at least 48 pt tall; the button draws 44. */
const TOUCH = { top: 2, bottom: 2 };

interface Failing {
    readonly version: number;
    readonly checks: readonly DashboardCheckResult[];
}

export function useDashboardActions(
    reader: DashboardReader | null,
    state: DashboardReadState,
): {
    /** The bar's ⋯; none when it would hold nothing. */
    readonly menu: BarButton | null;
    /** Publish, and the checks that stopped it. */
    readonly publish: ReactNode;
    readonly toast: ReactNode;
} {
    const say = useSay();
    const navigation = useNavigation();
    const confirm = useActionMenu();
    const { data: spaces } = useLiveQuery({ query: spacesQuery(useCollections()) });
    const [busy, setBusy] = useState<DashboardAction | null>(null);
    const [toast, setToast] = useState<Words | null>(null);
    const [failing, setFailing] = useState<Failing | null>(null);
    const live = useRef(true);
    useEffect(() => {
        live.current = true;
        return () => {
            live.current = false;
        };
    }, []);
    const dashboard = state.dashboard?.dashboard ?? null;

    const failed = (line: Words | null) => {
        approvalFeedback('error');
        setToast(line);
        setBusy(null);
    };
    const go = async (action: DashboardAction, version: number) => {
        // The question stayed up while the screen went to another dashboard, or closed.
        if (!live.current) {
            return;
        }
        setBusy(action);
        const outcome = await reader!.act(action, version);
        if (!live.current) {
            return;
        }
        if (outcome.status === 'done') {
            approvalFeedback('success');
            setToast(DASHBOARD_DONE[action]);
            setBusy(null);
        } else if (outcome.error.checks.length > 0) {
            setFailing({ version, checks: outcome.error.checks });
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
        setToast(action === 'publish' ? null : COUNTING);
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
        const question = dashboardQuestion(
            action,
            asked.dashboard,
            dashboardSpace(asked.dashboard, spaces),
            asked.others,
        );
        confirm.open({
            title: say(question.title),
            message: question.message.map(say).join(' '),
            actions: [{ name: action, label: say(question.confirm) }],
            onAction: () => void go(action, asked.dashboard.version),
        });
    };

    const items = dashboard === null ? [] : dashboardMenu(dashboard, dashboardSpace(dashboard, spaces));
    const publishes = dashboard !== null && !state.unreadable && mayAct(dashboard, 'publish');
    const checks = publishes && failing?.version === dashboard.version ? failing.checks : [];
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
        publish: publishes ? (
            <View className="gap-3">
                <Button
                    label={say(PUBLISH)}
                    busy={busy === 'publish'}
                    disabled={busy !== null}
                    hitSlop={TOUCH}
                    onPress={() => void start('publish')}
                    testID="dashboard-publish"
                />
                {checks.length === 0 ? null : (
                    <>
                        <Banner tone="error" testID="dashboard-not-published">
                            {say(webDashboards('failing.publish'))}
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
        ) : null,
        toast: toast === null ? null : <UndoToast key={toast.key} text={say(toast)} onHide={() => setToast(null)} />,
    };
}
