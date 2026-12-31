import type { StaticScreenProps } from '@react-navigation/native';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { Pressable, View } from 'react-native';

import { RANGE_PARAM, rangeParam } from '@socio/shared/dashboards/range';
import type { ParamValue } from '@socio/shared/dashboards/resolve';
import { MODULE_IDS } from '@socio/shared/modules';

import { useSay } from '../i18n/use-t';
import { dashboards, webBlocks, webDashboards } from '../i18n/words';
import { useHasWorkspaceScope, useWorkspaceScope } from '../live';
import { useNativeBar } from '../navigation/native-bar';
import { useFirstFrameWithData } from '../platform/cold-start';
import {
    dashboardBlocks,
    type ParamRow,
    paramRows,
    rangeFailedOf,
    rangeShown,
    rangeView,
    runLine,
    sourceErrorLine,
    staleNotice,
    windowPick,
} from '../shell/dashboards';
import { dashboardScreen } from '../shell/last-screen';
import { moduleEntry, moduleTitleLine } from '../shell/modules';
import { createDashboardReader, type DashboardReader, type DashboardReadState } from '../sync/dashboard-reader';
import { createLiveDashboardSource } from '../sync/dashboard-source';
import { AppSymbol, Banner, Button, Screen, Text, usePullToRefresh } from '../ui';
import { usePillIcon, usePillRadius } from '../ui/pill';
import { useAnnouncement } from '../ui/use-announcement';

import { useDashboardActions } from './dashboard-actions';
import { DashboardBlock } from './dashboard-blocks';
import { useExplainSheet } from './dashboard-explain';
import { RangeButton, RangeSheet } from './dashboard-range';
import { UnrecordedMetrics } from './dashboard-unrecorded';
import { CustomWindow, SettingDates } from './dashboard-window';
import { useOpenLink } from './open-link';
import { useRouteSheet } from './route-sheet';
import { StatusBanners, useRememberScreen } from './shell-parts';
import { useCatchUp } from './use-catch-up';
import { WithDashboards } from './with-dashboards';

// One dashboard (CB-452): the `Dashboard` route at the web's
// `/dashboards/:id`, pushed from the Dashboards list. Its blocks stacked in
// the layout's row order (src/shell/dashboards.ts), read through a
// `DashboardReader` (src/sync/dashboard-reader.ts): the stored copy at once,
// then the definition (a 304 keeps it), then a run unless one with the same
// choices ran under a minute ago; pull to refresh runs with `fresh: true`.
// The date range, when it has one, is a button of its own with its sheet (dashboard-range.tsx).
// Settings (its other parameters) open in a native sheet; a change runs again and
// is remembered for the person. Publish, Return to draft and Unshare are
// `useDashboardActions`' (dashboard-actions.tsx). A figure that comes from a metric opens
// "How it's worked out" (dashboard-explain.tsx).

const MODULE = moduleEntry(MODULE_IDS.dashboards);

type Params = { id: string };

export function DashboardScreen({ route }: StaticScreenProps<Params>) {
    const { id } = route.params;
    // A link to another dashboard reuses this screen: keyed, so no sheet, question or answer of one is left over the next.
    return useHasWorkspaceScope() ? (
        <WithDashboards route="Dashboard">
            <Dashboard key={id} id={id} />
        </WithDashboards>
    ) : null;
}

const NOTHING: DashboardReadState = {
    dashboard: null,
    definition: null,
    unreadable: false,
    run: null,
    params: {},
    asked: null,
    from: 'none',
    opening: true,
    running: false,
    reading: false,
    pulls: 0,
    error: null,
    rangeFailed: null,
    refused: null,
    open: {},
    details: {},
};

function useDashboardReader(id: string) {
    const scope = useWorkspaceScope();
    const [source] = useState(() => createLiveDashboardSource({ fetch: scope.fetch, signal: scope.signal }));
    const [reader, setReader] = useState<DashboardReader | null>(null);
    useEffect(() => {
        const made = createDashboardReader({
            source,
            copies: scope.pages.dashboards,
            id,
            onError: (error) => console.warn('[dashboards] a stored dashboard', error),
        });
        setReader(made);
        void made.open();
        return () => made.close();
    }, [source, scope, id]);
    const state = useSyncExternalStore(
        (listener) => (reader === null ? () => {} : reader.subscribe(listener)),
        () => reader?.state() ?? NOTHING,
    );
    return { reader, state };
}

