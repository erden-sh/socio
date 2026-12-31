import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type Ref } from 'react';

import { useTranslation } from '@socio/i18n/react';
import { axisLabels, type AxisLabel, chartCell, type ChartModel, figure, sumOf } from '@socio/shared/dashboards/blocks';
import { BLOCK_STEPS, barPath, niceTicks, PAGE_STEPS } from '@socio/shared/dashboards/scale';
import type { BucketCut, SpecCell } from '@socio/shared/dataset-query/result';
import { numberFormat } from '@socio/shared/locale';
import type { OpsBucket } from '@socio/shared/operations/operations';

import { COMPARISON_DASH, PatternDefs, REST_COLOR, seriesFill, seriesStroke, lineDash } from './patterns';

import { useInlinedOrOnDemand } from '@/i18n/on-demand';
import './series-chart.css';

/** One point: its label on the x axis and in the readout, and its value. */
export interface ChartPoint {
    label: string;
    /** Null leaves a gap (no bar; the line breaks). */
    value: number | null;
}

const compact = numberFormat({
    notation: 'compact',
    maximumFractionDigits: 1,
});
const full = numberFormat({ maximumFractionDigits: 4 });
const shorten = (text: string, max = 14) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

/** The single-series chart of a page's dataset view, a chat and Operations. */
interface PointsProps {
    points: readonly ChartPoint[];
    kind: 'bar' | 'line';
    /** What the chart is, for its accessible name. */
    label: string;
    /** What the axes are, for its description ("total by month"). */
    xName?: string;
    /** The x axis as a time bucket, named in the reader's language (instead of `xName`). */
    xBucket?: OpsBucket;
    yName: string;
    /** Long labels in a narrow chat stay inside the chart's width. */
    boundedTooltip?: boolean;
    /** Inline data keeps exact readouts and nonzero small axis labels. */
    exactNumbers?: boolean;
    model?: undefined;
}

/** A dashboard block's chart: several series, stacked or side by side, with a comparison. */
interface ModelProps {
    model: ChartModel;
    kind: 'bar' | 'line';
    label: string;
    /** The one-sentence description screen readers hear after the label. */
    summary: string;
    /** Bars of each column on top of each other (the default) or side by side. */
    stacked?: boolean;
    /** A value in full (tooltip, end label) and on the axis. */
    formatValue: (value: number) => string;
    /** An axis tick; `fractionDigits` (1 by default) is how many digits it keeps after the point. */
    formatTick: (value: number, fractionDigits?: number) => string;
    /** The tooltip's words, in the reader's language. */
    words: TooltipWords;
    /** Asks how a column is worked out, of one series when it is pointed at; where `can` says there is an answer. */
    explain?: {
        can: (index: number) => boolean;
        open: (index: number, series: number | undefined, from: SVGSVGElement) => void;
        words: ExplainWords;
    };
    points?: undefined;
}

export interface TooltipWords {
    total: string;
    partial: string;
    /** Instead of `partial`, where it is known how many of a column's days count. */
    partialDays?: (cut: BucketCut) => string;
    unverified: string;
    /** "+6.3% vs last year", for a column's total against its comparison. */
    versus: (current: SpecCell, previous: SpecCell) => string | null;
}

const partialWord = (model: ChartModel, index: number, words: TooltipWords) => {
    const cut = model.cuts?.[index];
    return (cut && words.partialDays?.(cut)) ?? words.partial;
};

export interface ExplainWords {
    /** The tooltip's last line, for a mouse and for the keyboard, and its button on touch. */
    click: string;
    enter: string;
    button: string;
    /** What the keys do, for screen readers. */
    keys: string;
}

/**
 * A bar or line chart in plain SVG, no chart library; light and dark
 * come from the theme's chart tokens. It fills its box's width; pointer
 * and arrow keys move a readout along the columns.
 *
 * With `points` it draws one series: a page's dataset view, a chat's
 * chart and the Operations dashboard. Its own words (the description,
 * the readout's "No value") are `charts`'s: inlined by the Operations
 * pages, loaded on demand elsewhere; until they are in, its accessible
 * name is the label alone.
 *
 * With `model` it draws a dashboard block's chart (CB-452): up to six
 * series, each with its color and fill pattern (stacked bars always
 * patterned), a comparison window in gray, the partial period hatched,
 * a tooltip that lists every figure of the column, a live region that
 * reads it out, and sideways scrolling only when a column gets too narrow
 * to read (a bar under 6px, line points under 12px apart).
 */
