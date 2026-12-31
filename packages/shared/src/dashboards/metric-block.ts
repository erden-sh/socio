/**
 * A block over one metric, added to a dashboard: the one way it is written,
 * for a person who picks a metric on the page and for the recipe agents
 * follow, so both end up with the same block.
 *
 * - `metricChoices` says how a metric may be shown: its figure, that beside the
 *   period before, over time, or split by one of its own dimensions.
 * - `addMetricBlock` is the dashboard with that block in a new last row. The
 *   block follows the dashboard's date range, and gives a dashboard without
 *   one its range; the blocks already there keep their dates.
 *
 * What it writes is what a save takes now. `datesOf` and `stepFor` are the two
 * places that change once saves take more: dates on a level, and `auto` steps.
 */
import { todayIn, windowRange } from '../dataset-query/dates.js';
import { GROUPABLE_KINDS, type FieldKind } from '../dataset-query/kinds.js';
import type { DateBucket, QueryWindow } from '../dataset-query/spec.js';
import type { MetricKind } from '../metrics/definition.js';

import { DASHBOARD_LIMITS, DASHBOARDS_SCHEMA, unreadableDefinition, type DashboardDefinition } from './definition.js';
import {
    addsUp,
    endsToday,
    METRIC_REF_LIMITS,
    METRIC_TIME_COLUMN,
    readsOf,
    sharedDimensions,
    type DashboardMetric,
    type MetricDashboard,
} from './metric-refs.js';
import { RANGE_PARAM, rangeParam, type RangeParam } from './range.js';
import { AUTO_STEP, autoStep } from './steps.js';

/** The dates a block over a metric may have: any, only ones that end today, or none. */
export type MetricDates = 'any' | 'to_today' | 'none';
/** A field a metric may be split by, and what people call it. */
export interface MetricSplit {
    field: string;
    label: string;
}
/** How a metric may be shown on a dashboard. */
export interface MetricChoices {
    metric: string;
    version: number;
    kind: MetricKind;
    label: string;
    dates: MetricDates;
    /** Whether it may be shown over time, and beside the period before: a level's past isn't known. */
    overTime: boolean;
    /** Whether its groups add up to the whole, so that each has a share of it. */
    addsUp: boolean;
    splits: MetricSplit[];
}
/** What was chosen: one figure, that beside the period before, its steps over time, or a field to split it by. */
export type MetricShow = 'figure' | 'compared' | 'time' | { split: string };

/** The dates a range starts at on a dashboard that had none. */
export const FIRST_RANGE = { last_n: { count: 90, unit: 'day' } } as const satisfies QueryWindow;

/** Kinds a query can group by, but where nearly every row would be a group of its own. */
const NOT_A_SPLIT: readonly FieldKind[] = ['number', 'currency', 'percent', 'date', 'datetime', 'id'];

/** A level is known only as it is now, and so is what divides by one. */
function datesOf(metric: DashboardMetric): MetricDates {
    const levels = readsOf(metric).map(({ kind }) => kind === 'balance');
    return levels.every(Boolean) ? 'none' : levels.some(Boolean) ? 'to_today' : 'any';
}

/** The step of a block over time, by the dates it opens on. */
const stepFor = (window: QueryWindow, today: string): DateBucket | typeof AUTO_STEP =>
    autoStep(windowRange(window, today));

/** `fieldOf`: what a field of the metric's tables holds and is called; nothing for one that isn't there. */
export function metricChoices(
    metric: DashboardMetric,
    fieldOf: (field: string) => { kind: FieldKind; label?: string } | undefined,
): MetricChoices {
    const { definition, version } = metric;
    const dates = datesOf(metric);
    // A block's columns stand side by side, so a split can't have the name of another of them.
    const taken = [definition.metric, METRIC_TIME_COLUMN];
    return {
        metric: definition.metric,
        version,
        kind: definition.kind,
        label: definition.label,
        dates,
        overTime: dates === 'any',
        addsUp: addsUp(metric),
        splits: sharedDimensions([metric]).flatMap((field) => {
            const found = taken.includes(field) ? undefined : fieldOf(field);
            return found && GROUPABLE_KINDS.includes(found.kind) && !NOT_A_SPLIT.includes(found.kind)
                ? [{ field, label: found.label ?? field }]
                : [];
        }),
    };
}

