// A metric's figure where a part has no rows: a day of sales without
// refunds has net sales, and the days, weeks and customers add up to the
// total, on both engines. A dashboard's own derived measures are unchanged.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { QueryMeasure } from '@socio/shared/dataset-query/spec';
import { checkMetricDefinition, type MetricDefinition } from '@socio/shared/metrics/definition';
import { readFigure } from '@socio/shared/metrics/figure';
import { metricQuery, ratioFigure, zeroFilledMeasures } from '@socio/shared/metrics/query';

import { specFixture, type SpecTable } from './helpers/spec-fixture.js';

const NOW = Date.UTC(2026, 10, 20, 15);

const checked = checkMetricDefinition({
    schema: 1,
    metric: 'net',
    label: 'Net sales',
    meaning: 'Payments received minus refunds.',
    kind: 'flow',
    basis: 'collected',
    source: { dataset: 'ds_acme', table: 'payments' },
    time: { field: 'paid_on' },
    measures: [
        { name: 'charges', op: 'sum', field: 'amount', where: { field: 'kind', op: 'is', value: 'charge' } },
        { name: 'refunds', op: 'sum', field: 'amount', where: { field: 'kind', op: 'is', value: 'refund' } },
    ],
    value: { sub: ['charges', 'refunds'] },
});
const net = (checked as { definition: MetricDefinition }).definition;
const { measures, time } = metricQuery(net);
const zeroFilled = zeroFilledMeasures(net);

const table: SpecTable = {
    name: 'payments',
    columns: [
        { name: 'id', type: 'INTEGER', primaryKey: true },
        { name: 'paid_on', type: 'TEXT', analyticalType: 'DATE' },
        { name: 'amount', type: 'INTEGER' },
        { name: 'fee', type: 'REAL' },
        { name: 'kind', type: 'TEXT' },
        { name: 'customer', type: 'TEXT' },
        { name: 'matched', type: 'BOOLEAN' },
    ],
    settings: [
        { column: 'paid_on', kind: 'date' },
        { column: 'amount', kind: 'currency', settings: { currency: 'USD', minorUnits: true } },
    ],
    rows: [
        ['2026-10-05', 400, null, 'charge', 'c1', true],
        ['2026-11-02', 1000, 1.5, 'charge', 'c1', true],
        ['2026-11-03', 200, null, 'refund', 'c1', true],
        ['2026-11-03', 500, 0.5, 'charge', 'c2', true],
        // November 4 has no rows; the 5th only a refund, the 6th neither kind.
        ['2026-11-05', 50, null, 'refund', 'c3', true],
        ['2026-11-06', 9, null, 'fee', 'c4', true],
        ['2026-11-10', 700, 2, 'charge', 'c2', false],
    ].map(([paid_on, amount, fee, kind, customer, matched], i) => ({
        id: i + 1,
        paid_on,
        amount,
        fee,
        kind,
        customer,
        matched,
    })),
};
const november = { between: ['2026-11-01', '2026-11-10'] };

