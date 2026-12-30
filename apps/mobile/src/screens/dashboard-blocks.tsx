import { type ReactNode, useState } from 'react';
import { ActivityIndicator, Platform, Pressable, ScrollView, useWindowDimensions, View } from 'react-native';

import type { CheckStatus } from '@socio/shared/dashboards/blocks';

import { useSay } from '../i18n/use-t';
import { dashboards, type Line, webBlocks, type Words } from '../i18n/words';
import { CHART_COLORS, STATUS_COLORS } from '../shell/dashboard-chart';
import {
    type BlockState,
    type BlockView,
    type CellView,
    type ChangeView,
    type DetailView,
    type ExplainRow,
    type TableLayout,
    tableLayout,
    type TableView,
    type TileView,
} from '../shell/dashboards';
import { FIGURE_FITS, tileMinWidth } from '../shell/figure-widths';
import { useColors, useScheme } from '../theme/scheme';
import { AppSymbol, Button, Text } from '../ui';
import { cx } from '../ui/cx';
import { textMetrics } from '../ui/type-scale';

import { MarkdownBlock } from './chat-markdown';
import { DashboardChart, Sparkline } from './dashboard-chart';

// A dashboard's blocks (CB-452), one card each, stacked: tiles, a chart, a
// table with its rows' details, the checks and the status pill, text, a
// callout and notes, and a block this build can't draw (its title and "Open
// on the web"). Every line is the view model's (src/shell/dashboards.ts);
// this file only draws.

export interface BlockActions {
    readonly toggleRow: (block: string, row: string) => void;
    readonly retryRow: (block: string, row: string) => void;
    readonly openWeb: () => void;
    /** Opens how the figure `metric` of a block, or of one of its rows, is worked out. */
    readonly explain: (block: string, metric: string, row?: ExplainRow) => void;
}

/** A status's ink and tint, the web's `--status-*`. */
function useStatusColors(status: CheckStatus | 'info') {
    const scheme = useScheme();
    const key = status === 'pass' ? 'passed' : status === 'fail' ? 'failed' : status === 'unknown' ? 'warning' : 'info';
    const [ink, tint] = STATUS_COLORS[scheme][key];
    return { ink, tint };
}

export function Card(props: {
    name: string;
    title: string;
    description: string | null;
    badge?: string | null;
    /** Its figures are from before a refresh that couldn't read them, and when. */
    kept?: Words | null;
    /** Which dates it covers, or is checked for, on a dashboard with a date range. */
    dates?: Words | null;
    /** Whose days its balances are recorded by, where they aren't the dashboard's. */
    zone?: Words | null;
    children: ReactNode;
}) {
    const say = useSay();
    return (
        <View testID={`dashboard-block-${props.name}`} className="gap-3 rounded-xl border border-border bg-card p-4">
            <View className="gap-0.5">
                <View className="flex-row items-center gap-2">
                    <Text accessibilityRole="header" variant="headline" className="min-w-0 flex-1">
                        {props.title}
                    </Text>
                    {props.badge ? (
                        <Text
                            variant="caption1"
                            weight="medium"
                            tone="muted"
                            testID={`dashboard-block-${props.name}-badge`}
                        >
                            {props.badge}
                        </Text>
                    ) : null}
                </View>
                {props.description === null ? null : (
                    <Text variant="footnote" tone="muted">
                        {props.description}
                    </Text>
                )}
            </View>
            {props.children}
            {props.zone ? (
                <Text variant="footnote" tone="muted" testID={`dashboard-block-${props.name}-zone`}>
                    {say(props.zone)}
                </Text>
            ) : null}
            {props.dates ? (
                <Text variant="footnote" tone="muted" testID={`dashboard-block-${props.name}-dates`}>
                    {say(props.dates)}
                </Text>
            ) : null}
            {props.kept ? (
                <Text variant="footnote" tone="muted" testID={`dashboard-block-${props.name}-kept`}>
                    {say(props.kept)}
                </Text>
            ) : null}
        </View>
    );
}

