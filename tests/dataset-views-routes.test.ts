/**
 * Dataset views (CB-451, build steps 8 and 10): the view routes
 * under `/api/data/datasets/:id/tables/:table`, answering in the native
 * view contract, as the person asking. Definitions, drafts and saves with
 * their version check, rows by keyset with signed cursors and stamps, the
 * reconcile reads, permissions, and the `dataset-views` flag.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, expect, it } from 'vitest';

import type { DatasetView } from '@socio/shared/data-types';
import {
    rowLookup,
    VIEW_READ_CODES,
    VIEW_READ_LIMITS,
    viewConflict,
    viewDefinitionResponse,
    viewIndexPage,
    viewLayoutUnsupported,
    viewListResponse,
    viewRoutes,
    viewRowsPage,
    viewSaved,
    type ViewConflict,
    type ViewDefinitionResponse,
    type ViewIndexPage,
    type ViewLayoutUnsupported,
    type ViewListResponse,
    type ViewRowsPage,
    type ViewSaved,
} from '@socio/shared/dataset-views/contract';
import type { ViewDefinition } from '@socio/shared/dataset-views/definition';
import { isStamp } from '@socio/shared/dataset-views/schema';

import { DEFAULT_MOCK_USERS } from '../src/server/auth/config.js';
import { MockAuthProvider } from '../src/server/auth/mock.js';

import { makeTestRuntime } from './helpers/test-runtime.js';

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
    for (const fn of cleanup.splice(0).reverse()) {
        await fn();
    }
});

const SECRET = 'secret-0123456789abcdef-views';

async function fixture(flags: Record<string, boolean> = { 'dataset-views': true }) {
    const dir = mkdtempSync(join(tmpdir(), 'cb-data-views-'));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const { app, workspace, platform, dispose } = await makeTestRuntime({
        config: {
            sessionSecret: SECRET,
            data: { userDataDir: dir },
            // A flag in development: only an internal deployment has it (CB-503).
            deploymentKind: 'internal',
            featureFlags: flags,
        },
        app: {
            config: { mode: 'live', baseUrl: '' },
            auth: { provider: new MockAuthProvider(DEFAULT_MOCK_USERS, SECRET), secureCookies: false },
        },
    });
    cleanup.push(dispose);
    for (const user of DEFAULT_MOCK_USERS) {
        workspace.recordUser(user);
    }
    const as = async (userId: string) => {
        const login = await app.request('/api/auth/mock/login', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ userId }),
        });
        const cookie = login.headers.get('set-cookie')!.split(';')[0];
        return (path: string, method = 'GET', body?: unknown) =>
            app.request(path.startsWith('/api') ? path : `/api${path}`, {
                method,
                headers: { cookie, ...(method === 'GET' ? {} : { 'Content-Type': 'application/json' }) },
                ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
            });
    };
    const dot = workspace.dots()[0]!;
    const token = (await platform.data.tokens.forCommand('alice', dot.id, 60_000, 'person')).token;
    const computer = (path: string, method = 'GET', body?: unknown) =>
        app.request(`http://company-brain-app:4310/api${path}`, {
            method,
            headers: {
                Authorization: `Bearer ${token}`,
                ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
            },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
    const made = await computer('/data/datasets/scratch/tables', 'POST', {
        table: 'payments',
        columns: [
            { name: 'id', type: 'TEXT', primaryKey: true },
            { name: 'amount', type: 'REAL' },
            { name: 'kind', type: 'TEXT' },
            { name: 'note', type: 'TEXT' },
        ],
    });
    expect(made.status).toBe(200);
    const insert = async (rows: Array<Record<string, unknown>>) =>
        expect((await computer('/data/datasets/scratch/tables/payments/rows', 'POST', { rows })).status).toBe(200);
    await insert(
        ['p01', 'p02', 'p03', 'p04', 'p05', 'p06', 'p07'].map((id, i) => ({
            id,
            amount: (i + 1) * 10,
            kind: i % 2 ? 'card' : 'cash',
            note: i === 3 ? null : `n${i}`,
        })),
    );
    const alice = await as('alice');
    const datasets = (await (await alice('/data/datasets')).json()) as DatasetView[];
    const dataset = datasets.find((d) => d.kind === 'scratch')!;
    const routes = viewRoutes(dataset.id, 'payments');
    const share = async () =>
        expect((await alice(`/data/datasets/${dataset.id}`, 'PATCH', { sharedSpaceId: dot.spaceId })).status).toBe(200);
    return { app, alice, bob: await as('bob'), computer, dataset, routes, insert, share, platform, dot };
}

const json = async <T>(response: Response | Promise<Response>, status = 200): Promise<T> => {
    const answer = await response;
    const text = await answer.text();
    expect([answer.status, text.slice(0, 400)]).toEqual([status, expect.any(String)]);
    return JSON.parse(text) as T;
};

/** A table view of `payments`, as `POST …/views` sends it. */
const draftOf = (datasetId: string, extra: Partial<ViewDefinition> = {}) => ({
    schema: 1,
    dataset: datasetId,
    table: 'payments',
    name: 'Big ones',
    layout: 'table',
    query: { sort: [{ field: 'amount', dir: 'desc' }] },
    fields: [{ field: 'id' }, { field: 'amount' }, { field: 'kind' }],
    options: {},
    visibility: 'dataset',
    ...extra,
});

