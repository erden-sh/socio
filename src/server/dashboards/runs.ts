/**
 * Running a dashboard (CB-452, build step 12c): each block's query and
 * each check's sides, as the viewer, through the data space's spec runner
 * (`DataSpecs.run`, one cache and one per-viewer rate with
 * `POST /api/data/specs/run`). Seeing a dashboard never grants its data:
 * a source the viewer can't read answers `no_access` for its blocks, and
 * a check with such a side is `unknown`, never `pass`.
 *
 * A query with a `window` and comparison `windows` runs as the two specs
 * the server takes (`runSpecs`); their columns (`net`, then
 * `net:previous_year`) come back as one result, rows matched by their
 * groups.
 */
import { isDeepStrictEqual } from 'node:util';

import { DataError } from '@socio/foundation/dataspace/data-error';
import { blockErrorCode, DASHBOARD_RUN_CODES, type BlockAnswer } from '@socio/shared/dashboards/api';
import { columnOf, tableRowKey } from '@socio/shared/dashboards/blocks';
import {
    bindingRefs,
    type DashboardCheck,
    type DashboardDefinition,
    type ReadDefinition,
} from '@socio/shared/dashboards/definition';
import { evaluateCheck, type CheckFigures, type DashboardCheckResult } from '@socio/shared/dashboards/evaluate';
import { isNotNow } from '@socio/shared/dashboards/kept';
import { firstOfLevel, withOthersTogether } from '@socio/shared/dashboards/level-results';
import { comparedDates, comparedRange, comparedSteps, overlap } from '@socio/shared/dashboards/metric-compare';
import type { MetricPlan, MetricRead } from '@socio/shared/dashboards/metric-expand';
import {
    togetherOf,
    compareFigures,
    cutBeforeSort,
    mergeMetricResults,
    type EarlierAnswers,
    type ReadResult,
    type ReadRow,
} from '@socio/shared/dashboards/metric-merge';
import { METRIC_TIME_COLUMN, type MetricComparison } from '@socio/shared/dashboards/metric-refs';
import { RANGE_PARAM, rangeParam } from '@socio/shared/dashboards/range';
import {
    blockSource,
    checkQuery,
    checkSideNames,
    resolveBlockQuery,
    runSpecs,
    wholeWindow,
    type CheckSideName,
    type ParamValues,
    type ResolveContext,
    type SourceQuery,
} from '@socio/shared/dashboards/resolve';
import { RANKED_GROUPS_MAX, type LimitOrder, type RowLimit } from '@socio/shared/dashboards/row-limit';
import { autoStep, isAutoStep, MAX_POINTS } from '@socio/shared/dashboards/steps';
import {
    bucketCuts,
    bucketEnd,
    bucketsOf,
    todayIn,
    windowRange,
    type ClosedRange,
} from '@socio/shared/dataset-query/dates';
import type { SpecCell, SpecColumn, SpecResult, SpecRow } from '@socio/shared/dataset-query/result';
import {
    specSegments,
    type BehindAsked,
    type DateBucket,
    type ExactGroup,
    type EveryGroup,
    type FirstGroups,
    type FirstRows,
    type FilterNode,
    type QuerySpec,
    type QueryWindow,
    type FigureMeasures,
} from '@socio/shared/dataset-query/spec';
import { canonicalJson } from '@socio/shared/metrics/definition';
import { readFigure } from '@socio/shared/metrics/figure';
import { behindFigure, ROWS_BEHIND_LIMIT, rowsBehind, type RowsBehind } from '@socio/shared/metrics/rows-behind';
import { ianaTimeZone } from '@socio/shared/time-zone';

import {
    engineBusy,
    readerOf,
    type DataReader,
    type DataSpecsShape,
    type RanStatement,
} from '../dataspace/contract.js';

import { compareResults, placesOf } from './compare-results.js';
import { levelBlock, readLevel, type BlockDates, type LevelBlock, type LevelSource } from './level-reads.js';
import type { MetricRun, MetricRuns, NotRun } from './metric-reads.js';
import { missingQuestions } from './missing-questions.js';
import { newestDay, newestOf, newestRowQuery, readsWithout } from './newest-row.js';

/**
 * How long a run takes at most, all its queries together: what isn't read by
 * then answers `analytics_busy`. The page waits for one answer, and proxies
 * give up on one after a minute. More when the workspace lets a query run longer.
 */
export const RUN_MS = 30_000;

/** How many of one run's queries go to the runner at once. */
const PARALLEL = 4;

/** What a query answered: a result, or why there is none. */
type Answered = { status: 'ok'; result: SpecResult };
type Answer = Answered | NotRun;

/** How a run's queries go: past the cache or not, and the time their relative dates resolve at. */
export interface RunHow {
    fresh: boolean;
    at: number;
    /** What time it is, when `at` is an earlier one: the answer asked about was drawn then. */
    now?: number;
    /** The request: when it is abandoned, its queries stop. */
    signal?: AbortSignal | undefined;
}

export interface RunPorts {
    specs: Pick<DataSpecsShape, 'run'> & Partial<Pick<DataSpecsShape, 'readLimitMs' | 'version'>>;
    /** Where levels' past is kept. */
    levels?: LevelSource | undefined;
}

/** How many questions for a newest row (`SpecResult.newest`) one run asks at most, beside its own queries. */
const NEWEST_READS = 8;

/**
 * Runs `work` over `items`, `PARALLEL` at a time, answers in order. One that
 * waits in the engine's line says so (`free`) and lets the next start, so
 * blocks over other tables don't wait with it.
 */
async function pooled<T, R>(items: readonly T[], work: (item: T, free: () => void) => Promise<R>): Promise<R[]> {
    const out: R[] = [];
    const started: Array<Promise<void>> = [];
    let next = 0;
    const lane = async () => {
        while (next < items.length) {
            const i = next++;
            await new Promise<void>((free, failed) => {
                const one = work(items[i]!, free).then((answer) => {
                    out[i] = answer;
                });
                started.push(one);
                one.then(free, failed);
            });
        }
    };
    await Promise.all(Array.from({ length: Math.min(PARALLEL, items.length) }, lane));
    await Promise.all(started);
    return out;
}

/** A bucket's place in a window, as a result's `period` numbers it: 1 for the window's first bucket. */
function placeIn(first: string, day: SpecCell, bucket: DateBucket): number | null {
    if (typeof day !== 'string') {
        return null;
    }
    try {
        const place = bucketsOf({ from: first, to: day }, bucket, day, 10_000).length;
        return place < 1 ? null : place;
    } catch {
        return null;
    }
}

/**
 * The window's answer and the comparison windows' as one result: the
 * window's columns, then the comparisons' (their figures, and with a
 * time bucket each bucket's `period` and its dates in each window).
 * Rows match by their groups and, with a time bucket, by the bucket's
 * place in its window; a row only one side has is kept with the other's
 * figures empty. `bucket`: the spec's time bucket.
 */
export function mergeResults(main: SpecResult, comparisons: SpecResult, bucket?: DateBucket): SpecResult {
    const theirNames = new Set(comparisons.columns.map((c) => c.name));
    const groups = main.columns
        .filter((c) => (c.role === 'group' || c.role === 'segment') && theirNames.has(c.name))
        .map((c) => c.name);
    const time = main.columns.find((c) => c.role === 'time')?.name;
    const byPeriod = !!bucket && !!time && comparisons.columns.some((c) => c.role === 'period');
    const firstDay = (rows: SpecRow[]) =>
        main.window?.from ??
        rows
            .map((r) => r.values[time!])
            .filter((v): v is string => typeof v === 'string')
            .sort()[0];
    const known = new Set(main.columns.map((c) => c.name));
    const added: SpecColumn[] = comparisons.columns.filter((c) => !known.has(c.name));

    /** A window's dates by its label; the display window's columns have none. */
    const rangeOf = (label: string | undefined) =>
        (label === undefined ? main.window : comparisons.windows?.find((window) => window.label === label)) ?? null;
    const cutsOf = (values: SpecRow['values']) =>
        bucket &&
        bucketCuts(
            [...main.columns, ...added].flatMap(({ name, role, window }) => {
                const start = values[name];
                return role === 'time' && typeof start === 'string' ? [{ window, start, range: rangeOf(window) }] : [];
            }),
            bucket,
            main.today,
        );

    const mergeRows = (mine: SpecRow[], others: SpecRow[]): SpecRow[] => {
        const first = byPeriod ? firstDay(mine) : undefined;
        const place = (row: SpecRow): SpecCell =>
            first === undefined ? null : placeIn(first, row.values[time!] ?? null, bucket!);
        const key = (row: SpecRow, period: SpecCell) =>
            JSON.stringify([...(byPeriod ? [period] : []), ...groups.map((name) => row.values[name] ?? null)]);
        const theirs = new Map<string, SpecRow>();
        for (const row of others) {
            theirs.set(key(row, row.values.period ?? null), row);
        }
        const out: SpecRow[] = mine.map((row) => {
            const period = byPeriod ? place(row) : null;
            const k = key(row, period);
            const other = theirs.get(k);
            theirs.delete(k);
            const values: Record<string, SpecCell> = { ...row.values };
            for (const c of added) {
                values[c.name] = c.role === 'period' ? period : (other?.values[c.name] ?? null);
            }
            // Worked out again: a whole bucket's days are told only beside one that is cut.
            const { cut: _, ...rest } = row;
            const cut = cutsOf(values);
            return { ...rest, values, ...(cut ? { cut } : {}) };
        });
        for (const other of theirs.values()) {
            const values: Record<string, SpecCell> = {};
            for (const c of [...main.columns, ...added]) {
                values[c.name] = other.values[c.name] ?? null;
            }
            out.push({
                values,
                ...(other.partial ? { partial: other.partial } : {}),
                ...(other.cut ? { cut: other.cut } : {}),
            });
        }
        return out;
    };

    const totals =
        main.totals || comparisons.totals
            ? {
                  ...main.totals,
                  ...Object.fromEntries(
                      added
                          .filter((c) => c.role === 'measure')
                          .map((c) => [c.name, comparisons.totals?.[c.name] ?? null]),
                  ),
              }
            : null;
    const subtotals = main.subtotals
        ? Object.fromEntries(
              Object.entries(main.subtotals).map(([name, rows]) => [
                  name,
                  mergeRows(rows, comparisons.subtotals?.[name] ?? []),
              ]),
          )
        : undefined;
    const excluded =
        main.excluded || comparisons.excluded
            ? {
                  rows: main.excluded?.rows ?? 0,
                  value: {
                      ...main.excluded?.value,
                      ...Object.fromEntries(
                          added
                              .filter((c) => c.role === 'measure')
                              .map((c) => [c.name, comparisons.excluded?.value[c.name] ?? null]),
                      ),
                  },
              }
            : undefined;
    const from = [main.sourceRange.from, comparisons.sourceRange.from];
    const to = [main.sourceRange.to, comparisons.sourceRange.to];
    const users = { ...main.users, ...comparisons.users };
    return {
        ...main,
        columns: [...main.columns, ...added],
        rows: mergeRows(main.rows, comparisons.rows),
        totals,
        ...(subtotals ? { subtotals } : {}),
        ...(excluded ? { excluded } : {}),
        truncated: main.truncated || comparisons.truncated,
        ...(comparisons.windows ? { windows: comparisons.windows } : {}),
        // The dates read for either: open where either is.
        sourceRange: {
            from: from.includes(null) ? null : [...from].sort()[0]!,
            to: to.includes(null) ? null : [...to].sort().at(-1)!,
        },
        ...(Object.keys(users).length ? { users } : {}),
        at: Math.min(main.at, comparisons.at),
        cached: main.cached && comparisons.cached,
    };
}

