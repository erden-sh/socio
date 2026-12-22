/**
 * Dataset views written by an agent or a socio (CB-452, build step 14a):
 * personal views for the person they act for, or the person's draft of a
 * shared view (decision 9), never a shared save; never over a draft the
 * person already has unless they name its time; a socio only within its
 * reach; and the audit names what each write came through.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, expect, it } from 'vitest';

import { AGENT_DRAFT_LIMITS } from '@socio/shared/dashboards/api';

import { DEFAULT_MOCK_USERS } from '../src/server/auth/config.js';
import type { DataWriter } from '../src/server/dataspace/contract.js';
import type { DataSpace } from '../src/server/dataspace/space.js';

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
    const dir = mkdtempSync(join(tmpdir(), 'cb-view-writers-'));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const { workspace, platform, dispose } = await makeTestRuntime({
        config: {
            sessionSecret: 'secret-0123456789abcdef-viewwriters',
            data: { userDataDir: dir },
            deploymentKind: 'internal',
            featureFlags: { 'dataset-views': true },
        },
    });
    cleanup.push(dispose);
    for (const user of DEFAULT_MOCK_USERS) {
        workspace.recordUser(user);
    }
    const data = platform.data as unknown as DataSpace;
    const dot = workspace.dots()[0]!;
    const asSocio = { kind: 'dot' as const, userId: 'alice', dotId: dot.id };
    const dataset = async (name: string, keepGrant: boolean) => {
        const made = data.createDataset('alice', { name });
        const grant = data.setGrant('alice', { dotId: dot.id, datasetId: made.id, access: 'write' });
        await data.write(asSocio, made.id, {
            op: 'create_table',
            input: { table: 'payments', columns: [...COLUMNS] },
        });
        if (!keepGrant) {
            await data.revokeGrant('alice', grant.id);
        }
        return made.id;
    };
    const granted = await dataset('Acme sales', true);
    const ungranted = await dataset('Acme ledger', false);
    const agent: DataWriter = { kind: 'user', userId: 'alice', agent: { grantId: 'grant-1' } };
    const socio: DataWriter = { ...asSocio, threadId: 't1' };
    const views = data.tableViews;
    const definition = (datasetId: string, name: string, visibility: 'personal' | 'dataset' = 'personal') => ({
        schema: 1,
        dataset: datasetId,
        table: 'payments',
        name,
        layout: 'table',
        query: { sort: [{ field: 'amount', dir: 'desc' }] },
        fields: [{ field: 'id' }, { field: 'amount' }],
        options: {},
        visibility,
    });
    const create = (who: string | DataWriter, datasetId: string, name: string, visibility?: 'personal' | 'dataset') =>
        views.create(who, datasetId, 'payments', { schema: 1, definition: definition(datasetId, name, visibility) })
            .view;
    const audit = (datasetId: string) =>
        (
            workspace.db
                .prepare(
                    "SELECT action, outcome, detail FROM data_audit WHERE datasetId = ? AND action LIKE 'view_%' ORDER BY rowid",
                )
                .all(datasetId) as Array<{ action: string; outcome: string; detail: string | null }>
        ).map((row) => `${row.action} ${row.outcome} ${row.detail ?? ''}`.trim());
    return { views, granted, ungranted, agent, socio, definition, create, audit, dotId: dot.id };
}

it('makes an agent’s views personal, for the person, and names the agent in the audit', async () => {
    const f = await fixture();
    const view = f.create(f.agent, f.granted, 'Biggest first');
    expect(view.visibility).toBe('personal');
    expect(f.views.list('alice', f.granted, 'payments', 1).views.map((v) => v.name)).toContain('Biggest first');
    // It saves the person's own personal view, as it is.
    const saved = f.views.save(f.agent, f.granted, 'payments', view.id, {
        schema: 1,
        definition: { ...f.definition(f.granted, 'Biggest first, renamed'), id: view.id, version: 1 },
        baseVersion: 1,
    });
    expect(saved.view).toMatchObject({ name: 'Biggest first, renamed', version: 2, visibility: 'personal' });
    expect(f.audit(f.granted)).toEqual([
        'view_create ok personal; through agent:grant-1',
        'view_save ok version 2; through agent:grant-1',
    ]);
});

it('never saves a view for everyone, nor makes one shared, for an agent or a socio', async () => {
    const f = await fixture();
    for (const writer of [f.agent, f.socio]) {
        expect(() => f.create(writer, f.granted, 'For everyone', 'dataset')).toThrow(
            expect.objectContaining({ status: 403, code: 'dataspace.view_drafts_only' }),
        );
    }
    const shared = f.create('alice', f.granted, 'Shared', 'dataset');
    const mine = f.create(f.agent, f.granted, 'Mine');
    const send = (id: string, name: string, visibility: 'personal' | 'dataset') => ({
        schema: 1,
        definition: { ...f.definition(f.granted, name, visibility), id, version: 1 },
        baseVersion: 1,
    });
    expect(() =>
        f.views.save(f.agent, f.granted, 'payments', shared.id, send(shared.id, 'Changed', 'dataset')),
    ).toThrow(expect.objectContaining({ code: 'dataspace.view_drafts_only' }));
    expect(() => f.views.save(f.agent, f.granted, 'payments', mine.id, send(mine.id, 'Mine', 'dataset'))).toThrow(
        expect.objectContaining({ code: 'dataspace.view_drafts_only' }),
    );
    // Not from the person's draft either: that is theirs to turn into a view.
    expect(() =>
        f.views.create(f.agent, f.granted, 'payments', {
            schema: 1,
            definition: f.definition(f.granted, 'Copy'),
            fromDraft: shared.id,
        }),
    ).toThrow(expect.objectContaining({ code: 'dataspace.view_drafts_only' }));
});

it('writes the person’s draft of a shared view, but never over one they have unless it names its time', async () => {
    const f = await fixture();
    const shared = f.create('alice', f.granted, 'Shared', 'dataset');
    const draft = (name: string) => ({
        schema: 1,
        definition: { ...f.definition(f.granted, name, 'dataset'), id: shared.id, version: 1 },
        baseVersion: 1,
    });
    // No draft yet: the agent writes one, which the person then sees.
    const first = f.views.saveDraft(f.agent, f.granted, 'payments', shared.id, draft('Agent’s idea'));
    expect(f.views.get('alice', f.granted, 'payments', shared.id, 1).draft?.definition.name).toBe('Agent’s idea');
    // The person edits it; the agent's next write, without that time, is refused.
    const person = f.views.saveDraft('alice', f.granted, 'payments', shared.id, draft('Alice’s edit'));
    expect(person.draft.updatedAt).toBeGreaterThan(first.draft.updatedAt);
    let refusal: unknown;
    try {
        f.views.saveDraft(f.agent, f.granted, 'payments', shared.id, draft('Agent again'), {
            draftUpdatedAt: first.draft.updatedAt,
        });
    } catch (error) {
        refusal = error;
    }
    expect(refusal).toMatchObject({ status: 409, code: 'dataspace.view_draft_exists' });
    expect(f.views.get('alice', f.granted, 'payments', shared.id, 1).draft?.definition.name).toBe('Alice’s edit');
    // Naming the draft it read replaces it.
    const replaced = f.views.saveDraft(f.agent, f.granted, 'payments', shared.id, draft('Agent again'), {
        draftUpdatedAt: person.draft.updatedAt,
    });
    expect(replaced.draft.updatedAt).toBeGreaterThan(person.draft.updatedAt);
    expect(f.views.get('alice', f.granted, 'payments', shared.id, 1).draft?.definition.name).toBe('Agent again');
    // Each draft the agent wrote is in the audit, naming it; the person's own aren't.
    expect(f.audit(f.granted)).toEqual([
        'view_create ok dataset',
        'view_draft ok new draft; through agent:grant-1',
        `view_draft ok replaced the draft of ${person.draft.updatedAt}; through agent:grant-1`,
    ]);
    // A socio's draft names it too.
    f.views.saveDraft(f.socio, f.granted, 'payments', shared.id, draft('Socio’s idea'), {
        draftUpdatedAt: replaced.draft.updatedAt,
    });
    expect(f.audit(f.granted).at(-1)).toBe(
        `view_draft ok replaced the draft of ${replaced.draft.updatedAt}; through socio:${f.dotId}`,
    );
    // The person's own draft writes replace theirs as before.
    expect(f.views.saveDraft('alice', f.granted, 'payments', shared.id, draft('Mine')).draft.definition.name).toBe(
        'Mine',
    );
});

it('lets a socio list and write views only on datasets it reaches', async () => {
    const f = await fixture();
    expect(f.views.list(f.socio, f.granted, 'payments', 1).views.length).toBeGreaterThan(0);
    expect(f.create(f.socio, f.granted, 'Socio’s view').visibility).toBe('personal');
    expect(() => f.views.list(f.socio, f.ungranted, 'payments', 1)).toThrow(expect.objectContaining({ status: 404 }));
    expect(() => f.create(f.socio, f.ungranted, 'Not reached')).toThrow(expect.objectContaining({ status: 404 }));
    // The person reaches it.
    expect(f.create('alice', f.ungranted, 'Alice’s view').visibility).toBe('personal');
    expect(f.audit(f.granted)).toEqual([`view_create ok personal; through socio:${f.dotId}`]);
});

it('caps the views and drafts agents hold for a person, never the person’s own', async () => {
    const f = await fixture();
    const max = AGENT_DRAFT_LIMITS.views;
    // The person's own are unlimited and uncounted.
    for (let i = 0; i < max + 1; i++) {
        f.create('alice', f.granted, `Mine ${i}`);
    }
    const shared = f.create('alice', f.granted, 'Shared', 'dataset');
    const draft = (name: string) => ({
        schema: 1,
        definition: { ...f.definition(f.granted, name, 'dataset'), id: shared.id, version: 1 },
        baseVersion: 1,
    });
    // One agent draft, then views up to the limit.
    const first = f.views.saveDraft(f.agent, f.granted, 'payments', shared.id, draft('Idea'));
    const made: string[] = [];
    for (let i = 0; i < max - 1; i++) {
        made.push(f.create(f.agent, f.granted, `Agent ${i}`).id);
    }
    const refused = (work: () => unknown) => {
        try {
            work();
        } catch (error) {
            return error;
        }
        return undefined;
    };
    const expected = { status: 429, code: 'dataspace.view_draft_limit' };
    expect(refused(() => f.create(f.agent, f.granted, 'One too many'))).toMatchObject(expected);
    // A socio acting for the same person counts against the same limit.
    expect(refused(() => f.create(f.socio, f.granted, 'Socio too many'))).toMatchObject(expected);
    // A new draft is refused too, but replacing the agent's own draft is not.
    const ofDefault = {
        schema: 1,
        definition: { ...f.definition(f.granted, 'Default', 'personal'), id: 'default', version: 1 },
        baseVersion: 1,
    };
    expect(refused(() => f.views.saveDraft(f.agent, f.granted, 'payments', 'default', ofDefault))).toMatchObject(
        expected,
    );
    f.views.saveDraft(f.agent, f.granted, 'payments', shared.id, draft('Idea 2'), {
        draftUpdatedAt: first.draft.updatedAt,
    });
    // The person can still make their own.
    expect(() => f.create('alice', f.granted, 'Alice again')).not.toThrow();
    // Deleting the person's draft of it frees the room: the person's replacement is theirs.
    f.views.saveDraft('alice', f.granted, 'payments', shared.id, draft('Alice took it'));
    expect(() => f.create(f.agent, f.granted, 'Room again')).not.toThrow();
});

it('counts a person’s own draft an agent replaces, so the limit can’t be passed that way', async () => {
    const f = await fixture();
    const shared = f.create('alice', f.granted, 'Shared', 'dataset');
    const draft = (name: string) => ({
        schema: 1,
        definition: { ...f.definition(f.granted, name, 'dataset'), id: shared.id, version: 1 },
        baseVersion: 1,
    });
    for (let i = 0; i < AGENT_DRAFT_LIMITS.views; i++) {
        f.create(f.agent, f.granted, `Agent ${i}`);
    }
    // The person's own draft is not counted; the agent names its time and still can't take a place.
    const own = f.views.saveDraft('alice', f.granted, 'payments', shared.id, draft('Alice’s'));
    let refusal: unknown;
    try {
        f.views.saveDraft(f.agent, f.granted, 'payments', shared.id, draft('Agent’s'), {
            draftUpdatedAt: own.draft.updatedAt,
        });
    } catch (error) {
        refusal = error;
    }
    expect(refusal).toMatchObject({ status: 429, code: 'dataspace.view_draft_limit' });
    expect(f.views.get('alice', f.granted, 'payments', shared.id, 1).draft?.definition.name).toBe('Alice’s');
});

it('refuses a deeply nested definition with a coded 400 on every entry point, never a stack overflow', async () => {
    const f = await fixture();
    const deep = (levels: number) => {
        let filter: Record<string, unknown> = { field: 'amount', op: 'gt', value: 1 };
        for (let i = 0; i < levels; i++) {
            filter = { all: [filter] };
        }
        return filter;
    };
    const body = (id?: string) => ({
        schema: 1,
        definition: {
            ...f.definition(f.granted, 'Deep', 'personal'),
            ...(id ? { id, version: 1 } : {}),
            query: { filter: deep(20_000) },
        },
        baseVersion: 1,
    });
    // Each writer's own personal view: the save and the draft reach validation, not a permission refusal.
    const refused = expect.objectContaining({
        status: 400,
        code: 'invalid',
        body: expect.objectContaining({
            problems: [{ path: '$', message: expect.stringContaining('nested too deeply') }],
        }),
    });
    for (const who of ['alice', f.agent, f.socio] as const) {
        const mine = f.create(who, f.granted, 'Mine');
        expect(() => f.views.create(who, f.granted, 'payments', body())).toThrow(refused);
        expect(() => f.views.save(who, f.granted, 'payments', mine.id, body(mine.id))).toThrow(refused);
        expect(() => f.views.saveDraft(who, f.granted, 'payments', mine.id, body(mine.id))).toThrow(refused);
    }
});
