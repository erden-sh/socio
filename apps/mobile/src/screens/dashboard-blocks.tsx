import { Fragment, type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import {
    ActivityIndicator,
    Animated,
    Platform,
    Pressable,
    type ScrollViewInstance,
    useWindowDimensions,
    View,
} from 'react-native';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';

import type { CheckStatus } from '@socio/shared/dashboards/blocks';

import { useSay } from '../i18n/use-t';
import { dashboards, type Line as Said, webBlocks, type Words } from '../i18n/words';
import { CHART_COLORS, REST_COLORS, STATUS_COLORS } from '../shell/dashboard-chart';
import {
    type BlockState,
    type BlockView,
    type CellView,
    type ChangeView,
    type DetailView,
    type ExplainRow,
    TABLE_GAP,
    TABLE_NAME_LINES,
    TABLE_SHADE,
    type TableLayout,
    type TableRowView,
    tableLayout,
    type TableView,
    type TileView,
} from '../shell/dashboards';
import { FIGURE_FITS, isFigure, nameLines, textWidth, tileMinWidth, wordWidth } from '../shell/figure-widths';
import { useColors, useScheme } from '../theme/scheme';
import { AppSymbol, Button, Text } from '../ui';
import { cx } from '../ui/cx';
import { usePillIcon, usePillRadius } from '../ui/pill';
import { textMetrics, type TextStyleName } from '../ui/type-scale';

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
    readonly explain: (block: string, metric: string, row?: ExplainRow, comparison?: string) => void;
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
    /** Whose days its balances are recorded by, where they aren't the dashboard's, or were another zone's before. */
    zones?: readonly Words[];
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
            {props.zones?.map((zone, index) => (
                <Text key={index} variant="footnote" tone="muted" testID={`dashboard-block-${props.name}-zone`}>
                    {say(zone)}
                </Text>
            ))}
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

/** What is to be said of a block's figures: the days they are from, why some are missing, and what they leave out. A line each. */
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
                icon="info"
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
function tileSpoken(tile: TileView, say: (line: Said) => string): string {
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
        ...(tile.asOf ? [tile.asOf] : []),
        ...tile.recorded,
        ...(tile.partial ? [dashboards('block.partial')] : []),
        ...(tile.unverified ? [dashboards('block.unverified')] : []),
        ...(tile.warning ? [dashboards('block.warning')] : []),
    ]
        .map(say)
        .join(', ');
}

/** The size of the sign or the arrow beside a label: as tall as its text at every text size. */
const markSize = (fontScale: number) => Math.round(14 * Math.max(1, fontScale));

/** A text style's size in points as the reader's text size makes it. */
function useTextSize(): {
    readonly fontScale: number;
    readonly sizeOf: (style: TextStyleName) => number;
    /** How high one line of it is. */
    readonly lineOf: (style: TextStyleName) => number;
} {
    const { fontScale } = useWindowDimensions();
    const metrics = (style: TextStyleName) => textMetrics(style, fontScale, Platform.OS);
    return {
        fontScale,
        sizeOf: (style) => metrics(style).fontSize * fontScale,
        lineOf: (style) => metrics(style).lineHeight * fontScale,
    };
}

/** Tiles side by side while each has its value on one line, else one below the other. */
function Tiles(props: {
    tiles: readonly TileView[];
    name: string;
    explain: (metric: string, comparison?: string) => void;
}) {
    const { tiles, name, explain } = props;
    const { fontScale, sizeOf } = useTextSize();
    const [available, setAvailable] = useState(0);
    const values = tiles.map(({ value, empty }) => (empty ? '—' : value));
    const minWidth = tileMinWidth(available, values, sizeOf('title2'), fontScale);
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
    explain: (metric: string, comparison?: string) => void;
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
                    <AppSymbol name="info" size={markSize(fontScale)} color="muted-foreground" />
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
            {tile.asOf ? (
                <Text variant="caption1" tone="muted" testID={`dashboard-tile-${name}-${index}-as-of`}>
                    {say(tile.asOf)}
                </Text>
            ) : null}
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
            onPress={() => explain(metric, tile.comparison)}
        >
            {inside}
        </Pressable>
    );
}