/** The dates a query over metrics is compared with, and which of them each step is: too many steps are refused by the reads, so it is asked after them. */
interface Earlier {
    range: EarlierAnswers['range'];
    steps: () => EarlierAnswers['steps'];
    /** What is compared, and the day it is worked out on. */
    of: { window: QueryWindow; compare: MetricComparison; today: string };
}

/** The dates of a block over metrics, its window's `$param` filled in; undefined without any, or when they don't resolve. */
function datesOf(
    def: ReadDefinition,
    { reads, dated }: MetricPlan,
    values: ParamValues,
    ctx: ResolveContext,
): BlockDates | undefined {
    // A level's own query has no dates.
    const query = dated
        ? { ...reads[0]!.query, window: dated.window, time: { field: METRIC_TIME_COLUMN } }
        : reads[0]!.query;
    const resolved = resolveBlockQuery(def as DashboardDefinition, query as SourceQuery, values, ctx);
    // One that doesn't resolve says why when it is read.
    if (!resolved.ok || resolved.spec.window === undefined) {
        return undefined;
    }
    const { window, timeZone } = resolved.spec;
    return { window, timeZone: (timeZone && ianaTimeZone(timeZone)) || 'UTC' };
}

/** Why a block's named step has no answer over the range its reader chose: more points than it draws. */
function tooManyPoints(
    def: ReadDefinition,
    window: unknown,
    bucket: DateBucket,
    range: ClosedRange,
): NotRun | undefined {
    const follows = (window as { $param?: unknown } | undefined)?.$param === RANGE_PARAM && rangeParam(def);
    if (!follows) {
        return undefined;
    }
    try {
        bucketsOf(range, bucket, range.to, MAX_POINTS);
        return undefined;
    } catch {
        const message = `Too many ${bucket}s for one block: at most ${MAX_POINTS}. Choose a shorter range.`;
        return { status: 'error', code: DASHBOARD_RUN_CODES.tooManyBuckets, message, step: bucket };
    }
}

/** `plan` by `step` in each of its reads, so that those over the dates it is compared with don't choose one by their own length. */
const withStep = (plan: MetricRun, step: DateBucket): MetricRun => ({
    ...plan,
    bucket: step,
    reads: plan.reads.map((read) => {
        const { time } = read.query as SourceQuery & { time?: object };
        return time ? { ...read, query: { ...read.query, time: { ...time, bucket: step } } } : read;
    }),
});

/**
 * The plans as they run over the dates `values` and `ctx` choose: an `auto` step is the one
 * for those dates, and a named one that gives too many points over them doesn't run.
 */
export function steppedPlans(
    def: ReadDefinition,
    plans: MetricRuns | undefined,
    values: ParamValues,
    ctx: ResolveContext,
): MetricRuns | undefined {
    return (
        plans &&
        new Map(
            [...plans].map(([name, plan]): [string, MetricRun | NotRun] => {
                const dates = 'reads' in plan && plan.bucket ? datesOf(def, plan, values, ctx) : undefined;
                // A row's detail has the row's days alone.
                if (!('reads' in plan) || !plan.bucket || !dates || name.endsWith('.detail')) {
                    return [name, plan];
                }
                const range = windowRange(dates.window, todayIn(dates.timeZone, ctx.at ?? Date.now()));
                const window = plan.dated?.window ?? plan.reads[0]!.query.window;
                return [
                    name,
                    plan.auto
                        ? withStep(plan, autoStep(range))
                        : (tooManyPoints(def, window, plan.bucket, range) ?? plan),
                ];
            }),
        )
    );
}

/**
 * Whether the day has changed since the answer asked about was drawn, in the block's zone or in the
 * one levels are recorded in: a level that was today's is then what was recorded, never its table's.
 */
const dayOver = ({ at, now }: Pick<RunHow, 'at' | 'now'>, ...zones: string[]) =>
    now !== undefined && zones.some((zone) => todayIn(zone, at) !== todayIn(zone, now));

/** `how` for one plan: a level in a query without dates is only ever what it is now, whenever its answer was drawn. */
export const clockOf = ({ reads, dated }: MetricPlan, { now, ...how }: RunHow): RunHow =>
    now === undefined
        ? how
        : !dated && reads.some(({ kind }) => kind === 'balance')
          ? { ...how, at: now }
          : { ...how, now };

/** What `plan` is compared with; undefined for nothing, or for dates that haven't started. */
function earlierOf({ compare, bucket }: MetricPlan, dates: BlockDates | undefined, at: number): Earlier | undefined {
    if (!compare || !dates) {
        return undefined;
    }
    const { window, timeZone } = dates;
    const today = todayIn(timeZone, at);
    const range = comparedRange(window, compare, today);
    return range
        ? {
              range,
              steps: () => (bucket ? comparedSteps(window, compare!, bucket, today) : new Map()),
              of: { window, compare: compare!, today },
          }
        : undefined;
}

/**
 * Why figures read in several parts can't be shown: first what they can't
 * read, then what fails, and "busy" only when nothing else is wrong. A client
 * keeps the last figures through "busy", never through the others.
 */
export function refusalOf(answers: readonly Answer[]): NotRun | undefined {
    const refused = answers.flatMap((answer) => (answer.status === 'ok' ? [] : [answer]));
    return (
        refused.find((answer) => answer.status === 'no_access') ??
        refused.find((answer) => answer.status === 'error' && !isNotNow(answer.code)) ??
        refused[0]
    );
}

/**
 * The figures of a query over metrics from what each of its reads answered, and
 * then each again over the earlier dates; without all of them, why not.
 */
function mergedAnswer(
    plan: MetricPlan,
    answers: readonly Answer[],
    earlier: Earlier | undefined,
    choices: LevelBlock['choices'],
): Answer {
    const why = refusalOf(answers);
    const results = answers.flatMap((answer, i) => {
        if (answer.status !== 'ok') {
            return [];
        }
        // Beside a level kept by its choices alone, the others have the same groups.
        const read = plan.reads[i % plan.reads.length]!;
        return [
            choices && read.kind !== 'balance'
                ? withOthersTogether(answer.result, read, plan.splits[0]!, choices)
                : answer.result,
        ];
    });
    const dims = [...(plan.bucket ? [METRIC_TIME_COLUMN] : []), ...plan.splits];
    if (!why && results.some(({ truncated }) => truncated) && cutBeforeSort(plan.sort, dims)) {
        return { status: 'error', code: DASHBOARD_RUN_CODES.tooManyToSort };
    }
    return (
        why ?? {
            status: 'ok',
            result: {
                ...mergeMetricResults(
                    plan,
                    results.slice(0, plan.reads.length),
                    earlier && {
                        range: earlier.range,
                        steps: earlier.steps(),
                        results: results.slice(plan.reads.length),
                    },
                ),
                ...(plan.auto && plan.bucket ? { step: plan.bucket } : {}),
            },
        }
    );
}

/** Asks one of them; `free`: told when it waits in the engine's line. */
export type Read = (free?: () => void) => Promise<Answer>;

/** How often reads that must agree are asked, while the data changes under them. */
const SAME_DATA_TRIES = 3;

/**
 * What `read` answers, all of one state of its data: a block's first groups are chosen by one read and shown by
 * others. `state`: what tells that state from another. Data that changed meanwhile is read again, and once it has
 * each time the block says to try later: it never shows two states as one.
 */
async function ofOneState(state: () => string, read: () => Promise<Answer[]>): Promise<Answer[]> {
    for (let tries = SAME_DATA_TRIES; tries > 0; tries--) {
        const before = state();
        const answers = await read();
        if (refusalOf(answers) || state() === before) {
            return answers;
        }
    }
    return [{ status: 'error', code: DASHBOARD_RUN_CODES.analyticsBusy }];
}

/** Reads one after the other, up to the first that has no answer. */
async function inTurn(reads: readonly Read[], free?: () => void): Promise<Answer[]> {
    const answers: Answer[] = [];
    for (const read of reads) {
        const answer = await read(free);
        answers.push(answer);
        if (answer.status !== 'ok') {
            break;
        }
    }
    return answers;
}

