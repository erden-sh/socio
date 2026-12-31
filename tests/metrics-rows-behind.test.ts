/**
 * The rows behind a metric's figure (`FigureMeasures.behind`): the same dates,
 * filter and verified rows as the figure, on both engines, with exact amounts.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { SpecResult } from '@socio/shared/dataset-query/result';
import type { BaseMeasure, FigureMeasures } from '@socio/shared/dataset-query/spec';
import { readFigure, rowCounts, takesAmounts } from '@socio/shared/metrics/figure';
import { addAmounts, exactAmount, rowsBehind } from '@socio/shared/metrics/rows-behind';

import { missingQuestions } from '../src/server/dashboards/missing-questions.js';
import { SpecRunner } from '../src/server/dataspace/query-spec/run.js';
import { SQLITE } from '../src/server/dataspace/query-spec/sqlite.js';

import { specFixture, type SpecTable } from './helpers/spec-fixture.js';

const DAY = { from: '2026-11-01', to: '2026-11-30' };
const row = (id: number, more: Record<string, unknown> = {}) => ({
    id,
    paid_on: '2026-11-10',
    entered_on: '2026-11-20',
    region: 'West',
    kind: 'charge',
    cents: 1000 + id,
    price: 0.1,
    made_at: `2026-11-${String(id).padStart(2, '0')}T${id % 2 ? '18:20' : '18:10'}:00Z`,
    is_test: false,
    ...more,
});
const ROWS = [
    row(1, { paid_on: '2026-11-03', precise: '1234567890123456.78', note: 'x'.repeat(2_000) }),
    row(2, { paid_on: '2026-11-30', price: 0.2 }),
    row(3, { kind: 'refund', cents: 300, paid_on: '2026-11-12', precise: '1234567890123456.79' }),
    row(4, { cents: null, price: null, paid_on: '2026-11-29' }),
    row(5, { is_test: true }),
    row(6, { paid_on: '2026-10-31' }),
    row(7, { paid_on: '2026-12-01' }),
    // Neither a charge nor a refund: no sum takes it.
    row(8, { kind: 'note' }),
    row(9, { region: 'East', paid_on: '2026-11-04', precise: '1234567890123456.77' }),
    // No main date: it counts on the day it was entered.
    row(10, { paid_on: null }),
];
/** The same made-up numbers each time (mulberry32). */
function numbers(seed: number) {
    const next = () => {
        seed = (seed + 0x6d2b79f5) | 0;
        let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
    };
    return { next, pick: <T>(all: readonly T[]): T => all[Math.floor(next() * all.length)]! };
}
const READERS = ['u_ana', 'u_ben'];
/** Rows that lack one amount, the other, both or none. */
const MANY = (({ next, pick }) =>
    Array.from({ length: 60 }, (_, i) => ({
        id: i + 1,
        paid_on: next() < 0.1 ? null : `2026-11-${String(1 + Math.floor(next() * 30)).padStart(2, '0')}`,
        entered_on: `2026-11-${String(1 + Math.floor(next() * 30)).padStart(2, '0')}`,
        kind: pick(['charge', 'refund']),
        region: pick(['East', 'West']),
        owner: pick(READERS),
        cents: next() < 0.3 ? null : 100 + i,
        price: next() < 0.3 ? null : 0.5,
    })))(numbers(7));
const of = (kind: string) => ({ field: 'kind', op: 'is', value: kind });

const PAYMENTS: SpecTable = {
    name: 'payments',
    columns: [
        { name: 'id', type: 'INTEGER', primaryKey: true },
        { name: 'paid_on', type: 'TEXT', analyticalType: 'DATE' },
        { name: 'entered_on', type: 'TEXT', analyticalType: 'DATE' },
        { name: 'made_at', type: 'DATETIME' },
        { name: 'region', type: 'TEXT' },
        { name: 'kind', type: 'TEXT' },
        { name: 'cents', type: 'INTEGER' },
        { name: 'price', type: 'NUMERIC' },
        { name: 'precise', type: 'TEXT', analyticalType: 'DECIMAL(18,2)' },
        { name: 'note', type: 'TEXT' },
        { name: 'is_test', type: 'BOOLEAN' },
    ],
    rows: ROWS,
    settings: [
        { column: 'paid_on', kind: 'date' },
        { column: 'entered_on', kind: 'date' },
    ],
};

