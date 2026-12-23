/**
 * Connected agents' data tools that write (CB-452, build step 14b,
 * `dashboards:write`): drafts for the person, as the person, naming the
 * agent (decision 9). A new dashboard is a draft only they see; only
 * drafts change, by a whole definition or a JSON Patch at the version
 * read; views are personal, or the person's draft of a shared one, never
 * over a draft they have unless the agent names it; an unsaved
 * definition previews without being saved. No write tools without the
 * scope, and no view tools while the views' flag is off.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Context } from 'effect';
import { afterEach, expect, it } from 'vitest';

import type { AgentScope } from '@socio/shared/agents/scopes';
import { AGENT_DRAFT_LIMITS } from '@socio/shared/dashboards/api';

import { agentMcpServer } from '../src/server/agents/mcp-tools.js';
import { DEFAULT_MOCK_USERS } from '../src/server/auth/config.js';
import { LegacyModuleContext } from '../src/server/composition/base.js';
import { dashboardDataReads, dashboardDataWrites, dashboardsService } from '../src/server/dashboards/module.js';
import type { DataSpace } from '../src/server/dataspace/space.js';

import { boardOf } from './helpers/board.js';
import { makeTestRuntime } from './helpers/test-runtime.js';

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
    for (const fn of cleanup.splice(0).reverse()) {
        await fn();
    }
});

const COLUMNS = [
    { name: 'id', type: 'INTEGER', primaryKey: true },
    { name: 'amount', type: 'REAL' },
    { name: 'note', type: 'TEXT' },
] as const;

async function fixture(scopes: AgentScope[] = ['data:read', 'dashboards:write'], viewsOn = true) {
    const dir = mkdtempSync(join(tmpdir(), 'cb-agent-write-'));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const { workspace, platform, edge, dispose } = await makeTestRuntime({
        config: {
            sessionSecret: 'secret-0123456789abcdef-agentwrite',
            data: { userDataDir: dir },
            deploymentKind: 'internal',
            featureFlags: { dashboards: true, 'dataset-views': true },
        },
    });
    cleanup.push(dispose);
    for (const user of DEFAULT_MOCK_USERS) {
        workspace.recordUser(user);
    }
    const data = platform.data;
    const dot = workspace.dots()[0]!;
    /** A dataset of `owner`'s with a `payments` table of `rows`, made through a passing grant. */
    const dataset = async (
        owner: string,
        name: string,
        rows: Array<Record<string, unknown>>,
        columns: ReadonlyArray<{
            name: string;
            type: 'INTEGER' | 'REAL' | 'TEXT' | 'DATETIME';
            primaryKey?: boolean;
        }> = COLUMNS,
    ) => {
        const made = data.createDataset(owner, { name });
        const grant = data.setGrant(owner, { dotId: dot.id, datasetId: made.id, access: 'write' });
        const socio = { kind: 'dot' as const, userId: owner, dotId: dot.id };
        await data.write(socio, made.id, { op: 'create_table', input: { table: 'payments', columns: [...columns] } });
        if (rows.length) {
            await data.write(socio, made.id, { op: 'insert', table: 'payments', rows });
        }
        await data.revokeGrant(owner, grant.id);
        return made.id;
    };
    const context = Context.get(edge.services, LegacyModuleContext);
    const person = workspace.users().find((user) => user.id === 'alice')!;
    const server = agentMcpServer({
        workspace,
        board: boardOf(workspace),
        actor: {
            grantId: 'data-grant',
            clientId: 'https://agent.example/client.json',
            clientName: 'Agent',
            clientDomain: 'agent.example',
            label: 'Data reader',
            userId: person.id,
            scopes,
        },
        person,
        origin: 'https://brain.example',
        data: dashboardDataReads(context),
        writes: dashboardDataWrites(context),
        viewsOn,
    });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await server.connect(serverSide);
    const client = new Client({ name: 'write-test', version: '1' });
    await client.connect(clientSide);
    cleanup.push(() => client.close());
    const call = async (name: string, args: Record<string, unknown> = {}) => {
        const answer = await client.callTool({ name, arguments: args });
        // oxlint-disable-next-line typescript/no-explicit-any -- a tool's JSON answer, read field by field
        return { error: !!answer.isError, value: answer.structuredContent as Record<string, any> };
    };
    return {
        client,
        call,
        dataset,
        workspace,
        data: data as unknown as DataSpace,
        dashboards: dashboardsService(context),
    };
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