/** `plan` over all its dates together, to rank its groups by: without steps, and a group without a figure last either way. */
function everyGroup({ bucket: _, auto: _auto, limit, ...plan }: MetricPlan): MetricPlan {
    const sort = plan.sort
        .filter(({ field }) => plan.splits.includes(field) || field !== METRIC_TIME_COLUMN)
        .map(({ field, dir }) => ({ field, dir }));
    return {
        ...plan,
        ...(limit ? { sort } : {}),
        reads: plan.reads.map((read) => {
            const { time, ...query } = read.query as SourceQuery & { time?: { bucket?: unknown } };
            const { bucket: _step, ...dated } = time ?? {};
            return { ...read, query: { ...query, ...(time ? { time: dated } : {}) } };
        }),
    };
}

const isCut = (answer: Answer) => answer.status === 'ok' && !!answer.result.truncated;
const TOO_MANY_TO_SORT: NotRun = { status: 'error', code: DASHBOARD_RUN_CODES.tooManyToSort };

/** What tells a block's groups apart: those that aren't among a split's choices are one. */
const keyOf = ({ values, other }: Pick<SpecRow, 'values' | 'other'>, splits: readonly string[]) =>
    JSON.stringify(other ?? splits.map((name) => values[name] ?? null));

/** `answers` of a block over all its dates, with a row for each group its levels have in `steps` alone: at the end it has no figure. */
function withGroupsOfSteps(every: MetricPlan, answers: readonly Answer[], steps: readonly SpecRow[]): Answer[] {
    const level = every.reads.findIndex(({ kind }) => kind === 'balance');
    return answers.map((answer, i) => {
        if (i !== level || answer.status !== 'ok') {
            return answer;
        }
        const result: ReadResult = answer.result;
        const has = new Set(result.rows.map((row) => keyOf(row, every.splits)));
        const gone = new Map(steps.map((row) => [keyOf(row, every.splits), row]));
        const rows = [...gone].flatMap(([key, { values, other }]): ReadResult['rows'] => {
            const at = Object.fromEntries(every.splits.map((name) => [name, values[name] ?? null]));
            return has.has(key) ? [] : [{ ...result.absent?.get(''), values: at, ...(other ? { other } : {}) }];
        });
        return { ...answer, result: { ...result, rows: [...result.rows, ...rows] } };
    });
}

/**
 * `rows`, in the order of `every`, those without the figure it goes by first put in order by the latest of `steps`
 * that has one for them: a night that wasn't recorded, or a group gone by the end, says nothing of which is larger.
 */
function inOrderOfSteps({ sort: [by], splits }: MetricPlan, rows: SpecRow[], steps: readonly SpecRow[]): SpecRow[] {
    if (!by || splits.includes(by.field)) {
        return rows;
    }
    const figureOf = ({ values }: SpecRow) => values[by.field] ?? null;
    const latest = new Map<string, { step: string; figure: SpecCell }>();
    for (const row of steps) {
        const [key, step] = [keyOf(row, splits), String(row.values[METRIC_TIME_COLUMN])];
        if (figureOf(row) !== null && step > (latest.get(key)?.step ?? '')) {
            latest.set(key, { step, figure: figureOf(row) });
        }
    }
    const last = rows.filter((row) => figureOf(row) === null);
    last.sort((a, b) => {
        const [x, y] = [latest.get(keyOf(a, splits)), latest.get(keyOf(b, splits))];
        if (!x || !y) {
            return Number(!x) - Number(!y);
        }
        return x.step === y.step
            ? compareFigures(x.figure, y.figure) * (by.dir === 'desc' ? -1 : 1)
            : x.step < y.step
              ? 1
              : -1;
    });
    return [...rows.filter((row) => figureOf(row) !== null), ...last];
}

/**
 * The first groups of `every` by the figures its reads make together, as the block shows them; `all` when there
 * are no more, or none; or the refusal, when a read has one or there are too many to rank. Values that aren't
 * among a split's choices are one group together, which is never among the first: it belongs with the others.
 * `steps`: the block's rows by step, when it has levels: those are ranked by their last night, which may not have
 * been recorded, or lack a group that an earlier step has.
 */
function chooseGroups(
    every: MetricPlan,
    answers: Answer[],
    earlier: Earlier | undefined,
    limit: RowLimit,
    choices: LevelBlock['choices'],
    steps: readonly SpecRow[],
): Answer[] | FirstGroups | 'all' {
    if (refusalOf(answers)) {
        return answers;
    }
    const all = steps.length ? withGroupsOfSteps(every, answers, steps) : answers;
    const merged = mergedAnswer(every, all, earlier && { ...earlier, steps: () => new Map() }, choices);
    if (merged.status !== 'ok') {
        return [merged];
    }
    const rows = inOrderOfSteps(every, merged.result.rows, steps);
    if (answers.some(isCut) || rows.length > RANKED_GROUPS_MAX) {
        return [TOO_MANY_TO_SORT];
    }
    const known = rows.filter((row) => !row.other);
    if (known.length <= limit.rows && (limit.others || known.length === rows.length)) {
        return 'all';
    }
    const groups = known.slice(0, limit.rows).map(({ values }) => every.splits.map((name) => values[name] ?? null));
    return {
        ...{ rows: groups.length, others: limit.others ?? false, sort: [] },
        chosen: { groups, of: rows.length },
    };
}

/**
 * The reads whose steps say which groups a block has and how large they were: its levels; and with an order by a
 * ratio over one, all of them. A metric counted over the dates has all its groups there without steps.
 */
function readsBySteps({ reads, figures, sort: order }: MetricPlan, compare: string | undefined): boolean[] {
    const by = order.map(({ field }) => (compare ? field.replace(`:${compare}`, '') : field));
    const ratio = figures.some((of) => !('read' in of) && by.includes(of.metric));
    return reads.map(({ kind }) => ratio || kind === 'balance');
}

/** `result` with its totals alone, saying that none of its groups is shown. */
const withoutGroups = ({ subtotals: _, ...result }: SpecResult, of: number): SpecResult => ({
    ...result,
    rows: [],
    limited: { groups: 0, of },
});

/** What is asked of a block's levels, over all its dates together. */
function withoutSteps<Asked extends { bucket?: unknown }>({ bucket: _, ...asked }: Asked) {
    return asked;
}

/** `levels`, each of whose nights are read once. */
function keptOnce(levels: LevelSource): LevelSource {
    const read = new Map<string, ReturnType<LevelSource['kept']>>();
    return {
        kept: (who, asked) => {
            const key = JSON.stringify([asked.use, asked.range, asked.splits]);
            const kept = read.get(key) ?? levels.kept(who, asked);
            read.set(key, kept);
            return kept;
        },
    };
}

/** `limit` over its dates and those it is compared with, chosen by the ones its order names. */
function firstOf(
    { rows, others = false, by }: RowLimit & { by: LimitOrder },
    window: ClosedRange | undefined,
    earlier: ClosedRange | undefined,
): FirstGroups {
    const [over, beside] = by.earlier ? [earlier, window] : [window, earlier];
    return {
        ...{ rows, others },
        // Dates that haven't started have no earlier ones: none of its groups has a figure to go by.
        sort: by.earlier && !earlier ? [] : by.sort,
        ...(over ? { over } : {}),
        ...(beside ? { beside } : {}),
    };
}

/** One query of a block, and what the runner is given beside it. */
interface ReadOf {
    query: SourceQuery;
    scope: { figure?: FigureMeasures };
}

/** Everything a query over metrics reads: each of its reads, then each again over the earlier dates (`ranges`: over its own). */
function readsOf(
    { reads }: MetricPlan,
    earlier: Earlier | undefined,
    ranges: readonly ClosedRange[] = reads.flatMap(() => (earlier ? [earlier.range] : [])),
): ReadOf[] {
    return [
        ...reads.map(({ query, figure }) => ({ query, scope: { figure } })),
        ...ranges.map(({ from, to }, i) => ({
            query: { ...reads[i]!.query, window: { between: [from, to] as [string, string] } },
            scope: { figure: reads[i]!.figure },
        })),
    ];
}

/** Whether a filter asks something of one of `fields`. */
const asksOf = (node: FilterNode, fields: readonly string[]): boolean =>
    'field' in node
        ? fields.includes(node.field)
        : ('all' in node ? node.all : node.any).some((one) => asksOf(one, fields));

/** A row's place among the dates it is compared with: those dates, and what else places it. */
interface EarlierPlace {
    range: ClosedRange;
    exact: RowGroup[];
}

/**
 * Where a row stands among the dates `earlier`, for a read by the date
 * `time`: what places the row by that date becomes the dates those days are
 * compared with, and the rest stays as it is. When the table has the same
 * comparison (`table`), its steps are the ones the row itself shows. Null
 * when nothing stands beside the row, or nothing can say what does.
 */
function earlierPlace(
    place: readonly RowGroup[],
    time: string[],
    earlier: Earlier,
    table: Earlier | undefined,
): EarlierPlace | null {
    const { window, compare, today } = earlier.of;
    const drawn = table && isDeepStrictEqual(table.of, earlier.of) ? table.steps() : undefined;
    const beside = (start: string, bucket: DateBucket): ClosedRange | null => {
        const step = drawn?.get(start);
        return step === undefined
            ? comparedDates(window, compare, { from: start, to: bucketEnd(start, bucket) }, today)
            : step === null
              ? null
              : { from: step, to: bucketEnd(step, bucket) };
    };
    let range: ClosedRange | null = earlier.range;
    const exact: RowGroup[] = [];
    for (const group of place) {
        if ('time' in group) {
            range = overlap(range, beside(group.value, group.bucket));
        } else if ('segment' in group) {
            if (group.segment.rules.some(({ when }) => asksOf(when, time))) {
                return null;
            }
            exact.push(group);
        } else if (!time.includes(group.field)) {
            exact.push(group);
        } else if (time.length > 1 || typeof group.value !== 'string' || typeof group.bucket === 'object') {
            return null;
        } else {
            // A date's groups are days, whatever hour it holds.
            const bucket = group.bucket ?? 'day';
            range = overlap(
                range,
                comparedDates(window, compare, { from: group.value, to: bucketEnd(group.value, bucket) }, today),
            );
        }
    }
    return range && { range, exact };
}