/** `whole`: on as many lines as it takes. */
function Tag(props: { label: string; color?: string; testID?: string; whole?: boolean }) {
    const { label, color, testID } = props;
    return (
        <Text
            {...(props.whole ? {} : { numberOfLines: 1 })}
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

/** The names tapped to be read whole, by key: in rows a tap does nothing else on. */
function useWholeNames() {
    const [whole, setWhole] = useState<ReadonlySet<string>>(() => new Set());
    const toggle = (key: string) =>
        setWhole((now) => {
            const next = new Set(now);
            if (!next.delete(key)) {
                next.add(key);
            }
            return next;
        });
    return { whole, toggle };
}

/**
 * A table or detail row's name: `whole`, on as many lines as it takes, unless it is known not to fit two and
 * can be opened: then those, with an ellipsis. `nameLines` is an estimate; one too low costs a line, and never
 * cuts a name that nothing opens. Its Unverified tag goes under it, so the tag
 * never squeezes the name (#349).
 */
function RowLabel(props: {
    label: string;
    variant: 'subheadline' | 'footnote';
    /** Its period isn't whole, which stands under it, with how much of it counts. */
    partial: boolean;
    cut?: Words | undefined;
    unverified: boolean;
    /** Several values together: its name recedes. */
    other?: boolean;
    whole: boolean;
    /** How far down it starts, for its first line to stand beside a figure's larger one. */
    drop?: number;
    testID: string;
}) {
    const say = useSay();
    return (
        <View className="min-w-0 flex-1 items-start" {...(props.drop ? { style: { paddingTop: props.drop } } : {})}>
            <Text
                variant={props.variant}
                {...(props.other ? { tone: 'muted' as const } : {})}
                {...(props.whole ? {} : { numberOfLines: TABLE_NAME_LINES, ellipsizeMode: 'tail' })}
                // A line takes the words that fit it, as `nameLines` counts them.
                textBreakStrategy="simple"
                className="self-stretch"
                testID={`${props.testID}-label`}
            >
                {props.label}
            </Text>
            {props.partial ? (
                <Tag label={say(props.cut ?? dashboards('block.partial'))} testID={`${props.testID}-partial`} whole />
            ) : null}
            {props.unverified ? <UnverifiedTag testID={`${props.testID}-unverified`} /> : null}
        </View>
    );
}

/**
 * What a screen reader says for a row: its name, then its figures, each with the day it is from. Said in
 * so many words, since iOS reads what is drawn on top last: a name that stays in place over the figures.
 */
const lineSpoken = (name: string, cells: readonly CellView[], say: (words: CellView['text']) => string) =>
    [name, ...cells.map((cell) => say(cell.spoken ?? cell.text))].filter((part) => part !== '').join(', ');

/** "Dec 7 – Dec 13, 2026, Partial, 4 of 7 days". */
const periodName = ({ label, partial, cut }: TableRowView, say: (words: CellView['text']) => string) =>
    cut ? `${label}, ${say(cut)}` : partial ? say(dashboards('table.partial-row', { label })) : label;

/** The same for a table's or a detail's own row, with what is marked beside its name. */
const rowSpoken = (row: TableRowView, say: (words: CellView['text']) => string) => {
    const name = periodName(row, say);
    return lineSpoken(row.unverified ? `${name}, ${say(dashboards('block.unverified'))}` : name, row.cells, say);
};

/** A figure: its column's width, on one line and never cut, so every value reads whole; words may wrap. */
function Cell({ cell, width, other = false }: { cell: CellView; width: number; other?: boolean }) {
    const say = useSay();
    const color = useChangeColor(cell.tone ?? 'flat');
    const scheme = useScheme();
    const text = say(cell.text);
    return (
        <View className="items-end gap-0.5" style={{ width }}>
            <Text
                variant="subheadline"
                className="text-right"
                style={cell.tone === undefined ? undefined : { color }}
                {...(isFigure(text) ? FIGURE_FITS : {})}
            >
                {text}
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
                        style={{
                            width: `${Math.round(cell.share * 100)}%`,
                            backgroundColor: other ? REST_COLORS[scheme] : CHART_COLORS[scheme][0],
                        }}
                    />
                </View>
            )}
        </View>
    );
}

/**
 * A row's name and its figures: beside each other, or at large text the name over them, as wide as the
 * card. It stays where it is while the figures scroll (`scrolled`), under it where it is beside them: each
 * figure has its name in sight.
 */
