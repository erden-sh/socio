/**
 * The answers of a metric query's reads (`MetricPlan`) as one result, as if
 * one query had read them: rows matched by their steps and splits, ratios
 * worked out from their two parts for each row, each subtotal and the total.
 *
 * A figure a read gives no value for:
 * - A flow or a distinct count over no rows is 0, when another read has a value
 *   there: a region with sales and no refunds had 0 refunds. It is the rule a
 *   metric's own arithmetic follows (`zeroFilledMeasures`).
 * - Over rows that hold no amount it stays empty: what they add up to isn't known.
 * - A balance stays empty: no row says what the level was.
 * - After a read that was cut short it stays empty, since the row may be among
 *   those left out. The result then says it is `truncated`.
 * - Where no read has a value, all of them stay empty, as each does alone.
 *
 * Each empty figure comes with its reason (`EmptyReason`).
 */
import type { EmptyFigures, EmptyReason, SpecCell, SpecColumn, SpecResult, SpecRow } from '../dataset-query/result.js';
import type { MeasureExpr, QuerySort } from '../dataset-query/spec.js';
import { ratioFigure } from '../metrics/query.js';
import type { MetricUnit } from '../metrics/units.js';

import type { MetricFigure, MetricPlan } from './metric-expand.js';
import { METRIC_TIME_COLUMN } from './metric-refs.js';

type Values = Readonly<Record<string, SpecCell>>;
/** One read's row: its steps and splits in the merged result's order, apart from its measures, whose names are the metric's own. */
interface Part {
    at: SpecCell[];
    row: SpecRow;
}

/** A figure's column, in the unit its version was published with. */
function figureColumn(metric: string, unit: MetricUnit): SpecColumn {
    const column = { name: metric, measure: metric, role: 'measure' } as const;
    return unit.unit === 'money'
        ? { ...column, kind: 'currency', currency: unit.currency, ...(unit.minorUnits ? { minorUnits: true } : {}) }
        : { ...column, kind: unit.unit === 'percent' ? 'percent' : 'number' };
}

/** A figure, or why it is empty; neither when that can't be told. */
type Figure = { value: SpecCell; why?: EmptyReason };

/** The figures of one row from each read's values there (`undefined` where a read has no row), and why the empty ones are. */
function figuresOf(
    { reads, figures }: MetricPlan,
    results: readonly SpecResult[],
    values: ReadonlyArray<Values | undefined>,
): { values: Record<string, SpecCell>; empty?: EmptyFigures } {
    /** Each read's own figure, before any is taken for 0. */
    const found = reads.map(({ metric, kind, rows, coarse }, i): Figure => {
        const row = values[i];
        const value = row?.[metric] ?? null;
        if (value !== null) {
            return { value };
        }
        if (row ? rows.some((count) => Number(row[count] ?? 0) > 0) : results[i]!.truncated) {
            return { value, ...(!row ? { why: 'cut_short' } : coarse ? {} : { why: 'no_amounts' }) };
        }
        return { value, why: kind === 'balance' ? 'no_level' : 'no_rows' };
    });
    const some = found.some(({ value }) => value !== null);
    const figure = (of: MetricFigure): Figure => {
        if ('read' in of) {
            const own = found[of.read]!;
            return some && own.why === 'no_rows' ? { value: 0 } : own;
        }
        const [top, bottom] = [found[of.numerator]!, found[of.denominator]!];
        const unknown = [top, bottom].find(({ value, why }) => value === null && why !== 'no_rows');
        if (unknown) {
            return unknown;
        }
        // A whole number past 2^53 comes as its digits; a ratio needs no more than a double of it.
        const [over, under] = [top, bottom].map(({ value }) => (value === null ? null : Number(value)));
        const value = ratioFigure(over!, under!, reads[of.numerator]!.kind);
        return value === null ? { value, why: over === null && under === null ? 'no_rows' : 'no_divisor' } : { value };
    };
    const all = figures.map((of) => [of.metric, figure(of)] as const);
    const empty = all.flatMap(([metric, { why }]) => (why ? [[metric, why] as const] : []));
    return {
        values: Object.fromEntries(all.map(([metric, { value }]) => [metric, value])),
        ...(empty.length ? { empty: Object.fromEntries(empty) } : {}),
    };
}