/** Every page of a view's rows, following `next`: the keys in order. */
async function readAll(
    as: (path: string, method?: string, body?: unknown) => Response | Promise<Response>,
    path: string,
    limit: number,
) {
    const keys: string[] = [];
    let cursor: string | undefined;
    for (let i = 0; i < 50; i++) {
        const page = viewRowsPage.parse(
            await json<ViewRowsPage>(as(path, 'POST', { schema: 1, limit, ...(cursor ? { cursor } : {}) })),
        );
        keys.push(...page.rows.map((r) => r.key));
        if (!page.next) {
            return keys;
        }
        cursor = page.next;
    }
    throw new Error('Too many pages.');
}

it('answers as absent while the dataset-views flag is off', async () => {
    const f = await fixture({ 'dataset-views': false });
    for (const [path, method, body] of [
        [f.routes.views, 'GET'],
        [f.routes.view('default'), 'GET'],
        [f.routes.rowsPage('default'), 'POST', { schema: 1 }],
        [f.routes.rowsPage('default'), 'POST', { schema: 1, group: 'cash' }],
        [f.routes.rowsPage('default'), 'POST', { schema: 1, range: { from: '2026-11-01', to: '2026-11-30' } }],
        [f.routes.index('default'), 'POST', { schema: 1 }],
        [f.routes.lookup, 'POST', { schema: 1, keys: ['"p01"'] }],
        [f.routes.views, 'POST', { schema: 1, definition: draftOf(f.dataset.id) }],
        [f.routes.draft('default'), 'PUT', { schema: 1, definition: {}, baseVersion: 0 }],
    ] as const) {
        expect((await f.alice(path, method, body)).status, `${method} ${path}`).toBe(404);
    }
    // The dataset's other routes are unaffected.
    expect((await f.alice(`/data/datasets/${f.dataset.id}`)).status).toBe(200);
});

it('lists the default view, reads only for people who may read the dataset, and keeps a token out', async () => {
    const f = await fixture();
    const list = viewListResponse.parse(await json<ViewListResponse>(f.alice(`${f.routes.views}?schema=1`)));
    expect(list).toMatchObject({
        schema: 1,
        dataset: { id: f.dataset.id, spaceId: null },
        table: { name: 'payments', hasKey: true, analytical: false },
        rights: { read: true, write: true, saveShared: true },
        lastUsedViewId: 'default',
    });
    expect(list.fields.map((x) => x.field)).toEqual(['id', 'amount', 'kind', 'note']);
    expect(list.views).toEqual([
        { id: 'default', name: 'All rows', layout: 'table', visibility: 'dataset', version: 0, hasDraft: false },
    ]);
    const definition = viewDefinitionResponse.parse(
        await json<ViewDefinitionResponse>(f.alice(f.routes.view('default'))),
    );
    expect(definition.view.fields.map((x) => x.field)).toEqual(['id', 'amount', 'kind', 'note']);
    expect(definition.skipped).toEqual([]);
    // Bob can't read the dataset: every view route is the dataset's 404.
    for (const [path, method, body] of [
        [f.routes.views, 'GET'],
        [f.routes.view('default'), 'GET'],
        [f.routes.rowsPage('default'), 'POST', { schema: 1 }],
        [f.routes.rowsPage('default'), 'POST', { schema: 1, group: 'cash' }],
        [f.routes.rowsPage('default'), 'POST', { schema: 1, range: { from: '2026-11-01', to: '2026-11-30' } }],
        [f.routes.index('default'), 'POST', { schema: 1 }],
        [f.routes.lookup, 'POST', { schema: 1, keys: ['"p01"'] }],
        [f.routes.views, 'POST', { schema: 1, definition: draftOf(f.dataset.id, { visibility: 'personal' }) }],
    ] as const) {
        expect((await f.bob(path, method, body)).status, `${method} ${path}`).toBe(404);
    }
    // A data token never reaches them.
    expect((await f.computer(f.routes.views.slice(4))).status).toBe(403);

    // Shared with a Space Bob reads: he reads, and may save only his own views.
    await f.share();
    const bobs = await json<ViewListResponse>(f.bob(f.routes.views));
    expect(bobs.rights).toEqual({ read: true, write: false, saveShared: false });
    expect(bobs.dataset.spaceId).not.toBeNull();
    const refused = await json<{ code: string }>(
        f.bob(f.routes.views, 'POST', { schema: 1, definition: draftOf(f.dataset.id) }),
        403,
    );
    expect(refused.code).toBe('read_only');
    const own = viewSaved.parse(
        await json<ViewSaved>(
            f.bob(f.routes.views, 'POST', { schema: 1, definition: draftOf(f.dataset.id, { visibility: 'personal' }) }),
            201,
        ),
    );
    expect(own.view).toMatchObject({ visibility: 'personal', version: 1 });
    // Bob's personal view is his alone.
    expect((await json<ViewListResponse>(f.alice(f.routes.views))).views.map((v) => v.id)).toEqual(['default']);
    expect((await f.alice(f.routes.view(own.view.id))).status).toBe(404);
    expect((await f.alice(f.routes.rowsPage(own.view.id), 'POST', { schema: 1 })).status).toBe(404);
});

