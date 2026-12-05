/**
 * Dashboards read for an agent or a socio (CB-452, build step 13a): a
 * socio in a chat reads what both the person and its own grants reach,
 * and only the person's personal dashboards and those of Spaces it may
 * use in that chat; a connected agent reads as its person.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Context } from 'effect';
import { afterEach, expect, it } from 'vitest';

import { sqliteData } from '@socio/data/open';

import { DEFAULT_MOCK_USERS } from '../src/server/auth/config.js';
import { SqliteDashboards } from '../src/server/dashboards/infra/sqlite/dashboards.js';
import { Dashboards } from '../src/server/dashboards/service.js';
import { DataSpecs, type DataReader } from '../src/server/dataspace/contract.js';

import { makeTestRuntime } from './helpers/test-runtime.js';

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
    for (const fn of cleanup.splice(0).reverse()) {
        await fn();
    }
});

const COLUMNS = [
    { name: 'id', type: 'TEXT', primaryKey: true },
    { name: 'amount', type: 'REAL' },
    { name: 'kind', type: 'TEXT' },
] as const;

async function fixture() {
    const dir = mkdtempSync(join(tmpdir(), 'cb-dashboard-readers-'));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const { workspace, platform, edge, dispose } = await makeTestRuntime({
        config: {
            sessionSecret: 'secret-0123456789abcdef-readers',
            data: { userDataDir: dir },
            deploymentKind: 'internal',
            featureFlags: { dashboards: true },
        },
    });
    cleanup.push(dispose);
    for (const user of DEFAULT_MOCK_USERS) {
        workspace.recordUser(user);
    }
    const data = platform.data;
    const dot = workspace.dots()[0]!;
    const socio = { kind: 'dot' as const, userId: 'alice', dotId: dot.id };
    /** A dataset of Alice's with a `payments` table, granted to the socio only while it is made. */
    const dataset = async (name: string, keepGrant: boolean) => {
        const made = data.createDataset('alice', { name });
        const grant = data.setGrant('alice', { dotId: dot.id, datasetId: made.id, access: 'write' });
        await data.write(socio, made.id, { op: 'create_table', input: { table: 'payments', columns: [...COLUMNS] } });
        await data.write(socio, made.id, {
            op: 'insert',
            table: 'payments',
            rows: [
                { id: 'p1', amount: 5, kind: 'card' },
                { id: 'p2', amount: 7, kind: 'cash' },
            ],
        });
        if (!keepGrant) {
            await data.revokeGrant('alice', grant.id);
        }
        return made.id;
    };
    const granted = await dataset('Acme sales', true);
    const ungranted = await dataset('Acme ledger', false);
    /** Whether the socio may use the Space in the chat `t1`. */
    const reads = { space: false };
    const specs = Context.get(edge.services, DataSpecs);
    const service = new Dashboards({
        repo: new SqliteDashboards(sqliteData(workspace.db)),
        spaces: {
            spaces: () => workspace.spaces(),
            readsSpace: () => true,
            editsSpace: () => true,
            socioReads: (threadId, spaceId, dotId) =>
                reads.space && threadId === 't1' && spaceId === dot.spaceId && dotId === dot.id,
        },
        specs: {
            validate: (reader, body) => specs.validate(reader, body),
            run: async (reader, body, surface, at, exact) => specs.run(reader, body, surface, at, exact),
        },
        workspaceTimeZone: () => 'UTC',
    });
    return { service, data, dot, socio, granted, ungranted, reads, spaceId: dot.spaceId! };
}

