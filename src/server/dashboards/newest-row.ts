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
import { canonicalJson, exprMeasures } from '@socio/shared/metrics/definition';
import { fitsQuery } from '@socio/shared/metrics/figure';

/** The places in the plan's reads of what a figure is made of. */
const readsBehind = (of: MetricFigure): number[] => ('read' in of ? [of.read] : [of.numerator, of.denominator]);

/** The reads to look for a newest row in: those of the figures that are empty for want of rows in their dates. */
export function readsWithout(plan: MetricPlan, { totalsEmpty, window }: SpecResult): number[] {
    const empty = plan.figures.filter(({ metric }) => totalsEmpty?.[metric] === 'no_rows');
    return window ? [...new Set(empty.flatMap(readsBehind))] : [];
}

/**
 * What finds that row for one read, up to the day `to`: the same rows as its figure counts, by its
 * filter and those of the measures it is made of, whatever day they are of before that. Undefined
 * when one query can't ask it. `newestDay` reads the answer.
 */
export function newestRowQuery({ query, value }: MetricRead, to: string): SourceQuery | undefined {
    const time = query.time as { field: string | { coalesce: string[] } } | undefined;
    if (!time) {
        return undefined;
    }
    // A definition may keep measures its figure doesn't use.
    const used = new Set(exprMeasures(value).map(({ name }) => name));
    const counted = (query.measures as QueryMeasure[]).flatMap((one) =>
        'op' in one && used.has(one.name)
            ? [{ ...(one.where ? { where: one.where } : {}), ...(one.verified ? { verified: one.verified } : {}) }]
            : [],
    );
    const distinct = [...new Map(counted.map((of) => [canonicalJson(of), of] as const)).values()];
    const fields = typeof time.field === 'string' ? [time.field] : time.field.coalesce;
    const under = (where: FilterNode | undefined, ...more: FilterNode[]) => ({
        where: { all: [...(where ? [where] : []), ...more] },
    });
    const newest = distinct.flatMap(({ where, ...of }) =>
        fields.map((field, i): Omit<BaseMeasure, 'name'> => {
            // A row counts on the first of its dates that it has.
            const before = fields.slice(0, i).map((one): FilterNode => ({ field: one, op: 'is_empty' }));
            const until: FilterNode = { field, op: 'on_or_before', value: to };
            return { ...of, op: 'max', field, ...under(where, ...before, until) };
        }),
    );
    // One that holds something that is no date counts on the next, which no filter can say: then the day isn't known.
    const pairs = distinct.flatMap(({ where, ...of }) =>
        fields.slice(0, -1).map((field) => ({
            held: { ...of, op: 'count' as const, ...under(where, { field, op: 'is_not_empty' }) },
            dated: { ...of, op: 'count' as const, ...under(where, { field, op: 'on_or_after', value: EARLIEST }) },
        })),
    );
    const measures: BaseMeasure[] = [
        ...newest.map((one, i) => ({ ...one, name: `newest_${i + 1}` })),
        ...pairs.flatMap(({ held, dated }, i) => [
            { ...held, name: `held_${i + 1}` },
            { ...dated, name: `dated_${i + 1}` },
        ]),
    ];
    return newest.length && fitsQuery(measures, query.filter)
        ? {
              source: query.source,
              measures,
              time: { field: time.field },
              ...(query.filter ? { filter: query.filter } : {}),
              // Only these leave out what isn't verified, as the figure does.
              totals: true,
          }
        : undefined;
}
/** Before any date a table is likely to hold: an older one only leaves the day unsaid. */
const EARLIEST = '1000-01-01';

/** The day that query found, in the answer's zone; null for no row at all, undefined when it can't be told. */
export function newestDay({ totals, timeZone }: Pick<SpecResult, 'totals' | 'timeZone'>): string | null | undefined {
    if (!totals) {
        return undefined;
    }
    const of = (kind: string) =>
        Object.entries(totals).flatMap(([name, value]) => (name.startsWith(`${kind}_`) ? [value] : []));
    const dated = of('dated');
    if (of('held').some((count, i) => count !== dated[i])) {
        return undefined;
    }
    const days = of('newest').flatMap((value) =>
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
