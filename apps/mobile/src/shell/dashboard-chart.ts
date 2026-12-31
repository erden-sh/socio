import {
    axisLabels,
    formatFigure,
    type AxisLabel,
    type ChartModel,
    type FigureColumn,
} from '@socio/shared/dashboards/blocks';
import { barPath, BLOCK_STEPS, niceTicks } from '@socio/shared/dashboards/scale';
import { numberFormat } from '@socio/shared/locale';

// A dashboard's bar or line chart on the phone (CB-452): the geometry
// react-native-svg draws, from shared's `chartModel`, with shared's ticks
// (`niceTicks` with the blocks' steps) and bar shape (`barPath`). Series take
// the web's chart colors and a pattern each (`SERIES_SLOTS`), so they are
// told apart without color; the comparison is gray (a dashed line, or a mark
// over each bar). No React Native: tests/shell runs it under Node.

export const DASHBOARD_CHART_HEIGHT = 200;
const MARGIN = { top: 10, right: 8, bottom: 24, left: 48 };
/** About how wide one character of a 10px tick label is, to give the labels the room they need. */
const TICK_CHAR = 6;
/** From 10^15, compact notation runs out of units ("-89,000,000,000T"): tick labels go scientific ("-8.9E22"). */
const SCIENTIFIC_EXPONENT = 15;
/** The longest a compact tick label may be; longer (tiny values written out in full) goes scientific. */
const LABEL_CHARS = 12;
/** The narrowest an x label may be given before labels are skipped. */
const LABEL_WIDTH = 44;

/** Series 1 to 4 take chart colors 1 to 4; 5 and 6 reuse the first two with patterns of their own. */
export const SERIES_SLOTS = 6;
const COLORS = [1, 2, 3, 4, 1, 2] as const;
export type SeriesMark = 'solid' | 'hatch' | 'dots' | 'cross' | 'back-hatch' | 'rings';
const MARKS: readonly SeriesMark[] = ['solid', 'hatch', 'dots', 'cross', 'back-hatch', 'rings'];
const DASHES = [undefined, '6 3', '1.5 3', '8 3 2 3', '3 3', '10 4'] as const;
/** A comparison line's dash. */
export const COMPARISON_DASH = '4 4';
/** The web's dash of the step into a week or month that isn't over, whichever dash the line has. */
export const PARTIAL_DASH = '2 3';

/** A slot's chart color (1 to 4), pattern and line dash, as the web's `patterns.tsx`. */
export const seriesLook = (slot: number) => ({
    color: COLORS[slot % SERIES_SLOTS]!,
    mark: MARKS[slot % SERIES_SLOTS]!,
    dash: DASHES[slot % SERIES_SLOTS],
});

/**
 * The web's chart colors (packages/client/src/globals.css, `--chart-1` to `--chart-5`), light and
 * dark: four series colors that stay apart for color-blind readers, and the comparison's gray.
 * tests/shell/dashboard-chart.test.ts holds them to the web's file.
 */
export const CHART_COLORS = {
    light: ['#16917b', '#d9622e', '#6b7fd7', '#723788', '#535353'],
    dark: ['#3fb39f', '#e57a4c', '#7d8fe8', '#fec4ff', '#707076'],
} as const;

/** The web's `--chart-rest`: several values together ("Other values"), a gray that is no series' color. */
export const REST_COLORS = { light: '#8c8c8c', dark: '#8e8e95' } as const;

/** The web's status colors for data blocks (`--status-*`), each ink with its tint. */
export const STATUS_COLORS = {
    light: {
        passed: ['#1d7a4f', '#e8f4ee'],
        warning: ['#8a5a00', '#fbf3e2'],
        failed: ['#b2453a', '#fbecea'],
        info: ['#3a5bb8', '#edf1fb'],
    },
    dark: {
        passed: ['#5cc98a', '#16281f'],
        warning: ['#e0b04a', '#2a2416'],
        failed: ['#ef7d70', '#2e1b19'],
        info: ['#95a5e6', '#1b1f2e'],
    },
} as const;

export interface ChartBar {
    readonly slot: number;
    readonly column: number;
    readonly path: string;
    readonly partial: boolean;
    /** Of several values together. */
    readonly other: boolean;
}