/** The narrowest a block's bar is drawn, and the closest its line's points come, before it scrolls. */
const MIN_BAR = 6;
/** The least that shows of a chart, in px, for the box of a tapped column to stand beside it wherever it is. */
const BESIDE_TAPPED = 560;
const MIN_POINT_GAP = 12;

/** The most fraction digits an axis tries to tell its neighboring ticks apart. */
const MAX_TICK_DIGITS = 8;
/** The widest the value axis' labels may make the left margin. */
const MAX_AXIS_ROOM = 160;

/**
 * The axis' tick labels, all different: where neighbors format the same (a narrow
 * range of huge values reads "89T" twice), more fraction digits are tried up to a
 * limit, and if they still repeat, the repeated labels are left out (the gridline stays).
 */
export function tickLabelsOf(ticks: readonly number[], format: (value: number, fractionDigits?: number) => string) {
    let labels = ticks.map((tick) => format(tick));
    for (let digits = 2; digits <= MAX_TICK_DIGITS && new Set(labels).size < labels.length; digits++) {
        labels = ticks.map((tick) => format(tick, digits));
    }
    const seen = new Set<string>();
    return labels.map((label) => {
        if (seen.has(label)) {
            return '';
        }
        seen.add(label);
        return label;
    });
}

export function SeriesChart(props: PointsProps | ModelProps) {
    const { t } = useTranslation(['charts']);
    const worded = useInlinedOrOnDemand(['charts']);
    const id = useId().replace(/:/g, '');
    const box = useRef<HTMLDivElement>(null);
    const [width, setWidth] = useState(640);
    const [active, setActive] = useState<number | null>(null);
    /** What chose the column: a tap's tooltip stays, with a button, until a tap elsewhere. */
    const [by, setBy] = useState<'mouse' | 'touch' | 'keys'>('mouse');
    /** A mouse is over the plot, not over the axes beside it. */
    const [inside, setInside] = useState(false);
    useEffect(() => {
        const element = box.current;
        if (!element || typeof ResizeObserver === 'undefined') {
            return;
        }
        const observer = new ResizeObserver(([entry]) => {
            const next = Math.round(entry.contentRect.width);
            if (next > 0) {
                setWidth(next);
            }
        });
        observer.observe(element);
        return () => observer.disconnect();
    }, []);

    const block = props.model !== undefined;
    // Keyboard moves keep the focused column in view when the chart scrolls.
    useEffect(() => {
        const element = box.current;
        if (!block || active === null || !element || element.scrollWidth <= element.clientWidth) {
            return;
        }
        const at = cx(active);
        if (at < element.scrollLeft + 24 || at > element.scrollLeft + element.clientWidth - 24) {
            element.scrollLeft = at - element.clientWidth / 2;
        }
        // oxlint-disable-next-line react/exhaustive-deps -- cx follows the render; only a move scrolls.
    }, [active, block]);
    // A block's tooltip stays inside the visible part of a chart that scrolls sideways.
    const tip = useRef<HTMLDivElement>(null);
    const drawing = useRef<SVGSVGElement>(null);
    const tapped = by === 'touch' && active !== null;
    const held = tapped ? active : null;
    /**
     * The column a tap held when the touch there is now began: tapped again, it is let go. Undefined between
     * touches, and for a tap that some phones send as a click alone.
     */
    const chosen = useRef<number | null | undefined>(undefined);
    /** Under the chart, where beside the column it would cover it. */
    const below = block && tapped && width < BESIDE_TAPPED;
    useEffect(() => {
        if (!tapped) {
            return;
        }
        const elsewhere = ({ target }: Event) => {
            if (!drawing.current?.contains(target as Node) && !tip.current?.contains(target as Node)) {
                setActive(null);
            }
        };
        document.addEventListener('pointerdown', elsewhere);
        document.addEventListener('click', elsewhere);
        return () => {
            document.removeEventListener('pointerdown', elsewhere);
            document.removeEventListener('click', elsewhere);
        };
    }, [tapped]);
    const [tipLeft, setTipLeft] = useState<number | null>(null);
    const [scrolled, setScrolled] = useState(0);
    useLayoutEffect(() => {
        if (!block || active === null) {
            setTipLeft(null);
            return;
        }
        setTipLeft(placeTip(active, tip.current?.offsetWidth || 180));
        if (below) {
            tip.current?.scrollIntoView?.({ block: 'nearest' });
        }
        // oxlint-disable-next-line react/exhaustive-deps -- placeTip follows the render; these move the tooltip.
    }, [active, below, block, scrolled, width]);
    const { kind } = props;
    const exact = !block && props.exactNumbers;
    // Each column's values, bottom of a stack first, and the comparison.
    const series = block ? props.model.series : [{ label: props.yName, values: props.points.map((p) => p.value) }];
    const comparison = block ? props.model.comparison : undefined;
    const labels = block ? props.model.labels : props.points.map((point) => point.label);
    const dated = block && props.model.years !== undefined;
    const partial = block ? props.model.partial : [];
    const others = block ? props.model.others : undefined;
    /** What a line goes through: several values together are no next point of it, but a dot of their own. */
    const lined = (points: readonly (number | null)[]) =>
        others ? points.map((value, i) => (others[i] ? null : value)) : points;
    const together = (points: readonly (number | null)[]) =>
        others ? points.flatMap((value, i) => (others[i] && value != null ? [{ i, value }] : [])) : [];
    const count = labels.length;
    // A refreshed answer can have fewer columns than the one a tooltip was open on.
    if (active !== null && active >= count) {
        setActive(null);
    }
    const stacked = block && kind === 'bar' && props.stacked !== false && series.length > 1;

    const formatTick = block
        ? props.formatTick
        : exact
          ? (value: number, fractionDigits = 1) => {
                const rounded = Number(value.toPrecision(3 + fractionDigits));
                return rounded !== 0 && Math.abs(rounded) < 0.001 ? rounded.toExponential() : String(rounded);
            }
          : (value: number, fractionDigits = 1) =>
                fractionDigits === 1
                    ? compact.format(value)
                    : numberFormat({ notation: 'compact', maximumFractionDigits: fractionDigits }).format(value);
    const formatReadout = exact ? (value: number) => String(value) : (value: number) => full.format(value);
    const formatRange = exact ? (value: number) => String(value) : (value: number) => compact.format(value);

    // The extent the axis covers: stacks sum their positive and negative parts apart.
    const extent: number[] = [];
    for (let i = 0; i < count; i++) {
        if (stacked) {
            let up = 0;
            let down = 0;
            for (const s of series) {
                const v = s.values[i] ?? 0;
                if (v >= 0) {
                    up += v;
                } else {
                    down += v;
                }
            }
            extent.push(up, down);
        } else {
            for (const s of series) {
                const v = s.values[i];
                if (v !== null && v !== undefined) {
                    extent.push(v);
                }
            }
        }
        const c = comparison?.values[i];
        if (c !== null && c !== undefined) {
            extent.push(c);
        }
    }
    const values = series.flatMap((s) => s.values).filter((value): value is number => value !== null);

    const ticks = niceTicks(Math.min(0, ...extent), Math.max(0, ...extent), 4, block ? BLOCK_STEPS : PAGE_STEPS);
    const lo = ticks[0];
    const hi = ticks[ticks.length - 1];
    const tickLabels = tickLabelsOf(ticks, formatTick);

    const height = block ? 260 : 240;
    // The left margin holds the longest tick label (11px text, about 6.5px a character, an
    // 8px gap and 4px to spare), so a long label (a sign, many digits, a currency) isn't clipped.
    const margin = {
        top: 12,
        right: block && kind === 'line' ? 56 : 16,
        bottom: 30,
        left: Math.min(
            MAX_AXIS_ROOM,
            Math.max(52, Math.ceil(Math.max(0, ...tickLabels.map((l) => l.length)) * 6.5) + 12),
        ),
    };
    const groups = stacked ? 1 : series.length;
    const perBand = groups + (comparison ? 1 : 0);
    // A block fits its box and thins its labels; it scrolls sideways only when a
    // column would be too narrow to read: a line's point under 12px apart, a
    // bar under 6px wide (bars take 72% of their column).
    // A line's points have one gap fewer than points; bars a column each.
    const room = kind === 'line' ? Math.max(0, count - 1) * MIN_POINT_GAP : count * ((perBand * MIN_BAR) / 0.72);
    const drawn = block ? Math.max(width, Math.ceil(margin.left + margin.right + room)) : width;
    const inner = {
        w: Math.max(40, drawn - margin.left - margin.right),
        h: height - margin.top - margin.bottom,
    };
    // The plain ratio, unless `hi - lo` overflows (data near ±Number.MAX_VALUE): then by halves,
    // which would underflow small subnormals. Never nonfinite.
    const span = hi - lo;
    const halves = !Number.isFinite(span);
    const halfSpan = hi / 2 - lo / 2 || 1;
    const sy = (v: number) => {
        const ratio = halves ? (v / 2 - lo / 2) / halfSpan : (v - lo) / (span || 1);
        const y = margin.top + inner.h - ratio * inner.h;
        return Number.isFinite(y) ? y : margin.top + inner.h;
    };
    // A stack's total past what a number holds: there is no scale to draw it on.
    const tooLarge = extent.some((value) => !Number.isFinite(value));
    const band = inner.w / Math.max(1, count);
    const cx = (i: number) =>
        kind === 'bar'
            ? margin.left + band * (i + 0.5)
            : margin.left + (count === 1 ? inner.w / 2 : (inner.w * i) / (count - 1));
    const barWidth = block
        ? Math.max(MIN_BAR, Math.min(comparison || groups > 1 ? 18 : 26, (band * 0.72) / perBand))
        : Math.max(1, Math.min(24, band - 2));
    // A block's labels get the room their longest needs (11px text, about 6.5px a character).
    const labelRoom = block
        ? Math.max(44, Math.max(0, ...labels.map((text) => shorten(text).length + 1)) * 6.5 + 12)
        : 72;
    const every = Math.max(1, Math.ceil(count / Math.floor(inner.w / labelRoom)));
    /** Where a label goes. A line's end points sit on the plot's edges: their labels stay inside it. */
    const labelAt = ({ i, text }: AxisLabel) => {
        const room = (text.length + 1) * 6.5;
        const ends = kind === 'line' && count > 1;
        const anchor = ends && i === 0 ? 'start' : ends && i === count - 1 ? 'end' : 'middle';
        // One that says its year is longer than its column: it stays inside the chart.
        const x = anchor !== 'middle' || !dated ? cx(i) : Math.max(room / 2, Math.min(cx(i), drawn - room / 2));
        const left = anchor === 'start' ? x : anchor === 'end' ? x - room : x - room / 2;
        return { x, anchor, left, right: left + room } as const;
    };
    const xLabels = block
        ? axisLabels(props.model, every, (shown) =>
              shown.every((label, n) => n === 0 || labelAt(shown[n - 1]!).right <= labelAt(label).left),
          )
        : labels.flatMap((text, i) => (i % every ? [] : [{ i, text }]));
    const zero = sy(0);

    /**
     * A series' line, broken where a value is missing. With `splitPartial`, the step into a
     * partial bucket is left out (it's drawn dashed apart), but the line goes on from it.
     */
    const linePath = (points: readonly (number | null)[], splitPartial: boolean) => {
        const segments: string[] = [];
        let open = false;
        points.forEach((value, i) => {
            if (value === null || value === undefined) {
                open = false;
                return;
            }
            const restart = !open || (splitPartial && partial[i] && i > 0);
            segments.push(`${restart ? 'M' : 'L'}${cx(i).toFixed(1)},${sy(value).toFixed(1)}`);
            open = true;
        });
        return segments.join('');
    };
    /** The wash under a lone series' line: one shape for each run of values, none across a gap. */
    const areaPath = (points: readonly (number | null)[]) => {
        const runs: [number, number][][] = [[]];
        points.forEach((value, i) => {
            if (value === null || value === undefined) {
                runs.push([]);
            } else {
                runs.at(-1)!.push([cx(i), sy(value)]);
            }
        });
        return runs
            .filter((run) => run.length > 1)
            .map((run) => {
                const edge = run.map(([px, py]) => `L${px.toFixed(1)},${py.toFixed(1)}`).join('');
                return `M${run[0]![0].toFixed(1)},${zero}${edge}L${run.at(-1)![0].toFixed(1)},${zero}Z`;
            })
            .join('');
    };
    /** Values with a gap on both sides: no line reaches them, so they get a dot. */
    const isolated = (points: readonly (number | null)[]) =>
        points.flatMap((value, i) =>
            value === null || value === undefined || points[i - 1] != null || points[i + 1] != null ? [] : [i],
        );
    const pick = (clientX: number, rect: DOMRect) => {
        const px = ((clientX - rect.left) / rect.width) * drawn;
        const i =
            kind === 'bar'
                ? Math.floor((px - margin.left) / band)
                : Math.round(((px - margin.left) / inner.w) * Math.max(1, count - 1));
        const index = Math.max(0, Math.min(count - 1, i));
        setActive(index);
        return { index, inside: px >= margin.left && px <= margin.left + inner.w };
    };
    const explain = block ? props.explain : undefined;
    /** The column that is chosen, when it can be asked about. */
    const asks = explain && active !== null && explain.can(active) ? active : undefined;
    const step = (key: string) => {
        if (key === 'Home' || key === 'End') {
            setActive(key === 'Home' ? 0 : count - 1);
            return;
        }
        const by = key === 'ArrowRight' ? 1 : -1;
        setActive((current) => Math.max(0, Math.min(count - 1, (current ?? (by > 0 ? -1 : count)) + by)));
    };

    const x = block ? '' : props.xBucket ? t('charts:bucket', { context: props.xBucket }) : (props.xName ?? '');
    const name = block
        ? `${props.label}: ${props.summary}`
        : worded
          ? t('charts:described', {
                label: props.label,
                summary: values.length
                    ? t('charts:summary', {
                          context: kind,
                          count,
                          y: props.yName,
                          x,
                          min: formatRange(Math.min(...values)),
                          max: formatRange(Math.max(...values)),
                      })
                    : t('charts:empty', { context: kind, y: props.yName, x }),
            })
          : props.label;

    const svg = (
        <svg
            role="img"
            aria-label={name}
            tabIndex={0}
            width={block ? drawn : '100%'}
            height={height}
            viewBox={`0 0 ${drawn} ${height}`}
            data-chart={kind}
            data-tapped={tapped || undefined}
            ref={drawing}
            {...(explain
                ? {
                      'aria-describedby': `${id}-keys`,
                      style: asks !== undefined && by === 'mouse' && inside ? { cursor: 'pointer' } : undefined,
                  }
                : {})}
            onPointerDown={() => {
                chosen.current = held;
            }}
            onPointerMove={(event) => {
                if (event.pointerType === 'touch' && chosen.current === undefined) {
                    chosen.current = held;
                }
                setBy(event.pointerType === 'touch' ? 'touch' : 'mouse');
                setInside(pick(event.clientX, event.currentTarget.getBoundingClientRect()).inside);
            }}
            onPointerLeave={(event) => {
                // A finger that lifts leaves too: what it tapped stays, to be read.
                if (event.pointerType !== 'touch') {
                    setActive(null);
                }
            }}
            // The finger scrolls the page.
            onPointerCancel={() => {
                setActive(null);
                chosen.current = undefined;
            }}
            onClick={(event) => {
                const touched = (event.nativeEvent as PointerEvent).pointerType === 'touch';
                const before = chosen.current === undefined ? held : chosen.current;
                chosen.current = undefined;
                if (!touched && !explain) {
                    return;
                }
                const at = pick(event.clientX, event.currentTarget.getBoundingClientRect());
                if (touched) {
                    setBy('touch');
                    if (at.index === before) {
                        setActive(null);
                    }
                } else if (explain && at.inside && explain.can(at.index)) {
                    const mark = (event.target as Element).closest('[data-series]')?.getAttribute('data-series');
                    explain.open(at.index, mark ? Number(mark) : undefined, event.currentTarget);
                }
            }}
            onBlur={() => {
                // The tooltip's button takes the focus when it is tapped.
                if (!tapped) {
                    setActive(null);
                }
            }}
            onKeyDown={(event) => {
                if (block && event.key === 'Escape') {
                    setActive(null);
                    return;
                }
                if (event.key === 'Enter' && asks !== undefined) {
                    event.preventDefault();
                    explain!.open(asks, undefined, event.currentTarget);
                    return;
                }
                const keys = block ? ['ArrowRight', 'ArrowLeft', 'Home', 'End'] : ['ArrowRight', 'ArrowLeft'];
                if (!keys.includes(event.key)) {
                    return;
                }
                event.preventDefault();
                setBy('keys');
                step(event.key);
            }}
        >
            {block && <PatternDefs id={id} rest={!!others} />}
            {block && active !== null && kind === 'bar' && (
                <rect
                    className="hover-band"
                    x={margin.left + band * active}
                    y={margin.top}
                    width={band}
                    height={inner.h}
                />
            )}
            <g className="grid">
                {ticks.map((tick, ti) => (
                    <g key={tick}>
                        <line x1={margin.left} x2={margin.left + inner.w} y1={sy(tick)} y2={sy(tick)} />
                        <text x={margin.left - 8} y={sy(tick)} dy="0.32em" textAnchor="end">
                            {tickLabels[ti]}
                        </text>
                    </g>
                ))}
            </g>
            <g className="x-labels">
                {xLabels.map((label) => {
                    const { x, anchor } = labelAt(label);
                    return (
                        <text key={label.i} x={x} y={height - 10} textAnchor={anchor}>
                            {(dated ? label.text : shorten(label.text)) + (partial[label.i] ? '*' : '')}
                        </text>
                    );
                })}
            </g>
            {kind === 'bar' ? (
                <g className="marks">
                    {block
                        ? labels.map((_, i) => {
                              const center = cx(i);
                              const slots = groups + (comparison ? 1 : 0);
                              const left = center - (slots * barWidth + (slots - 1) * 2) / 2;
                              const marks = [];
                              let up = 0;
                              let down = 0;
                              const top = stacked
                                  ? series.reduce((last, s, si) => ((s.values[i] ?? 0) > 0 ? si : last), -1)
                                  : -1;
                              const bottom = stacked
                                  ? series.reduce((last, s, si) => ((s.values[i] ?? 0) < 0 ? si : last), -1)
                                  : -1;
                              for (const [si, s] of series.entries()) {
                                  const v = s.values[i];
                                  if (v === null || v === undefined || v === 0) {
                                      continue;
                                  }
                                  const bx = stacked ? left : left + si * (barWidth + 2);
                                  let d: string;
                                  if (stacked) {
                                      const from = v > 0 ? up : down;
                                      const to = from + v;
                                      // A 2px gap in the surface's color between stacked segments.
                                      // Never more than half the segment, so a thin one keeps its shape.
                                      const room = Math.min(2, Math.abs(sy(to) - sy(from)) / 2);
                                      const gap = from !== 0 ? (v > 0 ? -room : room) : 0;
                                      const y0 = sy(from) + gap;
                                      d =
                                          si === top || si === bottom
                                              ? barPath(bx, y0, sy(to), barWidth, 2)
                                              : `M${bx},${y0}V${sy(to)}H${bx + barWidth}V${y0}Z`;
                                      if (v > 0) {
                                          up = to;
                                      } else {
                                          down = to;
                                      }
                                  } else {
                                      d = barPath(bx, zero, sy(v), barWidth, 2);
                                  }
                                  const fill = seriesFill(id, si, others?.[i]);
                                  marks.push(<path key={si} d={d} style={{ fill }} data-series={si} />);
                                  if (partial[i]) {
                                      marks.push(
                                          <path
                                              key={`${si}-p`}
                                              d={d}
                                              className="partial"
                                              style={{ fill: `url(#${id}-partial)` }}
                                          />,
                                      );
                                  }
                              }
                              const c = comparison?.values[i];
                              if (c !== null && c !== undefined && c !== 0) {
                                  marks.push(
                                      <path
                                          key="c"
                                          className="comparison"
                                          // Inset by half the outline, so it stays inside the bar; never past zero.
                                          d={barPath(
                                              left + groups * (barWidth + 2) + 0.75,
                                              zero,
                                              sy(c) +
                                                  Math.sign(zero - sy(c)) * Math.min(0.75, Math.abs(zero - sy(c)) / 2),
                                              barWidth - 1.5,
                                              2,
                                          )}
                                      />,
                                  );
                              }
                              return (
                                  <g key={i} data-column={i}>
                                      {marks}
                                  </g>
                              );
                          })
                        : series[0]!.values.map((value, i) =>
                              value === null ? null : (
                                  <path
                                      key={i}
                                      data-active={i === active || undefined}
                                      d={barPath(cx(i) - barWidth / 2, zero, sy(value), barWidth)}
                                  />
                              ),
                          )}
                </g>
            ) : (
                <g className="marks">
                    {active !== null && (
                        <line
                            className="crosshair"
                            x1={cx(active)}
                            x2={cx(active)}
                            y1={margin.top}
                            y2={margin.top + inner.h}
                        />
                    )}
                    {comparison && (
                        <>
                            <path
                                className="line comparison"
                                d={linePath(lined(comparison.values), false)}
                                style={{ strokeDasharray: COMPARISON_DASH }}
                            />
                            {[
                                ...isolated(lined(comparison.values)),
                                ...together(comparison.values).map(({ i }) => i),
                            ].map((i) => (
                                <circle
                                    key={i}
                                    className="lone comparison"
                                    cx={cx(i)}
                                    cy={sy(comparison.values[i]!)}
                                    r={2.5}
                                />
                            ))}
                        </>
                    )}
                    {block && series.length === 1 && (
                        <path
                            className="wash"
                            d={areaPath(lined(series[0]!.values))}
                            style={{ fill: seriesStroke(0) }}
                        />
                    )}
                    {series.map((s, si) => (
                        <g key={si}>
                            <path
                                className="line"
                                d={linePath(lined(s.values), block)}
                                style={block ? { stroke: seriesStroke(si), strokeDasharray: lineDash(si) } : undefined}
                            />
                            {block &&
                                isolated(lined(s.values)).map((i) =>
                                    i === lined(s.values).findLastIndex((value) => value !== null) ? null : (
                                        <circle
                                            key={`lone-${i}`}
                                            className="lone"
                                            cx={cx(i)}
                                            cy={sy(s.values[i]!)}
                                            r={2.5}
                                            style={{ fill: seriesStroke(si) }}
                                        />
                                    ),
                                )}
                            {together(s.values).map(({ i, value }) => (
                                <circle
                                    key={`rest-${i}`}
                                    className="lone"
                                    cx={cx(i)}
                                    cy={sy(value)}
                                    r={3.5}
                                    style={{ fill: REST_COLOR }}
                                />
                            ))}
                            {block &&
                                lined(s.values).map((value, i, points) => {
                                    const previous = points[i - 1];
                                    return partial[i] && i > 0 && value !== null && previous != null ? (
                                        <path
                                            key={i}
                                            className="line partial"
                                            d={`M${cx(i - 1)},${sy(previous)}L${cx(i)},${sy(value)}`}
                                            style={{ stroke: seriesStroke(si) }}
                                        />
                                    ) : null;
                                })}
                        </g>
                    ))}
                    {block
                        ? series.map((s, si) => {
                              const last = lined(s.values).findLastIndex((value) => value !== null);
                              const value = s.values[last];
                              return last < 0 || value === null || value === undefined ? null : (
                                  <g key={si} className="end">
                                      <circle cx={cx(last)} cy={sy(value)} r={3.5} style={{ fill: seriesStroke(si) }} />
                                      {si === 0 && (
                                          <text x={cx(last) + 8} y={sy(value)} dy="0.32em" className="end-label">
                                              {props.formatValue(value)}
                                          </text>
                                      )}
                                  </g>
                              );
                          })
                        : series[0]!.values.map((value, i) =>
                              value === null || (i !== active && count > 24) ? null : (
                                  <circle key={i} cx={cx(i)} cy={sy(value)} r={i === active ? 5 : 4} />
                              ),
                          )}
                    {block &&
                        active !== null &&
                        series.map((s, si) => {
                            const value = s.values[active];
                            return value === null || value === undefined ? null : (
                                <circle
                                    key={si}
                                    className="focus"
                                    cx={cx(active)}
                                    cy={sy(value)}
                                    r={5}
                                    style={{ fill: others?.[active] ? REST_COLOR : seriesStroke(si) }}
                                />
                            );
                        })}
                </g>
            )}
            {zero > margin.top && zero < margin.top + inner.h + 0.5 && (
                <line className="baseline" x1={margin.left} x2={margin.left + inner.w} y1={zero} y2={zero} />
            )}
        </svg>
    );

    /** Where the tooltip goes: beside the column, flipped and then held inside the visible part. */
    const placeTip = (index: number, tipWidth = 180) => {
        const element = box.current;
        const start = element?.scrollLeft ?? 0;
        const end = start + (element?.clientWidth || drawn);
        const at = cx(index);
        const beside = at + 14 + tipWidth <= end ? at + 14 : at - 14 - tipWidth;
        return Math.max(start + 4, Math.min(end - tipWidth - 4, beside));
    };
    if (tooLarge) {
        return (
            <div className="series-chart" ref={box} role="group" aria-label={props.label}>
                {worded && <p className="series-chart-note">{t('charts:too-large')}</p>}
            </div>
        );
    }
    if (block) {
        return (
            <div
                className="series-chart"
                data-variant="block"
                ref={box}
                role="group"
                aria-label={props.label}
                onScroll={(event) => setScrolled(event.currentTarget.scrollLeft)}
            >
                <div className="series-chart-scroll" style={{ width: drawn }}>
                    {svg}
                    {active !== null && (
                        <BlockTooltip
                            model={props.model}
                            index={active}
                            stacked={stacked}
                            words={props.words}
                            formatValue={props.formatValue}
                            tipRef={tip}
                            {...(asks === undefined || (by === 'mouse' && !inside)
                                ? {}
                                : by === 'touch'
                                  ? {
                                        ask: {
                                            label: explain!.words.button,
                                            open: () => explain!.open(asks, undefined, drawing.current!),
                                        },
                                    }
                                  : { hint: by === 'keys' ? explain!.words.enter : explain!.words.click })}
                            {...(below ? { below: true } : {})}
                            style={below ? { maxWidth: width } : { left: tipLeft ?? placeTip(active), top: margin.top }}
                        />
                    )}
                </div>
                {explain && (
                    <p className="sr-only" id={`${id}-keys`}>
                        {explain.words.keys}
                    </p>
                )}
                <div className="sr-only" aria-live="polite">
                    {active !== null ? tooltipText(props.model, active, stacked, props.words, props.formatValue) : ''}
                </div>
            </div>
        );
    }

    const shown = active !== null ? props.points[active] : undefined;
    const tooltipWidth = Math.max(1, Math.min(288, width - 16));
    const tooltipX = shown
        ? props.boundedTooltip
            ? Math.max(tooltipWidth / 2, Math.min(width - tooltipWidth / 2, cx(active!)))
            : cx(active!)
        : 0;
    return (
        <div className="series-chart" ref={box}>
            {svg}
            {shown && (
                <div
                    className="series-chart-tooltip"
                    role="status"
                    style={{
                        left: `${(tooltipX / width) * 100}%`,
                        ...(props.boundedTooltip
                            ? ({
                                  maxWidth: `${tooltipWidth}px`,
                                  whiteSpace: 'normal',
                                  overflowWrap: 'anywhere',
                              } as const)
                            : {}),
                        top: `${shown.value === null ? margin.top : sy(shown.value)}px`,
                    }}
                >
                    <strong>{shown.value === null ? t('charts:no-value') : formatReadout(shown.value)}</strong>
                    <span>{shown.label}</span>
                </div>
            )}
        </div>
    );
}

