/**
 * A level's past as the answer of one of a plan's reads (`MetricPlan`), from its
 * nightly samples: what `mergeMetricResults` takes beside the queries' answers.
 *
 * - A period is the level at its end: its last sampled day, if that is near
 *   enough (`sampleAtEnd`). The one with today in it is the level now, read from
 *   its table, never tonight's sample. Nothing is said of days still to come.
 * - Levels are never added up over time: the total of a range is its last figure.
 * - A sample is whole, or by one split. What it can't say, such as two splits at
 *   once, is empty with the reason (`NeverSampled`).
 *
 * It knows nothing of who asks: whoever reads the samples has to check that they
 * read the level's data now.
 */
import { bucketsOf, containsDay, todayIn, type ClosedRange } from '../dataset-query/dates.js';
import type { RecordedFigures, SpecCell, SpecColumn, SpecResult, SpecRow } from '../dataset-query/result.js';
import type { DateBucket, FirstGroups, QueryMeasure } from '../dataset-query/spec.js';
import { readFigure, type Figure } from '../metrics/figure.js';
import {
    addedUp,
    isEarly,
    sampleAtEnd,
    type MetricSampleState,
    type NeverSampled,
    type SampleGroup,
    type SampleNote,
    type UntriedLevel,
} from '../metrics/samples.js';

import type { MetricRead } from './metric-expand.js';
import { togetherOf, type ReadResult, type ReadRow, type SampleOf, type Together } from './metric-merge.js';

/** One night of a level, whole (`figure`) or by one split (`groups`). */
export interface LevelSample {
    day: string;
    state: MetricSampleState;
    figure: Figure | null;
    groups: SampleGroup[] | null;
    takenAt?: number;
    /** The zone `day` is a day of: the workspace's then, which may have changed since. */
    timeZone?: string;
}
/** The samples of the dates asked for, by day, and the first day there ever was one. */
export interface LevelSamples {
    samples: readonly LevelSample[];
    first?: string;
    /** Where no night was ever tried, whether one will be. */
    untried?: UntriedLevel;
}

export interface LevelAsked {
    range: ClosedRange;
    bucket?: DateBucket;
    /** The columns it is split by. */
    splits: readonly SpecColumn[];
    /** Today in the workspace's zone, whose days samples are taken by. */
    today: string;
    recordedZone: string;
    /** The zone of the answer it is part of, and today there. */
    shown: Pick<SpecResult, 'timeZone' | 'today'>;
    /** What the dates are called (`SpecWindow.label`). */
    label?: string;
    at: number;
    /** Asked about an answer from before today, when the figure with that day in it was the level then. */
    drawn?: boolean;
}
export interface LevelKnown {
    whole: LevelSamples;
    /** By the one split asked for, where it is sampled. */
    split?: LevelSamples;
    /** Why samples can't say what was asked; `filtered`, not even in total. */
    never?: NeverSampled;
    /** The level now, by the same splits and in total: needed when the range has today in it. */
    live?: ReadResult;
}

/** The days a figure is asked for, and the last one of the step they are of. */
type Period = ClosedRange & { end: string };

/** The step's column. No measure or field can have the name. */
const STEP = 'level:step';
const missing = (note: SampleNote): ReadRow => ({ values: {}, figure: { value: null, why: 'not_sampled' }, note });

const sampleOf = ({ day, takenAt, timeZone }: LevelSample): { sample?: SampleOf } =>
    takenAt === undefined || timeZone === undefined ? {} : { sample: { day, takenAt, timeZone } };

/** Whether the level now is among what is asked. */
export const needsLive = ({ range, today }: Pick<LevelAsked, 'range' | 'today'>) => containsDay(range, today);