/** From which days a balance's past figures are, and why some are missing: a line each. */
function RecordedLines({ lines, testID }: { lines: readonly Words[]; testID: string }) {
    const say = useSay();
    return lines.length === 0 ? null : (
        <View className="gap-1" testID={testID}>
            {lines.map((line, i) => (
                <Text key={i} variant="footnote" tone="muted">
                    {say(line)}
                </Text>
            ))}
        </View>
    );
}

/** Why a block has no figures. Someone who can't read its data can still ask what it would show and who to ask. */
function StateLine({ state, view, actions }: { state: BlockState; view: BlockView; actions: BlockActions }) {
    const { name, explains } = view;
    const say = useSay();
    if (state.kind === 'loading') {
        return (
            <View className="flex-row items-center gap-2" testID={`dashboard-block-${name}-loading`}>
                <ActivityIndicator size="small" />
                <Text tone="muted">{say(dashboards('block.loading'))}</Text>
            </View>
        );
    }
    const line = (
        <View className="flex-row items-start gap-2" testID={`dashboard-block-${name}-${state.kind}`}>
            <AppSymbol
                name={state.kind === 'no-access' ? 'lock' : state.kind === 'error' ? 'circle-alert' : 'info'}
                size={16}
                color="muted-foreground"
            />
            <Text tone="muted" className="min-w-0 flex-1">
                {[state.line, ...((state.kind === 'empty' && state.more) || [])].map((line) => say(line)).join(' ')}
            </Text>
        </View>
    );
    return state.kind !== 'no-access' || explains.length === 0 ? (
        line
    ) : (
        <View className="items-start gap-2">
            {line}
            <Button
                variant="secondary"
                icon="calculator"
                label={say(webBlocks('explain.title'))}
                onPress={() => actions.explain(name, explains[0]!)}
                testID={`dashboard-block-${name}-explain`}
            />
        </View>
    );
}

function useChangeColor(tone: ChangeView['tone']) {
    const good = useStatusColors('pass').ink;
    const bad = useStatusColors('fail').ink;
    const colors = useColors();
    return tone === 'good' ? good : tone === 'bad' ? bad : colors['muted-foreground'];
}

function Change({ change }: { change: ChangeView }) {
    const say = useSay();
    const color = useChangeColor(change.tone);
    return (
        <View
            className="flex-row items-center gap-0.5"
            accessible
            accessibilityLabel={`${say(dashboards('tile.direction', { context: change.direction }))} ${say(change.text)}`}
        >
            <AppSymbol
                name={
                    change.direction === 'up'
                        ? 'arrow-up'
                        : change.direction === 'down'
                          ? 'arrow-down'
                          : 'arrow-left-right'
                }
                size={12}
                color={{ value: color }}
            />
            <Text variant="footnote" weight="medium" style={{ color }}>
                {say(change.text)}
            </Text>
        </View>
    );
}

/** All a tile says, as one line for a screen reader: a button takes the place of what is in it. */
function tileSpoken(tile: TileView, say: (line: Line) => string): string {
    return [
        tile.label,
        ...(tile.empty ? [tile.none ?? dashboards('tile.empty')] : [tile.value]),
        ...(tile.change === null
            ? []
            : [
                  `${say(dashboards('tile.direction', { context: tile.change.direction }))} ${say(tile.change.text)}`,
                  ...(tile.previous === null ? [] : [tile.previous]),
              ]),
        ...(tile.versus === null ? [] : [tile.versus]),
        ...tile.recorded,
        ...(tile.partial ? [dashboards('block.partial')] : []),
        ...(tile.unverified ? [dashboards('block.unverified')] : []),
        ...(tile.warning ? [dashboards('block.warning')] : []),
    ]
        .map(say)
        .join(', ');
}