/** The words a block needs beside its metric's own, in the language of who adds it. */
export interface MetricBlockWords {
    /** The date range's name, for a dashboard that gets one. */
    range: string;
    /** The time axis of a chart. */
    time: string;
    /** The column that says what part of the whole a row is. */
    share: string;
    /** The title of a figure over time; `auto` when the step follows the dates. */
    overTime(metric: string, step: DateBucket | typeof AUTO_STEP): string;
    /** The title of a figure split by a field. */
    splitBy(metric: string, field: string): string;
}

/** A dashboard as its author wrote it, with metrics or without: what a save takes. */
export type WrittenDashboard = Omit<DashboardDefinition, 'blocks'> & {
    blocks: Record<string, unknown>;
    metrics?: MetricDashboard['metrics'];
};

export type AddedBlock =
    /** Written, not checked: ask the server whether a save takes it (`addMetricBlock`). */
    | {
          ok: true;
          definition: WrittenDashboard & Pick<MetricDashboard, 'metrics'>;
          /** The new block's name. */
          block: string;
          /** The date range the dashboard got with it, when it had none. */
          newRange?: QueryWindow;
      }
    /** The dashboard holds no more blocks, no more metrics, or no more text, whatever its metrics are made of. */
    | { ok: false; full: 'blocks' | 'metrics' | 'size' };

/** The version of a metric a dashboard uses already: a dashboard has one of each, so another block uses it too. */
export const versionOn = (def: Pick<WrittenDashboard, 'metrics'>, metric: string): number | undefined =>
    def.metrics && Object.hasOwn(def.metrics, metric) ? def.metrics[metric]!.version : undefined;

/** The dates a new block that may have any follows: the dashboard's range, one it gets, or its own where it can't get one. */
function followed(def: WrittenDashboard, label: string) {
    const params = def.parameters ?? [];
    const range = rangeParam(def);
    if (range) {
        return { opensOn: range.default, window: { $param: RANGE_PARAM } };
    }
    if (params.length >= DASHBOARD_LIMITS.parameters || params.some(({ name }) => name === RANGE_PARAM)) {
        return { opensOn: FIRST_RANGE, window: FIRST_RANGE };
    }
    const added: RangeParam = { name: RANGE_PARAM, label, kind: 'window', default: FIRST_RANGE, remember: 'url' };
    return { opensOn: FIRST_RANGE, window: { $param: RANGE_PARAM }, parameters: [...params, added] };
}

/** A name no block has: the metric's, or that with a number. */
function freeName(blocks: Readonly<Record<string, unknown>>, metric: string): string {
    const base = metric.slice(0, 58);
    let name = base;
    for (let n = 2; Object.hasOwn(blocks, name); n++) {
        name = `${base}_${n}`;
    }
    return name;
}

const titled = (text: string) => [...text].slice(0, DASHBOARD_LIMITS.title).join('');

/**
 * `def` with a block over `metric` in a new last row. `metric`: at the version
 * the dashboard uses already, when it does (`versionOn`). `at`: the zone its
 * days are in, and the time now.
 *
 * `ok` means written, never that a save will take it. A definition names its
 * metrics, not what they are made of, so two limits can't be known here: how many
 * tables the dashboard reads (`sources_max`) and its size with its metrics
 * written out (`dashboard_too_large`). The server knows both: whoever offers to
 * add the block asks `POST /dashboards/validate` about this definition first, and
 * a save checks them again before it stores anything. `full` is only what is
 * certain from the definition alone.
 */