function Dashboard({ id }: { id: string }) {
    const say = useSay();
    const openLink = useOpenLink();
    const { reader, state } = useDashboardReader(id);
    // Lost, it isn't the last screen any more: the next start opens the list.
    useRememberScreen(state.refused === null ? dashboardScreen(id) : 'Dashboards');
    // The app can start on it (`restoreDashboardAction`): then its first frame is the one timed, not Home's.
    useFirstFrameWithData('Dashboard', state.dashboard !== null);
    const chipRadius = usePillRadius('footnote', 4);
    const chipIcon = usePillIcon(14);
    const [settings, setSettings] = useState(false);
    const [choosing, setChoosing] = useState(false);
    const definition = state.definition;
    const range = rangeView(state, Date.now());
    // The date range has its own button; every other setting is in the sheet.
    const rangeOf = definition === null ? undefined : rangeParam(definition);
    const parameters = (definition?.parameters ?? []).filter((param) => param !== rangeOf);
    const title = state.dashboard?.dashboard.title ?? say(moduleTitleLine(MODULE));
    const webPath = `/dashboards/${encodeURIComponent(id)}`;
    const openWeb = () => openLink(webPath, { web: true });
    const own = useDashboardActions(reader, state);
    useNativeBar({
        title,
        tone: MODULE.tone,
        right: [
            ...(own.menu === null ? [] : [own.menu]),
            ...(parameters.length === 0
                ? []
                : [
                      {
                          id: 'dashboard-settings',
                          label: say(dashboards('page.settings')),
                          symbol: 'slider.horizontal.3',
                          icon: 'sliders-horizontal' as const,
                          iconOnly: true,
                          onPress: () => setSettings(true),
                      },
                  ]),
        ],
    });
    const refreshControl = usePullToRefresh(() => reader?.refresh() ?? Promise.resolve());
    useCatchUp({
        behind: () => reader?.behind() ?? false,
        outage: () => reader?.outage() ?? 0,
        read: () => reader?.catchUp() ?? Promise.resolve(false),
    });
    // The chips label the figures shown (the shown run's settings); the sheet shows a choice whose run is out.
    const rows = paramRows(parameters, state.params);
    const choices = paramRows(parameters, state.asked ?? state.params);
    useRouteSheet(
        settings
            ? {
                  testID: 'dashboard-settings-sheet',
                  title: say(dashboards('page.settings-title')),
                  tall: true,
                  actions: (
                      <Button
                          variant="ghost"
                          label={say(dashboards('page.done'))}
                          onPress={() => setSettings(false)}
                          testID="dashboard-settings-done"
                      />
                  ),
                  body: <Settings rows={choices} choose={(name, value) => reader?.choose(name, value)} />,
              }
            : null,
        () => setSettings(false),
    );
    useRouteSheet(
        choosing && range !== null
            ? {
                  testID: 'dashboard-range-chooser',
                  title: range.label,
                  tall: true,
                  actions: (
                      <Button
                          variant="ghost"
                          label={say(dashboards('page.done'))}
                          onPress={() => setChoosing(false)}
                          testID="dashboard-range-done"
                      />
                  ),
                  body: (
                      <RangeSheet
                          range={range}
                          choose={(window) => {
                              setChoosing(false);
                              reader?.choose(RANGE_PARAM, window);
                          }}
                      />
                  ),
              }
            : null,
        () => setChoosing(false),
    );
    const explain = useExplainSheet(reader, state);
    const failed = state.run === null && state.error !== null && !state.running ? sourceErrorLine(state.error) : null;
    const blocks =
        definition === null
            ? []
            : dashboardBlocks({
                  definition,
                  run: state.run,
                  failed,
                  open: state.open,
                  details: state.details,
                  metrics: state.dashboard?.dashboard.metrics,
                  notes: state.dashboard?.dashboard.notes,
                  rangeDays: rangeShown(state, Date.now()),
                  now: Date.now(),
                  words: {
                      none: say(dashboards('value.none')),
                      other: say(webBlocks('recorded.other-values')),
                      total: say(dashboards('table.total')),
                      checked: say(dashboards('value.checked')),
                      unchecked: say(dashboards('value.unchecked')),
                      yes: say(dashboards('value.yes')),
                      no: say(dashboards('value.no')),
                  },
              });
    const shown = { ...state, now: Date.now() };
    const line = runLine(shown);
    const rangeFailed = rangeFailedOf(state);
    // Said once as the figures stop being current; the line itself is no live region, so a new time isn't said.
    const [held, setHeld] = useState<ReturnType<typeof staleNotice>>(null);
    const notice = staleNotice(held, shown);
    if (notice !== held) {
        setHeld(notice);
    }
    useAnnouncement(notice === null ? undefined : say(notice.line), {
        onAppear: true,
        shown: false,
        again: notice?.pulls,
    });
    const actions = {
        toggleRow: (block: string, row: string) => reader?.toggleRow(block, row),
        retryRow: (block: string, row: string) => reader?.retryRow(block, row),
        openWeb,
        explain,
    };
    return (
        <View testID="dashboard-screen" className="flex-1 bg-screen" collapsable={false}>
            <Screen edges={['right', 'bottom', 'left']} refreshControl={refreshControl}>
                <StatusBanners />
                {state.refused !== null ? (
                    <Banner tone="error" testID="dashboard-refused">
                        {say(sourceErrorLine(state.refused))}
                    </Banner>
                ) : null}
                {state.dashboard === null && state.refused === null ? (
                    state.error !== null ? (
                        <Banner tone="error" testID="dashboard-failed">
                            {say(sourceErrorLine(state.error))}
                        </Banner>
                    ) : (
                        <Text tone="muted" testID="dashboard-loading">
                            {say(dashboards('page.loading'))}
                        </Text>
                    )
                ) : null}
                {line === null ? null : (
                    <Text
                        variant="footnote"
                        tone="muted"
                        testID={state.error?.kind === 'offline' ? 'dashboard-offline' : 'dashboard-updated'}
                    >
                        {say(line)}
                    </Text>
                )}
                {rangeFailed === null ? null : (
                    <View className="flex-row">
                        <Button
                            variant="secondary"
                            label={say(webDashboards('page.retry'))}
                            onPress={() => reader?.choose(RANGE_PARAM, rangeFailed.wanted)}
                            testID="dashboard-range-retry"
                        />
                    </View>
                )}
                {state.dashboard?.dashboard.status === 'draft' ? (
                    <Banner tone="info" testID="dashboard-draft">
                        {say(
                            state.dashboard.dashboard.needsMetrics
                                ? webDashboards('page.draft-metrics')
                                : dashboards('page.draft'),
                        )}
                    </Banner>
                ) : null}
                {own.publish}
                <UnrecordedMetrics state={state} definition={definition} />
                {state.unreadable ? (
                    <View className="gap-3" testID="dashboard-unreadable">
                        <Text tone="muted">{say(dashboards('page.unreadable'))}</Text>
                        <Button
                            variant="secondary"
                            icon="external-link"
                            label={say(dashboards('page.open-web'))}
                            onPress={openWeb}
                        />
                    </View>
                ) : null}
                {definition?.description ? (
                    <Text variant="subheadline" tone="muted">
                        {definition.description}
                    </Text>
                ) : null}
                {range === null ? null : <RangeButton range={range} onPress={() => setChoosing(true)} />}
                {rows.length === 0 ? null : (
                    <Pressable
                        testID="dashboard-params"
                        accessibilityRole="button"
                        accessibilityLabel={`${say(dashboards('page.settings'))}: ${rows
                            .map((row) => `${row.label} ${say(row.value)}`)
                            .join(', ')}`}
                        onPress={() => setSettings(true)}
                        className="flex-row flex-wrap items-center gap-2 active:opacity-70"
                    >
                        <AppSymbol name="sliders-horizontal" size={chipIcon} color="muted-foreground" />
                        {rows.map((row) => (
                            <View key={row.name} className="rounded-full bg-muted px-2.5 py-1" style={chipRadius}>
                                <Text variant="footnote">{`${row.label}: ${say(row.value)}`}</Text>
                            </View>
                        ))}
                    </Pressable>
                )}
                <View className="gap-3">
                    {blocks.map((view) => (
                        <DashboardBlock key={view.name} view={view} actions={actions} />
                    ))}
                </View>
            </Screen>
            {own.toast}
        </View>
    );
}

