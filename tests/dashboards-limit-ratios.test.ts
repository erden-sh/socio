/**
 * The first groups of a block over a ratio or several metrics, whose figures
 * come of several reads: the server ranks the groups, then reads those alone.
 * Against the same worked out here row by row, over tables of two datasets.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { SpecResult } from '@socio/shared/dataset-query/result';

import { flowMetric, published, ratioMetric, refundsMetric } from './helpers/metrics-world.js';
import { payment, rangeWorld, resultOf, type Json } from './helpers/range-world.js';

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
    vi.restoreAllMocks();
    for (const fn of cleanup.splice(0).reverse()) {
        await fn();
    }
});

type Row = ReturnType<typeof payment>;
const refund = (id: string, day: string, cents: number, region?: string): Row => ({
    ...payment(id, day, cents, region),
    kind: 'refund',
});
const REGIONS = ['Ash', 'Birch', 'Cedar', 'Dogwood', 'Elm', 'Fir', undefined];
const ROWS: Row[] = [
    ...REGIONS.flatMap((region, i) =>
        ['01', '02'].flatMap((month, m) => [
            payment(`c${m}${i}`, `2026-${month}-1${i}`, 1000 + 100 * i, region),
            payment(`d${m}${i}`, `2026-${month}-2${i}`, 500, region),
            ...(i === 2 ? [] : [refund(`r${m}${i}`, `2026-${month}-1${i}`, 10 * ((i * 5 + 3 * m) % 7) + 5, region)]),
        ]),
    ),
    // Refunds of nothing sold: a ratio with nothing to divide by.
    refund('none', '2026-02-10', 70, 'Nothing'),
    // Only the earlier dates have it.
    payment('past', '2026-01-10', 100, 'Past'),
    refund('past-r', '2026-01-11', 99, 'Past'),
];
const FEBRUARY = { between: ['2026-02-01', '2026-02-28'] };
const inside = (month: string) => ROWS.filter(({ paid_on }) => paid_on.startsWith(`2026-${month}`));
const added = (rows: readonly Row[], kind: string) =>
    rows.filter((row) => row.kind === kind).reduce((sum, { amount_cents }) => sum + amount_cents, 0);
/** Refunds over sales; none without sales. */
const rate = (rows: readonly Row[]) => {
    const sales = added(rows, 'charge');
    return sales ? added(rows, 'refund') / sales : null;
};
const regionOf = (row: Row) => (row as { region?: string }).region ?? null;

async function world(rows: Row[] = ROWS, maxRows?: number) {
    const f = await rangeWorld(cleanup, rows, 'UTC', maxRows);
    await published(f, flowMetric(f.sales));
    // The refunds are of another dataset, which has the same rows.
    await published(f, refundsMetric(f.ledger));
    await published(f, ratioMetric());
    const named = ['gross_sales', 'refunds', 'refund_rate'];
    const run = async (query: Json, more: Json = {}) => {
        const metrics = (query.metrics as string[] | undefined) ?? [String(query.metric)];
        const block = {
            ...{ type: 'table', title: 'T', query: { window: FEBRUARY, groupBy: ['region'], ...query } },
            ...{ label: { column: 'region', label: 'Region' }, columns: metrics.map((column) => ({ column })) },
            ...more,
        };
        const used = Object.fromEntries(
            named.flatMap((name) => (metrics.includes(name) ? [[name, { version: 1 }]] : [])),
        );
        return f.dashboards.preview('alice', f.definition({ one: block }, { metrics: used }));
    };
    return { ...f, run };
}
/** The server's own name for them, to a client that doesn't say it has one. */
const OTHERS = 'Other values';
const seen = (result: SpecResult, ...names: string[]) =>
    result.rows.map(({ values }) => [values.region ?? null, ...names.map((n) => values[n])]);
