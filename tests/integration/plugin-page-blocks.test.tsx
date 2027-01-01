// @vitest-environment jsdom
/**
 * A plugin's page (`Dashboard` from `@socio/plugin-ui/blocks`) over metrics, answered by the real route: its blocks
 * say of their figures what a dashboard's say, to someone with the `metrics` flag and to someone without it.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { Dashboard, type DashboardRunner } from '@socio/plugin-ui/blocks';

import { cleanup, manifest, world } from '../helpers/plugin-world.js';
// The words of the page as people read them.
import '../../packages/client/tests/setup/en-us-i18n.js';

declare global {
    var IS_REACT_ACT_ENVIRONMENT: boolean;
}

const ORDERS = {
    table: 'orders',
    columns: [
        { name: 'id', type: 'TEXT', primaryKey: true },
        { name: 'region', type: 'TEXT' },
        { name: 'paid_on', type: 'TEXT' },
        { name: 'amount', type: 'INTEGER' },
    ],
};

let root: Root | undefined;
let host: HTMLDivElement;
beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    host = document.createElement('div');
    document.body.append(host);
});
afterEach(async () => {
    act(() => root?.unmount());
    root = undefined;
    host.remove();
    vi.useRealTimers();
    for (const fn of cleanup.splice(0).reverse()) {
        await fn();
    }
});

type Api = (
    path: string,
    method?: string,
    body?: unknown,
) => Promise<{ status: number; body: Record<string, unknown> }>;

/** A plugin's page over the orders of a shop, two metrics of them, and who made those. */
async function shop() {
    const plugin = (id: string, access: string) => manifest(id, [{ name: 'shop', access, tables: [ORDERS] }]);
    const f = await world(
        {},
        [{ ...plugin('charts', 'read'), display: 'embed', bridge: { query: true } }, plugin('writer', 'write')],
        { dashboards: true, metrics: true },
    );
    await f.platform.plugins.install('writer');
    const { body: issued } = await f.exchange(f.delivered('writer'), f.proof('writer'));
    const dataset = issued.datasets[0]!.id;
    const row = (id: string, region: string, paid_on: string, amount: number | null) => ({
        ...{ id, region, paid_on, amount },
    });
    const rows = [
        row('a', 'East', '2026-11-03', 40),
        row('b', 'West', '2026-11-25', 900),
        row('c', 'East', '2026-12-04', 70),
        row('d', 'West', '2026-12-05', null),
    ];
    const written = await f.withToken(issued.token)('/data/datasets/shop/tables/orders/rows', 'POST', { rows });
    expect(written.status).toBe(200);
    await f.platform.plugins.install('charts', {}, { bindings: { shop: { datasetId: dataset } }, by: 'alice' });
    for (const [column, kind] of [
        ['paid_on', 'date'],
        ['amount', 'number'],
    ] as const) {
        const setting = { schema: 1, kind, settings: {}, baseVersion: 0 } as const;
        expect((await f.platform.data.saveFieldSetting('alice', dataset, 'orders', column, setting)).ok).toBe(true);
    }
    const alice = (await f.as('alice')) as Api;
    const of = { schema: 1, source: { dataset, table: 'orders' }, dimensions: ['region'] };
    for (const definition of [
        {
            ...{ ...of, metric: 'open_orders', label: 'Open orders', meaning: 'Not sent yet.', kind: 'balance' },
            ...{ measures: [{ name: 'open', op: 'count' }], value: 'open' },
        },
        {
            ...{ ...of, metric: 'sales', label: 'Sales', meaning: 'What was paid.', kind: 'flow' },
            ...{ time: { field: 'paid_on' }, measures: [{ name: 'paid', op: 'sum', field: 'amount' }], value: 'paid' },
        },
    ]) {
        expect((await alice('/metrics', 'POST', { definition })).status).toBe(201);
        const published = { version: 1, baseRevision: 1 };
        expect((await alice(`/metrics/${definition.metric}/publish`, 'POST', published)).status).toBe(200);
    }
    return { f, alice };
}

const tiles = (title: string, query: object, measure: string, more: object = {}) => ({
    ...{ type: 'tiles', title, query, tiles: [{ measure, label: title, ...more }] },
});
const definition = {
    schema: 1,
    title: 'Orders',
    metrics: { open_orders: { version: 1 }, sales: { version: 1 }, gone: { version: 1 } },
    sources: {},
    layout: { rows: [{ blocks: ['open', 'month', 'gone'] }, { blocks: ['regions', 'words'] }] },
    blocks: {
        open: tiles('Open orders', { metric: 'open_orders' }, 'open_orders'),
        month: tiles('Sales', { metric: 'sales', window: 'this_month', compare: 'previous' }, 'sales', {
            comparison: 'sales:previous',
        }),
        gone: tiles('Gone', { metric: 'gone' }, 'gone'),
        regions: {
            ...{ type: 'table', title: 'By region', query: { metric: 'open_orders', groupBy: ['region'] } },
            label: { column: 'region', label: 'Region' },
            columns: [{ column: 'open_orders', label: 'Open orders' }],
        },
        words: { type: 'text', title: 'Words', markdown: 'There are {{ tile.open.open_orders }} open orders.' },
    },
};

it('says that a level is as of now, and what a dashboard says of the other figures', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-12-10T12:00:00Z') });
    const { f, alice } = await shop();
    const run = async () => {
        const answer = await alice('/dashboards/plugins/charts/query', 'POST', { kind: 'dashboard', definition });
        expect(answer.status).toBe(200);
        return answer.body;
    };
    const page = { run, detail: () => Promise.reject(new Error('No rows open here.')) } as unknown as DashboardRunner;
    const said = async () => {
        root = createRoot(host);
        act(() => root!.render(<Dashboard definition={definition} run={page} />));
        await vi.waitFor(async () => {
            await act(() => new Promise((resolve) => setTimeout(resolve, 10)));
            expect(host.textContent).toContain('There are 4 open orders.');
        });
        const text = Object.fromEntries(
            [...host.querySelectorAll('[data-block]')].map((one) => [one.getAttribute('data-block'), one.textContent]),
        );
        act(() => root!.unmount());
        return text;
    };
    const withMetrics = await said();
    expect(withMetrics.open).toBe('Open orders4Now');
    expect(withMetrics.regions).toMatch(/Now$/);
    expect(withMetrics.words).toMatch(/Now$/);
    // One of this month says its days and those it is compared with, and one they can't read only that.
    expect(withMetrics.month!.replace(/\s/g, ' ')).toMatch(
        /vs Nov 1 – 10December 1 – 10, so far\.1 row .*has no amount, so it isn’t counted\.$/,
    );
    expect(withMetrics.gone).not.toContain('Now');
    await f.platform.flags.setRule('tenant', 'metrics', { enabled: false, roles: [], people: ['bob'] }, 'admin');
    expect((await alice('/metrics')).status).toBe(404);
    expect(await said()).toEqual(withMetrics);
});
