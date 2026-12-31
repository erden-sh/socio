/**
 * A dashboard that names metrics, as its readers get it: the plain dashboard
 * every client draws (`expandMetricDashboard`), and beside it, for who has
 * metrics, what each one is. The words are the metric's own, so whoever may
 * open the dashboard gets them; the figures are for who reads the data.
 */
import {
    DASHBOARD_RUN_CODES,
    type BlockAnswer,
    type DashboardMetricInfo,
    type DashboardMetricsInfo,
    type DashboardRunCode,
} from '@socio/shared/dashboards/api';
import type { DashboardDefinition } from '@socio/shared/dashboards/definition';
import {
    expandMetricDashboard,
    type ExpandedDashboard,
    type MetricPlan,
    type MetricRead,
    type MetricsMissing,
} from '@socio/shared/dashboards/metric-expand';
import {
    isMetricQuery,
    metricDashboard,
    metricQueries,
    metricsOf,
    queryMetrics,
    type DashboardMetric,
    type MetricDashboard,
    type MetricQueryForm,
} from '@socio/shared/dashboards/metric-refs';
import type { ResolvedPart } from '@socio/shared/metrics/units';

import type { DataReader } from '../dataspace/contract.js';
import type { MetricUse, UsedMetric } from '../metrics/contract.js';

import type { StoredDashboard } from './domain/repositories.js';
import { quiet } from './locked.js';
import { savedMetrics, type DashboardMetrics } from './metric-saves.js';

/** Why a query over metrics doesn't run. */
export type NotRun = Exclude<BlockAnswer, { status: 'ok' }>;
/** A plan, and the version each of its reads is of, in their order: a level's past is kept by it. */
export type MetricRun = MetricPlan & { uses: MetricUse[] };
export type MetricRuns = ReadonlyMap<string, MetricRun | NotRun>;

export interface MetricReading {
    expanded: ExpandedDashboard;
    /** What its author wrote, without how the blocks over data the reader can't read narrow and split it. */
    told: MetricDashboard;
    /** Those blocks, as `LockedForm.locked` names them. */
    locked: string[];
    /** `told` to draw, without the tables of those metrics. */
    drawn: DashboardDefinition;
    info: DashboardMetricsInfo;
    /** How each query over metrics runs, or why it doesn't: by its block, and `<block>.detail` for a table's detail. */
    runs: MetricRuns;
    /** Each metric found, by its name. */
    used: ReadonlyMap<string, UsedMetric>;
}

function infoOf({ standing, metric, parts, archived, reads, unitChanged }: UsedMetric): DashboardMetricInfo {
    const words = ({ definition: { label, meaning } }: { definition: { label: string; meaning: string } }) => ({
        label,
        meaning,
    });
    // What it divides is how it is worked out.
    const divided = reads && metric.parts ? [metric.parts.numerator, metric.parts.denominator] : [];
    return {
        version: standing.version,
        ...words(metric),
        ...(reads ? { unit: metric.unit } : {}),
        ownerUserId: standing.ownerUserId,
        reads,
        ...(reads && archived ? { archived } : {}),
        ...(unitChanged ? { unitChanged } : {}),
        ...(divided.length
            ? {
                  parts: divided.map((part, i) => ({
                      metric: part.definition.metric,
                      version: part.version,
                      ...words(part),
                      ownerUserId: parts[i]!.ownerUserId,
                  })),
              }
            : {}),
    };
}

/** A metric without what its definition says of the data: which table it reads, and whether more of it is better. */
function unnamed({ metric }: UsedMetric): DashboardMetric {
    const hide = <T extends ResolvedPart>(part: T): T => {
        const { better: _, ...definition } = part.definition;
        return { ...part, definition: { ...definition, source: HIDDEN_TABLE } };
    };
    const { parts } = metric;
    return {
        ...hide(metric),
        ...(parts ? { parts: { numerator: hide(parts.numerator), denominator: hide(parts.denominator) } } : {}),
    };
}
/** One for all of them, so a dashboard never has more tables than it does. */
const HIDDEN_TABLE = { dataset: 'hidden', table: 'hidden' };

