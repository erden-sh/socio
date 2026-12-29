/**
 * A level's past on a dashboard: from its nightly samples, for who reads its data
 * now, beside today's figure from its table; and only with its dates for a client
 * that shows them. Saves refuse such blocks still, so these are put in the store.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { sqliteData } from '@socio/data/open';
import type { SpecResult } from '@socio/shared/dataset-query/result';
import type { SampleGroup } from '@socio/shared/metrics/samples';

import { dataReads } from '../src/server/dashboards/agent-read.js';
import { SqliteDashboards } from '../src/server/dashboards/infra/sqlite/dashboards.js';
import { Dashboards } from '../src/server/dashboards/service.js';

import { flowMetric, metricsWorld, published } from './helpers/metrics-world.js';

type Json = Record<string, unknown>;
const cleanup: Array<() => unknown> = [];
beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-12-10T12:00:00Z') });
});
afterEach(async () => {
    vi.useRealTimers();
    for (const fn of cleanup.splice(0).reverse()) {
        await fn();
    }
});

const OCTOBER_ON = { between: ['2026-10-01', '2026-12-31'] };
const NOVEMBER = { between: ['2026-11-01', '2026-11-30'] };
const open = { metric: 'open_orders' };

async function world(workspaceTimeZone = 'UTC') {
    const paid = (id: string, amount_cents: number, region: string | null) => ({
        id,
        amount_cents,
        region,
        kind: 'charge',
        paid_on: '2026-11-20T10:00:00Z',
    });
    const f = await metricsWorld(cleanup, [paid('a', 500, 'n'), paid('b', 200, null), paid('c', 40, 'elsewhere')]);
    await f.declare(f.sales, 'region', {
        kind: 'select',
        settings: {
            options: [
                { id: 'n', label: 'North', color: 'green' },
                { id: 's', label: 'South', color: 'blue' },
            ],
        },
    });
    const { time: _, exclude: _e, ...rest } = flowMetric(f.sales, 'open_orders', { kind: 'balance' });
    await published(f, { ...rest, measures: [{ name: 'open', op: 'sum', field: 'amount_cents' }], value: 'open' });
    await published(f, flowMetric(f.sales));
    const versionId = await f.service.versionId('alice', { metric: 'open_orders', version: 1 });
    const runs = vi.spyOn(f.specs, 'run');
    const dashboards = new Dashboards({
        repo: new SqliteDashboards(sqliteData(f.db)),
        spaces: { spaces: () => [{ id: 's1' }], readsSpace: () => true, editsSpace: () => true } as never,
        specs: f.specs,
        metrics: {
            on: () => true,
            used: (...asked) => f.service.used(...asked),
            unrecorded: async () => [],
            kept: (...asked) => f.service.kept(...asked),
        },
        workspaceTimeZone: () => workspaceTimeZone,
    });
    const keep = (day: string, kept: number | SampleGroup[] | 'failed', datasetId = f.sales) =>
        f.samples.record({
            versionId,
            day,
            split: Array.isArray(kept) ? 'region' : '',
            datasetId,
            takenAt: 1,
            timeZone: 'UTC',
            ...(typeof kept === 'number'
                ? { state: 'taken' as const, figure: { value: kept }, groups: null }
                : Array.isArray(kept)
                  ? { state: 'taken' as const, figure: null, groups: kept }
                  : { state: kept, figure: null, groups: null }),
        });
    /** A dashboard everyone sees, over one block's query. */
    const make = async (query: Json, more: Json = {}, detail?: Json) => {
        const named = (one: Json) => (one.metrics as string[] | undefined) ?? [one.metric as string];
        const names = [...new Set([...named(query), ...(detail ? named(detail) : [])])];
        const definition = {
            schema: 1,
            title: 'Acme',
            sources: {},
            metrics: Object.fromEntries(names.map((name) => [name, { version: 1 }])),
            layout: { rows: [{ blocks: ['b'] }] },
            blocks: {
                b: { type: 'tiles', title: 'B', query: { metric: 'open_orders' }, tiles: [{ measure: 'open_orders' }] },
            },
            ...more,
        };
        const saved = { ...definition, metrics: { open_orders: { version: 1 } } };
        const { dashboard } = await dashboards.create('alice', { definition: saved } as never);
        if (names.includes('gross_sales')) {
            const sales = await f.service.versionId('alice', { metric: 'gross_sales', version: 1 });
            f.db
                .prepare(
                    `INSERT INTO dashboard_metrics (dashboardId, metric, version, versionId) VALUES (?, 'gross_sales', 1, ?)`,
                )
                .run(dashboard.id, sales);
        }
        definition.blocks.b = {
            ...definition.blocks.b,
            query: query as never,
            tiles: names.map((measure) => ({ measure })),
        };
        if (detail) {
            definition.blocks.b = {
                type: 'table',
                title: 'B',
                query,
                label: { column: 'region', label: 'Region' },
                columns: named(query).map((column) => ({ column })),
                detail: { query: detail },
            } as never;
        }
        f.db
            .prepare("UPDATE dashboards SET status = 'published', spaceId = 's1', definition = ? WHERE id = ?")
            .run(JSON.stringify(definition), dashboard.id);
        return dashboard.id;
    };
    const run = async (id: string, dated = true, who = 'alice') =>
        (await dashboards.run(who, id, {}, undefined, dated)).blocks.b!;
    const result = async (id: string, dated = true, who = 'alice') => {
        const answer = await run(id, dated, who);
        expect(answer).toMatchObject({ status: 'ok' });
        return (answer as { result: SpecResult }).result;
    };
    return { ...f, dashboards, keep, make, run, result, runs };
}

