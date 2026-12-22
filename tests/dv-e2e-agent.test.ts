/**
 * A connected agent's data paths end to end (CB-452, `data:read` and
 * `dashboards:write`): a real MCP client over Streamable HTTP into `/mcp`,
 * as a person's grant. It reads what the person reads, writes only drafts,
 * patches at a version, meets conflicts and scope refusals; and the person
 * then finds its work on the web.
 */
import { afterEach, expect, it } from 'vitest';

import type { DashboardListResponse, DashboardResponse } from '@socio/shared/dashboards/api';
import { viewRoutes, type ViewListResponse } from '@socio/shared/dataset-views/contract';

import { json, makeWorld, type World } from './helpers/dv-e2e.js';

const worlds: World[] = [];
afterEach(async () => {
    for (const w of worlds.splice(0).reverse()) {
        await w.dispose();
    }
});

async function salesWorld(flags?: Record<string, boolean>) {
    const w = await makeWorld(flags ? { flags } : {});
    worlds.push(w);
    await w.table(
        'payments',
        [
            { name: 'id', type: 'TEXT', primaryKey: true },
            { name: 'amount', type: 'REAL' },
        ],
        [
            { id: 'p1', amount: 5 },
            { id: 'p2', amount: 7 },
        ],
    );
    return { w, dataset: await w.dataset() };
}

const definitionOf = (dataset: string, title = 'Payments') => ({
    schema: 1,
    title,
    sources: { sales: { dataset, table: 'payments' } },
    layout: { rows: [{ blocks: ['kpis'] }] },
    blocks: {
        kpis: {
            type: 'tiles',
            title: 'Totals',
            query: { source: 'sales', measures: [{ name: 'total', op: 'sum', field: 'amount' }] },
            tiles: [{ measure: 'total', label: 'Total' }],
        },
    },
});
const viewOf = (name: string) => ({
    name,
    layout: 'table',
    query: { sort: [{ field: 'amount', dir: 'desc' }] },
    fields: [{ field: 'id' }, { field: 'amount' }],
    options: {},
});

const WRITES = ['create_dashboard', 'update_dashboard', 'create_view', 'update_view'];

it('offers tools by the scopes granted and by the flags, and refuses a call outside them', async () => {
    const { w } = await salesWorld();
    const reader = await w.agent('alice', ['data:read']);
    const readerTools = await reader.names();
    expect(readerTools).toEqual(
        expect.arrayContaining([
            'list_data_sources',
            'describe_source',
            'preview_query',
            'list_dashboards',
            'read_dashboard',
        ]),
    );
    for (const name of WRITES) {
        expect(readerTools).not.toContain(name);
    }
    // A call to a tool the grant doesn't cover is a scope challenge, not a tool error.
    const refused = await reader.raw('create_dashboard', { definition: {} });
    expect(refused.status).toBe(403);
    expect(refused.headers.get('www-authenticate')).toContain('scope="dashboards:write"');

    const writer = await w.agent('alice', ['data:read', 'dashboards:write']);
    expect(await writer.names()).toEqual(expect.arrayContaining(WRITES));
    // A grant without the data scopes sees none of these tools.
    const pages = await w.agent('alice', ['pages:read']);
    const pageTools = await pages.names();
    for (const name of ['list_data_sources', 'create_dashboard', 'list_views']) {
        expect(pageTools).not.toContain(name);
    }

    // With the dashboards flag off for everyone, the scopes are unusable: no tools, even if granted.
    const off = await salesWorld({ 'dataset-views': true, dashboards: false });
    const stale = await off.w.agent('alice', ['data:read', 'dashboards:write']);
    const staleTools = await stale.names();
    for (const name of ['list_data_sources', 'preview_query', ...WRITES]) {
        expect(staleTools).not.toContain(name);
    }
    expect((await stale.raw('list_data_sources')).status).toBe(403);
});

