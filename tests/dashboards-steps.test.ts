/**
 * `"bucket": "auto"`: the step the server chooses by the length of the dates,
 * said in the answer, for a query over a table and one over metrics; and the
 * most points a named step gives over a range the reader chose. It runs, and
 * isn't saved yet.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { sqliteData } from '@socio/data/open';
import { dashboardDetailBody, type UnsavedRunResponse } from '@socio/shared/dashboards/api';
import { chartModel, chartX } from '@socio/shared/dashboards/blocks';
import { checkDashboardDefinition, readDashboardDefinition } from '@socio/shared/dashboards/definition';
import { dashboardExplainBody } from '@socio/shared/dashboards/explain';
import { autoStep } from '@socio/shared/dashboards/steps';
import { addDays, bucketsOf } from '@socio/shared/dataset-query/dates';
import type { SpecResult } from '@socio/shared/dataset-query/result';

import { SqliteDashboards } from '../src/server/dashboards/infra/sqlite/dashboards.js';
import { Dashboards } from '../src/server/dashboards/service.js';

import { flowMetric, metricsWorld, published, ratioMetric, refundsMetric } from './helpers/metrics-world.js';

type Json = Record<string, unknown>;
const cleanup: Array<() => unknown> = [];
afterEach(async () => {
    vi.useRealTimers();
    for (const fn of cleanup.splice(0).reverse()) {
        await fn();
    }
});

const RANGE = { $param: 'range' };
const between = (from: string, to: string) => ({ range: { between: [from, to] as [string, string] } });
const payment = (id: string, day: string, amount_cents: number) => ({
    id,
    amount_cents,
    kind: 'charge',
    paid_on: `${day}T12:00:00Z`,
});

const PAYMENTS = [
    payment('p1', '2026-01-05', 1000),
    payment('p2', '2026-01-06', 500),
    payment('p3', '2026-03-20', 300),
];
async function fixture(rows = PAYMENTS, zone = 'UTC') {
    const f = await metricsWorld(cleanup, rows);
    const dashboards: Dashboards = new Dashboards({
        repo: new SqliteDashboards(sqliteData(f.db)),
        spaces: { spaces: () => [], readsSpace: () => true, editsSpace: () => true },
        specs: f.specs,
        metrics: {
            on: () => true,
            used: (...asked) => f.service.used(...asked),
            unrecorded: (...asked) => f.service.unrecorded(...asked),
            kept: (...asked) => f.service.kept(...asked),
            publishWith: (...asked) => f.service.publishWith(...asked),
            publishProblems: (...asked) => f.service.publishProblems(...asked),
        },
        workspaceTimeZone: () => zone,
    });
    const table = { source: 'pay', measures: [{ name: 'sum', op: 'sum', field: 'amount_cents' }] };
    const plain = (bucket: string, window: unknown = RANGE): Json => ({
        ...table,
        time: { field: 'paid_on', bucket },
        ...(window ? { window } : {}),
    });
    const chart = (query: Json, more: Json = {}) => ({
        type: 'bar',
        title: 'Sales',
        query,
        xLabel: 'When',
        series: [{ column: query.metric ?? 'sum', label: 'Sales' }],
        ...more,
    });
    const definition = (blocks: Json, extra: Json = {}) => ({
        schema: 1,
        title: 'Acme',
        sources: { pay: { dataset: f.sales, table: 'payments' } },
        parameters: [{ name: 'range', label: 'Dates', kind: 'window', default: 'trailing_12_months', remember: 'url' }],
        layout: { rows: Object.keys(blocks).map((name) => ({ blocks: [name] })) },
        blocks,
        ...extra,
    });
    return { ...f, dashboards, plain, chart, definition };
}
const resultOf = ({ blocks }: UnsavedRunResponse, name = 'one') => {
    expect(blocks[name]).toMatchObject({ status: 'ok' });
    return (blocks[name] as { result: SpecResult }).result;
};

describe('the step for some dates', () => {
    const days = (count: number, from = '2024-01-01') => autoStep({ from, to: addDays(from, count - 1) });

    it('grows with them, whatever months and years are among them', () => {
        expect([1, 31].map((n) => days(n))).toEqual(['day', 'day']);
        expect([32, 90, 189].map((n) => days(n))).toEqual(['week', 'week', 'week']);
        expect([190, 366].map((n) => days(n))).toEqual(['month', 'month']);
        expect(autoStep({ from: '2024-01-01', to: '2026-12-31' })).toBe('month');
        expect(autoStep({ from: '2024-01-01', to: '2027-01-01' })).toBe('quarter');
        expect(autoStep({ from: '2020-01-01', to: '2029-12-31' })).toBe('quarter');
        expect(autoStep({ from: '2020-01-01', to: '2030-01-01' })).toBe('year');
    });

    it('gives few enough points to draw, for up to 40 years', () => {
        for (let count = 1; count <= 40 * 365; count += 13) {
            const range = { from: '1990-02-10', to: addDays('1990-02-10', count - 1) };
            expect(bucketsOf(range, autoStep(range), range.to).length, `${count} days`).toBeLessThanOrEqual(42);
        }
    });
});

describe('a block that says "auto"', () => {
    it('gets the step of the range chosen, by name, over a table and over a metric alike', async () => {
        const f = await fixture();
        await published(f, flowMetric(f.sales));
        const definition = f.definition(
            {
                one: f.chart(f.plain('auto')),
                same: { ...f.chart(f.plain('auto')), query: { block: 'one' } },
                metric: f.chart({ metric: 'gross_sales', window: RANGE, bucket: 'auto' }),
                fixed: f.chart(f.plain('month')),
            },
            { metrics: { gross_sales: { version: 1 } } },
        );
        const ran = async (from: string, to: string) => {
            const run = await f.dashboards.preview('alice', definition, between(from, to));
            expect(resultOf(run, 'fixed')).not.toHaveProperty('step');
            const [one, same, metric] = ['one', 'same', 'metric'].map((name) => resultOf(run, name));
            expect(same).toEqual(one);
            const figures = ({ rows, columns }: SpecResult, column: string) =>
                rows.map(({ values }) => [values[chartX({ columns }, undefined)!], values[column] ?? null]);
            const drawn = figures(one!, 'sum').filter(([, sum]) => sum !== null);
            expect(figures(metric!, 'gross_sales').filter(([, sum]) => sum)).toEqual(drawn);
            expect(metric!.step).toBe(one!.step);
            return [one!.step, one!.rows.length, drawn];
        };
        expect(await ran('2026-01-01', '2026-01-31')).toEqual([
            'day',
            31,
            [
                ['2026-01-05', 1000],
                ['2026-01-06', 500],
            ],
        ]);
        expect(await ran('2026-01-05', '2026-03-29')).toEqual([
            'week',
            12,
            [
                ['2026-01-05', 1500],
                ['2026-03-16', 300],
            ],
        ]);
        expect(await ran('2026-01-01', '2026-12-31')).toEqual([
            'month',
            12,
            [
                ['2026-01-01', 1500],
                ['2026-03-01', 300],
            ],
        ]);
    });

    it('keeps one step for the dates and those they are compared with, where these alone would get another', async () => {
        const f = await fixture([
            payment('a', '2024-01-05', 700),
            payment('b', '2024-01-20', 800),
            payment('c', '2024-07-08', 40),
            payment('d', '2025-01-05', 1000),
            payment('e', '2025-12-10', 9),
            { ...payment('f', '2024-01-06', 70), kind: 'refund' },
            { ...payment('g', '2024-01-21', 400), kind: 'refund' },
            { ...payment('h', '2025-01-06', 10), kind: 'refund' },
        ]);
        await published(f, flowMetric(f.sales));
        await published(f, refundsMetric(f.sales));
        await published(f, ratioMetric());
        // Both parts of the ratio by the same step, too.
        const names = ['gross_sales', 'refund_rate'];
        const metric = (name: string, bucket: string, compare: string) =>
            f.chart({ metric: name, window: RANGE, bucket, compare });
        // 189 days, and 190 a year before with its February 29; then 31 days, and 32 or 190 for whole periods.
        for (const [from, to, step] of [
            ['2025-01-01', '2025-07-08', 'week'],
            ['2024-01-01', '2024-07-07', 'week'],
            ['2025-12-01', '2025-12-31', 'day'],
        ] as const) {
            const pairs = names.flatMap((name) =>
                ['previous', 'previous_year'].map((compare) => [name, compare] as const),
            );
            const blocks = Object.fromEntries(
                pairs.flatMap(([name, compare]) => [
                    [`auto_${name}_${compare}`, metric(name, 'auto', compare)],
                    [`named_${name}_${compare}`, metric(name, step, compare)],
                ]),
            );
            const metrics = { gross_sales: { version: 1 }, refund_rate: { version: 1 } };
            const run = await f.dashboards.preview('alice', f.definition(blocks, { metrics }), between(from, to));
            for (const [name, compare] of pairs) {
                const auto = resultOf(run, `auto_${name}_${compare}`);
                const named = resultOf(run, `named_${name}_${compare}`);
                expect(auto.step).toBe(step);
                expect([auto.rows, auto.totals, auto.windows], `${from} ${name} ${compare}`).toEqual([
                    named.rows,
                    named.totals,
                    named.windows,
                ]);
            }
            if (from === '2025-01-01') {
                const earlier = (name: string) =>
                    resultOf(run, `auto_${name}_previous_year`)
                        .rows.map(({ values }) => values[`${name}:previous_year`])
                        .filter(Boolean);
                expect(earlier('gross_sales')).toEqual([700, 800, 40]);
                expect(earlier('refund_rate')).toEqual([0.1, 0.5]);
            }
        }
    });

    it('is a chart a client from before can read and draw, with its dates as labels', async () => {
        const f = await fixture();
        const run = await f.dashboards.preview(
            'alice',
            f.definition({ one: f.chart(f.plain('auto')) }),
            between('2026-01-01', '2026-12-31'),
        );
        const block = readDashboardDefinition(f.definition({ one: f.chart(f.plain('auto')) }))!.blocks.one!;
        if (block.type !== 'bar') {
            throw new Error(`It reads as ${block.type}.`);
        }
        // What such a client goes by: the block's own axis, which names no step.
        expect(block.bucket).toBeUndefined();
        const result = resultOf(run);
        const model = chartModel(result, { x: chartX(result, block.x)!, series: block.series });
        expect(model.labels.slice(0, 2)).toEqual(['2026-01-01', '2026-02-01']);
        expect(result.step).toBe('month');
    });

    it('needs a window, leaves out its axis’s step, and is for a table’s own rows', async () => {
        const f = await fixture();
        const codes = (blocks: Json) =>
            (checkDashboardDefinition(f.definition(blocks)).problems as Array<{ path: string; code?: string }>).map(
                ({ path, code }) => `${path} ${code}`,
            );
        expect(codes({ one: f.chart(f.plain('auto', null)) })).toEqual([
            '$.blocks.one.query.time.bucket auto_step_window',
        ]);
        expect(
            codes({
                one: f.chart(f.plain('auto')),
                shares: { ...f.chart(f.plain('day')), query: { block: 'one' }, bucket: 'month' },
            }),
        ).toEqual(['$.blocks.shares.bucket auto_step_axis']);
        const rows = {
            type: 'table',
            title: 'T',
            query: f.plain('auto'),
            label: { column: 'paid_on', label: 'When' },
            columns: [{ column: 'sum', label: 'Sum' }],
        };
        expect(codes({ one: rows })).toEqual([]);
        expect(codes({ one: { ...rows, label: { ...rows.label, bucket: 'day' } } })).toEqual([
            '$.blocks.one.label.bucket auto_step_axis',
        ]);
        expect(codes({ one: { ...rows, query: f.plain('month'), detail: { query: f.plain('auto') } } })).toEqual([
            '$.blocks.one.detail.query.time.bucket auto_step_detail',
        ]);
    });

    it('opens a table’s row to the days of its step', async () => {
        const f = await fixture();
        const definition = f.definition({
            one: {
                type: 'table',
                title: 'T',
                query: f.plain('auto'),
                label: { column: 'paid_on', label: 'When' },
                columns: [{ column: 'sum', label: 'Sum' }],
                detail: {
                    query: {
                        source: 'pay',
                        groupBy: [{ field: 'id' }],
                        measures: [{ name: 'sum', op: 'sum', field: 'amount_cents' }],
                    },
                },
            },
        });
        const opened = async (from: string, to: string, row: string) => {
            const { answer } = await f.dashboards.previewDetail('alice', definition, {
                block: 'one',
                row: JSON.stringify([row]),
                params: between(from, to),
            });
            return resultOf({ blocks: { one: answer } } as unknown as UnsavedRunResponse).rows.map((r) => r.values.id);
        };
        expect(await opened('2026-01-01', '2026-01-31', '2026-01-05')).toEqual(['p1']);
        expect(await opened('2026-01-05', '2026-03-29', '2026-01-05')).toEqual(['p1', 'p2']);
    });

    it('runs unsaved, and is refused by a save, for a table and for a metric', async () => {
        const f = await fixture();
        await published(f, flowMetric(f.sales));
        const metrics = { metrics: { gross_sales: { version: 1 } } };
        const metric = f.definition(
            { one: f.chart({ metric: 'gross_sales', window: 'this_quarter', bucket: 'auto' }) },
            metrics,
        );
        for (const [definition, problems] of [
            [f.definition({ one: f.chart(f.plain('auto')) }), ['$.blocks.one.query.time.bucket auto_step_not_saved']],
            [metric, ['$.blocks.one.query.window window_not_saved', '$.blocks.one.query.bucket auto_step_not_saved']],
        ] as const) {
            resultOf(await f.dashboards.preview('alice', definition));
            const refused = (await f.dashboards.create('alice', { definition }).then(
                () => ({}),
                (error: unknown) => error,
            )) as { extra?: { problems: Array<{ path: string; code: string }> } };
            expect(refused.extra?.problems.map(({ path, code }) => `${path} ${code}`)).toEqual(problems);
        }
    });
});

/** `block` of a dashboard as Alice's, though a save might refuse it yet. */
async function stored(f: Awaited<ReturnType<typeof fixture>>, block: Json) {
    const named = { timeZone: 'workspace', metrics: { gross_sales: { version: 1 } } };
    const plain = {
        type: 'bar',
        title: 'T',
        query: { metric: 'gross_sales', window: 'this_month', bucket: 'month' },
        xLabel: 'When',
        series: [{ column: 'gross_sales', label: 'Sales' }],
    };
    const { dashboard } = await f.dashboards.create('alice', { definition: f.definition({ one: plain }, named) });
    f.db
        .prepare('UPDATE dashboards SET definition = ? WHERE id = ?')
        .run(JSON.stringify(f.definition({ one: block }, named)), dashboard.id);
    const { id } = dashboard;
    const row = (key: string) => JSON.stringify([key]);
    return {
        run: () => f.dashboards.run('alice', id, {}),
        explained: async (more: Json) =>
            (await f.dashboards.explain('alice', id, { block: 'one', metric: 'gross_sales', params: {}, ...more }))
                .answer,
        rows: async (more: Json) =>
            (await f.dashboards.explainRows('alice', id, { block: 'one', metric: 'gross_sales', params: {}, ...more }))
                .answer,
        opened: async (key: string, at?: number) => {
            const asked = { block: 'one', row: row(key), params: {}, ...(at ? { at } : {}) };
            const { answer } = await f.dashboards.detail('alice', id, asked);
            return resultOf({ blocks: { one: answer } } as unknown as UnsavedRunResponse).totals;
        },
        row,
    };
}
const salesTable = (query: Json, detail: Json) => ({
    type: 'table',
    title: 'T',
    query: { metric: 'gross_sales', ...query },
    label: { column: 'time', label: 'When' },
    columns: [{ column: 'gross_sales', label: 'Sales' }],
    detail: { query: { metric: 'gross_sales', groupBy: ['region'], ...detail } },
});
const clock = (time: string) => vi.setSystemTime(Date.parse(time));

