import { type ReactNode, useState } from 'react';
import { Pressable, View } from 'react-native';
import Svg, { Circle, Defs, G, Line, Path, Pattern, Rect, Text as SvgText } from 'react-native-svg';

import { spokenNote } from '@socio/shared/dashboards/blocks';

import { useSay } from '../i18n/use-t';
import { dashboards, type Line as Said, webBlocks } from '../i18n/words';
import {
    CHART_COLORS,
    REST_COLORS,
    type ChartBar,
    chartGeometry,
    columnAt,
    STATUS_COLORS,
    COMPARISON_DASH,
    PARTIAL_DASH,
    DASHBOARD_CHART_HEIGHT,
    type SeriesMark,
    seriesLook,
    sparkGeometry,
} from '../shell/dashboard-chart';
import { type ChartColumn, type ChartView, type ExplainRow, legendRoom } from '../shell/dashboards';
import { useColors, useScheme } from '../theme/scheme';
import { Button, Text } from '../ui';

// A dashboard's bar or line chart (CB-452), drawn with react-native-svg from
// the geometry in src/shell/dashboard-chart.ts: the web's chart colors, each
// series with its pattern (bars) or dash (lines), so they are told apart
// without color, the comparison in gray, the y ticks and the x labels, and the
// legend under it. A tap says the nearest column's figures in the legend, and
// the same one again takes them away. One element for screen readers, with the
// chart's summary, which a swipe up or down moves along the columns.

/** A series' pattern in a bar: the web's marks (plugin-ui's patterns.tsx), drawn over its color. */
function MarkPattern(props: { id: string; mark: SeriesMark; color: string; ink: string }) {
    const { id, mark, color, ink } = props;
    if (mark === 'solid') {
        return null;
    }
    return (
        <Pattern id={id} width={6} height={6} patternUnits="userSpaceOnUse">
            <Rect width={6} height={6} fill={color} />
            {mark === 'hatch' ? <Path d="M0,6 L6,0" stroke={ink} strokeWidth={1.2} /> : null}
            {mark === 'back-hatch' ? <Path d="M0,0 L6,6" stroke={ink} strokeWidth={1.2} /> : null}
            {mark === 'cross' ? <Path d="M0,6 L6,0 M0,0 L6,6" stroke={ink} strokeWidth={0.9} /> : null}
            {mark === 'dots' ? <Circle cx={3} cy={3} r={1.1} fill={ink} /> : null}
            {mark === 'rings' ? <Circle cx={3} cy={3} r={1.6} fill="none" stroke={ink} strokeWidth={0.9} /> : null}
        </Pattern>
    );
}

const SWATCH = { width: 18, height: 10 } as const;

/** A series' mark in the legend: its color and pattern, or its line. */
function Swatch(props: { slot: number | 'comparison' | 'rest'; name: string; type: 'bar' | 'line'; other: boolean }) {
    const { slot, name, type, other } = props;
    const scheme = useScheme();
    const palette = CHART_COLORS[scheme];
    const gray = palette[4];
    const ink = useColors().card;
    if (slot === 'rest' || (other && slot !== 'comparison')) {
        const fill = REST_COLORS[scheme];
        return (
            <Svg {...SWATCH}>
                {type === 'line' ? (
                    <Circle cx={9} cy={5} r={3} fill={fill} />
                ) : (
                    <Rect width={18} height={10} rx={2} fill={fill} />
                )}
            </Svg>
        );
    }
    return (
        <Svg {...SWATCH}>
            <Defs>
                {slot === 'comparison' ? null : (
                    <MarkPattern
                        id={`${name}-l${slot}`}
                        mark={seriesLook(slot).mark}
                        color={palette[seriesLook(slot).color - 1]!}
                        ink={ink}
                    />
                )}
            </Defs>
            {slot === 'comparison' ? (
                <Line x1={0} x2={18} y1={5} y2={5} stroke={gray} strokeWidth={2} strokeDasharray={COMPARISON_DASH} />
            ) : type === 'line' ? (
                <Line
                    x1={0}
                    x2={18}
                    y1={5}
                    y2={5}
                    stroke={palette[seriesLook(slot).color - 1]}
                    strokeWidth={2}
                    strokeDasharray={seriesLook(slot).dash}
                />
            ) : (
                <Rect
                    width={18}
                    height={10}
                    rx={2}
                    fill={
                        seriesLook(slot).mark === 'solid'
                            ? palette[seriesLook(slot).color - 1]
                            : `url(#${name}-l${slot})`
                    }
                />
            )}
        </Svg>
    );
}

