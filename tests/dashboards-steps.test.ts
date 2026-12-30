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

it('explains a bar, and opens a row, by the step they were drawn with, though it would be another by now', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-01-31T12:00:00Z') });
    const f = await fixture([payment('a', '2026-01-19', 100), payment('b', '2026-01-21', 40)]);
    await published(f, flowMetric(f.sales));
    const query = { metric: 'gross_sales', window: 'this_quarter' };
    const table = (bucket: string) => ({
        type: 'table',
        title: 'T',
        query: { ...query, bucket },
        label: { column: 'time', label: 'When' },
        columns: [{ column: 'gross_sales' }],
        detail: { query: { ...query, groupBy: ['region'] } },
    });
    const stored = (definition: Json) =>
        f.definition({ one: definition }, { metrics: { gross_sales: { version: 1 } } });
    const month = {
        type: 'bar',
        title: 'T',
        query: { ...query, window: 'this_month', bucket: 'month' },
        xLabel: 'When',
    };
    const { dashboard } = await f.dashboards.create('alice', {
        definition: stored({ ...month, series: [{ column: 'gross_sales' }] }),
    });
    // Saves refuse it still.
    f.db
        .prepare('UPDATE dashboards SET definition = ? WHERE id = ?')
        .run(JSON.stringify(stored(table('auto'))), dashboard.id);
    const drawn = resultOf(await f.dashboards.run('alice', dashboard.id, {}));
    expect(drawn.step).toBe('day');
    // A Monday: it starts a day and a week alike.
    const row = JSON.stringify(['2026-01-19']);
    // On February 1 this quarter has 32 days.
    vi.setSystemTime(Date.parse('2026-02-01T12:00:00Z'));
    expect(resultOf(await f.dashboards.run('alice', dashboard.id, {})).step).toBe('week');
    const range = { from: drawn.window!.from, to: drawn.window!.to };
    const asked = { block: 'one', row, params: {} };
    const explained = async (more: object) =>
        (await f.dashboards.explain('alice', dashboard.id, { ...asked, metric: 'gross_sales', ...more })).answer;
    expect(await explained({ range })).toMatchObject({
        status: 'ok',
        value: 100,
        range: { from: '2026-01-19', to: '2026-01-19' },
    });
    expect(await explained({})).toMatchObject({ value: 140, range: { from: '2026-01-19', to: '2026-01-25' } });
    const rows = await f.dashboards.explainRows('alice', dashboard.id, { ...asked, metric: 'gross_sales', range });
    expect(rows.answer).toMatchObject({ status: 'ok', total: { rows: 1 } });
    const opened = async (more: object) => {
        const { answer } = await f.dashboards.detail('alice', dashboard.id, { ...asked, ...more });
        return resultOf({ blocks: { one: answer } } as unknown as UnsavedRunResponse).totals;
    };
    expect(await opened({ range })).toEqual({ gross_sales: 100 });
    expect(await opened({})).toEqual({ gross_sales: 140 });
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
])(
    'explains a bar over the dates on the screen after midnight in $zone, and none over dates it never had',
    async (at) => {
        vi.useFakeTimers({ toFake: ['Date'], now: Date.parse(at.drawnAt) });
        // 30 days to January 31 start on the 2nd, a Friday: one of these is in the week's first bar, and a day later isn't.
        const f = await fixture(
            [payment('a', '2026-01-02', 100), payment('b', '2026-01-04', 40), payment('c', '2025-01-03', 7)],
            at.zone,
        );
        await published(f, flowMetric(f.sales));
        const window = { last_n: { count: 30, unit: 'day' } };
        const query = { metric: 'gross_sales', window, bucket: 'week' };
        const table = {
            type: 'table',
            title: 'T',
            query,
            label: { column: 'time', label: 'When' },
            columns: [{ column: 'gross_sales', label: 'Sales' }],
            // Compared by a rule of its own: a year back, where dates written out would go back by their number of days.
            detail: { query: { metric: 'gross_sales', window: 'ytd', groupBy: ['region'], compare: 'previous' } },
        };
        const { dashboard } = await f.dashboards.create('alice', {
            definition: f.definition(
                { one: table },
                { timeZone: 'workspace', metrics: { gross_sales: { version: 1 } } },
            ),
        });
        const drawn = resultOf(await f.dashboards.run('alice', dashboard.id, {}));
        const range = { from: drawn.window!.from, to: drawn.window!.to };
        expect(range).toEqual({ from: '2026-01-02', to: '2026-01-31' });
        expect(drawn.rows[0]!.values).toMatchObject({ gross_sales: 140 });
        const asked = { block: 'one', row: JSON.stringify(['2025-12-29']), params: {} };
        const explained = async (more: object) =>
            (await f.dashboards.explain('alice', dashboard.id, { ...asked, metric: 'gross_sales', ...more })).answer;
        vi.setSystemTime(Date.parse(at.before));
        expect(await explained({})).toMatchObject({ value: 140 });
        expect(await explained({ range })).toMatchObject({ value: 140 });
        vi.setSystemTime(Date.parse(at.after));
        expect(await explained({ range })).toMatchObject({
            value: 140,
            range: { from: '2026-01-02', to: '2026-01-04' },
        });
        expect(await explained({})).toMatchObject({ value: 40, range: { from: '2026-01-03', to: '2026-01-04' } });
        // All the block shows, too.
        expect(await explained({ row: undefined, range })).toMatchObject({ value: 140, range });
        const { answer } = await f.dashboards.detail('alice', dashboard.id, { ...asked, range });
        expect(resultOf({ blocks: { one: answer } } as unknown as UnsavedRunResponse).totals).toEqual({
            gross_sales: 140,
            'gross_sales:previous': 7,
        });
        // A day more, and tomorrow's.
        for (const never of [
            { from: '2026-01-01', to: '2026-01-31' },
            { from: '2026-01-04', to: '2026-02-02' },
        ]) {
            await expect(explained({ range: never })).rejects.toMatchObject({ status: 404 });
            await expect(f.dashboards.detail('alice', dashboard.id, { ...asked, range: never })).rejects.toMatchObject({
                status: 404,
            });
        }
    },
);

it('takes the answer’s dates in a question about it, and no step', () => {
    const body = { block: 'one', row: '["2026-01-19"]', range: { from: '2026-01-01', to: '2026-01-31' } };
    for (const [schema, asked] of [
        [dashboardExplainBody, { ...body, metric: 'gross_sales' }],
        [dashboardDetailBody, body],
    ] as const) {
        expect(schema.safeParse(asked).success).toBe(true);
        expect(schema.safeParse({ ...asked, step: 'day' }).success).toBe(false);
        for (const range of [
            { from: '2026-02-30', to: '2026-03-01' },
            { from: 'x', to: 'y' },
            { from: '2026-01-01' },
        ]) {
            expect(schema.safeParse({ ...asked, range }).success).toBe(false);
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
