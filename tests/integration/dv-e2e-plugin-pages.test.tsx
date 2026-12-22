// @vitest-environment jsdom
/**
 * Plugin pages end to end (CB-452, flags `dashboards` and `dataset-views`):
 * a plugin page's `Dashboard` component (`@socio/plugin-ui/blocks`) asks
 * its host over the bridge, and the host does what the workspace page
 * does: `POST /api/dashboards/plugins/:id/query` on the viewer's session,
 * here against the real app. The page reads as the viewer, from the
 * datasets its plugin reaches: bound, or shared by the person, until they
 * revoke it.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it } from 'vitest';

import { Dashboard } from '@socio/plugin-ui/blocks';

import '../../packages/client/tests/setup/en-us-i18n';
import { cleanup, manifest, world } from '../helpers/plugin-world.js';

const EVENTS = {
    table: 'events',
    columns: [
        { name: 'id', type: 'TEXT', primaryKey: true },
        { name: 'kind', type: 'TEXT' },
        { name: 'amount', type: 'INTEGER' },
    ] as const,
};
const FLAGS = { dashboards: true, 'dataset-views': true };

declare global {
    var IS_REACT_ACT_ENVIRONMENT: boolean;
}

const PARENT = 'https://workspace.example';
let root: Root | undefined;
let host: HTMLDivElement;
/** The viewer the fake host asks as: its request function into the real app. */
let viewer:
    | ((path: string, method: string, body: unknown) => Promise<{ status: number; body: Record<string, unknown> }>)
    | undefined;
let pluginId = 'charts';
const asked: Array<Record<string, unknown>> = [];

beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    asked.length = 0;
    // The frame's parent: the workspace page. It forwards a query to the real route as the viewer
    // and answers the frame in the bridge's own words (`runPluginQuery`, PluginFrame.tsx).
    const parent = {
        postMessage: (message: unknown, target: string) => {
            expect(target).toBe(PARENT);
            const { id, body } = message as { id: string; body: Record<string, unknown> };
            asked.push(body);
            void viewer!(`/dashboards/plugins/${pluginId}/query`, 'POST', body).then((answer) => {
                const ok = answer.status >= 200 && answer.status < 300;
                act(() => {
                    window.dispatchEvent(
                        new MessageEvent('message', {
                            data: ok
                                ? { v: 1, source: 'socio-host', type: 'result', id, result: answer.body }
                                : {
                                      v: 1,
                                      source: 'socio-host',
                                      type: 'error',
                                      id,
                                      status: answer.status,
                                      code: String(answer.body.code),
                                      error: String(answer.body.error),
                                  },
                            origin: PARENT,
                            source: parent as unknown as Window,
                        }),
                    );
                });
            });
        },
    };
    Object.defineProperty(window, 'parent', { value: parent, configurable: true });
    const meta = document.createElement('meta');
    meta.name = 'socio-parent';
    meta.content = PARENT;
    document.head.append(meta);
    host = document.createElement('div');
    document.body.append(host);
});

afterEach(async () => {
    act(() => root?.unmount());
    root = undefined;
    host.remove();
    document.head.innerHTML = '';
    Reflect.deleteProperty(window, 'parent');
    viewer = undefined;
    for (const fn of cleanup.splice(0).reverse()) {
        await fn();
    }
});

/** The page's text, once `check` holds: polls the page, never a fixed wait. */
async function until(check: () => boolean, what: string) {
    for (let i = 0; i < 400; i++) {
        if (check()) {
            return;
        }
        await act(() => new Promise((resolve) => setTimeout(resolve, 10)));
    }
    throw new Error(`Timed out waiting for ${what}: ${host.textContent}`);
}
const render = (node: React.ReactNode) => {
    root ??= createRoot(host);
    act(() => root!.render(<main>{node}</main>));
};
const block = (name: string) => host.querySelector(`[data-block="${name}"]`);

const charts = {
    ...manifest('charts', [{ name: 'events', access: 'read', tables: [EVENTS] }]),
    name: 'Charts',
    display: 'embed',
    bridge: { query: true },
};