/** A query of a dashboard: as it is written, or what its metrics read. */
interface Asked {
    query: SourceQuery;
    plan?: MetricRun | undefined;
}
/** A table whose row is opened: its own query, the one it opens to, and its label column. */
/**
 * A block's refusal for want of access by the block's own title: its source's
 * name is mostly its table's, which isn't for someone who can't read it.
 */
export const untold = (answer: BlockAnswer, title = ''): BlockAnswer =>
    answer.status === 'no_access' ? { status: 'no_access', source: title } : answer;

export interface OpenedTable {
    table: Asked;
    detail: Asked;
    label: string;
}

/** The most rows a table's row opens to where its detail lists rows, on either engine; the answer says how many there are. */
const DETAIL_ROWS = 500;

/**
 * The table's query as one of its detail's queries reads its rows: a row of
 * days is those days by the date the detail's own metric counts on.
 */
export const tableFor = (table: SourceQuery, detail: SourceQuery): SourceQuery =>
    table.time && detail.time
        ? { ...table, time: { ...table.time, field: (detail.time as { field: unknown }).field } }
        : table;

/** The table a plan's rows are grouped as: by the date of its first read that has one, since a level has none. */
function tableOf({ reads, bucket }: MetricPlan): SourceQuery {
    const { query } = reads.find((read) => 'time' in read.query) ?? reads[0]!;
    return bucket && !query.time ? { ...query, time: { field: METRIC_TIME_COLUMN, bucket } } : query;
}
const undatedTable = ({ time }: SourceQuery) => (time as { field?: unknown } | undefined)?.field === METRIC_TIME_COLUMN;

/**
 * A result without the steps that have no day in `dates`: a query fills all of
 * its own dates, a row's are fewer. With several windows a step has a date in
 * each, and stays for any of them.
 */
function stepsWithin(result: SpecResult, bucket: DateBucket, dates: ClosedRange): SpecResult {
    const steps = result.columns.filter(({ role }) => role === 'time');
    const inside = (rows: SpecRow[]) =>
        rows.filter(({ values }) => {
            const starts = steps.map(({ name }) => values[name]).filter((start) => typeof start === 'string');
            return (
                !starts.length ||
                starts.some((start) => overlap({ from: start, to: bucketEnd(start, bucket) }, dates) !== null)
            );
        });
    const { subtotals } = result;
    return {
        ...result,
        rows: inside(result.rows),
        ...(subtotals
            ? { subtotals: Object.fromEntries(Object.entries(subtotals).map(([by, rows]) => [by, inside(rows)])) }
            : {}),
    };
}

/** What narrows a query to a row: a group's value, a time bucket, or a segment's rules (`ExactGroup`). */
export type RowGroup = ExactGroup;

/** The days a row stands for, by the date `time`; undefined when nothing places it by that date. */
function daysOf(place: readonly RowGroup[], time: readonly string[] = []): ClosedRange | undefined {
    for (const group of place) {
        if ('segment' in group || typeof group.value !== 'string') {
            continue;
        }
        const by = 'time' in group ? group.time : [group.field];
        const { bucket = 'day' } = group;
        if (typeof bucket === 'string' && isDeepStrictEqual(by, time)) {
            return { from: group.value, to: bucketEnd(group.value, bucket) };
        }
    }
    return undefined;
}

/** The part of a query that places its rows: what `rowConditions` reads besides the result. */
export type RowSpec = Pick<QuerySpec, 'groupBy' | 'time' | 'segments'>;

/**
 * The groups that narrow a query to a row: each group's field and its
 * value, compared exactly as the grouping computed it; a field grouped in
 * buckets (a date's month, a number's steps) as the bucket; the time
 * bucket as the range of days it covers; a segment as its rules. Null
 * when a column places the row by something else (a comparison's
 * `period`, a column the spec doesn't explain): such a row has no detail.
 */
export function rowConditions(
    parent: Pick<SpecResult, 'columns'>,
    row: SpecRow,
    spec: RowSpec = {},
): RowGroup[] | null {
    const groups: RowGroup[] = [];
    // The grouping columns come in the order of `groupBy`.
    const grouped = [...(spec.groupBy ?? [])];
    for (const column of parent.columns) {
        if (column.role === 'measure') {
            continue;
        }
        const value = row.values[column.name] ?? null;
        if (column.role === 'time') {
            const fields = timeFieldsOf(spec);
            if (!fields || !spec.time?.bucket || typeof value !== 'string') {
                return null;
            }
            groups.push({ time: fields, bucket: spec.time.bucket, value });
        } else if (column.role === 'segment') {
            const group = grouped.shift();
            const segment =
                group && 'segment' in group
                    ? specSegments(spec).find((x) => x.name === group.segment && x.name === column.name)
                    : undefined;
            if (!segment || typeof value !== 'string') {
                return null;
            }
            // Rules may share a label: the row stands for them all.
            const labels = [...segment.rules.map((r) => r.label), segment.other];
            const places = labels.flatMap((label, i) => (label === value ? [i] : []));
            if (!places.length) {
                return null;
            }
            groups.push({ segment, places });
        } else if (column.role === 'group' && column.field) {
            const group = grouped.shift();
            if (!group || !('field' in group) || group.field !== column.field) {
                return null;
            }
            groups.push({
                field: group.field,
                value,
                ...(group.bucket !== undefined ? { bucket: group.bucket } : {}),
                ...(group.each ? { each: true as const } : {}),
            });
        } else {
            return null;
        }
    }
    return groups.length ? groups : null;
}

/** The date fields the time bucket reads, in fallback order. */
const timeFieldsOf = (spec: Pick<QuerySpec, 'time'>): string[] | undefined =>
    !spec.time ? undefined : typeof spec.time.field === 'string' ? [spec.time.field] : spec.time.field.coalesce;

/**
 * Why a table's rows can't open to this detail query, from the two
 * resolved queries alone (a save checks these; the fields are checked
 * against the detail's table by `detailProbe`). Empty when they can.
 */
export function detailProblems(parent: QuerySpec, detail: QuerySpec): string[] {
    const problems: string[] = [];
    const groups = parent.groupBy ?? [];
    const timed = !!parent.time?.bucket;
    if (!parent.measures?.length && !timed && !parent.windows?.length) {
        problems.push('The table lists rows rather than figures, so a row has no detail to open: add a measure.');
    } else if (!groups.length && !timed) {
        problems.push('The table groups its rows by nothing, so a row has no detail to open: add a grouping.');
    }
    if (timed && parent.windows?.length) {
        problems.push(
            'Rows by time bucket in comparison windows are one row per window: the table can’t open a detail.',
        );
    }
    // A day, week or month is a stretch of days in the table's zone; a detail in another zone can't be narrowed to it.
    if (groups.length || timed) {
        const zone = (spec: QuerySpec) => (spec.timeZone && ianaTimeZone(spec.timeZone)) || 'UTC';
        if (zone(parent) !== zone(detail)) {
            problems.push('The detail reads days in another time zone than the table: give both the same zone.');
        }
    }
    return problems;
}

/**
 * The specs that read the detail's table as the table's rows are grouped,
 * so their check reports a group the detail can't narrow by: one over
 * the grouped fields and the time bucket (its one measure named so that
 * nothing it groups by can share it), and one filter per rule of each
 * grouped segment, as narrowing reads only those.
 */
export function detailProbes(parent: QuerySpec, detail: QuerySpec): QuerySpec[] {
    const zone = detail.timeZone ? { timeZone: detail.timeZone } : {};
    const fields = (parent.groupBy ?? []).filter((g) => 'field' in g);
    const probes: QuerySpec[] = [];
    if (fields.length || parent.time?.bucket) {
        const taken = new Set([...fields.map((g) => g.field), ...(timeFieldsOf(parent) ?? [])]);
        let measure = 'probe_rows';
        for (let n = 2; taken.has(measure); n++) {
            measure = `probe_rows_${n}`;
        }
        probes.push({
            source: detail.source,
            groupBy: fields,
            ...(parent.time?.bucket ? { time: parent.time } : {}),
            measures: [{ name: measure, op: 'count' }],
            ...zone,
        });
    }
    const grouped = new Set((parent.groupBy ?? []).flatMap((g) => ('segment' in g ? [g.segment] : [])));
    for (const segment of specSegments(parent).filter((x) => grouped.has(x.name))) {
        for (const rule of segment.rules) {
            probes.push({ source: detail.source, filter: rule.when, ...zone });
        }
    }
    return probes;
}

/** What a set of blocks needs: those blocks, the blocks they read figures or queries from, and the checks they show. */
export function needed(def: ReadDefinition, names: readonly string[]): { blocks: Set<string>; checks: Set<string> } {
    const blocks = new Set<string>();
    const checks = new Set<string>();
    const visit = (name: string) => {
        if (blocks.has(name) || !Object.hasOwn(def.blocks, name)) {
            return;
        }
        blocks.add(name);
        const refs: string[] = [];
        const walk = (node: unknown, key?: string) => {
            if (Array.isArray(node)) {
                if (key === 'checks' || key === 'gaps' || key === 'unverifiedWhen') {
                    node.forEach((c) => typeof c === 'string' && checks.add(c));
                    return;
                }
                node.forEach((item) => walk(item));
            } else if (node && typeof node === 'object') {
                for (const [k, v] of Object.entries(node)) {
                    if (k === 'check' && typeof v === 'string') {
                        checks.add(v);
                    } else if (k === 'block' && typeof v === 'string') {
                        refs.push(v);
                    } else if (k === 'measure' && typeof v === 'string' && v.includes('.')) {
                        refs.push(v.slice(0, v.indexOf('.')));
                    } else if (k === 'markdown' && typeof v === 'string') {
                        for (const ref of bindingRefs(v)) {
                            const [kind, first] = ref.split('.');
                            if (kind === 'tile' && first) {
                                refs.push(first);
                            } else if (kind === 'check' && first) {
                                checks.add(first);
                            }
                        }
                    } else {
                        walk(v, k);
                    }
                }
            }
        };
        walk(def.blocks[name]);
        refs.forEach(visit);
    };
    names.forEach(visit);
    return { blocks, checks };
}

