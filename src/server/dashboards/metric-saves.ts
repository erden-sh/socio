/**
 * A dashboard that names metrics, as a save takes it: each name held to what
 * the person may use now, and the definition expanded, so its rules and its
 * tables are checked as any other's are.
 *
 * A definition names a metric by its name and version. Which version that is
 * stays beside it on the server (`SavedMetric.versionId`): a draft can be
 * discarded, and another take its name and number, so a reference means the
 * version it was saved over and no other. An id is never in a definition, in
 * an answer or in a request.
 */
import { checkDashboardDefinition, withoutSchemaRef } from '@socio/shared/dashboards/definition';
import { expandMetricDashboard, type ExpandedDashboard } from '@socio/shared/dashboards/metric-expand';
import {
    checkMetricDashboard,
    metricUseProblems,
    usesMetrics,
    type MetricDashboard,
} from '@socio/shared/dashboards/metric-refs';
import { blockSource, uniqueProblems } from '@socio/shared/dashboards/resolve';
import { coded, type SpecProblem } from '@socio/shared/dataset-query/spec';

import type { DataReader } from '../dataspace/contract.js';
import type { MetricUse, MetricUsesShape, UsedMetric } from '../metrics/contract.js';

import type { SavedMetric, StoredDashboard } from './domain/repositories.js';

/** Metrics, for the people who have them. */
export interface DashboardMetrics extends Pick<MetricUsesShape, 'used' | 'unrecorded' | 'kept'> {
    /** Whether a person has the `metrics` flag. Without it a reference is refused like any field there isn't. */
    on(userId: string): boolean;
}

/** What a save starts from: the metrics saved before, and the lost ones to choose again. */
export interface SaveOver {
    saved?: readonly SavedMetric[];
    repick?: readonly string[] | undefined;
}

export type MetricSave =
    | { ok: true; definition: MetricDashboard; metrics: SavedMetric[]; expanded: ExpandedDashboard }
    | { ok: false; problems: SpecProblem[] };

/** `input` without a `metrics` that names none, so a dashboard that uses no metric is stored as it always was. */
export function withoutEmptyMetrics(input: unknown): unknown {
    if (!usesMetrics(input)) {
        return input;
    }
    const { metrics, ...rest } = input as { metrics?: unknown };
    const none = !!metrics && typeof metrics === 'object' && !Array.isArray(metrics) && !Object.keys(metrics).length;
    return none && !usesMetrics(rest) ? rest : input;
}

/** Whether two saves mean the same versions, in whatever order they are listed. */
export const sameMetrics = (a: readonly SavedMetric[] = [], b: readonly SavedMetric[] = []): boolean =>
    a.length === b.length &&
    a.every(({ metric, versionId }) => b.some((m) => m.metric === metric && m.versionId === versionId));

/** The problems of a `repick` of names that aren't of a lost metric. */
export const notLost = (names: readonly string[] = []): SpecProblem[] =>
    [...new Set(names)].map((name) => {
        const message = `"${name}" isn’t a metric this dashboard lost, so there is nothing to choose again.`;
        return coded('$.metrics', 'metric_not_gone', message, { name });
    });

/** The versions a stored definition names, each with the id it was saved over: '' for one without, which no version has. */
export function savedMetrics(d: Pick<StoredDashboard, 'definition' | 'metrics'>): SavedMetric[] {
    const named = (d.definition as Partial<MetricDashboard> | null)?.metrics ?? {};
    return Object.entries(named).map(([metric, { version }]) => ({
        metric,
        version,
        versionId: d.metrics?.find((m) => m.metric === metric && m.version === version)?.versionId ?? '',
    }));
}

/**
 * `input`, which uses metrics, as `reader` may save it over what was `saved`.
 *
 * - A new reference is to a metric whose data they read, in use, whose columns
 *   still say its unit. One they may not see is refused as one that isn't there.
 * - One saved before stays while it means the same version, also when that is
 *   archived. When it is gone, `repick` names it for the person to mean the
 *   version that has its name and number now, held to the rules of a new one.
 */