describe.each(['sqlite', 'duckdb'] as const)('on %s', (engine) => {
    let f: Awaited<ReturnType<typeof specFixture>>;
    beforeAll(async () => {
        f = await specFixture(
            [
                PAYMENTS,
                {
                    name: 'many',
                    columns: [
                        { name: 'id', type: 'INTEGER', primaryKey: true },
                        { name: 'paid_on', type: 'TEXT', analyticalType: 'DATE' },
                        { name: 'entered_on', type: 'TEXT', analyticalType: 'DATE' },
                        { name: 'kind', type: 'TEXT' },
                        { name: 'region', type: 'TEXT' },
                        { name: 'owner', type: 'TEXT' },
                        { name: 'cents', type: 'INTEGER' },
                        { name: 'price', type: 'NUMERIC' },
                    ],
                    rows: MANY,
                    settings: [
                        { column: 'paid_on', kind: 'date' },
                        { column: 'entered_on', kind: 'date' },
                        { column: 'owner', kind: 'person' },
                    ],
                },
            ],
            { analyticalPerMinute: 100_000 },
            {},
            { engine },
        );
    });
    afterAll(() => f.close());

    const measures = [
        { name: 'charges', op: 'sum', field: 'cents', where: of('charge') },
        { name: 'refunds', op: 'sum', field: 'cents', where: of('refund') },
        { name: 'rows_1', op: 'count' },
    ];
    const base = {
        measures,
        time: { field: 'paid_on' },
        window: { between: [DAY.from, DAY.to] },
        filter: { field: 'is_test', op: 'is', value: false },
    };
    const behind = async (query: object, names: string[], limit = 500, exact?: never, lacking?: string[]) =>
        rowsBehind(
            (await f.run({ ...base, source: { dataset: f.dataset.id, table: 'payments' }, ...query } as never, {
                figure: { behind: { measures: names, limit, ...(lacking ? { lacking } : {}) } },
                ...(exact ? { exact } : {}),
            })) as SpecResult,
        );
    const ids = (rows: { values: Record<string, unknown> }[]) => rows.map(({ values }) => values.id);

    it('gives the rows its sums take, the newest first, and those without an amount last', async () => {
        const { rows, total, truncated, columns } = await behind({}, ['charges', 'refunds']);
        expect(ids(rows)).toEqual([2, 3, 9, 1, 4]);
        expect(rows.map(({ brings }) => brings)).toEqual([
            { charges: '1002' },
            { refunds: '300' },
            { charges: '1009' },
            { charges: '1001' },
            { charges: null },
        ]);
        expect(rows.map(({ counted }) => counted)).toEqual([true, true, true, true, false]);
        expect([total, truncated]).toEqual([{ rows: 5, counted: 4 }, false]);
        expect(columns.map(({ name }) => name)).toEqual(expect.arrayContaining(['id', 'cents', 'is_test']));
        // The same rows the figure adds up.
        const { totals } = (await f.run({
            ...base,
            source: { dataset: f.dataset.id, table: 'payments' },
            totals: true,
        } as never)) as SpecResult;
        const sum = (name: string) => addAmounts(rows.flatMap(({ brings }) => brings[name] ?? []));
        expect([sum('charges'), sum('refunds')]).toEqual([String(totals!.charges), String(totals!.refunds)]);
    });

    it('gives the first ones past its limit, and says that there are more', async () => {
        const cut = await behind({}, ['charges', 'refunds'], 2);
        // SQLite would take too long to count many: it says there are more.
        const all = engine === 'duckdb' ? { rows: 5, counted: 4 } : undefined;
        expect([ids(cut.rows), cut.total, cut.truncated]).toEqual([[2, 3], all, true]);
        const whole = await behind({}, ['charges', 'refunds'], 5);
        expect([whole.rows.length, whole.total, whole.truncated]).toEqual([5, { rows: 5, counted: 4 }, false]);
        const none = await behind({ window: { between: ['2020-01-01', '2020-01-31'] } }, ['charges']);
        expect([none.rows, none.total, none.truncated]).toEqual([[], { rows: 0, counted: 0 }, false]);
    });

    it('gives only the rows without an amount when asked to, which a long list may not reach', async () => {
        const lacking = (names: string[], query: object = {}, limit = 500) =>
            behind(query, names, limit, undefined, names);
        const some = await lacking(['charges', 'refunds']);
        expect([ids(some.rows), some.total, some.truncated]).toEqual([[4], { rows: 1, counted: 0 }, false]);
        expect(some.rows[0]).toMatchObject({ brings: { charges: null }, counted: false });
        // Not reached among all of them.
        expect(ids((await behind({}, ['charges', 'refunds'], 2)).rows)).not.toContain(4);
        expect(ids((await lacking(['charges', 'refunds'], {}, 1)).rows)).toEqual([4]);
        // Of the measure it is asked for alone, and none of a count, which has no amounts.
        expect((await lacking(['refunds'])).rows).toEqual([]);
        expect((await lacking(['rows_1'])).rows).toEqual([]);
        // In the figure's own dates and filter.
        expect((await lacking(['charges'], { window: { between: ['2026-11-01', '2026-11-28'] } })).rows).toEqual([]);
    });

    /** As `who`, who reads what Ana does: only "me" is another person. */
    const asReader = (who: string) => {
        const { sources } = f;
        const ana = <T extends string | { userId: string }>(actor: T): T =>
            (typeof actor === 'string' ? 'u_ana' : { ...(actor as object), userId: 'u_ana' }) as T;
        const runner = new SpecRunner(
            {
                ...sources,
                detailFor: (_who, id) => sources.detailFor('u_ana', id),
                datasetVersion: (_who, id) => sources.datasetVersion('u_ana', id),
                query: (actor, ...more) => sources.query(ana(actor), ...more),
                specAnalyticsQuery: (actor, ...more) => sources.specAnalyticsQuery!(ana(actor), ...more),
            },
            { perMinute: 100_000, analyticalPerMinute: 100_000 },
        );
        return async (spec: object, figure: FigureMeasures) => {
            const more = [undefined, undefined, undefined, figure] as const;
            const answer = await runner.run(who, { spec: spec as never, fresh: true }, 'view', 'person', ...more);
            expect(answer).not.toHaveProperty('ok');
            return answer as SpecResult;
        };
    };

    it('lists exactly the rows each amount’s count and name are of, whatever a metric is made of and whoever asks', async () => {
        const { next, pick } = numbers(20_261_231);
        const maybe = (key: string, all: readonly object[]) => (next() < 0.5 ? { [key]: pick(all) } : {});
        const mine = { field: 'owner', op: 'is', value: { $me: true } };
        const wheres = [of('charge'), of('refund'), { field: 'region', op: 'is', value: 'East' }, mine];
        const windows = ['2026-11-01', '2026-11-15'].map((from) => ({ between: [from, '2026-11-30'] }));
        const times = ['paid_on', { coalesce: ['paid_on', 'entered_on'] }];
        /** By name, the rows it was given with: of whichever metric, and for whom. */
        const named = new Map<string, string>();
        let [again, several, unlike] = [0, 0, 0];
        for (let n = 0; n < (engine === 'duckdb' ? 12 : 60); n++) {
            const made = Array.from({ length: 1 + Math.floor(next() * 3) }, (_, i) => ({
                name: `m${i}`,
                op: pick(['sum', 'sum', 'avg', 'min', 'max', 'count', 'count_distinct']),
                field: pick(['cents', 'price']),
                ...maybe('where', wheres),
                ...maybe('verified', [of('charge')]),
            })) as BaseMeasure[];
            const names = made.map(({ name }) => name);
            const query = {
                time: { field: pick(times) },
                window: pick(windows),
                ...maybe('filter', [mine, wheres[2]!]),
                source: { dataset: f.dataset.id, table: 'many', ...maybe('verified', [wheres[2]!]) },
            };
            const { counts, rows, amounts } = rowCounts(made, { add: names }, new Set(names), []);
            const counted = { rows, amounts: amounts! };
            const lists: string[] = [];
            for (const me of READERS) {
                const run = asReader(me);
                const { totals } = await run(
                    { ...query, measures: [...made, ...counts], totals: true },
                    { zeroFilled: [], rows, amounts: Object.values(amounts!) },
                );
                const said = readFigure('m', 'flow', counted, { ...totals, m: 1 }).missing ?? [];
                const at = { today: '2026-12-10', me, state: 'v1' };
                const questions = missingQuestions(counted, { ...query, measures: made } as never, at);
                expect(Object.keys(questions)).toEqual(made.filter(takesAmounts).map(({ name }) => name));
                const about = JSON.stringify({ me, made, query });
                const list = async (lacking: string[]) =>
                    rowsBehind(
                        await run({ ...query, measures: made }, { behind: { measures: names, limit: 500, lacking } }),
                    );
                const each = new Set<unknown>();
                for (const { name, ...one } of made) {
                    const listed = await list([name]);
                    // A smallest or largest amount has them in another order.
                    const found = ids(listed.rows).sort((a, b) => Number(a) - Number(b));
                    const count = said.find(({ measure }) => measure === name)?.rows ?? 0;
                    expect([about, name, found.length, listed.total!.rows]).toEqual([about, name, count, count]);
                    expect(listed.rows.every(({ brings }) => brings[name] === null)).toBe(true);
                    found.forEach((id) => each.add(id));
                    if (!takesAmounts(one)) {
                        continue;
                    }
                    const [key, of] = [questions[name]!, JSON.stringify(found)];
                    again += Number(named.has(key));
                    expect([about, name, named.get(key) ?? of]).toEqual([about, name, of]);
                    named.set(key, of);
                }
                // Of several, each row once.
                const all = ids((await list(names)).rows).sort((a, b) => Number(a) - Number(b));
                expect([about, all.length, new Set(all)]).toEqual([about, each.size, each]);
                several += Number(said.length > 1);
                lists.push(JSON.stringify(all));
            }
            unlike += Number(lists[0] !== lists[1]);
        }
        // It did come to metrics that lack several amounts, to names given twice, and to other rows for another reader.
        expect(Math.min(several, again, unlike)).toBeGreaterThan(engine === 'duckdb' ? 0 : 3);
    }, 120_000);

    it('counts a row on its first date that is there, and narrows to one place', async () => {
        const either = { time: { field: { coalesce: ['paid_on', 'entered_on'] } } };
        expect(ids((await behind(either, ['charges'])).rows)).toEqual([2, 10, 9, 1, 4]);
        const west = [{ field: 'region', value: 'West' }] as never;
        expect(ids((await behind({}, ['charges'], 500, west)).rows)).toEqual([2, 1, 4]);
    });

    it('counts instants on their day in the figure’s zone, as the figure does', async () => {
        // 18:15 UTC is midnight in Kathmandu: odd ids, at 18:20, fall on the day after there.
        for (const timeZone of ['Asia/Kathmandu', 'UTC', 'America/New_York']) {
            const query = {
                time: { field: 'made_at' },
                window: { between: ['2026-11-03', '2026-11-07'] },
                timeZone,
            };
            const { rows, total } = await behind(query, ['charges', 'refunds']);
            const source = { dataset: f.dataset.id, table: 'payments' };
            const { totals } = (await f.run({ ...base, source, ...query, totals: true } as never)) as SpecResult;
            const sum = (name: string) => addAmounts(rows.flatMap(({ brings }) => brings[name] ?? []));
            expect([timeZone, sum('charges'), sum('refunds')]).toEqual([
                timeZone,
                String(totals!.charges ?? 0),
                String(totals!.refunds ?? 0),
            ]);
            expect(ids(rows)).toEqual(timeZone === 'Asia/Kathmandu' ? [6, 3, 4] : [7, 6, 3, 4]);
            expect(total).toEqual({ rows: rows.length, counted: rows.length - 1 });
        }
    });

    it('leaves out what a verified figure does, and starts an extreme with its amount', async () => {
        const verified = {
            source: {
                dataset: f.dataset.id,
                table: 'payments',
                verified: { field: 'region', op: 'is', value: 'West' },
            },
        };
        expect(ids((await behind(verified, ['charges'])).rows)).toEqual([2, 1, 4]);
        const extreme = (op: string) => behind({ measures: [{ name: 'm', op, field: 'cents' }] }, ['m']);
        expect(ids((await extreme('max')).rows)).toEqual([9, 8, 2, 1, 3, 4]);
        expect(ids((await extreme('min')).rows)).toEqual([3, 1, 2, 8, 9, 4]);
    });

    it('gives decimals digit for digit, and one for a counted row', async () => {
        const priced = await behind({ measures: [{ name: 'p', op: 'sum', field: 'price' }] }, ['p']);
        expect(priced.rows.map(({ brings }) => brings.p)).toEqual(['0.2', '0.1', '0.1', '0.1', '0.1', null]);
        expect(addAmounts(priced.rows.flatMap(({ brings }) => brings.p ?? []))).toBe('0.6');
        if (engine === 'duckdb') {
            // More digits than a floating-point number holds.
            const precise = async (op: string) =>
                (await behind({ measures: [{ name: 'p', op, field: 'precise' }] }, ['p'])).rows.map((r) => r.brings.p);
            const [low, mid, high] = ['77', '78', '79'].map((cents) => `1234567890123456.${cents}`);
            // By day, whichever amount; by amount, though all three are the same rounded.
            expect((await precise('sum')).slice(0, 4)).toEqual([high, low, mid, null]);
            expect((await precise('max')).slice(0, 4)).toEqual([high, mid, low, null]);
            expect((await precise('min')).slice(0, 4)).toEqual([low, mid, high, null]);
        }
        const counted = await behind({ measures: [{ name: 'n', op: 'count', field: 'cents' }] }, ['n']);
        expect(counted.rows.map(({ brings }) => brings.n)).toEqual(['1', '1', '1', '1', '1', null]);
    });
});