it('explains a bar, and opens a row, by the step they were drawn with, though it would be another by now', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-01-31T12:00:00Z') });
    const f = await fixture([payment('a', '2026-01-19', 100), payment('b', '2026-01-21', 40)]);
    await published(f, flowMetric(f.sales));
    const window = 'this_quarter';
    const page = await stored(f, salesTable({ window, bucket: 'auto' }, { window }));
    const drawn = await page.run();
    expect(resultOf(drawn).step).toBe('day');
    // On February 1 this quarter has 32 days, and that Monday starts a week.
    clock('2026-02-01T12:00:00Z');
    expect(resultOf(await page.run()).step).toBe('week');
    const row = page.row('2026-01-19');
    const { at } = drawn;
    expect(await page.explained({ row, at })).toMatchObject({ value: 100, range: { to: '2026-01-19' } });
    expect(await page.explained({ row })).toMatchObject({ value: 140, range: { to: '2026-01-25' } });
    expect(await page.rows({ row, at })).toMatchObject({ status: 'ok', total: { rows: 1 } });
    expect(await page.opened('2026-01-19', at)).toEqual({ gross_sales: 100 });
    expect(await page.opened('2026-01-19')).toEqual({ gross_sales: 140 });
});

it.each([
    { zone: 'UTC', drawnAt: '2026-01-31T12:00:00Z', before: '2026-01-31T23:50:00Z', after: '2026-02-01T00:10:00Z' },
    // The server's day has changed when it is drawn, the workspace's hasn't.
    {
        zone: 'America/New_York',
        drawnAt: '2026-02-01T03:00:00Z',
        before: '2026-02-01T04:50:00Z',
        after: '2026-02-01T05:10:00Z',
    },
    // And the other way around.
    {
        zone: 'Asia/Tokyo',
        drawnAt: '2026-01-31T03:00:00Z',
        before: '2026-01-31T14:50:00Z',
        after: '2026-01-31T15:10:00Z',
    },
])('explains a bar over the dates on the screen after midnight in $zone', async (times) => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse(times.drawnAt) });
    // 30 days to January 31 start on the 2nd, a Friday: one of these is in the week's first bar, and a day later isn't.
    const f = await fixture(
        [payment('a', '2026-01-02', 100), payment('b', '2026-01-04', 40), payment('c', '2025-01-03', 7)],
        times.zone,
    );
    await published(f, flowMetric(f.sales));
    const window = { last_n: { count: 30, unit: 'day' } };
    // Compared by a rule of its own: a year back, not a number of days.
    const page = await stored(f, salesTable({ window, bucket: 'week' }, { window: 'ytd', compare: 'previous' }));
    const drawn = await page.run();
    const { at } = drawn;
    expect(resultOf(drawn).window).toMatchObject({ from: '2026-01-02', to: '2026-01-31' });
    expect(resultOf(drawn).rows[0]!.values).toMatchObject({ gross_sales: 140 });
    const row = page.row('2025-12-29');
    clock(times.before);
    expect(await page.explained({ row })).toMatchObject({ value: 140 });
    expect(await page.explained({ row, at })).toMatchObject({ value: 140 });
    clock(times.after);
    // Turn by turn: an answer kept for one day is never the other's.
    for (let turn = 0; turn < 2; turn++) {
        expect(await page.explained({ row, at })).toMatchObject({
            value: 140,
            range: { from: '2026-01-02', to: '2026-01-04' },
        });
        expect(await page.explained({ row })).toMatchObject({
            value: 40,
            range: { from: '2026-01-03', to: '2026-01-04' },
        });
    }
    expect(await page.explained({ at })).toMatchObject({ value: 140, range: { from: '2026-01-02', to: '2026-01-31' } });
    expect(await page.opened('2025-12-29', at)).toEqual({ gross_sales: 140, 'gross_sales:previous': 7 });
});