/** A level over a range of dates, by its steps and splits. */
export function levelResult(asked: LevelAsked, { whole, split, never, live }: LevelKnown): ReadResult {
    const { range, bucket, splits, today, recordedZone, shown, label, at } = asked;
    if (live && !bucket && needsLive(asked)) {
        return { ...live, zones: [recordedZone] };
    }
    const names = splits.map(({ name }) => name);
    /** When asked about an answer from before today, the last night that isn't after it. */
    const lastNight = asked.drawn ? todayIn(recordedZone, at) : undefined;
    /** Whether any figure is a sample's. */
    let some = false;
    const zones = new Set<string>();
    /** The nights whose groups were read early (`isEarly`). */
    const early = new Map<string, SampleOf>();
    /**
     * The sample a period stands on. Its day is said unless it is the last of the
     * whole step (`end`): "November" of a range that ends on the 15th is of the 15th.
     */
    const sampled = ({ samples, first, untried }: LevelSamples, { end, ...period }: Period) => {
        // Of a period that wasn't over then, what a later night says is of days its figure doesn't count.
        const until = lastNight !== undefined && period.to > lastNight ? { ...period, to: lastNight } : period;
        const { sample, note } = sampleAtEnd(samples, until, first, untried);
        some ||= !!sample;
        if (sample?.timeZone !== undefined) {
            zones.add(sample.timeZone);
        }
        return { sample, ...('sampledOn' in note && note.sampledOn === end ? {} : { note }) };
    };
    /** Of a period that had its day in it when drawn: what was shown was the level then, not a record. */
    const wasLive = (period: Period) => !!asked.drawn && containsDay(period, today);
    const drawnOf = (period: Period) => (wasLive(period) ? { drawn: true as const } : {});
    const unsaid = (note: SampleNote, period: Period): ReadRow => ({ ...missing(note), ...drawnOf(period) });
    const wholeAt = (period: Period): ReadRow => {
        if (live && containsDay(period, today)) {
            return live.total ?? { values: live.totals ?? {} };
        }
        if (period.from > today) {
            return { values: {}, figure: { value: null, why: 'no_dates' } };
        }
        if (never === 'filtered') {
            return unsaid({ notSampled: { never } }, period);
        }
        const { sample, note } = sampled(whole, period);
        if (!sample) {
            return unsaid(note!, period);
        }
        return {
            values: {},
            figure: sample.figure!,
            ...drawnOf(period),
            ...(note ? { note } : {}),
            ...sampleOf(sample),
        };
    };
    /** A period's groups, or what stands for each of them. */
    const groupsAt = (period: Period): { rows: ReadRow[]; sample?: SampleOf } | { absent: ReadRow } => {
        if (live && containsDay(period, today)) {
            return { rows: live.rows };
        }
        if (period.from > today) {
            return { absent: wholeAt(period) };
        }
        if (never || !split) {
            return { absent: unsaid({ notSampled: never ? { never } : {} }, period) };
        }
        const { sample, note } = sampled(split, period);
        const { sample: of } = sample ? sampleOf(sample) : {};
        if (of && isEarly(of)) {
            early.set(of.day, of);
        }
        return sample
            ? {
                  rows: sample.groups!.map(({ group, other, ...figure }) => ({
                      values: { [names[0]!]: group },
                      figure,
                      ...drawnOf(period),
                      ...(note ? { note } : {}),
                      ...(other ? { other } : {}),
                  })),
                  ...sampleOf(sample),
              }
            : { absent: unsaid(note!, period) };
    };

    const all: Period = { ...range, end: range.to };
    // A step the range cuts short is the level at the last day asked for.
    const periods = bucket
        ? bucketsOf(range, bucket, today).flatMap(({ start, end, partial }) =>
              (start < range.from ? range.from : start) > today
                  ? []
                  : [
                        {
                            step: start,
                            period: {
                                from: start < range.from ? range.from : start,
                                to: end > range.to ? range.to : end,
                                end,
                            },
                            partial,
                        },
                    ],
          )
        : [{ step: '', period: all, partial: false }];
    const placed = (row: ReadRow, { step, period, partial }: (typeof periods)[number]): ReadRow => ({
        ...row,
        values: { ...row.values, ...(bucket ? { [STEP]: step } : {}) },
        ...(partial ? { partial: true as const } : {}),
        // Only what was read from the table: a step may have today in it and the dates asked for end before.
        ...(live && containsDay(period, today) ? { now: true as const } : {}),
    });

    const steps = periods.map((one) => placed(wholeAt(one.period), one));
    let rows = steps;
    const absent = new Map<string, ReadRow>();
    const groupsOf = new Map<string, SampleOf>();
    let ungroupedNote: SampleNote | undefined;
    const known = new Map<string, Pick<ReadRow, 'values' | 'other'>>();
    /** Of all the dates together. */
    const groups = names.length ? groupsAt(all) : { rows: [] };
    if ('absent' in groups) {
        absent.set('', groups.absent);
    }
    if (names.length) {
        const found = periods.map((one) => ({ one, groups: groupsAt(one.period) }));
        for (const { groups } of found) {
            for (const { values, other } of 'rows' in groups ? groups.rows : []) {
                const cells = names.map((name): SpecCell => values[name] ?? null);
                const at = Object.fromEntries(names.map((name, i) => [name, cells[i]!]));
                known.set(JSON.stringify([cells, !!other]), { values: at, ...(other ? { other } : {}) });
            }
        }
        rows = found.flatMap(({ one, groups }) => {
            if ('rows' in groups) {
                if (groups.sample) {
                    groupsOf.set(one.step, groups.sample);
                }
                if (wasLive(one.period)) {
                    // One on the screen may be gone by night: of that nothing was recorded, not that there was none.
                    absent.set(one.step, unsaid({ notSampled: {} }, one.period));
                }
                return groups.rows.map((row) => placed(row, one));
            }
            absent.set(one.step, groups.absent);
            // A period that wasn't recorded is empty for every group there is at another time.
            return [...known.values()].map((group) => placed({ ...groups.absent, ...group }, one));
        });
        const last = found.at(-1)?.groups;
        ungroupedNote = known.size || !last || 'rows' in last ? undefined : last.absent.note;
    }
    const total = wholeAt(all);
    const byGroup = (name: string): ReadRow[] => {
        if ('rows' in groups) {
            return names.length > 1 ? (live?.subtotals?.[name] ?? []) : groups.rows;
        }
        // Not recorded at their end: empty for every group there is at another time, as its rows are.
        const values = new Map(
            [...known.values()].map((group) => [JSON.stringify([group.values[name], !!group.other]), group]),
        );
        return [...values.values()].map((group) => ({ ...groups.absent, ...group }));
    };
    const usesLive = !!live && needsLive(asked);
    if (usesLive) {
        zones.add(recordedZone);
    }
    return {
        engine: live?.engine ?? 'sqlite',
        columns: [...splits, ...(bucket ? [{ name: STEP, kind: 'date', role: 'time' } satisfies SpecColumn] : [])],
        rows,
        totals: total.values,
        total,
        ...(live?.questions && containsDay(all, today)
            ? { questions: live.questions, ...(live.table === undefined ? {} : { table: live.table }) }
            : {}),
        ...(absent.size ? { absent } : {}),
        ...(groupsOf.size ? { groupsOf } : {}),
        ...(ungroupedNote ? { ungroupedNote } : {}),
        ...(names.length + (bucket ? 1 : 0) > 1
            ? {
                  subtotals: {
                      ...(bucket ? { [STEP]: steps } : {}),
                      ...Object.fromEntries(names.map((name) => [name, byGroup(name)])),
                  },
              }
            : {}),
        truncated: usesLive && live.truncated,
        ...shown,
        ...(recordedZone === shown.timeZone ? {} : { recordedZone }),
        ...(early.size ? { recordedEarly: [...early.values()] } : {}),
        ...(some ? { sampled: true as const } : {}),
        zones: [...zones],
        ...(label === undefined ? {} : { window: { label, ...range, partial: needsLive(asked) } }),
        sourceRange: range,
        ...(usesLive && live.users ? { users: live.users } : {}),
        at: usesLive ? live.at : at,
        cached: usesLive && live.cached,
    };
}