async function chartsWorld() {
    const f = await world(
        {},
        [
            charts,
            { ...manifest('quiet'), name: 'Quiet', display: 'embed' },
            { ...manifest('writer', [{ name: 'events', access: 'write', tables: [EVENTS] }]), name: 'Writer' },
        ],
        FLAGS,
    );
    await f.platform.plugins.install('writer');
    await f.platform.plugins.install('quiet');
    const issued = await f.exchange(f.delivered('writer'), f.proof('writer'));
    expect(issued.status).toBe(200);
    const bound = issued.body.datasets[0]!.id;
    const put = await f.withToken(issued.body.token)('/data/datasets/events/tables/events/rows', 'POST', {
        rows: [
            { id: 'e1', kind: 'card', amount: 5 },
            { id: 'e2', kind: 'cash', amount: 7 },
        ],
    });
    expect(put.status).toBe(200);
    await f.platform.plugins.install('charts', {}, { bindings: { events: { datasetId: bound } }, by: 'alice' });
    // Alice's own dataset, which only she can share with the plugin.
    const data = f.platform.data;
    const own = data.createDataset('alice', { name: 'Ledger' });
    const dot = f.workspace.dots()[0]!;
    const socio = { kind: 'dot' as const, userId: 'alice', dotId: dot.id };
    const grant = data.setGrant('alice', { dotId: dot.id, datasetId: own.id, access: 'write' });
    await data.write(socio, own.id, { op: 'create_table', input: { ...EVENTS, columns: [...EVENTS.columns] } });
    await data.write(socio, own.id, { op: 'insert', table: 'events', rows: [{ id: 'l1', kind: 'card', amount: 3 }] });
    await data.revokeGrant('alice', grant.id);
    return { f, data, bound, own: own.id, alice: await f.as('alice'), bob: await f.as('bob') };
}

const definitionOf = (dataset: string) => ({
    schema: 1,
    title: 'Events',
    sources: { events: { dataset, table: 'events' } },
    layout: { rows: [{ blocks: ['kpis', 'by_kind'] }] },
    blocks: {
        kpis: {
            type: 'tiles',
            title: 'Totals',
            query: { source: 'events', measures: [{ name: 'total', op: 'sum', field: 'amount' }] },
            tiles: [{ measure: 'total', label: 'Total' }],
        },
        by_kind: {
            type: 'table',
            title: 'By kind',
            query: {
                source: 'events',
                groupBy: [{ field: 'kind' }],
                measures: [{ name: 'total', op: 'sum', field: 'amount' }],
            },
            label: { column: 'kind', label: 'Kind' },
            columns: [{ column: 'total', label: 'Total' }],
            detail: {
                query: {
                    source: 'events',
                    groupBy: [{ field: 'id' }],
                    measures: [{ name: 'total', op: 'sum', field: 'amount' }],
                },
            },
        },
    },
});

it('draws a plugin page’s dashboard from the bound dataset as the viewer, with a row’s detail', async () => {
    const w = await chartsWorld();
    viewer = w.alice;
    render(<Dashboard definition={definitionOf(w.bound)} />);
    await until(() => (block('by_kind')?.textContent ?? '').includes('card'), 'the table');
    // Totals: 5 + 7 = 12, by kind: card 5, cash 7.
    expect(block('kpis')!.textContent).toContain('12');
    expect(block('by_kind')!.textContent).toMatch(/cash/);
    expect(asked[0]).toMatchObject({ kind: 'dashboard' });

    // A row's detail: the page asks again, with the row's key, and the rows of that group come back.
    const toggle = block('by_kind')!.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')!;
    act(() => toggle.click());
    await until(() => asked.some((body) => body.kind === 'detail'), 'the detail request');
    await until(() => (block('by_kind')?.textContent ?? '').match(/e[12]/) !== null, 'the detail rows');
    // Reading never saved a dashboard.
    expect(w.f.workspace.db.prepare('SELECT COUNT(*) AS n FROM dashboards').get()).toEqual({ n: 0 });
});