function Line(props: {
    name: ReactNode;
    figures: ReactNode;
    layout: TableLayout;
    scrolled: Animated.Value | null;
    /** Which of the table's rows it is; a detail's stand close, without space of their own. */
    kind: 'head' | 'row' | 'total' | 'detail';
    /** How far the row stands in from the table's edge. */
    inset?: number;
    /** Its name takes more than one line: its figures stand beside the first. */
    tall?: boolean;
    /** What a screen reader says for the whole row; null where the button around it says it. */
    spoken: string | null;
}) {
    const { layout, scrolled, kind, inset = 0, spoken, tall = false } = props;
    const { card } = useColors();
    const align = tall ? 'items-start' : 'items-center';
    const said = spoken === null ? {} : { accessible: true, accessibilityLabel: spoken };
    const space = cx(
        kind === 'head' && 'border-b border-border pb-1.5',
        kind === 'row' && 'py-1.5',
        kind === 'total' && 'pt-1.5',
    );
    if (!layout.stacked) {
        return (
            <View className={cx('flex-row gap-2', align, space)} {...said}>
                {scrolled === null ? (
                    <View className={cx('min-w-0 flex-row gap-1', align)} style={{ width: layout.label - inset }}>
                        {props.name}
                    </View>
                ) : (
                    // On the card's own color, over the gap to the first figure too.
                    <Animated.View
                        style={{
                            zIndex: 1,
                            alignSelf: 'stretch',
                            width: layout.label + TABLE_GAP,
                            marginRight: -TABLE_GAP,
                            backgroundColor: card,
                            transform: [{ translateX: scrolled }],
                        }}
                        testID="dashboard-table-name"
                    >
                        <View
                            className={cx('min-w-0 flex-1 flex-row gap-1', align, inset > 0 && 'bg-muted/50')}
                            style={{ paddingLeft: inset, paddingRight: TABLE_GAP }}
                        >
                            {props.name}
                        </View>
                    </Animated.View>
                )}
                {props.figures}
            </View>
        );
    }
    return (
        <View className={cx('gap-1', space)} {...said}>
            <Animated.View style={[{ width: layout.label }, scrolled && { transform: [{ translateX: scrolled }] }]}>
                <View className={cx('min-w-0 flex-row items-center gap-1', inset > 0 && 'px-2')}>{props.name}</View>
            </Animated.View>
            <View className="flex-row gap-2">{props.figures}</View>
        </View>
    );
}

/** The shade over the right edge of a table that goes on behind it, as on the web: what it covers is cut, not whole. */
function EdgeShade({ name }: { name: string }) {
    const { foreground } = useColors();
    const id = `dashboard-table-${name}-shade`;
    return (
        <View
            pointerEvents="none"
            className="absolute top-0 right-0 bottom-0"
            style={{ width: TABLE_SHADE }}
            testID={id}
        >
            <Svg width="100%" height="100%">
                <Defs>
                    <LinearGradient id={id} x1="0" y1="0" x2="1" y2="0">
                        <Stop offset="0" stopColor={foreground} stopOpacity={0} />
                        <Stop offset="1" stopColor={foreground} stopOpacity={0.16} />
                    </LinearGradient>
                </Defs>
                <Rect width="100%" height="100%" fill={`url(#${id})`} />
            </Svg>
        </View>
    );
}

/** What an opened row says besides its figures: as wide as the card, and in sight wherever they are scrolled to. */
function DetailNote(props: { layout: TableLayout; scrolled: Animated.Value | null; children: ReactNode }) {
    const { layout, scrolled } = props;
    if (!layout.stacked && scrolled === null) {
        // As far from the right end of the row's box as its `pl-2` from the left; figures stand under their columns.
        return <View className="pr-2">{props.children}</View>;
    }
    return (
        <Animated.View
            style={[
                { width: layout.available, paddingLeft: layout.stacked ? 8 : DETAIL_INSET, paddingRight: TABLE_SHADE },
                scrolled && { transform: [{ translateX: scrolled }] },
            ]}
            testID="dashboard-detail-note"
        >
            {props.children}
        </Animated.View>
    );
}

/** A detail's names stand in from the row's (its box's `ml-5` and `pl-2`): their column gives that up, so its figures stand under the row's. */
const DETAIL_INSET = 20 + 8;

/** How long a row's detail may take before the row says what it waits for: without a connection it can be a minute. */
const DETAIL_SLOW_MS = 3_000;

