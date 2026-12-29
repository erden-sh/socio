import { expect, it } from 'vitest';

import { formatDays, formatExact } from '@socio/shared/dashboards/blocks';
import type { ExplainedMeasure } from '@socio/shared/dashboards/explain';
import { figureLines, measureLabel, unitColumn } from '@socio/shared/dashboards/explain-lines';
import { jsonTokens } from '@socio/shared/text/json-tokens';

// What the panel "How it's worked out" shows, on the web and on the phone.

const usd = { unit: 'money', currency: 'USD', minorUnits: true } as const;
const part = (name: string, value: number | null, rows: number | null, op = 'sum') =>
    ({ name, op, value, rows, unit: usd }) as ExplainedMeasure;
const sales = [part('net_charges', 150_050, 2), part('refunds', 25_000, 1), part('fees', 100, 3)];

it('lists what is added up, with what is taken away as negative, so the lines give the figure', () => {
    const read = {
        value: 125_150,
        measures: sales,
        arithmetic: { sub: [{ add: ['net_charges', 'fees'] }, 'refunds'] },
    };
    const { lines, adds, formula } = figureLines(read);
    expect(lines).toEqual([
        { label: 'Net charges', value: 150_050, rows: 2, unit: usd },
        { label: 'Fees', value: 100, rows: 3, unit: usd },
        { label: 'Refunds', value: -25_000, rows: 1, unit: usd },
    ]);
    expect([adds, formula]).toEqual([true, undefined]);
    expect(lines.reduce((sum, { value }) => sum + Number(value), 0)).toBe(read.value);
    // Taking away a difference adds its second part back.
    const twice = figureLines({ ...read, arithmetic: { sub: ['net_charges', { sub: ['refunds', 'fees'] }] } });
    expect(twice.lines.map(({ value }) => value)).toEqual([150_050, -25_000, 100]);
});

it('counts a part without rows as 0, as the figure does, and one without amounts as unknown', () => {
    const arithmetic = { sub: ['charges', 'refunds'] as [string, string] };
    const none = [part('charges', 500, 1), part('refunds', null, 0)];
    expect(figureLines({ value: 500, measures: none, arithmetic }).lines[1]!.value).toBe(0);
    const unknown = [part('charges', 500, 1), part('refunds', null, 2)];
    expect(figureLines({ value: null, measures: unknown, arithmetic }).lines[1]!.value).toBeNull();
});

it('gives each line the rows that were added up, without those that lack an amount', () => {
    const missing = [{ metric: 'net_sales', measure: 'net_charges', rows: 1 }];
    const read = { value: 125_050, measures: sales, missing, arithmetic: { sub: ['net_charges', 'refunds'] } };
    expect(figureLines(read as never).lines.map(({ rows }) => rows)).toEqual([1, 1]);
    // How many lack one isn’t known: neither is how many were added up, but none of none is.
    const measures = [part('net_charges', 150_050, 2), part('refunds', null, 0)];
    const unsure = figureLines({ ...read, missing: undefined, measures } as never, true);
    expect(unsure.lines.map(({ rows }) => rows)).toEqual([undefined, 0]);
});

it('says how other arithmetic goes, and leaves a lone figure without a total', () => {
    const read = { value: 1, measures: sales, arithmetic: { div: [{ sub: ['net_charges', 'refunds'] }, 100] } };
    expect(figureLines(read as never)).toMatchObject({
        lines: [{ value: 150_050 }, { value: 25_000 }],
        formula: '(Net charges − Refunds) ÷ 100',
    });
    expect(figureLines({ value: 2, measures: [part('orders', 2, 2, 'count')], arithmetic: 'orders' })).toEqual({
        lines: [{ label: 'Orders', value: 2, unit: usd }],
    });
    expect(measureLabel('_')).toBe('_');
});

it('writes amounts to the cent, and days once', () => {
    expect(formatExact(20_806_181, unitColumn(usd))).toBe('$208,061.81');
    expect(formatExact(-25_000, unitColumn(usd))).toBe('-$250.00');
    // Past 2^53 an amount comes as its digits, and none of them may change.
    const huge = '9007199254740993';
    expect(formatExact(huge, unitColumn({ unit: 'number' }))).toBe('9,007,199,254,740,993');
    expect(formatExact(huge, unitColumn(usd))).toBe('$90,071,992,547,409.93');
    expect(formatExact(huge, unitColumn({ ...usd, minorUnits: false }))).toBe('$9,007,199,254,740,993.00');
    expect(formatExact(huge, unitColumn({ ...usd, currency: 'JPY' }))).toBe('¥9,007,199,254,740,993');
    const measures = [part('charges', 1, 1), part('refunds', huge as never, 1)];
    const { lines } = figureLines({ value: -1, measures, arithmetic: { sub: ['charges', 'refunds'] } });
    expect(lines[1]!.value).toBe(`-${huge}`);
    expect(formatExact(lines[1]!.value, unitColumn(usd))).toBe('-$90,071,992,547,409.93');
    // The largest whole number that comes as a number.
    expect(formatExact(Number.MAX_SAFE_INTEGER, unitColumn(usd))).toBe('$90,071,992,547,409.91');
    expect(formatExact(-Number.MAX_SAFE_INTEGER, unitColumn(usd))).toBe('-$90,071,992,547,409.91');
    expect(formatExact(-5, unitColumn(usd))).toBe('-$0.05');
    expect(formatExact(12.5, unitColumn({ ...usd, minorUnits: false }))).toBe('$12.50');
    expect(formatExact('-5', unitColumn(usd))).toBe('-$0.05');
    expect(formatExact(1 / 6, unitColumn({ unit: 'percent' }))).toBe('16.67%');
    expect(formatExact(null, undefined)).toBe('');
    expect(formatDays('2025-11-01', '2025-11-30').replaceAll(/\s/g, ' ')).toBe('Nov 1 – 30, 2025');
});

it('takes JSON apart without changing it', () => {
    const value = { 'a "key": ': ['te\\xt: 1', -1.5e3, true, null], empty: {} };
    const text = JSON.stringify(value, null, 2);
    const tokens = jsonTokens(text);
    expect(tokens.map((token) => token.text).join('')).toBe(text);
    const of = (kind: string) => tokens.filter((token) => token.kind === kind).map((token) => token.text);
    expect(of('key')).toEqual([JSON.stringify('a "key": '), '"empty"']);
    expect(of('string')).toEqual([JSON.stringify('te\\xt: 1')]);
    expect(of('number')).toEqual(['-1500']);
    expect(of('word')).toEqual(['true', 'null']);
    expect(of('plain')).toEqual([]);
    const broken = '{"a": oops "b';
    expect(
        jsonTokens(broken)
            .map((token) => token.text)
            .join(''),
    ).toBe(broken);
});
