/**
 * What `POST /dashboards/:id/newer/compare` reads: each figure the dashboard
 * shows of a metric, as a tile over the same dates and rows, on a dashboard of
 * those tiles alone that is run once by each version. So both are worked out as
 * the dashboard's own figures are.
 */
import type { DashboardRunResponse } from '@socio/shared/dashboards/api';
import { tileFigure } from '@socio/shared/dashboards/blocks';
import { DASHBOARDS_SCHEMA, type DashboardDefinition } from '@socio/shared/dashboards/definition';
import { metricQueries, type MetricDashboard, type MetricQueryForm } from '@socio/shared/dashboards/metric-refs';
import {
    COMPARED_FIGURES,
    versionChanges,
    type ComparedFigure,
    type ComparedVersion,
    type VersionComparison,
} from '@socio/shared/dashboards/newer-version';
import type { NewerFigure } from '@socio/shared/dashboards/recount';
import { dashboardTimeZone, resolveBlockQuery, type ParamValues } from '@socio/shared/dashboards/resolve';
import { type ClosedRange, todayIn, windowRange } from '@socio/shared/dataset-query/dates';
import type { FilterNode, QueryWindow } from '@socio/shared/dataset-query/spec';
import { canonicalJson } from '@socio/shared/metrics/definition';

import type { DataSpecsShape } from '../dataspace/contract.js';
import type { MetricUsesShape, UsedMetric } from '../metrics/contract.js';

import type { SavedMetric } from './domain/repositories.js';

/** A metric's two versions, and every metric the dashboard uses, as the person may see them now. */
export interface Standing {
    from: UsedMetric;
    to: UsedMetric;
    all: readonly UsedMetric[];
}
export interface Comparing extends Pick<Standing, 'from' | 'to'> {
    userId: string;
    /** The dashboard as it is saved. */
    stored: MetricDashboard;
    values: ParamValues;
    at: number;
    workspaceTimeZone: string;
    /** Only what this block itself shows of it. */
    block?: string;
}
/** The dashboard of tiles by one of the versions. */
export interface ComparedSide {
    definition: unknown;
    metrics: SavedMetric[];
}
interface Asked {
    blocks: ComparedFigure['blocks'];
    query: MetricQueryForm;
    range?: ClosedRange;
}

/** What each figure of the metric is over, once and whole, its values filled in: its dates and its filter, no steps or splits. */
function figuresAsked({ stored, values, at, workspaceTimeZone, from }: Comparing): Asked[] {
    const { metric } = from.standing;
    const ctx = { workspaceTimeZone, at };
    const today = todayIn(dashboardTimeZone(stored, ctx), at);
    // Only the values are filled in: which table they are for doesn't matter.
    const def = { ...stored, sources: { any: { dataset: 'any', table: 'any' } } } as unknown as DashboardDefinition;
    const sharing = (block: string) =>
        Object.entries(stored.blocks).flatMap(([name, one]) =>
            'query' in one && 'block' in one.query && one.query.block === block ? [name] : [],
        );
    const found = new Map<string, Asked>();
    for (const { block, path, query } of metricQueries(stored.blocks)) {
        if (query.metric !== metric && !query.metrics?.includes(metric)) {
            continue;
        }
        const { window, filter } = query;
        const written = { ...(window ? { window } : {}), ...(filter ? { filter } : {}) };
        const filled = resolveBlockQuery(def, { source: 'any', ...written }, values, ctx);
        // One that can't be filled in is run as it is written, and answers why.
        const over = (filled.ok ? { window: filled.spec.window, filter: filled.spec.filter } : written) as {
            window?: QueryWindow;
            filter?: FilterNode;
        };
        const range = filled.ok && over.window ? windowRange(over.window, today) : undefined;
        const key = canonicalJson({ dates: range ?? over.window ?? null, filter: over.filter ?? null });
        const same = found.get(key) ?? {
            blocks: [] as Asked['blocks'],
            query: {
                metric,
                ...(over.window ? { window: over.window } : {}),
                ...(over.filter ? { filter: over.filter } : {}),
            } as MetricQueryForm,
            ...(range ? { range } : {}),
        };
        const isDetail = path.includes('detail', 2);
        same.blocks.push(
            ...(isDetail
                ? [{ block, detail: true as const }]
                : [block, ...sharing(block)].map((name) => ({ block: name }))),
        );
        found.set(key, same);
    }
    return [...found.values()];
}

/** Those of the one block asked about, or of all. */
const figuresShown = (asked: Comparing) =>
    figuresAsked(asked).filter(
        ({ blocks }) =>
            asked.block === undefined || blocks.some(({ block, detail }) => block === asked.block && !detail),
    );
/** Whether what is asked about is over dates. */
export const isDated = (asked: Comparing) => figuresShown(asked).some(({ query }) => !!query.window);

const partsOf = ({ metric, standing, parts }: UsedMetric) =>
    metric.parts
        ? [metric.parts.numerator, metric.parts.denominator].map((part, i) => ({ part, standing: parts[i]! }))
        : [{ part: metric, standing }];

/**
 * Both versions' figures, and what the person may be told beside them as they stand once those are read (`now`);
 * nothing when they may not move to the newer one any more.
 */
