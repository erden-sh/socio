/**
 * A query's figures beside those of the earlier dates it is compared with
 * (`compare`, `@socio/shared/dashboards/metric-compare`), as one result: the
 * same answer a query over metrics gives (`mergeMetricResults`).
 */
import { comparedLabel, type MetricComparison } from '@socio/shared/dashboards/metric-compare';
import { bucketCuts, type ClosedRange } from '@socio/shared/dataset-query/dates';
import type { SpecCell, SpecResult, SpecRow } from '@socio/shared/dataset-query/result';
import type { DateBucket } from '@socio/shared/dataset-query/spec';

/**
 * `now` with a second column for each figure, `<measure>:previous`, from `then`: the same query over the
 * earlier dates, or null when there are none to compare with. Rows match by their groups and by the step
 * each is compared with (`time.steps`), so an earlier step no other is compared with is in the total and
 * on no row. A group only the earlier dates have gets a row; a figure without one stays empty.
 */
export function compareResults(
    now: SpecResult,
    then: { range: ClosedRange; result: SpecResult } | null,
    compare: MetricComparison,
    time?: { bucket: DateBucket; steps: ReadonlyMap<string, string | null> },
): SpecResult {
    const measures = now.columns.filter(({ role }) => role === 'measure');
    const groups = now.columns.filter(({ role }) => role !== 'measure' && role !== 'time').map(({ name }) => name);
    const step = now.columns.find(({ role }) => role === 'time')?.name;
    const label = comparedLabel(compare);
    const beside = <T extends SpecCell>(values: Record<string, T> | null | undefined): Record<string, T | null> =>
        Object.fromEntries(measures.map(({ name }) => [`${name}:${compare}`, values?.[name] ?? null]));
    /** Each earlier step's, by the step it is compared with. */
    const nowAt = new Map([...(time?.steps ?? [])].flatMap(([one, other]) => (other === null ? [] : [[other, one]])));

    const withCut = ({ cut: _, ...row }: SpecRow): SpecRow => {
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
    const merged = (mine: readonly SpecRow[], others: readonly SpecRow[]): SpecRow[] => {
        const key = (at: SpecCell | undefined, { values }: SpecRow) =>
            JSON.stringify([at ?? null, ...groups.map((name) => values[name] ?? null)]);
        const earlier = new Map(
            others.flatMap((row): Array<[string, { at: string | undefined; row: SpecRow }]> => {
                const start = step === undefined ? undefined : row.values[step];
                const at = typeof start === 'string' ? nowAt.get(start) : undefined;
                return start !== undefined && at === undefined ? [] : [[key(at, row), { at, row }]];
            }),
        );
        const rows = mine.map((row) => {
            const k = key(step === undefined ? undefined : row.values[step], row);
            const found = earlier.get(k);
            earlier.delete(k);
            return withCut({ ...row, values: { ...row.values, ...beside(found?.row.values) } });
        });
        for (const { at, row } of earlier.values()) {
            const values = {
                ...Object.fromEntries(
                    groups.flatMap((name) => (name in row.values ? [[name, row.values[name]!]] : [])),
                ),
                ...(at === undefined ? {} : { [step!]: at }),
                ...Object.fromEntries(measures.map(({ name }) => [name, null])),
                ...beside(row.values),
            };
            // Among the rows of its own step.
            const last = at === undefined ? -1 : rows.findLastIndex((one) => one.values[step!] === at);
            rows.splice(last < 0 ? rows.length : last + 1, 0, withCut({ values }));
        }
        return rows;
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
        rows: merged(now.rows, then?.result.rows ?? []),
        totals: now.totals && { ...now.totals, ...beside(then?.result.totals) },
        ...(now.subtotals
            ? {
                  subtotals: Object.fromEntries(
                      Object.entries(now.subtotals).map(([name, rows]) => [
                          name,
                          merged(rows, then?.result.subtotals?.[name] ?? []),
                      ]),
                  ),
              }
            : {}),
        ...(both.some((one) => one.excluded)
            ? {
                  excluded: {
                      rows: now.excluded?.rows ?? 0,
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