it('reads a relative filter as of when the figure was drawn', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-01-31T13:00:00Z') });
    const f = await fixture([payment('a', '2026-01-31', 100)]);
    await published(f, flowMetric(f.sales, 'gross_sales', { dimensions: ['paid_on'] }));
    const filter = { field: 'paid_on', op: 'within', value: { relative: 'past', count: 1, unit: 'day' } };
    const page = await stored(f, {
        type: 'tiles',
        title: 'T',
        query: { metric: 'gross_sales', window: 'this_month', filter },
        tiles: [{ measure: 'gross_sales', label: 'Sales' }],
    });
    const drawn = await page.run();
    expect(resultOf(drawn).totals).toEqual({ gross_sales: 100 });
    clock('2026-02-01T13:00:00Z');
    expect(await page.explained({ at: drawn.at })).toMatchObject({ value: 100 });
    expect(await page.rows({ at: drawn.at })).toMatchObject({ status: 'ok', total: { rows: 1 } });
});

it('opens a row of a month that was over by the day it was drawn, not by the first with those dates', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-02-27T12:00:00Z') });
    const f = await fixture([payment('a', '2026-01-20', 100), payment('b', '2026-02-10', 40)]);
    await published(f, flowMetric(f.sales, 'gross_sales', { dimensions: ['region'] }));
    const table = salesTable({ window: 'previous_month', groupBy: ['region'] }, { window: 'ytd' });
    const page = await stored(f, { ...table, label: { column: 'region', label: 'Region' } });
    const drawn = await page.run();
    const key = resultOf(drawn).rows[0]!.values.region as string;
    expect(await page.opened(key)).toEqual({ gross_sales: 140 });
    clock('2026-03-01T12:00:00Z');
    expect(await page.opened(key, drawn.at)).toEqual({ gross_sales: 140 });
});

