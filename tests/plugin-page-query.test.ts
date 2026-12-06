/**
 * A plugin page's read-only queries (CB-452, build step 15a):
 * `POST /api/dashboards/plugins/:id/query` runs a spec, a dashboard or a
 * row's detail as the person, on what both the person reads and the
 * plugin reaches (a live binding its installed manifest declares, or a
 * dataset the person shared with it). Anything else answers exactly as a
 * dataset that doesn't exist; a revoked grant, a disabled or uninstalled
 * plugin and anyone outside its audience reach nothing.
 */
import { Hono } from 'hono';
import { afterEach, expect, it } from 'vitest';

import { sqliteData } from '@socio/data/open';
import type { AppEnv } from '@socio/foundation/http/app-env';

import { pluginQueryRoutes } from '../src/server/dashboards/plugin-query.js';
import { SqlitePluginGrants } from '../src/server/dataspace/infra/sqlite/plugin-grants.js';
import { parseManifest } from '../src/server/plugins/catalog.js';

import { cleanup, manifest, world } from './helpers/plugin-world.js';
import { testDatabase } from './helpers/test-database.js';

afterEach(async () => {
    for (const fn of cleanup.splice(0).reverse()) {
        await fn();
    }
});

const EVENTS = {
    table: 'events',
    columns: [
        { name: 'id', type: 'TEXT', primaryKey: true },
        { name: 'kind', type: 'TEXT' },
        { name: 'amount', type: 'INTEGER' },
    ] as const,
};

/** An embed that asks for `bridge.query` and reads the `events` need. */
const charts = (query = true) => ({
    ...manifest('charts', [{ name: 'events', access: 'read', tables: [EVENTS] }]),
    name: 'Charts',
    display: 'embed',
    bridge: { query },
});

type World = Awaited<ReturnType<typeof world>>;
type Api = (
    path: string,
    method?: string,
    body?: unknown,
) => Promise<{ status: number; body: Record<string, unknown> }>;

async function chartsWorld(flags: Record<string, boolean> = { dashboards: true }, query = true) {
    const f = await world(
        {},
        [
            charts(query),
            { ...manifest('writer', [{ name: 'events', access: 'write', tables: [EVENTS] }]), name: 'Writer' },
        ],
        flags,
    );
    // The writer fills the workspace dataset the charts plugin reads.
    await f.platform.plugins.install('writer');
    const issued = await f.exchange(f.delivered('writer'), f.proof('writer'));
    expect(issued.status).toBe(200);
    const writer = f.withToken(issued.body.token);
    const bound = issued.body.datasets[0]!.id;
    expect(
        (
            await writer('/data/datasets/events/tables/events/rows', 'POST', {
                rows: [
                    { id: 'e1', kind: 'card', amount: 5 },
                    { id: 'e2', kind: 'cash', amount: 7 },
                ],
            })
        ).status,
    ).toBe(200);
    await f.platform.plugins.install('charts', {}, { bindings: { events: { datasetId: bound } }, by: 'alice' });
    // Alice's own dataset, which she may share with the plugin.
    const data = f.platform.data;
    const own = data.createDataset('alice', { name: 'Ledger' });
    const dot = f.workspace.dots()[0]!;
    const socio = { kind: 'dot' as const, userId: 'alice', dotId: dot.id };
    const grant = data.setGrant('alice', { dotId: dot.id, datasetId: own.id, access: 'write' });
    await data.write(socio, own.id, { op: 'create_table', input: { ...EVENTS, columns: [...EVENTS.columns] } });
    await data.write(socio, own.id, { op: 'insert', table: 'events', rows: [{ id: 'l1', kind: 'card', amount: 3 }] });
    await data.revokeGrant('alice', grant.id);
    const alice = (await f.as('alice')) as Api;
    const bob = (await f.as('bob')) as Api;
    return { f, data, bound, own: own.id, alice, bob };
}

const spec = (dataset: string) => ({
    kind: 'spec',
    spec: {
        source: { dataset, table: 'events' },
        measures: [{ name: 'total', op: 'sum', field: 'amount' }],
    },
});

const query = (api: Api, body: unknown, plugin = 'charts') => api(`/dashboards/plugins/${plugin}/query`, 'POST', body);

const totalOf = (body: Record<string, unknown>) =>
    (body.rows as Array<{ values: Record<string, unknown> }>)[0]?.values.total;

