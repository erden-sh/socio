/**
 * Grouping by the elements of a JSON array (`groupBy: [{ field, each: true }]`,
 * CB-403): each row counts once under each distinct text or number its
 * array holds, rows with none are in the empty group, and SQLite and
 * DuckDB give the same answer. Measures stay per row, totals count rows
 * once, filters keep their meaning, and specs without `each` are unchanged.
 */
import { DatabaseSync } from 'node:sqlite';

import { DuckDBInstance } from '@duckdb/node-api';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { SpecResult } from '@socio/shared/dataset-query/result';

import { jsNumber as DUCKDB_NUMBER } from '../src/server/dataspace/query-spec/duckdb.js';
import { jsNumber as sqliteNumber } from '../src/server/dataspace/query-spec/sqlite.js';

import { specFixture, type SpecTable } from './helpers/spec-fixture.js';

const NOW = Date.UTC(2026, 10, 20, 15);

const ROWS: Array<Record<string, unknown>> = [
    { title: 'Bike', price: 100, categories: ['sports', 'outdoor'] },
    // A duplicate within a row counts once.
    { title: 'Tent', price: 200, categories: ['outdoor', 'outdoor', 'camping'] },
    { title: 'Ball', price: 10, categories: ['sports'] },
    { title: 'Lamp', price: 30, categories: [] },
    { title: 'Desk', price: 50, categories: null },
    // Numbers are elements too, spelled as text; booleans and nulls are not.
    { title: 'Mug', price: 5, categories: [7, 'kitchen', true, null] },
    // Not an array of scalars: in the empty group, not an error.
    { title: 'Sofa', price: 400, categories: '{"room":"living"}' },
    { title: 'Rug', price: 60, categories: [['outdoor'], 'home'] },
    { title: 'Chair', price: 40, categories: [{ name: 'home' }] },
    { title: 'Vase', price: 15, categories: '"home"' },
];

const TABLE = (rows: Array<Record<string, unknown>>): SpecTable => ({
    name: 'listings',
    columns: [
        { name: 'id', type: 'INTEGER' },
        { name: 'title', type: 'TEXT' },
        { name: 'price', type: 'INTEGER' },
        { name: 'categories', type: 'JSON' },
        { name: 'tags', type: 'JSON' },
    ],
    rows: rows.map((r, i) => ({ id: i + 1, ...r })),
});

let sqlite: Awaited<ReturnType<typeof specFixture>>;
let duck: Awaited<ReturnType<typeof specFixture>>;
beforeAll(async () => {
    sqlite = await specFixture([TABLE(ROWS)], { now: () => NOW });
    duck = await specFixture([TABLE(ROWS)], { now: () => NOW }, {}, { engine: 'duckdb' });
}, 120_000);
afterAll(() => {
    sqlite?.close();
    duck?.close();
});

function comparable(r: SpecResult) {
    const { engine: _e, at: _a, cached: _c, ...rest } = r;
    return rest;
}

async function both(spec: Record<string, unknown>) {
    const a = await sqlite.run(spec);
    const b = await duck.run(spec);
    expect(a.engine).toBe('sqlite');
    expect(b.engine).toBe('duckdb');
    expect(comparable(b)).toEqual(comparable(a));
    return a;
}

const groups = (r: SpecResult, field = 'categories', measure = 'n') =>
    Object.fromEntries(r.rows.map((row) => [String(row.values[field]), row.values[measure]]));

const byElement = { field: 'categories', each: true } as const;
const count = { name: 'n', op: 'count' } as const;

