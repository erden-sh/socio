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
} from '@socio/shared/dashboards/api';
import {
    expandMetricDashboard,
    type ExpandedDashboard,
    type MetricPlan,
    type MetricsMissing,
} from '@socio/shared/dashboards/metric-expand';
import { metricDashboard, metricQueries, metricsOf, queryMetrics } from '@socio/shared/dashboards/metric-refs';

import type { DataReader, DataSpecsShape } from '../dataspace/contract.js';
import type { UsedMetric } from '../metrics/contract.js';

import type { StoredDashboard } from './domain/repositories.js';
import { savedMetrics, type DashboardMetrics } from './metric-saves.js';

export interface MetricReading {
    expanded: ExpandedDashboard;
    info: DashboardMetricsInfo;
    /** What each query over metrics answers for now, by its block, and `<block>.detail` for a table's detail. */
    answers: ReadonlyMap<string, BlockAnswer>;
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
        unit: metric.unit,
        ownerUserId: standing.ownerUserId,
        reads,
        ...(archived ? { archived } : {}),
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

/** Whether `reader` itself reads a dataset: a socio or a plugin may reach less than its person. */
function datasetsOf(specs: Pick<DataSpecsShape, 'readsDataset' | 'sources'>, reader: DataReader) {
    if (reader.kind === 'user' && reader.plugin === undefined) {
        return (id: string) => specs.readsDataset(reader.userId, id);
    }
    let reached: Set<string> | undefined;
    return (id: string) => (reached ??= new Set(specs.sources(reader).map((source) => source.id))).has(id);
}

/** `d`, which `reader` may open, with its metrics filled in; undefined for a form this server can't read. */
export async function readMetrics(
    { used }: Pick<DashboardMetrics, 'used'>,
    specs: Pick<DataSpecsShape, 'readsDataset' | 'sources'>,
    reader: DataReader,
    d: Pick<StoredDashboard, 'definition' | 'metrics'>,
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
    const expanded = expandMetricDashboard(def, new Map(found.map(([name, { metric }]) => [name, metric])));
    const reads = datasetsOf(specs, reader);
    /** Without the data of one of its metrics a query answers as any over a table they can't read, naming that table. */
    const answerOf = (names: readonly string[], plan: MetricPlan | MetricsMissing): BlockAnswer => {
        if ('missing' in plan || names.every((name) => metrics.get(name)!.reads)) {
            return { status: 'error', code: DASHBOARD_RUN_CODES.queryFailed };
        }
        const sources = plan.reads.map(({ query }) => query.source);
        const theirs = sources.find((name) => {
            const source = expanded.definition.sources[name];
            return !!source && 'dataset' in source && !reads(source.dataset);
        });
        return { status: 'no_access', source: theirs ?? sources[0]! };
    };
    const answers = metricQueries(def.blocks).map(({ block, path, query }) => {
        const detail = path.includes('detail', 2);
        const plan = expanded.plans.get(block)![detail ? 'detail' : 'query']!;
        return [detail ? `${block}.detail` : block, answerOf(queryMetrics(query), plan)] as const;
    });
    return {
        expanded,
        answers: new Map(answers),
        info: {
            names: Object.fromEntries(
                saved.map(({ metric, version }) => {
                    const is = metrics.get(metric);
                    return [metric, is ? infoOf(is) : { version, gone: true as const }];
                }),
            ),
            blocks: Object.fromEntries(shown.filter(([, names]) => names.length)),
        },
    };
}