export interface ChartGeometry {
    /**
     * False when a coordinate came out non-finite (stacked values that add up past ±1.7e308): the
     * chart then has no ticks, bars or lines, and the screen says it can't draw it. react-native-svg
     * throws on a NaN in a path, on the UI thread, so nothing non-finite may reach it.
     */
    readonly drawable: boolean;
    readonly width: number;
    readonly height: number;
    readonly left: number;
    readonly right: number;
    readonly top: number;
    readonly bottom: number;
    readonly ticks: readonly { readonly y: number; readonly label: string }[];
    readonly zero: number;
    /** How wide each column's part of the chart is, from `left` on. */
    readonly band: number;
    readonly labels: readonly { readonly x: number; readonly text: string }[];
    readonly bars: readonly ChartBar[];
    /** The x of each column holding figures not checked yet (`model.unverified`), marked under the axis. */
    readonly unverified: readonly number[];
    /**
     * Each series' line, and a dot at each value with no neighbor to draw a line to (`dots`). Several values
     * together are no next point of it, but dots of their own (`rest`). The steps into a bucket that isn't
     * over (`model.partial`) are left out of `path`, for lines of their own (`partial`): they look like a drop.
     */
    readonly lines: readonly {
        readonly slot: number;
        readonly path: string;
        readonly partial: string;
        readonly dots: readonly ChartDot[];
        readonly rest: readonly ChartDot[];
    }[];
    /** Each column's comparison: a gray dashed line (line charts) or a mark over the bars. */
    readonly comparison:
        | { readonly kind: 'line'; readonly path: string; readonly dots: readonly ChartDot[] }
        | { readonly kind: 'marks'; readonly marks: readonly { x1: number; x2: number; y: number }[] }
        | null;
}

/** A point a line chart marks: a value on its own, which a line through the values can't show. */
export interface ChartDot {
    readonly x: number;
    readonly y: number;
}

/**
 * Where `v` sits between `min` and `max`, 0 to 1. Halved when `max - min` overflows (an axis from
 * about -1.7e308 to 1.7e308), so the scale stays finite for any finite axis.
 */
export function scaleFraction(v: number, min: number, max: number) {
    const span = max - min;
    if (Number.isFinite(span)) {
        return (v - min) / (span || 1);
    }
    return (v / 2 - min / 2) / (max / 2 - min / 2 || 1);
}

const NON_FINITE = /NaN|Infinity/;

/** Every coordinate a chart's geometry hands the SVG is a finite number. */
function finiteGeometry(geometry: Omit<ChartGeometry, 'drawable'>) {
    const numbers = [
        geometry.zero,
        geometry.band,
        ...geometry.ticks.map((tick) => tick.y),
        ...geometry.labels.map((label) => label.x),
        ...geometry.unverified,
        ...geometry.lines.flatMap((line) => [...line.dots, ...line.rest].flatMap((dot) => [dot.x, dot.y])),
    ];
    const paths = [
        ...geometry.bars.map((bar) => bar.path),
        ...geometry.lines.flatMap((line) => [line.path, line.partial]),
    ];
    const comparison = geometry.comparison;
    if (comparison?.kind === 'line') {
        paths.push(comparison.path);
        numbers.push(...comparison.dots.flatMap((dot) => [dot.x, dot.y]));
    } else if (comparison?.kind === 'marks') {
        numbers.push(...comparison.marks.flatMap((mark) => [mark.x1, mark.x2, mark.y]));
    }
    return numbers.every(Number.isFinite) && !paths.some((path) => NON_FINITE.test(path));
}

/** The values with no value beside them (one bucket, or gaps on both sides): a path draws nothing for them. */
function isolatedDots(values: readonly (number | null)[], x: (i: number) => number, y: (v: number) => number) {
    return values.flatMap((value, i) =>
        value !== null && (values[i - 1] ?? null) === null && (values[i + 1] ?? null) === null
            ? [{ x: x(i), y: y(value) }]
            : [],
    );
}

/** A line through the values, broken at each missing one, and without the step into those `apart`. */
function linePath(
    values: readonly (number | null)[],
    x: (i: number) => number,
    y: (v: number) => number,
    apart: readonly boolean[] = [],
) {
    let path = '';
    let pen = false;
    values.forEach((value, i) => {
        if (value === null) {
            pen = false;
            return;
        }
        path += `${pen && !apart[i] ? 'L' : 'M'}${x(i).toFixed(1)},${y(value).toFixed(1)}`;
        pen = true;
    });
    return path;
}

