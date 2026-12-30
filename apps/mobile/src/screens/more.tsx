import { useNavigation } from '@react-navigation/native';
import { View } from 'react-native';

import type { Role } from '@socio/shared/types';

import { useSay } from '../i18n/use-t';
import { useCollections, useHasWorkspaceScope, useLiveQuery, useUnsent } from '../live';
import { useNativeBar } from '../navigation/native-bar';
import { moreItemAction, moreRows } from '../navigation/tabs';
import { dashboardsOn } from '../shell/dashboards';
import { erdenOn } from '../shell/erden';
import { ACCOUNT_LINE, accountLabel, WORKSPACE_LINE } from '../shell/more';
import { shellQuery, shellRows } from '../shell/queries';
import { unsentBadge } from '../shell/unsent';
import { useScheme } from '../theme/scheme';
import { colorsOf } from '../theme/theme';
import { AppSymbol, Screen, Squircle, ToneTile } from '../ui';

import { MODULE_ICONS } from './module-icons';
import { CountBadge, ListRow, Section, useRememberScreen } from './shell-parts';
import { TAB_ROOT_KEYBOARD, TAB_STACK_EDGES } from './tab-edges';
import { useTabWorkspaceBar } from './tab-workspace-bar';

// The More tab: the account sheet, and the modules with no tab of
// their own (tabs.ts, MORE_ITEMS), each pushed as a page that shows where it
// lives until its screens come. Learning reads Skills for members; Dashboards
// shows only with the workspace's `dashboards` flag (CB-452), Erden only with `erden-projects`.

export function MoreScreen() {
    return useHasWorkspaceScope() ? <More /> : <MorePage role={null} account={false} />;
}

function More() {
    const collections = useCollections();
    useRememberScreen('More');
    // The workspace selector leads the bar, as Home's (tab-workspace.ts); the title stays the preset's.
    const left = useTabWorkspaceBar('More', 0);
    useNativeBar({ left });
    const { data: shell } = useLiveQuery({ query: shellQuery(collections) });
    const count = useUnsent().writes.length;
    const workspace = shellRows(shell).workspace;
    return (
        <MorePage
            role={workspace?.user.role ?? null}
            dashboards={dashboardsOn(workspace)}
            erden={erdenOn(workspace)}
            account
            unsent={unsentBadge(count)}
            unsentCount={count}
        />
    );
}

/** `unsent` is the Account row's badge: the Unsent list's count, or null; `unsentCount` the count itself. */
function MorePage(props: {
    role: Role | null;
    account: boolean;
    /** The workspace has dashboards (its `dashboards` flag): their row shows. */
    dashboards?: boolean;
    /** The workspace has Erden projects (its `erden-projects` flag): their row shows. */
    erden?: boolean;
    unsent?: string | null;
    unsentCount?: number;
}) {
    const navigation = useNavigation();
    const say = useSay();
    const rows = moreRows(props.role, { dashboards: props.dashboards === true, erden: props.erden === true });
    const colors = colorsOf(useScheme());
    return (
        <Screen testID="more-screen" edges={TAB_STACK_EDGES} keyboardAware={TAB_ROOT_KEYBOARD}>
            {props.account ? (
                <Section title={say(ACCOUNT_LINE)}>
                    <ListRow
                        first
                        testID="more-account"
                        leadingSize={44}
                        leading={
                            // A 44 pt squircle like the module tiles below, so the titles line up.
                            <Squircle size={44} color={colors.muted}>
                                <AppSymbol name="circle-user-round" size={22} color="muted-foreground" />
                            </Squircle>
                        }
                        title={say(ACCOUNT_LINE)}
                        trailing={
                            <View className="flex-row items-center gap-2">
                                {props.unsent ? <CountBadge label={props.unsent} /> : null}
                                <AppSymbol name="chevron-right" color="muted-foreground" />
                            </View>
                        }
                        accessibilityLabel={say(accountLabel(props.unsentCount ?? 0))}
                        onPress={() => navigation.navigate('Account')}
                    />
                </Section>
            ) : null}
            <Section title={say(WORKSPACE_LINE)} testID="more-items">
                {rows.map((row, index) => (
                    <ListRow
                        key={row.id}
                        first={index === 0}
                        testID={`more-${row.id}`}
                        leadingSize={44}
                        leading={<ToneTile tone={row.tone} icon={MODULE_ICONS[row.icon]} surface="card" />}
                        title={say(row.line)}
                        trailing={<AppSymbol name="chevron-right" color="muted-foreground" />}
                        accessibilityLabel={say(row.line)}
                        onPress={() => navigation.dispatch(moreItemAction(row.id, say(row.line)))}
                    />
                ))}
            </Section>
        </Screen>
    );
}
