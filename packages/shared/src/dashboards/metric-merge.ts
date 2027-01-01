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
 *
 * With earlier dates to compare with (`EarlierAnswers`), each figure has a second
 * column, `<metric>:previous`, worked out from those dates alone by the same rules.
 * Rows match by their splits and by the step each is compared with
 * (`comparedSteps`), so an earlier step no other is compared with is in the total
 * and on no row. Dates without rows stay empty beside a figure: there may have been
 * nothing, or the data may not go back that far.
 *
 * A level's past comes from its nightly samples (`./level-results.ts`), as rows that
 * have their figure already and what is to be said of it (`ReadRow`).
 */
import { bucketCuts, bucketStart, type ClosedRange } from '../dataset-query/dates.js';
import type { SpecCell, SpecColumn, SpecResult, SpecRow } from '../dataset-query/result.js';
import type { MeasureExpr, QuerySort } from '../dataset-query/spec.js';
import type { BaseMeasure } from '../dataset-query/spec.js';
import { exprMeasures } from '../metrics/definition.js';
import { amountsUnchecked, dividedFigure, readFigure, type Figure } from '../metrics/figure.js';
import { noteOfBoth, type SampleNote } from '../metrics/samples.js';
import type { MetricUnit } from '../metrics/units.js';

import { terms } from './explain-lines.js';
import { comparedLabel } from './metric-compare.js';
import type { MetricFigure, MetricPlan, MetricRead } from './metric-expand.js';
import { METRIC_TIME_COLUMN } from './metric-refs.js';

/** The same reads over the dates `plan.compare` names. */
export interface EarlierAnswers {
    range: ClosedRange;
    /** For each step of the answer, the earlier one it is compared with (`comparedSteps`); without steps, empty. */
    steps: ReadonlyMap<string, string | null>;
    results: readonly ReadResult[];
}

/** A row that may have its figure made already, as a sample has, with what is to be said of it. */
export interface ReadRow extends SpecRow {
    figure?: Figure;
    note?: SampleNote;
    /** The sample it is of. */
    sample?: SampleOf;
    /** Its block was drawn with the level then (`LevelAsked.drawn`), which this isn't: whether that had a figure isn't known. */
    drawn?: true;
}
/** A sample's day, in which zone, and when it was taken. */
export interface SampleOf {
    day: string;
    takenAt: number;
    timeZone: string;
}
/** What one read of a plan answered: a query, or a level's samples. */
export interface ReadResult extends SpecResult {
    rows: ReadRow[];
    subtotals?: Record<string, ReadRow[]>;
    /** Its total, where that is made already. */
    total?: ReadRow;
    /** Of its total, where that was read from its table: by measure, which rows lack an amount (`MissingAmounts.question`). */
    questions?: Readonly<Record<string, string>>;
    /** Beside them: the table those rows are in. */
    table?: string;
    /** By step (`''` without steps): what stands for a group it has no row for, where that isn't told by there being none. */
    absent?: ReadonlyMap<string, ReadRow>;
    /** By step, as `absent`: the sample its groups are of, those it doesn't have too. */
    groupsOf?: ReadonlyMap<string, SampleOf>;
    /** Why it has no groups at all. */
    ungroupedNote?: SampleNote;
    /** The zones its figures' days are of, the workspace's for what it is now. */
    zones?: readonly string[];
}

/** One read's row: its steps and splits in the merged result's order, apart from its measures, whose names are the metric's own. */
export interface Part {
    at: SpecCell[];
    row: ReadRow;
}

/** A figure's column, in the unit its version was published with. */
function figureColumn(metric: string, unit: MetricUnit): SpecColumn {
    const column = { name: metric, measure: metric, role: 'measure' } as const;
    return unit.unit === 'money'
        ? { ...column, kind: 'currency', currency: unit.currency, ...(unit.minorUnits ? { minorUnits: true } : {}) }
        : { ...column, kind: unit.unit === 'percent' ? 'percent' : 'number' };
}

