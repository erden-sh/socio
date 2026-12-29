/**
 * The answers of a metric query's reads (`MetricPlan`) as one result, as if
 * one query had read them: rows matched by their steps and splits, ratios
 * worked out from their two parts for each row, each subtotal and the total.
 *
 * A figure a read has no row for:
 * - A flow or a distinct count is 0, when another read has a value there: a
 *   region with sales and no refunds had 0 refunds. It is the rule a metric's
 *   own arithmetic follows (`zeroFilledMeasures`).
 * - A balance stays empty: no row says what the level was.
 * - After a read that was cut short it stays empty too, since the row may be
 *   among those left out. The result then says it is `truncated`.
 * - Where no read has a value, all of them stay empty, as each does alone.
 */
import type { SpecCell, SpecColumn, SpecResult, SpecRow } from '../dataset-query/result.js';
import type { QuerySort } from '../dataset-query/spec.js';
import { ratioFigure } from '../metrics/query.js';
import type { MetricUnit } from '../metrics/units.js';

import type { MetricFigure, MetricPlan } from './metric-expand.js';
import { METRIC_TIME_COLUMN } from './metric-refs.js';

type Values = Readonly<Record<string, SpecCell>>;

/** A figure's column, in the unit its version was published with. */
function figureColumn(metric: string, unit: MetricUnit): SpecColumn {
    const column = { name: metric, measure: metric, role: 'measure' } as const;
    return unit.unit === 'money'
        ? { ...column, kind: 'currency', currency: unit.currency, ...(unit.minorUnits ? { minorUnits: true } : {}) }
        : { ...column, kind: unit.unit === 'percent' ? 'percent' : 'number' };
}

/** A whole number past 2^53 comes as its digits; a ratio needs no more than a double of it. */
const amount = (cell: SpecCell) => (cell === null || cell === '' ? null : Number(cell));

/** The figures of one row from each read's values there: `undefined` where a read has no row. */
function figuresOf(
    { reads, figures }: MetricPlan,
    results: readonly SpecResult[],
    values: ReadonlyArray<Values | undefined>,
): Record<string, SpecCell> {
    const cells = reads.map(({ metric }, i) => values[i]?.[metric] ?? null);
    const unknown = values.map((row, i) => !row && results[i]!.truncated);
    const some = cells.some((cell) => cell !== null);
    const figure = (of: MetricFigure): SpecCell => {
        if ('read' in of) {
            const { read } = of;
            const none = some && !unknown[read] && reads[read]!.kind !== 'balance' ? 0 : null;
            return cells[read] ?? none;
        }
        const { numerator, denominator } = of;
        return unknown[numerator] || unknown[denominator]
            ? null
            : ratioFigure(amount(cells[numerator]!), amount(cells[denominator]!), reads[numerator]!.kind);
    };
    return Object.fromEntries(figures.map((of) => [of.metric, figure(of)]));
}

/** Values as an ascending query orders them: numbers, then text by its letters. */
function compareCells(a: SpecCell, b: SpecCell): number {
    if (typeof a === 'number' && typeof b === 'number') {
        return a - b;
    }
    if (typeof a !== typeof b) {
        return typeof a === 'number' ? -1 : typeof b === 'number' ? 1 : 0;
    }
    const [x, y] = [String(a), String(b)];
    const [low, high] = [x.toLowerCase(), y.toLowerCase()];
    return low < high ? -1 : low > high ? 1 : x < y ? -1 : x > y ? 1 : 0;
}

/**
 * Two lists of a split's values, each in the order its read gave them, as one.
 * That order is the field's (a choice's options, a person's name), which only
 * the read knows, so it is kept; values only one list has go by `compareCells`
 * among those between the same two they share.
 */
function weave(a: readonly SpecCell[], b: readonly SpecCell[]): SpecCell[] {
    const places = new Map(a.map((value, i) => [value, i]));
    const out: SpecCell[] = [];
    let from = 0;
    let waiting: SpecCell[] = [];
    const flush = (to: number) => {
        for (; from < to; from++) {
            while (waiting.length && compareCells(waiting[0]!, a[from]!) < 0) {
                out.push(waiting.shift()!);
            }
            out.push(a[from]!);
        }
        out.push(...waiting);
        waiting = [];
    };
    for (const value of b) {
        const place = places.get(value);
        if (place === undefined) {
            waiting.push(value);
        } else if (place >= from) {
            flush(place);
            out.push(value);
            from = place + 1;
        }
    }
    flush(a.length);
    return out;
}

/** Each value's place in the order of split `dims[at]`: read off the rows that share the splits before it. */
function placesOf(results: readonly SpecResult[], dims: readonly string[], at: number): Map<SpecCell, number> {
    let order: SpecCell[] = [];
    for (const { rows } of results) {
        const lists = new Map<string, Set<SpecCell>>();
        for (const { values } of rows) {
            const before = JSON.stringify(dims.slice(0, at).map((dim) => values[dim] ?? null));
            const value = values[dims[at]!] ?? null;
            if (value !== null) {
                lists.set(before, (lists.get(before) ?? new Set()).add(value));
            }
        }
        for (const list of lists.values()) {
            order = weave(order, [...list]);
        }
    }
    return new Map(order.map((value, i) => [value, i]));
}

