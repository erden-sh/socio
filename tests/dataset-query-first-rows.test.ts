/**
 * Only the first rows of a query that lists them (`CompileInput.listed`), on both engines: the same ones in the
 * same order as without a limit, each time, and how many there are.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { checkSpec, specFields } from '../src/server/dataspace/query-spec/check.js';
import { compileSpec } from '../src/server/dataspace/query-spec/compile.js';
import { DUCKDB } from '../src/server/dataspace/query-spec/duckdb.js';

import { payment, rangeWorld, resultOf } from './helpers/range-world.js';
import { specFixture } from './helpers/spec-fixture.js';

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
    for (const fn of cleanup.splice(0).reverse()) {
        await fn();
    }
});

/** 60 payments of two regions, over 6 days, many alike. */
const ROWS = Array.from({ length: 60 }, (_, i) => ({
    id: `p${(i * 37) % 60}`,
    region: i % 3 ? 'West' : 'East',
    amount: i % 4,
    day: `2026-02-0${1 + (i % 6)}`,
}));

describe.each(['sqlite', 'duckdb'] as const)('the first rows on %s', (engine) => {
    const world = async () => {
        const f = await specFixture(
            [
                {
                    name: 'payments',
                    columns: [
                        { name: 'id', type: 'TEXT' },
                        { name: 'region', type: 'TEXT' },
                        { name: 'amount', type: 'INTEGER' },
                        { name: 'day', type: 'TEXT' },
                    ],
                    rows: ROWS,
                    settings: [{ column: 'day', kind: 'date' }],
                },
            ],
            { analyticalPerMinute: 100_000 },
            {},
            { engine },
        );
        cleanup.push(f.close);
        return f;
    };

    it('are those that come first without a limit, whatever the order leaves open, and say how many there are', async () => {
        const f = await world();
        const exact = [{ field: 'region', value: 'West' }];
        const dates = { time: { field: 'day' }, window: { between: ['2026-02-02', '2026-02-05'] } };
        for (const spec of [{}, { sort: [{ field: 'amount', dir: 'desc' }] }, dates, { groupBy: [{ field: 'day' }] }]) {
            const all = await f.run(spec, { exact });
            expect(all.truncated).toBe(false);
            expect(all).not.toHaveProperty('listedOf');
            const some = await f.run(spec, { exact, first: { listed: 7 } });
            expect([some.rows, some.truncated, some.listedOf]).toEqual([all.rows.slice(0, 7), true, all.rows.length]);
            expect((await f.run(spec, { exact, first: { listed: 7 } })).rows).toEqual(some.rows);
        }
        const counted = await f.run({ groupBy: [{ field: 'day' }], totals: true }, { exact, first: { listed: 7 } });
        expect([counted.totals, counted.listedOf]).toEqual([{ count: 40 }, 40]);
    });

    it('say nothing where they are all there are, or none', async () => {
        const f = await world();
        for (const [value, rows] of [
            ['West', 40],
            ['Nowhere', 0],
        ] as const) {
            const all = await f.run({}, { exact: [{ field: 'region', value }], first: { listed: 40 } });
            expect([all.rows.length, all.truncated]).toEqual([rows, false]);
            expect(all).not.toHaveProperty('listedOf');
        }
    });

    it('leave groups and their figures as they are', async () => {
        const f = await world();
        const spec = {
            groupBy: [{ field: 'day' }],
            measures: [{ name: 'n', op: 'count' }],
            totals: true,
        };
        const [all, asked] = [await f.run(spec), await f.run(spec, { first: { listed: 2 } })];
        expect([asked.rows, asked.totals, asked.truncated]).toEqual([all.rows, all.totals, false]);
        expect(asked.rows).toHaveLength(6);
    });
});