it('reads the past from its samples and the month with today from its table', async () => {
    const f = await world();
    await f.keep('2026-10-31', 300);
    await f.keep('2026-11-28', 450);
    await f.keep('2026-12-09', 9);
    const got = await f.result(await f.make({ ...open, window: OCTOBER_ON, bucket: 'month' }));
    expect(got.rows.map(({ values }) => Object.values(values))).toEqual([
        ['2026-10-01', 300],
        ['2026-11-01', 450],
        ['2026-12-01', 740],
    ]);
    expect(got.rows.map(({ recorded }) => recorded)).toEqual([
        undefined,
        { open_orders: { sampledOn: '2026-11-28' } },
        undefined,
    ]);
    expect(got.rows[2]).toMatchObject({ partial: true });
    // Never added up over time.
    expect(got.totals).toEqual({ open_orders: 740 });
    expect(got.window).toMatchObject({ from: '2026-10-01', to: '2026-12-31', partial: true });
    expect(f.runs).toHaveBeenCalledTimes(1);
});

it('asks nothing of the table for dates that are over, and says why there is no figure', async () => {
    const f = await world();
    await f.keep('2026-11-03', 100);
    const id = await f.make({ ...open, window: NOVEMBER });
    const got = await f.result(id);
    expect(got).toMatchObject({
        totals: { open_orders: null },
        totalsEmpty: { open_orders: 'not_sampled' },
        totalsRecorded: { open_orders: { notSampled: { last: '2026-11-03' } } },
    });
    expect(f.runs).not.toHaveBeenCalled();
});

it('compares with the level at the end of the earlier dates', async () => {
    const f = await world();
    await f.keep('2026-10-31', 300);
    await f.keep('2026-11-30', 450);
    const got = await f.result(await f.make({ ...open, window: NOVEMBER, compare: 'previous' }));
    expect(got.totals).toMatchObject({ open_orders: 450, 'open_orders:previous': 300 });
});

it('keeps the values that aren’t choices apart from the empty ones, now as in the past', async () => {
    const f = await world();
    await f.keep('2026-11-30', 600);
    await f.keep('2026-11-30', [
        { group: 'n', value: 400 },
        { group: null, value: 150 },
        { group: null, value: 50, other: true },
    ]);
    const id = await f.make({ ...open, window: OCTOBER_ON, bucket: 'month', groupBy: ['region'] });
    const rows = (result: SpecResult, month: string) =>
        result.rows
            .filter(({ values }) => Object.values(values).includes(month))
            .map(({ values, other }) => [values.region, values.open_orders, !!other]);
    const dated = await f.result(id);
    expect(rows(dated, '2026-11-01')).toEqual(
        expect.arrayContaining([
            ['n', 400, false],
            [null, 150, false],
            [null, 50, true],
        ]),
    );
    expect(rows(dated, '2026-12-01')).toEqual(
        expect.arrayContaining([
            ['n', 500, false],
            [null, 200, false],
            [null, 40, true],
        ]),
    );
    expect(JSON.stringify(dated)).not.toContain('elsewhere');
    // An older client has no other way to tell the two apart.
    expect(rows(await f.result(id, false), '2026-12-01')).toContainEqual(['Other values', 40, false]);
});

it('gives a client that can’t say the day no figure of another day, and leaves everyone else’s whole', async () => {
    const f = await world();
    await f.keep('2026-10-31', 300);
    await f.keep('2026-11-28', 450);
    const id = await f.make({ ...open, window: OCTOBER_ON, bucket: 'month' });
    const figures = (result: SpecResult) => result.rows.map(({ values }) => values.open_orders);
    const [older, newer] = await Promise.all([f.result(id, false), f.result(id, true)]);
    expect(figures(older)).toEqual([300, null, 740]);
    expect(older.rows[1]).toEqual({
        values: { time: '2026-11-01', open_orders: null },
        empty: { open_orders: 'not_sampled' },
    });
    expect(older).not.toHaveProperty('totalsRecorded');
    expect(figures(newer)).toEqual([300, 450, 740]);
    // From the cache the older one's run left, too.
    const again = await f.result(id, true);
    expect(again.cached).toBe(true);
    expect(again.rows).toEqual(newer.rows);
});