/** The steps into those `apart` alone, each between two values. */
const stepsInto = (
    apart: readonly boolean[],
    values: readonly (number | null)[],
    x: (i: number) => number,
    y: (v: number) => number,
) =>
    values
        .map((value, i) => {
            const before = values[i - 1] ?? null;
            return apart[i] && value !== null && before !== null
                ? linePath([before, value], (n) => x(i - 1 + n), y)
                : '';
        })
        .join('');

/**
 * A tick's value in scientific notation in the reader's locale, with `digits` significant digits
 * taken from the raw value's own decimal digits (`toExponential`), not from a converted float: a
 * currency column's minor units and a percent's ×100 only move the exponent, so distinct ticks
 * never collapse in the conversion and nothing over- or underflows. The locale's symbols, currency
 * and percent sign come from a template (1.5 in the same format), whose digits are swapped for ours.
 */
function scientificLabel(value: number, digits: number, style: Intl.NumberFormatOptions, shift: number) {
    const [mantissa, exponent] = Math.abs(value)
        .toExponential(digits - 1)
        .split('e');
    const [whole, fraction = ''] = mantissa!.split('.');
    const trimmed = fraction.replace(/0+$/, '');
    const power = Number(exponent) + shift;
    const parts = numberFormat({
        ...style,
        notation: 'scientific',
        minimumFractionDigits: 1,
        maximumFractionDigits: 1,
    }).formatToParts(value < 0 ? -1.5 : 1.5);
    const minus =
        numberFormat()
            .formatToParts(-1)
            .find((part) => part.type === 'minusSign')?.value ?? '-';
    return parts
        .flatMap((part) => {
            switch (part.type) {
                case 'integer':
                    return [whole!];
                case 'decimal':
                    return trimmed ? [part.value] : [];
                case 'fraction':
                    return trimmed ? [trimmed] : [];
                case 'exponentMinusSign':
                    return [];
                case 'exponentInteger':
                    return power < 0 ? [minus, String(-power)] : [String(power)];
                default:
                    return [part.value];
            }
        })
        .join('');
}

/**
 * The y axis' labels: the web's (`formatFigure`'s short, compact form: "$50K"), unless two
 * of them would read the same (a narrow range), or they'd be long (tiny values written out) or
 * past compact's units. Then compact with more significant digits where that stays short, else
 * scientific ("-8.9E22", "1E-100") with as many digits as it takes to tell each tick apart, in
 * the reader's locale.
 */