it('says it holds more, never that there are none, when the rows are past what one answer may hold', async () => {
    const table = {
        name: 'notes',
        columns: [
            { name: 'id', type: 'INTEGER' as const, primaryKey: true },
            { name: 'note', type: 'TEXT' as const },
        ],
        rows: [1, 2, 3].map((id) => ({ id, note: 'x'.repeat(id === 3 ? 3_000 : 600) })),
    };
    const f = await specFixture([table], {}, { queryMaxBytes: 1_500 });
    try {
        const ask = (dir: 'min' | 'max') =>
            f.run(
                {
                    source: { dataset: f.dataset.id, table: 'notes' },
                    measures: [{ name: 'm', op: dir, field: 'id' }],
                } as never,
                { figure: { behind: { measures: ['m'], limit: 500 } } },
            );
        const cut = rowsBehind((await ask('min')) as SpecResult);
        expect([cut.rows.length, cut.total, cut.truncated]).toEqual([2, undefined, true]);
        await expect(ask('max')).rejects.toMatchObject({ status: 413 });
    } finally {
        f.close();
    }
});

it('says there are more when a list is as long as any answer may be', async () => {
    const table = {
        name: 'notes',
        columns: [{ name: 'id', type: 'INTEGER' as const, primaryKey: true }],
        rows: [1, 2, 3].map((id) => ({ id })),
    };
    const f = await specFixture([table], {}, { queryMaxRows: 2 });
    try {
        const source = { dataset: f.dataset.id, table: 'notes' };
        const measures = [{ name: 'm', op: 'min', field: 'id' }];
        const figure = { behind: { measures: ['m'], limit: 2 } };
        const cut = rowsBehind((await f.run({ source, measures } as never, { figure })) as SpecResult);
        expect([cut.rows.length, cut.total, cut.truncated]).toEqual([2, undefined, true]);
    } finally {
        f.close();
    }
});