/** Tiles side by side while each has its value on one line, else one below the other. */
function Tiles(props: { tiles: readonly TileView[]; name: string; explain: (metric: string) => void }) {
    const { tiles, name, explain } = props;
    const { fontScale } = useWindowDimensions();
    const [available, setAvailable] = useState(0);
    const size = textMetrics('title2', fontScale, Platform.OS).fontSize * fontScale;
    const values = tiles.map(({ value, empty }) => (empty ? '—' : value));
    const minWidth = tileMinWidth(available, values, size, fontScale);
    return (
        <View
            className="flex-row flex-wrap gap-2"
            testID={`dashboard-tiles-${name}`}
            onLayout={(event) => setAvailable(Math.floor(event.nativeEvent.layout.width))}
        >
            {tiles.map((tile, index) => (
                <Tile key={index} tile={tile} name={name} index={index} minWidth={minWidth} explain={explain} />
            ))}
        </View>
    );
}

/** One big number. A tap on one that comes from a metric, which its small mark says, opens how it is worked out. */
function Tile(props: {
    tile: TileView;
    name: string;
    index: number;
    minWidth: number | '100%' | undefined;
    explain: (metric: string) => void;
}) {
    const { tile, name, index, minWidth, explain } = props;
    const say = useSay();
    const scheme = useScheme();
    const { fontScale } = useWindowDimensions();
    const warn = useStatusColors('unknown');
    const metric = tile.explain;
    const look = {
        testID: `dashboard-tile-${name}-${index}`,
        className: cx(
            'min-w-36 flex-1 gap-1 rounded-lg border p-3',
            tile.highlight ? 'border-primary' : 'border-border',
            metric === null ? undefined : 'active:opacity-70',
        ),
        style: [
            tile.warning ? { borderColor: warn.ink, backgroundColor: warn.tint } : null,
            minWidth === undefined ? null : { minWidth },
        ],
    };
    const inside = (
        <>
            <View className="flex-row items-start gap-2">
                <Text variant="footnote" tone="muted" numberOfLines={2} className="min-w-0 flex-1">
                    {tile.label}
                </Text>
                {metric === null ? null : (
                    // As tall as the label's text beside it, at every text size.
                    <AppSymbol
                        name="calculator"
                        size={Math.round(14 * Math.max(1, fontScale))}
                        color="muted-foreground"
                    />
                )}
            </View>
            <Text variant="title2" weight="bold" testID={`dashboard-tile-${name}-${index}-value`} {...FIGURE_FITS}>
                {tile.empty ? '—' : tile.value}
            </Text>
            {tile.empty ? (
                <Text variant="caption1" tone="muted">
                    {say(tile.none ?? dashboards('tile.empty'))}
                </Text>
            ) : null}
            {tile.change === null ? null : (
                <View className="flex-row flex-wrap items-center gap-x-1.5">
                    <Change change={tile.change} />
                    {tile.previous === null ? null : (
                        <Text variant="caption1" tone="muted">
                            {say(tile.previous)}
                        </Text>
                    )}
                </View>
            )}
            {tile.versus === null ? null : (
                <Text variant="caption1" tone="muted">
                    {say(tile.versus)}
                </Text>
            )}
            {tile.recorded.map((line, i) => (
                <Text key={i} variant="caption1" tone="muted" testID={`dashboard-tile-${name}-${index}-recorded-${i}`}>
                    {say(line)}
                </Text>
            ))}
            {tile.spark === null ? null : <Sparkline values={tile.spark} color={CHART_COLORS[scheme][0]} />}
            <View className="flex-row flex-wrap gap-1.5">
                {tile.partial ? <Tag label={say(dashboards('block.partial'))} /> : null}
                {tile.unverified ? <Tag label={say(dashboards('block.unverified'))} /> : null}
                {tile.warning ? <Tag label={say(dashboards('block.warning'))} color={warn.ink} /> : null}
            </View>
        </>
    );
    return metric === null ? (
        <View {...look}>{inside}</View>
    ) : (
        <Pressable
            {...look}
            accessibilityRole="button"
            accessibilityLabel={tileSpoken(tile, say)}
            accessibilityHint={say(dashboards('tile.explains'))}
            onPress={() => explain(metric)}
        >
            {inside}
        </Pressable>
    );
}

function Tag({ label, color, testID }: { label: string; color?: string; testID?: string }) {
    return (
        <Text
            numberOfLines={1}
            variant="caption2"
            weight="medium"
            tone="muted"
            style={color === undefined ? undefined : { color }}
            testID={testID}
        >
            {label}
        </Text>
    );
}

