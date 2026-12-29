/**
 * Dashboards written by an agent or a socio (CB-452, build step 14a): a
 * new one is a draft made for the person (decision 9) that names what it
 * came through; agents change drafts only, never a published dashboard,
 * even one published while they worked; a socio adds one to a Space only
 * where the person edits and it may use that Space in the chat, over
 * sources it reaches.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Context } from 'effect';
import { afterEach, expect, it } from 'vitest';

import { sqliteData } from '@socio/data/open';
import { AGENT_DRAFT_LIMITS } from '@socio/shared/dashboards/api';

import { DEFAULT_MOCK_USERS } from '../src/server/auth/config.js';
import { SqliteDashboards } from '../src/server/dashboards/infra/sqlite/dashboards.js';
import { Dashboards } from '../src/server/dashboards/service.js';
import { DataSpecs, type DataWriter } from '../src/server/dataspace/contract.js';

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
] as const;

async function fixture() {
    const dir = mkdtempSync(join(tmpdir(), 'cb-dashboard-writers-'));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const { workspace, platform, edge, dispose } = await makeTestRuntime({
        config: {
            sessionSecret: 'secret-0123456789abcdef-writers',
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
    const asSocio = { kind: 'dot' as const, userId: 'alice', dotId: dot.id };
    const dataset = async (name: string, keepGrant: boolean) => {
        const made = data.createDataset('alice', { name });
        const grant = data.setGrant('alice', { dotId: dot.id, datasetId: made.id, access: 'write' });
        await data.write(asSocio, made.id, {
            op: 'create_table',
            input: { table: 'payments', columns: [...COLUMNS] },
        });
        await data.write(asSocio, made.id, { op: 'insert', table: 'payments', rows: [{ id: 'p1', amount: 5 }] });
        if (!keepGrant) {
            await data.revokeGrant('alice', grant.id);
        }
        return made.id;
    };
    const granted = await dataset('Acme sales', true);
    const ungranted = await dataset('Acme ledger', false);
    /** Whether the socio may use the Space in the chat `t1`, and whether Alice edits it. */
    const access = { socioSpace: true, edits: true };
    const repo = new SqliteDashboards(sqliteData(workspace.db));
    const service = new Dashboards({
        repo,
        spaces: {
            spaces: () => workspace.spaces(),
            readsSpace: () => true,
            editsSpace: () => access.edits,
            socioReads: (threadId, spaceId, dotId) =>
                access.socioSpace && threadId === 't1' && spaceId === dot.spaceId && dotId === dot.id,
        },
        specs: Context.get(edge.services, DataSpecs),
        workspaceTimeZone: () => 'UTC',
    });
    const agent: DataWriter = { kind: 'user', userId: 'alice', agent: { grantId: 'grant-1' } };
    const socio: DataWriter = { ...asSocio, threadId: 't1' };
    return { service, repo, data, granted, ungranted, access, agent, socio, spaceId: dot.spaceId!, dotId: dot.id };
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

it('makes an agent’s dashboard a draft for the person, naming the agent in it and its versions', async () => {
    const f = await fixture();
    const { dashboard } = await f.service.create(f.agent, { definition: definitionOf(f.granted) });
    expect(dashboard).toMatchObject({
        status: 'draft',
        ownerUserId: 'alice',
        createdFor: 'alice',
        updatedVia: { kind: 'agent', id: 'grant-1' },
        version: 1,
    });
    // Only Alice sees it: Bob gets the same answer as for one that isn't there.
    await expect(f.service.read('bob', dashboard.id)).rejects.toMatchObject({ status: 404 });

    const saved = await f.service.update(f.agent, dashboard.id, {
        baseVersion: 1,
        definition: definitionOf(f.granted, 'Payments, by agent'),
    });
    expect(saved.dashboard).toMatchObject({ version: 2, updatedVia: { kind: 'agent', id: 'grant-1' } });
    // The person's own save names no agent; versions keep each.
    const own = await f.service.update('alice', dashboard.id, { baseVersion: 2, definition: definitionOf(f.granted) });
    expect(own.dashboard.updatedVia).toBeUndefined();
    expect((await f.service.versions('alice', dashboard.id)).versions).toEqual([
        expect.not.objectContaining({ via: expect.anything() }),
        expect.objectContaining({ version: 2, via: { kind: 'agent', id: 'grant-1' } }),
        expect.objectContaining({ version: 1, via: { kind: 'agent', id: 'grant-1' } }),
    ]);
    // A person's own new dashboard is made for no one else.
    const mine = await f.service.create('alice', { definition: definitionOf(f.granted) });
    expect(mine.dashboard.createdFor).toBeUndefined();
    expect(mine.dashboard.updatedVia).toBeUndefined();
});

