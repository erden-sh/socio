import { addDays } from '../dataset-query/dates.js';
import type { BucketCut, SpecCell, SpecColumn, SpecResult, SpecRow } from '../dataset-query/result.js';
/**
 * The headless half of dashboard blocks (CB-452): what a block draws,
 * worked out from a query spec's result (`SpecResult`) without React, so
 * the web's blocks (`@socio/plugin-ui`) and Socio Mobile read figures,
 * changes, chart series and check states the same way.
 */
import { DATE_BUCKETS } from '../dataset-query/spec.js';
import { isChecked } from '../dataset-views/format.js';
import { dateTimeFormat, daysText, numberFormat, quarterText } from '../locale.js';

import { recordedDay, sampledOn, usesDay } from './recorded-notes.js';

/** A whole number past 2^53, which a result gives as its digits: a number in JSON would lose the last ones. */
const isPastSafe = (value: string) => /^-?[1-9]\d{15,}$/.test(value) && !Number.isSafeInteger(Number(value));

/**
 * A figure as a number, the nearest one for a whole number past 2^53, which is closer than `formatFigure`
 * shows. Anything else is no figure.
 */
export const figure = (value: SpecCell | undefined): number | null => {
    const number = typeof value === 'string' && isPastSafe(value) ? Number(value) : value;
    return typeof number === 'number' && Number.isFinite(number) ? number : null;
};

/**
 * The figure to its last digit, to compare, subtract or add: a whole number past 2^53 only as its digits. A
 * number that large is rounded already (`isRounded`), and what rounding could change is left unknown (null).
 */
export const exactFigure = (value: SpecCell | undefined): number | bigint | null =>
    typeof value === 'string' && isPastSafe(value) ? BigInt(value) : figure(value);
export const isRounded = (value: number | bigint) =>
    typeof value === 'number' && Math.abs(value) > Number.MAX_SAFE_INTEGER;
const isWhole = (value: number | bigint) => typeof value === 'bigint' || Number.isInteger(value);

/** What arithmetic on numbers gave, unless a figure in it past 2^53, `size`, leaves little but its rounding. */
const unlessRounding = (result: number, size: number) =>
    size > Number.MAX_SAFE_INTEGER && Math.abs(result) <= Math.max(Number.MAX_SAFE_INTEGER, size * 1e-6)
        ? null
        : result;

/** Whether a figure is under (-1), at (0) or over (1) a limit; null without a figure, or for a rounded one beside it. */
export function besideLimit(value: SpecCell | undefined, limit: number): -1 | 0 | 1 | null {
    const exact = exactFigure(value);
    if (exact === null || (isRounded(exact) && Math.abs(Number(exact) - limit) <= Math.abs(limit) * Number.EPSILON)) {
        return null;
    }
    return exact < limit ? -1 : exact > limit ? 1 : 0;
}

/** `a` − `b`, to the last digit where both are whole; null where only their rounding would be left. */
function differenceOf(a: number | bigint, b: number | bigint): number | null {
    if (isWhole(a) && isWhole(b) && !isRounded(a) && !isRounded(b)) {
        return Number(BigInt(a) - BigInt(b));
    }
    const [x, y] = [Number(a), Number(b)];
    return unlessRounding(x - y, Math.max(Math.abs(x), Math.abs(y)));
}

/**
 * What figures add up to, as a result gives one: past 2^53 as its digits. Null without any, or where large ones
 * that are rounded all but cancel each other: what is left of them would be made of their rounding.
 */
export function sumOf(values: readonly (SpecCell | undefined)[]): SpecCell {
    const present = values.map(exactFigure).filter((value) => value !== null);
    if (!present.length) {
        return null;
    }
    if (present.every((value) => isWhole(value) && !isRounded(value))) {
        const sum = present.reduce<bigint>((all, value) => all + BigInt(value), 0n);
        return Number.isSafeInteger(Number(sum)) ? Number(sum) : String(sum);
    }
    const numbers = present.map(Number);
    return unlessRounding(
        numbers.reduce((all, value) => all + value, 0),
        numbers.reduce((all, value) => all + Math.abs(value), 0),
    );
}

/** The column a result names `name`, if it has one. */
export const columnOf = (result: Pick<SpecResult, 'columns'>, name: string) =>
    result.columns.find((column) => column.name === name);

/**
 * The column a chart's x axis reads: the one its definition names, or,
 * when it names none, the answer's time column (named after the time
 * field the query read, which a `$switch` changes). Both clients read
 * a chart's x through this.
 */