/**
 * A read's groups with those that aren't among the split's choices put together
 * as one (`SpecRow.other`), as a sample keeps them: a period read now then has
 * the same groups as one that was recorded, and so has what stands beside it.
 * Where their figures don't add up, or some were left out, theirs is empty.
 */
export function withOthersTogether(
    result: SpecResult,
    read: MetricRead,
    split: string,
    isChoice: (value: SpecCell) => boolean,
): ReadResult {
    const dims = result.columns.flatMap(({ name, role }) => (role === 'measure' ? [] : [name]));
    const together = (rows: readonly ReadRow[], by: readonly string[]): ReadRow[] => {
        const out: ReadRow[] = [];
        const others = new Map<string, ReadRow[]>();
        for (const row of rows) {
            if (isChoice(row.values[split] ?? null)) {
                out.push(row);
            } else {
                const key = JSON.stringify(by.map((name) => row.values[name] ?? null));
                others.set(key, [...(others.get(key) ?? []), row]);
            }
        }
        for (const some of others.values()) {
            const [first] = some;
            const sum = result.truncated
                ? undefined
                : addedUp(
                      some.map(({ values }) => values),
                      read.query.measures as readonly QueryMeasure[],
                  );
            const figure: Figure = result.truncated ? { value: null, why: 'cut_short' } : notTogether(some, read);
            out.push({
                values: {
                    ...sum,
                    ...Object.fromEntries(by.map((name) => [name, first!.values[name] ?? null])),
                    [split]: null,
                },
                ...(sum ? {} : { figure }),
                ...(first!.partial ? { partial: first!.partial } : {}),
                ...(some.some(({ unverified }) => unverified) ? { unverified: true as const } : {}),
                other: true,
            });
        }
        return out;
    };
    const { subtotals } = result;
    return {
        ...result,
        rows: together(
            result.rows,
            dims.filter((name) => name !== split),
        ),
        ...(subtotals?.[split] ? { subtotals: { ...subtotals, [split]: together(subtotals[split], []) } } : {}),
    };
}