/** Where a block says a column by its name: of its table, its chart's axis, its query's order. */
const COLUMN_KEYS = new Set(['column', 'field', 'x']);

/** `value` with the columns in `names` called something else, wherever it says a column. */
function renamed(value: unknown, names: ReadonlyMap<string, string>): unknown {
    if (Array.isArray(value)) {
        return value.map((item) => renamed(item, names));
    }
    if (typeof value !== 'object' || value === null) {
        return value;
    }
    return Object.fromEntries(
        Object.entries(value).map(([key, inner]) => [
            key,
            COLUMN_KEYS.has(key) && typeof inner === 'string' ? (names.get(inner) ?? inner) : renamed(inner, names),
        ]),
    );
}

/** What the columns a query is split by are called for who can't read its data. */
const splitNames = ({ groupBy = [] }: MetricQueryForm) => new Map(groupBy.map((field, i) => [field, `split_${i + 1}`]));

/** A block, or a row's detail, without its own query's filter, and with the columns `of` is split by unnamed. */
function unsplit<T extends { query: unknown }>(shown: T, of: MetricQueryForm): T {
    const names = splitNames(of);
    if (!isMetricQuery(shown.query)) {
        return renamed(shown, names) as T;
    }
    const { filter: _, groupBy, ...query } = shown.query;
    const rest = renamed({ ...shown, query }, names) as T;
    return { ...rest, query: { ...(rest.query as object), ...(groupBy ? { groupBy: [...names.values()] } : {}) } };
}

/**
 * `def` for who can't read the data of the metrics in `unread`: the columns and
 * the values their blocks narrow by say something of it. A block none of whose
 * figures they get needs neither to be drawn.
 */
function veiled(def: MetricDashboard, unread: ReadonlySet<string>): { told: MetricDashboard; locked: string[] } {
    const locked: string[] = [];
    /** The query over such metrics that a block's figures are from, its own or another block's. */
    const hidden = (query: unknown): MetricQueryForm | undefined => {
        const other = (query as { block?: unknown } | null)?.block;
        const from = typeof other === 'string' ? (def.blocks[other] as { query?: unknown } | undefined)?.query : query;
        return isMetricQuery(from) && queryMetrics(from).some((name) => unread.has(name)) ? from : undefined;
    };
    const blocks = Object.entries(def.blocks).map(([name, block]) => {
        if (!('query' in block)) {
            return [name, block];
        }
        const { detail, ...own } = block as typeof block & { detail?: { query: unknown } };
        const from = hidden(own.query);
        const inside = detail && hidden(detail.query);
        if (from || inside) {
            locked.push(from ? name : `${name}.detail`);
        }
        return [
            name,
            {
                ...(from ? unsplit(own, from) : own),
                ...(detail ? { detail: inside ? unsplit(detail, inside) : detail } : {}),
            },
        ];
    });
    const told = quiet(
        Object.fromEntries(blocks),
        (name) => locked.includes(name),
        (figure) => figure,
    );
    return { told: { ...def, blocks: told as MetricDashboard['blocks'] }, locked };
}

const failed = (code: DashboardRunCode, message?: string): NotRun => ({
    status: 'error',
    code,
    ...(message ? { message } : {}),
});

/** A block whose metric isn't there any more, for who can change the dashboard. */
const gone = () => failed(DASHBOARD_RUN_CODES.figureGone, 'The metric this block shows is gone.');
/** A metric that isn't there or can't be read, for anyone else: the same answer, which doesn't say which it is. */
export const outOfReach = ([name]: readonly string[]): NotRun => ({ status: 'no_access', source: name! });

/**
 * `d`, which `reader` may open, with its metrics filled in; undefined for a form
 * this server can't read. `without`: what answers a block without some of its metrics.
 */
