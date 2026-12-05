/**
 * The headless half of dashboard blocks (CB-452): what a block draws,
 * worked out from a query spec's result (`SpecResult`) without React, so
 * the web's blocks (`@socio/plugin-ui`) and Socio Mobile read figures
 * and chart series the same way.
 */
import type { SpecCell, SpecColumn, SpecResult, SpecRow } from '../dataset-query/result.js';
import { dateTimeFormat, numberFormat } from '../locale.js';

/** A figure as a number: numbers only; anything else is no figure. */
export const figure = (value: SpecCell | undefined): number | null =>
    typeof value === 'number' && Number.isFinite(value) ? value : null;

/** The column a result names `name`, if it has one. */
export const columnOf = (result: Pick<SpecResult, 'columns'>, name: string) =>
    result.columns.find((column) => column.name === name);

/** What a figure's format needs to know of its column. */
export type FigureColumn = Pick<SpecColumn, 'kind' | 'currency' | 'minorUnits'>;

const amountOf = (value: number, column: FigureColumn | undefined) => {
    if (column?.kind !== 'currency' || !column.currency || !column.minorUnits) {
        return value;
    }
    const digits = numberFormat({ style: 'currency', currency: column.currency }).resolvedOptions();
    return value / 10 ** (digits.maximumFractionDigits ?? 2);
};

/**
 * A figure as text, by its column's kind: `full` in tiles, tables and
 * tooltips ($142,600; cents only under 1,000, and not on whole amounts), `short` on
 * axes ($50K).
 */
export function formatFigure(value: number | null, column: FigureColumn | undefined, size: 'full' | 'short' = 'full') {
    if (value === null) {
        return '';
    }
    const currency = column?.kind === 'currency' && column.currency ? column.currency : undefined;
    const amount = amountOf(value, column);
    if (size === 'short') {
        const options: Intl.NumberFormatOptions = { notation: 'compact', maximumFractionDigits: 1 };
        if (column?.kind === 'percent') {
            return numberFormat({ style: 'percent', maximumFractionDigits: 1 }).format(amount);
        }
        return numberFormat(currency ? { ...options, style: 'currency', currency } : options).format(amount);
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

/** A change's ratio as a signed percent ("+6.3%", "−2.4%"). */
export const formatRatio = (ratio: number) =>
    numberFormat({ style: 'percent', maximumFractionDigits: 1, minimumFractionDigits: 1, signDisplay: 'exceptZero' })
        .format(ratio)
        .replace('-', '−');

/** The time buckets a chart's x axis may be. */
export type Bucket = 'day' | 'week' | 'month' | 'quarter' | 'year';

const day = (iso: string) => Date.parse(`${iso.slice(0, 10)}T00:00:00Z`);

/** A bucket's first day as an axis label (`short`, "Jan") or a tooltip title ("Jan 2026"). */
export function bucketLabel(value: SpecCell, bucket: Bucket | undefined, size: 'short' | 'full'): string {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}/.test(value) || !bucket) {
        return value === null ? '' : String(value);
    }
    const at = day(value);
    const utc = { timeZone: 'UTC' } as const;
    switch (bucket) {
        case 'year':
            return dateTimeFormat({ ...utc, year: 'numeric' }).format(at);
        case 'quarter':
        case 'month':
            return dateTimeFormat(
                size === 'short' ? { ...utc, month: 'short' } : { ...utc, month: 'short', year: 'numeric' },
            ).format(at);
        default:
            return dateTimeFormat(
                size === 'short' ? { ...utc, month: 'short', day: 'numeric' } : { ...utc, dateStyle: 'medium' },
            ).format(at);
    }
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
}

export interface ChartSeries {
    label: string;
    values: (number | null)[];
}

/** What a bar or line chart draws, from one result. */
export interface ChartModel {
    /** Axis labels ("Jan") and tooltip titles ("Jan 2026"), one per column. */
    labels: string[];
    titles: string[];
    series: ChartSeries[];
    comparison?: ChartSeries;
    /** Columns over a period that contains today (drawn hatched, labeled with *). */
    partial: boolean[];
    /** Columns that hold unverified rows. */
    unverified: boolean[];
    /** The first series' column, for formatting every value. */
    column?: SpecColumn;
}

/** Whether a row's period contains today, for the window `window` (or any). */
export function rowPartial(row: SpecRow, window: string | undefined) {
    if (row.partial === true) {
        return true;
    }
    return Array.isArray(row.partial) && (window === undefined ? row.partial.length > 0 : row.partial.includes(window));
}

/** The series, labels and markers a chart draws from `result`. */
export function chartModel(result: Pick<SpecResult, 'columns' | 'rows'>, input: ChartInput): ChartModel {
    const rows = result.rows;
    const column = columnOf(result, input.series[0]?.column ?? '');
    const values = (name: string) => rows.map((row) => figure(row.values[name]));
    return {
        labels: rows.map((row) => bucketLabel(row.values[input.x] ?? null, input.bucket, 'short')),
        titles: rows.map((row) => bucketLabel(row.values[input.x] ?? null, input.bucket, 'full')),
        series: input.series.map((series) => ({ label: series.label, values: values(series.column) })),
        ...(input.comparison
            ? { comparison: { label: input.comparison.label, values: values(input.comparison.column) } }
            : {}),
        partial: rows.map((row) => rowPartial(row, column?.window)),
        unverified: rows.map((row) => row.unverified === true),
        column,
    };
}

const DAY_MS = 86_400_000;
const daysInMonth = (year: number, month: number) => new Date(Date.UTC(year, month + 1, 0)).getUTCDate();

/**
 * How far a partial bucket has run: `today` is day `done` of its `total`
 * (December 2 is day 2 of 31). Null for a day bucket, or a date outside it.
 */
export function partialDays(start: string, today: string, bucket: Bucket): { done: number; total: number } | null {
    const from = day(start);
    const at = day(today);
    if (!Number.isFinite(from) || !Number.isFinite(at) || bucket === 'day' || at < from) {
        return null;
    }
    const first = new Date(from);
    const [year, month] = [first.getUTCFullYear(), first.getUTCMonth()];
    const total =
        bucket === 'week'
            ? 7
            : bucket === 'month'
              ? daysInMonth(year, month)
              : bucket === 'quarter'
                ? daysInMonth(year, month) + daysInMonth(year, month + 1) + daysInMonth(year, month + 2)
                : (Date.UTC(year + 1, 0, 1) - Date.UTC(year, 0, 1)) / DAY_MS;
    const done = Math.round((at - from) / DAY_MS) + 1;
    return done > total ? null : { done, total };
}