/** "Dec 2026, partial": a month that isn't over looks like a drop, so its name says it, as a table's row does. Not where its days do (`cut`). */
const columnTitle = ({ title, partial, cut }: ChartColumn): Said =>
    partial && !cut ? dashboards('table.partial-row', { label: title }) : title;

interface LegendProps {
    chart: ChartView;
    name: string;
    type: 'bar' | 'line';
}

/** What the legend says first: the hint, or the column's name; nothing where there is nothing to tap (`null`). */
function LegendTitle({ column }: { column: ChartColumn | undefined | null }) {
    const say = useSay();
    return (
        <View className="w-full shrink-0 flex-row flex-wrap items-baseline gap-x-2">
            {column === null ? null : column === undefined ? (
                <Text variant="footnote" tone="muted">
                    {say(dashboards('chart.tap'))}
                </Text>
            ) : (
                <Text variant="footnote" weight="semibold" style={TABULAR}>
                    {say(columnTitle(column))}
                </Text>
            )}
            {column?.cut ? (
                <Text variant="footnote" tone="muted" style={TABULAR}>
                    {say(column.cut)}
                </Text>
            ) : null}
            {column?.unverified ? (
                <Text variant="footnote" tone="muted">
                    {say(dashboards('block.unverified'))}
                </Text>
            ) : null}
        </View>
    );
}
/** Digits of one width, so that figures with as many of them take the same room (`legendRoom`). */
const TABULAR = { fontVariant: ['tabular-nums' as const] };

/** The series' names, with the figures of `column` and why one is missing; only the marks' places in a `room`. */
function LegendEntries({
    chart,
    name,
    type,
    column,
    room = false,
}: LegendProps & { column: ChartColumn | undefined | null; room?: boolean }) {
    const say = useSay();
    return (
        <View className="w-full shrink-0 gap-1">
            <View className="w-full shrink-0 flex-row flex-wrap gap-x-4 gap-y-1">
                {(column?.figures ?? chart.legend).map((entry) => (
                    <View key={String(entry.slot)} className="max-w-full flex-row items-center gap-1.5">
                        {entry.slot === 'total' ? null : room ? (
                            <View style={SWATCH} />
                        ) : (
                            <Swatch slot={entry.slot} name={name} type={type} other={column?.other === true} />
                        )}
                        <Text variant="footnote" tone="muted" className="shrink">
                            {say(entry.label)}
                            {'value' in entry ? (
                                <Text variant="footnote" weight="semibold" style={TABULAR}>
                                    {` ${entry.value}`}
                                </Text>
                            ) : null}
                            {'day' in entry && entry.day !== undefined ? (
                                <Text variant="footnote" tone="muted" style={TABULAR}>
                                    {` (${say(entry.day)})`}
                                </Text>
                            ) : null}
                        </Text>
                    </View>
                ))}
            </View>
            {column?.reasons.map((reason, i) => (
                <Text key={i} variant="footnote" tone="muted" style={TABULAR}>
                    {say(reason)}
                </Text>
            ))}
        </View>
    );
}

/** The legend under its hint, or with the figures of `column`; alone where there is nothing to tap (`null`). */
function Legend({ column, ...props }: LegendProps & { column: ChartColumn | undefined | null }) {
    return (
        <View className="gap-1">
            <LegendTitle column={column} />
            <LegendEntries {...props} column={column} />
        </View>
    );
}

/** Everything the legend can say, one over the other in a row as high as the highest. */
const Over = ({ children }: { children: ReactNode[] }) => (
    <View className="flex-row">
        {children.map((child, i) => (
            <View key={i} className="w-full shrink-0" style={i === 0 ? undefined : OVER}>
                {child}
            </View>
        ))}
    </View>
);
/** Over the one before it in a row. */
const OVER = { marginLeft: '-100%' } as const;

/**
 * The room the legend takes, unseen: the phone lays out every name and every column's figures, so
 * that nothing under the chart moves on a tap, whatever the width, the font and the text size.
 */
