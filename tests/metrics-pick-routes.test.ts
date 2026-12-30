/**
 * What a person who picks a metric for a dashboard asks: its figure, how it may
 * be shown, and the block as it would be, all as them and before anything is saved.
 */
import { afterEach, expect, it, vi } from 'vitest';

import type { DashboardResponse, DashboardRunResponse, UnsavedRunResponse } from '@socio/shared/dashboards/api';
import { readDashboardDefinition } from '@socio/shared/dashboards/definition';
import {
    addMetricBlock,
    onlyBlock,
    type MetricBlockWords,
    type MetricShow,
    type WrittenDashboard,
} from '@socio/shared/dashboards/metric-block';
import type { MetricChoicesResponse, MetricFigure } from '@socio/shared/metrics/api';

import { json, makeWorld } from './helpers/dv-e2e.js';
import {
    flowMetric as flow,
    METRIC_COLUMNS,
    ratioMetric as rate,
    refundsMetric as refunds,
} from './helpers/metrics-world.js';

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
    vi.restoreAllMocks();
    for (const fn of cleanup.splice(0).reverse()) {
        await fn();
    }
});

const row = (id: string, amount_cents: number, region: string, paid_on: string, kind = 'charge') => ({
    ...{ id, amount_cents, region, paid_on, kind },
    is_test: false,
});
const november = { between: ['2026-11-01', '2026-11-30'] as [string, string] };

async function world(flags: Record<string, boolean> = { metrics: true, dashboards: true }) {
    const w = await makeWorld({ flags });
    cleanup.push(w.dispose);
    await w.table('payments', METRIC_COLUMNS as Parameters<typeof w.table>[1], [
        row('1', 500, 'East', '2026-11-03'),
        row('2', 1500, 'West', '2026-11-20'),
        row('3', 200, 'West', '2026-11-21', 'refund'),
        row('4', 900, 'West', '2026-10-05'),
    ]);
    const { id } = await w.dataset();
    await w.share(id);
    const declare = async (column: string, setting: object) => {
        const body = { schema: 1, settings: {}, ...setting, baseVersion: 0 };
        expect((await w.platform.data.saveFieldSetting('alice', id, 'payments', column, body)).ok).toBe(true);
    };
    await declare('amount_cents', { kind: 'currency', settings: { currency: 'USD', minorUnits: true } });
    await declare('region', { kind: 'text', label: 'Sales region' });
    const make = (definition: unknown) => json(w.alice('/metrics', 'POST', { definition }), 201);
    const publish = async (definition: { metric: string }) => {
        await make(definition);
        await json(w.alice(`/metrics/${definition.metric}/publish`, 'POST', { version: 1, baseRevision: 1 }));
    };
    return { ...w, id, make, publish };
}
type World = Awaited<ReturnType<typeof world>>;
const code = async (response: Response | Promise<Response>, status: number) =>
    (await json<{ code: string }>(response, status)).code;
const choicesOf = async (w: World, metric: string, query = '') =>
    (await json<MetricChoicesResponse>(w.bob(`/metrics/${metric}/choices${query}`))).choices;

const words: MetricBlockWords = {
    range: 'Date range',
    time: 'Date',
    share: 'Share',
    overTime: (metric, step) => `${metric} by ${step}`,
    splitBy: (metric, field) => `${metric} by ${field}`,
};
const empty = (): WrittenDashboard => ({
    schema: 1,
    title: 'Acme',
    sources: {},
    layout: { rows: [{ blocks: ['intro'] }] },
    blocks: { intro: { type: 'text', title: 'About', markdown: 'Sales.' } },
});

it('answers a metric’s figure over the dashboard’s dates, for who reads its data', async () => {
    const w = await world();
    await w.publish(flow(w.id));
    const ask = (as: World['alice'], body: object = {}) => as('/metrics/gross_sales/query', 'POST', body);
    const found = await json<MetricFigure>(ask(w.bob, { range: november, version: 1 }));
    expect(found).toMatchObject({
        value: 2000,
        range: { from: '2026-11-01', to: '2026-11-30' },
        metric: { metric: 'gross_sales', version: 1 },
    });
    expect(await json(ask(w.bob, { range: { between: ['2020-01-01', '2020-01-31'] } }))).toMatchObject({
        value: null,
        empty: 'no_rows',
    });
    expect(await code(ask(w.bob, { version: 2 }), 404)).toBe('metrics.not_found');
    await w.share(w.id, null);
    expect(await code(ask(w.bob), 404)).toBe('metrics.not_found');
});

it('says whose data it can’t read to who sees the metric only through a dashboard', async () => {
    const w = await world();
    await w.publish(flow(w.id));
    const added = addMetricBlock(empty(), await choicesOf(w, 'gross_sales'), 'figure', words, { timeZone: 'UTC' });
    const { dashboard } = await json<DashboardResponse>(
        w.alice('/dashboards', 'POST', {
            spaceId: w.workspace.dots()[0]!.spaceId,
            definition: added.ok && added.definition,
        }),
        201,
    );
    await json(w.alice(`/dashboards/${dashboard.id}/publish`, 'POST', {}));
    await w.share(w.id, null);
    expect(await code(w.bob('/metrics/gross_sales/query', 'POST', {}), 403)).toBe('metrics.no_data');
});