/** A row's detail being read: a spinner, then with words. */
function DetailWaits() {
    const say = useSay();
    const [slow, setSlow] = useState(false);
    useEffect(() => {
        const timer = setTimeout(() => setSlow(true), DETAIL_SLOW_MS);
        return () => clearTimeout(timer);
    }, []);
    return (
        <View className="flex-row items-center gap-2">
            <ActivityIndicator size="small" />
            {slow ? (
                <Text variant="footnote" tone="muted" className="min-w-0 shrink">
                    {say(dashboards('table.waiting'))}
                </Text>
            ) : null}
        </View>
    );
}

function Detail(props: {
    detail: DetailView;
    name: string;
    row: string;
    actions: BlockActions;
    layout: TableLayout;
    scrolled: Animated.Value | null;
}) {
    const say = useSay();
    const { sizeOf, lineOf } = useTextSize();
    const { whole, toggle } = useWholeNames();
    const { detail, layout, scrolled } = props;
    if (detail.kind === 'loading') {
        return (
            <DetailNote layout={layout} scrolled={scrolled}>
                <DetailWaits />
            </DetailNote>
        );
    }
    if (detail.kind === 'empty') {
        return (
            <DetailNote layout={layout} scrolled={scrolled}>
                <Text variant="footnote" tone="muted">
                    {detail.lines.length === 0
                        ? say(dashboards('table.detail-empty'))
                        : detail.lines.map((line) => say(line)).join(' ')}
                </Text>
            </DetailNote>
        );
    }
    if (detail.kind === 'failed') {
        return (
            <DetailNote layout={layout} scrolled={scrolled}>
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
            </DetailNote>
        );
    }
    return (
        <View className="gap-1.5" testID={`dashboard-detail-${props.name}`}>
            {detail.rows.map((row) => {
                const lines = layout.stacked
                    ? 1
                    : nameLines(row.label, sizeOf('footnote'), layout.label - DETAIL_INSET);
                const cut = lines > TABLE_NAME_LINES;
                const spoken = rowSpoken(row, say);
                const testID = `dashboard-detail-${props.name}-${row.key}`;
                const line = (
                    <Line
                        layout={layout}
                        scrolled={scrolled}
                        kind="detail"
                        inset={DETAIL_INSET}
                        tall={lines > 1}
                        spoken={cut ? null : spoken}
                        name={
                            <RowLabel
                                label={row.label}
                                variant="footnote"
                                partial={row.partial}
                                cut={row.cut}
                                unverified={row.unverified}
                                whole={!cut || whole.has(row.key)}
                                {...(lines > 1 ? { drop: (lineOf('subheadline') - lineOf('footnote')) / 2 } : {})}
                                testID={testID}
                            />
                        }
                        figures={row.cells.map((cell, i) => (
                            <Cell key={i} cell={cell} width={layout.figure} />
                        ))}
                    />
                );
                return cut ? (
                    <Pressable
                        key={row.key}
                        testID={`${testID}-name`}
                        accessibilityLabel={spoken}
                        onPress={() => toggle(row.key)}
                    >
                        {line}
                    </Pressable>
                ) : (
                    <Fragment key={row.key}>{line}</Fragment>
                );
            })}
            {detail.truncated === null ? null : (
                <DetailNote layout={layout} scrolled={scrolled}>
                    <Text variant="caption1" tone="muted">
                        {say(detail.truncated)}
                    </Text>
                </DetailNote>
            )}
            {detail.recorded.length === 0 ? null : (
                <DetailNote layout={layout} scrolled={scrolled}>
                    <RecordedLines lines={detail.recorded} testID={`dashboard-detail-${props.name}-recorded`} />
                </DetailNote>
            )}
        </View>
    );
}

