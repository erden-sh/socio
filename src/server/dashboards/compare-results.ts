/**
 * A query's figures beside those of the earlier dates it is compared with
 * (`compare`, `@socio/shared/dashboards/metric-compare`), as one result: the
 * same answer a query over metrics gives (`mergeMetricResults`).
 */
import { comparedLabel, type MetricComparison } from '@socio/shared/dashboards/metric-compare';
import { choiceOrders, type Part, mergeRows } from '@socio/shared/dashboards/metric-merge';
import { bucketCuts, bucketStart, type ClosedRange } from '@socio/shared/dataset-query/dates';
import type { EmptyFigures, SpecCell, SpecResult, SpecRow } from '@socio/shared/dataset-query/result';
import type { DateBucket, QuerySort } from '@socio/shared/dataset-query/spec';

/** A result's columns that aren't figures, its step first: what a query orders its rows by where it isn't told. */
export const placesOf = ({ columns }: Pick<SpecResult, 'columns'>): string[] =>
    [
        ...columns.filter(({ role }) => role === 'time'),
        ...columns.filter(({ role }) => role !== 'measure' && role !== 'time'),
    ].map(({ name }) => name);

/**
 * `now` with a second column for each figure, `<measure>:previous`, from `then`: the same query over the
 * earlier dates, or null when there are none to compare with. Rows match by their groups and by the step
 * each is compared with (`time.steps`), so an earlier step no other is compared with is in the total and
 * on no row. A group only the earlier dates have gets a row, in its place by `sort`; a figure without one
 * stays empty, and says so where it may be among rows that were left out. `limited`: the others come last.
 */
export function compareResults(
    now: SpecResult,
    then: { range: ClosedRange; result: SpecResult } | null,
    compare: MetricComparison,
    sort: readonly QuerySort[] = [],
    time?: { bucket: DateBucket; steps: ReadonlyMap<string, string | null> },
    /** The labels of the segments it is grouped by, in their rules' order. */
    segments: ReadonlyMap<string, readonly string[]> = new Map(),
    limited = false,
): SpecResult {
    const measures = now.columns.filter(({ role }) => role === 'measure');
    const step = now.columns.find(({ role }) => role === 'time')?.name;
    const label = comparedLabel(compare);
    const own = (values: SpecRow['values'] | null | undefined) =>
        Object.fromEntries(measures.map(({ name }) => [name, values?.[name] ?? null]));
    const beside = <T extends SpecCell>(values: Record<string, T> | null | undefined): Record<string, T | null> =>
        Object.fromEntries(measures.map(({ name }) => [`${name}:${compare}`, values?.[name] ?? null]));
    /** Each earlier step's, by the step it is compared with. */
    const nowAt = new Map([...(time?.steps ?? [])].flatMap(([one, other]) => (other === null ? [] : [[other, one]])));
    const running = time && bucketStart(now.today, time.bucket);

    const orders = new Map([...choiceOrders(now.columns), ...segments]);

    const withCut = (row: SpecRow): SpecRow => {
        const start = step === undefined ? undefined : row.values[step];
        if (!time || typeof start !== 'string') {
            return row;
        }
        const other = time.steps.get(start);
        const cut = bucketCuts(
            [
                { start, range: now.window ?? null },
                ...(then && other ? [{ window: label, start: other, range: then.range }] : []),
            ],
            time.bucket,
            now.today,
        );
        return cut ? { ...row, cut } : row;
    };
    const merged = (
        mine: readonly SpecRow[],
        others: readonly SpecRow[],
        by: readonly string[],
        order: readonly QuerySort[],
    ) => {
        const stepped = step !== undefined && by[0] === step;
        const parts = (rows: readonly SpecRow[]) =>
            rows.map((row): Part => ({ at: by.map((name) => row.values[name] ?? null), row }));
        // An earlier row stands at the step it is compared with: it is that step which may still be running.
        const earlier = parts(others).flatMap(({ at, row: { partial: _, ...row } }): Part[] => {
            const start = stepped ? nowAt.get(String(at[0])) : undefined;
            return !stepped
                ? [{ at, row }]
                : start === undefined
                  ? []
                  : [{ at: [start, ...at.slice(1)], row: { ...row, ...(start === running ? { partial: true } : {}) } }];
        });
        const rows = mergeRows(
            (at, [one, other]) => {
                // A step no other is compared with, such as one still to come, has nothing to be cut short.
                const compared = !!then && (!stepped || !!time?.steps.get(String(at[0])));
                const whys = [
                    ...(!one && now.truncated ? Object.keys(own(null)).map((name) => [name, 'cut_short']) : []),
                    ...(!compared
                        ? Object.keys(beside(null)).map((name) => [name, 'no_dates'])
                        : !other && then.result.truncated
                          ? Object.keys(beside(null)).map((name) => [name, 'cut_short'])
                          : []),
                ];
                return {
                    values: { ...own(one?.values), ...beside(other?.values) },
                    ...(whys.length ? { empty: Object.fromEntries(whys) as EmptyFigures } : {}),
                };
            },
            [parts(mine), earlier],
            by,
            order,
            orders,
            limited,
        );
        return stepped ? rows.map(withCut) : rows;
    };
    const both = then ? [now, then.result] : [now];
    const [from, to] = [both.map((one) => one.sourceRange.from), both.map((one) => one.sourceRange.to)];
    const users = Object.assign({}, ...both.map((one) => one.users)) as NonNullable<SpecResult['users']>;
    return {
        ...now,
        columns: [
            ...now.columns,
            ...measures.map(({ partial: _, ...column }) => ({
                ...column,
                name: `${column.name}:${compare}`,
                window: label,
            })),
        ],
        rows: merged(now.rows, then?.result.rows ?? [], placesOf(now), sort),
        totals: now.totals && { ...now.totals, ...beside(then?.result.totals) },
        ...(now.subtotals
            ? {
                  subtotals: Object.fromEntries(
                      Object.entries(now.subtotals).map(([name, rows]) => [
                          name,
                          merged(rows, then?.result.subtotals?.[name] ?? [], [name], []),
                      ]),
                  ),
              }
            : {}),
        ...(both.some((one) => one.excluded)
            ? {
                  excluded: {
                      // Of either dates, as beside metrics: at least how many there are.
                      rows: Math.max(...both.map((one) => one.excluded?.rows ?? 0)),
                      value: { ...now.excluded?.value, ...beside(then?.result.excluded?.value) },
                  },
              }
            : {}),
        truncated: both.some((one) => one.truncated),
        ...(then ? { windows: [{ label, ...then.range, partial: false }] } : {}),
        sourceRange: {
            from: from.includes(null) ? null : [...from].sort()[0]!,
            to: to.includes(null) ? null : [...to].sort().at(-1)!,
        },
        ...(Object.keys(users).length ? { users } : {}),
        at: Math.min(...both.map((one) => one.at)),
        cached: both.every((one) => one.cached),
    };
}
