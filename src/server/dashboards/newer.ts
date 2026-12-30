import type { DashboardRunResponse } from '@socio/shared/dashboards/api';
/**
 * What `POST /dashboards/:id/newer/compare` reads: each figure the dashboard
 * shows of a metric, as a tile over the same dates and rows, on a dashboard of
 * those tiles alone that is run once by each version. So both are worked out as
 * the dashboard's own figures are.
 */
import { DASHBOARDS_SCHEMA } from '@socio/shared/dashboards/definition';
import { metricQueries, type MetricDashboard } from '@socio/shared/dashboards/metric-refs';
import {
    COMPARED_FIGURES,
    comparedQueries,
    showsDates,
    versionChanges,
    type ComparedVersion,
    type VersionComparison,
} from '@socio/shared/dashboards/newer-version';
import { todayIn } from '@socio/shared/dataset-query/dates';

import type { DataSpecsShape } from '../dataspace/contract.js';
import type { MetricUsesShape, UsedMetric } from '../metrics/contract.js';

import type { SavedMetric } from './domain/repositories.js';

interface Comparing {
    userId: string;
    /** The dashboard as it is saved. */
    stored: MetricDashboard;
    from: UsedMetric;
    to: UsedMetric;
    /** Every metric the dashboard uses. */
    all: readonly UsedMetric[];
    at: number;
    workspaceTimeZone: string;
}
/** The dashboard of tiles by one of the versions. */
export interface ComparedSide {
    definition: unknown;
    metrics: SavedMetric[];
}

const partsOf = ({ metric, standing, parts }: UsedMetric) =>
    metric.parts
        ? [metric.parts.numerator, metric.parts.denominator].map((part, i) => ({ part, standing: parts[i]! }))
        : [{ part: metric, standing }];

export async function comparedVersions(
    {
        specs,
        metrics,
    }: { specs: Pick<DataSpecsShape, 'dataVersion' | 'sources'>; metrics: Pick<MetricUsesShape, 'kept'> },
    { userId, stored, from, to, all, at, workspaceTimeZone }: Comparing,
    run: (side: ComparedSide) => Promise<DashboardRunResponse['blocks']>,
): Promise<VersionComparison> {
    const { metric } = from.standing;
    const queries = comparedQueries(metricQueries(stored.blocks), metric);
    const compared = queries.slice(0, COMPARED_FIGURES);
    const tiles = compared.map(({ query }, i) => [
        `figure_${i + 1}`,
        { type: 'tiles', title: metric, query, tiles: [{ measure: metric }] },
    ]);
    const sideOf = ({ standing: { version, versionId } }: UsedMetric): ComparedSide => ({
        definition: {
            schema: DASHBOARDS_SCHEMA,
            title: stored.title,
            ...(stored.timeZone ? { timeZone: stored.timeZone } : {}),
            ...(stored.parameters ? { parameters: stored.parameters } : {}),
            sources: {},
            metrics: { [metric]: { version } },
            layout: { rows: tiles.map(([name]) => ({ blocks: [name] })) },
            blocks: Object.fromEntries(tiles),
        },
        metrics: [{ metric, version, versionId }],
    });
    const datasets = new Set(
        // What they can't read, the figures say themselves.
        [from, to]
            .filter(({ reads }) => reads)
            .flatMap((side) =>
                partsOf(side).map(({ part }) => (part.definition.source as { dataset: string }).dataset),
            ),
    );
    /** Of all the data behind both; undefined once some of it can't be read any more. */
    const dataNow = () => {
        try {
            return JSON.stringify([...datasets].map((id) => specs.dataVersion(userId, id)));
        } catch {
            return undefined;
        }
    };
    const readBoth = async () => {
        const before = dataNow();
        const sides = await Promise.all([run(sideOf(from)), run(sideOf(to))]);
        return { sides, steady: before !== undefined && before === dataNow() };
    };
    let read = await readBoth();
    if (!read.steady) {
        read = await readBoth();
    }
    const [old, next] = read.sides;

    const today = todayIn(workspaceTimeZone, at);
    /** The first day all its levels have a figure; null when one has none, undefined without a level. */
    const recordedFrom = async (side: UsedMetric): Promise<string | null | undefined> => {
        const levels = partsOf(side).filter(({ part }) => part.definition.kind === 'balance');
        if (!side.reads || !levels.length || !showsDates(queries)) {
            return undefined;
        }
        const firsts = await Promise.all(
            levels.map(async ({ standing: use }) => {
                const kept = await metrics.kept(userId, { use, range: { from: today, to: today }, splits: [] });
                return kept?.whole.first;
            }),
        );
        return firsts.includes(undefined) ? null : (firsts as string[]).sort().at(-1)!;
    };
    const versionOf = async (side: UsedMetric): Promise<ComparedVersion> => {
        const { definition, unit, version } = side.metric;
        const first = await recordedFrom(side);
        return {
            ...{ version, label: definition.label, meaning: definition.meaning },
            ...(side.reads ? { unit } : {}),
            ...(first === undefined ? {} : { recordedFrom: first }),
        };
    };
    const names = new Map(specs.sources({ kind: 'user', userId }).map(({ id, name }) => [id, name]));
    return {
        metric,
        from: await versionOf(from),
        to: await versionOf(to),
        ...(from.reads ? { changes: versionChanges(from.metric, to.metric, (id) => names.get(id) ?? id) } : {}),
        figures: compared.map(({ blocks }, i) => ({
            blocks,
            from: old![tiles[i]![0] as string]!,
            to: next![tiles[i]![0] as string]!,
        })),
        more: queries.length - compared.length,
        ...(read.steady ? {} : { unsteady: true as const }),
        // Only to who reads that part: the ratio may be another's.
        ratios: all.flatMap(({ standing, metric: ratio, parts, readsParts }) =>
            parts.some((part, i) => readsParts[i] && part.metric === metric && part.version !== to.standing.version)
                ? [
                      {
                          metric: standing.metric,
                          label: ratio.definition.label,
                          uses: parts.find((part) => part.metric === metric)!.version,
                      },
                  ]
                : [],
        ),
        at,
    };
}