const close = (figures: ReadonlyArray<ReadonlyArray<unknown>>) =>
    figures.map((row) => row.map((cell) => (typeof cell === 'number' ? Math.round(cell * 1e9) / 1e9 : cell)));

describe('the first groups by a ratio', () => {
    it.each([undefined, 6])(
        'are those of all of them, and the rest is its own ratio (%s rows an answer)',
        async (max) => {
            const f = await world(ROWS, max);
            const both = [...inside('02'), ...inside('01')];
            const all = [...new Set(both.map(regionOf))];
            for (const by of ['refund_rate', 'refund_rate:previous']) {
                const over = inside(by.endsWith('previous') ? '01' : '02');
                const of = new Map(all.map((region) => [region, rate(over.filter((row) => regionOf(row) === region))]));
                for (const dir of ['asc', 'desc'] as const) {
                    const ranked = [...all].sort((a, b) => {
                        const [x, y] = [of.get(a)!, of.get(b)!];
                        if (x !== y) {
                            return x === null ? 1 : y === null ? -1 : (x - y) * (dir === 'desc' ? -1 : 1);
                        }
                        return a === null ? 1 : b === null ? -1 : a < b ? -1 : 1;
                    });
                    for (const rows of [1, 3]) {
                        const limit = { rows, others: true };
                        const query = { metric: 'refund_rate', compare: 'previous', sort: [{ field: by, dir }], limit };
                        const said = JSON.stringify([by, dir, rows]);
                        const result = resultOf(await f.run(query));
                        const chosen = ranked.slice(0, rows);
                        const figures = (match: (region: string | null) => boolean) =>
                            ['02', '01'].map((month) => rate(inside(month).filter((row) => match(regionOf(row)))));
                        expect(close(seen(result, 'refund_rate', 'refund_rate:previous')), said).toEqual(
                            close([
                                ...chosen.map((region) => [region, ...figures((one) => one === region)]),
                                [OTHERS, ...figures((one) => !chosen.includes(one))],
                            ]),
                        );
                        expect(result.limited, said).toEqual({ groups: rows, of: all.length });
                        expect(close([Object.values(result.totals!)]), said).toEqual(close([figures(() => true)]));
                    }
                }
            }
        },
    );

    it('show the same groups in each step, and the rest beside them', async () => {
        const f = await world();
        const query = { metric: 'refund_rate', bucket: 'week', sort: [{ field: 'refund_rate', dir: 'desc' }] };
        const chart = { type: 'line', title: 'T', xLabel: 'Week', series: [{ column: 'refund_rate' }] };
        const limited = { ...query, window: FEBRUARY, groupBy: ['region'], limit: { rows: 2, others: true } };
        const metrics = { metrics: { refund_rate: { version: 1 } } };
        const run = await f.dashboards.preview('alice', f.definition({ one: { ...chart, query: limited } }, metrics));
        const { rows } = resultOf(run);
        const whole = resultOf(await f.run({ ...query, bucket: undefined, limit: { rows: 2 } }));
        const groups = new Set(rows.map(({ values }) => values.region));
        expect(groups).toEqual(new Set([...whole.rows.map(({ values }) => values.region), OTHERS]));
        // Beside the dates before, by the figures of those: the first groups of the table by them.
        const before = [{ field: 'refund_rate:previous', dir: 'desc' }];
        const compared = { ...limited, compare: 'previous', sort: before };
        const steps = await f.dashboards.preview(
            'alice',
            f.definition({ one: { ...chart, query: compared } }, metrics),
        );
        const table = resultOf(await f.run({ ...compared, bucket: undefined }));
        expect(new Set(resultOf(steps).rows.map(({ values }) => values.region))).toEqual(
            new Set(table.rows.map(({ values }) => values.region)),
        );
        expect(resultOf(steps).totals).toEqual(table.totals);
    });

    it('are the answer itself when there are no more of them, which another read of them doesn’t take for its own', async () => {
        const f = await world(ROWS, 4);
        const sort = [{ field: 'region' }];
        const query = { metrics: ['gross_sales', 'refunds'], sort };
        const first = resultOf(await f.run({ ...query, limit: { rows: 20 } }));
        expect([first.rows.length, first.truncated, first.limited]).toEqual([8, false, undefined]);
        // The same statement, with the rows an answer may have.
        const plain = resultOf(await f.run(query));
        expect([plain.rows.length < 8, plain.truncated]).toEqual([true, true]);
        expect(resultOf(await f.run({ ...query, limit: { rows: 20 } })).rows).toEqual(first.rows);
    });
});