export async function checkMetricSave(
    { used }: DashboardMetrics,
    reader: DataReader,
    input: unknown,
    { saved = [], repick = [] }: SaveOver,
): Promise<MetricSave> {
    const form = checkMetricDashboard(input);
    if (!form.ok) {
        return form;
    }
    const def = withoutSchemaRef(form.definition);
    const problems: SpecProblem[] = [];
    const found = new Map<string, UsedMetric>();
    const find = async (uses: readonly MetricUse[], through: 'data' | 'dashboard') => {
        const all = await used(reader, uses, through);
        return uses.map((use, i) => ({ use, at: `$.metrics.${use.metric}`, is: all[i] }));
    };
    const params = ({ metric, version }: MetricUse) => ({ name: metric, version });

    const kept = saved.filter(({ metric, version }) => def.metrics[metric]?.version === version);
    const again = new Set<string>();
    for (const { use, at, is } of await find(kept, 'dashboard')) {
        const { metric, version } = use;
        if (is?.reads) {
            found.set(metric, is);
        } else if (is) {
            problems.push(
                coded(
                    at,
                    'metric_unread',
                    `You can’t read the data of "${metric}", so its blocks can’t be checked.`,
                    params(use),
                ),
            );
        } else if (repick.includes(metric)) {
            again.add(metric);
        } else {
            const message = `Version ${version} of "${metric}" is gone: use another version or another metric.`;
            problems.push(coded(at, 'metric_gone', message, params(use)));
        }
    }
    problems.push(...notLost(repick.filter((name) => !again.has(name))));

    const fresh = Object.entries(def.metrics)
        .filter(([metric]) => again.has(metric) || !kept.some((k) => k.metric === metric))
        .map(([metric, { version }]) => ({ metric, version }));
    for (const { use, at, is } of await find(fresh, 'data')) {
        const { metric, version } = use;
        if (!is) {
            const message = `There is no version ${version} of a metric "${metric}" that you can use.`;
            problems.push(coded(at, 'metric_missing', message, params(use)));
        } else if (is.archived) {
            const message = `"${metric}" is archived: use another metric.`;
            problems.push(coded(at, 'metric_archived', message, params(use)));
        } else if (is.unitChanged) {
            const message = `The unit of "${metric}" changed since version ${version}: its owner has to confirm a new version.`;
            problems.push(coded(at, 'metric_unit_changed', message, params(use)));
        } else {
            found.set(metric, is);
        }
    }

    const metrics = new Map([...found].map(([name, { metric }]) => [name, metric]));
    problems.push(...metricUseProblems(def, metrics));
    if (problems.length) {
        return { ok: false, problems };
    }
    const expanded = expandMetricDashboard(def, metrics);
    const whole = checkDashboardDefinition(expanded.definition);
    if (!whole.ok) {
        return { ok: false, problems: authored(expanded, whole.problems) };
    }
    return { ok: true, definition: def, metrics: pinsOf(found.values()), expanded };
}

const pinsOf = (found: Iterable<UsedMetric>): SavedMetric[] =>
    [...found].map(({ standing: { metric, version, versionId } }) => ({ metric, version, versionId }));

/**
 * `input`, which uses metrics, as a plugin's page has it: written once for
 * everyone who opens the page, so a metric one of them can't use is no problem
 * of the definition. Its blocks are left unchecked and answer for themselves,
 * in the same way whether it is there or not; the rest is held to what a save
 * holds it to. One that is archived goes on, as where it was saved.
 */
export async function checkMetricPage(
    { used }: Pick<DashboardMetrics, 'used'>,
    reader: DataReader,
    input: unknown,
): Promise<MetricSave> {
    const form = checkMetricDashboard(input);
    if (!form.ok) {
        return form;
    }
    const def = withoutSchemaRef(form.definition);
    const uses = Object.entries(def.metrics).map(([metric, { version }]) => ({ metric, version }));
    const found = (await used(reader, uses, 'data')).flatMap((is) => (is ? [is] : []));
    const metrics = new Map(found.map(({ standing, metric }) => [standing.metric, metric]));
    const expanded = expandMetricDashboard(def, metrics);
    const whole = checkDashboardDefinition(expanded.definition);
    const left = withoutMetrics(expanded);
    const problems = [
        ...metricUseProblems(def, metrics),
        ...(whole.ok
            ? []
            : authored(
                  expanded,
                  whole.problems.filter(({ path }) => !left(path)),
              )),
    ];
    return problems.length ? { ok: false, problems } : { ok: true, definition: def, metrics: pinsOf(found), expanded };
}

/** Whether a path is in a block, or a table's detail, that lacks one of its metrics. */
function withoutMetrics({ definition, plans }: ExpandedDashboard): (path: string) => boolean {
    const lacks = (plan: object | undefined) => !!plan && 'missing' in plan;
    const places = Object.keys(definition.blocks).flatMap((name) => {
        const source = blockSource(definition, name)?.block ?? name;
        return lacks(plans.get(source)?.query)
            ? [`$.blocks.${name}`]
            : lacks(plans.get(name)?.detail)
              ? [`$.blocks.${name}.detail`]
              : [];
    });
    return (path) => places.some((place) => path === place || path.startsWith(`${place}.`));
}

/** The expanded definition's problems where the author wrote what has them. */
export const authored = ({ authorPath }: ExpandedDashboard, problems: readonly SpecProblem[]) =>
    uniqueProblems(problems.map((p) => ({ ...p, path: authorPath(p.path) })));
