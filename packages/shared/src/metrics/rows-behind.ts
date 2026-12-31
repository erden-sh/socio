/**
 * The rows a metric's figure is made of, as they are in the table: those in
 * its dates and filters that one of its sums or counts takes. What an
 * exclusion leaves out isn't among them. A row a sum takes but that holds no
 * amount is, marked as not counted, since people ask which those are.
 */
import type { SpecCell, SpecColumn, SpecResult } from '../dataset-query/result.js';
import type { BehindAsked, FigureMeasures, MeasureExpr } from '../dataset-query/spec.js';

import { exprMeasures } from './definition.js';

/** The most rows one read gives. Read once: a list asked for in parts could change between them. */
export const ROWS_BEHIND_LIMIT = 500;

export interface RowBehind {
    /** The row's own key (`rowKey`), to open it by; an analytical table's rows have none. */
    key?: string;
    /** Every column, as the table shows it. */
    values: Record<string, SpecCell>;
    /**
     * What it brings to each of the figure's measures that takes it, by the
     * measure's name: for a sum, an average or an extreme the exact amount, a
     * plain decimal (`1250`, `-12.5`) in the column's own unit; `1` for a count.
     * Null when it holds nothing to count.
     */
    brings: Record<string, string | null>;
    /** Whether it brings something to any of them. Those that don't come last. */
    counted: boolean;
}

export interface RowsBehind {
    columns: SpecColumn[];
    /**
     * Counted ones first, each by the day it counts on, the newest first; a
     * smallest or largest amount starts with that amount.
     */
    rows: RowBehind[];
    /**
     * All there are, however many are given: `rows`, and how many of them count.
     * Left out of a cut list where counting them would take longer than a
     * query may (a table that isn't analytical): these are the first ones then.
     */
    total?: { rows: number; counted: number };
    /** The date they go by, the oldest first, where that was asked for and all of them have it (`BehindAsked`). */
    by?: string;
    /** All of them have one value in the column that was asked about. */
    same?: true;
    /** `rows` isn't all of them: there are more than the limit, or they hold more than one answer may. */
    truncated: boolean;
    /** The people that `person` and `people` values name, by id. */
    users?: SpecResult['users'];
    timeZone: string;
    at: number;
}

/** What the runner is asked for: the rows behind a figure worked out as `value`; `lacking`: only those without an amount for one of these. */
export const behindFigure = (
    value: MeasureExpr,
    limit: number,
    { lacking, ...of }: BehindAsked & { lacking?: readonly string[] | undefined } = {},
): FigureMeasures => ({
    behind: {
        measures: [...new Set(exprMeasures(value).map(({ name }) => name))],
        limit,
        ...(lacking ? { lacking } : {}),
        ...of,
    },
});

/** The runner's answer to it. */
export function rowsBehind({ columns, rows, totals, truncated, behind, users, timeZone, at }: SpecResult): RowsBehind {
    return {
        columns,
        rows: rows.map(({ key, values, brings = {} }) => ({
            ...(key === undefined ? {} : { key }),
            values,
            brings,
            counted: Object.values(brings).some((amount) => amount !== null),
        })),
        ...(totals ? { total: { rows: Number(totals.rows), counted: Number(totals.counted) } } : {}),
        truncated,
        ...behind,
        ...(users ? { users } : {}),
        timeZone,
        at,
    };
}

const DECIMAL = /^(-?)(\d+)(?:\.(\d*))?(?:e([+-]?\d+))?$/i;

/** A number as a plain decimal, digit for digit: never rounded, no exponent, no zeros at its end. Any other value as text. */
export function exactAmount(value: SpecCell): string | null {
    if (value === null || typeof value === 'boolean') {
        return value === null ? null : String(value);
    }
    const parts = DECIMAL.exec(String(value));
    if (!parts) {
        return String(value);
    }
    const [, sign = '', whole = '', fraction = '', power = '0'] = parts;
    const places = fraction.length - Number(power);
    const digits = whole + fraction + '0'.repeat(Math.max(0, -places));
    return written(BigInt(sign + digits), Math.max(0, places));
}

/** `units` of 1 / 10^places. */
function written(units: bigint, places: number): string {
    const digits = (units < 0n ? -units : units).toString().padStart(places + 1, '0');
    const at = digits.length - places;
    const fraction = digits.slice(at).replace(/0+$/, '');
    return `${units < 0n ? '-' : ''}${digits.slice(0, at)}${fraction ? `.${fraction}` : ''}`;
}

/** What the amounts of a sum, or the ones of a count, add up to, digit for digit; NaN when one is no plain decimal. */
export function addAmounts(amounts: Iterable<string>): string {
    let [units, places] = [0n, 0];
    for (const amount of amounts) {
        if (!/^-?\d+(\.\d+)?$/.test(amount)) {
            return 'NaN';
        }
        const [whole = '0', fraction = ''] = amount.split('.');
        const more = fraction.length - places;
        if (more > 0) {
            units *= 10n ** BigInt(more);
            places = fraction.length;
        }
        units += BigInt(whole + fraction) * 10n ** BigInt(Math.max(0, -more));
    }
    return written(units, places);
}
