/**
 * A plugin page's read-only queries (CB-452, build step 15a):
 * `POST /api/dashboards/plugins/:id/query` runs a spec, a dashboard or a
 * row's detail as the person, on what both the person reads and the
 * plugin reaches (a live binding its installed manifest declares, or a
 * dataset the person shared with it). Anything else answers exactly as a
 * dataset that doesn't exist; a revoked grant, a disabled or uninstalled
 * plugin and anyone outside its audience reach nothing.
 */
import { rmSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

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

/** An analytical table a writer declares (CB-387): read by DuckDB. */
const VISITS = {
    table: 'visits',
    kind: 'analytical',
    columns: [
        { name: 'event_day', type: 'DATE', notNull: true },
        { name: 'space_id', type: 'TEXT', notNull: true },
        { name: 'people', type: 'INTEGER' },
    ],
    partitionBy: { column: 'event_day', grain: 'day' },
    retainDays: 30,
};

/** The other plugins the tests install: two writers of analytical tables, an embed reading one, and two more embeds. */
const others = [
    { ...manifest('counter', [{ name: 'visits', access: 'write', tables: [VISITS] }]), name: 'Counter' },
    { ...manifest('tally', [{ name: 'visits', access: 'write', tables: [VISITS] }]), name: 'Tally' },
    {
        ...manifest('trends', [{ name: 'visits', access: 'read' }]),
        name: 'Trends',
        display: 'embed',
        bridge: { query: true },
    },
    { ...manifest('maps'), name: 'Maps', display: 'embed', bridge: { query: true } },
    { ...manifest('plainembed'), name: 'Plain embed', display: 'embed' },
];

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
            ...others,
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
    // A dashboard on it: its blocks answer `no_access`, as on a dataset that isn't there.
    const board = await query(w.alice, { kind: 'dashboard', definition: dashboard(w.own) });
    const none = await query(w.alice, { kind: 'dashboard', definition: dashboard('no-such-dataset') });
    expect(board.status).toBe(200);
    expect(Object.values(board.body.blocks as Record<string, { status: string }>).map((b) => b.status)).toEqual([
        'no_access',
        'no_access',
    ]);
    expect({ ...board, body: { ...board.body, at: 0 } }).toEqual({ ...none, body: { ...none.body, at: 0 } });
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
    // As of when the table was read, which the run says may be named; not from longer than a week ago.
    expect(run.body.rowsAsRead).toBe(true);
    const at = run.body.at as number;
    const opened = { kind: 'detail', definition, block: 'by_kind', row: '["card"]' };
    const { columns, rows } = (detail.body.answer as { result: { columns: unknown; rows: unknown } }).result;
    expect((await query(w.alice, { ...opened, at })).body.answer).toMatchObject({
        status: 'ok',
        result: { columns, rows },
    });
    const old = await query(w.alice, { ...opened, at: at - 8 * 86_400_000 });
    expect([old.status, old.body.code]).toEqual([409, 'dashboards.drawn_too_long_ago']);
    const gone = await query(w.alice, { kind: 'detail', definition, block: 'by_kind', row: '["gold"]' });
    expect([gone.status, gone.body.code]).toEqual([404, 'dashboards.row_not_found']);
    expect((await query(w.alice, { kind: 'detail', definition, block: 'kpis', row: '["card"]' })).body.code).toBe(
        'dashboards.no_detail',
    );
    expect(w.f.workspace.db.prepare('SELECT COUNT(*) AS n FROM dashboards').get()).toEqual({ n: 0 });
});

it('runs the blocks of other sources when one source’s grant is revoked, and a detail on them', async () => {
    const w = await chartsWorld();
    const grant = await w.data.grantPlugin('alice', 'charts', w.own);
    const base = dashboard(w.bound);
    const definition = {
        ...base,
        sources: { ...base.sources, ledger: { dataset: w.own, table: 'events' } },
        layout: { rows: [{ blocks: ['kpis', 'by_kind', 'ledger_kpis'] }] },
        blocks: {
            ...base.blocks,
            ledger_kpis: {
                ...base.blocks.kpis,
                query: { source: 'ledger', measures: [{ name: 'total', op: 'sum', field: 'amount' }] },
            },
        },
    };
    const both = await query(w.alice, { kind: 'dashboard', definition });
    expect(both.status).toBe(200);
    const statuses = (body: Record<string, unknown>) =>
        Object.values(body.blocks as Record<string, { status: string }>).map((b) => b.status);
    expect(statuses(both.body)).toEqual(['ok', 'ok', 'ok']);
    expect(await w.data.revokePluginGrant('alice', grant.id)).toBe(true);
    const run = await query(w.alice, { kind: 'dashboard', definition });
    expect(run.status).toBe(200);
    expect(statuses(run.body)).toEqual(['ok', 'ok', 'no_access']);
    const detail = await query(w.alice, { kind: 'detail', definition, block: 'by_kind', row: '["card"]' });
    expect(detail.status).toBe(200);
    expect(detail.body.answer).toMatchObject({ status: 'ok' });
});

