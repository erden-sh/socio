/**
 * Grouping by the elements of a JSON array (`groupBy: [{ field, each: true }]`,
 * CB-403): each row counts once under each distinct text or number its
 * array holds, rows with none are in the empty group, and SQLite and
 * DuckDB give the same answer. Measures stay per row, totals count rows
 * once, filters keep their meaning, and specs without `each` are unchanged.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { SpecResult } from '@socio/shared/dataset-query/result';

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

    it('groups text and whole numbers only, the same on both engines, in either order', async () => {
        // JSON text as stored, so no number is rounded on its way in.
        const rows = [
            // Two whole numbers that differ past 2^53: two elements, whichever comes first.
            { id: 1, categories: '[1000000000000000100, 1000000000000000128.0]' },
            { id: 2, categories: '[1000000000000000128.0, 1000000000000000100]' },
            // Decimals are not elements.
            { id: 3, categories: '[1.5, 2.25, -0.5]' },
            // Nor is an infinity: never an error.
            { id: 4, categories: '[1e400]' },
            { id: 5, categories: '[-14531.289023787109, 7]' },
            // Past 64 bits: not an element either.
            { id: 6, categories: '[10000000000000000000, "x"]' },
            { id: 7, categories: '[-9223372036854775808, 9223372036854775807]' },
            // A whole REAL is its digits, the same element as the integer and its text.
            { id: 8, categories: '[1000.0, 1000, "1000"]' },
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
                '1000000000000000100': 2,
                '1000000000000000128': 2,
                '7': 1,
                x: 1,
                '-9223372036854775808': 1,
                '9223372036854775807': 1,
                '1000': 1,
                null: 2,
            });
            const ids = (r: SpecResult) => r.rows.map((row) => Number(row.values.id)).sort((m, n) => m - n);
            const both = async (extra: Parameters<typeof a.run>[1], query: Record<string, unknown> = {}) => {
                const [p, q] = [await a.run(query, extra), await b.run(query, extra)];
                expect(ids(q)).toEqual(ids(p));
                return ids(p);
            };
            // A row's detail by an element: the same rows on both engines.
            const detail = (value: string | null) => both({ exact: [{ field: 'categories', value, each: true }] });
            expect(await detail('1000000000000000128')).toEqual([1, 2]);
            expect(await detail('1000000000000000100')).toEqual([1, 2]);
            expect(await detail('1000')).toEqual([8]);
            expect(await detail('1.5')).toEqual([]);
            expect(await detail(null)).toEqual([3, 4]);
            // The list filters keep their meaning, and an infinity is no item.
            const filter = (op: string, value?: string[]) =>
                both(undefined, { filter: { all: [{ field: 'labels', op, ...(value ? { value } : {}) }] } });
            expect(await filter('has_any_of', ['7', '1000'])).toEqual([5, 8]);
            expect(await filter('has_any_of', ['1.5'])).toEqual([3]);
            expect(await filter('has_any_of', ['inf', 'Inf', 'Infinity'])).toEqual([]);
            expect(await filter('has_all_of', ['1000000000000000100', '7'])).toEqual([]);
            expect(await filter('has_all_of', ['1000000000000000100'])).toEqual([1, 2]);
            // A filter spells a REAL as before (SQLite's text of it), so a large whole REAL isn't its digits there.
            expect(await filter('has_any_of', ['1000000000000000128'])).toEqual([]);
            expect(await filter('has_none_of', ['1000'])).toEqual([1, 2, 3, 4, 5, 6, 7]);
            expect(await filter('is_empty')).toEqual([4]);
            expect(await filter('is_not_empty')).toEqual([1, 2, 3, 5, 6, 7, 8]);
        } finally {
            a.close();
            b.close();
        }
    }, 60_000);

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