/** Whether a balance's groups add up to its total: it only adds and takes away sums and counts. */
export const addsUp = ({ kind, value, query }: MetricRead) =>
    kind === 'balance' &&
    !!terms(value)?.every(({ name }) =>
        (query.measures as readonly BaseMeasure[]).some(
            (one) => one.name === name && (one.op === 'sum' || one.op === 'count'),
        ),
    );

/** What may be said of several groups' figures of a balance together. */
export interface Together {
    /** They add up (`addsUp`). */
    adds: boolean;
    /**
     * They can't be, whatever they are: a measure of its value is neither a sum nor a count. Not the opposite of
     * `adds`: a sum times a number could be added up, though that isn't done for a past night.
     */
    apart?: boolean;
    /** Its value has one measure: where no group has an amount of it, neither have they together. */
    single?: boolean;
}
export function togetherOf(read: MetricRead): Together {
    const used = new Set(exprMeasures(read.value).map(({ name }) => name));
    const measures = (read.query.measures as readonly BaseMeasure[]).filter(({ name }) => used.has(name));
    return {
        adds: addsUp(read),
        apart: measures.some(({ op }) => op !== 'sum' && op !== 'count'),
        single: used.size === 1,
    };
}

/** The figures of one row from each read's values there (`undefined` where a read has no row), and why the empty ones are. */
function figuresOf(
    { reads, figures }: MetricPlan,
    results: readonly ReadResult[],
    rows: ReadonlyArray<ReadRow | undefined>,
    /** They are the block's total, the one place that says which rows lack an amount. */
    total: boolean,
): Array<readonly [string, Figure, SampleNote | undefined]> {
    /** Each read's own figure, before any is taken for 0. */
    const found = reads.map(
        (read, i) =>
            rows[i]?.figure ?? readFigure(read.metric, read.kind, read, rows[i]?.values, results[i]!.truncated),
    );
    const some = found.some(({ value }, i) => value !== null && !rows[i]?.drawn);
    /** Whether only a level that isn't known any more says if no rows were shown as 0 or as nothing. */
    const unknown = !some && rows.some((row) => row?.drawn);
    /** A read's figure, its missing amounts with which rows they are. */
    const asked = (i: number, part?: 0 | 1): Figure => {
        const { missing, ...own } = found[i]!;
        const { questions, table } = total ? results[i]! : {};
        return {
            ...own,
            ...(missing
                ? {
                      missing: missing.map((one) => {
                          const question = questions?.[one.measure];
                          return question
                              ? {
                                    ...{ ...one, question },
                                    ...(table === undefined ? {} : { table }),
                                    ...(part === undefined ? {} : { part }),
                                }
                              : one;
                      }),
                  }
                : {}),
        };
    };
    const figure = (of: MetricFigure): Figure => {
        if ('read' in of) {
            const own = asked(of.read);
            if (own.why !== 'no_rows' || rows[of.read]?.drawn) {
                return own;
            }
            return some ? { value: 0 } : unknown ? { value: null, why: 'not_sampled' } : own;
        }
        return dividedFigure(asked(of.numerator, 0), asked(of.denominator, 1), reads[of.numerator]!.kind);
    };
    const note = (of: MetricFigure): SampleNote | undefined => {
        if ('read' in of) {
            return rows[of.read]?.note;
        }
        const both = noteOfBoth(rows[of.numerator]?.note, rows[of.denominator]?.note);
        return both && 'sampledOn' in both ? { ...both, ofPart: true } : both;
    };
    return figures.map((of) => [of.metric, figure(of), note(of)] as const);
}

