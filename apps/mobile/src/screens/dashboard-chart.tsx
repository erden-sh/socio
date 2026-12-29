import { useState } from 'react';
import { View } from 'react-native';
import Svg, { Circle, Defs, G, Line, Path, Pattern, Rect, Text as SvgText } from 'react-native-svg';

import { spokenNote } from '@socio/shared/dashboards/blocks';

import { useSay } from '../i18n/use-t';
import { dashboards } from '../i18n/words';
import {
    CHART_COLORS,
    chartGeometry,
    STATUS_COLORS,
    COMPARISON_DASH,
    DASHBOARD_CHART_HEIGHT,
    type SeriesMark,
    seriesLook,
    sparkGeometry,
} from '../shell/dashboard-chart';
import type { ChartView } from '../shell/dashboards';
import { useColors, useScheme } from '../theme/scheme';
import { Text } from '../ui';

// A dashboard's bar or line chart (CB-452), drawn with react-native-svg from
// the geometry in src/shell/dashboard-chart.ts: the web's chart colors, each
// series with its pattern (bars) or dash (lines), so they are told apart
// without color, the comparison in gray, the y ticks and the x labels, and the
// legend under it. One element for screen readers, with the chart's summary.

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

export function DashboardChart(props: { name: string; type: 'bar' | 'line'; chart: ChartView }) {
    const say = useSay();
    const scheme = useScheme();
    const colors = useColors();
    const palette = CHART_COLORS[scheme];
    const gray = palette[4];
    const warning = STATUS_COLORS[scheme].warning[0];
    // The page's background as the patterns' ink, so a hatch reads as gaps in the color.
    const ink = colors.card;
    const [width, setWidth] = useState(0);
    const { chart } = props;
    const geometry = width > 0 ? chartGeometry(chart.model, props.type, chart.stacked, width) : null;
    const fillOf = (slot: number) => {
        const look = seriesLook(slot);
        return look.mark === 'solid' ? palette[look.color - 1] : `url(#${props.name}-p${slot})`;
    };
    return (
        <View className="gap-2">
            <View
                accessible
                accessibilityRole="image"
                accessibilityLabel={
                    geometry?.drawable === false
                        ? `${say(chart.summary)}. ${say(dashboards('chart.undrawable'))}`
                        : say(chart.summary)
                }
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
                    <Svg width={geometry.width} height={geometry.height}>
                        <Defs>
                            {chart.model.series.map((_, slot) => {
                                const look = seriesLook(slot);
                                return (
                                    <MarkPattern
                                        key={slot}
                                        id={`${props.name}-p${slot}`}
                                        mark={look.mark}
                                        color={palette[look.color - 1]!}
                                        ink={ink}
                                    />
                                );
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
                                fill={fillOf(bar.slot)}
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
                                    {line.dots.map((dot) => (
                                        <Circle
                                            key={dot.x}
                                            cx={dot.x}
                                            cy={dot.y}
                                            r={3}
                                            fill={palette[look.color - 1]}
                                        />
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
                )}
            </View>
            <View className="flex-row flex-wrap gap-x-4 gap-y-1" importantForAccessibility="no-hide-descendants">
                {chart.legend.map((entry) => (
                    <View key={String(entry.slot)} className="flex-row items-center gap-1.5">
                        <Svg width={18} height={10}>
                            <Defs>
                                {entry.slot === 'comparison' ? null : (
                                    <MarkPattern
                                        id={`${props.name}-l${entry.slot}`}
                                        mark={seriesLook(entry.slot).mark}
                                        color={palette[seriesLook(entry.slot).color - 1]!}
                                        ink={ink}
                                    />
                                )}
                            </Defs>
                            {entry.slot === 'comparison' ? (
                                <Line
                                    x1={0}
                                    x2={18}
                                    y1={5}
                                    y2={5}
                                    stroke={gray}
                                    strokeWidth={2}
                                    strokeDasharray={COMPARISON_DASH}
                                />
                            ) : props.type === 'line' ? (
                                <Line
                                    x1={0}
                                    x2={18}
                                    y1={5}
                                    y2={5}
                                    stroke={palette[seriesLook(entry.slot).color - 1]}
                                    strokeWidth={2}
                                    strokeDasharray={seriesLook(entry.slot).dash}
                                />
                            ) : (
                                <Rect
                                    width={18}
                                    height={10}
                                    rx={2}
                                    fill={
                                        seriesLook(entry.slot).mark === 'solid'
                                            ? palette[seriesLook(entry.slot).color - 1]
                                            : `url(#${props.name}-l${entry.slot})`
                                    }
                                />
                            )}
                        </Svg>
                        <Text variant="footnote" tone="muted">
                            {entry.label}
                        </Text>
                    </View>
                ))}
            </View>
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
