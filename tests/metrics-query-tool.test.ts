/**
 * `query_metric`: a saved metric's figure for an agent to repeat, with what
 * says which figure it is, or a refusal where it would be another one.
 */
import { afterEach, expect, it, vi } from 'vitest';

import { METRIC_UNTRUSTED, type QueryMetricInput } from '@socio/shared/metrics/agent-tools';
import type { MetricUnit } from '@socio/shared/metrics/units';

import type { DataReader } from '../src/server/dataspace/contract.js';
import { metricReads } from '../src/server/metrics/agent-read.js';
import { Metrics } from '../src/server/metrics/service.js';

import {
    flowMetric,
    make,
    metricsWorld,
    published,
    ratioMetric,
    refundsMetric,
    stored,
} from './helpers/metrics-world.js';
import { fixedDay } from './support/fixed-day.js';

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
    for (const fn of cleanup.splice(0).reverse()) {
        await fn();
    }
});

const ALICE: DataReader = { kind: 'user', userId: 'alice', agent: true };
const BOB: DataReader = { kind: 'user', userId: 'bob', agent: true };
const today = () => new Date().toISOString().slice(0, 10);
const row = (id: string, kind: string, amount_cents: number, day: string, extra: Record<string, unknown> = {}) => ({
    id,
    kind,
    amount_cents,
    paid_on: `${day}T00:00:00Z`,
    region: 'north',
    is_test: false,
    ...extra,
});
const NOVEMBER = '2025-11-01..2025-11-30';

const ROWS = () => [
    row('p1', 'charge', 1_200_050, '2025-11-01'),
    row('p2', 'charge', 300_000, '2025-11-03'),
    row('p3', 'refund', 66_000, '2025-11-03'),
    row('p4', 'charge', 9_999, '2025-11-03', { is_test: true }),
    row('p5', 'charge', 700, today()),
];

async function world(rows: Array<Record<string, unknown>> = ROWS()) {
    const f = await metricsWorld(cleanup, rows);
    const reads = metricReads(f.service);
    const query = async (who: DataReader, metric: string, input: Omit<QueryMetricInput, 'metric'> = {}) =>
        // oxlint-disable-next-line typescript/no-explicit-any -- a tool's JSON answer, read field by field
        (await reads.query(who, { metric, ...input })) as Record<string, any>;
    return { ...f, query };
}
/** What is open now: an amount with no date. */
const openMetric = (dataset: string) =>
    flowMetric(dataset, 'open_orders', { label: 'Open orders', kind: 'balance', basis: 'booked', time: undefined });

it('answers a figure in dollars with its version, dates and what it leaves out', async () => {
    const f = await world();
    await published(f, flowMetric(f.sales));
    const answer = await f.query(ALICE, 'gross_sales', { range: NOVEMBER });
    expect(answer).toEqual({
        metric: 'gross_sales',
        version: 1,
        label: 'Gross sales',
        meaning: 'Payments received.',
        basis: 'collected',
        leavesOut: ['Test orders'],
        value: 15_000.5,
        unit: 'USD',
        shown: '$15,000.50',
        from: '2025-11-01',
        to: '2025-11-30',
        timeZone: 'UTC',
        untrusted: METRIC_UNTRUSTED,
    });
    expect(JSON.stringify(answer).length).toBeLessThan(450);

    const steps = await f.query(ALICE, 'gross_sales', { range: NOVEMBER, by: 'day' });
    expect(steps.value).toBe(15_000.5);
    expect(steps.steps).toHaveLength(30);
    expect(steps.steps.slice(0, 3)).toEqual([
        ['2025-11-01', 12_000.5],
        ['2025-11-02', null],
        ['2025-11-03', 3_000],
    ]);
});