/** The amounts several groups' figures lack, together. */
function missingOf(figures: readonly Figure[]): Pick<Figure, 'missing'> {
    const missing = new Map<string, NonNullable<Figure['missing']>[number]>();
    for (const one of figures.flatMap((figure) => figure.missing ?? [])) {
        const key = JSON.stringify([one.metric, one.measure]);
        missing.set(key, { ...one, rows: one.rows + (missing.get(key)?.rows ?? 0) });
    }
    return missing.size ? { missing: [...missing.values()] } : {};
}
const hasSeveral = (figures: readonly Figure[]) => figures.filter(({ value }) => value !== null).length > 1;

/** What to say of groups read now whose rows can't be made one: only what is sure, and else nothing. */
function notTogether(rows: readonly ReadRow[], read: MetricRead): Figure {
    const figureOf = (values: ReadRow['values']) => readFigure(read.metric, read.kind, read, values);
    if (togetherOf(read).apart && hasSeveral(rows.map(({ values }) => figureOf(values)))) {
        return { value: null, cannotAdd: true };
    }
    // Where none of them has an amount of some measure, neither have they together: one row with what any of them has.
    const counts = new Set([...Object.values(read.rows), ...Object.values(read.amounts ?? {})]);
    const names = [...new Set(rows.flatMap(({ values }) => Object.keys(values)))];
    const any = names.map((name): [string, SpecCell] => {
        const cells = rows.map(({ values }) => values[name] ?? null);
        return [
            name,
            counts.has(name)
                ? cells.reduce<number>((all, cell) => all + Number(cell ?? 0), 0)
                : (cells.find((cell) => cell !== null) ?? null),
        ];
    });
    const figure = figureOf(Object.fromEntries(any));
    return figure.why === 'no_amounts' ? figure : { value: null };
}

/** Several groups' figures of one night as one. */
function figureOfAll(rows: readonly ReadRow[], { adds, apart, single }: Together): Figure {
    const figures = rows.map(({ figure }) => figure ?? { value: null });
    const sum = adds
        ? addedUp(
              figures.map(({ value }) => ({ sum: value })),
              [{ name: 'sum', op: 'sum', field: 'sum' }],
          )
        : undefined;
    if (sum) {
        const why = sum.sum === null ? figures[0]?.why : undefined;
        return { value: sum.sum!, ...(why ? { why } : {}), ...missingOf(figures) };
    }
    if (apart && hasSeveral(figures)) {
        return { value: null, cannotAdd: true };
    }
    // Of several measures, one group may lack an amount of one, and another of the other.
    const none = single && figures.every(({ why }) => why === 'no_amounts');
    return { value: null, ...(none ? { why: 'no_amounts' as const, ...missingOf(figures) } : {}) };
}

