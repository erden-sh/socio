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
import {
    checkDashboardDefinition,
    checkFilledInDefinition,
    DASHBOARD_LIMITS,
    withoutSchemaRef,
    type DashboardDefinition,
} from '@socio/shared/dashboards/definition';
import { expandMetricDashboard, planColumns, type ExpandedDashboard } from '@socio/shared/dashboards/metric-expand';
import {
    checkMetricDashboard,
    metricQueries,
    metricUseProblems,
    type DashboardMetric,
    type MetricDashboard,
} from '@socio/shared/dashboards/metric-refs';
import { blockSource, uniqueProblems } from '@socio/shared/dashboards/resolve';
import { coded, type SpecProblem } from '@socio/shared/dataset-query/spec';

import type { DataReader } from '../dataspace/contract.js';
import type { MetricUse, MetricUsesShape, UsedMetric } from '../metrics/contract.js';

import { columnProblems, type QueryAnswer } from './columns.js';
import type { SavedMetric, StoredDashboard } from './domain/repositories.js';

/** Metrics, for the people who have them. */
export interface DashboardMetrics extends Pick<
    MetricUsesShape,
    'used' | 'unrecorded' | 'newerParts' | 'kept' | 'publishWith' | 'publishProblems'
> {
    /** Whether a person has the `metrics` flag. Without it a reference they write is refused like any field there isn't. */
    on(userId: string): boolean;
}

/** What a save starts from: the metrics saved before, and the lost ones to choose again. */
export interface SaveOver {
    saved?: readonly SavedMetric[];
    repick?: readonly string[] | undefined;
    /** Others see it at once: one that isn't among those it shows them now is a new use. */
    live?: GoesLive;
}

export interface GoesLive {
    /** What the dashboard shows others now; nothing for a draft. */
    shown: readonly SavedMetric[];
    /** Whether drafts of metrics may go live with it: only where the person reviewed them (`Dashboards.publish`). */
    drafts?: true;
}

/** Whether `one` is among `some`: the same version, not only its name and number. */
export const isAmong = (some: readonly SavedMetric[], one: SavedMetric) =>
    some.some(({ metric, versionId }) => metric === one.metric && versionId === one.versionId);

export type MetricSave =
    | { ok: true; definition: MetricDashboard; metrics: SavedMetric[]; expanded: ExpandedDashboard }
    | { ok: false; problems: SpecProblem[] };

/** Whether two saves mean the same versions, in whatever order they are listed. */
export const sameMetrics = (a: readonly SavedMetric[] = [], b: readonly SavedMetric[] = []): boolean =>
    a.length === b.length && a.every((one) => isAmong(b, one));

/** The code of a draft whose columns say another unit than when it was saved, or none. */
export const DRAFT_UNIT_CHANGED = 'metric_draft_unit_changed';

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
 * - When others will see it (`live`), so is one they don't see on it now, and
 *   a draft is refused unless it goes live too.
 */
