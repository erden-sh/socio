/**
 * A filtered list of a large analytical table whose files aren't small finds which rows it keeps by their places in the
 * table and then reads those (`picksFirst`): the same rows in the same order as read whole, and the places show up
 * nowhere.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { WORKSPACE_OWNER_ID } from '@socio/shared/data-types';

import { ROW_PLACE } from '../src/server/dataspace/analytics/declare.js';
import { checkSpec, specFields } from '../src/server/dataspace/query-spec/check.js';
import { compileSpec, PICKS_FROM } from '../src/server/dataspace/query-spec/compile.js';
import { DUCKDB } from '../src/server/dataspace/query-spec/duckdb.js';

import { PART_COLUMN, specFixture } from './helpers/spec-fixture.js';

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
    vi.restoreAllMocks();
    for (const fn of cleanup.splice(0).reverse()) {
        await fn();
    }
});

const OWNERS = ['u_ana', 'u_ben', null, 'u_gone', ''];
/** 120 payments in files of four months, many alike. */
const ROWS = Array.from({ length: 120 }, (_, i) => ({
    id: `p${(i * 37) % 120}`,
    region: i % 3 ? 'West' : 'East',
    name: [null, 'ada', 'Ada', 'Élan', '', 'bob'][i % 6],
    amount: i % 7 ? i % 4 : null,
    owner: OWNERS[i % 5],
    day: `2026-0${1 + (i % 4)}-0${1 + (i % 6)}`,
}));
const COLUMNS = [
    { name: 'id', type: 'TEXT' as const },
    { name: 'region', type: 'TEXT' as const },
    { name: 'name', type: 'TEXT' as const },
    { name: 'amount', type: 'INTEGER' as const },
    { name: 'owner', type: 'TEXT' as const },
    { name: 'day', type: 'TEXT' as const, analyticalType: 'DATE' },
];
const west = { field: 'region', op: 'is', value: 'West' };

/** `picksFirst`: whether its filtered lists do, few as its rows are. */
async function world(picksFirst: boolean, cap: number, { extra = '', maxBytes = 1_000_000 } = {}) {
    const f = await specFixture(
        [
            {
                name: 'payments',
                columns: [...COLUMNS, ...(extra ? [{ name: extra, type: 'INTEGER' as const }] : [])],
                rows: extra ? ROWS.map((row) => ({ ...row, [extra]: 1 })) : ROWS,
                partitionBy: 'day',
                settings: [
                    { column: 'day', kind: 'date' },
                    { column: 'owner', kind: 'person' },
                ],
            },
        ],
        { analyticalPerMinute: 100_000, picksFirst },
        { analyticsQueryMaxRows: cap, analyticsQueryMaxBytes: maxBytes },
        { engine: 'duckdb' },
    );
    cleanup.push(f.close);
    const asked = vi.spyOn(f.space, 'specAnalyticsQuery');
    return { ...f, asked, sql: () => asked.mock.lastCall![2] };
}

