/**
 * Trying a definition: its figure over a range and a few rows, as the person
 * asking and saved nowhere, by the runner dashboards use.
 */
import { afterEach, expect, it } from 'vitest';

import {
    flowMetric as flow,
    make,
    metricsWorld,
    ratioMetric as rate,
    refundsMetric as refunds,
} from './helpers/metrics-world.js';

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
    for (const fn of cleanup.splice(0).reverse()) {
        await fn();
    }
});
const row = (id: string, kind: string, amount_cents: number, day: string, extra: Record<string, unknown> = {}) => ({
    id,
    kind,
    amount_cents,
    paid_on: `${day}T12:00:00Z`,
    region: 'north',
    is_test: false,
    ...extra,
});
const fixture = () =>
    metricsWorld(cleanup, [
        row('p1', 'charge', 1_000, '2026-11-01'),
        row('p2', 'charge', 500, '2026-11-02'),
        row('p3', 'refund', 200, '2026-11-02'),
        row('p4', 'charge', 9_999, '2026-11-02', { is_test: true }),
        row('p5', 'refund', 50, '2026-11-04', { region: 'south' }),
        row('p6', 'charge', 7_000, '2026-12-01'),
    ]);
const NOVEMBER = { between: ['2026-11-01', '2026-11-04'] as [string, string] };
const net = (dataset: string) =>
    flow(dataset, 'net_sales', {
        measures: [flow(dataset).measures[0], refunds(dataset).measures[0]],
        value: { sub: ['charges', 'refunded'] },
    });
const steps = (series: Array<{ from: string; value: number | null }> | undefined) =>
    series?.map(({ from, value }) => [from.slice(0, 10), value]);

it('shows the figure, its parts, each day and a few rows, and saves nothing', async () => {
    const f = await fixture();
    const tried = await f.service.try('alice', { definition: net(f.sales), range: NOVEMBER, bucket: 'day' });
    expect(tried).toMatchObject({
        unit: { unit: 'money', currency: 'USD', minorUnits: true },
        value: 1_250,
        parts: [
            { name: 'charges', value: 1_500 },
            { name: 'refunded', value: 250 },
        ],
        range: { from: '2026-11-01', to: '2026-11-04' },
        timeZone: 'UTC',
    });
    // A day of sales without refunds has a figure, and so has one of refunds alone; the days add up to the whole.
    const days = steps(tried.series)!;
    expect(days.filter(([, value]) => value)).toEqual([
        ['2026-11-01', 1_000],
        ['2026-11-02', 300],
        ['2026-11-04', -50],
    ]);
    // What it leaves out isn't among the rows.
    const shown = tried.rows!.items.map((item) => item.id as string);
    expect([shown[0], shown.at(-1), [...shown].sort()]).toEqual(['p5', 'p1', ['p1', 'p2', 'p3', 'p5']]);
    await expect(f.service.read('alice', 'net_sales')).rejects.toMatchObject({ status: 404 });
    // One day without a refund, asked for alone.
    const day = await f.service.try('alice', {
        definition: net(f.sales),
        range: { between: ['2026-11-01', '2026-11-01'] },
    });
    expect(day).toMatchObject({ value: 1_000, parts: [{ value: 1_000 }, { name: 'refunded' }] });
    expect(day).not.toHaveProperty('series');
});

it('works a ratio out again for the whole and for each day, and a balance as it is now', async () => {
    const f = await fixture();
    await make(f, flow(f.sales));
    await make(f, refunds(f.sales));
    const tried = await f.service.try('alice', { definition: rate(), range: NOVEMBER, bucket: 'day' });
    expect(tried).toMatchObject({
        unit: { unit: 'percent' },
        value: 250 / 1_500,
        parts: [
            { name: 'refunds', version: 1, value: 250 },
            { name: 'gross_sales', version: 1, value: 1_500 },
        ],
        rows: null,
    });
    const days = Object.fromEntries(steps(tried.series)!);
    expect(days).toMatchObject({ '2026-11-01': 0, '2026-11-02': 0.4, '2026-11-04': null });
    const { time: _, ...level } = flow(f.sales, 'held', { kind: 'balance' });
    expect(await f.service.try('alice', { definition: level, range: NOVEMBER, bucket: 'day' })).toMatchObject({
        value: 8_500,
        range: null,
    });
});

