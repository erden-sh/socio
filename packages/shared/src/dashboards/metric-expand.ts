/**
 * A dashboard that names metrics (`./metric-refs.ts`) as one that doesn't: the
 * definition every client already reads, and beside it, for the server alone,
 * how to run what a plain definition can't say.
 *
 * - `definition` has each metric's table among its sources and its words where
 *   the author left a label out. A metric query becomes one with the block's own
 *   dates, splits and filter and the answer's columns, which nobody runs:
 *   clients never run queries, and the server runs the plan.
 * - A `MetricPlan` is what a metric query runs as: one read per metric that
 *   reads a table, then `mergeMetricResults` (`./metric-merge.ts`).
 *
 * A block over a metric that wasn't found still expands, with its title and no
 * figures, so the rest of the dashboard shows.
 */
import {
    QUERY_SPEC_LIMITS,
    SPEC_NAME,
    type BaseMeasure,
    type DateBucket,
    type MeasureExpr,
    type QueryMeasure,
    type QuerySort,
} from '../dataset-query/spec.js';
import { canonicalJson, exprMeasures, type MetricKind } from '../metrics/definition.js';
import { metricQuery, zeroFilledMeasures } from '../metrics/query.js';
import type { MetricUnit, ResolvedPart } from '../metrics/units.js';

import type { DashboardDefinition, DashboardSource } from './definition.js';
import {
    isMetricQuery,
    METRIC_TIME_COLUMN,
    metricFilter,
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
    /** The figure as its measures make it. */
    value: MeasureExpr;
    /** Measures of the query that count the rows its sums add up: with any, an empty figure isn't known; with none, there was nothing. */
    rows: string[];
    /** `rows` counts everything the query reads, not only what the sums add up (`rowCounts`). */
    coarse?: true;
}

/** A figure the block shows: a read's, or one read's over another's. The numbers are places in `reads`. */
export type MetricFigure = { metric: string; unit: MetricUnit } & (
    | { read: number }
    | { numerator: number; denominator: number }
);

export interface MetricPlan {
    reads: MetricRead[];
    figures: MetricFigure[];
    /** The fields the answer is split by; `bucket`, its steps. */
    splits: string[];
    bucket?: DateBucket;
    sort: QuerySort[];
    compare?: MetricComparison;
}

/** The columns of a plan's answer, which a block's own columns must be among. */
export const planColumns = ({ figures, splits, bucket, compare }: MetricPlan): string[] => [
    ...splits,
    ...(bucket ? [METRIC_TIME_COLUMN] : []),
    ...figures.flatMap(({ metric }) => (compare ? [metric, `${metric}:${compare}`] : [metric])),
];

/** Why there is no plan: the metrics that weren't found. */
export interface MetricsMissing {
    missing: string[];
}

export interface ExpandedDashboard {
    definition: DashboardDefinition;
    /** By block: its own query's plan, and its detail's. A block without metrics has neither. */
    plans: Map<string, { query?: MetricPlan | MetricsMissing; detail?: MetricPlan | MetricsMissing }>;
    /** A problem's place in the expanded definition, or in a read put at its query's place, as its place in what the author wrote. */
    authorPath: (path: string) => string;
}