/** A table or detail row's "Unverified": the web's warning mark, for a row holding figures not checked yet. */
function UnverifiedTag({ testID }: { testID: string }) {
    const say = useSay();
    const { ink } = useStatusColors('unknown');
    return <Tag label={say(dashboards('block.unverified'))} color={ink} testID={testID} />;
}

/**
 * A table or detail row's name: one line, cut with an ellipsis when it doesn't fit (the web's cells
 * don't wrap either), so a narrow column never breaks a word in the middle; its Unverified tag goes
 * under it, so the tag never squeezes the name (#349).
 */
function RowLabel(props: {
    label: string;
    variant: 'subheadline' | 'footnote';
    /** Its period isn't whole: an asterisk, which a screen reader says as a word. */
    partial: boolean;
    unverified: boolean;
    testID: string;
}) {
    const say = useSay();
    return (
        <View className="min-w-0 flex-1 items-start">
            <Text
                variant={props.variant}
                numberOfLines={1}
                ellipsizeMode="tail"
                className="self-stretch"
                testID={`${props.testID}-label`}
                accessibilityLabel={
                    props.partial ? say(dashboards('table.partial-row', { label: props.label })) : undefined
                }
            >
                {props.partial ? `${props.label}*` : props.label}
            </Text>
            {props.unverified ? <UnverifiedTag testID={`${props.testID}-unverified`} /> : null}
        </View>
    );
}

/** A figure: its column's width, never cut (a long one wraps), so every value reads whole. */
function Cell({ cell, width }: { cell: CellView; width: number }) {
    const say = useSay();
    const color = useChangeColor(cell.tone ?? 'flat');
    const scheme = useScheme();
    return (
        <View
            className="items-end gap-0.5"
            style={{ width }}
            // The small day alone would say nothing of whose it is.
            {...(cell.spoken === undefined ? {} : { accessible: true, accessibilityLabel: say(cell.spoken) })}
        >
            <Text variant="subheadline" className="text-right" style={cell.tone === undefined ? undefined : { color }}>
                {say(cell.text)}
            </Text>
            {cell.day === undefined ? null : (
                <Text variant="caption1" tone="muted" className="text-right">
                    {say(cell.day)}
                </Text>
            )}
            {cell.share === undefined ? null : (
                <View className="h-1 w-full overflow-hidden rounded-full bg-muted">
                    <View
                        className="h-1 rounded-full"
                        style={{ width: `${Math.round(cell.share * 100)}%`, backgroundColor: CHART_COLORS[scheme][0] }}
                    />
                </View>
            )}
        </View>
    );
}

/** A detail's box sits in from the row (`ml-5`) with its padding (`p-2`): its label column gives that up. */
const DETAIL_INSET = 20 + 16;

function Detail(props: { detail: DetailView; name: string; row: string; actions: BlockActions; layout: TableLayout }) {
    const say = useSay();
    const { detail } = props;
    if (detail.kind === 'loading') {
        return <ActivityIndicator size="small" />;
    }
    if (detail.kind === 'empty') {
        return (
            <Text variant="footnote" tone="muted">
                {detail.lines.length === 0
                    ? say(dashboards('table.detail-empty'))
                    : detail.lines.map((line) => say(line)).join(' ')}
            </Text>
        );
    }
    if (detail.kind === 'failed') {
        return (
            <View className="gap-2">
                <Text variant="footnote" tone="muted">
                    {say(detail.line)}
                </Text>
                <Button
                    variant="secondary"
                    label={say(dashboards('table.retry'))}
                    onPress={() => props.actions.retryRow(props.name, props.row)}
                />
            </View>
        );
    }
    return (
        <View className="gap-1.5" testID={`dashboard-detail-${props.name}`}>
            {detail.rows.map((row) => (
                <View key={row.key} className="flex-row gap-2">
                    <View className="flex-row items-center" style={{ width: props.layout.label - DETAIL_INSET }}>
                        <RowLabel
                            label={row.label}
                            variant="footnote"
                            partial={row.partial}
                            unverified={row.unverified}
                            testID={`dashboard-detail-${props.name}-${row.key}`}
                        />
                    </View>
                    {row.cells.map((cell, i) => (
                        <Cell key={i} cell={cell} width={props.layout.figure} />
                    ))}
                </View>
            ))}
            {detail.truncated === null ? null : (
                <Text variant="caption1" tone="muted">
                    {say(detail.truncated)}
                </Text>
            )}
            <RecordedLines lines={detail.recorded} testID={`dashboard-detail-${props.name}-recorded`} />
        </View>
    );
}

