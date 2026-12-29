/**
 * A dashboard that names metrics (`./metric-refs.ts`) as one that doesn't: the
 * definition every client already reads, and beside it, for the server alone,
 * how to run what a plain definition can't say.
 *
 * - `definition` has each metric's table among its sources and its words where
 *   the author left a label out. A query over one metric is that metric's own.
 *   One over a ratio, or over several metrics, takes more than one query, so
 *   there the block holds a query of the right shape that nobody runs: clients
 *   never run queries, and the server runs the plan.
 * - A `MetricPlan` is what a metric query runs as: one read per metric that
 *   reads a table, then `mergeMetricResults` (`./metric-merge.ts`).
 *
 * A block over a metric that wasn't found still expands, with its title and no
 * figures, so the rest of the dashboard shows.
 */
import { SPEC_NAME, type FilterNode, type QuerySort } from '../dataset-query/spec.js';
import type { MetricDefinition, MetricKind } from '../metrics/definition.js';
import { metricQuery, zeroFilledMeasures } from '../metrics/query.js';
import type { MetricUnit, ResolvedPart } from '../metrics/units.js';

import type { DashboardDefinition, DashboardSource } from './definition.js';
import {
    metricQueries,
    metricsOf,
    queryMetrics,
    type DashboardMetric,
    type MetricComparison,
    type MetricDashboard,
    type MetricQueryForm,
} from './metric-refs.js';
import type { SourceQuery } from './resolve.js';

/** One query of a plan: a metric that reads a table, at one version. */
export interface MetricRead {
    /** Its figure's column in the answer: the metric's name. */
    metric: string;
    version: number;
    kind: Exclude<MetricKind, 'ratio'>;
    /** Over a source of the expanded definition; its window and filter may hold parameters. */
    query: SourceQuery;
    /** What the runner is given beside the query (`zeroFilledMeasures`). */
    zeroFilled: string[];
}

/** A figure the block shows: a read's, or one read's over another's. The numbers are places in `reads`. */
export type MetricFigure = { metric: string; unit: MetricUnit } & (
    | { read: number }
    | { numerator: number; denominator: number }
);

export interface MetricPlan {
    reads: MetricRead[];
    figures: MetricFigure[];
    sort: QuerySort[];
    compare?: MetricComparison;
}
/** Why there is no plan: the metrics that weren't found. */
export interface MetricsMissing {
    missing: string[];
}

export interface ExpandedDashboard {
    definition: DashboardDefinition;
    /** By block: its own query's plan, and its detail's. A block without metrics has neither. */
    plans: Map<string, { query?: MetricPlan | MetricsMissing; detail?: MetricPlan | MetricsMissing }>;
    /** A problem's place in the expanded definition as its place in what the author wrote. */
    authorPath: (path: string) => string;
}

/** The metric's own filter and the block's, both of which hold. Side by side, so they nest no deeper than either. */
function bothFilters(own: FilterNode | undefined, block: FilterNode | undefined): FilterNode | undefined {
    if (!own || !block) {
        return own ?? block;
    }
    const all = (node: FilterNode) => ('all' in node ? node.all : [node]);
    return { all: [...all(own), ...all(block)] };
}

/** Adds the metrics' tables to a dashboard's sources, each once, under names the author hasn't used. */
function sourceNames(sources: Record<string, DashboardSource>) {
    const names = new Map<string, string>();
    return (source: DashboardSource): string => {
        const key = JSON.stringify(source);
        let name = names.get(key);
        if (name === undefined) {
            // The table's name: a person who can't read it is told which source that is.
            const table = 'table' in source ? source.table : source.source;
            const safe = table.replace(/[^A-Za-z0-9_]/g, '_').slice(0, 55);
            const base = SPEC_NAME.test(safe) && !(safe in Object.prototype) ? safe : `data_${safe}`;
            name = base;
            for (let n = 2; Object.hasOwn(sources, name); n++) {
                name = `${base}_${n}`;
            }
            names.set(key, name);
            sources[name] = source;
        }
        return name;
    };
}

/** A metric's own query with what the block chose. */
function readOf(
    { definition, version }: ResolvedPart,
    { window, bucket, groupBy, filter }: MetricQueryForm,
    nameSource: (source: DashboardSource) => string,
): MetricRead {
    const { source, time, filter: own, measures } = metricQuery(definition as MetricDefinition);
    const kept = bothFilters(own, filter);
    return {
        metric: definition.metric,
        version,
        kind: definition.kind as MetricRead['kind'],
        query: {
            source: nameSource(source),
            measures,
            // A level has no date, so in a ratio over one the dates are the other part's alone.
            ...(time ? { time: { ...time, ...(bucket ? { bucket } : {}) } } : {}),
            ...(time && window !== undefined ? { window } : {}),
            ...(kept ? { filter: kept } : {}),
            ...(groupBy ? { groupBy: groupBy.map((field) => ({ field })) } : {}),
            // The database's own, never the rows added up: a ratio and a distinct count don't add up.
            totals: true,
        },
        zeroFilled: zeroFilledMeasures(definition),
    };
}