it('goes back a week at most, and to no moment still to come', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-01-31T12:00:00Z') });
    const f = await fixture([payment('a', '2026-01-19', 100)]);
    await published(f, flowMetric(f.sales));
    const page = await stored(f, salesTable({ window: 'this_month', bucket: 'month' }, { window: 'this_month' }));
    const now = Date.now();
    const refused = { status: 409, code: 'dashboards.drawn_too_long_ago' };
    const week = 7 * 86_400_000;
    // Within a minute, another clock is only a little ahead.
    for (const at of [now - week, now, now + 60_000]) {
        expect(await page.explained({ at })).toMatchObject({ status: 'ok' });
    }
    for (const at of [now - week - 1, now + 60_001]) {
        await expect(page.explained({ at })).rejects.toMatchObject(refused);
        await expect(page.rows({ at })).rejects.toMatchObject(refused);
        await expect(page.opened('2026-01-01', at)).rejects.toMatchObject(refused);
    }
    for (const [schema, asked] of [
        [dashboardExplainBody, { block: 'one', metric: 'gross_sales' }],
        [dashboardDetailBody, { block: 'one', row: '["a"]' }],
    ] as const) {
        expect(schema.safeParse({ ...asked, at: now }).success).toBe(true);
        for (const more of [{ at: 0 }, { at: -1 }, { at: 1.5 }, { at: '2026-01-31' }, { at: now, step: 'day' }]) {
            expect(schema.safeParse({ ...asked, ...more }).success).toBe(false);
        }
    }
});

