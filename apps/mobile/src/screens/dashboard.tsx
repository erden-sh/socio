import type { StaticScreenProps } from '@react-navigation/native';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { Pressable, View } from 'react-native';

import type { ParamValue } from '@socio/shared/dashboards/resolve';
import { QUERY_SPEC_LIMITS } from '@socio/shared/dataset-query/spec';
import { MODULE_IDS } from '@socio/shared/modules';

import { useSay } from '../i18n/use-t';
import { dashboards, webDashboards } from '../i18n/words';
import { useHasWorkspaceScope, useWorkspaceScope } from '../live';
import { useNativeBar } from '../navigation/native-bar';
import {
    type CustomWindowRow,
    dashboardBlocks,
    type ParamRow,
    paramRows,
    runLine,
    sourceErrorLine,
    WINDOW_UNITS,
    windowPick,
} from '../shell/dashboards';
import { moduleEntry, moduleTitleLine } from '../shell/modules';
import { createDashboardReader, type DashboardReader, type DashboardReadState } from '../sync/dashboard-reader';
import { createLiveDashboardSource } from '../sync/dashboard-source';
import { AppSymbol, Banner, Button, Field, Screen, Text, usePullToRefresh } from '../ui';

import { DashboardBlock } from './dashboard-blocks';
import { DateField } from './dataset-date-field';
import { useOpenLink } from './open-link';
import { useRouteSheet } from './route-sheet';
import { StatusBanners } from './shell-parts';

// One dashboard (CB-452, viewing only): the `Dashboard` route at the web's
// `/dashboards/:id`, pushed from the Dashboards list. Its blocks stacked in
// the layout's row order (src/shell/dashboards.ts), read through a
// `DashboardReader` (src/sync/dashboard-reader.ts): the stored copy at once,
// then the definition (a 304 keeps it), then a run unless one with the same
// choices ran under a minute ago; pull to refresh runs with `fresh: true`.
// Settings (its parameters) open in a native sheet; a change runs again and
// is remembered for the person.

const MODULE = moduleEntry(MODULE_IDS.dashboards);

type Params = { id: string; spaceId?: string; personal?: boolean };

