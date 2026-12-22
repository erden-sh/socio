/**
 * Socios' read-only data tools (CB-452, build step 13c): the same seven
 * tools connected agents get with `data:read`, for the turn's person
 * within the socio's own grants and the Spaces it may use in the chat,
 * and only while the `dashboards` flag is on for the person.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Context } from 'effect';
import { afterEach, expect, it } from 'vitest';

import type { DotTurn } from '@socio/foundation/turns/turn';

import { DEFAULT_MOCK_USERS } from '../src/server/auth/config.js';
import { LegacyModuleContext } from '../src/server/composition/base.js';
import { dashboardsModule, dashboardsService } from '../src/server/dashboards/module.js';
import { DASHBOARD_TOOL_NAMES } from '../src/server/dashboards/socio-tools.js';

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

async function fixture(flags: Record<string, boolean> = { dashboards: true, 'dataset-views': true }) {
    const dir = mkdtempSync(join(tmpdir(), 'cb-socio-data-'));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const { workspace, platform, edge, dispose } = await makeTestRuntime({
        config: {
            sessionSecret: 'secret-0123456789abcdef-sociodata',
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
        threadId: 'thread-without-spaces',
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
    return { platform, tools, call, dataset, dashboards: dashboardsService(context), spaceId: dot.spaceId!, dot };
}

it('offers the data tools only while the dashboards flag is on, the view tools only with dataset views too, and lists them as a capability', async () => {
    const on = await fixture();
    expect(on.tools.map((tool) => tool.name)).toEqual([...DASHBOARD_TOOL_NAMES]);
    for (const name of DASHBOARD_TOOL_NAMES) {
        expect(on.platform.flags.toolsOff('alice').has(name)).toBe(false);
    }
    const off = await fixture({ dashboards: false, 'dataset-views': false });
    for (const name of DASHBOARD_TOOL_NAMES) {
        expect(off.platform.flags.toolsOff('alice').has(name)).toBe(true);
    }
    // The view tools (step 14c) also need dataset views on.
    const noViews = await fixture({ dashboards: true, 'dataset-views': false });
    expect(noViews.tools.map((tool) => tool.name)).toEqual(
        DASHBOARD_TOOL_NAMES.filter((name) => !['list_views', 'create_view', 'update_view'].includes(name)),
    );
    const capability = dashboardsModule.capabilities?.({} as never, {} as never) ?? [];
    expect(capability.map((c) => [c.id, c.tools])).toEqual([['dashboards', DASHBOARD_TOOL_NAMES]]);
});

it('reads for the turn’s person only within the socio’s grants and the chat’s Spaces', async () => {
    const f = await fixture();
    const granted = await f.dataset('Acme sales', true);
    const ungranted = await f.dataset('Acme ledger', false);

    const sources = (await f.call('list_data_sources')).sources as Array<{ id: string }>;
    expect(sources.map((s) => s.id)).toContain(granted);
    expect(sources.map((s) => s.id)).not.toContain(ungranted);
    const sum = (dataset: string) => ({
        spec: {
            source: { dataset, table: 'payments' },
            measures: [{ name: 'total', op: 'sum', field: 'amount' }],
        },
    });
    expect(await f.call('preview_query', sum(granted))).toMatchObject({ rows: [{ total: 12 }] });
    expect(await f.call('preview_query', sum(ungranted))).toMatchObject({ outcome: 'not_found' });
    expect(await f.call('describe_source', { source: ungranted })).toMatchObject({ outcome: 'not_found' });

    const definition = {
        schema: 1,
        title: 'Sales',
        sources: { sales: { dataset: granted, table: 'payments' }, ledger: { dataset: ungranted, table: 'payments' } },
        layout: { rows: [{ blocks: ['kpis', 'books'] }] },
        blocks: {
            kpis: {
                type: 'tiles',
                title: 'Totals',
                query: { source: 'sales', measures: [{ name: 'total', op: 'sum', field: 'amount' }] },
                tiles: [{ measure: 'total', label: 'Total' }],
            },
            books: {
                type: 'tiles',
                title: 'Books',
                query: { source: 'ledger', measures: [{ name: 'total', op: 'sum', field: 'amount' }] },
                tiles: [{ measure: 'total', label: 'Total' }],
            },
        },
    };
    const personal = (await f.dashboards.create('alice', { definition })).dashboard;
    const shared = (
        await f.dashboards.create('alice', { definition: { ...definition, title: 'Team' }, spaceId: f.spaceId })
    ).dashboard;
    // The chat may use no Space: only Alice's own dashboard.
    const listed = (await f.call('list_dashboards')).dashboards as Array<{ id: string }>;
    expect(listed.map((d) => d.id)).toEqual([personal.id]);
    expect(await f.call('read_dashboard', { id: shared.id })).toMatchObject({ outcome: 'not_found' });
    expect(await f.call('preview_dashboard', { id: personal.id })).toMatchObject({
        blocks: [
            { name: 'kpis', status: 'ok', sample: [{ total: 12 }] },
            { name: 'books', status: 'no_access', source: 'ledger' },
        ],
    });
    expect(await f.call('validate_dashboard', { definition })).toMatchObject({
        ok: false,
        problems: [{ path: '$.blocks.books.query.source' }],
    });
});

it('tells New dashboard exactly the datasets the socio lists with its own tools', async () => {
    const f = await fixture();
    const granted = await f.dataset('Granted', true);
    const ungranted = await f.dataset('Ungranted', false);
    const listed = ((await f.call('list_data_sources')).sources as Array<{ id: string }>).map(({ id }) => id);
    const told = f.dashboards.socioDatasets('alice', f.dot.id).datasets;
    expect(told.toSorted()).toEqual(listed.toSorted());
    expect(told).toContain(granted);
    expect(told).not.toContain(ungranted);
    // Bob can't read Alice's dataset, so it's not his socio's to reach in his chats either.
    expect(f.dashboards.socioDatasets('bob', f.dot.id).datasets).not.toContain(granted);
    expect(f.dashboards.socioDatasets('alice', 'no-such-socio').datasets).toEqual([]);
});

it('throws a failed check instead of answering that the socio reaches nothing', async () => {
    const f = await fixture();
    // oxlint-disable-next-line typescript/no-explicit-any -- the service's private ports, swapped for this test
    const specs = (f.dashboards as any).ports.specs as { sources: (reader: unknown) => unknown };
    const sources = specs.sources;
    specs.sources = () => {
        throw Object.assign(new Error('Too many data operations.'), { status: 429, code: 'dataspace.rate_limited' });
    };
    try {
        expect(() => f.dashboards.socioDatasets('alice', f.dot.id)).toThrow('Too many data operations.');
    } finally {
        specs.sources = sources;
    }
});