it('lets agents and socios change drafts only, never a published dashboard', async () => {
    const f = await fixture();
    const { dashboard } = await f.service.create('alice', { definition: definitionOf(f.granted) });
    await f.service.publish('alice', dashboard.id);
    for (const writer of [f.agent, f.socio]) {
        await expect(
            f.service.update(writer, dashboard.id, { baseVersion: 1, definition: definitionOf(f.granted, 'Changed') }),
        ).rejects.toMatchObject({ status: 403, code: 'dashboards.drafts_only' });
    }
    // The person still edits it (publishing was version 2).
    const saved = await f.service.update('alice', dashboard.id, {
        baseVersion: 2,
        definition: definitionOf(f.granted, 'Changed'),
    });
    expect(saved.dashboard).toMatchObject({ version: 3, status: 'published', title: 'Changed' });
});

it('keeps a draft published while the agent worked as published: the save is refused, not applied', async () => {
    const f = await fixture();
    const { dashboard } = await f.service.create(f.agent, { definition: definitionOf(f.granted) });
    await f.repo.publish(dashboard.id, 'alice', Date.now(), 1);
    const change = {
        title: 'Late',
        definition: definitionOf(f.granted, 'Late'),
        updatedBy: 'alice',
        updatedAt: Date.now(),
        updatedVia: 'agent:grant-1',
    };
    expect(await f.repo.save(dashboard.id, change, 1, { draftOnly: true })).toBe(false);
    expect((await f.repo.get(dashboard.id))!).toMatchObject({ title: 'Payments', version: 2, status: 'published' });
});

it('lets a socio add a draft to a Space only where the person edits and it may use that Space here', async () => {
    const f = await fixture();
    const made = await f.service.create(f.socio, { definition: definitionOf(f.granted), spaceId: f.spaceId });
    expect(made.dashboard).toMatchObject({
        spaceId: f.spaceId,
        status: 'draft',
        createdFor: 'alice',
        updatedVia: { kind: 'socio', id: f.dotId },
    });
    f.access.socioSpace = false;
    await expect(
        f.service.create(f.socio, { definition: definitionOf(f.granted), spaceId: f.spaceId }),
    ).rejects.toMatchObject({ status: 403, code: 'dashboards.forbidden' });
    // Without a chat it may use no Space at all.
    f.access.socioSpace = true;
    await expect(
        f.service.create(
            { kind: 'dot', userId: 'alice', dotId: f.dotId },
            { definition: definitionOf(f.granted), spaceId: f.spaceId },
        ),
    ).rejects.toMatchObject({ status: 403 });
    f.access.edits = false;
    await expect(
        f.service.create(f.socio, { definition: definitionOf(f.granted), spaceId: f.spaceId }),
    ).rejects.toMatchObject({ status: 403, code: 'dashboards.forbidden' });
});

it('checks a socio’s definition as the socio reads: a source it can’t reach is a problem', async () => {
    const f = await fixture();
    await expect(f.service.create(f.socio, { definition: definitionOf(f.ungranted) })).rejects.toMatchObject({
        status: 400,
        code: 'dashboards.invalid',
        extra: { problems: [expect.objectContaining({ path: '$.blocks.kpis.query.source' })] },
    });
    // The person reaches it.
    expect((await f.service.create('alice', { definition: definitionOf(f.ungranted) })).dashboard.status).toBe('draft');
});

it('caps the draft dashboards agents hold for a person, never the person’s own', async () => {
    const f = await fixture();
    const max = AGENT_DRAFT_LIMITS.dashboards;
    const made: string[] = [];
    for (let i = 0; i < max; i++) {
        const writer = i % 2 ? f.agent : f.socio;
        made.push((await f.service.create(writer, { definition: definitionOf(f.granted, `A${i}`) })).dashboard.id);
    }
    // The person's own drafts are not counted, and not limited.
    await f.service.create('alice', { definition: definitionOf(f.granted, 'Mine') });
    const expected = { status: 429, code: 'dashboards.draft_limit', extra: { params: { max } } };
    await expect(f.service.create(f.agent, { definition: definitionOf(f.granted) })).rejects.toMatchObject(expected);
    await expect(f.service.create(f.socio, { definition: definitionOf(f.granted) })).rejects.toMatchObject(expected);
    // Changing a draft it has is not a new one.
    await f.service.update(f.agent, made[1]!, { baseVersion: 1, definition: definitionOf(f.granted, 'Changed') });
    // Another person's agent is not held to Alice's count.
    expect(await f.repo.countAgentDrafts('bob')).toBe(0);
    expect(await f.repo.countAgentDrafts('alice')).toBe(max);
    // Publishing one frees room; so does deleting one.
    await f.service.publish('alice', made[0]!);
    await f.service.create(f.agent, { definition: definitionOf(f.granted, 'Room') });
    await expect(f.service.create(f.agent, { definition: definitionOf(f.granted) })).rejects.toMatchObject(expected);
    await f.service.remove('alice', made[1]!);
    await f.service.create(f.agent, { definition: definitionOf(f.granted, 'Room 2') });
});