it('writes and adds amounts without rounding', () => {
    const cases: Array<[number | string, string]> = [
        [0.1, '0.1'],
        [-12.5, '-12.5'],
        [1e21, '1000000000000000000000'],
        [1.5e-7, '0.00000015'],
        [-0, '0'],
        ['9007199254740993', '9007199254740993'],
        ['12.10', '12.1'],
        ['-0.05', '-0.05'],
        ['2026-11-01', '2026-11-01'],
    ];
    expect(cases.map(([value]) => exactAmount(value))).toEqual(cases.map(([, text]) => text));
    expect([exactAmount(null), exactAmount(true)]).toEqual([null, 'true']);
    expect(addAmounts([])).toBe('0');
    expect(addAmounts(['1', '2026-11-01'])).toBe('NaN');
    expect(addAmounts(['0.1', '0.2', '-0.05'])).toBe('0.25');
    expect(addAmounts(['9007199254740993', '0.01', '-0.01', '1'])).toBe('9007199254740994');
});

it.each(['sqlite', 'duckdb'] as const)(
    'decides over all rows what it is asked to, though it gives only some: %s',
    async (engine) => {
        const f = await specFixture([PAYMENTS], {}, {}, { engine });
        const real = { field: 'is_test', op: 'is', value: false };
        const measures = ['charge', 'refund'].map((kind) => ({
            name: `${kind}s`,
            op: 'sum',
            field: 'cents',
            where: of(kind),
        }));
        const ids = (rows: { values: Record<string, unknown> }[]) => rows.map(({ values }) => values.id);
        try {
            const run = async (of: object, limit = 2, query: object = {}) => {
                const spec = { measures, filter: real, source: { dataset: f.dataset.id, table: 'payments' }, ...query };
                const figure = { behind: { measures: ['charges', 'refunds'], limit, ...of } };
                const { rows, total, truncated, by, same } = rowsBehind(
                    (await f.run(spec as never, { figure })) as SpecResult,
                );
                return { ids: ids(rows), total, truncated, by, same };
            };
            // Row 10 wasn't paid on a day, so not all of them have that date: they go by the next one.
            const all = { rows: 8, counted: 7 };
            expect(await run({ oldest: ['paid_on', 'made_at', 'entered_on'] })).toEqual({
                ...{ ids: [1, 2], total: all, truncated: true, by: 'made_at', same: undefined },
            });
            // Of those that have it, by it: the oldest are given, however many there are.
            const paid = { filter: { all: [real, { field: 'paid_on', op: 'is_not_empty' }] } };
            expect(await run({ oldest: ['paid_on', 'made_at'] }, 2, paid)).toMatchObject({
                ids: [6, 1],
                by: 'paid_on',
            });
            // The one without an amount stays last.
            expect((await run({ oldest: ['paid_on'] }, 500, paid)).ids).toEqual([6, 1, 9, 3, 2, 7, 4]);
            // None of them all have: in the order as ever, and it says so by naming none.
            expect(await run({ oldest: ['paid_on'] }, 500)).toMatchObject({ by: undefined, total: all });
            // One value in all of them, or only in those given.
            expect(await run({ same: 'region' })).toMatchObject({ same: undefined, total: all });
            const west = { filter: { all: [real, { field: 'region', op: 'is', value: 'West' }] } };
            expect(await run({ same: 'region' }, 2, west)).toMatchObject({ same: true, truncated: true });
            expect(await run({ same: 'note' }, 500)).toMatchObject({ same: undefined });
            const nothing = { filter: { field: 'region', op: 'is', value: 'North' } };
            expect(await run({ oldest: ['made_at'], same: 'region' }, 2, nothing)).toMatchObject({
                ids: [],
                by: undefined,
            });
        } finally {
            f.close();
        }
    },
);