it('runs as the person asking: a name or formula in use is fine, data they can’t read is not', async () => {
    const f = await fixture();
    await make(f, flow(f.sales));
    const again = { definition: flow(f.sales), range: NOVEMBER };
    for (const who of ['alice', 'bob', f.agent, f.socio] as Parameters<typeof f.service.try>[0][]) {
        expect((await f.service.try(who, again)).value).toBe(1_500);
    }
    await expect(f.service.try('bob', { definition: flow(f.ledger) })).rejects.toMatchObject({
        code: 'metrics.invalid',
        extra: { problems: [{ path: '$.source', code: 'source_unreadable' }] },
    });
    // Bob can't reach Alice's drafts through a ratio of his own.
    await make(f, refunds(f.sales));
    await expect(f.service.try('bob', { definition: rate() })).rejects.toMatchObject({
        extra: { problems: [{ code: 'no_metric' }, { code: 'no_metric' }] },
    });
    // The person's own limit on checks holds for tries too.
    const many = Array.from({ length: 60 }, () => f.service.try('bob', { definition: {} }).catch((e) => e.code));
    expect(await Promise.all(many)).toContain('metrics.check_limit');
});

it('refuses a range with more steps than it can show, and never leaves some out', async () => {
    const f = await fixture();
    await make(f, flow(f.sales));
    await make(f, refunds(f.sales));
    const range = { between: ['2025-01-01', '2026-12-31'] as [string, string] };
    for (const definition of [net(f.sales), rate()]) {
        const tooMany = { status: 400, code: 'metrics.too_many_steps' };
        await expect(f.service.try('alice', { definition, range, bucket: 'day' })).rejects.toMatchObject(tooMany);
        // Past what the runner fills at all, it is the same refusal.
        const ages = { between: ['2000-01-01', '2026-12-31'] as [string, string] };
        const refused = await f.service.try('alice', { definition, range: ages, bucket: 'day' }).catch((e) => e);
        expect(refused).toMatchObject(tooMany);
        expect(refused.message).not.toContain('fill');
        expect((await f.service.try('alice', { definition, range, bucket: 'month' })).series).toHaveLength(24);
        expect((await f.service.try('alice', { definition, range })).value).not.toBeNull();
    }
});

it('shows a whole number too large for JavaScript as the nearest one, not as none', async () => {
    const big = 9_007_199_254_740_992;
    const f = await metricsWorld(cleanup, [
        row('p1', 'charge', big, '2026-11-01'),
        row('p2', 'charge', big, '2026-11-02'),
        row('p3', 'refund', big, '2026-11-02'),
    ]);
    const tried = await f.service.try('alice', { definition: flow(f.sales), range: NOVEMBER, bucket: 'day' });
    expect(tried).toMatchObject({ value: 2 * big, parts: [{ name: 'charges', value: 2 * big }] });
    expect(steps(tried.series)!.slice(0, 2)).toEqual([
        ['2026-11-01', big],
        ['2026-11-02', big],
    ]);
    await make(f, flow(f.sales));
    await make(f, refunds(f.sales));
    expect((await f.service.try('alice', { definition: rate(), range: NOVEMBER })).value).toBe(0.5);
});

it('samples the newest rows first by the day each counts on, whichever of its dates that is', async () => {
    const f = await metricsWorld(cleanup, [
        row('a_old', 'charge', 1, '2026-11-01'),
        row('b_none', 'charge', 1, '2026-11-01', { paid_on: null, made_on: '2026-11-03T12:00:00Z' }),
        row('c_none', 'charge', 1, '2026-11-01', { paid_on: null, made_on: '2026-11-04T12:00:00Z' }),
        row('z_new', 'charge', 1, '2026-11-02'),
    ]);
    const definition = flow(f.sales, 'gross_sales', { time: { field: { coalesce: ['paid_on', 'made_on'] } } });
    const { rows } = await f.service.try('alice', { definition, range: NOVEMBER });
    expect(rows!.items.map((item) => item.id)).toEqual(['c_none', 'b_none', 'z_new', 'a_old']);
});