it('lets only one of two concurrent agent creates take the last place', async () => {
    const f = await fixture();
    const max = AGENT_DRAFT_LIMITS.dashboards;
    for (let i = 0; i < max - 1; i++) {
        await f.service.create(f.agent, { definition: definitionOf(f.granted, `A${i}`) });
    }
    const results = await Promise.allSettled([
        f.service.create(f.agent, { definition: definitionOf(f.granted, 'Race 1') }),
        f.service.create(f.socio, { definition: definitionOf(f.granted, 'Race 2') }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(results.find((r) => r.status === 'rejected')).toMatchObject({
        reason: { status: 429, code: 'dashboards.draft_limit' },
    });
    expect(await f.repo.countAgentDrafts('alice')).toBe(max);
});

it('lists dashboards from their summary columns, without reading any definition', async () => {
    const f = await fixture();
    await f.service.create('alice', { definition: definitionOf(f.granted, 'Zeta') });
    await f.service.create('alice', { definition: definitionOf(f.granted, 'Alpha') });
    const candidates = await f.repo.candidates('alice', []);
    expect(candidates.map((d) => d.title)).toEqual(['Alpha', 'Zeta']);
    for (const d of candidates) {
        expect(d).not.toHaveProperty('definition');
    }
    const { dashboards } = await f.service.list('alice');
    expect(dashboards.map((d) => d.title)).toEqual(['Alpha', 'Zeta']);
});

it('publishes a draft as a history entry naming who published it, after the same checks as a save', async () => {
    const f = await fixture();
    const { dashboard } = await f.service.create(f.agent, { definition: definitionOf(f.granted) });
    const published = await f.service.publish('alice', dashboard.id);
    expect(published.dashboard).toMatchObject({ status: 'published', version: 2 });
    expect(published.dashboard.updatedVia).toBeUndefined();
    expect((await f.service.versions('alice', dashboard.id)).versions).toEqual([
        expect.objectContaining({ version: 2, savedBy: 'alice', event: 'published' }),
        expect.objectContaining({ version: 1, via: { kind: 'agent', id: 'grant-1' } }),
    ]);
    expect((await f.service.versions('alice', dashboard.id)).versions[0]).not.toHaveProperty('via');
    // Publishing again changes nothing.
    expect((await f.service.publish('alice', dashboard.id)).dashboard.version).toBe(2);
});

it('refuses to publish a draft whose source went away since it was saved, and leaves it a draft', async () => {
    const f = await fixture();
    const { dashboard } = await f.service.create(f.agent, { definition: definitionOf(f.granted) });
    f.data.deleteDataset('alice', f.granted);
    await expect(f.service.publish('alice', dashboard.id)).rejects.toMatchObject({
        status: 400,
        code: 'dashboards.invalid',
        extra: { problems: [expect.objectContaining({ path: '$.blocks.kpis.query.source' })] },
    });
    expect(await f.repo.get(dashboard.id)).toMatchObject({ status: 'draft', version: 1 });
    expect((await f.service.versions('alice', dashboard.id)).versions).toHaveLength(1);
});

it('offers no agent or socio a move, and stops counting a draft the person once published', async () => {
    const f = await fixture();
    const { dashboard } = await f.service.create(f.agent, { spaceId: f.spaceId, definition: definitionOf(f.granted) });
    await f.service.publish('alice', dashboard.id);
    const mine = (await f.service.read('alice', dashboard.id)).answer.dashboard;
    expect(mine).toMatchObject({ canReturnToDraft: true, canUnshare: true });
    const readers = [
        { kind: 'user' as const, userId: 'alice', agent: true as const },
        { kind: 'dot' as const, userId: 'alice', dotId: f.dotId, threadId: 't1' },
    ];
    for (const reader of readers) {
        const read = (await f.service.read(reader, dashboard.id)).answer.dashboard;
        expect(read).not.toHaveProperty('canReturnToDraft');
        expect(read).not.toHaveProperty('canUnshare');
    }
    await f.service.unshare('alice', dashboard.id, { baseVersion: 2 });
    expect((await f.service.read('alice', dashboard.id)).answer.dashboard.canShare).toBe(true);
    for (const reader of readers) {
        expect((await f.service.read(reader, dashboard.id)).answer.dashboard).not.toHaveProperty('canShare');
    }
    const draft = await f.service.returnToDraft('alice', dashboard.id, { baseVersion: 3 });
    expect(draft.dashboard).toMatchObject({ status: 'draft', createdFor: 'alice' });
    expect(await f.repo.countAgentDrafts('alice')).toBe(0);
});