it.each(['missing', 'damaged', 'in use'])('stops only the blocks over a dataset whose file is %s', async (how) => {
    const w = await chartsWorld();
    await w.data.grantPlugin('alice', 'charts', w.own);
    const base = dashboard(w.bound);
    const over = (block: object, source: string) => JSON.parse(JSON.stringify(block).replaceAll('"events"', source));
    const definition = {
        ...base,
        sources: { ...base.sources, ledger: { dataset: w.own, table: 'events' } },
        layout: { rows: [{ blocks: ['kpis', 'by_kind'] }, { blocks: ['ledger', 'checks'] }] },
        blocks: {
            ...base.blocks,
            ledger: over(base.blocks.by_kind, '"ledger"'),
            checks: { type: 'status', title: 'Checks', checks: ['events', 'ledger'] },
        },
        checks: ['events', 'ledger'].map((source) => ({
            ...{ name: source, label: source },
            count: { source, where: { field: 'kind', op: 'is_empty' }, expect: 'zero' },
        })),
    };
    const file = w.data.datasetPath({ id: w.own, ownerUserId: 'alice' });
    const db = new DatabaseSync(file);
    if (how === 'in use') {
        db.exec('BEGIN EXCLUSIVE');
    } else if (how === 'missing') {
        rmSync(file);
    } else {
        writeFileSync(file, 'x'.repeat(8192));
    }
    const { status, body } = await query(w.alice, { kind: 'dashboard', definition });
    expect(status).toBe(200);
    const { kpis, by_kind, ledger } = body.blocks as Record<string, { status: string }>;
    expect([kpis?.status, by_kind?.status]).toEqual(['ok', 'ok']);
    expect(ledger?.status).not.toBe('ok');
    expect(body.checks).toMatchObject([
        { name: 'events', status: 'pass' },
        { name: 'ledger', status: 'unknown' },
    ]);
    const opened = async (block: string) =>
        (await query(w.alice, { kind: 'detail', definition, block, row: '["card"]' })).body.answer;
    expect(await opened('by_kind')).toMatchObject({ status: 'ok' });
    expect(await opened('ledger')).toEqual(ledger);
    db.close();
});