it('shows the past only to who reads the data now, in the unit it was saved with', async () => {
    const f = await world();
    await f.keep('2026-11-30', 450);
    const id = await f.make({ ...open, window: NOVEMBER });
    expect((await f.result(id, true, 'bob')).totals).toEqual({ open_orders: 450 });
    await f.share(f.sales, false);
    const refused = await f.run(id, true, 'bob');
    expect(refused).toEqual({ status: 'no_access', source: expect.any(String) });
    // Lost while the samples were read.
    await f.share(f.sales);
    const between = f.samples.between.bind(f.samples);
    vi.spyOn(f.samples, 'between').mockImplementation(async (...asked) => {
        const samples = await between(...asked);
        await f.share(f.sales, false);
        return samples;
    });
    expect(await f.run(id, true, 'bob')).toMatchObject({ status: 'no_access' });
    vi.mocked(f.samples.between).mockRestore();
    await f.declare(f.sales, 'amount_cents', { kind: 'currency', settings: { currency: 'EUR', minorUnits: true } }, 1);
    expect(await f.run(id)).toMatchObject({ status: 'error', code: 'dashboards.figure_changed' });
});

it('never shows a sample of another dataset', async () => {
    const f = await world();
    await f.keep('2026-11-30', 450, f.ledger);
    const got = await f.result(await f.make({ ...open, window: NOVEMBER }));
    expect(got.totals).toEqual({ open_orders: null });
});

it.each([
    ['Pacific/Kiritimati', 'ahead'],
    ['Pacific/Pago_Pago', 'behind'],
])('takes dates that end today for now when the workspace’s day is another (%s, %s)', async (zone) => {
    const f = await world(zone);
    vi.setSystemTime(Date.parse(zone.includes('Kiri') ? '2026-12-10T12:00:00Z' : '2026-12-10T05:00:00Z'));
    const today = { last_n: { count: 1, unit: 'day' } };
    const got = await f.result(await f.make({ ...open, window: today }, { timeZone: 'UTC' }));
    expect(got.totals).toEqual({ open_orders: 740 });
});

it('tells an agent the day in words, and doesn’t explain the past from today’s rows', async () => {
    const f = await world();
    await f.keep('2026-11-28', 450);
    const id = await f.make({ ...open, window: OCTOBER_ON, bucket: 'month', filter: undefined });
    const reads = dataReads({ specs: f.specs, dashboards: f.dashboards } as never);
    const preview = (await reads.previewDashboard({ kind: 'user', userId: 'alice' }, { id })) as unknown as {
        blocks: Json[];
    };
    expect(preview.blocks[0]).toMatchObject({
        recordedInRows: {
            0: { open_orders: { recordedSince: '2026-11-28' } },
            1: { open_orders: { recordedOn: '2026-11-28' } },
        },
    });
    const explained = await f.dashboards.explain('alice', id, { block: 'b', metric: 'open_orders' } as never);
    expect(explained.answer).toMatchObject({ status: 'error' });
});

it('has nothing by two splits or a filter, and says which', async () => {
    const f = await world();
    await f.keep('2026-11-30', 450);
    const filter = { field: 'region', op: 'is', value: 'n' };
    const filtered = await f.result(await f.make({ ...open, window: NOVEMBER, filter }));
    expect(filtered.totalsRecorded).toEqual({ open_orders: { notSampled: { never: 'filtered' } } });
    expect(filtered.totals).toEqual({ open_orders: null });
});

it('stands beside a metric counted over the same dates', async () => {
    const f = await world();
    await f.keep('2026-11-30', 450);
    const both = { metrics: ['open_orders', 'gross_sales'], window: NOVEMBER };
    const got = await f.result(await f.make(both));
    expect(got.totals).toEqual({ open_orders: 450, gross_sales: 740 });
});

it('opens a row of a past table to its own figures, and to none of a level’s past', async () => {
    const f = await world();
    const region = { ...open, window: NOVEMBER, groupBy: ['region'] };
    await f.keep('2026-11-30', 450);
    await f.keep('2026-11-30', [
        { group: 'n', value: 400 },
        { group: null, value: 30 },
        { group: null, value: 20, other: true },
    ]);
    const openRow = async (id: string, row: unknown[]) =>
        (await f.dashboards.detail('alice', id, { block: 'b', row: JSON.stringify(row) } as never)).answer;
    const sales = await f.make(region, {}, { metric: 'gross_sales', window: NOVEMBER });
    expect(await openRow(sales, ['n'])).toMatchObject({ status: 'ok', result: { totals: { gross_sales: 500 } } });
    expect(await openRow(sales, [null])).toMatchObject({ status: 'ok', result: { totals: { gross_sales: 200 } } });
    // Several values together: no rows are theirs alone.
    await expect(openRow(sales, [null, { other: true }])).rejects.toMatchObject({ code: 'dashboards.no_detail' });
    f.runs.mockClear();
    expect(await openRow(await f.make(region, {}, { ...open, window: NOVEMBER }), ['n'])).toMatchObject({
        status: 'ok',
        result: { totals: { open_orders: null }, totalsEmpty: { open_orders: 'not_sampled' } },
    });
    // Today's figure isn't even read for it.
    expect(f.runs).not.toHaveBeenCalled();
});