describe('grouping by the elements of a JSON array', () => {
    it('counts each row once under each distinct element, the same on both engines', async () => {
        const r = await both({ groupBy: [byElement], measures: [count] });
        expect(groups(r)).toEqual({
            camping: 1,
            kitchen: 1,
            outdoor: 2,
            sports: 2,
            '7': 1,
            // Empty, null and non-array values (an object, nested arrays, a JSON string).
            null: 6,
        });
        // The groups add up to more than the rows.
        expect(r.rows.reduce((s, row) => s + Number(row.values.n), 0)).toBeGreaterThan(ROWS.length);
    });

    it('sorts by count to give the top categories, measures per row', async () => {
        const r = await both({
            groupBy: [byElement],
            measures: [
                count,
                { name: 'total', op: 'sum', field: 'price' },
                { name: 'mean', op: 'avg', field: 'price' },
            ],
            sort: [
                { field: 'n', dir: 'desc' },
                { field: 'categories', dir: 'asc' },
            ],
        });
        // The rows with no element come first here (six of them), then the top categories.
        expect(r.rows.slice(0, 4).map((row) => row.values.categories)).toEqual([null, 'outdoor', 'sports', '7']);
        const outdoor = r.rows.find((row) => row.values.categories === 'outdoor')!;
        // Bike and Tent: the Tent's duplicate is counted once.
        expect(outdoor.values).toMatchObject({ n: 2, total: 300, mean: 150 });
    });

    it('totals count the rows once, not once per element', async () => {
        const r = await both({ groupBy: [byElement], measures: [count], totals: true });
        expect(r.totals?.n).toBe(ROWS.length);
    });

    it('subtotals by another field read the rows once as well', async () => {
        const r = await both({
            groupBy: [byElement, { field: 'title' }],
            filter: {
                any: [
                    { field: 'title', op: 'is', value: 'Bike' },
                    { field: 'title', op: 'is', value: 'Tent' },
                ],
            },
            measures: [count],
            totals: true,
        });
        expect(r.totals?.n).toBe(2);
        expect(r.rows.filter((row) => row.values.categories === 'outdoor')).toHaveLength(2);
        const totals = (rows: Array<{ values: Record<string, unknown> }>, key: string) =>
            Object.fromEntries(rows.map((row) => [String(row.values[key]), row.values.n]));
        // By element: the rows holding it once, whatever the titles.
        expect(totals(r.subtotals!.categories!, 'categories')).toEqual({ camping: 1, outdoor: 2, sports: 1 });
        // By title: each row once, not once per element (Tent holds three, one of them twice).
        expect(totals(r.subtotals!.title!, 'title')).toEqual({ Bike: 1, Tent: 1 });
    });

    it('keeps a filter on the same field as before: rows, not elements', async () => {
        const r = await both({
            groupBy: [byElement],
            filter: { all: [{ field: 'categories', op: 'is_empty' }] },
            measures: [count],
        });
        // A JSON field's empty is null or '' (Desk), as before; `[]` is a value.
        expect(groups(r)).toEqual({ null: 1 });
    });

    it('answers a spec without "each" exactly as before', async () => {
        const spec = { groupBy: [{ field: 'title' }], measures: [count], sort: [{ field: 'title', dir: 'asc' }] };
        const r = await both(spec);
        expect(r.rows).toHaveLength(ROWS.length);
        expect(r.columns.find((c) => c.name === 'title')?.kind).toBe('text');
    });

    it('narrows a row detail to the rows holding the element', async () => {
        const ids = (r: SpecResult) => r.rows.map((row) => row.values.id).sort((x, y) => Number(x) - Number(y));
        for (const f of [sqlite, duck]) {
            expect(ids(await f.run({}, { exact: [{ field: 'categories', value: 'outdoor', each: true }] }))).toEqual([
                1, 2,
            ]);
            expect(ids(await f.run({}, { exact: [{ field: 'categories', value: '7', each: true }] }))).toEqual([6]);
            expect(ids(await f.run({}, { exact: [{ field: 'categories', value: null, each: true }] }))).toEqual([
                4, 5, 7, 8, 9, 10,
            ]);
        }
    });

    it('skips invalid JSON for the row instead of failing', async () => {
        const rows = [
            { id: 1, categories: '["a", "b"]' },
            { id: 2, categories: 'not json [' },
        ];
        const f = await specFixture([TABLE(rows)], { now: () => NOW });
        try {
            const r = await f.run({ groupBy: [byElement], measures: [count] });
            expect(groups(r)).toEqual({ a: 1, b: 1, null: 1 });
        } finally {
            f.close();
        }
    });

    it('spells numbers alike on both engines, for groups, details and list filters', async () => {
        // JSON text as stored, so no number is rounded on its way in.
        const rows = [
            // Past BIGINT: a REAL, spelled as JavaScript spells it, so the same text as its digits.
            { id: 1, categories: '[10000000000000000000, "10000000000000000000"]' },
            { id: 2, categories: '[1.50, 1e2, -5, -2.5, 2.5e-7, 9007199254740993, 1e300, -10000000000000000000]' },
            { id: 3, categories: '["1.5", 100, -5.0]' },
            // A REAL that needs 17 digits: SQLite's own text is 1.2026614015030499e+19, JavaScript's this one.
            { id: 4, categories: '[12026614015030499391, "1.2026614015030499e+19", "12026614015030500000"]' },
            { id: 5, categories: '[0.30000000000000004, 0.1, 1e21, 1e-7]' },
        ];
        const table = (r: typeof rows): SpecTable => ({
            ...TABLE(r),
            // The same arrays as a list field, for the list filters.
            columns: [...TABLE(r).columns, { name: 'labels', type: 'JSON' }],
            rows: r.map((row) => ({ ...row, labels: row.categories })),
            settings: [{ column: 'labels', kind: 'multi_select' }],
        });
        const a = await specFixture([table(rows)], { now: () => NOW });
        const b = await specFixture([table(rows)], { now: () => NOW }, {}, { engine: 'duckdb' });
        try {
            const spec = { groupBy: [byElement], measures: [count] };
            const [x, y] = [await a.run(spec), await b.run(spec)];
            expect(comparable(y)).toEqual(comparable(x));
            expect(groups(x)).toEqual({
                '10000000000000000000': 1,
                '1.5': 2,
                '100': 2,
                '-5': 2,
                '-2.5': 1,
                '2.5e-7': 1,
                '9007199254740993': 1,
                '1e+300': 1,
                '-10000000000000000000': 1,
                '12026614015030500000': 1,
                '1.2026614015030499e+19': 1,
                '0.30000000000000004': 1,
                '0.1': 1,
                '1e+21': 1,
                '1e-7': 1,
            });
            const ids = (r: SpecResult) => r.rows.map((row) => Number(row.values.id)).sort((m, n) => m - n);
            const both = async (extra: Parameters<typeof a.run>[1], query: Record<string, unknown> = {}) => {
                const [p, q] = [await a.run(query, extra), await b.run(query, extra)];
                expect(ids(q)).toEqual(ids(p));
                return ids(p);
            };
            // A row's detail by an element: the same rows on both engines.
            const detail = (value: string) => both({ exact: [{ field: 'categories', value, each: true }] });
            expect(await detail('10000000000000000000')).toEqual([1]);
            expect(await detail('12026614015030500000')).toEqual([4]);
            expect(await detail('1.2026614015030499e+19')).toEqual([4]);
            expect(await detail('100')).toEqual([2, 3]);
            expect(await detail('1.5')).toEqual([2, 3]);
            expect(await detail('-5')).toEqual([2, 3]);
            expect(await detail('2.5e-7')).toEqual([2]);
            expect(await detail('0.30000000000000004')).toEqual([5]);
            // The list filters read the items as the grouping does.
            const filter = (op: string, value: string[]) =>
                both(undefined, { filter: { all: [{ field: 'labels', op, value }] } });
            expect(await filter('has_any_of', ['12026614015030500000'])).toEqual([4]);
            expect(await filter('has_any_of', ['1e+21', '2.5e-7'])).toEqual([2, 5]);
            expect(await filter('has_all_of', ['1.5', '100', '-5'])).toEqual([2, 3]);
            expect(await filter('has_all_of', ['10000000000000000000', '1.2026614015030499e+19'])).toEqual([]);
            expect(await filter('has_none_of', ['100', '0.1'])).toEqual([1, 4]);
            expect(await filter('has_none_of', ['1.0e+19', '1.2026614015030499e+19'])).toEqual([1, 2, 3, 5]);
        } finally {
            a.close();
            b.close();
        }
    }, 60_000);

    it('spells thousands of numbers the same in SQLite and DuckDB, as JavaScript does up to 15 digits', async () => {
        // A fixed pseudo-random draw: any double's bits, and decimals of 1 to 17 digits.
        let seed = 403;
        const next = () => {
            seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
            return seed;
        };
        const values: number[] = [
            0.1,
            1 / 3,
            0.1 + 0.2,
            5e-324,
            1.7976931348623157e308,
            2 ** 63,
            6925950000,
            49.47,
            -0,
        ];
        const view = new DataView(new ArrayBuffer(8));
        for (let i = 0; i < 1500; i++) {
            view.setUint32(0, next());
            view.setUint32(4, next());
            const v = view.getFloat64(0);
            if (Number.isFinite(v)) {
                values.push(v);
            }
            const digits = 1 + (next() % 17);
            const decimal = Number(((next() / 2 ** 32) * 10 ** ((next() % 30) - 10)).toPrecision(digits));
            values.push(i % 3 ? decimal : -decimal);
        }
        const sqlite = new DatabaseSync(':memory:');
        const one = sqlite.prepare(`SELECT ${sqliteNumber('?1')} AS t`);
        const instance = await DuckDBInstance.create(':memory:');
        const connection = await instance.connect();
        try {
            const literal = (v: number) => `CAST('${Object.is(v, -0) ? '-0.0' : String(v)}' AS DOUBLE)`;
            const duck: string[] = [];
            for (let i = 0; i < values.length; i += 500) {
                const part = values.slice(i, i + 500);
                const sql = `SELECT ${DUCKDB_NUMBER('v')} AS t FROM (VALUES ${part.map((v, j) => `(${j}, ${literal(v)})`).join(', ')}) AS q(j, v) ORDER BY j`;
                const read = (await (await connection.run(sql)).getRowObjectsJson()) as Array<{ t: string }>;
                duck.push(...read.map((r) => r.t));
            }
            let short = 0;
            values.forEach((v, i) => {
                const text = (one.get(v) as { t: string }).t;
                expect(duck[i], String(v)).toBe(text);
                // Up to 15 digits the shortest decimal is unique: JavaScript's.
                if (Number(v.toPrecision(15)) === v) {
                    short++;
                    expect(text, String(v)).toBe(String(v));
                }
            });
            expect(short).toBeGreaterThan(1000);
        } finally {
            sqlite.close();
            connection.closeSync();
            instance.closeSync();
        }
    }, 120_000);

    it('refuses "each" on a field that is not JSON, in a view, or twice', async () => {
        const said = async (spec: Record<string, unknown>) =>
            (await sqlite.refusal(spec))?.map((p) => p.message).join(' ') ?? '';
        expect(await said({ groupBy: [{ field: 'title', each: true }], measures: [count] })).toMatch(
            /"each" groups a JSON field/,
        );
        expect(await said({ groupBy: [byElement] })).toMatch(/needs an aggregate/);
        // A time bucket or comparison windows make it an aggregate too.
        expect(await said({ groupBy: [byElement], windows: ['ytd'] })).not.toMatch(/needs an aggregate/);
        const twice = await said({ groupBy: [byElement, { field: 'tags', each: true }], measures: [count] });
        expect(twice).toMatch(/one field at most/);
        expect(twice).not.toMatch(/listed twice/);
        expect(
            await said({ groupBy: [{ field: 'categories', each: true, bucket: 'month' }], measures: [count] }),
        ).toMatch(/takes no bucket/);
        // Without "each", a JSON field still can't be grouped on, and the problem says how.
        expect(await said({ groupBy: [{ field: 'categories' }], measures: [count] })).toMatch(/add "each": true/);
    });
});
