/**
 * Nightly samples: the value a level (a balance, such as open orders) had on a
 * day, kept because its table only says what it is now. A published version is
 * sampled whole, and by one split at a time.
 *
 * A day has a value, a reason why it has none, or nothing at all when no
 * sample was tried (the server was down). It is never filled in afterwards.
 */
import { addDays, zoneStart, type ClosedRange } from '../dataset-query/dates.js';
import type { FieldKind } from '../dataset-query/kinds.js';
import type { SpecCell } from '../dataset-query/result.js';
import type { MeasureExpr, QueryMeasure } from '../dataset-query/spec.js';

import type { Figure } from './figure.js';

/** How long before a day ends its samples are taken: whole figures always, splits where there is the time. */
export const SAMPLE_WINDOW_MS = 60 * 60_000;
/** Whether a sample was read earlier in its day than that: not what the day closed with. */
export const isEarly = ({ day, takenAt, timeZone }: { day: string; takenAt: number; timeZone: string }) =>
    zoneStart(addDays(day, 1), timeZone) - takenAt > SAMPLE_WINDOW_MS;

/** The bounds of a day's samples. */
export const METRIC_SAMPLE_LIMITS = {
    /** The most groups a split is kept with: one with more isn't kept that day. */
    groups: 50,
    /** The splits a version is sampled by: the first of its dimensions that can be. */
    splits: 5,
    /** After this many nights in a row in which a split's read ran out of time, it isn't tried again. */
    slowNights: 3,
    /** A period's figure is its last sampled day's, if that is among this many days at its end: the 3rd never stands for a month. */
    endDays: 7,
} as const;

/**
 * How a sample went. Only `taken` has a figure; the others say why there is none:
 * - `too_many_groups`: a split with more than `METRIC_SAMPLE_LIMITS.groups` groups.
 * - `other_values`: a split with a value that isn't one of its field's choices, which may be a name or free text, of a figure that doesn't add up (`addedUp`).
 * - `unit_changed`: what its columns hold changed since the version was published.
 * - `owner_left`: it is read as its owner, who is no longer an active person.
 * - `owner_no_access`: its owner can't read its data any more.
 * - `timed_out`: its query ran out of time; it isn't tried again that night, nor are the splits of a whole figure that did.
 * - `too_slow`: a split that timed out `METRIC_SAMPLE_LIMITS.slowNights` nights in a row. It isn't read any more: only a new version is.
 * - `failed`: its query didn't run, or ended for another reason.
 */
export const METRIC_SAMPLE_STATES = [
    'taken',
    'too_many_groups',
    'other_values',
    'unit_changed',
    'owner_left',
    'owner_no_access',
    'timed_out',
    'too_slow',
    'failed',
] as const;
export type MetricSampleState = (typeof METRIC_SAMPLE_STATES)[number];

/**
 * Why a dimension isn't sampled on any day:
 * - `not_a_choice`: its field holds neither one of a set of choices nor a yes or no. A sample outlives its rows, so it never keeps what may be a name or free text.
 * - `too_many_splits`: `METRIC_SAMPLE_LIMITS.splits` others come before it.
 */
export type UnsampledSplit = 'not_a_choice' | 'too_many_splits';

/** Each of a metric's dimensions, with why it isn't sampled when it isn't. `kindOf`: what its table says a field holds. */
export function sampleSplits(
    dimensions: readonly string[],
    kindOf: (field: string) => FieldKind | undefined,
): Array<{ field: string; why?: UnsampledSplit }> {
    let sampled = 0;
    return dimensions.map((field) => {
        const kind = kindOf(field);
        if (kind !== 'select' && kind !== 'checkbox') {
            return { field, why: 'not_a_choice' };
        }
        sampled += 1;
        return sampled > METRIC_SAMPLE_LIMITS.splits ? { field, why: 'too_many_splits' } : { field };
    });
}

/** Why a level has no figure for a period. */
export interface NotSampled {
    /** How the last night of it that was tried went; absent when none was, at its end. */
    why?: Exclude<MetricSampleState, 'taken'>;
    /** The last day in it that was sampled: too long before its end to stand for it. */
    last?: string;
    /** For a period before it: the first day that was ever sampled. */
    since?: string;
    /** What was asked is never in a sample, on any day. */
    never?: NeverSampled;
    /** No night of it was ever tried: whether the next one will be. Absent where that isn't known. */
    untried?: UntriedLevel;
}
/**
 * What is known of a level no night of which was ever tried:
 * - `starts`: tonight it is, as every night from then on.
 * - `draft`: it isn't published. Only published versions are sampled.
 * - `old_version`: a newer version is out, and no published dashboard uses this one.
 */
export type UntriedLevel = 'starts' | 'draft' | 'old_version';
/** What no sample can say: a split that isn't sampled, more than one at once, or a figure over some of its rows (`filtered`). */
export type NeverSampled = UnsampledSplit | 'several_splits' | 'filtered';
/** A split's group and its figure. `other`: all the values that aren't among its field's choices, together; which and how many isn't kept. */
export type SampleGroup = Figure & { group: SpecCell; other?: true };
/** The day a level's past figure is from, or why there is none. `ofPart`: a ratio's, which only uses a figure of that day. */
export type SampleNote = { sampledOn: string; ofPart?: true } | { notSampled: NotSampled };