interface TooltipRow {
    key: string;
    label: string;
    value: string;
    slot: number | 'comparison' | 'total';
}

/** A column's figures, top of the stack first, then the comparison and the total. */
function tooltipRows(
    model: ChartModel,
    index: number,
    stacked: boolean,
    words: TooltipWords,
    format: (value: number) => string,
) {
    const rows: TooltipRow[] = [];
    const order = model.series.map((s, si) => ({ s, si }));
    const shown = ({ values, days }: ChartModel['series'][number]) => {
        const value = values[index];
        const day = days?.[index];
        return value == null ? '—' : `${format(value)}${day ? ` (${day})` : ''}`;
    };
    for (const { s, si } of stacked ? order.reverse() : order) {
        rows.push({ key: `s${si}`, label: s.label, value: shown(s), slot: si });
    }
    if (model.comparison) {
        rows.push({ key: 'c', label: model.comparison.label, value: shown(model.comparison), slot: 'comparison' });
    }
    const total = sumOf(model.series.map((s) => chartCell(s, index)));
    const shownTotal = figure(total);
    if (model.series.length > 1 && shownTotal !== null) {
        rows.push({ key: 't', label: words.total, value: format(shownTotal), slot: 'total' });
    }
    const versus = model.comparison ? words.versus(total, chartCell(model.comparison, index)) : null;
    return { rows, versus };
}