function Table({ table, name, actions }: { table: TableView; name: string; actions: BlockActions }) {
    const say = useSay();
    // Every column at least usable (`tableLayout`); past the card's width the table scrolls sideways,
    // its details, unverified row and total with it.
    const [available, setAvailable] = useState(0);
    const layout = tableLayout(available, table.columns.length);
    const labelColumn = { width: layout.label };
    const grid = (
        <View className="gap-1" style={{ width: layout.width }}>
            <View className="flex-row gap-2 border-b border-border pb-1.5">
                <Text
                    variant="caption1"
                    weight="medium"
                    tone="muted"
                    numberOfLines={1}
                    ellipsizeMode="tail"
                    className="min-w-0"
                    style={labelColumn}
                >
                    {table.label}
                </Text>
                {table.columns.map((column) => (
                    <Text
                        key={column}
                        variant="caption1"
                        weight="medium"
                        tone="muted"
                        className="text-right"
                        style={{ width: layout.figure }}
                    >
                        {column}
                    </Text>
                ))}
            </View>
            {table.rows.map((row) => {
                const body = (
                    <View className="flex-row items-center gap-2 py-1.5">
                        <View className="min-w-0 flex-row items-center gap-1" style={labelColumn}>
                            {table.opens ? (
                                <AppSymbol
                                    name={row.open ? 'chevron-down' : 'chevron-right'}
                                    size={14}
                                    color="muted-foreground"
                                />
                            ) : null}
                            <RowLabel
                                label={row.label}
                                partial={row.partial}
                                variant="subheadline"
                                unverified={row.unverified}
                                testID={`dashboard-row-${name}-${row.key}`}
                            />
                        </View>
                        {row.cells.map((cell, i) => (
                            <Cell key={i} cell={cell} width={layout.figure} />
                        ))}
                    </View>
                );
                return (
                    <View key={row.key} className="border-b border-border">
                        {table.opens ? (
                            <Pressable
                                testID={`dashboard-row-${name}-${row.key}`}
                                accessibilityRole="button"
                                accessibilityState={{ expanded: row.open }}
                                accessibilityHint={say(dashboards(row.open ? 'table.close' : 'table.open'))}
                                onPress={() => actions.toggleRow(name, row.key)}
                                className="active:bg-accent"
                            >
                                {body}
                            </Pressable>
                        ) : (
                            body
                        )}
                        {row.detail === null ? null : (
                            <View className="mb-2 ml-5 rounded-lg bg-muted/50 p-2">
                                <Detail
                                    detail={row.detail}
                                    name={name}
                                    row={row.key}
                                    actions={actions}
                                    layout={layout}
                                />
                            </View>
                        )}
                    </View>
                );
            })}
            {table.excluded === null ? null : (
                <View className="flex-row gap-2 py-1.5" testID={`dashboard-table-${name}-excluded`}>
                    <Text variant="footnote" tone="muted" className="min-w-0" style={labelColumn}>
                        {say(dashboards('table.excluded'))}
                    </Text>
                    {table.excluded.map((cell, i) => (
                        <Cell key={i} cell={cell} width={layout.figure} />
                    ))}
                </View>
            )}
            {table.total === null ? null : (
                <View className="flex-row gap-2 pt-1.5" testID={`dashboard-table-${name}-total`}>
                    <Text variant="subheadline" weight="semibold" className="min-w-0" style={labelColumn}>
                        {say(dashboards('table.total'))}
                    </Text>
                    {table.total.map((cell, i) => (
                        <Cell key={i} cell={cell} width={layout.figure} />
                    ))}
                </View>
            )}
        </View>
    );
    return (
        <View
            className="gap-1"
            testID={`dashboard-table-${name}`}
            onLayout={(event) => setAvailable(Math.floor(event.nativeEvent.layout.width))}
        >
            {layout.scrolls ? (
                <ScrollView
                    horizontal
                    testID={`dashboard-table-${name}-scroll`}
                    showsHorizontalScrollIndicator
                    persistentScrollbar
                >
                    {grid}
                </ScrollView>
            ) : (
                grid
            )}
            {table.truncated === null ? null : (
                <Text variant="caption1" tone="muted">
                    {say(table.truncated)}
                </Text>
            )}
            <RecordedLines lines={table.recorded} testID={`dashboard-table-${name}-recorded`} />
        </View>
    );
}