it('counts a metric only over data the plugin reaches too, and fills it in for the page, with the flag or without', async () => {
    const { f, bound, own, alice } = await chartsWorld({ dashboards: true, metrics: true });
    const names = { shared_total: bound, own_total: own };
    for (const [metric, dataset] of Object.entries(names)) {
        const definition = {
            schema: 1,
            metric,
            label: `The ${metric}`,
            meaning: 'For a test.',
            kind: 'balance',
            source: { dataset, table: 'events' },
            measures: [{ name: 'total', op: 'count' }],
            value: 'total',
        };
        const made = await alice('/metrics', 'POST', { definition });
        expect(made.status, JSON.stringify(made.body)).toBe(201);
    }
    const definition = {
        ...dashboard(bound),
        metrics: { shared_total: { version: 1 }, own_total: { version: 1 }, no_total: { version: 1 } },
        layout: { rows: [{ blocks: ['kpis', 'by_kind'] }, { blocks: ['shared_total', 'own_total', 'no_total'] }] },
        blocks: {
            ...dashboard(bound).blocks,
            ...Object.fromEntries(
                [...Object.keys(names), 'no_total'].map((metric) => [
                    metric,
                    { type: 'tiles', title: metric, query: { metric }, tiles: [{ measure: metric }] },
                ]),
            ),
        },
    };
    const asked = async () => {
        const { status, body } = await query(alice, { kind: 'dashboard', definition });
        expect(status).toBe(200);
        expect(body.blocks).toMatchObject({
            kpis: { status: 'ok', result: { rows: [{ values: { total: 12 } }] } },
            by_kind: { status: 'ok' },
            shared_total: { status: 'ok', result: { totals: { shared_total: 2 } } },
        });
        // One the plugin doesn't reach is told as one that isn't there.
        const { own_total, no_total } = body.blocks as Record<string, unknown>;
        expect([own_total, no_total]).toEqual(
            ['own_total', 'no_total'].map((source) => ({ status: 'no_access', source })),
        );
        expect(body.definition).toMatchObject({
            blocks: { shared_total: { tiles: [{ label: 'The shared_total' }] } },
        });
        expect(JSON.stringify(body)).not.toContain('The own_total');
        // Nor whose anything is: a page has nobody to name.
        expect(body).not.toHaveProperty('notes');
        expect(JSON.stringify(body)).not.toContain('ownerUserId');
    };
    await asked();
    await f.platform.flags.setRule('tenant', 'metrics', { enabled: false, roles: [], people: ['bob'] }, 'admin');
    expect((await alice('/metrics')).status).toBe(404);
    await asked();
    // The plugin may read it now. Then its file is gone, and the others go on.
    await f.platform.data.grantPlugin('alice', 'charts', own);
    const statuses = async () => {
        const { blocks } = (await query(alice, { kind: 'dashboard', definition, fresh: true })).body;
        return Object.values(blocks as Record<string, { status: string }>).map(({ status }) => status);
    };
    expect(await statuses()).toEqual(['ok', 'ok', 'ok', 'ok', 'no_access']);
    rmSync(f.platform.data.datasetPath({ id: own, ownerUserId: 'alice' }));
    expect(await statuses()).toEqual(['ok', 'ok', 'ok', 'no_access', 'no_access']);
});