export function chartX(result: Pick<SpecResult, 'columns'>, x: string | undefined): string | undefined {
    return x ?? result.columns.find((column) => column.role === 'time' && !column.window)?.name;
}

/** The step the labels in `column` are of: the block's own, else the one the server chose for an "auto" step. */
export function stepOf(
    result: Pick<SpecResult, 'columns' | 'step'>,
    column: string,
    own: Bucket | undefined,
): Bucket | undefined {
    return own ?? (columnOf(result, column)?.role === 'time' ? result.step : undefined);
}

/**
 * The step of the dates in `column` of what `query` answers, where it has one: the query's own for its time
 * column, and a grouping's own for that. None of another column's. `query` has its parameters' values (`filled`):
 * a `$switch` may choose the field.
 */
export function stepIn(query: object, column: Pick<SpecColumn, 'name' | 'role' | 'field'>): Bucket | undefined {
    const { time, groupBy = [] } = query as { time?: { bucket?: unknown }; groupBy?: readonly unknown[] };
    const steps =
        column.role === 'time'
            ? [time?.bucket]
            : column.role === 'group'
              ? (groupBy as Array<{ field?: string; bucket?: unknown }>)
                    // A list of rows names each step of one field apart ("shipped:month").
                    .filter(({ field, bucket }) => [field, `${field}:${String(bucket)}`].includes(column.name))
                    .map(({ bucket }) => bucket)
              : [];
    return DATE_BUCKETS.find((bucket) => steps.includes(bucket));
}

/**
 * One measure's figure for a tile: the database's total when the result
 * has one, else the first row's value (an ungrouped query has one row).
 */
export const tileFigure = (result: Pick<SpecResult, 'totals' | 'rows'>, column: string): number | null =>
    figure(tileCell(result, column));

/** `tileFigure` as the result gives it, a whole number past 2^53 as its digits. */
export const tileCell = (result: Pick<SpecResult, 'totals' | 'rows'>, column: string): SpecCell | undefined =>
    result.totals && column in result.totals ? result.totals[column] : result.rows[0]?.values[column];

/**
 * A table row's key, as a table's open rows hold it: the row's own key,
 * else every value that isn't a figure, as JSON (`["West"]`,
 * `["West","Chairs"]`), so `null` and `""` and repeated labels stay apart.
 * `label` is the label column, for a result whose columns are all figures.
 */
export function tableRowKey(result: Pick<SpecResult, 'columns'>, row: SpecRow, label: string): string {
    if (row.key !== undefined) {
        return row.key;
    }
    // Every column that isn't a figure: groups, time buckets, segments, periods and fields.
    const groups = result.columns.filter((column) => column.role !== 'measure');
    const names = groups.length ? groups.map((column) => column.name) : [label];
    // The values that aren't choices, together, aren't the row without one, whose cell is as empty.
    return JSON.stringify([...names.map((name) => row.values[name] ?? null), ...(row.other ? [{ other: true }] : [])]);
}

/** Which way a change is good: up (sales), down (refunds), or neither. */
export type Better = 'up' | 'down' | 'none';
/** A change read against `Better`: an arrow's color, never the only sign. */
export type ChangeTone = 'good' | 'bad' | 'flat';

export interface Change {
    /** current − previous. */
    difference: number;
    /** The change as a fraction of the previous figure; null when it was 0. */
    ratio: number | null;
    /** A percent's change in points; null past 2^53, where its digits would be rounded ones. */
    points: number | null;
    direction: 'up' | 'down' | 'flat';
    tone: ChangeTone;
}

/** How a figure moved from `previous`, or null when either is missing, or too large and rounded to tell. */
export function change(
    current: SpecCell | undefined,
    previous: SpecCell | undefined,
    better: Better = 'up',
): Change | null {
    const [now, before] = [exactFigure(current), exactFigure(previous)];
    if (now === null || before === null) {
        return null;
    }
    const difference = differenceOf(now, before);
    if (difference === null) {
        return null;
    }
    const points = difference * 100;
    const direction = difference > 0 ? 'up' : difference < 0 ? 'down' : 'flat';
    const tone: ChangeTone = direction === 'flat' || better === 'none' ? 'flat' : direction === better ? 'good' : 'bad';
    return {
        difference,
        ratio: before === 0 ? null : difference / Math.abs(Number(before)),
        points: isRounded(points) ? null : points,
        direction,
        tone,
    };
}

/** What a figure's format needs to know of its column. */
export type FigureColumn = Pick<SpecColumn, 'kind' | 'currency' | 'minorUnits'>;