/** A row `found` in `parent`, the answer of a block of `def`. */
interface FoundRow {
    def: ReadDefinition;
    values: ParamValues;
    ctx: ResolveContext;
    parent: Pick<SpecResult, 'columns' | 'timeZone'>;
    found: SpecRow;
}

/** What narrows `query` to a row that `table` groups; null when nothing can. */
function placeOf(
    { def, values, ctx, parent, found }: FoundRow,
    query: SourceQuery,
    table: SourceQuery,
): RowGroup[] | null {
    if (undatedTable(table)) {
        return null;
    }
    const resolved = resolveBlockQuery(def as DashboardDefinition, table, values, ctx);
    const groups = resolved.ok ? rowConditions(parent, found, resolved.spec) : null;
    // A day group is a day in the table's zone: a detail reading days in another can't be narrowed to it.
    const detail = resolveBlockQuery(def as DashboardDefinition, query, values, ctx);
    const zone = detail.ok ? (detail.spec.timeZone && ianaTimeZone(detail.spec.timeZone)) || 'UTC' : undefined;
    // A segment's rules may read dates as well.
    const days = parent.columns.some(
        (c) => c.role === 'segment' || ((c.role === 'group' || c.role === 'time') && c.kind === 'date'),
    );
    return days && zone !== undefined && zone !== parent.timeZone ? null : groups;
}

/** One row of a block over metrics, for what its figures are made of. */
export interface RowPlace {
    /** What narrows each of the plan's reads to it. */
    exact: RowGroup[][];
    /**
     * Those of the reads that have no such row, by their place, and whether theirs were cut short:
     * asked for it alone, a count would say 0 where the block says nothing.
     */
    absent: ReadonlyMap<number, { truncated: boolean }>;
    /** Of the reads that are levels, by their place: the figure it is made of, with the sample that is of, if it is one's. */
    levels: ReadonlyMap<number, ReadRow>;
    /** The days its figures are of, where its block has steps. */
    days?: ClosedRange;
    /** The answer it is in. */
    parent: SpecResult;
}

export class DashboardRuns {
    constructor(private ports: RunPorts) {}

    /**
     * One query as the viewer: each spec it runs as (`runSpecs`), merged.
     * `source` is the definition's name for the query's source.
     */
    async query(
        who: string | DataReader,
        def: ReadDefinition,
        query: SourceQuery,
        values: ParamValues,
        ctx: ResolveContext,
        how: RunHow,
        scope: {
            /** Only the rows of one group: a table row's detail. */
            exact?: RowGroup[];
            /** One figure over the whole window: a check's side, whatever bucket it names. */
            whole?: boolean;
            /** What the server says of a metric's measures. */
            figure?: FigureMeasures;
            /** Only a metric's first groups, or every one to choose from; a table's query has its own. */
            first?: FirstGroups | EveryGroup | FirstRows;
            /** Given the statement it runs. */
            onStatement?: (statement: RanStatement) => void;
        } = {},
        /** Told when the query waits in the engine's line. */
        onWait?: () => void,
    ): Promise<Answer> {
        const source = Object.hasOwn(def.sources, query.source) ? def.sources[query.source] : undefined;
        if (!source || typeof source !== 'object' || !('dataset' in source)) {
            return {
                status: 'error',
                code: DASHBOARD_RUN_CODES.sourceUnavailable,
                message: 'Plugin data sources aren’t available yet.',
            };
        }
        const resolved = resolveBlockQuery(def as DashboardDefinition, query, values, ctx);
        if (!resolved.ok) {
            return { status: 'error', code: DASHBOARD_RUN_CODES.specProblems, message: resolved.problems[0]?.message };
        }
        const spec = scope.whole ? wholeWindow(resolved.spec) : resolved.spec;
        const step = spec.time?.bucket;
        const today = todayIn((spec.timeZone && ianaTimeZone(spec.timeZone)) || 'UTC', how.at);
        // A row's detail has the row's days alone.
        if (step && spec.window && !scope.exact) {
            const refused = tooManyPoints(def, query.window, step, windowRange(spec.window, today));
            if (refused) {
                return refused;
            }
        }
        const { compare, limit } = resolved;
        const earlier = compare && comparedRange(spec.window!, compare, today);
        let steps: ReturnType<typeof comparedSteps> | undefined;
        try {
            steps = compare && step && comparedSteps(spec.window!, compare, step, today);
        } catch {
            return { status: 'error', code: DASHBOARD_RUN_CODES.tooManyBuckets };
        }
        // Compared rows are ordered once both dates' are together: each comes in its groups' own order.
        const { sort: _, ...unsorted } = spec;
        const asked = compare ? unsorted : spec;
        const specs = earlier
            ? [asked, { ...asked, window: { between: [earlier.from, earlier.to] as [string, string] } }]
            : runSpecs(asked);
        // What a row or a figure is made of is all its rows.
        const all = scope.exact || scope.whole || scope.onStatement;
        const first =
            scope.first ??
            (limit && !all
                ? firstOf(limit, (compare && windowRange(spec.window!, today)) ?? undefined, earlier ?? undefined)
                : undefined);
        const reads = specs.map((one): Read => async () => {
            try {
                const answer = await this.ports.specs.run(
                    who,
                    { spec: one, fresh: how.fresh },
                    'dashboard',
                    how.at,
                    scope.exact,
                    scope.figure,
                    how.signal,
                    { ...(onWait ? { onWait } : {}), ...(scope.onStatement ? { onStatement: scope.onStatement } : {}) },
                    first,
                );
                if ('ok' in answer) {
                    return {
                        status: 'error',
                        code: DASHBOARD_RUN_CODES.specProblems,
                        message: answer.problems[0]?.message,
                    };
                }
                return { status: 'ok', result: answer };
            } catch (error) {
                if (error instanceof DataError && (error.status === 404 || error.status === 403)) {
                    return { status: 'no_access', source: query.source };
                }
                if (error instanceof DataError) {
                    const code = blockErrorCode(error.code);
                    // A code the list doesn't have may carry the engine's own text (paths, SQL): never shown.
                    return code === DASHBOARD_RUN_CODES.queryFailed
                        ? { status: 'error', code }
                        : { status: 'error', code, message: error.message };
                }
                return { status: 'error', code: DASHBOARD_RUN_CODES.queryFailed };
            }
        });
        const answers =
            limit && reads.length > 1
                ? await ofOneState(
                      () => this.stateOf(who, def, [query.source]),
                      () => inTurn(reads),
                  )
                : await inTurn(reads);
        const refused = answers.find((answer) => answer.status !== 'ok');
        if (refused) {
            return refused;
        }
        const results = answers.flatMap((answer) => (answer.status === 'ok' ? [answer.result] : []));
        const [main, second] = results;
        if (
            compare &&
            results.some(({ truncated }) => truncated) &&
            cutBeforeSort(resolved.sort ?? [], placesOf(main!))
        ) {
            return { status: 'error', code: DASHBOARD_RUN_CODES.tooManyToSort };
        }
        const result = compare
            ? compareResults(
                  main!,
                  earlier && second ? { range: earlier, result: second } : null,
                  compare,
                  resolved.sort,
                  step && steps && { bucket: step, steps },
                  new Map(
                      specSegments(spec).map(({ name, rules, other }) => [name, [...rules.map((r) => r.label), other]]),
                  ),
                  !!limit,
              )
            : second
              ? mergeResults(main!, second, step)
              : main!;
        return { status: 'ok', result: step && isAutoStep(query) ? { ...result, step } : result };
    }

    /** The state of a source's data, as the reader reads it; one they can't read says so when it is read. */
    private versionOf(who: string | DataReader, def: ReadDefinition, name: string): string | undefined {
        const source = def.sources[name];
        try {
            return source && typeof source === 'object' && 'dataset' in source
                ? this.ports.specs.version?.(readerOf(who), String(source.dataset))
                : undefined;
        } catch (error) {
            if (error instanceof DataError) {
                return undefined;
            }
            throw error;
        }
    }
    private stateOf(who: string | DataReader, def: ReadDefinition, names: readonly string[]): string {
        return JSON.stringify([...new Set(names)].map((name) => this.versionOf(who, def, name) ?? ''));
    }

    /** What `ask` answers for one of a metric's reads, its total with which rows lack an amount. */
    private async withQuestions(
        who: string | DataReader,
        def: ReadDefinition,
        read: MetricRead,
        values: ParamValues,
        ctx: ResolveContext,
        at: number,
        ask: () => Promise<Answer>,
    ): Promise<Answer> {
        const version = () => this.versionOf(who, def, read.query.source);
        const before = read.amounts && version();
        const answer = await ask();
        const totals = answer.status === 'ok' ? answer.result.totals : undefined;
        if (answer.status !== 'ok' || !totals || !readFigure(read.metric, read.kind, read, totals).missing) {
            return answer;
        }
        const resolved = resolveBlockQuery(def as DashboardDefinition, read.query, values, ctx);
        if (!resolved.ok) {
            return answer;
        }
        const { spec } = resolved;
        const today = todayIn((spec.timeZone && ianaTimeZone(spec.timeZone)) || 'UTC', at);
        const state = before === version() ? before : undefined;
        const questions = missingQuestions(read, spec, { today, me: readerOf(who).userId, state });
        // Only of an answer they got: whoever may not read the table has none, nor its name.
        const of = 'table' in spec.source ? { table: spec.source.table } : {};
        return { ...answer, result: { ...answer.result, questions, ...of } as ReadResult };
    }