/** Adds the metrics' tables to a dashboard's sources, each once: under the author's name for the same table, else one they haven't used. */
function sourceNames(sources: Record<string, DashboardSource>) {
    const names = new Map(Object.entries(sources).map(([name, source]) => [canonicalJson(source), name]));
    return (source: DashboardSource): string => {
        const key = canonicalJson(source);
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

/** The conditions and values of every filter in `parts`, as a query's limits count them. */
function filterCost(parts: unknown): { conditions: number; values: number } {
    let [conditions, values] = [0, 0];
    const walk = (node: unknown) => {
        if (!node || typeof node !== 'object') {
            return;
        }
        if ('field' in node && 'op' in node && !('name' in node)) {
            const value = 'value' in node ? node.value : undefined;
            conditions += 1;
            // A parameter holds two dates at most.
            values += Array.isArray(value) ? 2 * value.length : 2;
        } else {
            Object.values(node).forEach(walk);
        }
    };
    walk(parts);
    return { conditions, values };
}

/**
 * Counts of the rows behind a figure's sums, since a sum over none is empty as
 * one over rows without amounts is. Where counting each sum's own rows would
 * take the query past its limits, one count of all it reads: with some, an
 * empty figure is then taken for unknown, never for 0.
 */
function rowCounts(
    measures: readonly QueryMeasure[],
    value: MeasureExpr,
    taken: ReadonlySet<string>,
    filters: unknown,
) {
    const used = new Set(exprMeasures(value).map(({ name }) => name));
    const nameOf = (n: number) => {
        let name = `rows_${n}`;
        while (taken.has(name)) {
            name += '_';
        }
        return name;
    };
    const counts = new Map<string, BaseMeasure>();
    for (const m of measures) {
        if ('op' in m && used.has(m.name) && m.op !== 'count' && m.op !== 'count_distinct') {
            const of = { ...(m.where ? { where: m.where } : {}), ...(m.verified ? { verified: m.verified } : {}) };
            const key = canonicalJson(of);
            counts.set(key, counts.get(key) ?? { name: nameOf(counts.size + 1), op: 'count', ...of });
        }
    }
    const each = [...counts.values()];
    const { conditions, values } = filterCost([measures, each, filters]);
    const fits =
        measures.length + each.length <= QUERY_SPEC_LIMITS.measures &&
        conditions <= QUERY_SPEC_LIMITS.specConditions &&
        values <= QUERY_SPEC_LIMITS.specValues;
    return fits
        ? { counts: each }
        : { counts: [{ name: nameOf(1), op: 'count' } satisfies BaseMeasure], coarse: true as const };
}

/** A metric's own query with what the block chose. */
function readOf(
    { definition, version }: ResolvedPart,
    { window, bucket, groupBy = [], filter }: MetricQueryForm,
    nameSource: (source: DashboardSource) => string,
): MetricRead {
    const { source, time, measures = [] } = metricQuery(definition);
    const kept = metricFilter(definition, filter).filter;
    const value = definition.value!;
    const { counts, coarse } = rowCounts(measures, value, new Set([...measures.map((m) => m.name), ...groupBy]), [
        kept,
        source.verified,
    ]);
    return {
        metric: definition.metric,
        version,
        kind: definition.kind as MetricRead['kind'],
        query: {
            source: nameSource(source),
            measures: [...measures, ...counts],
            // A level has no date, so in a ratio over one the dates are the other part's alone.
            ...(time ? { time: { ...time, ...(bucket ? { bucket } : {}) } } : {}),
            ...(time && window !== undefined ? { window } : {}),
            ...(kept ? { filter: kept } : {}),
            ...(groupBy.length ? { groupBy: groupBy.map((field) => ({ field })) } : {}),
            // The database's own, never the rows added up: a ratio and a distinct count don't add up.
            totals: true,
        },
        zeroFilled: zeroFilledMeasures(definition),
        value,
        rows: counts.map(({ name }) => name),
        ...(coarse ? { coarse } : {}),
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
    const { groupBy: splits = [], bucket, sort = [], compare } = query;
    return { reads, figures, splits, sort, ...(bucket ? { bucket } : {}), ...(compare ? { compare } : {}) };
}

/**
 * A figure of a stand-in. No table has a column of this name (`:`), so a client that
 * saved the expanded definition as its own is refused, never given a count under the metric's name.
 */
const standIn = (name: string): BaseMeasure => ({ name, op: 'sum', field: `${name}:figure` });

/** The query clients get: what the block chose and the answer's columns, whatever it runs as. */
function shownQuery({ window, filter }: MetricQueryForm, plan: MetricPlan | MetricsMissing): SourceQuery {
    if ('missing' in plan) {
        return { source: plan.missing[0]!, measures: plan.missing.map(standIn) };
    }
    const { reads, figures, splits, bucket } = plan;
    return {
        source: reads[0]!.query.source,
        measures: figures.map(({ metric }) => standIn(metric)),
        ...(window === undefined ? {} : { window, time: { field: METRIC_TIME_COLUMN, ...(bucket ? { bucket } : {}) } }),
        ...(splits.length ? { groupBy: splits.map((field) => ({ field })) } : {}),
        ...(filter ? { filter } : {}),
    };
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
            ...('query' in block && isMetricQuery(block.query) && plan?.query
                ? { query: shownQuery(block.query, plan.query) }
                : {}),
            ...('detail' in block && block.detail && isMetricQuery(block.detail.query) && plan?.detail
                ? { detail: { ...block.detail, query: shownQuery(block.detail.query, plan.detail) } }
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