/** Totals from the granted dataset, a table from the other, and a check comparing them. */
const definitionOf = (granted: string, ungranted: string) => ({
    schema: 1,
    title: 'Payments',
    sources: {
        sales: { dataset: granted, table: 'payments' },
        ledger: { dataset: ungranted, table: 'payments' },
    },
    layout: { rows: [{ blocks: ['kpis', 'by_kind'] }] },
    blocks: {
        kpis: {
            type: 'tiles',
            title: 'Totals',
            query: { source: 'sales', measures: [{ name: 'total', op: 'sum', field: 'amount' }] },
            tiles: [{ measure: 'total', label: 'Total' }],
        },
        by_kind: {
            type: 'table',
            title: 'By kind',
            query: {
                source: 'ledger',
                groupBy: [{ field: 'kind' }],
                measures: [{ name: 'total', op: 'sum', field: 'amount' }],
            },
            label: { column: 'kind', label: 'Kind' },
            columns: [{ column: 'total', label: 'Total' }],
        },
    },
    checks: [
        {
            name: 'books_match',
            label: 'Books match',
            compare: {
                left: { source: 'sales', measure: { op: 'sum', field: 'amount' } },
                right: { source: 'ledger', measure: { op: 'sum', field: 'amount' } },
            },
        },
    ],
});

it('runs a dashboard for a socio within its grants, and for a connected agent as its person', async () => {
    const f = await fixture();
    const { dashboard } = await f.service.create('alice', { definition: definitionOf(f.granted, f.ungranted) });
    const socio: DataReader = { ...f.socio, threadId: 't1' };

    const asPerson = await f.service.run('alice', dashboard.id, {});
    expect([asPerson.blocks.kpis?.status, asPerson.blocks.by_kind?.status]).toEqual(['ok', 'ok']);
    expect(asPerson.checks.map((c) => c.status)).toEqual(['pass']);

    // The socio reaches the granted dataset only: the other block is no_access, the check unknown.
    const asSocio = await f.service.run(socio, dashboard.id, {});
    expect(asSocio.blocks.kpis).toMatchObject({ status: 'ok' });
    expect(asSocio.blocks.by_kind).toEqual({ status: 'no_access', source: 'ledger' });
    expect(asSocio.checks).toMatchObject([{ name: 'books_match', status: 'unknown' }]);
    expect(f.service.validate(socio, definitionOf(f.granted, f.ungranted)).problems).toEqual([
        {
            path: '$.blocks.by_kind.query.source',
            message: 'You can’t read the source "ledger", so this query can’t be checked.',
        },
        {
            path: '$.checks[0].compare.right.source',
            message: 'You can’t read the source "ledger", so this query can’t be checked.',
        },
    ]);

    // A connected agent reads as its person.
    const asAgent = await f.service.run({ kind: 'user', userId: 'alice', agent: true }, dashboard.id, {});
    expect(asAgent.checks.map((c) => c.status)).toEqual(['pass']);
    // Another person's socio sees none of Alice's personal dashboards.
    await expect(f.service.read({ ...socio, userId: 'bob' }, dashboard.id)).rejects.toMatchObject({ status: 404 });
});

it('shows a socio a Space’s dashboards only in a chat where it may use that Space', async () => {
    const f = await fixture();
    const personal = (await f.service.create('alice', { definition: definitionOf(f.granted, f.granted) })).dashboard;
    const shared = (
        await f.service.create('alice', {
            definition: { ...definitionOf(f.granted, f.granted), title: 'Team payments' },
            spaceId: f.spaceId,
        })
    ).dashboard;
    await f.service.publish('alice', shared.id);
    const listed = async (reader: DataReader) => (await f.service.list(reader)).dashboards.map((d) => d.title);
    const inChat: DataReader = { ...f.socio, threadId: 't1' };

    expect(await listed({ kind: 'user', userId: 'alice' })).toEqual(['Payments', 'Team payments']);
    expect(await listed(inChat)).toEqual(['Payments']);
    await expect(f.service.read(inChat, shared.id)).rejects.toMatchObject({ status: 404 });
    f.reads.space = true;
    expect(await listed(inChat)).toEqual(['Payments', 'Team payments']);
    expect((await f.service.read(inChat, shared.id)).answer.dashboard.title).toBe('Team payments');
    // Without a chat, no Space's.
    expect(await listed(f.socio)).toEqual(['Payments']);
    expect((await f.service.read(f.socio, personal.id)).answer.dashboard.title).toBe('Payments');
});