it('answers a page without metrics as it always has, for plugins built before those', async () => {
    const answers = [];
    for (const metrics of [false, true]) {
        const { bound, alice } = await chartsWorld({ dashboards: true, metrics });
        const { status, body } = await query(alice, { kind: 'dashboard', definition: dashboard(bound) });
        expect(status).toBe(200);
        answers.push(Object.keys(body));
    }
    // The last one is for pages built since, and no older one reads it.
    const parts = ['schema', 'params', 'timeZone', 'blocks', 'checks', 'at', 'rowsAsRead'];
    expect(answers).toEqual([parts, parts]);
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
    const bearer = (await w.f.platform.data.tokens.forCommand('alice', dot.id, 60_000, 'person')).token;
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

it('tells the frame which embeds may query: the launcher entry’s `query` (step 15c)', async () => {
    const launcherQuery = async (w: Awaited<ReturnType<typeof chartsWorld>>) => {
        const plugins = (await w.alice('/workspace')).body.plugins as Array<{ id: string; query?: boolean }>;
        return plugins.find((plugin) => plugin.id === 'charts')?.query;
    };
    expect(await launcherQuery(await chartsWorld())).toBe(true);
    expect(await launcherQuery(await chartsWorld({ dashboards: true }, false))).toBe(false);
});

it('answers as absent while the dashboards flag is off', async () => {
    const w = await chartsWorld({ dashboards: false });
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

/** A writer's analytical dataset with rows in it, by its token: its id. */
async function visits(w: Awaited<ReturnType<typeof chartsWorld>>, writer: string, people: number[]) {
    await w.f.platform.plugins.install(writer);
    const issued = await w.f.exchange(w.f.delivered(writer), w.f.proof(writer));
    expect(issued.status).toBe(200);
    const response = await w.f.http.request(
        'http://company-brain-app:4310/api/data/datasets/visits/tables/visits/append',
        {
            method: 'POST',
            headers: { authorization: `Bearer ${issued.body.token}`, 'content-type': 'application/x-ndjson' },
            body: people
                .map((count, i) => JSON.stringify({ event_day: '2026-11-10', space_id: `s${i}`, people: count }))
                .join('\n'),
        },
    );
    expect(response.status).toBe(200);
    return issued.body.datasets[0]!.id;
}

const visitsSpec = (dataset: string) => ({
    kind: 'spec',
    spec: { source: { dataset, table: 'visits' }, measures: [{ name: 'total', op: 'sum', field: 'people' }] },
});

it('reads an analytical table through DuckDB when bound or shared, and nothing else', async () => {
    const w = await chartsWorld();
    const counted = await visits(w, 'counter', [2, 3]);
    const tallied = await visits(w, 'tally', [10]);
    await w.f.platform.plugins.install('trends', {}, { bindings: { visits: { datasetId: counted } }, by: 'alice' });
    const trends = (body: unknown) => query(w.alice, body, 'trends');

    // Bound: read by DuckDB, as the person, audited through the plugin.
    const bound = await trends(visitsSpec(counted));
    expect([bound.status, bound.body.engine, totalOf(bound.body)]).toEqual([200, 'duckdb', 5]);
    const audited = w.f.workspace.db
        .prepare("SELECT detail FROM data_audit WHERE datasetId=? AND action='analytics_query' ORDER BY createdAt")
        .all(counted) as Array<{ detail: string }>;
    expect(audited.at(-1)?.detail).toMatch(/^through plugin:trends: query spec: /);

    // Neither bound nor shared: as a dataset that doesn't exist.
    const neither = await trends(visitsSpec(tallied));
    expect(neither.status).toBe(404);
    expect(neither).toEqual(await trends(visitsSpec('no-such-dataset')));

    // Shared by Alice: read by DuckDB, until she stops.
    expect((await w.alice(`/data/datasets/${tallied}/plugins/trends`, 'PUT')).status).toBe(200);
    const shared = await trends(visitsSpec(tallied));
    expect([shared.status, shared.body.engine, totalOf(shared.body)]).toEqual([200, 'duckdb', 10]);
    expect((await w.alice(`/data/datasets/${tallied}/plugins/trends`, 'DELETE')).status).toBe(200);
    expect(await trends(visitsSpec(tallied))).toEqual(neither);
});

it('shares a dataset from its page with a plugin the person may use, and only theirs', async () => {
    const w = await chartsWorld();
    await w.f.platform.plugins.install('maps');
    await w.f.platform.plugins.install('plainembed');
    const path = `/data/datasets/${w.own}/plugins`;
    // Offered: installed embeds that read workspace data, by name; not one without bridge.query.
    const before = await w.alice(path);
    expect(before.body).toEqual({
        plugins: [
            { id: 'charts', name: 'Charts' },
            { id: 'maps', name: 'Maps' },
        ],
        grants: [],
    });
    const shared = await w.alice(`${path}/maps`, 'PUT');
    expect(shared.status).toBe(200);
    expect(shared.body.grants).toEqual([
        { id: expect.any(String), pluginId: 'maps', name: 'Maps', createdAt: expect.any(Number), available: true },
    ]);
    // Sharing again keeps the one grant.
    expect(((await w.alice(`${path}/maps`, 'PUT')).body.grants as unknown[]).length).toBe(1);
    expect(totalOf((await query(w.alice, spec(w.own), 'maps')).body)).toBe(3);

    // Refused: a plugin without bridge.query, and one not installed.
    for (const plugin of ['plainembed', 'nope']) {
        const refused = await w.alice(`${path}/${plugin}`, 'PUT');
        expect([refused.status, refused.body.code]).toEqual([404, 'dataspace.plugin_unavailable']);
    }
    // Bob's own dataset: nothing is offered while the plugins are open to admins only.
    const bobs = `/data/datasets/${w.data.createDataset('bob', { name: 'Notes' }).id}/plugins`;
    expect((await w.bob(bobs)).body).toEqual({ plugins: [], grants: [] });
    expect((await w.bob(`${bobs}/maps`, 'PUT')).body.code).toBe('dataspace.plugin_unavailable');
    await w.f.platform.plugins.setAudience('maps', 'members');
    expect((await w.bob(bobs)).body.plugins).toEqual([{ id: 'maps', name: 'Maps' }]);
    // Bob can't read Alice's dataset: as if it weren't there, whatever he asks.
    for (const [method, sub] of [
        ['GET', ''],
        ['PUT', '/maps'],
        ['DELETE', '/maps'],
    ] as const) {
        const answer = await w.bob(`${path}${sub}`, method);
        expect([answer.status, answer.body.code]).toEqual([404, 'dataspace.dataset_not_found']);
    }
    // Disabled: listed as off, and its pages read nothing; shareable again once enabled.
    await w.f.platform.plugins.setEnabled('maps', false);
    const off = await w.alice(path);
    expect(off.body.grants).toMatchObject([{ pluginId: 'maps', available: false }]);
    expect((off.body.plugins as Array<{ id: string }>).map((p) => p.id)).toEqual(['charts']);
    expect((await w.alice(`${path}/maps`, 'PUT')).body.code).toBe('dataspace.plugin_unavailable');
    await w.f.platform.plugins.setEnabled('maps', true);

    // Stopped: its pages reach it no more; stopping again changes nothing.
    const stopped = await w.alice(`${path}/maps`, 'DELETE');
    expect([stopped.status, stopped.body.grants]).toEqual([200, []]);
    expect((await query(w.alice, spec(w.own), 'maps')).body.code).toBe('dataspace.dataset_not_found');
    expect((await w.alice(`${path}/maps`, 'DELETE')).status).toBe(200);
    expect(
        w.f.workspace.db
            .prepare(
                "SELECT action, detail FROM data_audit WHERE datasetId=? AND action LIKE 'plugin_%' ORDER BY createdAt",
            )
            .all(w.own)
            .map((row) => ({ ...row })),
    ).toEqual([
        { action: 'plugin_grant', detail: 'shared read-only with plugin:maps' },
        { action: 'plugin_grant', detail: 'shared read-only with plugin:maps' },
        { action: 'plugin_revoke', detail: 'no longer shared with plugin:maps' },
    ]);
});

it('answers the sharing routes as absent while the dashboards flag is off', async () => {
    const w = await chartsWorld({ dashboards: false });
    for (const [method, sub] of [
        ['GET', ''],
        ['PUT', '/charts'],
        ['DELETE', '/charts'],
    ] as const) {
        const answer = await w.alice(`/data/datasets/${w.own}/plugins${sub}`, method);
        expect([answer.status, answer.body.code]).toEqual([404, 'flags.unavailable']);
    }
    expect(w.data.pluginGrantsOf('alice')).toEqual([]);
});

it('lists for a page’s picker exactly the datasets the person may share with the plugin (step 15f)', async () => {
    const w = await chartsWorld();
    await w.f.platform.plugins.install('maps');
    await w.f.platform.plugins.install('plainembed');
    const shareable = (api: Api, plugin: string) => api(`/data/plugins/${plugin}/shareable-datasets`);
    // Alice (an admin) reads her own dataset and the workspace one the charts plugin is bound to.
    const listed = await shareable(w.alice, 'maps');
    expect(listed.status).toBe(200);
    const ids = (listed.body.datasets as Array<{ id: string; name: string }>).map((d) => d.id);
    expect(ids).toContain(w.own);
    expect(ids).toContain(w.bound);
    expect(listed.body.datasets).toContainEqual({ id: w.own, name: 'Ledger' });
    // Each one listed is one the share takes.
    for (const id of ids) {
        expect((await w.alice(`/data/datasets/${id}/plugins/maps`, 'PUT')).status).toBe(200);
    }
    // Bob reads neither: his list holds only his own, once the plugin is open to him.
    const notes = w.data.createDataset('bob', { name: 'Notes' }).id;
    const closed = await shareable(w.bob, 'maps');
    expect([closed.status, closed.body.code]).toEqual([404, 'dataspace.plugin_unavailable']);
    await w.f.platform.plugins.setAudience('maps', 'members');
    expect((await shareable(w.bob, 'maps')).body).toEqual({ datasets: [{ id: notes, name: 'Notes' }] });
    // Nothing for a plugin without bridge.query, one not installed, or one disabled: as the share answers.
    for (const plugin of ['plainembed', 'nope']) {
        const refused = await shareable(w.alice, plugin);
        expect([refused.status, refused.body.code]).toEqual([404, 'dataspace.plugin_unavailable']);
    }
    await w.f.platform.plugins.setEnabled('maps', false);
    expect((await shareable(w.alice, 'maps')).body.code).toBe('dataspace.plugin_unavailable');
});

it('answers the picker’s list as absent while the dashboards flag is off', async () => {
    const w = await chartsWorld({ dashboards: false });
    const answer = await w.alice('/data/plugins/charts/shareable-datasets');
    expect([answer.status, answer.body.code]).toEqual([404, 'flags.unavailable']);
});