it('says when it chose the dates, when they aren’t over, and when there is nothing to count', async () => {
    fixedDay();
    const f = await world();
    await published(f, flowMetric(f.sales));
    expect(await f.query(ALICE, 'gross_sales')).toMatchObject({
        value: 7,
        defaultRange: true,
        partial: true,
        to: today(),
    });
    const chosen = await f.query(ALICE, 'gross_sales', { range: 'this_month' });
    expect(chosen).toMatchObject({ partial: true });
    expect(chosen).not.toHaveProperty('defaultRange');
    const none = await f.query(ALICE, 'gross_sales', { range: '2024-01-01..2024-01-31' });
    expect(none).toMatchObject({ value: null, noValue: expect.stringMatching(/not zero/) });
    expect(none).not.toHaveProperty('shown');
});

it('divides a ratio’s parts over the range, and shows a percentage as one', async () => {
    const f = await world();
    await published(f, flowMetric(f.sales));
    await published(f, refundsMetric(f.sales));
    await make(f, ratioMetric());
    const { id, parts } = (await f.repo.get('refund_rate'))!.versions[0]!;
    const answer = JSON.stringify(await f.query(ALICE, 'refund_rate'));
    // The ids of a version and of its parts are the server's.
    [id, parts!.numerator, parts!.denominator].forEach((one) => expect(answer).not.toContain(one));
    expect(await f.query(ALICE, 'refund_rate', { range: NOVEMBER, by: 'month' })).toMatchObject({
        draft: true,
        unit: 'percent',
        value: expect.closeTo(0.0439985, 7),
        shown: '4.4%',
        steps: [['2025-11-01', expect.closeTo(0.0439985, 7)]],
        // The ratio itself leaves nothing out: its parts do.
        partsLeaveOut: [
            { metric: 'refunds', version: 1, leavesOut: ['Test orders'] },
            { metric: 'gross_sales', version: 1, leavesOut: ['Test orders'] },
        ],
    });
    expect(await f.query(ALICE, 'gross_sales')).not.toHaveProperty('partsLeaveOut');
});

it('says how many days count in a step that the range or today cuts, of any metric but a balance alone', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2025-12-10T12:00:00Z') });
    cleanup.push(() => vi.useRealTimers());
    const f = await world();
    await published(f, flowMetric(f.sales));
    await published(f, refundsMetric(f.sales));
    await make(f, ratioMetric());
    // A Wednesday to a Monday.
    const cut = await f.query(ALICE, 'gross_sales', { range: '2025-11-05..2025-11-24', by: 'week' });
    expect(cut.steps.map(([from]: [string]) => from)).toEqual(['2025-11-03', '2025-11-10', '2025-11-17', '2025-11-24']);
    expect(cut).toMatchObject({
        partialDays: { '2025-11-03': { days: 5, of: 7 }, '2025-11-24': { days: 1, of: 7 } },
        partialNote: expect.stringContaining('no drop'),
    });
    // Today is the tenth, whether the range ends then or goes on; a ratio's steps as well.
    for (const metric of ['gross_sales', 'refund_rate']) {
        for (const range of ['2025-11-01..2025-12-10', '2025-11-01..2025-12-31']) {
            const { partialDays } = await f.query(ALICE, metric, { range, by: 'month' });
            expect([metric, range, partialDays]).toEqual([metric, range, { '2025-12-01': { days: 10, of: 31 } }]);
        }
    }
    // As the dashboards have it.
    const { series } = await f.service.query('alice', 'gross_sales', {
        range: { between: ['2025-11-05', '2025-11-30'] },
        bucket: 'month',
    });
    expect(series).toEqual([expect.objectContaining({ from: '2025-11-01', cut: { days: 26, of: 30 } })]);
    // Whole steps, days and a figure without steps say nothing.
    for (const input of [
        { range: NOVEMBER, by: 'month' },
        { range: '2025-12-01..2025-12-10', by: 'day' },
        {},
    ] as const) {
        const whole = await f.query(ALICE, 'gross_sales', input);
        expect(whole).not.toHaveProperty('partialDays');
        expect(whole).not.toHaveProperty('partialNote');
    }
    // A level is of one day of its step.
    await published(f, openMetric(f.sales));
    const level = await f.query(ALICE, 'open_orders', { range: '2025-11-05..2025-12-10', by: 'month' });
    expect(level.steps).toHaveLength(2);
    expect(level).not.toHaveProperty('partialDays');
    await published(f, {
        ...ratioMetric(),
        metric: 'turnover',
        numerator: { metric: 'gross_sales', version: 1 },
        denominator: { metric: 'open_orders', version: 1 },
        comparedBecause: 'How much of what is open was paid.',
    });
    const mixed = await f.query(ALICE, 'turnover', { range: '2025-11-05..2025-12-10', by: 'month' });
    expect(mixed.partialDays).toEqual({ '2025-11-01': { days: 26, of: 30 }, '2025-12-01': { days: 10, of: 31 } });
});