    /**
     * The blocks' answers and the checks' results. `only`: these blocks
     * and what they need (`needed`); everything when absent. A block that
     * shares another's query (`{ block }`) gets the same answer, run once.
     */
    async run(
        who: string | DataReader,
        def: ReadDefinition,
        values: ParamValues,
        ctx: ResolveContext,
        options: RunHow & {
            only?: readonly string[];
            /** How the blocks over metrics run (`MetricReading.runs`). */
            metrics?: MetricRuns | undefined;
        },
    ): Promise<{ blocks: Record<string, BlockAnswer>; checks: DashboardCheckResult[] }> {
        return this.within(options, (how) => this.runAll(who, def, values, ctx, how));
    }

    /**
     * Everything a query over metrics reads (`readsOf`): each from its table, or a
     * level's past from its samples. `opened`: for a table's row alone, which narrows
     * each read by `exact`. No sample is of some of a level's rows; and in a row of
     * certain dates (`onDates`) a level is empty today too: what it is now isn't of them.
     */
    private reading(
        who: string | DataReader,
        def: ReadDefinition,
        plan: MetricRun,
        values: ParamValues,
        ctx: ResolveContext,
        run: RunHow,
        opened?: {
            earlier: Earlier | undefined;
            ranges: readonly ClosedRange[];
            exact: ReadonlyArray<RowGroup[]>;
            onDates: boolean;
        },
    ): { reads: Read[]; earlier: Earlier | undefined; choices: () => LevelBlock['choices'] } {
        const how = clockOf(plan, run);
        const dates = datesOf(def, plan, values, ctx);
        const earlier = opened ? opened.earlier : earlierOf(plan, dates, how.at);
        const limit = opened ? undefined : plan.limit;
        // Chosen from the same nights as are shown.
        const levels = this.ports.levels && (limit ? keptOnce(this.ports.levels) : this.ports.levels);
        const drawn = !!dates && dayOver(how, dates.timeZone, ctx.workspaceTimeZone);
        const onlyPast = opened?.onDates || drawn;
        const past = dates && levels ? levelBlock(plan, dates, ctx.workspaceTimeZone, how.at, onlyPast) : undefined;
        // For a row of certain dates its level wasn't shown then either.
        const block = past && { ...past, drawn: drawn && !opened?.onDates };
        const asked = opened && plan.dated ? { ...plan, dated: { ...plan.dated, filtered: true as const } } : plan;
        const own = plan.reads.length;
        const range = dates && windowRange(dates.window, todayIn(dates.timeZone, how.at));
        /** Each read, of all its groups or of `first`; `past`: what is asked of its levels' past. */
        const readsWith = (of: MetricPlan, first?: FirstGroups | EveryGroup, past = block) =>
            readsOf(of, earlier, opened?.ranges).map(({ query, scope }, i): Read => {
                const read = plan.reads[i % own]!;
                const exact = opened?.exact[i];
                const few = first && 'rows' in first ? first : undefined;
                // With values that aren't choices alone, and no row for them, there is nothing to choose or to show.
                const none = few?.chosen && !few.chosen.groups.length ? few.chosen : undefined;
                const now: Read = async (free) => {
                    const ask = () =>
                        this.query(
                            ...([who, def, query, values, ctx, how] as const),
                            { ...scope, ...(exact ? { exact } : {}), ...(first && !none ? { first } : {}) },
                            free,
                        );
                    // Of a block's own figures: neither of what they are compared with, nor of an opened row's.
                    const answer =
                        opened || i >= own
                            ? await ask()
                            : await this.withQuestions(who, def, read, values, ctx, how.at, ask);
                    return none && answer.status === 'ok'
                        ? { ...answer, result: withoutGroups(answer.result, none.of) }
                        : answer;
                };
                if (!plan.dated || read.kind !== 'balance') {
                    return now;
                }
                if (!dates) {
                    return async () => ({ status: 'error', code: DASHBOARD_RUN_CODES.specProblems });
                }
                const range = i < own ? undefined : (opened?.ranges[i - own] ?? earlier!.range);
                if (!past) {
                    return now;
                }
                const one = { read, use: plan.uses[i % own]! };
                return async (free) => {
                    const live = onlyPast ? undefined : () => now(free);
                    const answer = await readLevel(levels!, who, asked, one, past, range, live);
                    return few && answer.status === 'ok' && plan.splits.length === 1
                        ? {
                              ...answer,
                              result: firstOfLevel(answer.result, plan.splits[0]!, few, togetherOf(read)),
                          }
                        : answer;
                };
            });
        const choices = () => block?.choices;
        if (!limit) {
            return { reads: readsWith(plan), earlier, choices };
        }
        // The database ranks by a figure of one read; by one made of several, or beside others, that is done here.
        // A balance as it is now is read without dates, whatever its block's are.
        const over = plan.dated ? undefined : (range ?? undefined);
        const first = own === 1 && !block ? firstOf(limit, over, earlier?.range) : undefined;
        const reads = readsWith(plan, first);
        if (first && reads.length < 2) {
            return { reads, earlier, choices };
        }
        /** The block's rows by step, of every group; or why not. What isn't read for them has none. */
        const stepRows = async (one: (read: Read, next: () => void) => Promise<Answer>) => {
            const needed = readsBySteps(plan, plan.compare);
            const asked = readsWith(plan, { most: RANKED_GROUPS_MAX });
            const found = await pooled(
                asked.filter((_, i) => needed[i % own]),
                one,
            );
            const refused = refusalOf(found) ?? (found.some(isCut) ? TOO_MANY_TO_SORT : undefined);
            if (refused) {
                return refused;
            }
            const like = found.find((answer) => answer.status === 'ok')!;
            const { absent: _, groupsOf: _of, total: _total, ...empty }: ReadResult = like.result;
            const none: Answer = { ...like, result: { ...empty, rows: [], totals: null, subtotals: {} } };
            const merged = mergedAnswer(
                { ...plan, sort: [] },
                asked.map((_, i) => (needed[i % own] ? found.shift()! : none)),
                earlier,
                block?.choices,
            );
            return merged.status === 'ok' ? merged.result.rows : merged;
        };
        const read = async (free?: () => void): Promise<Answer[]> => {
            if (first) {
                return inTurn(reads, free);
            }
            // One that waits lets the next of these start, and the next block.
            const both = (one: Read, next: () => void) =>
                one(() => {
                    next();
                    free?.();
                });
            const every = everyGroup(plan);
            // Over all its dates together; without steps that is what the block asks already.
            const whole = block && plan.bucket ? withoutSteps(block) : block;
            const all = await pooled(readsWith(every, { most: RANKED_GROUPS_MAX }, whole), both);
            const steps = block && plan.bucket && plan.splits.length === 1 ? await stepRows(both) : [];
            if (!Array.isArray(steps)) {
                return [steps];
            }
            const chosen = chooseGroups(every, all, earlier, limit, whole?.choices, steps);
            if (Array.isArray(chosen)) {
                return chosen;
            }
            // With no more groups than it shows, and no steps, what was read to choose from is the answer.
            return chosen === 'all' && !plan.bucket
                ? all
                : pooled(readsWith(plan, chosen === 'all' ? undefined : chosen), both);
        };
        const sources = plan.reads.map(({ query }) => query.source);
        let together: Promise<Answer[]> | undefined;
        const joined = reads.map((_, i): Read => async (free) => {
            together ??= ofOneState(
                () => this.stateOf(who, def, sources),
                () => read(free),
            );
            const answers = await together;
            return answers[i] ?? answers.at(-1)!;
        });
        return { reads: joined, earlier, choices };
    }

    /**
     * Of a plan's reads, by their place, the levels whose figure over all their block
     * shows is a past one: no query of their table can work that out again. `days`: over
     * those alone, a step's.
     */
    pastLevels(
        who: string | DataReader,
        def: ReadDefinition,
        plan: MetricRun,
        values: ParamValues,
        ctx: ResolveContext,
        how: Pick<RunHow, 'at' | 'now'>,
        days?: ClosedRange,
    ): ReadonlyMap<number, Read> {
        const { bucket: _, compare: _c, ...rest } = plan;
        const whole = { ...rest, splits: [] };
        const { levels } = this.ports;
        const all = plan.dated && datesOf(def, plan, values, ctx);
        const dates = all && days ? { ...all, window: { between: [days.from, days.to] as [string, string] } } : all;
        const over = !!dates && dayOver(how, dates.timeZone, ctx.workspaceTimeZone);
        const past = dates && levels ? levelBlock(whole, dates, ctx.workspaceTimeZone, how.at, over) : undefined;
        const block = past && { ...past, drawn: over };
        return new Map(
            plan.reads.flatMap((read, i): Array<[number, Read]> => {
                const of = { read, use: plan.uses[i]! };
                // Its dates don't have today in them: its table isn't asked.
                return block && read.kind === 'balance'
                    ? [[i, () => readLevel(levels!, who, whole, of, block, undefined, undefined)]]
                    : [];
            }),
        );
    }

    /** Does `work` in `RUN_MS`, or in `ms`: past it, its queries answer that the engine is busy, or `why`. */
    async within<How extends RunHow, T>(
        how: How,
        work: (how: How) => Promise<T>,
        ms = Math.max(RUN_MS, this.ports.specs.readLimitMs?.() ?? 0),
        why = engineBusy,
    ): Promise<T> {
        const late = new AbortController();
        const timer = setTimeout(() => late.abort(why()), ms);
        const signal = how.signal ? AbortSignal.any([how.signal, late.signal]) : late.signal;
        try {
            return await work({ ...how, signal });
        } finally {
            clearTimeout(timer);
        }
    }