const amountOf = (value: number, column: FigureColumn | undefined) => {
    if (column?.kind !== 'currency' || !column.currency || !column.minorUnits) {
        return value;
    }
    const digits = numberFormat({ style: 'currency', currency: column.currency }).resolvedOptions();
    return value / 10 ** (digits.maximumFractionDigits ?? 2);
};

/** From here a figure no longer prints as an exact integer (2^53 is about 9e15). */
const HUGE_FIGURE = 1e15;

/** The longest compact text a huge figure keeps; past it, scientific notation. */
const HUGE_COMPACT_LENGTH = 10;

/** A huge figure in compact notation, or scientific once compact stays long (past the largest unit). */
function formatHuge(amount: number, style: Intl.NumberFormatOptions) {
    const options = { ...style, maximumSignificantDigits: 3 };
    const compact = numberFormat({ ...options, notation: 'compact' }).format(amount);
    return compact.length <= HUGE_COMPACT_LENGTH
        ? compact
        : numberFormat({ ...options, notation: 'scientific' }).format(amount);
}

/**
 * A figure as text, by its column's kind: `full` in tiles, tables and
 * tooltips ($142,600; cents only under 1,000, and not on whole amounts; from 1e15, and past 2^53 cents, compact,
 * or scientific when that stays long), `short` on
 * axes ($50K). `fractionDigits` is how many digits `short` keeps after the point (1 by
 * default; an axis asks for more when its neighboring ticks would read the same).
 */
export function formatFigure(
    value: number | null,
    column: FigureColumn | undefined,
    size: 'full' | 'short' = 'full',
    fractionDigits = 1,
) {
    if (value === null) {
        return '';
    }
    const currency = column?.kind === 'currency' && column.currency ? column.currency : undefined;
    const amount = amountOf(value, column);
    if (size === 'short') {
        const options: Intl.NumberFormatOptions = { notation: 'compact', maximumFractionDigits: fractionDigits };
        if (column?.kind === 'percent') {
            return numberFormat({ style: 'percent', maximumFractionDigits: fractionDigits }).format(amount);
        }
        return numberFormat(currency ? { ...options, style: 'currency', currency } : options).format(amount);
    }
    // Past 2^53 a number is rounded, cents and all: it never shows as if it were exact.
    if (Math.abs(amount) >= HUGE_FIGURE || Math.abs(value) > Number.MAX_SAFE_INTEGER) {
        return formatHuge(
            amount,
            currency ? { style: 'currency', currency } : column?.kind === 'percent' ? { style: 'percent' } : {},
        );
    }
    if (currency) {
        return numberFormat({
            style: 'currency',
            currency,
            ...(Math.abs(amount) >= 1000 || Number.isInteger(amount)
                ? { maximumFractionDigits: 0, minimumFractionDigits: 0 }
                : {}),
        }).format(amount);
    }
    if (column?.kind === 'percent') {
        return numberFormat({ style: 'percent', maximumFractionDigits: 1 }).format(amount);
    }
    return numberFormat({ maximumFractionDigits: 2 }).format(value);
}

/**
 * The number `formatFigure` shows at its full size, and its digits after the point: dollars without
 * cents from a thousand on, a percentage as 5.4. Undefined for one too long to be shown whole.
 */
export function figureShown(value: number, column: FigureColumn | undefined) {
    const amount = amountOf(value, column);
    if (Math.abs(amount) >= HUGE_FIGURE || Math.abs(value) > Number.MAX_SAFE_INTEGER) {
        return undefined;
    }
    // As `formatFigure` rounds: `toFixed` makes 1.00 of 1.005, which is shown as 1.01.
    const rounded = (number: number, digits: number, style: 'decimal' | 'percent' = 'decimal') => {
        const text = numberFormat({ style, maximumFractionDigits: digits, useGrouping: false }, 'en-US').format(number);
        return { value: Number(text.replace('%', '')), digits };
    };
    if (column?.kind === 'currency' && column.currency) {
        const whole = Math.abs(amount) >= 1000 || Number.isInteger(amount);
        return rounded(amount, whole ? 0 : currencyDigits(column.currency));
    }
    return column?.kind === 'percent' ? rounded(amount, 1, 'percent') : rounded(value, 2);
}