function Room(props: LegendProps) {
    const { titles, figures } = legendRoom(props.chart.columns);
    return (
        <View
            className="w-full shrink-0 gap-1 opacity-0"
            pointerEvents="none"
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            testID={`dashboard-chart-${props.name}-room`}
        >
            <Over>
                {[undefined, ...titles].map((column, i) => (
                    <LegendTitle key={i} column={column} />
                ))}
            </Over>
            <Over>
                {[undefined, ...figures].map((column, i) => (
                    <LegendEntries key={i} {...props} column={column} room />
                ))}
            </Over>
        </View>
    );
}

/** The legend, which says the figures of the column that was tapped, over the room for any column's. */
function Figures({ picked, ...legend }: LegendProps & { picked: ChartColumn | undefined }) {
    return (
        <View className="flex-row" testID={`dashboard-chart-${legend.name}-legend`}>
            <Room {...legend} />
            <View
                className="w-full shrink-0"
                style={OVER}
                // The chart says them itself, as its value.
                accessibilityElementsHidden
                importantForAccessibility="no-hide-descendants"
                testID={`dashboard-chart-${legend.name}-figures`}
            >
                <Legend {...legend} column={picked} />
            </View>
        </View>
    );
}

/** A column as a screen reader says it: "Nov 2026, partial. Sales $71,970. Refunds $3,158 (Nov 28)". */
function useSpoken() {
    const say = useSay();
    return (column: ChartColumn) =>
        [
            [
                say(columnTitle(column)),
                ...(column.cut ? [say(column.cut)] : []),
                ...(column.unverified ? [say(dashboards('block.unverified'))] : []),
            ].join(', '),
            ...column.figures.map(
                ({ label, value, day }) => `${say(label)} ${value}${day === undefined ? '' : ` (${say(day)})`}`,
            ),
            // Whole sentences, each with its own full stop.
            ...(column.reasons.length ? [column.reasons.map((reason) => say(reason)).join(' ')] : []),
        ].join('. ');
}