    private async runAll(
        who: string | DataReader,
        def: ReadDefinition,
        values: ParamValues,
        ctx: ResolveContext,
        options: RunHow & { only?: readonly string[]; metrics?: MetricRuns | undefined },
    ): Promise<{ blocks: Record<string, BlockAnswer>; checks: DashboardCheckResult[] }> {
        const want = options.only
            ? needed(def, options.only)
            : { blocks: new Set(Object.keys(def.blocks)), checks: new Set((def.checks ?? []).map((c) => c.name)) };
        const runs = new Map<string, { query: SourceQuery; for: string[] }>();
        for (const name of want.blocks) {
            const source = blockSource(def as DashboardDefinition, name);
            if (source) {
                const entry = runs.get(source.block) ?? { query: source.query, for: [] };
                entry.for.push(name);
                runs.set(source.block, entry);
            }
        }
        const checks = (def.checks ?? []).filter((c) => want.checks.has(c.name));
        const sides = checks.flatMap((check) => checkSideNames(check).map((side) => ({ check, side })));
        // A block's queries: its own, or one per table its metrics read. All go to the runner alike, so a block
        // over many metrics waits its turn like any other, and one that fails leaves the others' answers alone.
        const queries = [...runs].map(([name, r]) => {
            const metric = options.metrics?.get(name);
            const plan = metric && 'reads' in metric ? metric : undefined;
            const reading = plan && this.reading(who, def, plan, values, ctx, options);
            const reads: Read[] =
                reading?.reads ??
                (metric ? [] : [(free) => this.query(who, def, r.query, values, ctx, options, {}, free)]);
            return {
                for: r.for,
                reads,
                plan,
                reading,
                notRun: plan ? undefined : (metric as NotRun | undefined),
            };
        });
        const read = queries.flatMap(({ reads }) => reads);
        const jobs = [
            ...read,
            ...sides.map(
                ({ check, side }) =>
                    (free: () => void) =>
                        this.query(who, def, checkQuery(check, side), values, ctx, options, { whole: true }, free),
            ),
        ];
        const answers = await pooled(jobs, (job, free) => job(free));

        const blocks: Record<string, BlockAnswer> = {};
        let next = 0;
        const merged = queries.map(({ reads, plan, reading, notRun }) => {
            const mine = answers.slice(next, (next += reads.length));
            return notRun ?? (plan ? mergedAnswer(plan, mine, reading?.earlier, reading?.choices()) : mine[0]!);
        });
        const told = await this.withNewest(
            merged.map((answer, i) => ({ answer, plan: queries[i]!.plan })),
            (query, free) => this.query(who, def, query, values, ctx, options, {}, free),
        );
        for (const [i, { for: names, notRun }] of queries.entries()) {
            const answer = told[i]!;
            for (const name of names) {
                blocks[name] = notRun ? answer : untold(answer, def.blocks[name]?.title);
            }
        }
        const sideAnswers = answers.slice(read.length);
        const results = checks.map((check) => {
            const mine = sides.flatMap((s, i) =>
                s.check === check ? [{ side: s.side, answer: sideAnswers[i]! }] : [],
            );
            return this.checkResult(check, mine, options.at);
        });
        return { blocks, checks: results };
    }

    /**
     * The answers, and in those with figures that have no rows in their dates, the day of the newest
     * row before (`SpecResult.newest`). Read as the person asking; one that can't be read isn't told of.
     * Each question is asked once, and at most `NEWEST_READS` of them, since they count toward the person's queries.
     */
    private async withNewest(
        asked: ReadonlyArray<{ answer: Answer; plan: MetricPlan | undefined }>,
        ask: (query: SourceQuery, free: () => void) => Promise<Answer>,
    ): Promise<Answer[]> {
        const jobs = asked.flatMap(({ answer, plan }, i) =>
            answer.status === 'ok' && plan
                ? readsWithout(plan, answer.result).flatMap((read) => {
                      const query = newestRowQuery(plan.reads[read]!, answer.result.window!.to);
                      return query ? [{ i, read, query, key: canonicalJson(query) }] : [];
                  })
                : [],
        );
        if (!jobs.length) {
            return asked.map(({ answer }) => answer);
        }
        const questions = [...new Map(jobs.map(({ key, query }) => [key, query])).entries()].slice(0, NEWEST_READS);
        const answers = await pooled(questions, ([, query], free) => ask(query, free));
        const days = new Map(questions.map(([key], n) => [key, answers[n]!]));
        return asked.map(({ answer, plan }, i) => {
            if (answer.status !== 'ok' || !plan) {
                return answer;
            }
            const found = new Map(
                jobs.flatMap((job) => {
                    const answered = job.i === i ? days.get(job.key) : undefined;
                    const day =
                        answered?.status === 'ok' && !answered.result.truncated
                            ? newestDay(answered.result)
                            : undefined;
                    return day === undefined ? [] : [[job.read, day] as const];
                }),
            );
            const newest = newestOf(plan, answer.result, found);
            return Object.keys(newest).length ? { ...answer, result: { ...answer.result, newest } } : answer;
        });
    }

    private checkResult(
        check: DashboardCheck,
        sides: Array<{ side: CheckSideName; answer: Answer }>,
        at: number,
    ): DashboardCheckResult {
        const figures: CheckFigures = {};
        let reason: string | undefined;
        let reasonCode: DashboardCheckResult['reasonCode'];
        let format: ReturnType<typeof columnOf> | undefined;
        let whole: ReturnType<typeof columnOf> | undefined;
        const figure = (result: SpecResult, name: string): number | null => {
            const value = result.rows[0]?.values[name] ?? result.totals?.[name] ?? null;
            return typeof value === 'number' ? value : null;
        };
        // A whole number past 2^53 comes as its digits; a share needs no more than a double of it.
        const amount = (result: SpecResult, name: string): number | null => {
            const value = result.rows[0]?.values[name];
            return typeof value === 'string' && /^-?\d+$/.test(value) ? Number(value) : figure(result, name);
        };
        const why = refusalOf(sides.map(({ answer }) => answer));
        // Neither the figure of a side they do read: beside its check it says something of the other.
        if (sides.some(({ answer }) => answer.status === 'no_access')) {
            return evaluateCheck(check, {}, at, {
                reason: 'The data this check reads is no longer available, or you don’t have access to it.',
                reasonCode: 'no_access',
                // For clients from before, whose words need a name: the check's own, never the source's.
                reasonParams: { source: check.label },
            });
        }
        for (const { side, answer } of sides) {
            if (answer.status !== 'ok') {
                if (answer === why) {
                    if (answer.status === 'error' && answer.code === DASHBOARD_RUN_CODES.sourceUnavailable) {
                        reason = 'Plugin data sources aren’t available yet.';
                        reasonCode = 'source_unavailable';
                    } else if (answer.status === 'error' && answer.code === DASHBOARD_RUN_CODES.rateLimited) {
                        reason = 'Too many queries just now. Wait a minute, then try again.';
                        reasonCode = 'rate_limited';
                    } else if (answer.status === 'error' && answer.code === DASHBOARD_RUN_CODES.analyticsBusy) {
                        reason = 'Too much is being asked for right now. Try again in a moment.';
                        reasonCode = 'busy';
                    } else {
                        reason = 'Its query didn’t run.';
                        reasonCode = 'query_failed';
                    }
                }
                figures[side === 'fresh' ? 'newest' : side === 'count' || side === 'share' ? 'unmatched' : side] = null;
                continue;
            }
            if (side === 'fresh') {
                const newest = answer.result.rows[0]?.values.newest;
                figures.newest = typeof newest === 'string' || typeof newest === 'number' ? newest : null;
                figures.timeZone = answer.result.timeZone;
            } else if (side === 'count' || side === 'share') {
                figures.rows = figure(answer.result, 'rows');
                figures.unmatched = figure(answer.result, 'unmatched');
                if (side === 'share') {
                    for (const name of ['whole', 'part', 'lowest', 'highest'] as const) {
                        figures[name] = amount(answer.result, name);
                    }
                    whole = columnOf(answer.result, 'whole');
                }
            } else {
                figures[side] = figure(answer.result, 'value');
                format ??= columnOf(answer.result, 'value');
            }
        }
        return evaluateCheck(check, figures, at, {
            ...(reason ? { reason } : {}),
            ...(reasonCode ? { reasonCode } : {}),
            ...(format ? { format } : {}),
            ...(whole ? { whole } : {}),
        });
    }

    /**
     * The rows one of a metric's reads makes its figure of (`RowsBehind`):
     * read as the block's figure is, by the same query's dates, filter and
     * settings, as the person asking, in one read. `exact`: only those of one
     * place in the block. `lacking`: only those without an amount for one of these; what
     * else is asked is decided over all of them. A figure's total is never these rows added up.
     */
    async rowsBehind(
        who: string | DataReader,
        def: ReadDefinition,
        read: MetricRead,
        values: ParamValues,
        ctx: ResolveContext,
        how: RunHow,
        {
            exact,
            ...of
        }: BehindAsked & { exact?: RowGroup[] | undefined; lacking?: readonly string[] | undefined } = {},
    ): Promise<{ status: 'ok'; result: RowsBehind } | NotRun> {
        const {
            groupBy: _,
            totals: _totals,
            time,
            ...query
        } = read.query as SourceQuery & { time?: { field: unknown } };
        const answer = await this.within(how, (within) =>
            this.query(who, def, { ...query, ...(time ? { time: { field: time.field } } : {}) }, values, ctx, within, {
                ...(exact ? { exact } : {}),
                figure: behindFigure(read.value, ROWS_BEHIND_LIMIT, of),
            }),
        );
        return answer.status === 'ok' ? { status: 'ok', result: rowsBehind(answer.result) } : answer;
    }

