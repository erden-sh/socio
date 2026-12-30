/**
 * The newest row of a figure that has none in its dates (`SpecResult.newest`): the last
 * day its metric counts a row on, up to the end of those dates. With it a reader can tell
 * dates that are truly empty from data that stopped coming.
 */
import type { MetricFigure, MetricPlan, MetricRead } from '@socio/shared/dashboards/metric-expand';
import type { SourceQuery } from '@socio/shared/dashboards/resolve';
import { todayIn } from '@socio/shared/dataset-query/dates';
import type { SpecResult } from '@socio/shared/dataset-query/result';
import type { BaseMeasure, FilterNode, QueryMeasure } from '@socio/shared/dataset-query/spec';
import { canonicalJson } from '@socio/shared/metrics/definition';
import { fitsQuery } from '@socio/shared/metrics/figure';

/** The places in the plan's reads of what a figure is made of. */
const readsBehind = (of: MetricFigure): number[] => ('read' in of ? [of.read] : [of.numerator, of.denominator]);

/** The reads to look for a newest row in: those of the figures that are empty for want of rows in their dates. */
export function readsWithout(plan: MetricPlan, { totalsEmpty, window }: SpecResult): number[] {
    const empty = plan.figures.filter(({ metric }) => totalsEmpty?.[metric] === 'no_rows');
    return window ? [...new Set(empty.flatMap(readsBehind))] : [];
}

/**
 * What finds that row for one read, up to the day `to`: the same rows as its figure counts,
 * by its filter and its measures' own, whatever day they are of before that. Undefined when
 * one query can't ask it.
 */
export function newestRowQuery({ query, rows, amounts }: MetricRead, to: string): SourceQuery | undefined {
    const time = query.time as { field: string | { coalesce: string[] } } | undefined;
    if (!time) {
        return undefined;
    }
    const counts = new Set([...Object.values(rows), ...Object.values(amounts ?? {})]);
    const counted = (query.measures as QueryMeasure[]).flatMap((one) =>
        'op' in one && !counts.has(one.name)
            ? [{ ...(one.where ? { where: one.where } : {}), ...(one.verified ? { verified: one.verified } : {}) }]
            : [],
    );
    const distinct = new Map(counted.map((of) => [canonicalJson(of), of] as const));
    const fields = typeof time.field === 'string' ? [time.field] : time.field.coalesce;
    const measures = [...distinct.values()].flatMap(({ where, ...of }) =>
        fields.map((field, i): Omit<BaseMeasure, 'name'> => {
            // A row counts on the first of its dates that it has.
            const all: FilterNode[] = [
                ...(where ? [where] : []),
                ...fields.slice(0, i).map((before): FilterNode => ({ field: before, op: 'is_empty' })),
                { field, op: 'on_or_before', value: to },
            ];
            return { ...of, op: 'max', field, where: { all } };
        }),
    );
    const named = measures.map((one, i): BaseMeasure => ({ ...one, name: `newest_${i + 1}` }));
    return named.length && fitsQuery(named, query.filter)
        ? {
              source: query.source,
              measures: named,
              time: { field: time.field },
              ...(query.filter ? { filter: query.filter } : {}),
          }
        : undefined;
}

/** The day that query found, in the answer's zone; null for no row at all. */
export function newestDay({ rows, timeZone }: Pick<SpecResult, 'rows' | 'timeZone'>): string | null {
    const days = Object.values(rows[0]?.values ?? {}).flatMap((value) =>
        typeof value === 'number' ? [todayIn(timeZone, value)] : typeof value === 'string' ? [value.slice(0, 10)] : [],
    );
    return days.sort().at(-1) ?? null;
}

/** By metric, the newest of the days its reads found; none of a metric one of whose reads didn't say. */
export function newestOf(
    plan: MetricPlan,
    { totalsEmpty }: SpecResult,
    found: ReadonlyMap<number, string | null>,
): NonNullable<SpecResult['newest']> {
    return Object.fromEntries(
        plan.figures.flatMap((of) => {
            const reads = readsBehind(of);
            if (totalsEmpty?.[of.metric] !== 'no_rows' || !reads.every((read) => found.has(read))) {
                return [];
            }
            const days = reads.flatMap((read) => found.get(read) ?? []);
            return [[of.metric, days.sort().at(-1) ?? null] as const];
        }),
    );
}