it('names the agent or socio that made a view, and nothing for a person’s', async () => {
    const f = await fixture();
    const data = f.platform.data;
    // A dataset of Alice's the socio reaches through a grant, as its tools do.
    const made = data.createDataset('alice', { name: 'Ledger' });
    data.setGrant('alice', { dotId: f.dot.id, datasetId: made.id, access: 'write' });
    const socio = { kind: 'dot' as const, userId: 'alice', dotId: f.dot.id };
    await data.write(socio, made.id, {
        op: 'create_table',
        input: {
            table: 'payments',
            columns: [
                { name: 'id', type: 'TEXT', primaryKey: true },
                { name: 'amount', type: 'REAL' },
            ],
        },
    });
    const routes = viewRoutes(made.id, 'payments');
    const personal = (name: string) => ({
        schema: 1,
        definition: {
            ...draftOf(made.id, { name, visibility: 'personal' }),
            fields: [{ field: 'id' }, { field: 'amount' }],
        },
    });
    const bySocio = data.tableViews.create(socio, made.id, 'payments', personal('By socio')).view;
    const byAgent = data.tableViews.create(
        { kind: 'user', userId: 'alice', agent: { grantId: 'grant-1' } },
        made.id,
        'payments',
        personal('By agent'),
    ).view;
    const own = viewSaved.parse(await json<ViewSaved>(f.alice(routes.views, 'POST', personal('By Alice')), 201)).view;
    const list = viewListResponse.parse(await json<ViewListResponse>(f.alice(routes.views)));
    expect(Object.fromEntries(list.views.map((v) => [v.name, v.createdVia ?? null]))).toEqual({
        'All rows': null,
        'By socio': { kind: 'socio', id: f.dot.id },
        'By agent': { kind: 'agent', id: 'grant-1' },
        'By Alice': null,
    });
    const raw = await json<ViewListResponse>(f.alice(routes.views));
    expect(raw.views.find((v) => v.id === own.id)).not.toHaveProperty('createdVia');
    const detail = async (id: string) =>
        viewDefinitionResponse.parse(await json<ViewDefinitionResponse>(f.alice(routes.view(id))));
    expect((await detail(bySocio.id)).createdVia).toEqual({ kind: 'socio', id: f.dot.id });
    expect((await detail(byAgent.id)).createdVia).toEqual({ kind: 'agent', id: 'grant-1' });
    expect(await json<ViewDefinitionResponse>(f.alice(routes.view(own.id)))).not.toHaveProperty('createdVia');
    expect(await json<ViewDefinitionResponse>(f.alice(routes.view('default')))).not.toHaveProperty('createdVia');
});