export async function readMetrics(
    { used }: Pick<DashboardMetrics, 'used'>,
    reader: DataReader,
    d: Pick<StoredDashboard, 'definition' | 'metrics'>,
    without: (missing: readonly string[]) => NotRun = gone,
): Promise<MetricReading | undefined> {
    const form = metricDashboard.safeParse(d.definition);
    if (!form.success) {
        return undefined;
    }
    const def = form.data;
    const saved = savedMetrics(d);
    const uses = await used(reader, saved, 'dashboard', 'told');
    const found = saved.flatMap(({ metric }, i) => (uses[i] ? [[metric, uses[i]] as const] : []));
    const metrics = new Map(found);
    const shown = Object.keys(def.blocks).map((name): [string, string[]] => {
        const own = metricQueries({ [name]: def.blocks[name] }).flatMap(({ query }) => queryMetrics(query));
        return [name, [...new Set([...metricsOf(def, name), ...own])]];
    });
    const inDetail = shown.flatMap(([block, names]) => {
        const own = metricsOf(def, block);
        const only = names.filter((name) => !own.includes(name));
        return only.length ? [[block, only] as const] : [];
    });
    // For who may open it, as the words of its other metrics are: nobody can tell one that is gone by its name.
    const lost = new Map(saved.flatMap(({ metric, lostLabel }) => (lostLabel ? [[metric, lostLabel] as const] : [])));
    const expanded = expandMetricDashboard(def, new Map(found.map(([name, { metric }]) => [name, metric])), lost);
    /**
     * What answers a query is settled for all its metrics at once: half of
     * them beside an empty other half would read as none of it.
     */
    const runOf = (names: readonly string[], plan: MetricPlan | MetricsMissing) => {
        // The first it names that is gone or can't be read: which of the two isn't told by which one is named.
        const beyond = without === outOfReach ? names.filter((name) => !metrics.get(name)?.reads) : [];
        if (beyond.length) {
            return outOfReach(beyond);
        }
        if ('missing' in plan) {
            return without(plan.missing);
        }
        const uses = names.map((name) => metrics.get(name)!);
        if (!uses.every((use) => use.reads)) {
            // As any block over a table they can't read, but by the metric's name: which table it is isn't said.
            return {
                status: 'no_access' as const,
                source: uses.find((use) => !use.reads)!.metric.definition.label,
            };
        }
        if (uses.some((use) => use.unread)) {
            return failed(DASHBOARD_RUN_CODES.queryFailed);
        }
        if (uses.some((use) => use.unitChanged)) {
            return failed(
                DASHBOARD_RUN_CODES.figureChanged,
                'What this block’s amounts are in has changed, so they aren’t shown until their owner confirms it.',
            );
        }
        const standings = uses.flatMap(({ standing, parts }) => [standing, ...parts]);
        const useOf = ({ metric, version }: MetricRead) =>
            standings.find((one) => one.metric === metric && one.version === version)!;
        return { ...plan, uses: plan.reads.map(useOf) };
    };
    const runs = metricQueries(def.blocks).map(({ block, path, query }) => {
        const detail = path.includes('detail', 2);
        const plan = expanded.plans.get(block)![detail ? 'detail' : 'query']!;
        return [detail ? `${block}.detail` : block, runOf(queryMetrics(query), plan)] as const;
    });
    const unread = new Set(found.flatMap(([name, use]) => (use.reads ? [] : [name])));
    const { told, locked } = unread.size ? veiled(def, unread) : { told: def, locked: [] };
    const unnamedOnes = () => new Map(found.map(([name, use]) => [name, use.reads ? use.metric : unnamed(use)]));
    return {
        expanded,
        told,
        locked,
        drawn: unread.size ? expandMetricDashboard(told, unnamedOnes(), lost).definition : expanded.definition,
        runs: new Map(runs),
        used: metrics,
        info: {
            names: Object.fromEntries(
                saved.map(({ metric, version }) => {
                    const is = metrics.get(metric);
                    return [metric, is ? infoOf(is) : { version, gone: true as const }];
                }),
            ),
            blocks: Object.fromEntries(shown.filter(([, names]) => names.length)),
            ...(inDetail.length ? { details: Object.fromEntries(inDetail) } : {}),
        },
    };
}