/**
 * A level's rows of the block's first groups alone, and of all its others as one: those past them and those that
 * aren't among the split's choices. A figure read now has them so already; a night's are added up here, and where
 * they don't add up (`Together`), what the others come to isn't known.
 */
export function firstOfLevel(
    result: ReadResult,
    split: string,
    { rows: most, others, chosen }: Pick<FirstGroups, 'rows' | 'others' | 'chosen'>,
    how: Together,
): ReadResult {
    if (!chosen) {
        return result;
    }
    const first = new Set(chosen.groups.map(([value]) => value ?? null));
    const by = result.columns.flatMap(({ name, role }) => (role === 'measure' || name === split ? [] : [name]));
    const together = (rows: readonly ReadRow[], by: readonly string[]): ReadRow[] => {
        const shown = (row: ReadRow) => !row.other && first.has(row.values[split] ?? null);
        const rest = new Map<string, ReadRow[]>();
        for (const row of rows.filter((row) => !shown(row))) {
            const key = JSON.stringify(by.map((name) => row.values[name] ?? null));
            rest.set(key, [...(rest.get(key) ?? []), row]);
        }
        const all = [...rest.values()].map((some): ReadRow => {
            const one = some[0]!;
            // Alone it is what it is; and a step without a record says why, the same of each of them.
            const own = some.length === 1 || one.figure?.why === 'not_sampled';
            return {
                ...one,
                values: { ...one.values, [split]: null },
                ...(own ? {} : { figure: figureOfAll(some, how) }),
                other: true,
            };
        });
        return [...rows.filter(shown), ...(others ? all : [])];
    };
    const { subtotals } = result;
    return {
        ...result,
        rows: together(result.rows, by),
        ...(subtotals?.[split] ? { subtotals: { ...subtotals, [split]: together(subtotals[split], []) } } : {}),
        limited: { groups: Math.min(most, chosen.groups.length), of: chosen.of },
    };
}

/**
 * An answer for a client from before levels had a past, which would show a figure
 * of another day as if it were of the last one: those are empty. Its rows of
 * values that aren't choices have `otherLabel`, or they would read as empty.
 */
export function withoutRecorded(result: SpecResult, otherLabel: string): SpecResult {
    const {
        totalsRecorded,
        ungrouped: _,
        recordedZone: _zone,
        recordedIn: _in,
        recordedEarly: _early,
        sampled: _sampled,
        ...rest
    } = result;
    const splits = result.columns.flatMap(({ name, role }) => (role === 'group' ? [name] : []));
    const emptied = (values: SpecResult['rows'][number]['values'], recorded: RecordedFigures = {}) => {
        const days = Object.keys(recorded).filter((name) => 'sampledOn' in recorded[name]! && values[name] !== null);
        return {
            values: { ...values, ...Object.fromEntries(days.map((name) => [name, null])) },
            why: Object.fromEntries(days.map((name) => [name, 'not_sampled' as const])),
        };
    };
    const rowsOf = (rows: readonly SpecRow[]) =>
        rows.map(({ recorded, earlierStep: _step, cannotAdd: _apart, other, empty, ...row }): SpecRow => {
            const { values, why } = emptied(row.values, recorded);
            const all = { ...empty, ...why };
            const named = other
                ? Object.fromEntries(splits.filter((name) => name in values).map((name) => [name, otherLabel]))
                : {};
            return { ...row, values: { ...values, ...named }, ...(Object.keys(all).length ? { empty: all } : {}) };
        });
    const totals = result.totals && emptied(result.totals, totalsRecorded);
    const totalsEmpty = { ...result.totalsEmpty, ...totals?.why };
    return {
        ...rest,
        rows: rowsOf(result.rows),
        totals: totals && totals.values,
        ...(Object.keys(totalsEmpty).length ? { totalsEmpty } : {}),
        ...(result.subtotals
            ? {
                  subtotals: Object.fromEntries(
                      Object.entries(result.subtotals).map(([name, rows]) => [name, rowsOf(rows)]),
                  ),
              }
            : {}),
    };
}