it('pages rows by keyset with stamps, and stays steady when rows are added', async () => {
    const f = await fixture();
    const first = viewRowsPage.parse(
        await json<ViewRowsPage>(f.alice(f.routes.rowsPage('default'), 'POST', { schema: 1, limit: 3 })),
    );
    expect(first).toMatchObject({ schema: 1, viewId: 'default', viewVersion: 0, draftUsed: false, truncated: false });
    expect(first.rows.map((r) => r.key)).toEqual(['"p01"', '"p02"', '"p03"']);
    expect(first.rows[0]!.values).toEqual({ id: 'p01', amount: 10, kind: 'cash', note: 'n0' });
    expect(isStamp(first.datasetToken)).toBe(true);
    expect(first.rows.every((r) => isStamp(r.stamp))).toBe(true);
    expect(first.fields.map((x) => x.field)).toEqual(['id', 'amount', 'kind', 'note']);
    // The title field (the first visible text field) leads, then the next three.
    expect(first.compact).toEqual(['kind', 'id', 'amount', 'note']);
    expect(first.next).toEqual(expect.any(String));
    // Rows added before and after the page boundary: the next page goes on
    // after p03, with no row twice and none skipped.
    await f.insert([
        { id: 'p00', amount: 1, kind: 'cash' },
        { id: 'p035', amount: 35, kind: 'card' },
        { id: 'p99', amount: 99, kind: 'card' },
    ]);
    const rest: string[] = [];
    let cursor: string | null = first.next;
    while (cursor) {
        const page: ViewRowsPage = await json<ViewRowsPage>(
            f.alice(f.routes.rowsPage('default'), 'POST', { schema: 1, limit: 3, cursor }),
        );
        rest.push(...page.rows.map((r) => r.key));
        expect(page.totals).toBeUndefined();
        cursor = page.next;
    }
    expect(rest).toEqual(['"p035"', '"p04"', '"p05"', '"p06"', '"p07"', '"p99"']);
    // The last page read is the one Alice opened last.
    expect((await json<ViewListResponse>(f.alice(f.routes.views))).lastUsedViewId).toBe('default');
});

it('refuses tampered, borrowed and stale cursors', async () => {
    const f = await fixture();
    await f.share();
    const page = await json<ViewRowsPage>(f.alice(f.routes.rowsPage('default'), 'POST', { schema: 1, limit: 2 }));
    const cursor = page.next!;
    const [body, mac] = cursor.split('.');
    const forged = JSON.parse(Buffer.from(body!, 'base64url').toString('utf8')) as unknown[];
    forged[7] = ['zzz'];
    for (const bad of [
        `${Buffer.from(JSON.stringify(forged)).toString('base64url')}.${mac}`,
        `${body}.${Buffer.from('not the mac').toString('base64url')}`,
        'garbage',
    ]) {
        const answer = await json<{ code: string }>(
            f.alice(f.routes.rowsPage('default'), 'POST', { schema: 1, cursor: bad }),
            400,
        );
        expect(answer.code).toBe('dataspace.cursor_invalid');
    }
    // Another person's cursor, or another view's, is not theirs to use.
    expect((await f.bob(f.routes.rowsPage('default'), 'POST', { schema: 1, cursor })).status).toBe(400);
    // A draft changes the definition the cursor was read under: stale.
    const view = await json<ViewDefinitionResponse>(f.alice(f.routes.view('default')));
    await json(
        f.alice(f.routes.draft('default'), 'PUT', {
            schema: 1,
            definition: { ...view.view, query: { sort: [{ field: 'amount', dir: 'desc' }] } },
            baseVersion: 0,
        }),
    );
    const stale = await json<{ code: string }>(
        f.alice(f.routes.rowsPage('default'), 'POST', { schema: 1, cursor }),
        409,
    );
    expect(stale.code).toBe('cursor_stale');
    // Without the draft, the same cursor reads on.
    const on = await json<ViewRowsPage>(
        f.alice(f.routes.rowsPage('default'), 'POST', { schema: 1, cursor, useDraft: false }),
    );
    expect(on.rows[0]!.key).toBe('"p03"');
    // Malformed bodies: every problem with a path.
    const bad = await json<{ code: string; problems: Array<{ path: string }> }>(
        f.alice(f.routes.rowsPage('default'), 'POST', { schema: 1, limit: 9999 }),
        400,
    );
    expect(bad).toMatchObject({ code: 'invalid', problems: [{ path: '$.limit' }] });
});