/** Rows by `sort`, then by their steps and splits, as a query orders them. */
function sorted(rows: SpecRow[], results: readonly SpecResult[], dims: readonly string[], sort: readonly QuerySort[]) {
    const places = new Map(dims.map((dim, i) => [dim, placesOf(results, dims, i)]));
    const terms: QuerySort[] = [...sort, ...dims.map((field) => ({ field, dir: 'asc' as const }))];
    const keyOf = ({ values }: SpecRow, field: string) => {
        const value = values[field] ?? null;
        return value === null ? null : (places.get(field)?.get(value) ?? Number(value));
    };
    return rows.sort((a, b) => {
        for (const { field, dir, empty } of terms) {
            const [x, y] = [keyOf(a, field), keyOf(b, field)];
            if (x !== y) {
                if (x === null || y === null) {
                    return (x === null) === (empty === 'first') ? -1 : 1;
                }
                return dir === 'desc' ? y - x : x - y;
            }
        }
        return 0;
    });
}

/** A read's answer with its steps in the column every metric's are in. */
function steppedInTime(result: SpecResult): SpecResult {
    const time = result.columns.find((column) => column.role === 'time')?.name;
    if (time === undefined || time === METRIC_TIME_COLUMN) {
        return result;
    }
    const renamed = (rows: SpecRow[]) =>
        rows.map(({ values: { [time]: at, ...values }, ...row }) => ({
            ...row,
            values: { ...(at === undefined ? {} : { [METRIC_TIME_COLUMN]: at }), ...values },
        }));
    const { subtotals } = result;
    return {
        ...result,
        columns: result.columns.map((c) => (c.name === time ? { ...c, name: METRIC_TIME_COLUMN } : c)),
        rows: renamed(result.rows),
        ...(subtotals
            ? {
                  subtotals: Object.fromEntries(
                      Object.entries(subtotals).map(([dim, rows]) => [
                          dim === time ? METRIC_TIME_COLUMN : dim,
                          renamed(rows),
                      ]),
                  ),
              }
            : {}),
    };
}

/** One result from the answers of `plan.reads`, in their order. */
export function mergeMetricResults(plan: MetricPlan, answers: readonly SpecResult[]): SpecResult {
    const results = answers.map(steppedInTime);
    const first = results[0]!;
    const splits = first.columns.filter((column) => column.role !== 'measure');
    // A query orders its rows by step first, wherever that column stands.
    const steps = (column: SpecColumn) => (column.role === 'time' ? 0 : 1);
    const dims = [...splits].sort((a, b) => steps(a) - steps(b)).map((column) => column.name);

    const merge = (lists: ReadonlyArray<readonly SpecRow[]>, by: readonly string[]): SpecRow[] => {
        const found = new Map<string, Array<SpecRow | undefined>>();
        lists.forEach((rows, i) => {
            for (const row of rows) {
                const key = JSON.stringify(by.map((dim) => row.values[dim] ?? null));
                const same = found.get(key) ?? lists.map(() => undefined);
                same[i] = row;
                found.set(key, same);
            }
        });
        return [...found.values()].map((same) => {
            const present = same.filter((row) => row !== undefined);
            const split = Object.fromEntries(by.map((dim) => [dim, present[0]!.values[dim] ?? null]));
            const values = same.map((row) => row?.values);
            return {
                values: { ...split, ...figuresOf(plan, results, values) },
                ...(present.some((row) => row.partial) ? { partial: true as const } : {}),
                ...(present.some((row) => row.unverified) ? { unverified: true as const } : {}),
            };
        });
    };
    const subtotals = Object.keys(first.subtotals ?? {}).map((dim) => {
        const rows = merge(
            results.map((result) => result.subtotals?.[dim] ?? []),
            [dim],
        );
        return [dim, sorted(rows, results, [dim], [])] as const;
    });
    const excluded = results.flatMap((result) => result.excluded ?? []);
    const window = results.find((result) => result.window)?.window;
    const from = results.map((result) => result.sourceRange.from);
    const to = results.map((result) => result.sourceRange.to);
    const users = Object.assign({}, ...results.map((result) => result.users)) as NonNullable<SpecResult['users']>;
    return {
        engine: first.engine,
        columns: [...splits, ...plan.figures.map(({ metric, unit }) => figureColumn(metric, unit))],
        rows: sorted(
            merge(
                results.map((result) => result.rows),
                dims,
            ),
            results,
            dims,
            plan.sort,
        ),
        totals: figuresOf(
            plan,
            results,
            // The total is whole even when the rows were cut short.
            results.map((result) => result.totals ?? {}),
        ),
        ...(subtotals.length ? { subtotals: Object.fromEntries(subtotals) } : {}),
        ...(excluded.length
            ? {
                  excluded: {
                      // Two metrics may leave out the same rows, so this is at least how many there are.
                      rows: Math.max(...excluded.map(({ rows }) => rows)),
                      value: Object.fromEntries(
                          plan.figures.map((of) => [
                              of.metric,
                              'read' in of ? (results[of.read]!.excluded?.value[of.metric] ?? null) : null,
                          ]),
                      ),
                  },
              }
            : {}),
        truncated: results.some((result) => result.truncated),
        timeZone: first.timeZone,
        today: first.today,
        ...(window ? { window } : {}),
        sourceRange: {
            from: from.includes(null) ? null : [...from].sort()[0]!,
            to: to.includes(null) ? null : [...to].sort().at(-1)!,
        },
        ...(Object.keys(users).length ? { users } : {}),
        at: Math.min(...results.map((result) => result.at)),
        cached: results.every((result) => result.cached),
    };
}