export function tickLabels(ticks: readonly number[], column: FigureColumn | undefined): string[] {
    const short = ticks.map((tick) => formatFigure(tick, column, 'short'));
    const currency = column?.kind === 'currency' && column.currency ? column.currency : undefined;
    const percent = !currency && column?.kind === 'percent';
    // As formatFigure: a currency column counts minor units when it says so; a percent shows ×100.
    const minorDigits =
        currency && column?.minorUnits
            ? (numberFormat({ style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2)
            : 0;
    const shift = percent ? 2 : -minorDigits;
    const style: Intl.NumberFormatOptions = currency
        ? { style: 'currency', currency }
        : percent
          ? { style: 'percent' }
          : {};
    // The shown amount's power of ten, from the raw value's digits (no float conversion).
    const power = (tick: number) => (tick === 0 ? 0 : Number(tick.toExponential().split('e')[1]) + shift);
    const big = ticks.some((tick) => power(tick) >= SCIENTIFIC_EXPONENT);
    const distinct = (labels: readonly string[]) => new Set(labels).size === labels.length;
    const fits = (labels: readonly string[]) => labels.every((label) => label.length <= LABEL_CHARS);
    if (!big && distinct(short) && fits(short)) {
        return short;
    }
    if (!big) {
        const scale = currency ? 10 ** minorDigits : 1;
        for (let digits = 3; digits <= 17; digits++) {
            const format = numberFormat({ ...style, notation: 'compact', maximumSignificantDigits: digits });
            const labels = ticks.map((tick, i) => (tick === 0 ? short[i]! : format.format(tick / scale)));
            if (!fits(labels)) {
                break;
            }
            if (distinct(labels)) {
                return labels;
            }
        }
    }
    let labels = short;
    for (let digits = 2; digits <= 17; digits++) {
        labels = ticks.map((tick, i) => (tick === 0 ? short[i]! : scientificLabel(tick, digits, style, shift)));
        if (distinct(labels)) {
            break;
        }
    }
    return labels;
}

/** The most of a name an x label shows, as the web's. */
const LABEL_LETTERS = 14;
/**
 * The most room an x label takes, at its 10px: by the widest of each kind of letter in Roboto and in Arial, whose
 * widths iOS's Helvetica has. The chart is laid out before anything is drawn, so nothing can be measured then.
 */
export const labelWidth = (text: string) =>
    [...text].reduce((sum, letter) => {
        if (/[\s'|,./:;\\ijlt!()\-I[\]`fr]/.test(letter)) {
            return sum + 3.5;
        }
        if (/[a-ln-vx-z0-9"#$*+<=>?^_{}~–’€]/.test(letter)) {
            return sum + 6.3;
        }
        if (/[A-LN-VX-Z&mw]/.test(letter)) {
            return sum + 8.4;
        }
        // The widest letters, those of other scripts, and an emoji.
        return sum + (letter.length > 1 ? 12.6 : 10.4);
    }, 0);

/** A name as its label says it: whole, or as much of it as an axis `width` wide has room for. */
function labelOf(name: string, mark: string, width: number, most: number): string {
    const letters = [...name];
    let shown = letters.length > most ? most - 1 : letters.length;
    const text = () => letters.slice(0, shown).join('').trimEnd() + (shown < letters.length ? '…' : '') + mark;
    while (shown > 0 && labelWidth(text()) > width) {
        shown--;
    }
    return shown > 0 ? text() : '';
}

/**
 * Each x label under its column, or as near as it stays whole at the chart's edges ("Other values"). One that
 * would run into the next is left out.
 */
function placedLabels(
    labels: readonly AxisLabel[],
    { partial, years }: Pick<ChartModel, 'partial' | 'years'>,
    center: (i: number) => number,
    width: number,
) {
    // A date is said whole: without its year, two would read alike.
    const most = years ? Infinity : LABEL_LETTERS;
    const placed: { x: number; text: string }[] = [];
    let next = width;
    for (const { i, text: name } of [...labels].reverse()) {
        const text = labelOf(name, partial[i] ? '*' : '', width, most);
        const half = labelWidth(text) / 2;
        const x = Math.max(half, Math.min(center(i), width - half));
        if (text && x + half <= next) {
            placed.unshift({ x, text });
            next = x - half;
        }
    }
    return placed;
}

export function chartGeometry(
    model: Pick<ChartModel, 'labels' | 'series' | 'comparison' | 'partial' | 'column'> &
        Partial<Pick<ChartModel, 'titles' | 'years' | 'unverified' | 'others'>>,
    kind: 'bar' | 'line',
    stacked: boolean,
    width: number,
    height = DASHBOARD_CHART_HEIGHT,
): ChartGeometry {
    const count = model.labels.length;
    const series = model.series.map((s) => s.values);
    const all: number[] = [];
    for (let i = 0; i < count; i++) {
        if (kind === 'bar' && stacked) {
            let up = 0;
            let down = 0;
            for (const values of series) {
                const v = values[i] ?? null;
                if (v !== null) {
                    if (v >= 0) {
                        up += v;
                    } else {
                        down += v;
                    }
                }
            }
            all.push(up, down);
        } else {
            for (const values of series) {
                const v = values[i];
                if (v !== null && v !== undefined) {
                    all.push(v);
                }
            }
        }
        const c = model.comparison?.values[i];
        if (c !== null && c !== undefined) {
            all.push(c);
        }
    }
    const lo = Math.min(0, ...all);
    const hi = Math.max(kind === 'bar' ? 0 : lo, ...all);
    const ticks = niceTicks(all.length ? lo : 0, all.length ? hi : 1, 4, BLOCK_STEPS);
    const min = ticks[0]!;
    const max = ticks.at(-1)!;
    const tickTexts = tickLabels(ticks, model.column);
    // Room for the longest tick label, up to half the chart.
    const left = Math.round(
        Math.max(
            MARGIN.left,
            Math.min(width / 2, Math.max(0, ...tickTexts.map((text) => text.length)) * TICK_CHAR + 8),
        ),
    );
    const right = Math.max(left + 1, width - MARGIN.right);
    const top = MARGIN.top;
    const bottom = height - MARGIN.bottom;
    const y = (v: number) => bottom - scaleFraction(v, min, max) * (bottom - top);
    const band = (right - left) / Math.max(1, count);
    const center = (i: number) => left + band * (i + 0.5);
    const every = Math.max(1, Math.ceil(LABEL_WIDTH / band));
    const place = (labels: AxisLabel[]) => placedLabels(labels, model, center, width);
    const labels = place(axisLabels(model, every, (drawn) => place(drawn).length === drawn.length));
    const zero = y(Math.max(min, Math.min(max, 0)));
    const bars: ChartBar[] = [];
    const lines: { slot: number; path: string; partial: string; dots: ChartDot[]; rest: ChartDot[] }[] = [];
    let comparison: ChartGeometry['comparison'] = null;
    if (kind === 'bar') {
        const inner = band * 0.7;
        const groups = stacked ? 1 : Math.max(1, series.length);
        const each = inner / groups;
        for (let i = 0; i < count; i++) {
            let up = 0;
            let down = 0;
            series.forEach((values, slot) => {
                const v = values[i];
                if (v === null || v === undefined) {
                    return;
                }
                const x0 = center(i) - inner / 2 + (stacked ? 0 : slot * each);
                const w = Math.max(1, each - (stacked || groups === 1 ? 0 : 1));
                let base: number;
                let end: number;
                if (stacked) {
                    base = v >= 0 ? up : down;
                    end = base + v;
                    if (v >= 0) {
                        up = end;
                    } else {
                        down = end;
                    }
                } else {
                    base = 0;
                    end = v;
                }
                bars.push({
                    slot,
                    column: i,
                    path: barPath(x0, y(base), y(end), w),
                    partial: model.partial[i] === true,
                    other: model.others?.[i] === true,
                });
            });
        }
        if (model.comparison) {
            comparison = {
                kind: 'marks',
                marks: model.comparison.values.flatMap((v, i) =>
                    v === null ? [] : [{ x1: center(i) - band * 0.42, x2: center(i) + band * 0.42, y: y(v) }],
                ),
            };
        }
    } else {
        const lined = (values: readonly (number | null)[], apart: readonly boolean[] = []) => {
            const own = values.map((value, i) => (model.others?.[i] ? null : value));
            const rest = values.flatMap((v, i) => (model.others?.[i] && v !== null ? [{ x: center(i), y: y(v) }] : []));
            return {
                path: linePath(own, center, y, apart),
                partial: stepsInto(apart, own, center, y),
                dots: isolatedDots(own, center, y),
                rest,
            };
        };
        series.forEach((values, slot) => lines.push({ slot, ...lined(values, model.partial) }));
        if (model.comparison) {
            const { path, dots, rest } = lined(model.comparison.values);
            comparison = { kind: 'line', path, dots: [...dots, ...rest] };
        }
    }
    const geometry = {
        width,
        height,
        left,
        right,
        top,
        bottom,
        ticks: ticks.map((tick, i) => ({ y: y(tick), label: tickTexts[i]! })),
        zero,
        band,
        labels,
        bars,
        lines,
        comparison,
        unverified: model.labels.flatMap((_, i) => (model.unverified?.[i] === true ? [center(i)] : [])),
    };
    if (finiteGeometry(geometry)) {
        return { drawable: true, ...geometry };
    }
    return {
        ...geometry,
        drawable: false,
        ticks: [],
        zero: bottom,
        band: 0,
        labels: [],
        bars: [],
        lines: [],
        comparison: null,
        unverified: [],
    };
}

/** The column a tap at `x` is nearest to, one beside the plot included; null when nothing is drawn. */
export function columnAt({ drawable, left, band }: ChartGeometry, count: number, x: number): number | null {
    if (!drawable || count === 0 || !(band > 0) || !Number.isFinite(x)) {
        return null;
    }
    return Math.max(0, Math.min(count - 1, Math.floor((x - left) / band)));
}

/** A tile's sparkline: one path per run of values, none across a missing bucket; its last point. */
export function sparkGeometry(values: readonly (number | null)[], width: number, height: number) {
    const points = values.flatMap((value, i) => (value === null ? [] : [[i, value] as const]));
    if (points.length < 2) {
        return null;
    }
    const min = Math.min(...points.map(([, v]) => v));
    const max = Math.max(...points.map(([, v]) => v));
    const x = (i: number) => (i / Math.max(1, values.length - 1)) * (width - 4) + 2;
    const y = (v: number) => height - 3 - scaleFraction(v, min, max) * (height - 6);
    const [lastI, lastV] = points.at(-1)!;
    const spark = { path: linePath(values, x, y), last: { x: x(lastI), y: y(lastV) } };
    // As the chart's: never a non-finite coordinate to the SVG.
    if (NON_FINITE.test(spark.path) || !Number.isFinite(spark.last.x) || !Number.isFinite(spark.last.y)) {
        return null;
    }
    return spark;
}