function StatusPill({ status, label, name }: { status: CheckStatus | null; label: string; name: string }) {
    const look = useStatusColors(status ?? 'info');
    return (
        <View
            testID={`dashboard-pill-${name}`}
            className="flex-row items-center gap-1.5 self-start rounded-full px-3 py-1"
            style={{ backgroundColor: look.tint }}
        >
            <AppSymbol
                name={status === 'pass' ? 'circle-check' : status === 'fail' ? 'circle-alert' : 'circle-help'}
                size={14}
                color={{ value: look.ink }}
            />
            <Text variant="footnote" weight="medium" style={{ color: look.ink }}>
                {label}
            </Text>
        </View>
    );
}

export function CheckRow({
    status,
    label,
    line,
    dates = null,
}: {
    status: CheckStatus;
    label: string;
    line: string;
    dates?: string | null;
}) {
    const say = useSay();
    const look = useStatusColors(status);
    return (
        <View className="flex-row items-start gap-2" accessible>
            <AppSymbol
                name={status === 'pass' ? 'circle-check' : status === 'fail' ? 'circle-alert' : 'circle-help'}
                size={16}
                color={{ value: look.ink }}
            />
            <View className="min-w-0 flex-1 gap-0.5">
                <Text variant="subheadline" weight="medium">
                    {label}
                </Text>
                <Text variant="footnote" tone="muted">
                    {`${say(dashboards('checks.status', { context: status }))}. ${line}`}
                </Text>
                {dates === null ? null : (
                    <Text variant="footnote" tone="muted">
                        {dates}
                    </Text>
                )}
            </View>
        </View>
    );
}