export function DashboardChart(props: {
    name: string;
    type: 'bar' | 'line';
    chart: ChartView;
    /** Asks how a column's figures are worked out; null on a chart without metrics. */
    explain: ((row: ExplainRow) => void) | null;
}) {
    const say = useSay();
    const { explain } = props;
    const scheme = useScheme();
    const colors = useColors();
    const palette = CHART_COLORS[scheme];
    const gray = palette[4];
    const warning = STATUS_COLORS[scheme].warning[0];
    // The page's background as the patterns' ink, so a hatch reads as gaps in the color.
    const ink = colors.card;
    const [width, setWidth] = useState(0);
    const spoken = useSpoken();
    const { chart } = props;
    const { columns } = chart;
    // Other dates have other columns: what was tapped is let go for good, not said of the one in its
    // place nor said again when the first ones are back. New figures of the same columns keep it.
    const named = JSON.stringify(columns.map(({ title }) => title));
    const [at, setAt] = useState<{ named: string; index: number | null }>({ named, index: null });
    if (at.named !== named) {
        setAt({ named, index: null });
    }
    const index = at.named === named ? at.index : null;
    const picked = index === null ? undefined : columns[index];
    const pick = (next: number | null) => setAt({ named, index: next });
    const geometry = width > 0 ? chartGeometry(chart.model, props.type, chart.stacked, width) : null;
    const drawn = geometry?.drawable === true;
    /** To the column before or after; from none, to the last or the first. */
    const step = (by: 1 | -1) => {
        const next = index === null ? (by === 1 ? 0 : columns.length - 1) : index + by;
        if (columns[next]) {
            pick(next);
        }
    };
    const rest = REST_COLORS[scheme];
    const fillOf = ({ slot, other }: ChartBar) => {
        const look = seriesLook(slot);
        return look.mark === 'solid'
            ? other
                ? rest
                : palette[look.color - 1]
            : `url(#${props.name}-${other ? 'r' : 'p'}${slot})`;
    };
    return (
        <View className="gap-2">
            <Pressable
                accessibilityRole={drawn ? 'adjustable' : 'image'}
                accessibilityLabel={
                    geometry?.drawable === false
                        ? `${say(chart.summary)}. ${say(dashboards('chart.undrawable'))}`
                        : say(chart.summary)
                }
                {...(drawn
                    ? {
                          accessibilityActions: [{ name: 'increment' }, { name: 'decrement' }],
                          onAccessibilityAction: ({ nativeEvent }: { nativeEvent: { actionName: string } }) =>
                              step(nativeEvent.actionName === 'increment' ? 1 : -1),
                          ...(picked ? { accessibilityValue: { text: spoken(picked) } } : {}),
                          // A scroll that starts on the chart is no tap: the page's own scrolling ends it.
                          onPress: ({ nativeEvent }: { nativeEvent: { locationX: number } }) => {
                              const next = columnAt(geometry, columns.length, nativeEvent.locationX);
                              if (next !== null) {
                                  pick(next === index ? null : next);
                              }
                          },
                      }
                    : {})}
                testID={`dashboard-chart-${props.name}`}
                style={{ height: DASHBOARD_CHART_HEIGHT }}
                onLayout={(event) => setWidth(Math.round(event.nativeEvent.layout.width))}
            >
                {geometry === null ? null : !geometry.drawable ? (
                    <View
                        className="flex-1 items-center justify-center px-4"
                        testID={`dashboard-chart-${props.name}-undrawable`}
                    >
                        <Text variant="footnote" tone="muted" className="text-center">
                            {say(dashboards('chart.undrawable'))}
                        </Text>
                    </View>
                ) : (
                    // The tap's place is counted from the chart, never from a bar in it.
                    <View pointerEvents="none">
                        <Svg width={geometry.width} height={geometry.height}>
                            {index === null ? null : (
                                <Rect
                                    testID={`dashboard-chart-${props.name}-picked`}
                                    x={geometry.left + geometry.band * index}
                                    y={geometry.top}
                                    width={geometry.band}
                                    height={geometry.bottom - geometry.top}
                                    {...(scheme === 'dark'
                                        ? // `muted` is hardly told from a dark card.
                                          { fill: colors['muted-foreground'], fillOpacity: 0.2 }
                                        : { fill: colors.muted })}
                                />
                            )}
                            <Defs>
                                {chart.model.series.flatMap((_, slot) => {
                                    const look = seriesLook(slot);
                                    const colors = [
                                        ['p', palette[look.color - 1]!],
                                        ...(chart.model.others ? [['r', rest]] : []),
                                    ];
                                    return colors.map(([kind, color]) => (
                                        <MarkPattern
                                            key={`${kind}${slot}`}
                                            id={`${props.name}-${kind}${slot}`}
                                            mark={look.mark}
                                            color={color!}
                                            ink={ink}
                                        />
                                    ));
                                })}
                            </Defs>
                            {geometry.ticks.map((tick) => (
                                <G key={tick.y}>
                                    <Line
                                        x1={geometry.left}
                                        x2={geometry.right}
                                        y1={tick.y}
                                        y2={tick.y}
                                        stroke={colors.border}
                                        strokeWidth={0.5}
                                    />
                                    <SvgText
                                        x={geometry.left - 6}
                                        y={tick.y + 3.5}
                                        fontSize={10}
                                        fill={colors['muted-foreground']}
                                        textAnchor="end"
                                    >
                                        {tick.label}
                                    </SvgText>
                                </G>
                            ))}
                            <Line
                                x1={geometry.left}
                                x2={geometry.right}
                                y1={geometry.zero}
                                y2={geometry.zero}
                                stroke={colors['muted-foreground']}
                                strokeWidth={0.75}
                            />
                            {geometry.bars.map((bar) => (
                                <Path
                                    key={`${bar.slot}-${bar.column}`}
                                    d={bar.path}
                                    fill={fillOf(bar)}
                                    opacity={bar.partial ? 0.55 : 1}
                                />
                            ))}
                            {geometry.lines.map((line) => {
                                const look = seriesLook(line.slot);
                                return (
                                    <G key={line.slot}>
                                        <Path
                                            d={line.path}
                                            fill="none"
                                            stroke={palette[look.color - 1]}
                                            strokeWidth={2}
                                            strokeDasharray={look.dash}
                                            strokeLinejoin="round"
                                            strokeLinecap="round"
                                        />
                                        {line.partial ? (
                                            // Flat ends: round ones would close its gaps.
                                            <Path
                                                d={line.partial}
                                                fill="none"
                                                stroke={palette[look.color - 1]}
                                                strokeWidth={2}
                                                strokeDasharray={PARTIAL_DASH}
                                            />
                                        ) : null}
                                        {line.dots.map((dot) => (
                                            <Circle
                                                key={dot.x}
                                                cx={dot.x}
                                                cy={dot.y}
                                                r={3}
                                                fill={palette[look.color - 1]}
                                            />
                                        ))}
                                        {line.rest.map((dot) => (
                                            <Circle key={dot.x} cx={dot.x} cy={dot.y} r={3.5} fill={rest} />
                                        ))}
                                    </G>
                                );
                            })}
                            {geometry.comparison?.kind === 'line' ? (
                                <G>
                                    <Path
                                        d={geometry.comparison.path}
                                        fill="none"
                                        stroke={gray}
                                        strokeWidth={1.5}
                                        strokeDasharray={COMPARISON_DASH}
                                    />
                                    {geometry.comparison.dots.map((dot) => (
                                        <Circle
                                            key={dot.x}
                                            cx={dot.x}
                                            cy={dot.y}
                                            r={2.5}
                                            fill="none"
                                            stroke={gray}
                                            strokeWidth={1.5}
                                        />
                                    ))}
                                </G>
                            ) : null}
                            {geometry.comparison?.kind === 'marks'
                                ? geometry.comparison.marks.map((mark, i) => (
                                      <Line
                                          key={i}
                                          x1={mark.x1}
                                          x2={mark.x2}
                                          y1={mark.y}
                                          y2={mark.y}
                                          stroke={gray}
                                          strokeWidth={2}
                                          strokeDasharray={COMPARISON_DASH}
                                      />
                                  ))
                                : null}
                            {geometry.unverified.map((x) => (
                                <Circle
                                    key={`unverified-${x}`}
                                    testID={`dashboard-chart-${props.name}-unverified-mark`}
                                    cx={x}
                                    cy={geometry.bottom + 5}
                                    r={2.5}
                                    fill={warning}
                                />
                            ))}
                            {geometry.labels.map((label) => (
                                <SvgText
                                    key={label.x}
                                    x={label.x}
                                    y={geometry.height - 8}
                                    fontSize={10}
                                    fill={colors['muted-foreground']}
                                    textAnchor="middle"
                                >
                                    {label.text}
                                </SvgText>
                            ))}
                        </Svg>
                    </View>
                )}
            </Pressable>
            {geometry?.drawable === false ? (
                <Legend chart={chart} name={props.name} type={props.type} column={null} />
            ) : (
                <Figures chart={chart} name={props.name} type={props.type} picked={picked} />
            )}
            {drawn && explain !== null ? (
                // Of the column that was tapped. There from the start, so that a tap moves nothing.
                <View className="items-start">
                    <Button
                        variant="secondary"
                        icon="info"
                        label={say(webBlocks('explain.title'))}
                        disabled={!picked?.asks}
                        onPress={() => picked?.asks && explain(picked.asks)}
                        testID={`dashboard-chart-${props.name}-explain`}
                    />
                </View>
            ) : null}
            {chart.limited === null ? null : (
                <Text variant="footnote" tone="muted" testID={`dashboard-chart-${props.name}-limited`}>
                    {say(chart.limited)}
                </Text>
            )}
            {chart.unverifiedNote === null ? null : (
                <View className="flex-row items-center gap-1.5" testID={`dashboard-chart-${props.name}-unverified`}>
                    <Svg width={6} height={6} importantForAccessibility="no-hide-descendants">
                        <Circle cx={3} cy={3} r={2.5} fill={warning} />
                    </Svg>
                    <Text variant="footnote" tone="muted" className="min-w-0 shrink">
                        {say(chart.unverifiedNote)}
                    </Text>
                </View>
            )}
            {chart.partialNote === null ? null : (
                <Text variant="footnote" tone="muted" accessibilityLabel={spokenNote(say(chart.partialNote))}>
                    {say(chart.partialNote)}
                </Text>
            )}
        </View>
    );
}

/** A tile's sparkline: the period's line from another block, its last point marked. */
export function Sparkline(props: { values: readonly (number | null)[]; color: string }) {
    const width = 96;
    const height = 28;
    const spark = sparkGeometry(props.values, width, height);
    if (spark === null) {
        return null;
    }
    return (
        <Svg width={width} height={height} importantForAccessibility="no-hide-descendants">
            <Path d={spark.path} fill="none" stroke={props.color} strokeWidth={1.5} strokeLinejoin="round" />
            <Circle cx={spark.last.x} cy={spark.last.y} r={2.5} fill={props.color} />
        </Svg>
    );
}
