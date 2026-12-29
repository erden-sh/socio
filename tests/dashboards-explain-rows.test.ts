import { expect, it } from 'vitest';

import type { ExplainedMeasure } from '@socio/shared/dashboards/explain';
import { addsUp, rowAmounts } from '@socio/shared/dashboards/explain-rows';
import type { MeasureExpr } from '@socio/shared/dataset-query/spec';

// What a row brings to a figure, and when the rows may be said to add up to it.

const usd = { unit: 'money', currency: 'USD', minorUnits: true } as const;
const part = (name: string, op = 'sum', unit: object = usd) =>
    ({ name, op, unit, value: null, rows: 1 }) as ExplainedMeasure;
const read = (
    arithmetic: MeasureExpr,
    measures: ExplainedMeasure[],
    value: number | string | null = null,
    unit: object = usd,
) => ({ arithmetic, measures, value, unit }) as never;
const row = (brings: Record<string, string | null>) => ({
    ...{ values: {}, brings },
    counted: Object.values(brings).some((one) => one !== null),
});
const list = (...rows: Array<Record<string, string | null>>) => ({ rows: rows.map(row), truncated: false });
const both = [part('charges'), part('fees')];
const net: MeasureExpr = { sub: ['charges', 'fees'] };

it('gives a row one amount, with what is taken away as negative', () => {
    expect(rowAmounts(read(net, both), row({ charges: '500' }))).toEqual([{ value: '500', unit: usd }]);
    expect(rowAmounts(read(net, both), row({ fees: '20' }))).toEqual([{ value: '-20', unit: usd }]);
    // One row may bring something to both, or hold only one of them.
    expect(rowAmounts(read(net, both), row({ charges: '500', fees: '20' }))[0]!.value).toBe('480');
    expect(rowAmounts(read(net, both), row({ charges: null, fees: '-20' }))[0]!.value).toBe('20');
    expect(rowAmounts(read(net, both), row({ charges: null, fees: null }))[0]!.value).toBeNull();
    expect(rowAmounts(read(net, both), row({ fees: '0' }))[0]!.value).toBe('0');
});

it('brings what is added twice twice, and nothing where it is taken away again', () => {
    const twice = read({ add: ['charges', 'charges'] }, both, 1_000);
    expect(rowAmounts(twice, row({ charges: '500' }))).toEqual([{ value: '1000', unit: usd }]);
    expect(addsUp(twice, list({ charges: '500' }))).toBe(true);
    const none = read({ sub: ['charges', 'charges'] }, both, 0);
    expect(rowAmounts(none, row({ charges: '500' }))[0]!.value).toBe('0');
});

it('gives no amount where rows are only counted, and each its own where they aren’t added up', () => {
    const number = { unit: 'number' };
    expect(rowAmounts(read('orders', [part('orders', 'count', number)]), row({ orders: '1' }))).toEqual([]);
    expect(rowAmounts(read('people', [part('people', 'count_distinct', number)]), row({ people: '1' }))).toEqual([]);
    const perOrder = read({ div: ['charges', 'orders'] }, [part('charges'), part('orders', 'count', number)]);
    expect(rowAmounts(perOrder, row({ charges: '500', orders: '1' }))).toEqual([{ value: '500', unit: usd }]);
    expect(rowAmounts(read({ div: ['charges', 'fees'] }, both), row({ charges: '500', fees: null }))).toEqual([
        { label: 'Charges', value: '500', unit: usd },
        { label: 'Fees', value: null, unit: usd },
    ]);
});

it('says rows add up only when all of them do, to the cent', () => {
    const rows = list({ charges: '500' }, { fees: '20' }, { charges: null });
    expect(addsUp(read(net, both, 480), rows)).toBe(true);
    expect(addsUp(read(net, both, 481), rows)).toBe(false);
    expect(addsUp(read(net, both, 480), { ...rows, truncated: true })).toBe(false);
    expect(addsUp(read(net, both, null), rows)).toBe(false);
    expect(addsUp(read(net, both, 0), list())).toBe(false);
    // A database adds fractions as doubles; the rows are added exactly.
    const dollars = { ...usd, minorUnits: false };
    const tenths = read('charges', [part('charges', 'sum', dollars)], 0.1 + 0.2, dollars);
    expect(addsUp(tenths, list({ charges: '0.1' }, { charges: '0.2' }))).toBe(true);
    // Larger than a double holds.
    expect(
        addsUp(read('charges', both, '9007199254740993'), list({ charges: '9007199254740992' }, { charges: '1' })),
    ).toBe(true);
});

it('claims no sum of a figure that isn’t one', () => {
    const one = list({ charges: '500' });
    for (const op of ['avg', 'min', 'max', 'count_distinct']) {
        expect(addsUp(read('charges', [part('charges', op)], 500), one)).toBe(false);
    }
    expect(addsUp(read({ mul: ['charges', 1] }, both, 500), one)).toBe(false);
    const number = { unit: 'number' };
    expect(
        addsUp(read('orders', [part('orders', 'count', number)], 2, number), list({ orders: '1' }, { orders: '1' })),
    ).toBe(true);
});