function planOf(
    query: MetricQueryForm,
    metrics: ReadonlyMap<string, DashboardMetric>,
    nameSource: (source: DashboardSource) => string,
): MetricPlan | MetricsMissing {
    const names = queryMetrics(query);
    const missing = names.filter((name) => !metrics.has(name));
    if (missing.length) {
        return { missing };
    }
    const reads: MetricRead[] = [];
    /** A metric's place in `reads`: the same version is read once, however many figures use it. */
    const place = (part: ResolvedPart) => {
        const { metric } = part.definition;
        const at = reads.findIndex((read) => read.metric === metric && read.version === part.version);
        return at < 0 ? reads.push(readOf(part, query, nameSource)) - 1 : at;
    };
    const figures = names.map((metric): MetricFigure => {
        const found = metrics.get(metric)!;
        const { unit, parts } = found;
        return parts
            ? { metric, unit, numerator: place(parts.numerator), denominator: place(parts.denominator) }
            : { metric, unit, read: place(found) };
    });
    return { reads, figures, sort: query.sort ?? [], ...(query.compare ? { compare: query.compare } : {}) };
}

/** The query a block shows clients: the one that runs, or for more than one read, a stand-in with the same columns. */
function shownQuery(plan: MetricPlan | MetricsMissing): SourceQuery {
    if ('missing' in plan) {
        return { source: plan.missing[0]! };
    }
    const { query } = plan.reads[0]!;
    return plan.reads.length === 1
        ? query
        : { ...query, measures: plan.figures.map(({ metric }) => ({ name: metric, op: 'count' })) };
}

/**
 * `def` with its metrics filled in. `metrics` has each name's metric at the
 * version to show, which needn't be the one `def` pins: another version
 * expands to the same blocks, dates and filters.
 */
export function expandMetricDashboard(
    def: MetricDashboard,
    metrics: ReadonlyMap<string, DashboardMetric>,
): ExpandedDashboard {
    const sources = { ...def.sources };
    const nameSource = sourceNames(sources);
    const plans: ExpandedDashboard['plans'] = new Map();
    const queries = metricQueries(def.blocks);
    for (const { block, path, query } of queries) {
        const part = path.includes('detail', 2) ? 'detail' : 'query';
        plans.set(block, { ...plans.get(block), [part]: planOf(query, metrics, nameSource) });
    }

    const blocks = Object.entries(def.blocks).map(([name, block]) => {
        const own = new Set(metricsOf(def, name));
        /** A figure's words: the author's, else its metric's. */
        const worded = <T extends { label?: string | undefined; better?: string | undefined }>(
            shown: T,
            of: string,
        ) => {
            const metric = own.has(of) ? metrics.get(of)?.definition : undefined;
            const better = shown.better ?? metric?.better;
            return { ...shown, label: shown.label ?? metric?.label ?? of, ...(better ? { better } : {}) };
        };
        const plan = plans.get(name);
        const shown = {
            ...block,
            ...(plan?.query ? { query: shownQuery(plan.query) } : {}),
            ...('detail' in block && block.detail && plan?.detail
                ? { detail: { ...block.detail, query: shownQuery(plan.detail) } }
                : {}),
        };
        switch (shown.type) {
            case 'tiles':
                return [name, { ...shown, tiles: shown.tiles.map((tile) => worded(tile, tile.measure)) }];
            case 'table':
                return [name, { ...shown, columns: shown.columns.map((column) => worded(column, column.column)) }];
            case 'bar':
            case 'line': {
                const { comparedBecause: _, ...chart } = shown;
                const series = shown.series.map((s) => ({ ...s, label: worded(s, s.column).label }));
                return [name, { ...chart, series }];
            }
            default:
                return [name, shown];
        }
    });
    const { metrics: _, ...rest } = def;
    return {
        definition: { ...rest, sources, blocks: Object.fromEntries(blocks) } as DashboardDefinition,
        plans,
        authorPath: authorPaths(def, queries),
    };
}

/** What a block writes in a metric query; everything else in the expanded one is the metric's. */
const WRITTEN = /^\.(window|groupBy\[\d+\])/;

function authorPaths(def: MetricDashboard, queries: ReturnType<typeof metricQueries>) {
    return (path: string): string => {
        for (const { path: parts, query } of queries) {
            // Block names are letters, digits and `_`, so the path is its parts, dotted.
            const at = `$.${parts.join('.')}`;
            if (path === at || path.startsWith(`${at}.`)) {
                const inside = path.slice(at.length);
                // The metric's exclusions stand beside the block's filter: which condition it was can't be told.
                const written =
                    WRITTEN.exec(inside)?.[0] ?? (inside.startsWith('.filter') && query.filter ? '.filter' : '');
                return `${at}${written || (query.metrics ? '.metrics' : '.metric')}`;
            }
        }
        const source = /^\$\.sources\.([A-Za-z0-9_]+)/.exec(path)?.[1];
        return source !== undefined && !Object.hasOwn(def.sources, source) ? '$.metrics' : path;
    };
}
