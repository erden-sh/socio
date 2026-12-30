/**
 * `"bucket": "auto"`: the step the server chooses by the length of the dates,
 * said in the answer, for a query over a table and one over metrics; and the
 * most points a named step gives over a range the reader chose. It runs, and
 * isn't saved yet.
 */
import { afterEach, describe, expect, it } from 'vitest';

import { sqliteData } from '@socio/data/open';
import type { UnsavedRunResponse } from '@socio/shared/dashboards/api';
import { chartModel, chartX } from '@socio/shared/dashboards/blocks';
import { checkDashboardDefinition, readDashboardDefinition } from '@socio/shared/dashboards/definition';
import { autoStep } from '@socio/shared/dashboards/steps';
import { addDays, bucketsOf } from '@socio/shared/dataset-query/dates';
import type { SpecResult } from '@socio/shared/dataset-query/result';

import { SqliteDashboards } from '../src/server/dashboards/infra/sqlite/dashboards.js';
import { Dashboards } from '../src/server/dashboards/service.js';

import { flowMetric, metricsWorld, published } from './helpers/metrics-world.js';

type Json = Record<string, unknown>;
const cleanup: Array<() => unknown> = [];
afterEach(async () => {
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

async function fixture() {
    const f = await metricsWorld(cleanup, [
        payment('p1', '2026-01-05', 1000),
        payment('p2', '2026-01-06', 500),
        payment('p3', '2026-03-20', 300),
    ]);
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
        workspaceTimeZone: () => 'UTC',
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
    // Its author chose those dates and that step: it is cut short as before.
    expect(resultOf(long, 'own')).toMatchObject({ truncated: true });
});
