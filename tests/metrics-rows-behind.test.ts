/**
 * The rows behind a metric's figure (`FigureMeasures.behind`): the same dates,
 * filter and verified rows as the figure, on both engines, with exact amounts.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { SpecResult } from '@socio/shared/dataset-query/result';
import type { BaseMeasure } from '@socio/shared/dataset-query/spec';
import { readFigure, rowCounts, takesAmounts } from '@socio/shared/metrics/figure';
import { addAmounts, exactAmount, rowsBehind } from '@socio/shared/metrics/rows-behind';

import { specFixture } from './helpers/spec-fixture.js';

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
const of = (kind: string) => ({ field: 'kind', op: 'is', value: kind });

describe.each(['sqlite', 'duckdb'] as const)('on %s', (engine) => {
    let f: Awaited<ReturnType<typeof specFixture>>;
    beforeAll(async () => {
        f = await specFixture(
            [
                {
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
    const behind = async (query: object, names: string[], limit = 500, exact?: never, lacking = false) =>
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
            behind(query, names, limit, undefined, true);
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

    it('lists as many rows without an amount as a figure says it lacks, whatever it is made of', async () => {
        // The same made-up metrics each time (mulberry32).
        let seed = 20_261_231;
        const next = () => {
            seed = (seed + 0x6d2b79f5) | 0;
            let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
            t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
            return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
        };
        const pick = <T>(all: readonly T[]): T => all[Math.floor(next() * all.length)]!;
        const maybe = (key: string, all: readonly object[]) => (next() < 0.5 ? { [key]: pick(all) } : {});
        const wheres = [of('charge'), of('refund'), { field: 'region', op: 'is', value: 'East' }];
        const windows = [
            base.window,
            { between: ['2026-11-01', '2026-11-29'] },
            { between: ['2026-10-01', '2026-12-31'] },
        ];
        const times = ['paid_on', 'entered_on', { coalesce: ['paid_on', 'entered_on'] }];
        let lacking = 0;
        for (let n = 0; n < (engine === 'duckdb' ? 20 : 60); n++) {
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
                filter: base.filter,
                source: { dataset: f.dataset.id, table: 'payments', ...maybe('verified', [wheres[2]!]) },
            };
            const { counts, rows, amounts } = rowCounts(made, { add: names }, new Set(names), query.filter);
            const { totals } = (await f.run({ ...query, measures: [...made, ...counts], totals: true } as never, {
                figure: { zeroFilled: [], rows, amounts: Object.values(amounts!) },
            })) as SpecResult;
            const said = readFigure('m', 'flow', { rows, amounts: amounts! }, { ...totals, m: 1 }).missing ?? [];
            const listed = await behind({ ...query, measures: made }, names, 500, undefined, true);
            const about = JSON.stringify({ made, query });
            for (const { name } of made.filter(takesAmounts)) {
                const without = listed.rows.filter(({ brings }) => brings[name] === null).length;
                expect([about, name, without]).toEqual([
                    about,
                    name,
                    said.find((one) => one.measure === name)?.rows ?? 0,
                ]);
            }
            // And none that lacks no amount: a count's empty field is none.
            const each = said.map(({ measure }) => measure);
            expect(listed.rows.every(({ brings }) => each.some((name) => brings[name] === null))).toBe(true);
            if (said.length === 1) {
                expect([about, listed.rows.length, listed.total!.rows]).toEqual([about, said[0]!.rows, said[0]!.rows]);
            }
            lacking += said.length;
        }
        expect(lacking).toBeGreaterThan(10);
    });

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