/** The room a table's names and figures take, those of its open rows too. */
function tableNeeds(
    table: TableView,
    size: { readonly figure: number; readonly head: number },
    say: (words: CellView['text']) => string,
    /** The size of the arrow beside them; 0 without. */
    mark: number,
): { readonly label: number; readonly word: number; readonly figure: number } {
    const details = table.rows.flatMap(({ detail }) => (detail?.kind === 'rows' ? detail.rows : []));
    const cells = [...table.rows, ...details].flatMap((row) => row.cells);
    const all = [...cells, ...(table.excluded ?? []), ...(table.total ?? [])];
    const figures = all.map(({ text }) => say(text));
    /** Under a figure, in a heading's size: the day it is from. */
    const days = all.flatMap(({ day }) => (day === undefined ? [] : [say(day)]));
    /** The chevron before a name, or a detail's inset; or the arrow and its gap. */
    const beside = table.opens ? DETAIL_INSET : mark > 0 ? mark + TABLE_GAP : 0;
    return {
        label: Math.max(
            wordWidth(say(dashboards('table.total')), size.figure),
            ...[...table.rows, ...details].map(({ label }) => textWidth(label, size.figure) + beside),
        ),
        word: Math.max(0, ...[...table.rows, ...details].map((row) => wordWidth(row.label, size.figure) + beside)),
        figure: Math.max(
            0,
            ...figures.map((text) => (isFigure(text) ? textWidth(text, size.figure) : wordWidth(text, size.figure))),
            ...[...table.columns, ...days].map((text) => wordWidth(text, size.head)),
        ),
    };
}