it('never rounds a figure, small or large, whole or by steps', async () => {
    const f = await world();
    await published(f, flowMetric(f.sales));
    const { metric } = await f.service.query('alice', 'gross_sales');
    const asked = (value: number, unit: MetricUnit) => {
        const from = '2025-11-01T00:00:00';
        vi.spyOn(f.service, 'query').mockResolvedValueOnce({
            metric: { ...metric, unit },
            value,
            series: [{ from, value }],
            range: null,
            timeZone: 'UTC',
            at: 0,
        });
        return f.query(ALICE, 'gross_sales');
    };
    // A cent over a thousand items, in a column of cents.
    const cents: MetricUnit = { unit: 'money', currency: 'USD', minorUnits: true, basis: 'collected' };
    expect(await asked(0.001, cents)).toMatchObject({ value: 0.00001, steps: [['2025-11-01', 0.00001]] });
    expect(await asked(1 / 10_000_000, { unit: 'percent' })).toMatchObject({ value: 1e-7 });
    // Nor a large one's last digits.
    expect(await asked(1_234_567_890_123, cents)).toMatchObject({
        value: 12_345_678_901.23,
        shown: '$12,345,678,901.23',
        steps: [['2025-11-01', 12_345_678_901.23]],
    });
    expect(await asked(9_007_199_254_740_991, { unit: 'count' })).toMatchObject({ value: 9_007_199_254_740_991 });
});

it('gives a draft’s level only as it is now, never as it was', async () => {
    fixedDay();
    const f = await world();
    await stored(f, openMetric(f.sales));
    await published(f, flowMetric(f.sales));
    await stored(f, {
        ...ratioMetric(),
        metric: 'turnover',
        numerator: { metric: 'gross_sales', version: 1 },
        denominator: { metric: 'open_orders', version: 1 },
        comparedBecause: 'How much of what is open was paid.',
    });
    const now = await f.query(ALICE, 'open_orders');
    expect(now).toMatchObject({ value: 15_007.5, shown: '$15,007.50', asOf: today() });
    expect(now).not.toHaveProperty('from');
    expect(now).not.toHaveProperty('defaultRange');
    expect(await f.query(ALICE, 'open_orders', { range: 'this_month' })).toMatchObject({ asOf: today() });
    for (const metric of ['open_orders', 'turnover']) {
        for (const past of [{ range: NOVEMBER }, { range: 'previous_month' }, { by: 'day' as const }]) {
            const refused = await f.query(ALICE, metric, past);
            expect(refused).toMatchObject({ outcome: 'error', code: 'metrics.no_past' });
            expect(refused).not.toHaveProperty('value');
        }
    }
});