const WRITE_TOOLS = ['create_dashboard', 'update_dashboard', 'create_view', 'update_view'];

it('has no write tools without dashboards:write, and no view tools while views are off', async () => {
    const read = await fixture(['data:read']);
    const names = (await read.client.listTools()).tools.map((t) => t.name);
    expect(names).toContain('list_views');
    for (const name of WRITE_TOOLS) {
        expect(names).not.toContain(name);
    }
    const off = await fixture(['data:read', 'dashboards:write'], false);
    const offNames = (await off.client.listTools()).tools.map((t) => t.name);
    expect(offNames).toEqual(expect.arrayContaining(['create_dashboard', 'update_dashboard']));
    for (const name of ['list_views', 'create_view', 'update_view']) {
        expect(offNames).not.toContain(name);
    }
});

it('makes a draft dashboard only the person sees, naming the agent, and changes it by patch', async () => {
    const f = await fixture();
    const sales = await f.dataset('alice', 'Acme sales', [{ id: 1, amount: 5 }]);
    const made = await f.call('create_dashboard', { definition: definitionOf(sales) });
    expect(made.value).toMatchObject({
        dashboard: { status: 'draft', version: 1, spaceId: null },
        note: expect.stringContaining('draft'),
        untrusted: expect.any(String),
    });
    const id = made.value.dashboard.id as string;
    await expect(f.dashboards.read('bob', id)).rejects.toMatchObject({ status: 404 });
    expect((await f.dashboards.read('alice', id)).answer.dashboard).toMatchObject({
        createdFor: 'alice',
        updatedVia: { kind: 'agent', id: 'data-grant' },
    });

    const patched = await f.call('update_dashboard', {
        id,
        baseVersion: 1,
        patch: [
            { op: 'test', path: '/title', value: 'Payments' },
            { op: 'replace', path: '/title', value: 'Payments by agent' },
            { op: 'replace', path: '/blocks/kpis/tiles/0/label', value: 'Sum' },
        ],
    });
    expect(patched.value.dashboard).toMatchObject({ title: 'Payments by agent', version: 2 });
    const { definition } = (await f.dashboards.read('alice', id)).answer.dashboard;
    expect(definition).toMatchObject({ title: 'Payments by agent', blocks: { kpis: { tiles: [{ label: 'Sum' }] } } });

    // A patch to an older version is a conflict, with the version now.
    const stale = await f.call('update_dashboard', {
        id,
        baseVersion: 1,
        patch: [{ op: 'replace', path: '/title', value: 'Stale' }],
    });
    expect(stale.value).toMatchObject({ outcome: 'conflict', current: { version: 2 } });
    // A patch that can't apply changes nothing, and says which operation.
    const failed = await f.call('update_dashboard', {
        id,
        baseVersion: 2,
        patch: [
            { op: 'replace', path: '/title', value: 'Half' },
            { op: 'remove', path: '/blocks/missing' },
        ],
    });
    expect(failed.value).toMatchObject({
        outcome: 'error',
        code: 'dashboards.patch_failed',
        operation: 1,
    });
    expect((await f.dashboards.read('alice', id)).answer.dashboard.version).toBe(2);
    // Neither or both of definition and patch is an error.
    expect((await f.call('update_dashboard', { id, baseVersion: 2 })).value).toMatchObject({
        outcome: 'error',
        code: 'dashboards.invalid_arguments',
    });
    // A patch that isn't a JSON Patch has its own code.
    expect((await f.call('update_dashboard', { id, baseVersion: 2, patch: [{ op: 'bogus' }] })).value).toMatchObject({
        outcome: 'error',
        code: 'dashboards.invalid_patch',
    });
    // A patch whose result has problems answers them, as a whole definition's would.
    const bad = await f.call('update_dashboard', {
        id,
        baseVersion: 2,
        patch: [{ op: 'replace', path: '/blocks/kpis/query/measures/0/field', value: 'nope' }],
    });
    expect(bad.value).toMatchObject({
        outcome: 'error',
        code: 'dashboards.invalid',
        problems: [expect.objectContaining({ path: expect.any(String) })],
    });
});

