import { useNavigation } from '@react-navigation/native';
import { useEffect, useState } from 'react';
import { View } from 'react-native';

import { MODULE_IDS } from '@socio/shared/modules';

import { useSay } from '../i18n/use-t';
import { dashboards } from '../i18n/words';
import { useCollections, useHasWorkspaceScope, useLiveQuery, useWorkspaceScope } from '../live';
import { useNativeBar } from '../navigation/native-bar';
import { dashboardAction } from '../navigation/tabs';
import { dashboardGroups, listOfflineLine, sourceErrorLine } from '../shell/dashboards';
import { moduleEntry, moduleTitleLine } from '../shell/modules';
import { spacesQuery } from '../shell/queries';
import { spaceList } from '../shell/spaces';
import { withReplaced } from '../sync/dashboard-copies';
import { type DashboardListState, NO_DASHBOARD_LIST, readDashboardList } from '../sync/dashboard-reader';
import { createLiveDashboardSource } from '../sync/dashboard-source';
import { AppSymbol, Banner, Screen, Text, ToneTile, usePullToRefresh } from '../ui';

import { MODULE_ICONS } from './module-icons';
import { ListRow, Section, StatusBanners, useRememberScreen } from './shell-parts';

// The Dashboards list (CB-452): the `Dashboards` route at the
// web's `/dashboards`, pushed in the More tab while the workspace has the
// `dashboards` flag. The person's own dashboards first, then one group per
// Space they read, in the Spaces list's order, a draft marked. The stored list
// shows at once and offline (with its time); a tap opens the dashboard. One
// published, returned to draft or unshared on its own screen changes here too.

const MODULE = moduleEntry(MODULE_IDS.dashboards);

export function DashboardsScreen() {
    return useHasWorkspaceScope() ? <Dashboards /> : null;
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
    const onError = (error: unknown) => console.warn('[dashboards] the stored list', error);
    useEffect(() => {
        let live = true;
        void readDashboardList(source, copies, (next) => live && setState(next), { onError });
        return () => {
            live = false;
        };
    }, [source, copies]);
    useEffect(
        () =>
            copies.onReplace(({ dashboard }) =>
                setState((shown) =>
                    shown.list === null ? shown : { ...shown, list: withReplaced(shown.list, dashboard.dashboard) },
                ),
            ),
        [copies],
    );
    const refreshControl = usePullToRefresh(() =>
        readDashboardList(source, copies, setState, { onError, shown: state }),
    );
    const groups = state.list === null ? [] : dashboardGroups(state.list.dashboards, spaceList(spaces));
    const refused = state.error?.kind === 'refused' ? state.error : null;
    return (
        <View testID="dashboards-screen" className="flex-1 bg-screen" collapsable={false}>
            <Screen edges={['right', 'bottom', 'left']} grouped refreshControl={refreshControl}>
                <StatusBanners />
                {state.error !== null && refused === null && state.list !== null && state.storedAt !== null ? (
                    <Banner tone="info" testID="dashboards-offline">
                        {say(listOfflineLine(state.storedAt))}
                    </Banner>
                ) : null}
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
                                    onPress={() => navigation.dispatch(dashboardAction(row.id, row.spaceId))}
                                />
                            );
                        })}
                    </Section>
                ))}
            </Screen>
        </View>
    );
}