it('reads only what its person reads, and never across people', async () => {
    const { w, dataset } = await salesWorld();
    const alice = await w.agent('alice', ['data:read']);
    const bob = await w.agent('bob', ['data:read']);
    const spec = {
        source: { dataset: dataset.id, table: 'payments' },
        measures: [{ name: 'total', op: 'sum', field: 'amount' }],
    };

    const listed = await alice.call('list_data_sources');
    expect(listed.value.sources.map((s: { id: string }) => s.id)).toContain(dataset.id);
    expect(listed.value.untrusted).toMatch(/untrusted data/);
    const described = await alice.call('describe_source', { source: dataset.id });
    expect(described.value.tables[0]).toMatchObject({ name: 'payments', rows: 2 });
    expect((await alice.call('preview_query', { spec })).value).toMatchObject({
        rows: [{ total: 12 }],
        truncated: false,
    });

    // Bob's grant is Bob's: Alice's dataset isn't his, and answers as one that doesn't exist.
    expect((await bob.call('list_data_sources')).value.sources.map((s: { id: string }) => s.id)).not.toContain(
        dataset.id,
    );
    const missing = await bob.call('describe_source', { source: 'no-such-dataset' });
    const hidden = await bob.call('describe_source', { source: dataset.id });
    expect(hidden).toEqual(missing);
    expect(hidden).toMatchObject({ isError: true, value: { outcome: 'not_found' } });
    expect((await bob.call('preview_query', { spec })).value).toMatchObject({ outcome: 'not_found' });
    // Shared with the workspace's Space, it is his to read too, as he reads it.
    await w.share(dataset.id);
    expect((await bob.call('preview_query', { spec })).value).toMatchObject({ rows: [{ total: 12 }] });
    // An invalid spec is explained, with its path, and runs nothing.
    const bad = await alice.call('preview_query', { spec: { ...spec, measures: [{ name: 't', op: 'sum' }] } });
    expect(bad.value).toMatchObject({ ok: false, problems: [expect.objectContaining({ path: expect.any(String) })] });
});

it('writes drafts for its person only: patches at a version, meets conflicts, and never touches a published dashboard', async () => {
    const { w, dataset } = await salesWorld();
    const agent = await w.agent('alice', ['data:read', 'dashboards:write']);

    // An invalid definition is refused with its problems, and nothing is saved.
    const broken = definitionOf(dataset.id);
    broken.blocks.kpis.query.measures[0]!.field = 'nope';
    expect((await agent.call('create_dashboard', { definition: broken })).value).toMatchObject({
        outcome: 'error',
        problems: [expect.objectContaining({ path: expect.any(String) })],
    });
    expect((await json<DashboardListResponse>(w.alice('/dashboards'))).dashboards).toEqual([]);

    const made = await agent.call('create_dashboard', { definition: definitionOf(dataset.id) });
    expect(made.value.dashboard).toMatchObject({ status: 'draft', version: 1, spaceId: null });
    const id = made.value.dashboard.id as string;
    // The person finds it on the web, as a draft only they see, and named for the agent.
    const web = await json<DashboardResponse>(w.alice(`/dashboards/${id}`));
    expect(web.dashboard).toMatchObject({ status: 'draft', ownerUserId: 'alice', canEdit: true });
    expect((await w.bob(`/dashboards/${id}`)).status).toBe(404);

    // A patch at the version read.
    const patched = await agent.call('update_dashboard', {
        id,
        baseVersion: 1,
        patch: [
            { op: 'test', path: '/title', value: 'Payments' },
            { op: 'replace', path: '/title', value: 'Payments by agent' },
        ],
    });
    expect(patched.value.dashboard).toMatchObject({ title: 'Payments by agent', version: 2 });
    // The person edits on the web meanwhile; the agent's next patch, on version 2, is a conflict.
    await json(
        w.alice(`/dashboards/${id}`, 'PUT', { baseVersion: 2, definition: definitionOf(dataset.id, 'Edited by hand') }),
    );
    const stale = await agent.call('update_dashboard', {
        id,
        baseVersion: 2,
        patch: [{ op: 'replace', path: '/title', value: 'Late' }],
    });
    expect(stale.value).toMatchObject({ outcome: 'conflict', current: { version: 3 } });
    expect((await json<DashboardResponse>(w.alice(`/dashboards/${id}`))).dashboard.title).toBe('Edited by hand');
    // A patch that can't apply changes nothing and says which operation failed.
    const failed = await agent.call('update_dashboard', {
        id,
        baseVersion: 3,
        patch: [
            { op: 'replace', path: '/title', value: 'Half' },
            { op: 'remove', path: '/blocks/missing' },
        ],
    });
    expect(failed.value).toMatchObject({ outcome: 'error', operation: 1 });
    expect((await json<DashboardResponse>(w.alice(`/dashboards/${id}`))).dashboard.version).toBe(3);

    // Published, it is the person's to change: the agent may not.
    await json(w.alice(`/dashboards/${id}/publish`, 'POST'));
    const drafts = await agent.call('update_dashboard', {
        id,
        baseVersion: 3,
        definition: definitionOf(dataset.id, 'Agent edit'),
    });
    expect(drafts.value).toMatchObject({ outcome: 'error', code: 'dashboards.drafts_only' });
    expect((await json<DashboardResponse>(w.alice(`/dashboards/${id}`))).dashboard.title).toBe('Edited by hand');

    // It can't reach another person's dashboard.
    await w.share(dataset.id);
    const theirs = await json<DashboardResponse>(
        w.bob('/dashboards', 'POST', { definition: definitionOf(dataset.id, 'Bob’s') }),
        201,
    );
    const other = await agent.call('read_dashboard', { id: theirs.dashboard.id });
    expect(other).toMatchObject({ isError: true, value: { outcome: 'not_found' } });
});