describe.each(['sqlite', 'duckdb'] as const)('on %s', (engine) => {
    let f: Awaited<ReturnType<typeof specFixture>>;
    beforeAll(async () => {
        f = await specFixture([table], { now: () => NOW, analyticalPerMinute: 100_000 }, {}, { engine });
    });
    afterAll(() => f.close());

    type Extra = Parameters<typeof f.run>[1];
    const run = (spec: Record<string, unknown>, extra: Extra = {}) =>
        f.run({ measures, time, window: november, ...spec }, { zeroFilled, ...extra });
    /** One column by another: `{ c1: 800, c2: 1200 }`. */
    const by = async (key: string, spec: Record<string, unknown>, column = 'net', extra: Extra = {}) => {
        const result = await run(spec, extra);
        return Object.fromEntries(result.rows.map((row) => [String(row.values[key]), row.values[column]]));
    };
    const daily = { time: { ...time, bucket: 'day' } };
    const byCustomer = { groupBy: [{ field: 'customer' }] };

    it.each([
        ['day', daily],
        ['day, only days with rows', { ...daily, fill: false }],
        ['week', { time: { ...time, bucket: 'week' } }],
        ['customer', byCustomer],
        ['day and customer', { ...daily, ...byCustomer }],
    ])('adds up to the total by %s', async (_, split) => {
        const { rows, totals } = await run({ ...split, totals: true });
        expect(totals?.net).toBe(1950);
        expect(rows.reduce((sum, row) => sum + Number(row.values.net ?? 0), 0)).toBe(1950);
        // A row with either part has a figure.
        for (const { values } of rows) {
            expect(values.net === null).toBe(values.charges === null && values.refunds === null);
        }
    });

    it('adds up to each subtotal', async () => {
        const { subtotals } = await run({ ...daily, ...byCustomer, totals: true });
        for (const rows of Object.values(subtotals!)) {
            expect(rows.reduce((sum, row) => sum + Number(row.values.net ?? 0), 0)).toBe(1950);
        }
        expect(Object.keys(subtotals!)).toEqual(expect.arrayContaining(['paid_on', 'customer']));
    });

    it('fills a missing part, and leaves a figure with no part empty', async () => {
        expect(await by('paid_on', daily)).toMatchObject({
            '2026-11-02': 1000,
            '2026-11-03': 300,
            '2026-11-04': null,
            '2026-11-05': -50,
            '2026-11-06': null,
            '2026-11-10': 700,
        });
        expect(await by('customer', byCustomer)).toEqual({ c1: 800, c2: 1200, c3: -50, c4: null });
        // The parts themselves say what they had.
        expect(await by('customer', byCustomer, 'refunds')).toEqual({ c1: 200, c2: null, c3: 50, c4: null });
    });

    it('changes no measure it isn’t told of', async () => {
        const own = { name: 'own', expr: { sub: ['charges', 'refunds'] } };
        const both = { ...byCustomer, measures: [...measures!, own] };
        expect(await by('customer', both)).toEqual({ c1: 800, c2: 1200, c3: -50, c4: null });
        expect(await by('customer', both, 'own')).toEqual({ c1: 800, c2: null, c3: null, c4: null });
        expect(await by('customer', byCustomer, 'net', { zeroFilled: [] })).toEqual({
            c1: 800,
            c2: null,
            c3: null,
            c4: null,
        });
    });

    it('keeps an average, a least and a greatest of nothing missing', async () => {
        for (const op of ['avg', 'min', 'max'] as const) {
            const parts: QueryMeasure[] = [
                { name: 'n', op: 'count', field: 'fee' },
                { name: 'part', op, field: 'fee' },
                { name: 'net', expr: { add: ['n', 'part'] } },
            ];
            const figures = await by('customer', { ...byCustomer, measures: parts });
            expect(figures).toMatchObject({ c1: 2.5, c3: null, c4: null });
        }
    });

    it('compares with the period before', async () => {
        const windows = [november, { between: ['2026-10-01', '2026-10-10'] }];
        const result = await run({ ...byCustomer, window: undefined, windows });
        const measure = result.columns.filter((c) => c.name.startsWith('net:')).map((c) => c.name);
        expect(measure).toHaveLength(2);
        const c1 = result.rows.find((row) => row.values.customer === 'c1')!;
        expect(measure.map((name) => c1.values[name])).toEqual([800, 400]);
        const c2 = result.rows.find((row) => row.values.customer === 'c2')!;
        expect(measure.map((name) => c2.values[name])).toEqual([1200, null]);
    });

    it('runs up to the total, from the opening balance', async () => {
        const running = { name: 'so_far', running: { of: 'net' } };
        const figures = await by('paid_on', { ...daily, measures: [...measures!, running] }, 'so_far');
        // 400 from October, then each day's own.
        expect(figures).toMatchObject({
            '2026-11-01': 400,
            '2026-11-02': 1400,
            '2026-11-03': 1700,
            '2026-11-04': 1700,
            '2026-11-05': 1650,
            '2026-11-10': 2350,
        });
    });

    it('holds with rows left unverified', async () => {
        const verified = { field: 'matched', op: 'is', value: true };
        const only = measures!.map((m) => ('op' in m ? { ...m, verified } : m));
        const { rows, totals } = await run({ ...byCustomer, measures: only, totals: true });
        // c2's 700 isn't verified.
        expect(Object.fromEntries(rows.map((r) => [r.values.customer, r.values.net]))).toEqual({
            c1: 800,
            c2: 500,
            c3: -50,
            c4: null,
        });
        expect(totals?.net).toBe(1250);
    });

    it('sorts by the figure', async () => {
        const order = async (dir: string) =>
            (await run({ ...byCustomer, sort: [{ field: 'net', dir }] })).rows.map((row) => row.values.customer);
        expect(await order('desc')).toEqual(['c2', 'c1', 'c3', 'c4']);
        expect(await order('asc')).toEqual(['c3', 'c1', 'c2', 'c4']);
    });

    it('opens one group’s detail with the same figures', async () => {
        const exact = [{ field: 'customer', value: 'c2' }];
        expect(await by('paid_on', { ...daily, fill: false }, 'net', { exact })).toEqual({
            '2026-11-03': 500,
            '2026-11-10': 700,
        });
    });
});

it('names a metric’s figure only when it is worked out from parts', () => {
    expect(zeroFilled).toEqual(['net']);
    expect(zeroFilledMeasures({ ...net, metric: 'charges', value: 'charges' })).toEqual([]);
});

it('divides a missing part as 0, but not a missing sample', () => {
    expect(ratioFigure(null, 200, 'flow')).toBe(0);
    expect(ratioFigure(null, 200, 'distinct')).toBe(0);
    expect(ratioFigure(null, 200, 'balance')).toBeNull();
    expect(ratioFigure(50, 200, 'flow')).toBe(0.25);
    for (const nothing of [null, 0]) {
        expect(ratioFigure(50, nothing, 'flow')).toBeNull();
    }
});

it('takes a sum of nothing for unknown only over rows of its own', () => {
    const read = (row: Record<string, number | null>, coarse?: true) =>
        readFigure('net', 'flow', { rows: { charges: 'a', refunds: 'b' }, ...(coarse ? { coarse } : {}) }, row);
    expect(read({ net: 100, charges: 100, a: 1, refunds: null, b: 0 })).toEqual({ value: 100 });
    expect(read({ net: 100, charges: 100, a: 1, refunds: null, b: 2 })).toEqual({ value: null, why: 'no_amounts' });
    expect(read({ net: null, charges: null, a: 0, refunds: null, b: 0 })).toEqual({ value: null, why: 'no_rows' });
    // One count for both: whether the refunds had rows can't be told, so neither can why.
    expect(read({ net: 100, charges: 100, a: 1, refunds: null, b: 1 }, true)).toEqual({ value: null });
});