it.each(['sqlite', 'duckdb'] as const)(
    'gives the rows that lack an amount by their date alone, whatever else they bring: %s',
    async (engine) => {
        const columns = [
            { name: 'id', type: 'INTEGER', primaryKey: true },
            { name: 'ordered_on', type: 'TEXT', analyticalType: 'DATE' },
            ...['price', 'shipping'].map((name) => ({ name, type: 'INTEGER' })),
        ];
        const row = (id: number, price: number | null, shipping: number | null) => ({
            ...{ id, ordered_on: `2026-11-0${id}`, price, shipping },
        });
        // The oldest brings nothing at all; the next at least its shipping.
        const rows = [row(1, null, null), row(2, null, 5), row(3, 70, 5), row(4, null, 5)];
        const orders = { name: 'orders', columns, rows, settings: [{ column: 'ordered_on', kind: 'date' }] };
        const f = await specFixture([orders as typeof PAYMENTS], {}, {}, { engine });
        try {
            const measures = ['price', 'shipping'].map((field) => ({ name: field, op: 'sum', field }));
            const spec = { measures, source: { dataset: f.dataset.id, table: 'orders' } };
            const list = async (more: object, limit = 500) => {
                const behind = { measures: ['price', 'shipping'], limit, oldest: ['ordered_on'], ...more };
                const answer = rowsBehind((await f.run(spec as never, { figure: { behind } })) as SpecResult);
                return answer.rows.map(({ values }) => values.id);
            };
            expect(await list({ lacking: ['price'] })).toEqual([1, 2, 4]);
            expect(await list({ lacking: ['price'] }, 1)).toEqual([1]);
            // Of all of them, those that bring something come first.
            expect(await list({})).toEqual([2, 3, 4, 1]);
        } finally {
            f.close();
        }
    },
);

it('decides nothing over more rows than SQLite reads twice in a moment, and claims nothing of them', async () => {
    const f = await specFixture([PAYMENTS]);
    const measures = [{ name: 'n', op: 'count' }];
    const source = { dataset: f.dataset.id, table: 'payments' };
    const run = async (most: number) => {
        SQLITE.mostDecided = most;
        const figure = { behind: { measures: ['n'], limit: 2, oldest: ['made_at'], same: 'note' } };
        return rowsBehind((await f.run({ source, measures } as never, { figure })) as SpecResult);
    };
    const usual = SQLITE.mostDecided!;
    try {
        const all = await run(ROWS.length);
        expect([all.by, all.total, all.truncated]).toEqual([
            'made_at',
            { rows: ROWS.length, counted: ROWS.length },
            true,
        ]);
        const many = await run(ROWS.length - 1);
        expect([many.by, many.same, many.total, many.truncated]).toEqual([undefined, undefined, undefined, true]);
        // The rows as ever: by their key, where no date counts them.
        expect(many.rows.map(({ values }) => values.id)).toEqual([1, 2]);
    } finally {
        SQLITE.mostDecided = usual;
        f.close();
    }
});
