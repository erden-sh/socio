import { useNavigation } from '@react-navigation/native';
import { useEffect, useState } from 'react';
import { View } from 'react-native';

import { MODULE_IDS } from '@socio/shared/modules';

import { useSay } from '../i18n/use-t';
import { dashboards } from '../i18n/words';
import { useCollections, useHasWorkspaceScope, useLiveQuery, useWorkspaceScope } from '../live';
import { useNativeBar } from '../navigation/native-bar';
import { dashboardAction } from '../navigation/tabs';
import { dashboardGroups, listLine, sourceErrorLine } from '../shell/dashboards';
import { moduleEntry, moduleTitleLine } from '../shell/modules';
import { spacesQuery } from '../shell/queries';
import { spaceList } from '../shell/spaces';
import { createSharedRead } from '../sync/catch-up';
import {
    type DashboardListState,
    listOffline,
    NO_DASHBOARD_LIST,
    readDashboardList,
    shownList,
} from '../sync/dashboard-reader';
import { createLiveDashboardSource } from '../sync/dashboard-source';
import { AppSymbol, Banner, Screen, Text, ToneTile, usePullToRefresh } from '../ui';
import { useAnnouncement } from '../ui/use-announcement';

import { MODULE_ICONS } from './module-icons';
import { ListRow, Section, StatusBanners, useRememberScreen } from './shell-parts';
import { useCatchUp } from './use-catch-up';
import { WithDashboards } from './with-dashboards';

// The Dashboards list (CB-452): the `Dashboards` route at the
// web's `/dashboards`, pushed in the More tab while the workspace has the
// `dashboards` flag. The person's own dashboards first, then one group per
// Space they read, in the Spaces list's order, a draft marked. The stored list
// shows at once, under a line that always says when it was read, and whether
// the phone is offline: then it reads again by itself once the server answers. A tap opens the dashboard. One
// published, returned to draft or unshared on its own screen changes here too.

const MODULE = moduleEntry(MODULE_IDS.dashboards);

export function DashboardsScreen() {
    return useHasWorkspaceScope() ? (
        <WithDashboards route="Dashboards">
            <Dashboards />
        </WithDashboards>
    ) : null;
}

function Dashboards() {
    const scope = useWorkspaceScope();
    const collections = useCollections();
    const navigation = useNavigation();
    const say = useSay();
    useRememberScreen('Dashboards');
    useNativeBar({ title: say(moduleTitleLine(MODULE)), tone: MODULE.tone });
    const { data: spaces } = useLiveQuery({ query: spacesQuery(collections) });
    const [source] = useState(() => createLiveDashboardSource({ fetch: scope.fetch, signal: scope.signal }));
    const [state, setState] = useState<DashboardListState>(NO_DASHBOARD_LIST);
    const copies = scope.pages.dashboards;
    // Opening, a pull and catching up share one read: a second one would only ask the same again.
    const [shared] = useState(() => createSharedRead<DashboardListState>());
    useEffect(() => {
        void shared(() => readDashboardList(source, copies, setState));
    }, [shared, source, copies]);
    useEffect(() => copies.onChange(() => setState((shown) => shownList(copies, shown))), [copies]);
    const readAgain = () => shared(() => readDashboardList(source, copies, setState, { last: state.error }));
    const refreshControl = usePullToRefresh(readAgain);
    useCatchUp({
        behind: () => !state.loading && listOffline(state),
        outage: () => state.storedAt ?? 0,
        read: async () => listOffline(await readAgain()),
    });
    const groups = state.list === null ? [] : dashboardGroups(state.list.dashboards, spaceList(spaces));
    const refused = state.error?.kind === 'refused' ? state.error : null;
    const offline = listOffline(state);
    const line = state.list === null || state.storedAt === null ? null : say(listLine(state.storedAt, offline));
    // Said once as it goes offline. The line itself is no live region: a new time is not news.
    useAnnouncement(offline && line !== null ? line : undefined, { onAppear: true, shown: false });
    return (
        <View testID="dashboards-screen" className="flex-1 bg-screen" collapsable={false}>
            <Screen edges={['right', 'bottom', 'left']} grouped refreshControl={refreshControl}>
                <StatusBanners />
                {line === null ? null : (
                    <Text
                        variant="footnote"
                        tone="muted"
                        testID={offline ? 'dashboards-offline' : 'dashboards-updated'}
                    >
                        {line}
                    </Text>
                )}
                {refused !== null || (state.list === null && state.error !== null) ? (
                    <Banner tone="error" testID="dashboards-refused">
                        {say(sourceErrorLine(state.error))}
                    </Banner>
                ) : null}
                {state.list === null && state.error === null ? (
                    <Text tone="muted" testID="dashboards-loading">
                        {say(dashboards('list.loading'))}
                    </Text>
                ) : null}
                {state.list !== null && groups.length === 0 ? (
                    <View className="items-center gap-3 px-4 py-10" testID="dashboards-empty">
                        <ToneTile tone={MODULE.tone} icon={MODULE_ICONS[MODULE.icon]} />
                        <Text tone="muted" className="text-center">
                            {say(dashboards('list.empty'))}
                        </Text>
                    </View>
                ) : null}
                {groups.map((group) => (
                    <Section
                        key={group.key}
                        title={say(group.title)}
                        testID={`dashboards-group-${group.key === 'personal' ? 'personal' : 'space'}`}
                    >
                        {group.rows.map((row, index) => {
                            const subtitle = row.subtitle === null ? null : say(row.subtitle);
                            return (
                                <ListRow
                                    key={row.id}
                                    first={index === 0}
                                    testID={`dashboard-row-${row.id}`}
                                    leadingSize={44}
                                    leading={
                                        <ToneTile tone={MODULE.tone} icon={MODULE_ICONS[MODULE.icon]} surface="card" />
                                    }
                                    title={row.title}
                                    subtitle={subtitle}
                                    trailing={<AppSymbol name="chevron-right" color="muted-foreground" />}
                                    accessibilityLabel={subtitle === null ? row.title : `${row.title}, ${subtitle}`}
                                    onPress={() => navigation.dispatch(dashboardAction(row.id))}
                                />
                            );
                        })}
                    </Section>
                ))}
            </Screen>
        </View>
    );
}