it('ranks several metrics by the one the order names', async () => {
    const f = await world();
    const query = { metrics: ['gross_sales', 'refunds'], sort: [{ field: 'refunds', dir: 'desc' }] };
    const result = resultOf(await f.run({ ...query, limit: { rows: 2, others: true } }));
    const now = inside('02');
    const by = [...new Set(now.map(regionOf))]
        .map(
            (region) =>
                [
                    region,
                    added(
                        now.filter((row) => regionOf(row) === region),
                        'refund',
                    ),
                ] as const,
        )
        .sort(([, a], [, b]) => b - a);
    const chosen = by.slice(0, 2).map(([region]) => region);
    const of = (rows: readonly Row[]) => [added(rows, 'charge'), added(rows, 'refund')];
    expect(seen(result, 'gross_sales', 'refunds')).toEqual([
        ...chosen.map((region) => [region, ...of(now.filter((row) => regionOf(row) === region))]),
        [OTHERS, ...of(now.filter((row) => !chosen.includes(regionOf(row))))],
    ]);
});

it.each(['sales', 'ledger'] as const)('reads again when the %s change between choosing and reading', async (of) => {
    const f = await world();
    await f.share(f[of], false);
    f.data.setGrant('alice', { dotId: f.socio.dotId, datasetId: f[of], access: 'write' });
    const { specs } = f;
    const real = specs.run.bind(specs);
    let reads = 0;
    vi.spyOn(specs, 'run').mockImplementation(async (...asked) => {
        const answer = await real(...asked);
        // Once both parts have been read to choose from.
        if (++reads === 2) {
            const late =
                of === 'sales' ? payment('late', '2026-02-20', 1, 'New') : refund('late', '2026-02-20', 9e6, 'Fir');
            const rows = [late];
            const wrote = await f.data.write(f.socio, f[of], { op: 'insert', table: 'payments', rows });
            expect(wrote).not.toHaveProperty('status', 'pending_approval');
        }
        return answer;
    });
    const sort = [{ field: of === 'sales' ? 'gross_sales' : 'refunds', dir: of === 'sales' ? 'asc' : 'desc' }];
    const query = { metrics: ['gross_sales', 'refunds'], filter: { field: 'region', op: 'is_not', value: 'Nothing' } };
    const { rows } = resultOf(await f.run({ ...query, sort, limit: { rows: 1 } }));
    expect(rows.map(({ values }) => values.region)).toEqual([of === 'sales' ? 'New' : 'Fir']);
    // Two to choose and two to read, both times.
    expect(reads).toBe(8);
});

it('refuses more groups than it ranks, and shows none of them', async () => {
    const rows = Array.from({ length: 5_001 }, (_, i) => payment(`p${i}`, '2026-02-10', i, `region-${i}`));
    const f = await world(rows.slice(0, 2));
    await f.share(f.sales, false);
    for (let i = 2; i < rows.length; i += 500) {
        await f.data.write(f.socio, f.sales, { op: 'insert', table: 'payments', rows: rows.slice(i, i + 500) });
    }
    const query = { metric: 'refund_rate', sort: [{ field: 'refund_rate' }], limit: { rows: 1 } };
    const { one } = (await f.run(query)).blocks;
    expect(one).toEqual({ status: 'error', code: 'dashboards.too_many_to_sort' });
}, 60_000);