/** The settings sheet: each parameter's choices (a check on the one that holds), a date range's two dates. */
function Settings({ rows, choose }: { rows: readonly ParamRow[]; choose: (name: string, value: ParamValue) => void }) {
    const say = useSay();
    return (
        <View className="gap-5 pb-6">
            {rows.map((row) =>
                row.kind === 'date_range' ? (
                    <View key={row.name} className="gap-2" testID={`dashboard-param-${row.name}`}>
                        <Text variant="footnote" weight="semibold" tone="muted">
                            {row.label}
                        </Text>
                        <SettingDates
                            from={row.from}
                            to={row.to}
                            testID={`dashboard-param-${row.name}`}
                            choose={(from, to) => choose(row.name, [from, to])}
                        />
                    </View>
                ) : (
                    <View key={row.name} className="gap-1" testID={`dashboard-param-${row.name}`}>
                        <Text variant="footnote" weight="semibold" tone="muted">
                            {row.label}
                        </Text>
                        {row.options.map((option) => (
                            <Pressable
                                key={option.value}
                                testID={`dashboard-param-${row.name}-${option.value}`}
                                accessibilityRole="radio"
                                accessibilityState={{ checked: option.checked }}
                                onPress={() => {
                                    // A window the person set stays as set when its entry is tapped again.
                                    if (!(option.checked && row.kind === 'window' && row.custom)) {
                                        choose(
                                            row.name,
                                            row.kind === 'window' ? windowPick(option.value) : option.value,
                                        );
                                    }
                                }}
                                className="min-h-11 flex-row items-center gap-3 py-2 active:opacity-70"
                            >
                                <View className="min-w-0 flex-1">
                                    <Text>{say(option.label)}</Text>
                                    {option.help === null ? null : (
                                        <Text variant="footnote" tone="muted">
                                            {option.help}
                                        </Text>
                                    )}
                                </View>
                                {option.checked ? <AppSymbol name="check" color="primary" /> : null}
                            </Pressable>
                        ))}
                        {row.kind === 'window' && row.custom ? (
                            <CustomWindow name={row.name} custom={row.custom} choose={choose} />
                        ) : null}
                    </View>
                ),
            )}
        </View>
    );
}