it('saves shared views by version: a conflict shows the difference and nothing is merged', async () => {
    const f = await fixture();
    await f.share();
    const made = await json<ViewSaved>(
        f.alice(f.routes.views, 'POST', { schema: 1, definition: draftOf(f.dataset.id) }),
        201,
    );
    const id = made.view.id;
    expect(made.view).toMatchObject({ id, version: 1, visibility: 'dataset', name: 'Big ones' });
    // Bob sees it and reads it in its order.
    expect((await json<ViewListResponse>(f.bob(f.routes.views))).views.map((v) => v.id)).toEqual(['default', id]);
    expect(await readAll(f.bob, f.routes.rowsPage(id), 2)).toEqual([
        '"p07"',
        '"p06"',
        '"p05"',
        '"p04"',
        '"p03"',
        '"p02"',
        '"p01"',
    ]);
    // But never saves it.
    const bobSaves = await f.bob(f.routes.view(id), 'PUT', {
        schema: 1,
        definition: made.view,
        baseVersion: 1,
    });
    expect([bobSaves.status, ((await bobSaves.json()) as { code: string }).code]).toEqual([403, 'read_only']);

    // Alice saves version 2 with another sort.
    const v2 = await json<ViewSaved>(
        f.alice(f.routes.view(id), 'PUT', {
            schema: 1,
            definition: { ...made.view, query: { sort: [{ field: 'kind', dir: 'asc' }] } },
            baseVersion: 1,
        }),
    );
    expect(v2.view.version).toBe(2);
    // A save from version 1 conflicts, with the difference and who saved.
    const mine = { ...made.view, name: 'Mine', fields: [{ field: 'amount' }, { field: 'id' }] };
    const conflict = viewConflict.parse(
        await json<ViewConflict>(
            f.alice(f.routes.view(id), 'PUT', { schema: 1, definition: mine, baseVersion: 1 }),
            409,
        ),
    );
    expect(conflict).toMatchObject({ code: 'view_conflict', savedBy: 'alice', current: { version: 2 } });
    expect(conflict.users.alice).toMatchObject({ name: 'Alice', active: true });
    expect(conflict.diff.parts.map((p) => p.part).sort()).toEqual(['fields', 'name', 'sort']);
    expect(conflict.diff.fields).toEqual([
        { field: 'id', mine: { field: 'id' }, theirs: { field: 'id' }, moved: true },
        { field: 'amount', mine: { field: 'amount' }, theirs: { field: 'amount' }, moved: true },
        { field: 'kind', mine: null, theirs: { field: 'kind' }, moved: false },
        { field: 'note', mine: null, theirs: { field: 'note', hidden: true }, moved: false },
    ]);
    // Keep mine: again from the current version, as an overwrite.
    const kept = await json<ViewSaved>(
        f.alice(f.routes.view(id), 'PUT', { schema: 1, definition: mine, baseVersion: 2, overwrite: true }),
    );
    expect(kept.view).toMatchObject({ version: 3, name: 'Mine' });
    // Save mine as new: a personal copy, made from a draft that then goes.
    await json(f.alice(f.routes.draft(id), 'PUT', { schema: 1, definition: kept.view, baseVersion: 3 }));
    const copy = await json<ViewSaved>(
        f.alice(f.routes.views, 'POST', {
            schema: 1,
            definition: { ...draftOf(f.dataset.id), name: 'My copy', visibility: 'personal' },
            fromDraft: id,
        }),
        201,
    );
    const list = await json<ViewListResponse>(f.alice(f.routes.views));
    expect(list.views.map((v) => [v.id, v.hasDraft])).toEqual([
        ['default', false],
        [id, false],
        [copy.view.id, false],
    ]);
    // The default view is never saved in place.
    expect(
        (await f.alice(f.routes.view('default'), 'PUT', { schema: 1, definition: kept.view, baseVersion: 0 })).status,
    ).toBe(400);
});

it('keeps a reader’s draft of a shared view theirs, and reads with it', async () => {
    const f = await fixture();
    await f.share();
    const made = await json<ViewSaved>(
        f.alice(f.routes.views, 'POST', { schema: 1, definition: draftOf(f.dataset.id) }),
        201,
    );
    const id = made.view.id;
    const definition = { ...made.view, query: { filter: { field: 'kind', op: 'is', value: 'card' } } };
    const saved = await json<{ draft: { baseVersion: number } }>(
        f.bob(f.routes.draft(id), 'PUT', { schema: 1, definition, baseVersion: 1 }),
    );
    expect(saved.draft.baseVersion).toBe(1);
    const read = await json<ViewDefinitionResponse>(f.bob(f.routes.view(id)));
    expect(read.draft).toMatchObject({ baseVersion: 1, definition: { query: definition.query } });
    expect((await json<ViewListResponse>(f.bob(f.routes.views))).views.find((v) => v.id === id)?.hasDraft).toBe(true);
    // Alice doesn't see it.
    expect((await json<ViewDefinitionResponse>(f.alice(f.routes.view(id)))).draft).toBeUndefined();
    const withDraft = await json<ViewRowsPage>(f.bob(f.routes.rowsPage(id), 'POST', { schema: 1 }));
    expect([withDraft.draftUsed, withDraft.rows.map((r) => r.key)]).toEqual([true, ['"p02"', '"p04"', '"p06"']]);
    const without = await json<ViewRowsPage>(f.bob(f.routes.rowsPage(id), 'POST', { schema: 1, useDraft: false }));
    expect([without.draftUsed, without.rows.length]).toEqual([false, 7]);
    // A draft is checked as a save is.
    const bad = await json<{ code: string; problems: Array<{ path: string }> }>(
        f.bob(f.routes.draft(id), 'PUT', {
            schema: 1,
            definition: { ...definition, query: { filter: { field: 'nope', op: 'is', value: 1 } }, id: 'other' },
            baseVersion: 1,
        }),
        400,
    );
    expect(bad.code).toBe('invalid');
    expect(bad.problems.map((p) => p.path)).toEqual(expect.arrayContaining(['$.definition.id']));
    expect(bad.problems.some((p) => p.path.startsWith('$.definition.query.filter'))).toBe(true);
    // Reset.
    expect(await json(f.bob(f.routes.draft(id), 'DELETE'))).toEqual({ ok: true });
    expect((await json<ViewDefinitionResponse>(f.bob(f.routes.view(id)))).draft).toBeUndefined();
});