export async function comparedVersions(
    {
        specs,
        metrics,
    }: { specs: Pick<DataSpecsShape, 'dataVersion' | 'sources'>; metrics: Pick<MetricUsesShape, 'kept'> },
    asked: Comparing,
    run: (side: ComparedSide) => Promise<DashboardRunResponse['blocks']>,
    now: () => Promise<Standing | undefined>,
): Promise<VersionComparison | null> {
    const { userId, stored, from, to, at, workspaceTimeZone } = asked;
    const { metric } = from.standing;
    const figures = figuresShown(asked);
    const compared = figures.slice(0, COMPARED_FIGURES);
    const tiles = compared.map(({ query }, i) => [
        `figure_${i + 1}`,
        { type: 'tiles', title: metric, query, tiles: [{ measure: metric }] },
    ]);
    const sideOf = ({ standing: { version, versionId } }: UsedMetric): ComparedSide => ({
        definition: {
            schema: DASHBOARDS_SCHEMA,
            title: stored.title,
            ...(stored.timeZone ? { timeZone: stored.timeZone } : {}),
            sources: {},
            metrics: { [metric]: { version } },
            layout: { rows: tiles.map(([name]) => ({ blocks: [name] })) },
            blocks: Object.fromEntries(tiles),
        },
        metrics: [{ metric, version, versionId }],
    });
    // What they can't read, the figures say themselves.
    const read = [from, to].filter(({ reads }) => reads);
    const datasets = new Set(
        read.flatMap((side) =>
            partsOf(side).map(({ part }) => (part.definition.source as { dataset: string }).dataset),
        ),
    );
    // Every day a past figure of a level may be from; none is shown without dates.
    const ranges = figures.flatMap(({ range }) => range ?? []);
    const today = todayIn(workspaceTimeZone, at);
    const days = {
        from: ranges.map((one) => one.from).sort()[0] ?? today,
        to:
            ranges
                .map((one) => one.to)
                .sort()
                .at(-1) ?? today,
    };
    const nightsOf = (side: UsedMetric) =>
        Promise.all(
            partsOf(side)
                .filter(({ part }) => ranges.length > 0 && part.definition.kind === 'balance')
                .map(
                    async ({ standing: use }) => (await metrics.kept(userId, { use, range: days, splits: [] }))?.whole,
                ),
        );
    /** All that is behind both, tables and recorded nights; undefined once some of it can't be read any more. */
    const behind = async () => {
        const nights = await Promise.all(read.map(nightsOf));
        try {
            const versions = [...datasets].map((id) => specs.dataVersion(userId, id));
            return { nights, state: JSON.stringify([versions, nights]) };
        } catch {
            return { nights, state: undefined };
        }
    };
    const readBoth = async () => {
        const before = await behind();
        const sides = await Promise.all([run(sideOf(from)), run(sideOf(to))]);
        const after = await behind();
        return { sides, nights: after.nights, steady: !!before.state && before.state === after.state };
    };
    let both = await readBoth();
    if (!both.steady) {
        both = await readBoth();
    }
    const is = await now();
    if (!is) {
        return null;
    }
    // From here on nothing is waited for: all that is told is what they may see now.
    const versionOf = (side: UsedMetric, was: UsedMetric): ComparedVersion => {
        const { definition, unit, version } = side.metric;
        const nights = side.reads ? (both.nights[read.indexOf(was)] ?? []) : [];
        const firsts = nights.map((whole) => whole?.first);
        return {
            ...{ version, label: definition.label, meaning: definition.meaning },
            ...(side.reads ? { unit } : {}),
            // The first day all its levels have a figure.
            ...(firsts.length
                ? { recordedFrom: firsts.includes(undefined) ? null : (firsts as string[]).sort().at(-1)! }
                : {}),
        };
    };
    const names = new Map(specs.sources({ kind: 'user', userId }).map(({ id, name }) => [id, name]));
    const [old, next] = both.sides;
    return {
        metric,
        from: versionOf(is.from, from),
        to: versionOf(is.to, to),
        ...(is.from.reads
            ? { changes: versionChanges(is.from.metric, is.to.metric, (id) => names.get(id) ?? id) }
            : {}),
        figures: compared.map(({ blocks, query: { filter } }, i) => {
            const name = tiles[i]![0] as string;
            return {
                blocks,
                ...(is.from.reads && filter ? { filter: filter as FilterNode } : {}),
                from: is.from.reads ? old![name]! : { status: 'no_access' as const, source: metric },
                to: next![name]!,
            };
        }),
        more: figures.length - compared.length,
        ...(both.steady ? {} : { unsteady: true as const }),
        // Of each part they read, its own version: the ratio may be another's, and divide the metric by itself.
        ratios: is.all.flatMap(({ standing, metric: ratio, parts, readsParts }) =>
            [
                ...new Set(
                    parts.flatMap((part, i) =>
                        readsParts[i] && part.metric === metric && part.version !== is.to.standing.version
                            ? [part.version]
                            : [],
                    ),
                ),
            ].map((uses) => ({ metric: standing.metric, label: ratio.definition.label, uses })),
        ),
        at,
    };
}

/** The one figure a block shows of it, by both; nothing where one has none, or the data changed between them. */
export function figureOf(
    { figures, unsteady, from, to }: VersionComparison,
    is: Pick<Standing, 'from' | 'to'>,
    dated: boolean,
): Omit<NewerFigure, 'since'> | undefined {
    const [figure] = figures;
    const levels = [is.from, is.to].map((side) => partsOf(side).some(({ part }) => part.definition.kind === 'balance'));
    const { from: before, to: after } = figure ?? {};
    if (unsteady || !from.unit || !to.unit || before?.status !== 'ok' || after?.status !== 'ok') {
        return undefined;
    }
    // A level's past is a day's, which isn't said here; and one that is over dates in one version only is no pair.
    if (levels[0] !== levels[1] || (levels[0] && dated)) {
        return undefined;
    }
    const [was, now] = [before, after].map(({ result }) => tileFigure(result, is.from.standing.metric));
    if (typeof was !== 'number' || typeof now !== 'number') {
        return undefined;
    }
    return {
        from: { value: was, unit: from.unit },
        to: { value: now, unit: to.unit },
        ...(levels[0] ? { level: true } : {}),
    };
}
