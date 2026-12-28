/**
 * Socios' data tools that write (CB-452, build step 14c): drafts for the
 * turn's person, through the socio, within its own grants and the Spaces
 * it may use in the chat (decision 9). A dashboard is a draft made for
 * the person, naming the socio; only drafts change; views are personal
 * or the person's draft of a shared one.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Context } from 'effect';
import { afterEach, expect, it } from 'vitest';

import type { DotTurn } from '@socio/foundation/turns/turn';
import { DASHBOARD_LIMITS } from '@socio/shared/dashboards/definition';

import { DEFAULT_MOCK_USERS } from '../src/server/auth/config.js';
import { LegacyModuleContext } from '../src/server/composition/base.js';
import { dashboardsModule, dashboardsService } from '../src/server/dashboards/module.js';
import type { DataSpace } from '../src/server/dataspace/space.js';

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
] as const;

async function fixture(threadId = 'thread-without-spaces') {
    const flags = { dashboards: true, 'dataset-views': true };
    const dir = mkdtempSync(join(tmpdir(), 'cb-socio-write-'));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const { workspace, platform, edge, dispose } = await makeTestRuntime({
        config: {
            sessionSecret: 'secret-0123456789abcdef-sociowrite',
            data: { userDataDir: dir },
            deploymentKind: 'internal',
            featureFlags: flags,
        },
    });
    cleanup.push(dispose);
    for (const user of DEFAULT_MOCK_USERS) {
        workspace.recordUser(user);
    }
    const data = platform.data;
    const dot = workspace.dots()[0]!;
    const socio = { kind: 'dot' as const, userId: 'alice', dotId: dot.id };
    /** A dataset of Alice's with a `payments` table, still granted to the socio when `keep`. */
    const dataset = async (name: string, keep: boolean) => {
        const made = data.createDataset('alice', { name });
        const grant = data.setGrant('alice', { dotId: dot.id, datasetId: made.id, access: 'write' });
        await data.write(socio, made.id, { op: 'create_table', input: { table: 'payments', columns: [...COLUMNS] } });
        await data.write(socio, made.id, {
            op: 'insert',
            table: 'payments',
            rows: [
                { id: 1, amount: 5 },
                { id: 2, amount: 7 },
            ],
        });
        if (!keep) {
            await data.revokeGrant('alice', grant.id);
        }
        return made.id;
    };
    const context = Context.get(edge.services, LegacyModuleContext);
    const turn = {
        dot,
        userId: 'alice',
        threadId,
        channel: false,
        purpose: 'chat',
        check: () => {},
        signal: new AbortController().signal,
        toolNames: () => [],
    } as unknown as DotTurn;
    const tools = (dashboardsModule.dotTools?.(context, turn) ?? []) as unknown as Array<{
        name: string;
        // oxlint-disable-next-line typescript/no-explicit-any -- a tool's JSON answer, read field by field
        execute: (input: unknown) => Promise<Record<string, any>>;
    }>;
    const call = (name: string, input: Record<string, unknown> = {}) =>
        tools.find((tool) => tool.name === name)!.execute(input);
    return {
        platform,
        workspace,
        tools,
        call,
        dataset,
        views: (data as unknown as DataSpace).tableViews,
        dashboards: dashboardsService(context),
        spaceId: dot.spaceId!,
        dotId: dot.id,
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

it('makes and patches a draft dashboard for the person, naming the socio, within its grants', async () => {
    const f = await fixture();
    const granted = await f.dataset('Acme sales', true);
    const ungranted = await f.dataset('Acme ledger', false);
    const made = await f.call('create_dashboard', { definition: definitionOf(granted) });
    expect(made).toMatchObject({ dashboard: { status: 'draft', version: 1 }, untrusted: expect.any(String) });
    const id = made.dashboard.id as string;
    expect((await f.dashboards.read('alice', id)).answer.dashboard).toMatchObject({
        createdFor: 'alice',
        updatedVia: { kind: 'socio', id: f.dotId },
    });
    await expect(f.dashboards.read('bob', id)).rejects.toMatchObject({ status: 404 });
    const patched = await f.call('update_dashboard', {
        id,
        baseVersion: 1,
        patch: [{ op: 'replace', path: '/title', value: 'Revenue' }],
    });
    expect(patched.dashboard).toMatchObject({ title: 'Revenue', version: 2 });
    // A source it isn't granted is a problem, even though the person reads it.
    expect(await f.call('create_dashboard', { definition: definitionOf(ungranted) })).toMatchObject({
        outcome: 'error',
        problems: [expect.objectContaining({ path: '$.blocks.kpis.query.source' })],
    });
    // An unsaved definition previews, and is saved nowhere.
    expect(await f.call('preview_dashboard', { definition: definitionOf(granted) })).toMatchObject({
        blocks: [{ name: 'kpis', status: 'ok' }],
    });
    expect((await f.dashboards.list('alice')).dashboards).toHaveLength(1);
});

it('patches a dashboard already at the size limit, its $schema aside, and still refuses a larger one', async () => {
    const f = await fixture();
    const granted = await f.dataset('Acme sales', true);
    const notes = Array.from({ length: 14 }, (_, i) => `note_${i}`);
    const filled = (left: number) => {
        const base = definitionOf(granted);
        const note = (i: number) => ({
            type: 'notes',
            title: 'Note',
            markdown: 'x'.repeat(Math.max(0, Math.min(20_000, left - i * 20_000))),
        });
        return {
            ...base,
            layout: { rows: [...base.layout.rows, ...notes.map((name) => ({ blocks: [name] }))] },
            blocks: { ...base.blocks, ...Object.fromEntries(notes.map((name, i) => [name, note(i)])) },
        };
    };
    const definition = filled(DASHBOARD_LIMITS.bytes - Buffer.byteLength(JSON.stringify(filled(0))));
    expect(Buffer.byteLength(JSON.stringify(definition))).toBe(DASHBOARD_LIMITS.bytes);
    const id = (await f.call('create_dashboard', { definition })).dashboard.id as string;
    const retitle = (value: string) =>
        f.call('update_dashboard', { id, baseVersion: 1, patch: [{ op: 'replace', path: '/title', value }] });
    expect(await retitle('Payments, one year')).toMatchObject({
        outcome: 'error',
        problems: [expect.objectContaining({ code: 'dashboard_too_large' })],
    });
    expect((await retitle('Receipts')).dashboard).toMatchObject({ title: 'Receipts', version: 2 });
});

it('changes drafts only, and adds to no Space it may not use in this chat', async () => {
    const f = await fixture();
    const granted = await f.dataset('Acme sales', true);
    const { dashboard } = await f.dashboards.create('alice', { definition: definitionOf(granted) });
    await f.dashboards.publish('alice', dashboard.id);
    expect(
        await f.call('update_dashboard', { id: dashboard.id, baseVersion: 1, definition: definitionOf(granted, 'X') }),
    ).toMatchObject({ outcome: 'error', code: 'dashboards.drafts_only' });
    // This chat may use no Space: the person's Space is refused.
    expect(await f.call('create_dashboard', { definition: definitionOf(granted), space: f.spaceId })).toMatchObject({
        outcome: 'error',
        code: 'dashboards.forbidden',
    });
});

it('makes personal views and the person’s draft of a shared one, only on datasets it reaches', async () => {
    const f = await fixture();
    const granted = await f.dataset('Acme sales', true);
    const ungranted = await f.dataset('Acme ledger', false);
    const made = await f.call('create_view', { source: granted, table: 'payments', definition: viewOf('Mine') });
    expect(made.view).toMatchObject({ visibility: 'personal', version: 1 });
    // The person's list and the view itself name the socio that made it.
    const via = { kind: 'socio', id: f.dotId };
    expect(f.views.list('alice', granted, 'payments', 1).views.find((v) => v.id === made.view.id)?.createdVia).toEqual(
        via,
    );
    expect(f.views.get('alice', granted, 'payments', made.view.id, 1).createdVia).toEqual(via);
    const shared = f.views.create('alice', granted, 'payments', {
        schema: 1,
        definition: { ...viewOf('Shared'), schema: 1, dataset: granted, table: 'payments', visibility: 'dataset' },
    }).view;
    const drafted = await f.call('update_view', {
        source: granted,
        table: 'payments',
        view: shared.id,
        baseVersion: 1,
        definition: viewOf('Shared, by socio'),
    });
    expect(drafted).toMatchObject({ saved: 'draft' });
    // A person's own view names nobody, even with a socio's draft of it.
    expect(f.views.get('alice', granted, 'payments', shared.id, 1)).not.toHaveProperty('createdVia');
    expect(f.views.get('alice', granted, 'payments', shared.id, 1)).toMatchObject({
        view: { name: 'Shared', version: 1 },
        draft: { definition: { name: 'Shared, by socio' } },
    });
    expect(
        await f.call('update_view', {
            source: granted,
            table: 'payments',
            view: shared.id,
            baseVersion: 1,
            definition: viewOf('Again'),
        }),
    ).toMatchObject({ outcome: 'conflict', code: 'dataspace.view_draft_exists' });
    const listed = await f.call('list_views', { source: granted, table: 'payments' });
    expect((listed.views as Array<{ name: string }>).map((v) => v.name)).toEqual(
        expect.arrayContaining(['Mine', 'Shared']),
    );
    expect(await f.call('list_views', { source: ungranted, table: 'payments' })).toMatchObject({
        outcome: 'not_found',
    });
    expect(
        await f.call('create_view', { source: ungranted, table: 'payments', definition: viewOf('No') }),
    ).toMatchObject({ outcome: 'not_found' });
});