it('gives no figure in a unit that changed, or over data the person or the socio can’t read', async () => {
    const f = await world();
    await published(f, flowMetric(f.sales));
    await published(f, flowMetric(f.ledger, 'ledger_sales'));
    await make(f, refundsMetric(f.sales));
    expect(await f.query(BOB, 'gross_sales', { range: NOVEMBER })).toMatchObject({ value: 15_000.5 });
    const missing = await f.query(BOB, 'nothing_here');
    expect(missing).toMatchObject({ outcome: 'not_found', code: 'metrics.not_found' });
    // Someone else's draft, and data that isn't shared: as if they weren't there.
    expect(await f.query(BOB, 'refunds')).toEqual(missing);
    expect(await f.query(BOB, 'ledger_sales')).toEqual(missing);
    const socio: DataReader = { kind: 'dot', userId: 'alice', dotId: f.dotId, threadId: 't1' };
    expect(await f.query(socio, 'ledger_sales')).toEqual(missing);
    expect(await f.query(socio, 'gross_sales', { range: NOVEMBER })).toMatchObject({ value: 15_000.5 });
    // On a dashboard Bob opens he may read what it means, and still no figure.
    f.onBobsDashboard.push({ metric: 'ledger_sales', version: 1 });
    const meant = await f.query(BOB, 'ledger_sales');
    expect(meant).toMatchObject({ outcome: 'error', code: 'metrics.no_data' });
    expect(JSON.stringify(meant)).not.toMatch(/\d{3}/);

    await f.declare(f.sales, 'amount_cents', { kind: 'currency', settings: { currency: 'EUR', minorUnits: true } }, 1);
    const changed = await f.query(ALICE, 'gross_sales', { range: NOVEMBER });
    expect(changed).toMatchObject({ outcome: 'conflict', code: 'metrics.unit_changed' });
    expect(changed).not.toHaveProperty('value');
});

it('refuses a range it can’t read with examples, and more steps than an agent can use', async () => {
    const f = await world();
    await published(f, flowMetric(f.sales));
    for (const range of ['2025-11-30..2025-11-01', '2026-02-30..2026-03-01', 'last_0_days', 'the last six weeks', '']) {
        const refused = await f.query(ALICE, 'gross_sales', { range });
        expect(refused, range).toMatchObject({ outcome: 'error', code: 'metrics.bad_request' });
        expect(refused.message, range).toContain('last_month, last_6_weeks or 2026-10-01..2026-12-31');
        expect(refused, range).not.toHaveProperty('value');
    }
    const range = '2023-01-01..2024-12-31';
    const long = await f.query(ALICE, 'gross_sales', { range, by: 'day' });
    expect(long).toMatchObject({ outcome: 'error', code: 'metrics.too_many_steps' });
    expect(long).not.toHaveProperty('steps');
    expect((await f.query(ALICE, 'gross_sales', { range, by: 'month' })).steps).toHaveLength(24);
});

it('counts days in the workspace’s zone: on the first in UTC it is still the month before in New York', async () => {
    const f = await world([
        row('october', 'charge', 100, '2025-10-31'),
        // 11 PM on October 31 in New York, and 9 PM on November 30.
        { ...row('halloween', 'charge', 1_000, ''), paid_on: '2025-11-01T03:00:00Z' },
        { ...row('november', 'charge', 20_000, ''), paid_on: '2025-12-01T02:00:00Z' },
    ]);
    await published(f, flowMetric(f.sales));
    const at = Date.parse('2025-12-01T03:00:00Z');
    const inZone = (timeZone: string) =>
        metricReads(
            new Metrics({
                repo: f.repo,
                samples: f.samples,
                pinnedVersions: async () => [],
                specs: f.specs,
                isAdmin: () => false,
                audit: () => {},
                workspaceTimeZone: () => timeZone,
                now: () => at,
            }),
        );
    const ask = (timeZone: string, range: string) => inZone(timeZone).query(ALICE, { metric: 'gross_sales', range });
    const newYork = (range: string) => ask('America/New_York', range);
    expect(await newYork('this_month')).toMatchObject({
        value: 200,
        from: '2025-11-01',
        to: '2025-11-30',
        partial: true,
        timeZone: 'America/New_York',
    });
    expect(await newYork('last_month')).toMatchObject({ value: 11, from: '2025-10-01', to: '2025-10-31' });
    expect(await newYork('last_1_day')).toMatchObject({ value: 200, from: '2025-11-30', to: '2025-11-30' });
    expect(await newYork('2025-11-01..2025-11-30')).toMatchObject({ value: 200, to: '2025-11-30' });
    expect(await ask('UTC', 'this_month')).toMatchObject({ value: 200, from: '2025-12-01', to: '2025-12-01' });
    expect(await ask('UTC', 'last_month')).toMatchObject({ value: 10, from: '2025-11-01', to: '2025-11-30' });
});