const currencyDigits = (currency: string) =>
    numberFormat({ style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2;

/** How far two shown figures are apart, with the cents that are left between them however much it is. */
export function formatDifference(apart: number, column: FigureColumn): string {
    if (column.kind !== 'currency' || !column.currency) {
        return numberFormat({ maximumFractionDigits: 2 }).format(apart);
    }
    const digits = Number.isInteger(apart) ? 0 : currencyDigits(column.currency);
    return numberFormat({
        style: 'currency',
        currency: column.currency,
        minimumFractionDigits: digits,
        maximumFractionDigits: digits,
    }).format(apart);
}

/** A whole number's digits (as a result gives one past 2^53) with the point `places` further left. */
function movePoint(digits: string, places: number): string {
    const sign = digits.startsWith('-') ? '-' : '';
    const padded = digits.slice(sign.length).padStart(places + 1, '0');
    return places ? `${sign}${padded.slice(0, -places)}.${padded.slice(-places)}` : digits;
}

/** A figure to its last cent, for lines a person adds up themselves ("$217,691.37"). */
export function formatExact(value: SpecCell, column: FigureColumn | undefined): string {
    if (value === null || value === '' || !Number.isFinite(Number(value))) {
        return '';
    }
    if (typeof value === 'number' && Math.abs(value) > Number.MAX_SAFE_INTEGER) {
        // Only its digits as text are exact: this one is rounded already.
        return formatFigure(value, column);
    }
    const money = column?.kind === 'currency' && column.currency ? column.currency : undefined;
    const format = numberFormat(
        money
            ? { style: 'currency', currency: money }
            : { ...(column?.kind === 'percent' ? { style: 'percent' } : {}), maximumFractionDigits: 2 },
    );
    const digits = String(value);
    if (/^-?\d+$/.test(digits)) {
        // As text, which is formatted digit by digit: dividing a number by 100 may lose its last cent.
        const places = money && column?.minorUnits ? (format.resolvedOptions().maximumFractionDigits ?? 2) : 0;
        return format.format(movePoint(digits, places) as Intl.StringNumericLiteral);
    }
    return format.format(amountOf(Number(value), column));
}

/** Days as text: "Sep 30 – Dec 28, 2026". */
export const formatDays = daysText;

/** A fresh check's date, or date and time, as text: the day and time written in it, whatever the reader's zone. */
export function formatMoment(value: string) {
    const timed = value.length > 10;
    return dateTimeFormat({
        dateStyle: 'medium',
        ...(timed ? { timeStyle: 'short' as const } : {}),
        timeZone: 'UTC',
    }).format(Date.parse(timed ? `${value.slice(0, 19)}Z` : `${value}T00:00:00Z`));
}

/** The day of a moment in the reader's own zone, for a sentence: "December 31", with its year when that isn't this one. */
export function formatDayOf(at: number, now = Date.now()) {
    const year = new Date(at).getFullYear() === new Date(now).getFullYear() ? {} : { year: 'numeric' as const };
    return dateTimeFormat({ month: 'long', day: 'numeric', ...year }).format(at);
}

/** Whether a share is over its limit by more than a rounding error (a few units in the last place of the limit). */
export const overLimit = (share: number, max: number) => share > max * (1 + 4 * Number.EPSILON);

/** A share check's limit as text, exactly as written: "2%", "0.05%". */
export const formatLimit = (max: number) =>
    numberFormat({ style: 'percent', maximumSignificantDigits: 15 }).format(max);

/**
 * A share check's share as text: one digit after the point, or as many as it
 * takes to read on the right side of its limit (2.04% over a limit of 2%), and
 * not as 0% or 100% when it is neither. One too close to tell apart with six
 * digits says which side it is on: ">2%", ">0%", "<100%".
 */
export function formatShare(share: number, max: number) {
    if (share === max || (share > max && !overLimit(share, max))) {
        return formatLimit(max);
    }
    const limit = Number((max * 100).toPrecision(15));
    for (let digits = 1; digits <= 6; digits++) {
        const shown = Number((share * 100).toFixed(digits));
        const truthful =
            (share > max ? shown > limit : shown < limit) && (share === 0 || shown > 0) && (share >= 1 || shown < 100);
        if (truthful) {
            return numberFormat({ style: 'percent', maximumFractionDigits: digits }).format(share);
        }
    }
    const shown = Number((share * 100).toFixed(6));
    if (shown === 0 && limit > 1e-6) {
        return `>${formatLimit(0)}`;
    }
    if (shown >= 100 && limit < 100 - 1e-6) {
        return `<${formatLimit(1)}`;
    }
    return `${share > max ? '>' : '<'}${formatLimit(max)}`;
}

/** A change's ratio as a signed percent ("+6.3%", "−2.4%"). */
export const formatRatio = (ratio: number) =>
    numberFormat({ style: 'percent', maximumFractionDigits: 1, minimumFractionDigits: 1, signDisplay: 'exceptZero' })
        .format(ratio)
        .replace('-', '−');

/** The time buckets a chart's x axis may be. */
export type Bucket = 'day' | 'week' | 'month' | 'quarter' | 'year';

const day = (iso: string) => Date.parse(`${iso.slice(0, 10)}T00:00:00Z`);

const isDay = (value: SpecCell): value is string => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/.test(value);

/**
 * How long a bucket's name is: on an axis (`short`: "Jan", "Dec 7"), beside others with its year (`full`:
 * "Jan 2026", "Dec 7, 2026"), or on its own (`period`), where a week's first day would read as that day alone:
 * "Dec 7 – 13, 2026".
 */
export type LabelSize = 'short' | 'full' | 'period';

/** A bucket's name, from its first day. */
export function bucketLabel(value: SpecCell, bucket: Bucket | undefined, size: LabelSize): string {
    if (!isDay(value) || !bucket) {
        return value === null ? '' : String(value);
    }
    const at = day(value);
    const utc = { timeZone: 'UTC' } as const;
    switch (bucket) {
        case 'year':
            return dateTimeFormat({ ...utc, year: 'numeric' }).format(at);
        case 'quarter':
            return quarterText(value, size !== 'short');
        case 'month':
            return dateTimeFormat(
                size === 'short' ? { ...utc, month: 'short' } : { ...utc, month: 'short', year: 'numeric' },
            ).format(at);
        default:
            if (bucket === 'week' && size === 'period') {
                return daysText(value, addDays(value.slice(0, 10), 6));
            }
            return dateTimeFormat(
                size === 'short' ? { ...utc, month: 'short', day: 'numeric' } : { ...utc, dateStyle: 'medium' },
            ).format(at);
    }
}

/** The words for values that have none of their own, as a dataset's views say them. */
export interface ValueWords {
    /** A row without a value ("No value"). */
    none: string;
    /** The values that aren't among a field's choices, together (`SpecRow.other`): "Other values". */
    other?: string;
    /** A row of a yes or no field ("Checked", "Not checked"), and a cell of one ("Yes", "No"). */
    checked: string;
    unchecked: string;
    yes: string;
    no: string;
}

/** For a client that gives none. */
export const NO_WORDS: ValueWords = { none: '—', checked: 'true', unchecked: 'false', yes: 'true', no: 'false' };

/** A choice's label or a person's name for the id a cell holds; anything else, or an id nobody knows now, as it is. */
export function cellName(value: SpecCell, column: SpecColumn | undefined, users: SpecResult['users']): SpecCell {
    if (typeof value !== 'string') {
        return value;
    }
    const choice = column?.options?.find(({ id }) => id === value)?.label;
    return choice ?? (column?.kind === 'person' && users && Object.hasOwn(users, value) ? users[value]!.name : value);
}

/** A table's cell that is no label: a figure, a name, yes or no, or a dash without one. */
export function cellText(
    result: Pick<SpecResult, 'columns' | 'users'>,
    value: SpecCell | undefined,
    name: string,
    { yes, no }: Pick<ValueWords, 'yes' | 'no'>,
): string {
    const column = columnOf(result, name);
    // Listed as rows, an empty one is a no, as in a dataset's views.
    if (column?.kind === 'checkbox' && value !== undefined && (value !== null || column.role === 'field')) {
        return isChecked(value) ? yes : no;
    }
    // A field's own long number, such as an order's, is no amount: it stays its digits.
    const amount = typeof value === 'string' && column?.role !== 'measure' ? null : figure(value);
    return amount !== null
        ? formatFigure(amount, column)
        : value === null || value === undefined
          ? '—'
          : String(cellName(value, column, result.users));
}

/** A row's label as it is read: its bucket, its choice's or person's name, its value, or `words` where it has none. */
export function rowLabel(
    result: Pick<SpecResult, 'columns' | 'users'>,
    row: Pick<SpecRow, 'values' | 'other'>,
    label: { column: string; bucket?: Bucket },
    size: LabelSize,
    words: Pick<ValueWords, 'none' | 'other' | 'checked' | 'unchecked'>,
): string {
    const value = row.values[label.column] ?? null;
    const column = columnOf(result, label.column);
    // The values that aren't choices, together, are no row without a value.
    if (value === null) {
        return row.other ? (words.other ?? '') : words.none;
    }
    if (column?.kind === 'checkbox') {
        return isChecked(value) ? words.checked : words.unchecked;
    }
    return bucketLabel(cellName(value, column, result.users), label.bucket, size);
}

/** A chart's series as a block names it: a measure column and its label. */
export interface SeriesInput {
    column: string;
    label: string;
}

export interface ChartInput {
    /** The x axis: a time bucket or a group column. */
    x: string;
    /** For a time axis, its bucket (labels "Jan", "Week of Nov 15"). */
    bucket?: Bucket;
    /** One to six series, drawn in this order (first at the bottom of a stack). */
    series: SeriesInput[];
    /** A comparison window's column (`net:previous_year`), drawn in gray. */
    comparison?: SeriesInput;
    /** What the x axis says for values without words of their own (`NO_WORDS` without). */
    words?: ValueWords;
}

export interface ChartSeries {
    label: string;
    values: (number | null)[];
    /** Those past 2^53 as their digits, to add and compare (`chartCell`); absent when none is. */
    digits?: (string | undefined)[];
    /** The day each figure is from, short, where it isn't its period's last ("Nov 28"); absent when none is. */
    days?: (string | undefined)[];
    /** Which of them only use a figure of that day: a ratio's. */
    uses?: boolean[];
}

/** What a bar or line chart draws, from one result. */
export interface ChartModel {
    /** Axis labels ("Jan") and tooltip titles ("Jan 2026"), one per column. */
    labels: string[];
    titles: string[];
    /** Its columns by the whole time each covers ("Dec 7 – 13, 2026"), for where one is named alone. */
    periods: string[];
    /** Each column's year, where they are of more than one and `labels` don't say it (`axisLabels`). */
    years?: string[];
    series: ChartSeries[];
    comparison?: ChartSeries;
    /** Columns over a period that the range or today cuts short (drawn hatched, labeled with *). */
    partial: boolean[];
    /** How many days count of each, where that is known. */
    cuts?: (BucketCut | undefined)[];
    /** Columns that hold unverified rows. */
    unverified: boolean[];
    /** Columns of several values together (`SpecRow.other`), drawn in a neutral color; absent when none is. */
    others?: boolean[];
    /** The first series' column, for formatting every value. */
    column?: SpecColumn;
}

/** A label under a chart's axis, of the column `i`. */
export interface AxisLabel {
    i: number;
    text: string;
}

/**
 * The labels to draw of a chart's x axis: every `every`th. Where the columns are of more than one year, the first
 * label drawn of each year says it ("Jan 2026"), so that no two read alike; when those don't all fit, fewer are drawn.
 */
export function axisLabels(
    { labels, titles, years }: Pick<ChartModel, 'labels' | 'years'> & { titles?: string[] },
    every: number,
    fits: (labels: AxisLabel[]) => boolean,
): AxisLabel[] {
    for (let step = every; ; step++) {
        const drawn = labels.flatMap((text, i) =>
            i % step ? [] : [{ i, text: years?.[i] && years[i] !== years[i - step] ? (titles?.[i] ?? text) : text }],
        );
        if (!years || step >= labels.length || fits(drawn)) {
            return drawn;
        }
    }
}

/** A series' figure as the result gives it. */
export const chartCell = ({ values, digits }: ChartSeries, i: number): SpecCell => digits?.[i] ?? values[i] ?? null;

/** Whether there is anything to draw: a figure of any series, or of what they are compared with. */
export const hasPoints = ({ series, comparison }: ChartModel) =>
    [...series, ...(comparison ? [comparison] : [])].some(({ values }) => values.some((value) => value !== null));

/** The days that count of a row's period: the display window's, or `window`'s. */
const rowCut = (row: SpecRow, window: string | undefined) => row.cut?.find((cut) => cut.window === window);
const isShort = (cut: BucketCut | undefined) => cut !== undefined && cut.days < cut.of;
/** How many of its days count of a row's period, where not all do; undefined too from a server that doesn't say. */
export const shortCut = (row: SpecRow, window?: string): BucketCut | undefined => {
    const cut = rowCut(row, window);
    return isShort(cut) ? cut : undefined;
};

/** Whether a row's period contains today, for the window `window` (or any). */
const runsNow = ({ partial }: SpecRow, window: string | undefined) =>
    partial === true ||
    (Array.isArray(partial) && (window === undefined ? partial.length > 0 : partial.includes(window)));

/**
 * Whether any of a row's periods is cut short, the earlier one it is compared with too, unless that
 * counts as many days as the row's own (February's 28 against 28 of a leap year's 29). An answer
 * from before `cut` says it only of today.
 */
export const rowPartial = (row: SpecRow) => {
    const own = rowCut(row, undefined);
    return (
        runsNow(row, undefined) ||
        !!row.cut?.some((cut) => isShort(cut) && (own === undefined || cut === own || cut.days !== own.days))
    );
};

/** The series, labels and markers a chart draws from `result`. */
export function chartModel(
    result: Pick<SpecResult, 'columns' | 'rows' | 'users'> & { today?: string },
    input: ChartInput,
): ChartModel {
    const rows = result.rows;
    const x = { column: input.x, bucket: input.bucket };
    const labels = (size: LabelSize) => rows.map((row) => rowLabel(result, row, x, size, input.words ?? NO_WORDS));
    const column = columnOf(result, input.series[0]?.column ?? '');
    const seriesOf = ({ column: name, label }: SeriesInput): ChartSeries => {
        const days = rows.map(({ recorded }) => {
            const day = sampledOn(recorded, name);
            return day && recordedDay(day, result.today ?? day, 'short');
        });
        const digits = rows.map(({ values }) => {
            const value = values[name];
            return typeof value === 'string' && isPastSafe(value) ? value : undefined;
        });
        return {
            label,
            values: rows.map((row) => figure(row.values[name])),
            ...(digits.some(Boolean) ? { digits } : {}),
            ...(days.some(Boolean) ? { days, uses: rows.map(({ recorded }) => usesDay(recorded, name)) } : {}),
        };
    };
    const years = rows.map(({ values }) => {
        const start = values[input.x] ?? null;
        return isDay(start) ? start.slice(0, 4) : '';
    });
    const dated = input.bucket !== undefined && input.bucket !== 'year';
    return {
        labels: labels('short'),
        titles: labels('full'),
        periods: labels('period'),
        ...(dated && new Set(years.filter(Boolean)).size > 1 ? { years } : {}),
        series: input.series.map(seriesOf),
        ...(input.comparison ? { comparison: seriesOf(input.comparison) } : {}),
        // A bar is its own window's: one whose comparison alone is cut is whole.
        partial: rows.map((row) => isShort(rowCut(row, column?.window)) || runsNow(row, column?.window)),
        cuts: rows.map((row) => shortCut(row, column?.window)),
        unverified: rows.map((row) => row.unverified === true),
        ...(rows.some((row) => row.other) ? { others: rows.map((row) => row.other === true) } : {}),
        column,
    };
}

/**
 * How many of its groups an answer shows, for the line that says so; null when it shows all of them, or the
 * others as a row of their own.
 */
export const shownOf = ({
    limited,
    rows,
}: Pick<SpecResult, 'limited' | 'rows'>): { shown: number; of: number } | null =>
    limited && !rows.some((row) => row.other) ? { shown: limited.groups, of: limited.of } : null;

/** A line of a chart's note: a word key of its client's (`chart.<key>`) and what fills it. */
export interface NoteText {
    key:
        | 'partial'
        | 'partial-days'
        | 'partial-list'
        | 'partial-part'
        | 'whole-part'
        | 'earlier-days'
        | 'earlier-whole'
        | 'earlier-both'
        | 'earlier-list'
        | 'earlier-more'
        | 'note-both';
    values: Record<string, string | number | NoteText | (string | NoteText)[]>;
}

/**
 * The note of `model`, which `chartModel` made of `result`: its marked columns with the days that
 * count of each, then the earlier periods beside them that count a different number of days. Null
 * with nothing to say. It keeps to two lines on a phone, so it names at most three periods.
 */
export function chartNote(
    result: Pick<SpecResult, 'columns' | 'rows'>,
    input: ChartInput,
    model: ChartModel,
): NoteText | null {
    const against = input.comparison && columnOf(result, input.comparison.column)?.window;
    const columns = result.rows.map((row, i) => {
        const [own, before] = [rowCut(row, model.column?.window), rowCut(row, against)];
        const uneven =
            (isShort(own) || isShort(before)) &&
            own &&
            before &&
            own.days !== before.days &&
            model.comparison?.values[i] !== null;
        return {
            i,
            own,
            before: against !== undefined && uneven ? before : undefined,
            marked: model.partial[i] === true,
        };
    });
    // Alone, a column has its whole name; several go by their axis labels, to stay short, unless two share one.
    const named = columns.filter(({ marked, before }) => marked || before);
    const distinct = (names: string[]) => new Set(named.map(({ i }) => names[i])).size;
    const short = distinct(model.titles) > 1 && distinct(model.labels) === distinct(model.titles);
    const nameOf = (i: number) => (short ? model.labels : model.titles)[i]!;
    const once = <T extends { i: number }>(all: T[]) => [...new Map(all.map((one) => [nameOf(one.i), one])).values()];
    const part = (i: number, cut: BucketCut | undefined): string | NoteText => {
        const label = nameOf(i);
        return !cut
            ? label
            : isShort(cut)
              ? { key: 'partial-part', values: { label, done: cut.days, count: cut.of } }
              : { key: 'whole-part', values: { label, count: cut.of } };
    };

    const marked = once(columns.filter((column) => column.marked));
    const uneven = once(columns.flatMap(({ i, before, marked }) => (before ? [{ i, before, marked }] : [])));
    const [one] = marked;
    const partial: NoteText | null = !one
        ? null
        : marked.length > 1
          ? { key: 'partial-list', values: { parts: marked.map(({ i, own }) => part(i, own)) } }
          : one.own
            ? { key: 'partial-days', values: { label: nameOf(one.i), done: one.own.days, count: one.own.of } }
            : { key: 'partial', values: { label: nameOf(one.i) } };
    const [first] = uneven;
    if (!first) {
        return partial;
    }
    const name = input.comparison!.label;
    const same = uneven.length === marked.length && uneven.every((column) => column.marked);
    const { days, of } = first.before;
    const earlier: NoteText =
        same && uneven.length === 1
            ? isShort(first.before)
                ? { key: 'earlier-days', values: { name, done: days, count: of } }
                : { key: 'earlier-whole', values: { name, count: of } }
            : same && uneven.length === 2
              ? { key: 'earlier-both', values: { name, days: uneven.map(({ before }) => String(before.days)) } }
              : uneven.length + marked.length <= 3
                ? { key: 'earlier-list', values: { name, parts: uneven.map(({ i, before }) => part(i, before)) } }
                : { key: 'earlier-more', values: { name, count: uneven.length } };
    return partial ? { key: 'note-both', values: { partial, earlier } } : earlier;
}

/**
 * A chart's note as a screen reader says it: without the asterisk before it,
 * which only points at the ones on the axis, and those aren't read.
 */
export const spokenNote = (words: string) => words.replace(/^\*\s*/, '');

/** A check's state: unknown when its query failed or the viewer can't read a side. */
export type CheckStatus = 'pass' | 'fail' | 'unknown';

/** One check's result, as a dashboard's checks answer it. */
export interface CheckResult {
    name: string;
    label: string;
    status: CheckStatus;
    /** The two figures compared, and how far apart they are. */
    left?: number | null;
    right?: number | null;
    difference?: number | null;
    /** The difference allowed. */
    tolerance?: number;
    /** Rows checked, and rows that didn't match. */
    rows?: number;
    unmatched?: number;
    /**
     * A share check's figures, beside `rows` and `unmatched` (what a client
     * from before the kind shows): the share found and the most allowed, as
     * fractions, and for a field's sum the whole it is of, with its column.
     */
    share?: number;
    max?: number;
    whole?: { value: number; column?: FigureColumn };
    /**
     * A fresh check's newest value and the oldest that passes: a date, or a
     * date and time as the dashboard's zone reads it, with its offset. Such a
     * check has `rows` and `unmatched` too, for a client from before the kind:
     * the newest row, and 1 when it is too old.
     */
    newest?: string;
    limit?: string;
    /** Why it couldn’t run, in English: for agents and logs. A screen words `reasonCode`. */
    reason?: string;
    /** Why it couldn’t run, as a key the blocks translate (`blocks:checks.reason_<code>`). */
    reasonCode?:
        | 'no_access'
        | 'source_unavailable'
        | 'rate_limited'
        | 'busy'
        | 'query_failed'
        | 'nothing_to_check'
        | 'mixed_signs'
        | 'no_dates';
    /** What the reason’s words fill in. */
    reasonParams?: { source?: string };
    at: number;
}

/** The worst state of a set of checks: one failing beats one that can't run; null while there are none. */
export function worstStatus(checks: readonly Pick<CheckResult, 'status'>[]): CheckStatus | null {
    if (!checks.length) {
        return null;
    }
    if (checks.some((check) => check.status === 'fail')) {
        return 'fail';
    }
    return checks.some((check) => check.status === 'unknown') ? 'unknown' : 'pass';
}