it('refuses definitions that don’t fit the table, and opens ones that no longer do', async () => {
    const f = await fixture();
    const refused = await json<{ code: string; problems: Array<{ path: string; message: string }> }>(
        f.alice(f.routes.views, 'POST', {
            schema: 1,
            definition: draftOf(f.dataset.id, {
                fields: [{ field: 'ghost' }],
                query: { sort: [{ field: 'ghost', dir: 'asc' }] },
                totals: { kind: 'sum' },
            }),
        }),
        400,
    );
    expect(refused.code).toBe('invalid');
    expect(refused.problems.map((p) => p.path)).toEqual(
        expect.arrayContaining(['$.definition.fields[0].field', '$.definition.totals.kind']),
    );
    expect(refused.problems.some((p) => p.path.startsWith('$.definition.query.sort'))).toBe(true);
    // A filter that fits text, saved; then the field becomes a select, which
    // `contains` doesn't take: the view still opens, without the filter.
    const made = await json<ViewSaved>(
        f.alice(f.routes.views, 'POST', {
            schema: 1,
            definition: draftOf(f.dataset.id, {
                query: { filter: { field: 'kind', op: 'contains', value: 'ca' }, sort: [{ field: 'id', dir: 'asc' }] },
            }),
        }),
        201,
    );
    const field = await f.alice(`/data/datasets/${f.dataset.id}/tables/payments/fields/kind`, 'PUT', {
        schema: 1,
        kind: 'select',
        settings: {
            options: [
                { id: 'cash', label: 'Cash', color: 'green' },
                { id: 'card', label: 'Card', color: 'blue' },
            ],
        },
        baseVersion: 0,
    });
    expect(field.status).toBe(200);
    const opened = await json<ViewDefinitionResponse>(f.alice(f.routes.view(made.view.id)));
    expect(opened.view.query.filter).toEqual({ field: 'kind', op: 'contains', value: 'ca' });
    expect(opened.skipped.map((s) => s.path)).toEqual(['$.query.filter']);
    const rows = await json<ViewRowsPage>(f.alice(f.routes.rowsPage(made.view.id), 'POST', { schema: 1 }));
    expect(rows.rows).toHaveLength(7);
});

it('totals and groups a table over every matching row', async () => {
    const f = await fixture();
    const made = await json<ViewSaved>(
        f.alice(f.routes.views, 'POST', {
            schema: 1,
            definition: draftOf(f.dataset.id, {
                query: { groupBy: [{ field: 'kind' }], sort: [{ field: 'amount', dir: 'asc' }] },
                totals: { amount: 'sum', note: 'empty', id: 'count' },
            }),
        }),
        201,
    );
    const page = await json<ViewRowsPage>(f.alice(f.routes.rowsPage(made.view.id), 'POST', { schema: 1, limit: 2 }));
    expect(page.totals).toEqual({ amount: 280, note: 1, id: 7 });
    expect(page.groups?.map((g) => [g.key, g.count])).toEqual(
        expect.arrayContaining([
            ['card', 3],
            ['cash', 4],
        ]),
    );
    // Rows come group by group, each tagged with its group.
    const all = [...page.rows];
    let cursor = page.next;
    while (cursor) {
        const next: ViewRowsPage = await json<ViewRowsPage>(
            f.alice(f.routes.rowsPage(made.view.id), 'POST', { schema: 1, limit: 2, cursor }),
        );
        all.push(...next.rows);
        cursor = next.next;
    }
    expect(all.map((r) => [r.group, r.key])).toEqual([
        ['card', '"p02"'],
        ['card', '"p04"'],
        ['card', '"p06"'],
        ['cash', '"p01"'],
        ['cash', '"p03"'],
        ['cash', '"p05"'],
        ['cash', '"p07"'],
    ]);
    // A table reads all its groups at once.
    expect((await f.alice(f.routes.rowsPage(made.view.id), 'POST', { schema: 1, group: 'card' })).status).toBe(400);
});

