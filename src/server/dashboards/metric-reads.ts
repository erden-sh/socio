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
    metricDashboard,
    metricQueries,
    metricsOf,
    queryMetrics,
    type DashboardMetric,
} from '@socio/shared/dashboards/metric-refs';
import type { ResolvedPart } from '@socio/shared/metrics/units';

import type { DataReader } from '../dataspace/contract.js';
import type { MetricUse, UsedMetric } from '../metrics/contract.js';

import type { StoredDashboard } from './domain/repositories.js';
import { savedMetrics, type DashboardMetrics } from './metric-saves.js';

/** Why a query over metrics doesn't run. */
export type NotRun = Exclude<BlockAnswer, { status: 'ok' }>;
/** A plan, and the version each of its reads is of, in their order: a level's past is kept by it. */
export type MetricRun = MetricPlan & { uses: MetricUse[] };
export type MetricRuns = ReadonlyMap<string, MetricRun | NotRun>;

export interface MetricReading {
    expanded: ExpandedDashboard;
    /** The same to draw, without the tables of the metrics whose data the reader can't read. */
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
    const divided = metric.parts ? [metric.parts.numerator, metric.parts.denominator] : [];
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

const failed = (code: DashboardRunCode, message?: string): NotRun => ({
    status: 'error',
    code,
    ...(message ? { message } : {}),
});

/** A block whose metric isn't there any more. */
const gone = () => failed(DASHBOARD_RUN_CODES.figureGone, 'What this block shows isn’t there any more.');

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
    const uses = await used(reader, saved, 'dashboard');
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
    const expanded = expandMetricDashboard(def, new Map(found.map(([name, { metric }]) => [name, metric])));
    /**
     * What answers a query is settled for all its metrics at once: half of
     * them beside an empty other half would read as none of it.
     */
    const runOf = (names: readonly string[], plan: MetricPlan | MetricsMissing) => {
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
    const unread = found.some(([, use]) => !use.reads);
    return {
        expanded,
        drawn: unread
            ? expandMetricDashboard(
                  def,
                  new Map(found.map(([name, use]) => [name, use.reads ? use.metric : unnamed(use)])),
              ).definition
            : expanded.definition,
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