export async function checkMetricSave(
    { used }: DashboardMetrics,
    reader: DataReader,
    input: unknown,
    { saved = [], repick = [], live }: SaveOver,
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

    /** Takes one for the save, or says why it can't be: one that is `fresh` is a new use. */
    const take = (use: MetricUse, at: string, is: UsedMetric, fresh: boolean) => {
        const { metric, version } = use;
        const named = { ...params(use), label: is.metric.definition.label };
        if (fresh && is.archived) {
            const message = `"${metric}" is archived: use another metric.`;
            problems.push(coded(at, 'metric_archived', message, named));
        } else if (fresh && is.unitChanged && is.standing.published) {
            const message = `The unit of "${metric}" changed since version ${version}: its owner has to confirm a new version.`;
            problems.push(coded(at, 'metric_unit_changed', message, named));
        } else if (fresh && is.unitChanged) {
            const message = `The unit of "${metric}" changed since it was saved: save the draft again.`;
            problems.push(coded(at, DRAFT_UNIT_CHANGED, message, named));
        } else if (live && !live.drafts && !is.standing.published) {
            const message = `"${metric}" is still a draft, and others see this dashboard. Publish the metric first, or return the dashboard to draft.`;
            problems.push(coded(at, 'metric_draft', message, named));
        } else {
            found.set(metric, is);
        }
    };

    const kept = saved.filter(({ metric, version }) => def.metrics[metric]?.version === version);
    const again = new Set<string>();
    for (const { use, at, is } of await find(kept, 'dashboard')) {
        const { metric, version } = use;
        if (is?.reads) {
            take(use, at, is, !!live && !isAmong(live.shown, is.standing));
        } else if (is) {
            problems.push(
                coded(at, 'metric_unread', `You can’t read the data of "${metric}", so its blocks can’t be checked.`, {
                    ...params(use),
                    label: is.metric.definition.label,
                }),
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
        } else {
            take(use, at, is, true);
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

/** Drafts as they would be published now (`MetricUse.goingLive`), for their owner to decide by. */
export const draftsAsPublished = ({ used }: Pick<DashboardMetrics, 'used'>): Pick<DashboardMetrics, 'used'> => ({
    used: (reader, uses, ...how) =>
        used(
            reader,
            uses.map((use) => ({ ...use, goingLive: true })),
            ...how,
        ),
});

/** What a plugin's page may know of metrics: only those whose data the person and the plugin read, at any moment of a run. */
export const metricsOnPage = ({ used }: Pick<DashboardMetrics, 'used'>): Pick<DashboardMetrics, 'used'> => ({
    used: (reader, uses, _, unread) => used(reader, uses, 'data', unread),
});

/** A page's definition over metrics; `stopped`: the problems of its queries over them, which stop only their own blocks. */
export type MetricPage =
    | (Extract<MetricSave, { ok: true }> & { stopped: SpecProblem[] })
    | Extract<MetricSave, { ok: false }>;

/**
 * `input`, which uses metrics, as a plugin's page has it: written once for
 * everyone who opens the page, so what a metric is, or whether there is one, is
 * no problem of the definition. It is refused for what is wrong with it whatever
 * its metrics are; what only a metric they can use says stops the blocks over it
 * (`stopped`). One they can't use is told as one that isn't there, and one that is
 * archived goes on, as where it was saved.
 */
export async function checkMetricPage(
    metrics: Pick<DashboardMetrics, 'used'>,
    reader: DataReader,
    input: unknown,
): Promise<MetricPage> {
    const form = checkMetricDashboard(input);
    if (!form.ok) {
        return form;
    }
    const def = withoutSchemaRef(form.definition);
    const own = pageOver(def, new Map()).problems;
    if (own.length) {
        return { ok: false, problems: own };
    }
    const uses = Object.entries(def.metrics).map(([metric, { version }]) => ({ metric, version }));
    const found = (await metricsOnPage(metrics).used(reader, uses, 'data', 'told')).flatMap((is) => (is ? [is] : []));
    const { problems, expanded } = pageOver(def, new Map(found.map((is) => [is.standing.metric, is.metric])));
    const { page, stopped } = pageProblems(def, problems);
    return page.length
        ? { ok: false, problems: page }
        : { ok: true, definition: def, metrics: pinsOf(found), expanded, stopped: [...stopped.values()] };
}

/** `def` with the metrics in `known`, and its problems; those that need another metric's definition are left out. */
function pageOver(def: MetricDashboard, known: ReadonlyMap<string, DashboardMetric>) {
    const all = new Map(
        Object.entries(def.metrics).map(([metric, { version }]) => [
            metric,
            known.get(metric) ?? standIn({ metric, version }),
        ]),
    );
    const expanded = expandMetricDashboard(def, all);
    const shown = expandMetricDashboard(def, known);
    const whole = checkFilledInDefinition(expanded.definition);
    // The stand-ins' table isn't one of the page's.
    const tables = Object.values(expanded.definition.sources).filter((source) => source !== UNKNOWN_TABLE);
    const tooMany = tables.length > DASHBOARD_LIMITS.sources;
    const wrong = (whole.ok ? [] : whole.problems).flatMap((problem) => {
        if (problem.code !== 'sources_max') {
            return [problem];
        }
        // Its author sees only the sources they wrote.
        const more = tables.length > Object.keys(def.sources).length;
        const message = `Use at most ${DASHBOARD_LIMITS.sources} tables: this page reads ${tables.length}, the tables of its metrics included.`;
        return tooMany ? [more ? { ...problem, message } : problem] : [];
    });
    // What a block shows of a query is checked with the query where that is; here, for those left out of it.
    const columns = new Map<string, QueryAnswer[]>(
        [...expanded.plans].flatMap(([block, plans]) =>
            (['query', 'detail'] as const).flatMap((part) => {
                const [plan, left] = [plans[part], shown.plans.get(block)?.[part]];
                if (!plan || !('reads' in plan) || !left || 'reads' in left) {
                    return [];
                }
                const answer = { values: {}, columns: new Set(planColumns(plan)), time: !!plan.bucket };
                return [[`blocks.${block}.${part === 'detail' ? 'detail.query' : part}`, [answer]] as const];
            }),
        ),
    );
    const problems = [
        ...metricUseProblems(def, known),
        ...authored(expanded, [...wrong, ...columnProblems(expanded.definition, columns)]),
    ];
    return { problems, expanded: shown };
}

/**
 * A page's problems by whose they are: `stopped`, of a query over metrics, by the name its run
 * has (`MetricReading.runs`), the first of each; `page`, all others.
 */
export function pageProblems(def: MetricDashboard, problems: readonly SpecProblem[]) {
    const over = new Set(
        metricQueries(def.blocks).map(({ block, path }) => (path.includes('detail', 2) ? `${block}.detail` : block)),
    );
    const page: SpecProblem[] = [];
    const stopped = new Map<string, SpecProblem>();
    for (const problem of problems) {
        const [, block = '', inside = ''] = /^\$\.blocks\.(\w+)(.*)/.exec(problem.path) ?? [];
        const detail = `${block}.detail`;
        const name =
            inside.startsWith('.detail') && over.has(detail)
                ? detail
                : // One that shows another block's figures stops with that one.
                  blockSource(def as unknown as DashboardDefinition, block)?.block;
        if (name === undefined || !over.has(name)) {
            page.push(problem);
        } else if (!stopped.has(name)) {
            stopped.set(name, problem);
        }
    }
    return { page, stopped };
}

const UNKNOWN_TABLE = { dataset: 'unknown', table: 'unknown' };
/** A metric nothing is known of, for the checks of what is around it: the layout, the block's own parts, its parameters. */
const standIn = ({ metric, version }: MetricUse): DashboardMetric => ({
    version,
    unit: { unit: 'number' },
    definition: {
        schema: 1,
        metric,
        label: metric,
        meaning: metric,
        kind: 'flow',
        source: UNKNOWN_TABLE,
        time: { field: 'day' },
        measures: [{ name: 'n', op: 'count' }],
        value: 'n',
    },
});

/** The expanded definition's problems where the author wrote what has them. */
export const authored = ({ authorPath }: ExpandedDashboard, problems: readonly SpecProblem[]) =>
    uniqueProblems(problems.map((p) => ({ ...p, path: authorPath(p.path) })));