it('makes personal views, and writes only the person’s draft of a shared one', async () => {
    const { w, dataset } = await salesWorld();
    await w.share(dataset.id);
    const routes = viewRoutes(dataset.id, 'payments');
    const agent = await w.agent('bob', ['data:read', 'dashboards:write']);

    const made = await agent.call('create_view', {
        source: dataset.id,
        table: 'payments',
        definition: viewOf('Biggest'),
    });
    expect(made.value.view).toMatchObject({ name: 'Biggest', visibility: 'personal', version: 1 });
    // Bob finds it on the web; Alice doesn't.
    expect((await json<ViewListResponse>(w.bob(routes.views))).views.map((v) => v.name)).toContain('Biggest');
    expect((await json<ViewListResponse>(w.alice(routes.views))).views.map((v) => v.name)).not.toContain('Biggest');

    // A shared view of Alice's: Bob's agent saves into Bob's draft, never the view.
    const shared = await json<{ view: { id: string } }>(
        w.alice(routes.views, 'POST', {
            schema: 1,
            definition: {
                ...viewOf('Shared'),
                schema: 1,
                dataset: dataset.id,
                table: 'payments',
                visibility: 'dataset',
            },
        }),
        201,
    );
    const saved = await agent.call('update_view', {
        source: dataset.id,
        table: 'payments',
        view: shared.view.id,
        baseVersion: 1,
        definition: viewOf('Shared, by agent'),
    });
    expect(saved.value).toMatchObject({ saved: 'draft' });
    const bobs = await json<{ view: { name: string }; draft?: { definition: { name: string } } }>(
        w.bob(routes.view(shared.view.id)),
    );
    expect([bobs.view.name, bobs.draft?.definition.name]).toEqual(['Shared', 'Shared, by agent']);
    expect(
        (await json<{ view: { name: string }; draft?: unknown }>(w.alice(routes.view(shared.view.id)))).draft,
    ).toBeUndefined();
    // A second write over his draft, unnamed, is a conflict that tells him the draft exists.
    const again = await agent.call('update_view', {
        source: dataset.id,
        table: 'payments',
        view: shared.view.id,
        baseVersion: 1,
        definition: viewOf('Again'),
    });
    expect(again.value).toMatchObject({ outcome: 'conflict', code: 'dataspace.view_draft_exists' });
});