/** Every block of an answer says `no_access`. */
const noAccess = (body: Record<string, unknown>) =>
    Object.values(body.blocks as Record<string, { status: string }>).every((b) => b.status === 'no_access');

it('reads a dataset the person shared with the plugin until they revoke it, and never more than they read', async () => {
    const w = await chartsWorld();
    await w.f.platform.plugins.setAudience('charts', 'members');

    // Not shared: the plugin's page reaches nothing, as if the dataset didn't exist.
    viewer = w.alice;
    render(<Dashboard definition={definitionOf(w.own)} />);
    await until(() => asked.length >= 1, 'the first request');
    const direct = await w.alice('/dashboards/plugins/charts/query', 'POST', {
        kind: 'dashboard',
        definition: definitionOf(w.own),
    });
    expect(direct.status).toBe(200);
    expect(noAccess(direct.body)).toBe(true);
    act(() => root?.unmount());
    root = undefined;

    // Shared by Alice: the page draws it for her.
    const grant = await w.data.grantPlugin('alice', 'charts', w.own);
    render(<Dashboard definition={definitionOf(w.own)} />);
    await until(() => (block('kpis')?.textContent ?? '').includes('3'), 'the shared dataset’s total');
    act(() => root?.unmount());
    root = undefined;

    // Bob may use the plugin, but her grant is hers: through his session the page reaches nothing.
    viewer = w.bob;
    const bobs = await w.bob('/dashboards/plugins/charts/query', 'POST', {
        kind: 'dashboard',
        definition: definitionOf(w.own),
    });
    expect([bobs.status, noAccess(bobs.body)]).toEqual([200, true]);
    // And the workspace dataset it is bound to is Alice's to read, not Bob's.
    const bound = await w.bob('/dashboards/plugins/charts/query', 'POST', {
        kind: 'dashboard',
        definition: definitionOf(w.bound),
    });
    expect([bound.status, noAccess(bound.body)]).toEqual([200, true]);

    // Revoked: Alice's page loses it at once.
    expect(await w.data.revokePluginGrant('alice', grant.id)).toBe(true);
    viewer = w.alice;
    const after = await w.alice('/dashboards/plugins/charts/query', 'POST', {
        kind: 'dashboard',
        definition: definitionOf(w.own),
    });
    expect([after.status, noAccess(after.body)]).toEqual([200, true]);
    asked.length = 0;
    render(<Dashboard definition={definitionOf(w.own)} />);
    await until(() => asked.length >= 1, 'the request after revocation');
    await until(
        () =>
            ['kpis', 'by_kind'].every(
                (name) =>
                    block(name)?.querySelector('[data-state="no-access"]') !== null &&
                    block(name)?.querySelector('[data-state="no-access"]') !== undefined,
            ),
        'both blocks drawn as no access',
    );
    expect(block('kpis')?.querySelector('.block-loading')).toBeNull();
    expect(block('kpis')?.textContent ?? '').not.toContain('3');
});

it('draws nothing from a plugin that is disabled, uninstalled, or didn’t ask to query', async () => {
    const w = await chartsWorld();
    viewer = w.alice;
    const spec = { kind: 'dashboard', definition: definitionOf(w.bound) };
    expect((await w.alice('/dashboards/plugins/charts/query', 'POST', spec)).status).toBe(200);
    // Installed and enabled, but its manifest doesn't ask to query: refused, whatever it names.
    const quiet = await w.alice('/dashboards/plugins/quiet/query', 'POST', spec);
    expect([quiet.status, quiet.body.code]).toEqual([403, 'plugins.query_not_declared']);
    await w.f.platform.plugins.setEnabled('charts', false);
    expect((await w.alice('/dashboards/plugins/charts/query', 'POST', spec)).body.code).toBe(
        'plugins.query_unavailable',
    );
    await w.f.platform.plugins.setEnabled('charts', true);
    expect((await w.alice('/dashboards/plugins/charts/query', 'POST', spec)).status).toBe(200);
    await w.f.platform.plugins.uninstall('charts');
    expect((await w.alice('/dashboards/plugins/charts/query', 'POST', spec)).body.code).toBe(
        'plugins.query_unavailable',
    );
});