export function DashboardBlock({ view, actions }: { view: BlockView; actions: BlockActions }) {
    const say = useSay();
    const scheme = useScheme();
    switch (view.kind) {
        case 'tiles':
            return (
                <Card
                    name={view.name}
                    title={view.title}
                    description={view.description}
                    kept={view.kept}
                    zone={view.zone}
                    dates={view.dates}
                >
                    {view.state !== null && view.state.kind !== 'empty' ? (
                        <StateLine state={view.state} view={view} actions={actions} />
                    ) : (
                        <Tiles
                            tiles={view.tiles}
                            name={view.name}
                            explain={(metric) => actions.explain(view.name, metric)}
                        />
                    )}
                </Card>
            );
        case 'chart':
            return (
                <Card
                    name={view.name}
                    title={view.title}
                    description={view.description}
                    badge={view.unverified ? say(dashboards('block.unverified')) : null}
                    kept={view.kept}
                    zone={view.zone}
                    dates={view.dates}
                >
                    {view.state !== null ? <StateLine state={view.state} view={view} actions={actions} /> : null}
                    {view.chart === null ? null : (
                        <>
                            <DashboardChart
                                name={view.name}
                                type={view.type}
                                chart={view.chart}
                                explain={
                                    view.explains.length === 0
                                        ? null
                                        : (row) => actions.explain(view.name, view.explains[0]!, row)
                                }
                            />
                            <RecordedLines
                                lines={view.chart.recorded}
                                testID={`dashboard-chart-${view.name}-recorded`}
                            />
                        </>
                    )}
                    {view.unverified && view.chart !== null ? (
                        <Text variant="footnote" tone="muted">
                            {say(dashboards('block.unverified-line'))}
                        </Text>
                    ) : null}
                </Card>
            );
        case 'table':
            return (
                <Card
                    name={view.name}
                    title={view.title}
                    description={view.description}
                    badge={view.unverified ? say(dashboards('block.unverified')) : null}
                    kept={view.kept}
                    zone={view.zone}
                    dates={view.dates}
                >
                    {view.state !== null ? <StateLine state={view.state} view={view} actions={actions} /> : null}
                    {view.table === null ? null : <Table table={view.table} name={view.name} actions={actions} />}
                </Card>
            );
        case 'checks':
            return (
                <Card
                    name={view.name}
                    title={view.title}
                    description={view.description}
                    kept={view.kept}
                    dates={view.dates}
                >
                    {view.state !== null ? <StateLine state={view.state} view={view} actions={actions} /> : null}
                    {view.checked === null ? null : (
                        <Text variant="footnote" tone="muted">
                            {say(view.checked)}
                        </Text>
                    )}
                    {view.checks.map((check) => (
                        <CheckRow
                            key={check.name}
                            status={check.status}
                            label={check.label}
                            line={say(check.line)}
                            dates={check.dates && say(check.dates)}
                        />
                    ))}
                    {view.gaps.length === 0 ? null : (
                        <View className="gap-1" testID={`dashboard-gaps-${view.name}`}>
                            <Text accessibilityRole="header" variant="footnote" weight="semibold">
                                {say(dashboards('checks.gaps'))}
                            </Text>
                            {view.gaps.map((gap, i) => (
                                <Text key={i} variant="footnote" tone="muted">
                                    {say(gap)}
                                </Text>
                            ))}
                        </View>
                    )}
                </Card>
            );
        case 'status':
            return (
                <Card
                    name={view.name}
                    title={view.title}
                    description={view.description}
                    kept={view.kept}
                    dates={view.dates}
                >
                    {view.state !== null ? (
                        <StateLine state={view.state} view={view} actions={actions} />
                    ) : (
                        <StatusPill status={view.status} label={say(view.pill)} name={view.name} />
                    )}
                </Card>
            );
        case 'text':
        case 'notes':
            return (
                <Card
                    name={view.name}
                    title={view.title}
                    description={view.description}
                    kept={view.kept}
                    dates={view.dates}
                >
                    <MarkdownBlock markdown={view.markdown} prose="page" />
                </Card>
            );
        case 'callout': {
            const look = STATUS_COLORS[scheme][view.tone === 'success' ? 'passed' : view.tone];
            return (
                // Not one element for a screen reader: iOS would join its sentences with commas ("yet., From …").
                <View
                    testID={`dashboard-block-${view.name}`}
                    className="gap-1 rounded-xl p-4"
                    style={{ backgroundColor: look[1], borderLeftWidth: 3, borderLeftColor: look[0] }}
                >
                    <Text variant="subheadline" weight="semibold" style={{ color: look[0] }}>
                        {`${say(dashboards('callout.tone', { context: view.tone }))}: ${view.lead}`}
                    </Text>
                    {view.markdown === null ? null : <MarkdownBlock markdown={view.markdown} prose="page" />}
                    {view.dates === null ? null : (
                        <Text variant="footnote" tone="muted" testID={`dashboard-block-${view.name}-dates`}>
                            {say(view.dates)}
                        </Text>
                    )}
                    {view.kept === null ? null : (
                        <Text variant="footnote" tone="muted" testID={`dashboard-block-${view.name}-kept`}>
                            {say(view.kept)}
                        </Text>
                    )}
                </View>
            );
        }
        case 'unsupported':
            return (
                <Card name={view.name} title={view.title} description={view.description}>
                    <Text tone="muted">{say(dashboards('block.unsupported'))}</Text>
                    <Button
                        variant="secondary"
                        icon="external-link"
                        label={say(dashboards('page.open-web'))}
                        onPress={actions.openWeb}
                        testID={`dashboard-block-${view.name}-web`}
                    />
                </Card>
            );
    }
}