export function DashboardScreen({ route }: StaticScreenProps<Params>) {
    const { id, spaceId, personal } = route.params;
    return useHasWorkspaceScope() ? (
        <Dashboard id={id} spaceId={personal === true ? null : (spaceId ?? undefined)} />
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
    error: null,
    refused: null,
    open: {},
    details: {},
};

function useDashboardReader(id: string, spaceId: string | null | undefined) {
    const scope = useWorkspaceScope();
    const [source] = useState(() => createLiveDashboardSource({ fetch: scope.fetch, signal: scope.signal }));
    const [reader, setReader] = useState<DashboardReader | null>(null);
    useEffect(() => {
        const made = createDashboardReader({
            source,
            copies: scope.pages.dashboards,
            id,
            spaceId,
            onError: (error) => console.warn('[dashboards] a stored dashboard', error),
        });
        setReader(made);
        void made.open();
        return () => made.close();
    }, [source, scope, id, spaceId]);
    const state = useSyncExternalStore(
        (listener) => (reader === null ? () => {} : reader.subscribe(listener)),
        () => reader?.state() ?? NOTHING,
    );
    return { reader, state };
}

function Dashboard({ id, spaceId }: { id: string; spaceId: string | null | undefined }) {
    const say = useSay();
    const openLink = useOpenLink();
    const { reader, state } = useDashboardReader(id, spaceId);
    const [settings, setSettings] = useState(false);
    const definition = state.definition;
    const parameters = definition?.parameters ?? [];
    const title = state.dashboard?.dashboard.title ?? say(moduleTitleLine(MODULE));
    const webPath = `/dashboards/${encodeURIComponent(id)}`;
    const openWeb = () => openLink(webPath, { web: true });
    useNativeBar({
        title,
        tone: MODULE.tone,
        right:
            parameters.length === 0
                ? []
                : [
                      {
                          id: 'dashboard-settings',
                          label: say(dashboards('page.settings')),
                          symbol: 'slider.horizontal.3',
                          icon: 'sliders-horizontal',
                          iconOnly: true,
                          onPress: () => setSettings(true),
                      },
                  ],
    });
    const refreshControl = usePullToRefresh(() => reader?.refresh() ?? Promise.resolve());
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
                  now: Date.now(),
              });
    const line = runLine(state);
    const actions = {
        toggleRow: (block: string, row: string) => reader?.toggleRow(block, row),
        retryRow: (block: string, row: string) => reader?.retryRow(block, row),
        openWeb,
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
                {state.dashboard?.dashboard.status === 'draft' ? (
                    <Banner tone="info" testID="dashboard-draft">
                        {say(dashboards('page.draft'))}
                    </Banner>
                ) : null}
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
                        <AppSymbol name="sliders-horizontal" size={14} color="muted-foreground" />
                        {rows.map((row) => (
                            <View key={row.name} className="rounded-full bg-muted px-2.5 py-1">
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
                        <DateField
                            label={say(dashboards('window.from'))}
                            text={row.from}
                            value={row.from}
                            time={false}
                            timeZone="UTC"
                            testID={`dashboard-param-${row.name}-from`}
                            onChange={(to) => {
                                if (typeof to === 'string' && to <= row.to) {
                                    choose(row.name, [to, row.to]);
                                }
                            }}
                        />
                        <DateField
                            label={say(dashboards('window.to'))}
                            text={row.to}
                            value={row.to}
                            time={false}
                            timeZone="UTC"
                            testID={`dashboard-param-${row.name}-to`}
                            onChange={(to) => {
                                if (typeof to === 'string' && to >= row.from) {
                                    choose(row.name, [row.from, to]);
                                }
                            }}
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

/** A window the person sets themself, under its entry: two dates, or a count and a unit (the web's ParamBar). */
function CustomWindow({
    name,
    custom,
    choose,
}: {
    name: string;
    custom: CustomWindowRow;
    choose: (name: string, value: ParamValue) => void;
}) {
    const say = useSay();
    const [count, setCount] = useState(custom.kind === 'last' ? String(custom.count) : '');
    useEffect(() => {
        if (custom.kind === 'last') {
            setCount(String(custom.count));
        }
    }, [custom]);
    if (custom.kind === 'dates') {
        const { from, to } = custom;
        return (
            <View className="gap-2 pt-1" testID={`dashboard-param-${name}-dates`}>
                <DateField
                    label={say(dashboards('window.from'))}
                    text={from}
                    value={from}
                    time={false}
                    timeZone="UTC"
                    testID={`dashboard-param-${name}-from`}
                    onChange={(next) => {
                        if (typeof next === 'string' && next <= to) {
                            choose(name, { between: [next, to] } as ParamValue);
                        }
                    }}
                />
                <DateField
                    label={say(dashboards('window.to'))}
                    text={to}
                    value={to}
                    time={false}
                    timeZone="UTC"
                    testID={`dashboard-param-${name}-to`}
                    onChange={(next) => {
                        if (typeof next === 'string' && next >= from) {
                            choose(name, { between: [from, next] } as ParamValue);
                        }
                    }}
                />
            </View>
        );
    }
    const { unit } = custom;
    const commit = () => {
        const next = Number(count);
        if (Number.isInteger(next) && next >= 1 && next <= QUERY_SPEC_LIMITS.relativeCount) {
            if (next !== custom.count) {
                choose(name, { last_n: { count: next, unit } } as ParamValue);
            }
        } else {
            setCount(String(custom.count));
        }
    };
    return (
        <View className="gap-2 pt-1" testID={`dashboard-param-${name}-last`}>
            <Field
                label={say(webDashboards('window.count'))}
                value={count}
                onChangeText={setCount}
                onEndEditing={commit}
                onSubmitEditing={commit}
                keyboardType="number-pad"
                returnKeyType="done"
                maxLength={String(QUERY_SPEC_LIMITS.relativeCount).length}
                testID={`dashboard-param-${name}-count`}
            />
            <View accessibilityRole="radiogroup" accessibilityLabel={say(webDashboards('window.unit-label'))}>
                {WINDOW_UNITS.map((option) => (
                    <Pressable
                        key={option.value}
                        testID={`dashboard-param-${name}-unit-${option.value}`}
                        accessibilityRole="radio"
                        accessibilityState={{ checked: option.value === unit }}
                        onPress={() =>
                            option.value === unit
                                ? undefined
                                : choose(name, { last_n: { count: custom.count, unit: option.value } } as ParamValue)
                        }
                        className="min-h-11 flex-row items-center gap-3 py-2 active:opacity-70"
                    >
                        <Text className="min-w-0 flex-1">{say(option.label)}</Text>
                        {option.value === unit ? <AppSymbol name="check" color="primary" /> : null}
                    </Pressable>
                ))}
            </View>
        </View>
    );
}