    /**
     * The row of a block over metrics with the key `row` (`tableRowKey`), found in
     * the block's own answer. `no_place` when nothing narrows its reads to it, as for
     * several values taken together.
     */
    async place(
        who: string | DataReader,
        def: ReadDefinition,
        plan: MetricRun,
        { row, label }: { row: string; label: string },
        values: ParamValues,
        ctx: ResolveContext,
        how: RunHow,
    ): Promise<{ status: 'ok'; place: RowPlace } | NotRun | 'row_not_found' | 'no_place'> {
        const { reads, earlier, choices } = this.reading(who, def, plan, values, ctx, how);
        const answers = await Promise.all(reads.map((read) => read()));
        const answer = mergedAnswer(plan, answers, earlier, choices());
        if (answer.status !== 'ok') {
            return answer;
        }
        const parent = answer.result;
        const found =
            parent.rows.find((one) => tableRowKey(parent, one, label) === row) ??
            this.unrecordedRow(def, plan, { row, label }, parent, answers, values, ctx, how);
        if (!found) {
            return 'row_not_found';
        }
        const exact = plan.reads.map(({ query, kind }) => {
            // A level has no date: what it is now is narrowed by the rest alone.
            const columns = parent.columns.filter(({ role }) => kind !== 'balance' || role !== 'time');
            return columns.some(({ role }) => role !== 'measure')
                ? placeOf({ def, values, ctx, parent: { ...parent, columns }, found }, query, query)
                : [];
        });
        if (found.other || !exact.every((place) => place !== null)) {
            return 'no_place';
        }
        const step = parent.columns.find(({ role }) => role === 'time');
        const start = step && found.values[step.name];
        const { bucket } = plan;
        const days =
            typeof start === 'string' && bucket
                ? overlap({ from: start, to: bucketEnd(start, bucket) }, parent.window ?? null)
                : null;
        const places = parent.columns.filter(({ role }) => role !== 'measure');
        const absent = new Map<number, { truncated: boolean }>();
        const levels = new Map<number, ReadRow>();
        plan.reads.forEach((read, i) => {
            const own = answers[i]!;
            if (own.status === 'ok') {
                const result: ReadResult = own.result;
                const { columns, rows, truncated } = result;
                // Each read names its step after its own date.
                const names = places.map(({ name, role }) =>
                    role === 'time' ? columns.find((column) => column.role === 'time')?.name : name,
                );
                // The values that aren't choices, together, are as empty as the rows without one.
                const same = rows.find(
                    (one) =>
                        !one.other &&
                        places.every(
                            ({ name }, at) => (one.values[names[at] ?? ''] ?? null) === (found.values[name] ?? null),
                        ),
                );
                if (!same) {
                    absent.set(i, { truncated });
                }
                if (read.kind === 'balance') {
                    const at = typeof start === 'string' ? start : '';
                    const shown = same ?? result.absent?.get(at);
                    const sample =
                        shown?.sample ??
                        (shown?.note && 'notSampled' in shown.note ? undefined : result.groupsOf?.get(at));
                    const figure = shown?.figure ?? readFigure(read.metric, read.kind, read, shown?.values, truncated);
                    levels.set(i, { values: {}, ...shown, figure, ...(sample ? { sample } : {}) });
                }
            }
        });
        return { status: 'ok', place: { exact, absent, levels, ...(days ? { days } : {}), parent } };
    }

    /**
     * The row with the key `row` that was on the screen when its levels were today's, and that nothing
     * names now that the day is over: no record has its groups, which is what is said of it.
     */
    private unrecordedRow(
        def: ReadDefinition,
        plan: MetricRun,
        { row, label }: { row: string; label: string },
        parent: SpecResult,
        answers: readonly Answer[],
        values: ParamValues,
        ctx: ResolveContext,
        how: RunHow,
    ): SpecRow | undefined {
        const dates = datesOf(def, plan, values, ctx);
        if (!dates || !dayOver(how, dates.timeZone, ctx.workspaceTimeZone)) {
            return undefined;
        }
        let cells: unknown;
        try {
            cells = JSON.parse(row);
        } catch {
            return undefined;
        }
        const places = parent.columns.filter(({ role }) => role !== 'measure');
        if (
            !Array.isArray(cells) ||
            cells.length !== places.length ||
            cells.some((cell) => cell && typeof cell === 'object')
        ) {
            return undefined;
        }
        const found: SpecRow = {
            values: Object.fromEntries(places.map(({ name }, i) => [name, cells[i] as SpecCell])),
        };
        const step = places.findIndex(({ role }) => role === 'time');
        const at = step < 0 ? '' : String(cells[step]);
        const unrecorded = answers.some(
            (answer) => answer.status === 'ok' && !!(answer.result as ReadResult).absent?.has(at),
        );
        return unrecorded && tableRowKey(parent, found, label) === row ? found : undefined;
    }

    /**
     * A table row's detail: the block's own query (to find the row by its
     * key, `tableRowKey`), then its detail query narrowed to the row's
     * groups. `row_not_found` when no row of the block has that key,
     * `no_detail` when the row has no one field per group to narrow by.
     */
    async detail(
        who: string | DataReader,
        def: ReadDefinition,
        block: OpenedTable,
        row: string,
        values: ParamValues,
        ctx: ResolveContext,
        how: RunHow,
    ): Promise<BlockAnswer | 'row_not_found' | 'no_detail'> {
        return this.within(how, (within) => this.rowDetail(who, def, block, row, values, ctx, within));
    }

    private async rowDetail(
        who: string | DataReader,
        def: ReadDefinition,
        block: OpenedTable,
        row: string,
        values: ParamValues,
        ctx: ResolveContext,
        how: RunHow,
    ): Promise<BlockAnswer | 'row_not_found' | 'no_detail'> {
        const { plan } = block.table;
        const table = plan && this.reading(who, def, plan, values, ctx, how);
        const before = table?.earlier;
        const answers = plan ? await Promise.all(table!.reads.map((read) => read())) : [];
        const parent = plan
            ? mergedAnswer(plan, answers, before, table!.choices())
            : await this.query(who, def, block.table.query, values, ctx, how);
        if (parent.status !== 'ok') {
            return parent;
        }
        const asked = { row, label: block.label };
        const found =
            parent.result.rows.find((r) => tableRowKey(parent.result, r, block.label) === row) ??
            (plan && this.unrecordedRow(def, plan, asked, parent.result, answers, values, ctx, how));
        if (!found) {
            return 'row_not_found';
        }
        if (found.other) {
            // Several values together: no one value narrows to them.
            return 'no_detail';
        }
        const shown = plan ? tableOf(plan) : block.table.query;
        const placeIn = (query: SourceQuery, table: SourceQuery) =>
            placeOf({ def, values, ctx, parent: parent.result, found }, query, table);
        const opened = block.detail.plan;
        if (!opened) {
            const { query } = block.detail;
            // A table of levels alone has no date of its own: its steps are of the one the detail counts on.
            const place = placeIn(query, undatedTable(shown) ? tableFor(shown, query) : shown);
            if (!place) {
                return 'no_detail';
            }
            const answer = await this.query(who, def, query, values, ctx, how, {
                exact: place,
                first: { listed: DETAIL_ROWS },
            });
            const resolved = resolveBlockQuery(def as DashboardDefinition, query, values, ctx);
            const spec: RowSpec = resolved.ok ? resolved.spec : {};
            const days = daysOf(place, timeFieldsOf(spec));
            return answer.status === 'ok' && spec.time?.bucket && days
                ? { status: 'ok', result: stepsWithin(answer.result, spec.time.bucket, days) }
                : answer;
        }
        const onDates = !!opened.dated && parent.result.columns.some(({ role }) => role === 'time');
        const placed = opened.reads.map(({ query, kind }) =>
            onDates && kind === 'balance' ? undefined : placeIn(query, tableFor(shown, query)),
        );
        // A level isn't read for a row of certain dates: its place is only what the others' dates are compared by.
        const places = placed.map((place) => (place === undefined ? (placed.find((one) => one) ?? []) : place));
        if (!places.every((place) => place !== null)) {
            return 'no_detail';
        }
        const compared = earlierOf(opened, datesOf(def, opened, values, ctx), how.at);
        const then = compared
            ? places.map((place, i) =>
                  earlierPlace(place, timeFieldsOf(opened.reads[i]!.query as RowSpec) ?? [], compared, before),
              )
            : [];
        // Without its dates for every read, the row has nothing to compare with.
        const beside = then.every((place) => place !== null) ? then : [];
        const ranges = beside.map(({ range }) => range);
        const same = ranges.every((range) => isDeepStrictEqual(range, ranges[0]));
        const earlier = compared && ranges.length ? { ...compared, ...(same ? { range: ranges[0]! } : {}) } : undefined;
        const exact = [...places, ...beside.map((place) => place.exact)];
        const detail = this.reading(who, def, opened, values, ctx, how, { earlier, ranges, exact, onDates });
        const own = await Promise.all(detail.reads.map((read) => read()));
        const answer = mergedAnswer(opened, own, earlier, detail.choices());
        const step = parent.result.columns.find(({ role }) => role === 'time');
        const start = step && found.values[step.name];
        const grouped = resolveBlockQuery(def as DashboardDefinition, shown, values, ctx);
        const bucket = grouped.ok ? grouped.spec.time?.bucket : undefined;
        // Placed by a date field, the row is certain days only for what counts on that date: one of them that counts on another has figures in any period.
        const byField = places.flatMap((place, i) => {
            const time = timeFieldsOf(opened.reads[i]!.query as RowSpec);
            return time ? [daysOf(place, time)] : [];
        });
        const days =
            typeof start === 'string' && bucket
                ? { from: start, to: bucketEnd(start, bucket) }
                : byField.every((one) => one !== undefined)
                  ? byField[0]
                  : undefined;
        return answer.status === 'ok' && opened.bucket && days
            ? { status: 'ok', result: stepsWithin(answer.result, opened.bucket, days) }
            : answer;
    }
}