/** One row's cells: its figures, and with a comparison those of its earlier dates, none of which are there without `earlier`. */
function cellsOf(
    plan: MetricPlan,
    results: readonly ReadResult[],
    rows: ReadonlyArray<ReadRow | undefined>,
    earlier: EarlierAnswers | undefined,
    total = false,
): Pick<SpecRow, 'values' | 'empty' | 'missing' | 'recorded' | 'cannotAdd'> {
    const { compare, figures } = plan;
    const none: Figure = { value: null, why: 'no_dates' };
    const before = earlier
        ? figuresOf(plan, earlier.results, rows.slice(results.length), false)
        : figures.map(({ metric }) => [metric, none, undefined] as const);
    const all = [
        ...figuresOf(plan, results, rows.slice(0, results.length), total),
        ...(compare ? before.map(([metric, ...figure]) => [`${metric}:${compare}`, ...figure] as const) : []),
    ];
    const empty = all.flatMap(([metric, { why }]) => (why ? [[metric, why] as const] : []));
    const missing = all.flatMap(([metric, { missing }]) => (missing ? [[metric, missing] as const] : []));
    const recorded = all.flatMap(([metric, , note]) => (note ? [[metric, note] as const] : []));
    const apart = all.flatMap(([metric, one]) => (one.cannotAdd ? [metric] : []));
    return {
        values: Object.fromEntries(all.map(([metric, { value }]) => [metric, value])),
        ...(recorded.length ? { recorded: Object.fromEntries(recorded) } : {}),
        ...(empty.length ? { empty: Object.fromEntries(empty) } : {}),
        ...(missing.length ? { missing: Object.fromEntries(missing) } : {}),
        ...(apart.length ? { cannotAdd: apart } : {}),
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
export function compareFigures(a: SpecCell, b: SpecCell): number {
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

/** The orders that are known, by split: a field's choices, as its settings have them. */
export const choiceOrders = (columns: readonly SpecColumn[]): Map<string, readonly SpecCell[]> =>
    new Map(columns.flatMap(({ name, options }) => (options?.length ? [[name, options.map(({ id }) => id)]] : [])));

/**
 * Each value's place in the order of the split at `at`: its place in `known`, with values that
 * aren't there after those, as a query orders them; else read off the rows that share the splits before it.
 */
function placesOf(
    lists: ReadonlyArray<readonly Part[]>,
    at: number,
    known: readonly SpecCell[] | undefined,
): Map<SpecCell, number> {
    if (known) {
        const listed = new Set(known);
        const found = new Set(lists.flatMap((parts) => parts.map((part) => part.at[at]!)));
        const rest = [...found].filter((value) => value !== null && !listed.has(value));
        return new Map([...listed, ...rest.sort(compareCells)].map((value, i) => [value, i]));
    }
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

/**
 * Whether rows cut short may lack some that belong first: each read has its rows in the order of `dims`, so
 * only an order that begins the same way has its first ones among them. "The largest" need all rows.
 */
export const cutBeforeSort = (sort: readonly QuerySort[], dims: readonly string[]): boolean =>
    // Past all of them no two rows are left to put in order.
    sort
        .slice(0, dims.length)
        .some(({ field, dir, empty }, i) => field !== dims[i] || dir === 'desc' || empty === 'first');

/** The reads' rows as one list, matched by `dims` and ordered by `sort`, then by those, as a query orders them. */
export function mergeRows(
    /** The cells of a row, from its place and each read's values there. */
    cells: (at: readonly SpecCell[], rows: ReadonlyArray<ReadRow | undefined>) => ReturnType<typeof cellsOf>,
    lists: ReadonlyArray<readonly Part[]>,
    dims: readonly string[],
    sort: readonly QuerySort[],
    /** The order of a split's values, where it is known: rows alone don't show it for a value only one read has. */
    orders: ReadonlyMap<string, readonly SpecCell[]>,
    /** With a limit, all the others together come after every group, whatever the order. */
    othersLast = false,
): SpecRow[] {
    const found = new Map<string, Array<Part | undefined>>();
    lists.forEach((parts, i) => {
        for (const part of parts) {
            // The values that aren't choices, together, aren't the rows without one.
            const key = JSON.stringify([part.at, !!part.row.other]);
            const same = found.get(key) ?? lists.map(() => undefined);
            same[i] = part;
            found.set(key, same);
        }
    });
    const rows = [...found.values()].map((same): SpecRow => {
        const present = same.filter((part) => part !== undefined);
        const { at } = present[0]!;
        const { values, ...said } = cells(
            at,
            same.map((part) => part?.row),
        );
        return {
            values: { ...Object.fromEntries(dims.map((dim, i) => [dim, at[i]!])), ...values },
            ...said,
            ...(present[0]!.row.other ? { other: true as const } : {}),
            ...(present.some(({ row }) => row.partial) ? { partial: true as const } : {}),
            ...(present.some(({ row }) => row.now) ? { now: true as const } : {}),
            ...(present.some(({ row }) => row.unverified) ? { unverified: true as const } : {}),
        };
    });
    const places = new Map(dims.map((dim, i) => [dim, placesOf(lists, i, orders.get(dim))]));
    const terms: QuerySort[] = [...sort, ...dims.map((field) => ({ field, dir: 'asc' as const }))];
    return rows.sort((a, b) => {
        if (othersLast && a.other !== b.other) {
            return a.other ? 1 : -1;
        }
        for (const { field, dir, empty } of terms) {
            const [x, y] = [a.values[field] ?? null, b.values[field] ?? null];
            if (x === y) {
                if (x === null && places.has(field) && a.other !== b.other) {
                    return a.other ? 1 : -1;
                }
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

/** One result from the answers of `plan.reads`, in their order. `earlier`: what it is compared with; none for dates that haven't started. */
export function mergeMetricResults(
    plan: MetricPlan,
    results: readonly ReadResult[],
    earlier?: EarlierAnswers,
): SpecResult {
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
    const partsOf = (rows: readonly ReadRow[], names: readonly string[]) =>
        rows.map((row): Part => ({ at: names.map((name) => row.values[name] ?? null), row }));
    /** The step's column among `dims`, which is first. */
    const step = splits.some((column) => column.role === 'time') ? METRIC_TIME_COLUMN : undefined;
    const nowAt = new Map([...(earlier?.steps ?? [])].flatMap(([now, then]) => (then === null ? [] : [[then, now]])));
    const running = plan.bucket && bucketStart(first.today, plan.bucket);
    /** Earlier rows, each at the step it is compared with: it is that step which may still be running. */
    const earlierParts = (rows: readonly ReadRow[], names: readonly string[], stepped: boolean) =>
        partsOf(rows, names).flatMap(({ at, row: { partial: _, now: _now, ...row } }): Part[] => {
            if (!stepped) {
                return [{ at, row }];
            }
            const now = nowAt.get(String(at[0]));
            return now === undefined
                ? []
                : [{ at: [now, ...at.slice(1)], row: { ...row, ...(now === running ? { partial: true } : {}) } }];
        });
    const { compare, bucket } = plan;
    // The words a client has for a query's own comparison of the same kind.
    const label = compare && comparedLabel(compare);
    const dated = results.find((result) => result.window)?.window;
    /**
     * Whether any figure is of all the days of its step. A level is of one of them: it says
     * itself which, where that isn't the last (`SpecRow.recorded`), and no days of it are missing.
     */
    const ofDays = plan.reads.some(({ kind }) => kind !== 'balance');
    const window = dated && !ofDays ? { ...dated, partial: false } : dated;
    /** A step's row with how much of it counts, and of the earlier step it is compared with. */
    const withCuts = (row: SpecRow): SpecRow => {
        const start = String(row.values[METRIC_TIME_COLUMN]);
        const then = earlier?.steps.get(start);
        const buckets = [
            { start, range: window ?? null },
            ...(then ? [{ window: label!, start: then, range: earlier!.range }] : []),
        ];
        const cut = bucket && bucketCuts(buckets, bucket, first.today);
        return cut ? { ...row, cut } : row;
    };
    /** A step's row of levels alone isn't a part of anything; beside other figures it isn't only of now. */
    const ofItsKind = ({ partial, now, ...row }: SpecRow): SpecRow =>
        ofDays ? withCuts({ ...row, ...(partial ? { partial } : {}) }) : { ...row, ...(now ? { now } : {}) };
    /** A step's row that says something of the earlier level beside it, with which step that is. */
    const withEarlier = (row: SpecRow): SpecRow => {
        const then = earlier?.steps.get(String(row.values[METRIC_TIME_COLUMN]));
        const says = then && Object.keys(row.recorded ?? {}).some((name) => name.endsWith(`:${compare}`));
        return says ? { ...row, earlierStep: then } : row;
    };
    const orders = choiceOrders(splits);
    const merged = (
        rowsOf: (result: ReadResult, names: readonly string[]) => readonly ReadRow[],
        by: readonly string[],
        sort: readonly QuerySort[],
    ) => {
        const stepped = step !== undefined && by[0] === step;
        const lists = [
            ...results.map((result) => {
                const names = kept(result, by);
                return partsOf(rowsOf(result, names), names);
            }),
            ...(earlier?.results ?? []).map((result) => {
                const names = kept(result, by);
                return earlierParts(rowsOf(result, names), names, stepped);
            }),
        ];
        const rows = mergeRows(
            (at, rows) => {
                const step = stepped ? String(at[0]) : '';
                const then = stepped ? earlier?.steps.get(step) : '';
                const found = rows.map((row, i) => {
                    const before = i < results.length ? undefined : earlier?.results[i - results.length];
                    return row ?? (before ? before.absent?.get(then ?? '') : results[i]?.absent?.get(step));
                });
                return cellsOf(plan, results, found, typeof then === 'string' ? earlier : undefined);
            },
            lists,
            by,
            sort,
            orders,
            !!plan.limit,
        );
        return stepped
            ? rows.map((row) => (row.values[METRIC_TIME_COLUMN] === null ? row : withEarlier(ofItsKind(row))))
            : rows;
    };

    const subtotals = first.subtotals
        ? dims.map((dim) => [dim, merged((result, [name]) => result.subtotals?.[name!] ?? [], [dim], [])])
        : [];
    const every = [...results, ...(earlier?.results ?? [])];
    const excluded = every.flatMap((result) => result.excluded ?? []);
    const leftOut = (of: MetricFigure, from: readonly SpecResult[] | undefined) => {
        const left = 'read' in of ? from?.[of.read]!.excluded : undefined;
        return left && 'read' in of ? excludedFigure(plan.reads[of.read]!.value, left.value) : null;
    };
    const from = every.map((result) => result.sourceRange.from);
    const to = every.map((result) => result.sourceRange.to);
    const users = Object.assign({}, ...every.map((result) => result.users)) as NonNullable<SpecResult['users']>;
    // The totals are whole even when the rows were cut short.
    const totals = cellsOf(
        plan,
        results,
        every.map((result) => result.total ?? { values: result.totals ?? {} }),
        earlier,
        true,
    );
    const unchecked = plan.figures.filter((of) =>
        ('read' in of ? [of.read] : [of.numerator, of.denominator]).some((i) => amountsUnchecked(plan.reads[i]!)),
    );
    const ungrouped = plan.figures.flatMap((of) =>
        [results, ...(earlier ? [earlier.results] : [])].flatMap((from, i) => {
            const note =
                'read' in of
                    ? from[of.read]!.ungroupedNote
                    : noteOfBoth(from[of.numerator]!.ungroupedNote, from[of.denominator]!.ungroupedNote);
            return note ? [[i ? `${of.metric}:${compare}` : of.metric, note] as const] : [];
        }),
    );
    const zone = every.find((result) => result.recordedZone)?.recordedZone;
    const zones = [...new Set(every.flatMap((result) => result.zones ?? []))].sort();
    /** Those of figures shown themselves, and those only a ratio uses. */
    const early = new Map<string, NonNullable<SpecResult['recordedEarly']>[number]>();
    for (const ofPart of [false, true]) {
        for (const from of [results, earlier?.results ?? []]) {
            from.forEach((result, i) => {
                if (plan.figures.some((of) => 'read' in of && of.read === i) === ofPart) {
                    return;
                }
                for (const one of result.recordedEarly ?? []) {
                    const key = `${one.day} ${one.takenAt} ${ofPart}`;
                    early.set(key, { ...one, ...(ofPart ? { ofPart } : {}) });
                }
            });
        }
    }
    return {
        engine: first.engine,
        columns: [
            ...splits.map((column) => ({ ...column, name: nameOf(column) })),
            ...plan.figures.flatMap((of) => {
                const { metric, unit } = of;
                const adds = 'read' in of && addsUp(plan.reads[of.read]!);
                const reads = 'read' in of ? [of.read] : [of.numerator, of.denominator];
                const isLevel = (read: number) => plan.reads[read]!.kind === 'balance';
                const own = {
                    ...figureColumn(metric, unit),
                    ...(adds ? { adds: true as const } : {}),
                    ...(reads.every(isLevel) ? { ofDay: true as const } : {}),
                };
                const ofDay = reads.some(isLevel);
                return compare
                    ? [
                          own,
                          {
                              ...own,
                              name: `${metric}:${compare}`,
                              window: label!,
                              ...(ofDay ? { ofDay: true as const } : {}),
                          },
                      ]
                    : [own];
            }),
        ],
        rows: merged(({ rows }) => rows, dims, plan.sort),
        totals: totals.values,
        ...(totals.empty ? { totalsEmpty: totals.empty } : {}),
        ...(totals.missing ? { totalsMissing: totals.missing } : {}),
        ...(totals.recorded ? { totalsRecorded: totals.recorded } : {}),
        ...(ungrouped.length ? { ungrouped: Object.fromEntries(ungrouped) } : {}),
        ...(zone ? { recordedZone: zone } : {}),
        ...(zones.some((one) => one !== (zone ?? first.timeZone)) ? { recordedIn: zones } : {}),
        ...(early.size ? { recordedEarly: [...early.values()].sort((a, b) => a.takenAt - b.takenAt) } : {}),
        ...(every.some(({ sampled }) => sampled) ? { sampled: true as const } : {}),
        ...(unchecked.length ? { amountsUnchecked: unchecked.map(({ metric }) => metric) } : {}),
        ...(first.limited ? { limited: first.limited } : {}),
        ...(subtotals.length ? { subtotals: Object.fromEntries(subtotals) as SpecResult['subtotals'] } : {}),
        ...(excluded.length
            ? {
                  excluded: {
                      // Two metrics may leave out the same rows, so this is at least how many there are, of either dates.
                      rows: Math.max(...excluded.map(({ rows }) => rows)),
                      value: Object.fromEntries(
                          plan.figures.flatMap((of) => [
                              [of.metric, leftOut(of, results)],
                              ...(compare ? [[`${of.metric}:${compare}`, leftOut(of, earlier?.results)]] : []),
                          ]),
                      ),
                  },
              }
            : {}),
        truncated: every.some((result) => result.truncated),
        timeZone: first.timeZone,
        today: first.today,
        ...(window ? { window } : {}),
        ...(earlier ? { windows: [{ label: label!, ...earlier.range, partial: false }] } : {}),
        sourceRange: {
            from: from.includes(null) ? null : [...from].sort()[0]!,
            to: to.includes(null) ? null : [...to].sort().at(-1)!,
        },
        ...(Object.keys(users).length ? { users } : {}),
        at: Math.min(...every.map((result) => result.at)),
        cached: every.every((result) => result.cached),
    };
}