it('reconciles a cache: an index of keys and stamps, then a lookup by key', async () => {
    const f = await fixture();
    const page = await json<ViewRowsPage>(f.alice(f.routes.rowsPage('default'), 'POST', { schema: 1, limit: 3 }));
    const index = viewIndexPage.parse(
        await json<ViewIndexPage>(f.alice(f.routes.index('default'), 'POST', { schema: 1, limit: 3 })),
    );
    expect(index.entries).toEqual(page.rows.map((r) => ({ key: r.key, stamp: r.stamp })));
    expect(index.next).toEqual(expect.any(String));
    // The index's cursor is the rows' cursor: it reads on from the same row.
    const after = await json<ViewRowsPage>(
        f.alice(f.routes.rowsPage('default'), 'POST', { schema: 1, limit: 1, cursor: index.next }),
    );
    expect(after.rows[0]!.key).toBe('"p04"');
    // A row added since; then Bob reads the rows by key as they are now.
    await f.insert([{ id: 'p08', amount: 80, kind: 'cash' }]);
    await f.share();
    const lookup = rowLookup.parse(
        await json(f.bob(f.routes.lookup, 'POST', { schema: 1, keys: ['"p02"', '"p08"', '"gone"'] })),
    );
    expect(lookup.rows.map((r) => r.key)).toEqual(['"p02"', '"p08"']);
    expect(lookup.rows.find((r) => r.key === '"p02"')!.stamp).toBe(page.rows[1]!.stamp);
    expect(lookup.rows.find((r) => r.key === '"p08"')!.values).toEqual({
        id: 'p08',
        amount: 80,
        kind: 'cash',
        note: null,
    });
    expect(isStamp(lookup.token)).toBe(true);
    const bad = await json<{ problems: Array<{ path: string }> }>(
        f.bob(f.routes.lookup, 'POST', { schema: 1, keys: ['["p01","x"]', 'nope'] }),
        400,
    );
    expect(bad.problems.map((p) => p.path)).toEqual(['$.keys[0]', '$.keys[1]']);
});

it('removes a dataset’s views with it', async () => {
    const f = await fixture();
    await json(f.alice(f.routes.views, 'POST', { schema: 1, definition: draftOf(f.dataset.id) }), 201);
    const repos = (f.platform.data as unknown as { repos: { views: { forTable(d: string, t: string): unknown[] } } })
        .repos;
    expect(repos.views.forTable(f.dataset.id, 'payments')).toHaveLength(1);
    expect((await f.alice(`/data/datasets/${f.dataset.id}`, 'DELETE')).status).toBe(200);
    expect(repos.views.forTable(f.dataset.id, 'payments')).toHaveLength(0);
    expect((await f.alice(f.routes.views)).status).toBe(404);
});

it('never answers a read the query caps cut short as a whole one', async () => {
    const f = await fixture();
    const wide = (n: number, c: string) => c.repeat(n);
    await f.insert([
        { id: 'p00', amount: 0, kind: 'cash', note: wide(300_000, 'z') },
        { id: 'q1', amount: 1, kind: 'cash', note: wide(150_000, 'a') },
        { id: 'q2', amount: 2, kind: 'cash', note: wide(150_000, 'b') },
    ]);
    // A lookup the byte cap cuts is read again in parts: both rows, not one.
    const both = await json<{ rows: Array<{ key: string }> }>(
        f.alice(f.routes.lookup, 'POST', { schema: 1, keys: ['"q1"', '"q2"'] }),
    );
    expect(both.rows.map((r) => r.key)).toEqual(['"q1"', '"q2"']);
    // A row no read can send is refused, never left out as if deleted.
    const huge = await json<{ code: string }>(f.alice(f.routes.lookup, 'POST', { schema: 1, keys: ['"p00"'] }), 413);
    expect(huge.code).toBe('dataspace.view_row_too_large');
    // A page whose first row is too large says it stopped.
    const first = await json<ViewRowsPage>(f.alice(f.routes.rowsPage('default'), 'POST', { schema: 1, limit: 1 }));
    expect([first.rows, first.next, first.truncated]).toEqual([[], null, true]);
    // An index sorted by values too long for a cursor is refused, not partial.
    const byNote = await json<ViewSaved>(
        f.alice(f.routes.views, 'POST', {
            schema: 1,
            definition: draftOf(f.dataset.id, {
                query: {
                    filter: { field: 'amount', op: 'lt', value: 5 },
                    sort: [{ field: 'note', dir: 'asc' }],
                },
            }),
        }),
        201,
    );
    const index = await json<{ code: string }>(
        f.alice(f.routes.index(byNote.view.id), 'POST', { schema: 1, limit: 1 }),
        413,
    );
    expect(index.code).toBe('dataspace.view_index_incomplete');
});