it('keeps the first rows and the count of a list past the row cap, asking an analytical table for no more', async () => {
    const rows = Array.from({ length: 40 }, (_, i) => ({
        ...{ id: `p${String(i).padStart(2, '0')}`, region: i % 3 ? 'West' : 'East', amount: (i * 7) % 11 },
        day: `2026-02-0${1 + (i % 6)}`,
    }));
    const world = async (cap: number) => {
        const f = await specFixture(
            [
                {
                    name: 'payments',
                    columns: [
                        { name: 'id', type: 'TEXT' },
                        { name: 'region', type: 'TEXT' },
                        { name: 'amount', type: 'INTEGER' },
                        { name: 'day', type: 'TEXT' },
                    ],
                    rows,
                    settings: [{ column: 'day', kind: 'date' }],
                },
            ],
            { analyticalPerMinute: 100_000 },
            { analyticsQueryMaxRows: cap },
            { engine: 'duckdb' },
        );
        cleanup.push(f.close);
        return f;
    };
    const [capped, exactly, whole] = [await world(10), await world(40), await world(1000)];
    const asked = vi.spyOn(capped.space, 'specAnalyticsQuery');
    for (const spec of [
        {},
        { sort: [{ field: 'amount', dir: 'desc' }] },
        { totals: true, groupBy: [{ field: 'day' }] },
    ]) {
        const all = await whole.run(spec);
        const some = await capped.run(spec);
        expect([some.rows, some.totals, some.truncated]).toEqual([all.rows.slice(0, 10), all.totals, true]);
        // Counted by itself, and only where the answer says how many.
        expect(/count\(\*\)/.test(asked.mock.lastCall![2])).toBe('totals' in spec);
        // More rows than it keeps isn't a list someone asked to be short.
        expect(some).not.toHaveProperty('listedOf');
        expect(asked.mock.lastCall![2]).toMatch(/ LIMIT \S+$/);
        expect(asked.mock.lastCall![3]).toContain(11);
        expect([(await exactly.run(spec)).rows, (await exactly.run(spec)).truncated]).toEqual([all.rows, false]);
        expect(all.truncated).toBe(false);
    }
    // A filtered one is asked as before: DuckDB can't tell how many rows are left to sort.
    const filtered = {
        totals: true,
        filter: { field: 'region', op: 'is', value: 'West' },
        groupBy: [{ field: 'day' }],
    };
    const [west, allWest] = [await capped.run(filtered), await whole.run(filtered)];
    expect(asked.mock.lastCall![2]).not.toMatch(/ LIMIT /);
    expect([west.rows, west.totals, west.truncated]).toEqual([allWest.rows.slice(0, 10), allWest.totals, true]);
    const none = await capped.run({
        totals: true,
        filter: { field: 'region', op: 'is', value: 'Nowhere' },
        groupBy: [{ field: 'day' }],
    });
    expect([none.rows, none.totals, none.truncated]).toEqual([[], { count: 0 }, false]);
    // One row asked of ten kept says ten.
    const few = await capped.run({}, { first: { listed: 1 } });
    expect([few.rows.length, few.listedOf]).toEqual([1, 40]);
});

it('asks for no more than it keeps only where DuckDB sorts for those alone', () => {
    const columns = ['who', 'day'].map((name) => ({ name, type: 'TEXT', notNull: false, primaryKey: false }));
    const table = { name: 'payments', columns: columns.map((c) => ({ ...c, defaultValue: null })) };
    const settings = [{ column: 'day', kind: 'date' as const }];
    const sql = (of: number, spec: Record<string, unknown> = {}, rows = 10_000) => {
        const check = checkSpec({ source: { dataset: 'd', table: 'payments' }, ...spec }, { table, settings } as never);
        expect(check.problems).toEqual([]);
        return compileSpec({
            spec: check.spec!,
            fields: specFields(table.columns, settings),
            table,
            timeZone: 'UTC',
            now: Date.UTC(2026, 1, 1),
            me: 'u_ana',
            dialect: DUCKDB,
            kept: { rows, of },
        }).sql;
    };
    // 10,001 rows are 0.7% of 1,428,715.
    expect(sql(1_428_715)).toMatch(/ LIMIT \S+$/);
    expect(sql(1_428_715)).not.toContain('count(*)');
    const before = sql(1_428_714);
    expect(before).toContain('count(*) OVER () AS c_n');
    expect(before).not.toContain(' LIMIT ');
    // Up to 5,000 at any size.
    expect(sql(10, {}, 4_999)).toMatch(/ LIMIT \S+$/);
    expect(sql(10, {}, 5_000)).not.toContain(' LIMIT ');
    // DuckDB expects fewer rows than a filter or a window leaves.
    for (const spec of [
        { filter: { field: 'who', op: 'is_not_empty' } },
        { window: { between: ['2026-01-01', '2026-01-31'] }, time: { field: 'day' } },
    ]) {
        expect(sql(50_000_000, spec)).not.toContain(' LIMIT ');
    }
});

it('opens a dashboard table’s row to 500 of its rows and says how many there are, and to all of fewer', async () => {
    const f = await rangeWorld(
        cleanup,
        ['West', 'East'].flatMap((region, at) =>
            Array.from({ length: 503 - 13 * at }, (_, i) => payment(`${region}${i}`, '2026-02-01', i, region)),
        ),
    );
    const list = { source: 'pay', sort: [{ field: 'amount_cents', dir: 'desc' }] };
    const table = (detail: Record<string, unknown>) => ({
        ...{ type: 'table', title: 'T', label: { column: 'region', label: 'Region' } },
        query: { source: 'pay', groupBy: [{ field: 'region' }], measures: [{ name: 'n', op: 'count' }] },
        columns: [{ column: 'n', label: 'Payments' }],
        detail: { query: detail, label: { column: 'id', label: 'Payment' } },
    });
    const definition = f.definition({ one: table(list) });
    expect(resultOf(await f.dashboards.preview('alice', definition)).rows).toHaveLength(2);
    const opened = async (region: string) => {
        const { answer } = await f.dashboards.previewDetail('alice', definition, {
            ...{ block: 'one', row: JSON.stringify([region]) },
        });
        return resultOf({ blocks: { one: answer } } as never);
    };
    const west = await opened('West');
    expect([west.rows.length, west.truncated, west.listedOf]).toEqual([500, true, 503]);
    expect([west.rows[0]!.values.id, west.rows.at(-1)!.values.id]).toEqual(['West502', 'West3']);
    const east = await opened('East');
    expect([east.rows.length, east.truncated]).toEqual([490, false]);
    expect(east).not.toHaveProperty('listedOf');
});