it('asks for a shorter range where a named step gives more than 400 points over the one chosen, and only there', async () => {
    const f = await fixture();
    await published(f, flowMetric(f.sales));
    const definition = f.definition(
        {
            one: f.chart(f.plain('day')),
            metric: f.chart({ metric: 'gross_sales', window: RANGE, bucket: 'day' }),
            auto: f.chart(f.plain('auto')),
            own: f.chart(f.plain('day', { between: ['2024-01-01', '2026-12-31'] })),
        },
        { metrics: { gross_sales: { version: 1 } } },
    );
    const short = await f.dashboards.preview('alice', definition, between('2026-01-01', '2027-02-04'));
    expect([resultOf(short).rows.length, resultOf(short, 'metric').rows.length]).toEqual([400, 400]);
    const long = await f.dashboards.preview('alice', definition, between('2026-01-01', '2027-02-05'));
    for (const name of ['one', 'metric']) {
        expect(long.blocks[name]).toEqual({
            status: 'error',
            code: 'dataspace.spec_too_many_buckets',
            message: 'Too many days for one block: at most 400. Choose a shorter range.',
            step: 'day',
        });
    }
    expect(resultOf(long, 'auto').step).toBe('month');
    // What counts are the dates chosen: a year before, these 400 days are 401.
    const compared = f.definition(
        { one: f.chart({ metric: 'gross_sales', window: RANGE, bucket: 'day', compare: 'previous_year' }) },
        { metrics: { gross_sales: { version: 1 } } },
    );
    const leap = await f.dashboards.preview('alice', compared, between('2025-01-01', '2026-02-04'));
    expect(resultOf(leap).rows).toHaveLength(400);
    // Its author chose those dates and that step: it is cut short as before.
    expect(resultOf(long, 'own')).toMatchObject({ truncated: true });
});