/** What a read left out of its figure (`SpecResult.excluded`): its value over what it left out of each measure. */
function excludedFigure(value: MeasureExpr, left: Readonly<Record<string, number | null>>): number | null {
    let some = false;
    const over = (expr: MeasureExpr): number => {
        if (typeof expr !== 'object') {
            const amount = typeof expr === 'string' ? (left[expr] ?? null) : expr;
            some ||= typeof expr === 'string' && amount !== null;
            return amount ?? 0;
        }
        const [op, args] = Object.entries(expr)[0] as [string, MeasureExpr[]];
        return args
            .map(over)
            .reduce((a, b) => (op === 'add' ? a + b : op === 'sub' ? a - b : op === 'mul' ? a * b : a / b));
    };
    const figure = over(value);
    return some && Number.isFinite(figure) ? figure : null;
}

/** Two values, neither empty, as the database orders a split's or a figure's: numbers exactly, then text by its code. */
function compareCells(a: SpecCell, b: SpecCell): number {
    const exact = (cell: SpecCell) => (typeof cell === 'string' ? cell : Number(cell));
    const [x, y] = [exact(a), exact(b)];
    if (typeof x !== typeof y) {
        return typeof x === 'number' ? -1 : 1;
    }
    return x < y ? -1 : x > y ? 1 : 0;
}
/** Figures, which come as their digits past 2^53: compared whole. */
function compareFigures(a: SpecCell, b: SpecCell): number {
    const exact = (cell: SpecCell) => (typeof cell === 'string' && /^-?\d+$/.test(cell) ? BigInt(cell) : Number(cell));
    const [x, y] = [exact(a), exact(b)];
    return x < y ? -1 : x > y ? 1 : 0;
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

/** Each value's place in the order of the split at `at`: read off the rows that share the splits before it. */
function placesOf(lists: ReadonlyArray<readonly Part[]>, at: number): Map<SpecCell, number> {
    let order: SpecCell[] = [];
    for (const parts of lists) {
        const under = new Map<string, Set<SpecCell>>();
        for (const part of parts) {
            const before = JSON.stringify(part.at.slice(0, at));
            const value = part.at[at]!;
            if (value !== null) {
                under.set(before, (under.get(before) ?? new Set()).add(value));
            }
        }
        for (const values of under.values()) {
            order = weave(order, [...values]);
        }
    }
    return new Map(order.map((value, i) => [value, i]));
}

/** The reads' rows as one list, matched by `dims` and ordered by `sort`, then by those, as a query orders them. */
function mergeRows(
    plan: MetricPlan,
    results: readonly SpecResult[],
    lists: ReadonlyArray<readonly Part[]>,
    dims: readonly string[],
    sort: readonly QuerySort[],
): SpecRow[] {
    const found = new Map<string, Array<Part | undefined>>();
    lists.forEach((parts, i) => {
        for (const part of parts) {
            const key = JSON.stringify(part.at);
            const same = found.get(key) ?? lists.map(() => undefined);
            same[i] = part;
            found.set(key, same);
        }
    });
    const rows = [...found.values()].map((same): SpecRow => {
        const present = same.filter((part) => part !== undefined);
        const { values, empty } = figuresOf(
            plan,
            results,
            same.map((part) => part?.row.values),
        );
        return {
            values: { ...Object.fromEntries(dims.map((dim, i) => [dim, present[0]!.at[i]!])), ...values },
            ...(empty ? { empty } : {}),
            ...(present.some(({ row }) => row.partial) ? { partial: true as const } : {}),
            ...(present.some(({ row }) => row.unverified) ? { unverified: true as const } : {}),
        };
    });
    const places = new Map(dims.map((dim, i) => [dim, placesOf(lists, i)]));
    const terms: QuerySort[] = [...sort, ...dims.map((field) => ({ field, dir: 'asc' as const }))];
    return rows.sort((a, b) => {
        for (const { field, dir, empty } of terms) {
            const [x, y] = [a.values[field] ?? null, b.values[field] ?? null];
            if (x === y) {
                continue;
            }
            if (x === null || y === null) {
                return (x === null) === (empty === 'first') ? -1 : 1;
            }
            const order = places.get(field);
            const by = order ? order.get(x)! - order.get(y)! : compareFigures(x, y);
            if (by) {
                return dir === 'desc' ? -by : by;
            }
        }
        return 0;
    });
}

/** One result from the answers of `plan.reads`, in their order. */
export function mergeMetricResults(plan: MetricPlan, results: readonly SpecResult[]): SpecResult {
    const first = results[0]!;
    /** A step's column is named after the date its metric is counted on: here they are all one. */
    const nameOf = (column: SpecColumn) => (column.role === 'time' ? METRIC_TIME_COLUMN : column.name);
    const splits = first.columns.filter((column) => column.role !== 'measure');
    // A query orders its rows by step first, wherever that column stands.
    const steps = (column: SpecColumn) => (column.role === 'time' ? 0 : 1);
    const dims = [...splits].sort((a, b) => steps(a) - steps(b)).map(nameOf);
    /** Where a result keeps each of `dims`. */
    const kept = ({ columns }: SpecResult, by: readonly string[]) =>
        by.map((dim) => columns.find((column) => column.role !== 'measure' && nameOf(column) === dim)!.name);
    const partsOf = (rows: readonly SpecRow[], names: readonly string[]) =>
        rows.map((row): Part => ({ at: names.map((name) => row.values[name] ?? null), row }));

    const subtotals = first.subtotals
        ? dims.map((dim) => {
              const lists = results.map((result) => {
                  const names = kept(result, [dim]);
                  return partsOf(result.subtotals?.[names[0]!] ?? [], names);
              });
              return [dim, mergeRows(plan, results, lists, [dim], [])];
          })
        : [];
    const excluded = results.flatMap((result) => result.excluded ?? []);
    const leftOut = (of: MetricFigure) => {
        const left = 'read' in of ? results[of.read]!.excluded : undefined;
        return left && 'read' in of ? excludedFigure(plan.reads[of.read]!.value, left.value) : null;
    };
    const window = results.find((result) => result.window)?.window;
    const from = results.map((result) => result.sourceRange.from);
    const to = results.map((result) => result.sourceRange.to);
    const users = Object.assign({}, ...results.map((result) => result.users)) as NonNullable<SpecResult['users']>;
    const lists = results.map((result) => partsOf(result.rows, kept(result, dims)));
    // The totals are whole even when the rows were cut short.
    const totals = figuresOf(
        plan,
        results,
        results.map((result) => result.totals ?? {}),
    );
    return {
        engine: first.engine,
        columns: [
            ...splits.map((column) => ({ ...column, name: nameOf(column) })),
            ...plan.figures.map(({ metric, unit }) => figureColumn(metric, unit)),
        ],
        rows: mergeRows(plan, results, lists, dims, plan.sort),
        totals: totals.values,
        ...(totals.empty ? { totalsEmpty: totals.empty } : {}),
        ...(subtotals.length ? { subtotals: Object.fromEntries(subtotals) as SpecResult['subtotals'] } : {}),
        ...(excluded.length
            ? {
                  excluded: {
                      // Two metrics may leave out the same rows, so this is at least how many there are.
                      rows: Math.max(...excluded.map(({ rows }) => rows)),
                      value: Object.fromEntries(plan.figures.map((of) => [of.metric, leftOut(of)])),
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