const dashboard = (dataset: string) => ({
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

const audit = (f: World, datasetId: string) =>
    f.workspace.db
        .prepare(
            "SELECT actorKind, actorId, detail FROM data_audit WHERE datasetId=? AND action='query' ORDER BY createdAt",
        )
        .all(datasetId) as Array<{ actorKind: string; actorId: string; detail: string }>;

it('takes bridge.query only as true or false, and only on an embed', () => {
    expect(parseManifest(charts(), 'catalog').bridge).toEqual({ query: true });
    expect(() => parseManifest({ ...charts(), bridge: { query: 'yes' } }, 'catalog')).toThrow(/bridge.query must be/);
    expect(() => parseManifest({ ...charts(), display: 'tab' }, 'catalog')).toThrow(/bridge.query is for an embed/);
});

it('reads a bound dataset as the person, audited as theirs through the plugin', async () => {
    const w = await chartsWorld();
    const answer = await query(w.alice, spec(w.bound));
    expect(answer.status).toBe(200);
    expect(totalOf(answer.body)).toBe(12);
    expect(audit(w.f, w.bound).at(-1)).toMatchObject({
        actorKind: 'user',
        actorId: 'alice',
        detail: expect.stringMatching(/^through plugin:charts: /),
    });
});

it('audits a plugin’s read the cache answers, as the person’s through the plugin', async () => {
    const w = await chartsWorld();
    // The person's own run fills the cache; the plugin's same spec is answered from it.
    const { kind: _, ...own } = spec(w.bound);
    expect((await w.alice('/data/specs/run', 'POST', own)).status).toBe(200);
    const before = audit(w.f, w.bound).length;
    const answer = await query(w.alice, spec(w.bound));
    expect([answer.status, answer.body.cached]).toEqual([200, true]);
    expect(audit(w.f, w.bound).slice(before)).toEqual([
        { actorKind: 'user', actorId: 'alice', detail: 'through plugin:charts: cached spec: 1 row(s)' },
    ]);
});

it('answers a dataset the plugin doesn’t reach exactly as one that doesn’t exist', async () => {
    const w = await chartsWorld();
    // Alice reads her own dataset, but hasn't shared it with the plugin.
    const unbound = await query(w.alice, spec(w.own));
    const missing = await query(w.alice, spec('no-such-dataset'));
    expect(unbound.status).toBe(404);
    expect(unbound).toEqual(missing);
    expect(unbound.body.code).toBe('dataspace.dataset_not_found');
    // A dashboard on it: the same problem as on a dataset that isn't there.
    const board = await query(w.alice, { kind: 'dashboard', definition: dashboard(w.own) });
    const none = await query(w.alice, { kind: 'dashboard', definition: dashboard('no-such-dataset') });
    expect(board.status).toBe(400);
    expect(board.body.code).toBe('dashboards.invalid');
    expect(board).toEqual(none);
    expect(audit(w.f, w.own)).toEqual([]);
});

it('reads a dataset the person shared, until they revoke it', async () => {
    const w = await chartsWorld();
    const grant = await w.data.grantPlugin('alice', 'charts', w.own);
    expect((await w.data.grantPlugin('alice', 'charts', w.own)).id).toBe(grant.id);
    expect(totalOf((await query(w.alice, spec(w.own))).body)).toBe(3);
    // Shared with charts only: another plugin's pages don't reach it.
    expect(w.data.pluginGrantsOf('alice').map((g) => g.pluginId)).toEqual(['charts']);
    expect(await w.data.revokePluginGrant('bob', grant.id)).toBe(false);
    expect(await w.data.revokePluginGrant('alice', grant.id)).toBe(true);
    const revoked = await query(w.alice, spec(w.own));
    expect(revoked).toEqual(await query(w.alice, spec('no-such-dataset')));
    expect(await w.data.revokePluginGrant('alice', grant.id)).toBe(false);
});

it('never reads more than the person does: bound or shared, the person’s access still counts', async () => {
    const w = await chartsWorld();
    await w.f.platform.plugins.setAudience('charts', 'members');
    // Bob may use the plugin, but can't read the workspace dataset it is bound to.
    const bound = await query(w.bob, spec(w.bound));
    expect(bound.status).toBe(404);
    expect(bound.body.code).toBe('dataspace.dataset_not_found');
    // Nor can anyone share a dataset they can't read.
    await expect(w.data.grantPlugin('bob', 'charts', w.own)).rejects.toThrow(/not found/);
    // Alice's grant is hers: Bob doesn't read through it.
    await w.data.grantPlugin('alice', 'charts', w.own);
    expect((await query(w.bob, spec(w.own))).status).toBe(404);
    expect((await query(w.alice, spec(w.own))).status).toBe(200);
});

it('refuses a plugin outside the person’s audience, disabled or uninstalled; uninstalling ends grants', async () => {
    const w = await chartsWorld();
    await w.data.grantPlugin('alice', 'charts', w.own);
    // Bob is outside the admins-only audience.
    const outside = await query(w.bob, spec(w.bound));
    expect([outside.status, outside.body.code]).toEqual([404, 'plugins.query_unavailable']);
    expect(await query(w.alice, spec(w.bound), 'nope')).toEqual(outside);

    await w.f.platform.plugins.setEnabled('charts', false);
    for (const dataset of [w.bound, w.own]) {
        const disabled = await query(w.alice, spec(dataset));
        expect([disabled.status, disabled.body.code]).toEqual([404, 'plugins.query_unavailable']);
    }
    await w.f.platform.plugins.setEnabled('charts', true);
    expect((await query(w.alice, spec(w.own))).status).toBe(200);

    await w.f.platform.plugins.uninstall('charts');
    expect((await query(w.alice, spec(w.own))).body.code).toBe('plugins.query_unavailable');
    expect(w.data.pluginGrantsOf('alice', 'charts')).toEqual([]);
    // Reinstalled, it starts with nothing shared.
    await w.f.platform.plugins.install('charts', {}, { bindings: { events: null }, by: 'alice' });
    expect((await query(w.alice, spec(w.own))).body.code).toBe('dataspace.dataset_not_found');
    expect((await query(w.alice, spec(w.bound))).body.code).toBe('dataspace.dataset_not_found');
});

it('shares nothing with a reinstall when an older runtime uninstalled without revoking', async () => {
    const w = await chartsWorld();
    await w.data.grantPlugin('alice', 'charts', w.own);
    expect((await query(w.alice, spec(w.own))).status).toBe(200);
    // The previous release's uninstall: everything but the grants' revocation.
    const host = (w.f.platform.plugins as unknown as { datasets: { revokeGrants?: unknown } }).datasets;
    const revokeGrants = host.revokeGrants;
    host.revokeGrants = undefined;
    await w.f.platform.plugins.uninstall('charts');
    host.revokeGrants = revokeGrants;
    // A later install, a millisecond on at least.
    await new Promise((resolve) => setTimeout(resolve, 5));
    await w.f.platform.plugins.install('charts', {}, { bindings: { events: null }, by: 'alice' });
    const stale = await query(w.alice, spec(w.own));
    expect([stale.status, stale.body.code]).toEqual([404, 'dataspace.dataset_not_found']);
    expect(w.data.pluginGrantsOf('alice', 'charts')).toEqual([]);
    // Shared again with this install, it reads.
    await w.data.grantPlugin('alice', 'charts', w.own);
    expect((await query(w.alice, spec(w.own))).status).toBe(200);
});

it('runs an inline dashboard and a row’s detail, and saves nothing', async () => {
    const w = await chartsWorld();
    const definition = dashboard(w.bound);
    const run = await query(w.alice, { kind: 'dashboard', definition });
    expect(run.status).toBe(200);
    const blocks = run.body.blocks as Record<string, { status: string }>;
    expect([blocks.kpis?.status, blocks.by_kind?.status]).toEqual(['ok', 'ok']);
    const only = await query(w.alice, { kind: 'dashboard', definition, blocks: ['kpis'] });
    expect(Object.keys(only.body.blocks as object)).toEqual(['kpis']);
    expect((await query(w.alice, { kind: 'dashboard', definition, blocks: ['nope'] })).body.code).toBe(
        'dashboards.unknown_block',
    );

    const detail = await query(w.alice, { kind: 'detail', definition, block: 'by_kind', row: '["card"]' });
    expect(detail.status).toBe(200);
    expect(detail.body.answer).toMatchObject({ status: 'ok' });
    const gone = await query(w.alice, { kind: 'detail', definition, block: 'by_kind', row: '["gold"]' });
    expect([gone.status, gone.body.code]).toEqual([404, 'dashboards.row_not_found']);
    expect((await query(w.alice, { kind: 'detail', definition, block: 'kpis', row: '["card"]' })).body.code).toBe(
        'dashboards.no_detail',
    );
    expect(w.f.workspace.db.prepare('SELECT COUNT(*) AS n FROM dashboards').get()).toEqual({ n: 0 });
});

it('refuses a body out of shape, and anything but a session', async () => {
    const w = await chartsWorld();
    for (const body of [{}, { kind: 'sql', sql: 'SELECT 1' }, { ...spec(w.bound), extra: 1 }]) {
        expect((await query(w.alice, body)).body.code).toBe('dashboards.bad_request');
    }
    // A data token (a socio's computer's) for the same person: refused at
    // the edge, which opens only the data routes to tokens; the route's own
    // session check stands behind that.
    const dot = w.f.workspace.dots()[0]!;
    const bearer = w.f.platform.data.tokens.forCommand('alice', dot.id, 60_000, 'person').token;
    const response = await w.f.http.request('/api/dashboards/plugins/charts/query', {
        method: 'POST',
        headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' },
        body: JSON.stringify(spec(w.bound)),
    });
    const token = { status: response.status, body: (await response.json()) as { code: string } };
    expect([token.status, token.body.code]).toEqual([401, 'sign_in']);
    expect(audit(w.f, w.bound).filter((row) => row.detail.startsWith('through plugin:'))).toEqual([]);
});

it('refuses a plugin whose manifest doesn’t ask for bridge.query', async () => {
    const w = await chartsWorld({ dashboards: true }, false);
    const answer = await query(w.alice, spec(w.bound));
    expect([answer.status, answer.body.code]).toEqual([403, 'plugins.query_not_declared']);
});

it('answers as absent while the dashboards flag is off', async () => {
    const w = await chartsWorld({});
    const answer = await query(w.alice, spec(w.bound));
    expect([answer.status, answer.body.code]).toEqual([404, 'flags.unavailable']);
});

it('refuses a service key, a data token or a plugin’s own service even when it names a person', async () => {
    const ran: string[] = [];
    for (const set of [
        { serviceKey: { keyId: 'k1' } },
        { dataToken: { userId: 'alice' } },
        { pluginService: { pluginId: 'charts' } },
    ]) {
        const app = new Hono<AppEnv>();
        app.use('*', async (c, next) => {
            c.set('user', { id: 'alice', name: 'Alice', role: 'admin' } as never);
            for (const [key, value] of Object.entries(set)) {
                c.set(key as never, value as never);
            }
            await next();
        });
        app.route(
            '/',
            pluginQueryRoutes({
                dashboards: {
                    preview: async () => (ran.push('preview'), {}) as never,
                    previewDetail: async () => (ran.push('detail'), {}) as never,
                },
                specs: { run: async () => (ran.push('spec'), {}) as never },
                plugins: { current: () => ran.push('plugin') as never, mayUse: () => true },
                flags: { enabled: () => true },
            }),
        );
        const response = await app.request('/dashboards/plugins/charts/query', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(spec('d1')),
        });
        expect([response.status, ((await response.json()) as { code: string }).code]).toEqual([
            403,
            'plugins.query_session_only',
        ]);
    }
    expect(ran).toEqual([]);
});

it('keeps a grant and its revocation whatever an unrelated unit of work does', async () => {
    const db = testDatabase();
    cleanup.push(() => db.close());
    const data = sqliteData(db);
    const grants = new SqlitePluginGrants(data);
    /** Another request's unit of work, open while the grant is written, then rolled back. */
    const unrelated = async (during: () => Promise<unknown>) => {
        let release!: () => void;
        const held = new Promise<void>((resolve) => (release = resolve));
        const failing = data.uow.run(
            async () => {
                await held;
                throw new Error('rolled back');
            },
            { label: 'unrelated' },
        );
        // Its transaction is open before the grant's write starts.
        for (let hop = 0; hop < 50 && !db.isTransaction; hop++) {
            await Promise.resolve();
        }
        expect(db.isTransaction).toBe(true);
        const write = during();
        release();
        await expect(failing).rejects.toThrow('rolled back');
        return write;
    };
    const grant = await unrelated(() =>
        grants.grant({ id: 'g1', userId: 'alice', pluginId: 'charts', datasetId: 'd1', createdAt: 1 }),
    );
    expect(grant).toMatchObject({ id: 'g1', revokedAt: null });
    expect(grants.live('alice', 'charts', 'd1')?.id).toBe('g1');
    expect(await unrelated(() => grants.revoke('alice', 'g1', 2, 'alice'))).toBe(true);
    expect(grants.live('alice', 'charts', 'd1')).toBeUndefined();
    await grants.grant({ id: 'g2', userId: 'alice', pluginId: 'charts', datasetId: 'd1', createdAt: 3 });
    expect(await unrelated(() => grants.revokeForPlugin('charts', 4, 'system'))).toBe(1);
    expect(grants.liveFor('alice')).toEqual([]);
});