it('changes drafts only: a published dashboard answers drafts_only, and a draft copy is the way', async () => {
    const f = await fixture();
    const sales = await f.dataset('alice', 'Acme sales', [{ id: 1, amount: 5 }]);
    const { dashboard } = await f.dashboards.create('alice', { definition: definitionOf(sales) });
    await f.dashboards.publish('alice', dashboard.id);
    const refused = await f.call('update_dashboard', {
        id: dashboard.id,
        baseVersion: 1,
        definition: definitionOf(sales, 'Changed'),
    });
    expect(refused.value).toMatchObject({ outcome: 'error', code: 'dashboards.drafts_only' });
    expect((await f.dashboards.read('alice', dashboard.id)).answer.dashboard.title).toBe('Payments');
});

it('previews an unsaved definition without saving it, and answers its problems', async () => {
    const f = await fixture();
    const sales = await f.dataset('alice', 'Acme sales', [
        { id: 1, amount: 5 },
        { id: 2, amount: 7 },
    ]);
    const preview = await f.call('preview_dashboard', { definition: definitionOf(sales) });
    expect(preview.value).toMatchObject({
        blocks: [{ name: 'kpis', status: 'ok', sample: [{ total: 12 }] }],
        untrusted: expect.any(String),
    });
    expect(preview.value.version).toBeUndefined();
    expect((await f.dashboards.list('alice')).dashboards).toEqual([]);
    const other = await f.dataset('bob', 'Ledger', [{ id: 1, amount: 1 }]);
    expect((await f.call('preview_dashboard', { definition: definitionOf(other) })).value).toMatchObject({
        outcome: 'error',
        code: 'dashboards.invalid',
        problems: [expect.objectContaining({ path: '$.blocks.kpis.query.source' })],
    });
    expect((await f.call('preview_dashboard', {})).value).toMatchObject({
        outcome: 'error',
        code: 'dashboards.invalid_arguments',
    });
});