it('makes a cursor stale when what orders the rows changes', async () => {
    const f = await fixture();
    const options = [
        { id: 'cash', label: 'Cash', color: 'green' },
        { id: 'card', label: 'Card', color: 'blue' },
    ];
    const save = (opts: typeof options, baseVersion: number) =>
        f.alice(`/data/datasets/${f.dataset.id}/tables/payments/fields/kind`, 'PUT', {
            schema: 1,
            kind: 'select',
            settings: { options: opts },
            baseVersion,
        });
    expect((await save(options, 0)).status).toBe(200);
    const made = await json<ViewSaved>(
        f.alice(f.routes.views, 'POST', {
            schema: 1,
            definition: draftOf(f.dataset.id, { query: { sort: [{ field: 'kind', dir: 'asc' }] } }),
        }),
        201,
    );
    const page = await json<ViewRowsPage>(f.alice(f.routes.rowsPage(made.view.id), 'POST', { schema: 1, limit: 2 }));
    expect(page.rows.map((r) => r.values.kind)).toEqual(['cash', 'cash']);
    // The options' order is the sort order: reversed, the cursor's place means something else.
    expect((await save([...options].reverse(), 1)).status).toBe(200);
    const stale = await json<{ code: string }>(
        f.alice(f.routes.rowsPage(made.view.id), 'POST', { schema: 1, limit: 2, cursor: page.next }),
        409,
    );
    expect(stale.code).toBe('cursor_stale');
});

it('counts the first page’s total when that is cheap, and leaves it out otherwise', async () => {
    const f = await fixture();
    const page = (viewId: string, body: Record<string, unknown> = {}) =>
        json<ViewRowsPage>(f.alice(f.routes.rowsPage(viewId), 'POST', { schema: 1, ...body })).then((p) =>
            viewRowsPage.parse(p),
        );
    // No filter: the table's row count, on the first page only.
    const first = await page('default', { limit: 3 });
    expect(first.total).toBe(7);
    expect((await page('default', { limit: 3, cursor: first.next })).total).toBeUndefined();
    // A filter: counted, whether or not the page holds every row.
    const cash = await json<ViewSaved>(
        f.alice(f.routes.views, 'POST', {
            schema: 1,
            definition: draftOf(f.dataset.id, { query: { filter: { field: 'kind', op: 'is', value: 'cash' } } }),
        }),
        201,
    );
    expect((await page(cash.view.id, { limit: 2 })).total).toBe(4);
    expect((await page(cash.view.id)).total).toBe(4);
    // A filter on a table above the budget: left out, unless the page holds every row.
    const limits = VIEW_READ_LIMITS as { countRows: number };
    const budget = limits.countRows;
    limits.countRows = 6;
    try {
        const over = await page(cash.view.id, { limit: 2 });
        expect(over.total).toBeUndefined();
        expect(over.next).toEqual(expect.any(String));
        expect((await page(cash.view.id)).total).toBe(4);
    } finally {
        limits.countRows = budget;
    }
});

it('serves every layout of schema 1, and refuses a later one by its own code', async () => {
    const f = await fixture();
    const list = viewListResponse.parse(await json<ViewListResponse>(f.alice(f.routes.views)));
    expect(list.layouts).toEqual(['table', 'list', 'board', 'calendar', 'gallery']);
    const refusal = async (response: Response | Promise<Response>, layout: string) => {
        const body = viewLayoutUnsupported.parse(await json<ViewLayoutUnsupported>(response, 400));
        expect(body).toMatchObject({ code: VIEW_READ_CODES.viewLayoutUnsupported, layout, layouts: list.layouts });
    };
    // Saving: a layout of a later schema.
    await refusal(
        f.alice(f.routes.views, 'POST', { schema: 1, definition: draftOf(f.dataset.id, { layout: 'timeline' }) }),
        'timeline',
    );
    const later = { ...draftOf(f.dataset.id, { layout: 'timeline' }), id: 'default', version: 0 };
    await refusal(
        f.alice(f.routes.draft('default'), 'PUT', { schema: 1, definition: later, baseVersion: 0 }),
        'timeline',
    );
    // Reading: a view whose layout came from elsewhere (a later release's save).
    const views = (f.platform.data as unknown as { repos: { views: { saveDraftNow(draft: unknown): void } } }).repos
        .views;
    views.saveDraftNow({
        datasetId: f.dataset.id,
        tableName: 'payments',
        viewId: 'default',
        userId: 'alice',
        definition: later,
        baseVersion: 0,
        updatedAt: Date.now(),
    });
    await refusal(f.alice(f.routes.rowsPage('default'), 'POST', { schema: 1 }), 'timeline');
    await refusal(f.alice(f.routes.index('default'), 'POST', { schema: 1 }), 'timeline');
    // Without the draft, the table reads.
    expect((await f.alice(f.routes.rowsPage('default'), 'POST', { schema: 1, useDraft: false })).status).toBe(200);
});