describe('a filtered list of an analytical table', () => {
    it('has the same rows in the same order as read whole, equal values included, with the same keys and count', async () => {
        for (const cap of [10, 1000]) {
            const [before, picked] = [await world(false, cap), await world(true, cap)];
            for (const spec of [
                {},
                { sort: [{ field: 'amount', dir: 'desc' }] },
                { sort: [{ field: 'amount', dir: 'asc' }] },
                { sort: [{ field: 'name', dir: 'asc' }] },
                { sort: [{ field: 'name', dir: 'desc' }] },
                { sort: [{ field: 'owner', dir: 'asc' }] },
                {
                    sort: [
                        { field: 'owner', dir: 'desc' },
                        { field: 'day', dir: 'desc' },
                    ],
                },
                { groupBy: [{ field: 'owner' }], totals: true, sort: [{ field: 'name', dir: 'asc' }] },
                { groupBy: [{ field: 'day' }], totals: true },
                { groupBy: [{ field: 'name' }], sort: [{ field: 'amount', dir: 'desc' }] },
                { filter: { field: 'region', op: 'is', value: 'Nowhere' }, groupBy: [{ field: 'day' }], totals: true },
            ]) {
                const asked = { filter: west, ...spec };
                const [all, some] = [await before.run(asked), await picked.run(asked)];
                expect({ ...some, at: 0, readMs: 0 }, JSON.stringify(spec)).toEqual({ ...all, at: 0, readMs: 0 });
                expect(before.sql()).not.toContain(ROW_PLACE);
                expect(picked.sql()).toContain(`"${ROW_PLACE}"`);
                expect(JSON.stringify(some)).not.toContain(ROW_PLACE);
            }
            // By dates alone: the same rows too; a key is the row's place among all, not among those of these days.
            const dates = {
                time: { field: 'day' },
                window: { between: ['2026-02-02', '2026-03-05'] },
                sort: [{ field: 'amount', dir: 'desc' }],
            };
            const [all, some] = [await before.run(dates), await picked.run(dates)];
            expect(picked.sql()).toContain(`"${ROW_PLACE}"`);
            expect(some.rows.length).toBe(Math.min(cap, 60));
            expect([some.rows.map((row) => row.values), some.truncated]).toEqual([
                all.rows.map((row) => row.values),
                all.truncated,
            ]);
            expect(new Set(some.rows.map((row) => row.key)).size).toBe(some.rows.length);
        }
    });

    it('is read as before where a column has the name DuckDB tells the places by', async () => {
        for (const extra of ['file_index', 'File_Row_Number']) {
            const [before, named] = [await world(false, 10, { extra }), await world(true, 10, { extra })];
            const spec = { filter: west, sort: [{ field: 'amount', dir: 'desc' }] };
            expect((await named.run(spec)).rows).toEqual((await before.run(spec)).rows);
            expect(named.sql()).not.toContain(ROW_PLACE);
        }
    });

    it('is cut at the same row where its bytes are what is too much', async () => {
        for (const maxBytes of [390, 391, 800, 1201, 2000]) {
            const [before, picked] = [await world(false, 1000, { maxBytes }), await world(true, 1000, { maxBytes })];
            for (const spec of [
                { sort: [{ field: 'name', dir: 'asc' }] },
                { groupBy: [{ field: 'owner' }] },
                { groupBy: [{ field: 'owner' }], totals: true },
            ]) {
                const [all, some] = [
                    await before.run({ filter: west, ...spec }),
                    await picked.run({ filter: west, ...spec }),
                ];
                expect([some.rows, some.truncated], `${maxBytes}`).toEqual([all.rows, true]);
            }
        }
    });

    it('counts its places over the files that are left, if any', async () => {
        const [before, picked] = [await world(false, 10), await world(true, 10)];
        const spec = { filter: west, groupBy: [{ field: 'amount' }], totals: true };
        await picked.run(spec);
        const [who, id, sql, params] = picked.asked.mock.lastCall!;
        for (const [now, count] of [
            ['2026-03-10', 40],
            ['2026-09-01', 0],
        ] as const) {
            for (const f of [before, picked]) {
                const path = f.space.datasetPath({ id: f.dataset.id, ownerUserId: WORKSPACE_OWNER_ID });
                expect(f.space.engine.retirePastRetention(path, Date.parse(now), () => 1)).not.toEqual([]);
            }
            const [all, some] = [await before.run(spec), await picked.run(spec)];
            expect([some.rows, some.totals]).toEqual([all.rows, all.totals]);
            expect(some.totals).toEqual({ count });
            // One asked while there still were files finds none as well.
            expect((await picked.space.specAnalyticsQuery(who, id, sql, params)).rows).toHaveLength(
                Math.min(count, 10),
            );
        }
    });

    it('doesn’t show its places in a person’s own SQL or in an error', async () => {
        const f = await world(true, 10);
        const own = (sql: string) => f.space.analyticsQuery({ kind: 'user', userId: 'u_ana' }, f.dataset.id, sql);
        expect((await own('SELECT * FROM payments')).columns).toEqual([
            ...COLUMNS.map(({ name }) => name),
            PART_COLUMN,
        ]);
        await expect(own(`SELECT "${ROW_PLACE}" FROM payments`)).rejects.toThrow('not found');
        for (const ask of [
            own('SELECT row FROM payments'),
            f.space.specAnalyticsQuery('u_ana', f.dataset.id, `SELECT row, "${ROW_PLACE}" FROM payments`, []),
        ]) {
            const error = await ask.then(
                () => undefined,
                (e: Error) => e,
            );
            expect(error?.message).toContain('query failed');
            expect(JSON.stringify([error, error?.message])).not.toContain(ROW_PLACE);
        }
    });
});

it('picks the rows first only of a filtered list of a large table in files that aren’t small, and no statement to copy names them', () => {
    const table = {
        name: 'payments',
        columns: COLUMNS.map(({ name, type }) => ({
            name,
            type,
            notNull: false,
            primaryKey: false,
            defaultValue: null,
        })),
    };
    const settings = [{ column: 'day', kind: 'date' as const }];
    const compiled = (kept: { rows?: number; of?: number; files?: number }, spec: Record<string, unknown> = {}) => {
        const check = checkSpec({ source: { dataset: 'd', table: 'payments' }, filter: west, ...spec }, {
            table,
            settings,
        } as never);
        expect(check.problems).toEqual([]);
        return compileSpec({
            ...{ spec: check.spec!, fields: specFields(table.columns, settings), table },
            ...{ timeZone: 'UTC', now: Date.UTC(2026, 1, 1), me: 'u_ana', dialect: DUCKDB },
            kept: { rows: 10_000, of: PICKS_FROM.rows, files: PICKS_FROM.rows / PICKS_FROM.perFile, ...kept },
        });
    };
    const picks = (...of: Parameters<typeof compiled>) => compiled(...of).sql.includes(ROW_PLACE);
    expect(picks({})).toBe(true);
    expect(compiled({}).steps).toBeUndefined();
    expect(picks({ files: PICKS_FROM.rows / PICKS_FROM.perFile + 1 })).toBe(false);
    expect(picks({ of: PICKS_FROM.rows - 1, files: 1 })).toBe(false);
    expect(picks({ files: 0, of: 0 })).toBe(false);
    // DuckDB picks fewer than a million.
    expect([picks({ rows: 999_998 }), picks({ rows: 999_999 })]).toEqual([true, false]);
    expect(picks({}, { filter: undefined })).toBe(false);
    const figures = compiled({}, { measures: [{ name: 'n', op: 'count' }], groupBy: [{ field: 'day' }] });
    expect([figures.sql, ...figures.steps!.map(({ sql }) => sql)].join()).not.toContain(ROW_PLACE);
});