it('makes personal views and writes the person’s draft of a shared one, never over theirs unnamed', async () => {
    const f = await fixture();
    const sales = await f.dataset('alice', 'Acme sales', [{ id: 1, amount: 5 }]);
    const made = await f.call('create_view', { source: sales, table: 'payments', definition: viewOf('Biggest') });
    expect(made.value.view).toMatchObject({ name: 'Biggest', visibility: 'personal', version: 1 });
    const mine = made.value.view.id as string;
    // The person's list and the view itself name the agent that made it.
    const via = { kind: 'agent', id: 'data-grant' };
    expect(f.data.tableViews.list('alice', sales, 'payments', 1).views.find((v) => v.id === mine)?.createdVia).toEqual(
        via,
    );
    expect(f.data.tableViews.get('alice', sales, 'payments', mine, 1).createdVia).toEqual(via);
    // Its own personal view saves.
    const saved = await f.call('update_view', {
        source: sales,
        table: 'payments',
        view: mine,
        baseVersion: 1,
        definition: viewOf('Biggest first'),
    });
    expect(saved.value).toMatchObject({ saved: 'view', view: { name: 'Biggest first', version: 2 } });

    const shared = f.data.tableViews.create('alice', sales, 'payments', {
        schema: 1,
        definition: { ...viewOf('Shared'), schema: 1, dataset: sales, table: 'payments', visibility: 'dataset' },
    }).view;
    const drafted = await f.call('update_view', {
        source: sales,
        table: 'payments',
        view: shared.id,
        baseVersion: 1,
        definition: viewOf('Shared, by agent'),
    });
    expect(drafted.value).toMatchObject({ saved: 'draft', draftUpdatedAt: expect.any(Number) });
    // The shared view itself is unchanged; the person has the draft.
    const now = f.data.tableViews.get('alice', sales, 'payments', shared.id, 1);
    expect(now.view).toMatchObject({ name: 'Shared', version: 1 });
    expect(now.draft?.definition.name).toBe('Shared, by agent');

    const listed = await f.call('list_views', { source: sales, table: 'payments' });
    const entry = (listed.value.views as Array<Record<string, unknown>>).find((v) => v.id === shared.id);
    expect(entry).toMatchObject({ visibility: 'dataset', draftUpdatedAt: drafted.value.draftUpdatedAt });

    // Again, without naming the draft: draft_exists, with its time.
    const again = await f.call('update_view', {
        source: sales,
        table: 'payments',
        view: shared.id,
        baseVersion: 1,
        definition: viewOf('Again'),
    });
    expect(again.value).toMatchObject({
        outcome: 'conflict',
        code: 'dataspace.view_draft_exists',
        draftUpdatedAt: drafted.value.draftUpdatedAt,
    });
    const named = await f.call('update_view', {
        source: sales,
        table: 'payments',
        view: shared.id,
        baseVersion: 1,
        definition: viewOf('Again'),
        draftUpdatedAt: drafted.value.draftUpdatedAt,
    });
    expect(named.value).toMatchObject({ saved: 'draft' });
    expect(f.data.tableViews.get('alice', sales, 'payments', shared.id, 1).draft?.definition.name).toBe('Again');

    // Never another person's dataset.
    const other = await f.dataset('bob', 'Ledger', []);
    expect(
        (await f.call('create_view', { source: other, table: 'payments', definition: viewOf('X') })).value,
    ).toMatchObject({
        outcome: 'not_found',
    });
});

it('answers the draft limit as a refusal the agent can act on, with its code and limit', async () => {
    const f = await fixture();
    const sales = await f.dataset('alice', 'Acme sales', [{ id: 1, amount: 5 }]);
    const writer = { kind: 'user' as const, userId: 'alice', agent: { grantId: 'other-grant' } };
    for (let i = 0; i < AGENT_DRAFT_LIMITS.dashboards; i++) {
        await f.dashboards.create(writer, { definition: definitionOf(sales, `D${i}`) });
    }
    const refused = await f.call('create_dashboard', { definition: definitionOf(sales) });
    expect(refused.error).toBe(false);
    expect(refused.value).toMatchObject({
        outcome: 'error',
        code: 'dashboards.draft_limit',
        max: AGENT_DRAFT_LIMITS.dashboards,
        message: expect.stringContaining('Delete or publish'),
    });
    const views = f.data.tableViews;
    for (let i = 0; i < AGENT_DRAFT_LIMITS.views; i++) {
        views.create(writer, sales, 'payments', {
            schema: 1,
            definition: { ...viewOf(`V${i}`), schema: 1, dataset: sales, table: 'payments', visibility: 'personal' },
        });
    }
    const viewRefused = await f.call('create_view', { source: sales, table: 'payments', definition: viewOf('More') });
    expect(viewRefused.value).toMatchObject({
        outcome: 'error',
        code: 'dataspace.view_draft_limit',
        max: AGENT_DRAFT_LIMITS.views,
    });
    const draftRefused = await f.call('update_view', {
        source: sales,
        table: 'payments',
        view: 'default',
        baseVersion: 1,
        definition: viewOf('Default'),
    });
    expect(draftRefused.value).toMatchObject({ outcome: 'error', code: 'dataspace.view_draft_limit' });
});