function tooltipText(
    model: ChartModel,
    index: number,
    stacked: boolean,
    words: TooltipWords,
    format: (value: number) => string,
) {
    const { rows, versus } = tooltipRows(model, index, stacked, words, format);
    const marks = [
        model.partial[index] ? partialWord(model, index, words) : '',
        model.unverified[index] ? words.unverified : '',
    ];
    return [
        [model.periods[index], ...marks].filter(Boolean).join(', '),
        ...rows.map((row) => `${row.label} ${row.value}`),
        versus ?? '',
    ]
        .filter(Boolean)
        .join('. ');
}

function BlockTooltip({
    model,
    index,
    stacked,
    words,
    formatValue,
    style,
    tipRef,
    hint,
    ask,
    below = false,
}: {
    model: ChartModel;
    index: number;
    stacked: boolean;
    words: TooltipWords;
    formatValue: (value: number) => string;
    style: CSSProperties;
    tipRef: Ref<HTMLDivElement>;
    /** How to ask about the column. */
    hint?: string;
    /** A button that does, once a tap holds the tooltip. */
    ask?: { label: string; open: () => void };
    /** Under the chart rather than over it. */
    below?: boolean;
}) {
    const { rows, versus } = tooltipRows(model, index, stacked, words, formatValue);
    return (
        <div
            className="series-chart-tip"
            data-held={!!ask || undefined}
            data-below={below || undefined}
            aria-hidden={!ask}
            style={style}
            ref={tipRef}
        >
            <div className="tip-title">
                <span>{model.periods[index]}</span>
                {model.partial[index] && <span className="tip-mark">{partialWord(model, index, words)}</span>}
                {model.unverified[index] && <span className="tip-mark">{words.unverified}</span>}
            </div>
            {rows.map((row) => (
                <div key={row.key} className="tip-row" data-total={row.slot === 'total' || undefined}>
                    <i
                        style={
                            row.slot === 'total'
                                ? undefined
                                : {
                                      background:
                                          row.slot === 'comparison'
                                              ? 'var(--chart-5)'
                                              : model.others?.[index]
                                                ? REST_COLOR
                                                : seriesStroke(row.slot),
                                  }
                        }
                    />
                    <span>{row.label}</span>
                    <b>{row.value}</b>
                </div>
            ))}
            {versus && <div className="tip-versus">{versus}</div>}
            {hint && <div className="tip-hint">{hint}</div>}
            {ask && (
                <button type="button" aria-haspopup="dialog" onClick={ask.open}>
                    {ask.label}
                </button>
            )}
        </div>
    );
}