export function addMetricBlock(
    def: WrittenDashboard,
    metric: MetricChoices,
    show: MetricShow,
    words: MetricBlockWords,
    at: { timeZone: string; now?: number },
): AddedBlock {
    const { metric: name, label, kind, dates } = metric;
    const pinned = versionOn(def, name);
    if (Object.keys(def.blocks).length >= DASHBOARD_LIMITS.blocks) {
        return { ok: false, full: 'blocks' };
    }
    if (pinned === undefined && Object.keys(def.metrics ?? {}).length >= METRIC_REF_LIMITS.metrics) {
        return { ok: false, full: 'metrics' };
    }
    const range = dates === 'any' ? followed(def, words.range) : undefined;
    const opensOn = rangeParam(def)?.default;
    // Beside a range it can't follow, it opens on the same dates where they end today.
    const toToday = opensOn !== undefined && endsToday(opensOn) ? opensOn : FIRST_RANGE;
    const window = range?.window ?? (dates === 'to_today' ? toToday : undefined);
    const query = { metric: name, ...(window === undefined ? {} : { window }) };
    const written = () => {
        if (show === 'time' && range) {
            const step = stepFor(range.opensOn, todayIn(at.timeZone, at.now));
            return {
                // Bars are amounts counted in each step; a level and a ratio run on from one to the next.
                type: kind === 'flow' || kind === 'distinct' ? 'bar' : 'line',
                title: titled(words.overTime(label, step)),
                query: { ...query, bucket: step },
                xLabel: words.time,
                ...(step === AUTO_STEP ? {} : { bucket: step }),
                series: [{ column: name }],
            };
        }
        if (typeof show === 'object') {
            const by = metric.splits.find(({ field }) => field === show.split)?.label ?? show.split;
            return {
                type: 'table',
                title: titled(words.splitBy(label, by)),
                query: { ...query, groupBy: [show.split], sort: [{ field: name, dir: 'desc' }] },
                label: { column: show.split, label: titled(by) },
                columns: [
                    { column: name },
                    ...(metric.addsUp ? [{ column: name, label: words.share, show: 'share' }] : []),
                ],
            };
        }
        if (show === 'compared' && range) {
            return {
                type: 'tiles',
                title: titled(label),
                query: { ...query, compare: 'previous' },
                tiles: [{ measure: name, comparison: `${name}:previous`, showPrevious: true }],
            };
        }
        return { type: 'tiles', title: titled(label), query, tiles: [{ measure: name }] };
    };
    const block = freeName(def.blocks, name);
    const definition = {
        ...def,
        ...(range?.parameters ? { parameters: range.parameters } : {}),
        metrics: { ...def.metrics, [name]: { version: pinned ?? metric.version } },
        layout: { ...def.layout, rows: [...def.layout.rows, { blocks: [block] }] },
        blocks: { ...def.blocks, [block]: written() },
    };
    if (unreadableDefinition(definition)) {
        return { ok: false, full: 'size' };
    }
    return { ok: true, block, ...(range?.parameters ? { newRange: range.opensOn } : {}), definition };
}

/** The block of `metricAlone`. */
export const ALONE_BLOCK = 'figure';

/**
 * A dashboard of nothing but the metric's figure, never saved: a metric's own page explains its figure as a
 * dashboard would, over the dates a new dashboard starts at, or as of now for one that has no dates.
 */
export function metricAlone(metric: DashboardMetric): MetricDashboard {
    const { metric: name, label } = metric.definition;
    const query = { metric: name, ...(datesOf(metric) === 'none' ? {} : { window: FIRST_RANGE }) };
    return {
        schema: DASHBOARDS_SCHEMA,
        title: titled(label),
        sources: {},
        metrics: { [name]: { version: metric.version } },
        layout: { rows: [{ blocks: [ALONE_BLOCK] }] },
        blocks: { [ALONE_BLOCK]: { type: 'tiles', title: titled(label), query, tiles: [{ measure: name }] } },
    };
}

/** A dashboard of one of its blocks over a metric, to run before it is added: nothing else is read for it. */
export function onlyBlock(def: WrittenDashboard, block: string, metric: string): WrittenDashboard {
    const range = rangeParam(def);
    return {
        schema: def.schema,
        title: def.title,
        ...(def.timeZone === undefined ? {} : { timeZone: def.timeZone }),
        sources: {},
        ...(range ? { parameters: [range] } : {}),
        layout: { rows: [{ blocks: [block] }] },
        blocks: { [block]: def.blocks[block] },
        metrics: { [metric]: def.metrics![metric]! },
    };
}