it('stops reading a figure nobody waits for any more', async () => {
    const w = await world();
    await w.publish(flow(w.id));
    const login = await w.app.request('/api/auth/mock/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId: 'bob' }),
    });
    const left = new AbortController();
    const real = w.platform.data.query.bind(w.platform.data);
    const stopped: boolean[] = [];
    // The read is under way when the person goes: it goes on only once their leaving got to it.
    const reading = vi.spyOn(w.platform.data, 'query').mockImplementation(async (...args) => {
        const signal = args[5]!;
        await new Promise<void>((resolve) => {
            signal.addEventListener('abort', () => resolve(), { once: true });
            setImmediate(() => left.abort());
        });
        return real(...args).catch((error: unknown) => {
            stopped.push((error as { code?: string }).code === 'dataspace.query_canceled');
            throw error;
        });
    });
    const answered = await w.app.request('/api/metrics/gross_sales/query', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', cookie: login.headers.get('set-cookie')!.split(';')[0]! },
        body: JSON.stringify({ range: november }),
        signal: left.signal,
    });
    expect(answered.ok).toBe(false);
    expect(stopped).toEqual([true]);
    reading.mockRestore();
    expect(await json(w.bob('/metrics/gross_sales/query', 'POST', { range: november }))).toMatchObject({ value: 2000 });
});

it('says how a dashboard may show a metric, by the names its fields have', async () => {
    const w = await world();
    await w.publish(flow(w.id, 'gross_sales', { dimensions: ['region', 'kind', 'made_on'] }));
    await w.publish(refunds(w.id));
    await w.publish(rate());
    const region = { field: 'region', label: 'Sales region' };
    expect(await choicesOf(w, 'gross_sales')).toEqual({
        ...{
            metric: 'gross_sales',
            version: 1,
            kind: 'flow',
            label: 'Gross sales',
            dates: 'any',
            overTime: true,
            addsUp: true,
        },
        splits: [region, { field: 'kind', label: 'kind' }],
    });
    expect((await choicesOf(w, 'refund_rate', '?version=1')).splits).toEqual([region]);
    expect(await code(w.bob('/metrics/gross_sales/choices?version=2'), 404)).toBe('metrics.not_found');
});

it('runs a block before it is added, and shows then what the dashboard shows after', async () => {
    const w = await world();
    await w.publish(flow(w.id));
    const { dashboard } = await json<DashboardResponse>(w.alice('/dashboards', 'POST', { definition: empty() }), 201);
    let [version, definition] = [dashboard.version, empty()];
    const metric = await choicesOf(w, 'gross_sales');
    const params = { range: november };
    for (const show of ['figure', 'time', { split: 'region' }] satisfies MetricShow[]) {
        const added = addMetricBlock(definition, metric, show, words, { timeZone: 'UTC' });
        if (!added.ok) {
            throw new Error(added.full);
        }
        const alone = onlyBlock(added.definition, added.block, 'gross_sales');
        const preview = await json<UnsavedRunResponse>(
            w.alice('/dashboards/preview', 'POST', { definition: alone, params }),
        );
        const saved = await json<DashboardResponse>(
            w.alice(`/dashboards/${dashboard.id}?form=edit`, 'PUT', {
                baseVersion: version,
                definition: added.definition,
            }),
        );
        [version, definition] = [saved.dashboard.version, added.definition];
        const run = await json<DashboardRunResponse>(w.alice(`/dashboards/${dashboard.id}/run`, 'POST', { params }));
        const [before, after] = [preview.blocks[added.block]!, run.blocks[added.block]!];
        if (before.status !== 'ok' || after.status !== 'ok') {
            throw new Error('no figures');
        }
        expect(before.result.totals).toMatchObject({ gross_sales: 2000 });
        expect([before.result.columns, before.result.rows]).toEqual([after.result.columns, after.result.rows]);
        // What it draws it by is what the page draws the saved one by.
        const page = await json<DashboardResponse>(w.alice(`/dashboards/${dashboard.id}`));
        expect(readDashboardDefinition(preview.definition)!.blocks[added.block]).toEqual(
            readDashboardDefinition(page.dashboard.definition)!.blocks[added.block],
        );
    }
});

it('previews one block, of what the person reads, only with metrics on', async () => {
    const w = await world();
    await w.publish(flow(w.id));
    const metric = await choicesOf(w, 'gross_sales');
    const added = addMetricBlock(empty(), metric, 'figure', words, { timeZone: 'UTC' });
    const definition = added.ok ? onlyBlock(added.definition, added.block, 'gross_sales') : {};
    const preview = (as: World['alice'], body: object) => as('/dashboards/preview', 'POST', body);
    expect(await code(preview(w.alice, { definition: added.ok && added.definition }), 400)).toBe(
        'dashboards.bad_request',
    );
    const source = { payments: { dataset: w.id, table: 'payments' } };
    const count = { source: 'payments', measures: [{ name: 'n', op: 'count' }] };
    const tiles = { type: 'tiles', title: 'Count', query: count, tiles: [{ measure: 'n' }] };
    for (const other of [
        { checks: [] },
        { sources: source },
        { sources: source, blocks: { gross_sales: tiles } },
        { blocks: { gross_sales: { type: 'text', title: 'About', markdown: 'Sales.' } } },
    ]) {
        expect(await code(preview(w.alice, { definition: { ...definition, ...other } }), 400)).toBe(
            'dashboards.bad_request',
        );
    }
    await w.share(w.id, null);
    expect(await code(preview(w.bob, { definition }), 400)).toBe('dashboards.invalid');
    const off = await world({ metrics: false, dashboards: true });
    expect(await code(preview(off.alice, { definition }), 404)).toBe('flags.unavailable');
});