/** What is said of a figure made of two levels: the one that is missing, else the earlier day. */
export const noteOfBoth = (a: SampleNote | undefined, b: SampleNote | undefined) => {
    if (!a || !b || 'notSampled' in a) {
        return a ?? b;
    }
    return 'notSampled' in b || b.sampledOn < a.sampledOn ? b : a;
};

/**
 * What stands for a level at the end of a period: its last sampled day, unless
 * that is more than `METRIC_SAMPLE_LIMITS.endDays` before the end. `samples`:
 * by day. `first`: the first day the level was ever sampled. `untried`: where none was, whether one will be.
 */
export function sampleAtEnd<S extends { day: string; state: MetricSampleState }>(
    samples: readonly S[],
    { from, to }: ClosedRange,
    first: string | undefined,
    untried?: UntriedLevel,
): { sample?: S; note: SampleNote } {
    const inside = samples.filter(({ day }) => day >= from && day <= to);
    const near = addDays(to, 1 - METRIC_SAMPLE_LIMITS.endDays);
    const sample = inside.findLast(({ state }) => state === 'taken');
    if (sample && sample.day >= near) {
        return { sample, note: { sampledOn: sample.day } };
    }
    const tried = inside.findLast(({ day }) => day >= near)?.state;
    return {
        note: {
            notSampled: {
                ...(tried && tried !== 'taken' ? { why: tried } : {}),
                ...(sample ? { last: sample.day } : {}),
                ...(first !== undefined && first > to ? { since: first } : {}),
                ...(untried ? { untried } : {}),
            },
        },
    };
}

/** A number, and how far rounding while adding up the groups may have moved it. */
interface Near {
    n: number;
    off: number;
}
/** Twice what one step of arithmetic may round by. */
const rounding = (size: number) => 2 * Number.EPSILON * size;
/** Close enough to keep: within a billionth of itself, or a millionth, and not past what a number holds exactly. */
const isClose = ({ n, off }: Near) =>
    Math.abs(n) <= Number.MAX_SAFE_INTEGER && off <= Math.max(1e-6, Math.abs(n) * 1e-9);

/** Amounts added up with what each step rounds away added back, as both engines do. */
function sumOf(amounts: readonly number[]): Near {
    let [sum, lost, size] = [0, 0, 0];
    for (const n of amounts) {
        const next = sum + n;
        lost += Math.abs(sum) >= Math.abs(n) ? sum - next + n : n - next + sum;
        sum = next;
        size += Math.abs(n);
    }
    // Each amount is a group's sum, rounded already: the larger they are, the more is lost where they cancel out.
    return { n: sum + lost, off: size > Number.MAX_SAFE_INTEGER ? Infinity : rounding(size) };
}

/** What an expression comes to, step by step as a query works it out. */
function near(expr: MeasureExpr, amountOf: (measure: string) => Near): Near {
    if (typeof expr !== 'object') {
        return typeof expr === 'string' ? amountOf(expr) : { n: expr, off: 0 };
    }
    const [op, args] = Object.entries(expr)[0] as [string, MeasureExpr[]];
    return args
        .map((arg) => near(arg, amountOf))
        .reduce((a, b) => {
            const [x, y] = [Math.abs(a.n), Math.abs(b.n)];
            const [n, off] =
                op === 'add' || op === 'sub'
                    ? [op === 'add' ? a.n + b.n : a.n - b.n, a.off + b.off]
                    : op === 'mul'
                      ? [a.n * b.n, x * b.off + y * a.off]
                      : [a.n / b.n, (a.off + (x / y) * b.off) / y];
            return { n, off: off + rounding(Math.abs(n)) };
        });
}

/**
 * Several groups' rows of a level's own query as the one row it would give for
 * them together: each sum and count added up, then what is worked out from those.
 * Undefined where that can't be told: a measure that is neither a sum nor a count,
 * amounts that come as text, or ones so large beside what they come to that
 * rounding may show in it (`isClose`). That covers the adding up done here, not
 * what the database rounded inside a group already, which its sum doesn't show:
 * with amounts such as 1e32 that cancel out, the query over all of them may
 * give something else, and be the one that is off.
 */
export function addedUp(
    rows: ReadonlyArray<Readonly<Record<string, SpecCell>>>,
    measures: readonly QueryMeasure[],
): Record<string, SpecCell> | undefined {
    const all: Record<string, SpecCell> = {};
    const sums = new Map<string, Near>();
    const cellsOf = (name: string) => rows.map((row) => row[name] ?? null).filter((cell) => cell !== null);
    for (const m of measures) {
        if (!('op' in m)) {
            continue;
        }
        const cells = cellsOf(m.name);
        const numbers = cells.filter((cell) => typeof cell === 'number');
        const sum = sumOf(numbers);
        if ((m.op !== 'sum' && m.op !== 'count') || numbers.length < cells.length || !isClose(sum)) {
            return undefined;
        }
        sums.set(m.name, sum);
        // Nothing to add up isn't 0, as in the query.
        all[m.name] = cells.length ? sum.n : null;
    }
    for (const m of measures) {
        if ('running' in m) {
            return undefined;
        }
        if ('expr' in m) {
            const value = near(m.expr, (name) => sums.get(name) ?? { n: 0, off: Infinity });
            if (!isClose(value)) {
                return undefined;
            }
            all[m.name] = cellsOf(m.name).length ? value.n : null;
        }
    }
    return all;
}