function Table(props: {
    table: TableView;
    name: string;
    actions: BlockActions;
    /** Asks how a row's figures are worked out: a link in an opened row, a tap on one that doesn't open. */
    explain: ((row: ExplainRow) => void) | null;
}) {
    const { table, name, actions, explain } = props;
    const say = useSay();
    // Every column fits its figures (`tableLayout`); past the card's width the table scrolls sideways,
    // its details, unverified row and total with it.
    const [available, setAvailable] = useState(0);
    const { fontScale, sizeOf, lineOf } = useTextSize();
    const { whole, toggle } = useWholeNames();
    const mark = explain === null || table.opens ? 0 : markSize(fontScale);
    const sized = tableLayout(available, table.columns.length, {
        ...tableNeeds(table, { figure: sizeOf('subheadline'), head: sizeOf('caption1') }, say, mark),
        fontScale,
    });
    const { scrolls, stacked, width } = sized;
    /**
     * The arrow of a row that opens how it is worked out stands at the row's end, in room the names give up. Where the
     * figures scroll or stand under it, it ends the name instead, which stays in sight.
     */
    const ends = mark > 0 && !scrolls && !stacked;
    const layout = ends ? { ...sized, label: sized.label - mark - TABLE_GAP } : sized;
    const [x] = useState(() => new Animated.Value(0));
    const [from, setFrom] = useState(0);
    // Once its columns change, such as when a row opens, it stays at the column it was at.
    const scroller = useRef<ScrollViewInstance>(null);
    const offset = useRef(from);
    useEffect(() => {
        offset.current = from;
    }, [from]);
    const step = layout.figure + TABLE_GAP;
    const stepBefore = useRef(step);
    useEffect(() => {
        const column = Math.round(offset.current / stepBefore.current);
        stepBefore.current = step;
        if (!scrolls) {
            x.setValue(0);
            setFrom(0);
        } else if (column > 0) {
            scroller.current?.scrollTo({ x: column * step, animated: false });
        }
    }, [x, scrolls, step]);
    const onScroll = useMemo(
        () =>
            Animated.event([{ nativeEvent: { contentOffset: { x } } }], {
                useNativeDriver: true,
                listener: (event: { nativeEvent: { contentOffset: { x: number } } }) =>
                    setFrom(Math.round(event.nativeEvent.contentOffset.x)),
            }),
        [x],
    );
    const scrolled = scrolls ? x : null;
    const row = { layout, scrolled };
    /** What stands beside a name or its row, and how far down for its middle to be the first line's. */
    const icon = markSize(fontScale);
    const iconTop = { marginTop: (lineOf('subheadline') - icon) / 2 };
    const nameRoom = layout.label - (table.opens || (mark > 0 && !ends) ? icon + 4 : 0);
    const cells = (of: readonly CellView[], other = false) =>
        of.map((cell, i) => <Cell key={i} cell={cell} width={layout.figure} other={other} />);
    const grid = (
        <View className="gap-1" style={{ width }}>
            <Line
                {...row}
                kind="head"
                spoken={[table.label, ...table.columns].join(', ')}
                name={
                    <Text
                        variant="caption1"
                        weight="medium"
                        tone="muted"
                        {...(stacked ? {} : { numberOfLines: 1, ellipsizeMode: 'tail' })}
                        className="min-w-0 flex-1"
                    >
                        {table.label}
                    </Text>
                }
                figures={table.columns.map((column) => (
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
            />
            {table.rows.map((one) => {
                const { asks } = one;
                const spoken = rowSpoken(one, say);
                const opens = table.opens && !one.other;
                const isButton = opens || (explain !== null && asks !== null);
                const lines = stacked || available === 0 ? 1 : nameLines(one.label, sizeOf('subheadline'), nameRoom);
                const tall = lines > 1;
                const cut = lines > TABLE_NAME_LINES;
                /** A tap has nothing else to do there: it shows the name whole. */
                const tapsName = cut && !isButton;
                // Names that stay in place cover a part of the row: it would light up beside them only.
                const pressed = cx((stacked || !scrolls) && 'active:bg-accent');
                const arrow = mark > 0 && asks !== null && (
                    <View style={tall ? iconTop : undefined} testID={`dashboard-row-${name}-${one.key}-arrow`}>
                        <AppSymbol name="chevron-right" size={icon} color="muted-foreground" />
                    </View>
                );
                const body = (
                    <Line
                        {...row}
                        kind="row"
                        tall={tall}
                        spoken={isButton || tapsName ? null : spoken}
                        name={
                            <>
                                {!table.opens ? null : (
                                    <View style={tall ? iconTop : undefined}>
                                        {opens ? (
                                            <AppSymbol
                                                name={one.open ? 'chevron-down' : 'chevron-right'}
                                                size={icon}
                                                color="muted-foreground"
                                            />
                                        ) : (
                                            // Several values together open to nothing; their name stands under the others.
                                            <View style={{ width: icon }} />
                                        )}
                                    </View>
                                )}
                                <RowLabel
                                    label={one.label}
                                    partial={one.partial}
                                    cut={one.cut}
                                    variant="subheadline"
                                    unverified={one.unverified}
                                    {...(one.other ? { other: true } : {})}
                                    whole={(!cut && available > 0) || stacked || (tapsName && whole.has(one.key))}
                                    testID={`dashboard-row-${name}-${one.key}`}
                                />
                                {ends ? null : arrow}
                            </>
                        }
                        figures={
                            <>
                                {cells(one.cells, one.other)}
                                {ends ? arrow : null}
                            </>
                        }
                    />
                );
                return (
                    <View key={one.key} className="border-b border-border">
                        {opens ? (
                            <Pressable
                                testID={`dashboard-row-${name}-${one.key}`}
                                accessibilityRole="button"
                                accessibilityLabel={spoken}
                                accessibilityState={{ expanded: one.open }}
                                accessibilityHint={say(dashboards(one.open ? 'table.close' : 'table.open'))}
                                onPress={() => actions.toggleRow(name, one.key)}
                                className={pressed}
                            >
                                {body}
                            </Pressable>
                        ) : explain !== null && asks !== null ? (
                            <Pressable
                                testID={`dashboard-row-${name}-${one.key}`}
                                accessibilityRole="button"
                                accessibilityLabel={spoken}
                                accessibilityHint={say(dashboards('tile.explains'))}
                                onPress={() => explain(asks)}
                                className={pressed}
                            >
                                {body}
                            </Pressable>
                        ) : tapsName ? (
                            <Pressable
                                testID={`dashboard-row-${name}-${one.key}`}
                                accessibilityLabel={spoken}
                                onPress={() => toggle(one.key)}
                                className={pressed}
                            >
                                {body}
                            </Pressable>
                        ) : (
                            body
                        )}
                        {one.detail === null ? null : (
                            <View
                                className={cx('mb-2 rounded-lg bg-muted/50 py-2', !stacked && !scrolls && 'ml-5 pl-2')}
                            >
                                {cut ? (
                                    <DetailNote {...row}>
                                        <Text
                                            variant="subheadline"
                                            weight="medium"
                                            className="pb-1.5"
                                            // The row says it already.
                                            accessibilityElementsHidden
                                            importantForAccessibility="no"
                                            testID={`dashboard-row-${name}-${one.key}-whole`}
                                        >
                                            {one.label}
                                        </Text>
                                    </DetailNote>
                                ) : null}
                                <Detail {...row} detail={one.detail} name={name} row={one.key} actions={actions} />
                                {explain === null || asks === null ? null : (
                                    <DetailNote {...row}>
                                        <Pressable
                                            testID={`dashboard-row-${name}-${one.key}-explain`}
                                            accessibilityRole="button"
                                            // Several rows may be open.
                                            accessibilityLabel={say(webBlocks('explain.name', { label: asks.title }))}
                                            onPress={() => explain(asks)}
                                            className="min-h-11 flex-row items-center gap-1.5 active:opacity-70"
                                        >
                                            <AppSymbol name="info" size={markSize(fontScale)} color="primary" />
                                            <Text variant="subheadline" tone="primary" className="min-w-0 shrink">
                                                {say(webBlocks('explain.title'))}
                                            </Text>
                                        </Pressable>
                                    </DetailNote>
                                )}
                            </View>
                        )}
                    </View>
                );
            })}
            {table.excluded === null ? null : (
                <View testID={`dashboard-table-${name}-excluded`}>
                    <Line
                        {...row}
                        kind="row"
                        spoken={lineSpoken(say(dashboards('table.excluded')), table.excluded, say)}
                        name={
                            <Text variant="footnote" tone="muted" className="min-w-0 flex-1">
                                {say(dashboards('table.excluded'))}
                            </Text>
                        }
                        figures={cells(table.excluded)}
                    />
                </View>
            )}
            {table.total === null ? null : (
                <View testID={`dashboard-table-${name}-total`}>
                    <Line
                        {...row}
                        kind="total"
                        spoken={lineSpoken(say(dashboards('table.total')), table.total, say)}
                        name={
                            <Text variant="subheadline" weight="semibold" className="min-w-0 flex-1">
                                {say(dashboards('table.total'))}
                            </Text>
                        }
                        figures={cells(table.total)}
                    />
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
            {scrolls ? (
                <View>
                    <Animated.ScrollView
                        ref={scroller}
                        horizontal
                        testID={`dashboard-table-${name}-scroll`}
                        showsHorizontalScrollIndicator
                        persistentScrollbar
                        // It comes to rest with whole figures in sight.
                        snapToOffsets={[...layout.stops]}
                        decelerationRate="fast"
                        onScroll={onScroll}
                        scrollEventThrottle={16}
                    >
                        {grid}
                    </Animated.ScrollView>
                    {available > 0 && from + available < width - 1 ? <EdgeShade name={name} /> : null}
                </View>
            ) : (
                grid
            )}
            {table.limited === null ? null : (
                <Text variant="caption1" tone="muted" testID={`dashboard-table-${name}-limited`}>
                    {say(table.limited)}
                </Text>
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
    const radius = usePillRadius('footnote', 4);
    const icon = usePillIcon(14);
    return (
        <View
            testID={`dashboard-pill-${name}`}
            className="flex-row items-center gap-1.5 self-start rounded-full px-3 py-1"
            style={[{ backgroundColor: look.tint }, radius]}
        >
            <AppSymbol
                name={status === 'pass' ? 'circle-check' : status === 'fail' ? 'circle-alert' : 'circle-help'}
                size={icon}
                color={{ value: look.ink }}
            />
            <Text
                className={radius ? 'shrink' : undefined}
                variant="footnote"
                weight="medium"
                style={{ color: look.ink }}
            >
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
    const [first] = view.explains;
    /** Of one of its rows or columns; the sheet has the block's other metrics. */
    const explain = first === undefined ? null : (row: ExplainRow) => actions.explain(view.name, first, row);
    switch (view.kind) {
        case 'tiles':
            return (
                <Card
                    name={view.name}
                    title={view.title}
                    description={view.description}
                    kept={view.kept}
                    zones={view.zones}
                    dates={view.dates}
                >
                    {view.state !== null && view.state.kind !== 'empty' ? (
                        <StateLine state={view.state} view={view} actions={actions} />
                    ) : (
                        <Tiles
                            tiles={view.tiles}
                            name={view.name}
                            explain={(metric, comparison) => actions.explain(view.name, metric, undefined, comparison)}
                        />
                    )}
                    <RecordedLines lines={view.recorded} testID={`dashboard-tiles-${view.name}-recorded`} />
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
                    zones={view.zones}
                    dates={view.dates}
                >
                    {view.state !== null ? <StateLine state={view.state} view={view} actions={actions} /> : null}
                    {view.chart === null ? null : (
                        <>
                            <DashboardChart name={view.name} type={view.type} chart={view.chart} explain={explain} />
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
                    zones={view.zones}
                    dates={view.dates}
                >
                    {view.state !== null ? <StateLine state={view.state} view={view} actions={actions} /> : null}
                    {view.table === null ? null : (
                        <Table table={view.table} name={view.name} actions={actions} explain={explain} />
                    )}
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
