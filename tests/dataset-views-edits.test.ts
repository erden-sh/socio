/**
 * Dataset views, editing (CB-451, build step 9): a person's cell edit as a
 * compare-and-set (`PATCH …/rows/:key`), a person's new row with a replay
 * id (`POST …/rows`, beside the token batch insert it leaves as it was),
 * row history and the audit naming them, and the view's CSV export
 * through the formula guard. All behind the `dataset-views` flag.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { afterEach, expect, it } from 'vitest';

import type { DatasetView } from '@socio/shared/data-types';
import {
    cellConflict,
    invalidWrite,
    rowChanges,
    rowWritten,
    VIEW_WRITE_LIMITS,
    viewRoutes,
    type CellConflict,
    type InvalidWrite,
    type RowChanges,
    type RowWritten,
    type ViewListResponse,
    type ViewSaved,
} from '@socio/shared/dataset-views/contract';
import { isStamp, parseStamp } from '@socio/shared/dataset-views/schema';

import { DEFAULT_MOCK_USERS } from '../src/server/auth/config.js';
import { MockAuthProvider } from '../src/server/auth/mock.js';
import { isoInZone } from '../src/server/dataspace/view-writes.js';

import { makeTestRuntime } from './helpers/test-runtime.js';

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
    for (const fn of cleanup.splice(0).reverse()) {
        await fn();
    }
});

const SECRET = 'secret-0123456789abcdef-edits';
const OPTIONS = [
    { id: 'opt_todo', label: 'To do', color: 'gray' },
    { id: 'opt_done', label: 'Done', color: 'green' },
];

async function fixture(flags: Record<string, boolean> = { 'dataset-views': true }) {
    const dir = mkdtempSync(join(tmpdir(), 'cb-data-edits-'));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const { app, workspace, platform, dispose } = await makeTestRuntime({
        config: {
            sessionSecret: SECRET,
            data: { userDataDir: dir },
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
                ...(body === undefined ? {} : { body: JSON.stringify(body) }),
            });
    };
    const dot = workspace.dots()[0]!;
    const token = (await platform.data.tokens.forCommand('alice', dot.id, 60_000, 'person')).token;
    const computer = (path: string, method = 'GET', body?: unknown) =>
        app.request(`http://company-brain-app:4310/api${path.replace(/^\/api/, '')}`, {
            method,
            headers: {
                Authorization: `Bearer ${token}`,
                ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
            },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
    const table = async (name: string, columns: unknown[], rows: Array<Record<string, unknown>> = []) => {
        expect((await computer('/data/datasets/scratch/tables', 'POST', { table: name, columns })).status).toBe(200);
        if (rows.length) {
            expect((await computer(`/data/datasets/scratch/tables/${name}/rows`, 'POST', { rows })).status).toBe(200);
        }
    };
    await table(
        'tasks',
        [
            { name: 'id', type: 'INTEGER', primaryKey: true },
            { name: 'title', type: 'TEXT', notNull: true },
            { name: 'status', type: 'TEXT', default: 'opt_todo' },
            { name: 'tags', type: 'JSON' },
            { name: 'owner', type: 'TEXT' },
            { name: 'due', type: 'TEXT' },
            { name: 'done', type: 'BOOLEAN' },
            { name: 'amount', type: 'REAL' },
            { name: 'site', type: 'TEXT' },
            { name: 'attachment', type: 'TEXT' },
            { name: 'meta', type: 'JSON' },
            { name: 'stamp', type: 'DATETIME' },
        ],
        [
            { id: 1, title: 'Ship the Acme brief', status: 'opt_todo', amount: 10, owner: 'alice' },
            { id: 2, title: '=HYPERLINK("https://example.com")', status: 'opt_done', amount: -5, tags: ['opt_todo'] },
            { id: 3, title: 'Plan the week', amount: 30, owner: 'bob', due: '2026-03-01' },
        ],
    );
    await table('codes', [
        { name: 'code', type: 'TEXT', primaryKey: true },
        { name: 'label', type: 'TEXT', unique: true },
    ]);
    await table('notes', [{ name: 'body', type: 'TEXT' }], [{ body: 'no key here' }]);
    const alice = await as('alice');
    const datasets = (await (await alice('/data/datasets')).json()) as DatasetView[];
    const dataset = datasets.find((d) => d.kind === 'scratch')!;
    const routes = viewRoutes(dataset.id, 'tasks');
    if (flags['dataset-views']) {
        const field = async (name: string, kind: string, settings: Record<string, unknown> = {}) =>
            expect((await alice(routes.field(name), 'PUT', { schema: 1, kind, settings, baseVersion: 0 })).status).toBe(
                200,
            );
        await field('status', 'select', { options: OPTIONS });
        await field('tags', 'multi_select', { options: OPTIONS });
        await field('owner', 'person');
        await field('due', 'date');
        await field('site', 'url');
        await field('attachment', 'file');
    }
    const share = async () =>
        expect((await alice(`/data/datasets/${dataset.id}`, 'PATCH', { sharedSpaceId: dot.spaceId })).status).toBe(200);
    return { app, alice, bob: await as('bob'), computer, dataset, routes, share, platform };
}

const json = async <T>(response: Response | Promise<Response>, status = 200): Promise<T> => {
    const answer = await response;
    const text = await answer.text();
    expect([answer.status, text.slice(0, 400)]).toEqual([status, expect.any(String)]);
    return JSON.parse(text) as T;
};

it('answers as absent while the flag is off, and leaves the token batch insert as it was', async () => {
    const f = await fixture({ 'dataset-views': false });
    expect((await f.alice(f.routes.row('1'), 'PATCH', { schema: 1, field: 'title', from: 'x', to: 'y' })).status).toBe(
        404,
    );
    expect((await f.alice(`${f.routes.exportCsv('default')}?schema=1`)).status).toBe(404);
    // A person's POST …/rows is refused as before the flag existed.
    const refused = await json<{ code: string }>(
        f.alice(f.routes.rows, 'POST', { schema: 1, values: { title: 'New' } }),
        403,
    );
    expect(refused.code).toBe('dataspace.token_only');
    // The token's batch insert answers as it always did.
    const batch = await json<{ status: string; result: { rows: number } }>(
        f.computer(f.routes.rows, 'POST', { rows: [{ id: 9, title: 'From a socio' }] }),
    );
    expect(batch).toMatchObject({ status: 'done', result: { rows: 1, changes: 1 } });
});

it('edits a cell as a compare-and-set: the stamp moves, changes see it, history and the audit name the person', async () => {
    const f = await fixture();
    const before = await json<RowChanges>(f.alice(`${f.routes.changes}?since=start.0`));
    const token = before.token;
    const written = rowWritten.parse(
        await json<RowWritten>(
            f.alice(f.routes.row('1'), 'PATCH', { schema: 1, field: 'status', from: 'opt_todo', to: 'opt_done' }),
        ),
    );
    expect(written.row).toMatchObject({
        key: '1',
        values: { id: 1, status: 'opt_done', title: 'Ship the Acme brief' },
    });
    expect(written.users).toEqual({ alice: { name: 'Alice', avatar: null, active: true } });
    expect(isStamp(written.row.stamp)).toBe(true);
    expect(parseStamp(written.row.stamp!)!.value).toBeGreaterThan(parseStamp(token)!.value);

    // The changes read since before the edit sends the row with its new stamp.
    const changes = rowChanges.parse(await json<RowChanges>(f.alice(`${f.routes.changes}?since=${token}`)));
    expect(changes.upserts).toEqual([
        expect.objectContaining({
            key: '1',
            stamp: written.row.stamp,
            values: expect.objectContaining({ status: 'opt_done' }),
        }),
    ]);

    // A replay of the edit that landed is not a conflict, and writes nothing.
    const again = await json<RowWritten>(
        f.alice(f.routes.row('1'), 'PATCH', { schema: 1, field: 'status', from: 'opt_todo', to: 'opt_done' }),
    );
    expect(again.row.stamp).toBe(written.row.stamp);

    // An edit from a value read before: 409 with what the cell holds and the whole row.
    const conflict = cellConflict.parse(
        await json<CellConflict>(
            f.alice(f.routes.row('1'), 'PATCH', { schema: 1, field: 'status', from: 'opt_todo', to: null }),
            409,
        ),
    );
    expect(conflict).toMatchObject({
        code: 'cell_conflict',
        field: 'status',
        current: 'opt_done',
        row: { key: '1', stamp: written.row.stamp },
    });
    // Keep mine: the same edit from the current value.
    const kept = await json<RowWritten>(
        f.alice(f.routes.row('1'), 'PATCH', { schema: 1, field: 'status', from: conflict.current, to: null }),
    );
    expect(kept.row.values.status).toBeNull();

    // Lists compare as JSON values, whether read as a list or as its text.
    const tagged = await json<RowWritten>(
        f.alice(f.routes.row('2'), 'PATCH', {
            schema: 1,
            field: 'tags',
            from: ['opt_todo'],
            to: ['opt_todo', 'opt_done'],
        }),
    );
    expect(tagged.row.values.tags).toBe('["opt_todo","opt_done"]');
    await json(
        f.alice(f.routes.row('2'), 'PATCH', {
            schema: 1,
            field: 'tags',
            from: '["opt_todo","opt_done"]',
            to: [],
        }),
    );

    // Text compares exactly, even when it looks like JSON.
    await json(f.alice(f.routes.row('3'), 'PATCH', { schema: 1, field: 'title', from: 'Plan the week', to: '[1,2]' }));
    const spaced = await json<RowWritten>(
        f.alice(f.routes.row('3'), 'PATCH', { schema: 1, field: 'title', from: '[1,2]', to: '[1, 2]' }),
    );
    expect(spaced.row.values.title).toBe('[1, 2]');
    const stale = await json<CellConflict>(
        f.alice(f.routes.row('3'), 'PATCH', { schema: 1, field: 'title', from: '[1,2]', to: 'x' }),
        409,
    );
    expect(stale.current).toBe('[1, 2]');

    // Row history keeps each replaced row with the person who replaced it.
    const history = f.platform.data.withHistoryRows(f.dataset.id, 'tasks');
    expect(history.filter((h) => h.values.id === 1).map((h) => [h.actor, h.values.status])).toEqual([
        ['alice', 'opt_todo'],
        ['alice', 'opt_done'],
    ]);
    const audit = f.platform.data
        .auditFor('alice', { datasetId: f.dataset.id })
        .filter((a) => a.action === 'update_cell');
    expect(audit).toHaveLength(6);
    expect(audit[0]).toMatchObject({ outcome: 'ok', actorKind: 'user', actorId: 'alice' });

    // A row deleted since: 404 row_gone.
    const gone = await json<{ code: string }>(
        f.alice(f.routes.row('404'), 'PATCH', { schema: 1, field: 'title', from: 'x', to: 'y' }),
        404,
    );
    expect(gone.code).toBe('row_gone');
});

it('checks values against kinds and settings, every problem with its path', async () => {
    const f = await fixture();
    const edit = (field: string, to: unknown, from: unknown = null, key = '3') =>
        f.alice(f.routes.row(key), 'PATCH', { schema: 1, field, from, to });
    const refusedAt = async (field: string, to: unknown, path = '$.to') => {
        const answer = invalidWrite.parse(await json<InvalidWrite>(edit(field, to), 400));
        expect(answer.problems[0]!.path, `${field} ← ${JSON.stringify(to)}`).toBe(path);
    };
    await refusedAt('status', 'opt_gone');
    await refusedAt('tags', ['opt_todo', 'opt_todo']);
    await refusedAt('tags', 'opt_todo');
    await refusedAt('owner', 'nobody');
    await refusedAt('owner', 'socio:nope');
    await refusedAt('due', '2026-02-30');
    await refusedAt('stamp', '2026-02-30T09:00:00Z');
    await refusedAt('stamp', '2026-01-31T24:00:00Z');
    await refusedAt('stamp', '2026-01-31T09:00:00+15:00');
    await refusedAt('amount', 'ten');
    await refusedAt('done', 'yes');
    await refusedAt('site', 'javascript:alert(1)');
    await refusedAt('attachment', 'f_unknown');
    await refusedAt('title', null);
    await refusedAt('nope', 'x', '$.field');
    // A `to` past the write limits is refused by the shape.
    await refusedAt('title', 'x'.repeat(VIEW_WRITE_LIMITS.cellText + 1));
    // Keys and JSON aren't edited in place.
    expect((await json<{ code: string }>(edit('id', 4, 3), 403)).code).toBe('read_only');
    expect((await json<{ code: string }>(edit('meta', 'x'), 403)).code).toBe('read_only');
    // A key that isn't one of this table's.
    expect((await json<InvalidWrite>(edit('title', 'x', 'y', '["a","b"]'), 400)).problems[0]!.path).toBe('$.key');
    // What fits is stored as its kind keeps it.
    for (const [field, from, to, stored] of [
        ['status', 'opt_todo', 'opt_done', 'opt_done'],
        ['owner', 'bob', 'alice', 'alice'],
        ['due', '2026-03-01', '2026-03-02', '2026-03-02'],
        ['done', null, true, 1],
        ['amount', 30, 12.5, 12.5],
        ['site', null, 'https://example.com/a', 'https://example.com/a'],
        ['attachment', null, null, null],
        ['stamp', null, '2026-01-31T09:30:00.250-05:00', '2026-01-31T09:30:00.250-05:00'],
    ] as const) {
        const row = await json<RowWritten>(edit(field, to, from));
        expect(row.row.values[field], field).toBe(stored);
    }
});

it('takes writes only from people who may write the dataset, and never on tables views can’t edit', async () => {
    const f = await fixture();
    const body = { schema: 1, field: 'title', from: 'Plan the week', to: 'Plan the month' };
    // Bob can't read the dataset: it doesn't exist for him.
    expect((await f.bob(f.routes.row('3'), 'PATCH', body)).status).toBe(404);
    expect((await f.bob(f.routes.rows, 'POST', { schema: 1, values: { title: 'x' } })).status).toBe(404);
    // Shared with his Space, he reads it but may not write it.
    await f.share();
    expect((await json<{ code: string }>(f.bob(f.routes.row('3'), 'PATCH', body), 403)).code).toBe('read_only');
    expect(
        (await json<{ code: string }>(f.bob(f.routes.rows, 'POST', { schema: 1, values: { title: 'x' } }), 403)).code,
    ).toBe('read_only');
    // A data token never edits a cell in place.
    expect((await f.computer(f.routes.row('3'), 'PATCH', body)).status).toBe(403);
    // A table without a key is read-only in views.
    const notes = viewRoutes(f.dataset.id, 'notes');
    const keyless = await json<{ code: string }>(
        f.alice(notes.rows, 'POST', { schema: 1, values: { body: 'more' } }),
        403,
    );
    expect(keyless.code).toBe('read_only');
    expect(
        (await f.alice(notes.row('r:1'), 'PATCH', { schema: 1, field: 'body', from: 'no key here', to: 'x' })).status,
    ).toBe(403);
    // The owner's edit goes through.
    expect((await json<RowWritten>(f.alice(f.routes.row('3'), 'PATCH', body))).row.values.title).toBe('Plan the month');
});

it('adds a person’s row with defaults, a required check, key_taken and a replayable create id', async () => {
    const f = await fixture();
    const missing = invalidWrite.parse(
        await json<InvalidWrite>(f.alice(f.routes.rows, 'POST', { schema: 1, values: { amount: 1, nope: 2 } }), 400),
    );
    expect(missing.problems.map((p) => p.path).sort()).toEqual(['$.values.nope', '$.values.title']);

    const create = {
        schema: 1,
        values: { title: 'Call Ada', owner: 'bob', tags: ['opt_done'] },
        createId: 'c-0001-acme',
    };
    const made = rowWritten.parse(await json<RowWritten>(f.alice(f.routes.rows, 'POST', create), 201));
    // The INTEGER PRIMARY KEY is assigned, and the default applied.
    expect(made.row).toMatchObject({ key: '4', values: { id: 4, title: 'Call Ada', status: 'opt_todo' } });
    expect(isStamp(made.row.stamp)).toBe(true);
    expect(made.users).toEqual({ bob: { name: 'Bob', avatar: null, active: true } });
    // The replay answers the row it made, as it is now, with 200.
    await json(f.alice(f.routes.row('4'), 'PATCH', { schema: 1, field: 'amount', from: null, to: 3 }));
    const replay = await json<RowWritten>(f.alice(f.routes.rows, 'POST', create));
    expect(replay.row).toMatchObject({ key: '4', values: { amount: 3 } });
    const all = await json<{ rows: unknown[] }>(f.alice(f.routes.rowsPage('default'), 'POST', { schema: 1 }));
    expect(all.rows).toHaveLength(4);
    // One insert of Alice's own: the replay wrote nothing.
    const audit = f.platform.data
        .auditFor('alice', { datasetId: f.dataset.id })
        .filter((a) => a.action === 'insert' && a.actorKind === 'user');
    expect(audit).toHaveLength(1);

    // A key that isn't assigned must be sent; a taken one is 409.
    const codes = viewRoutes(f.dataset.id, 'codes');
    const noKey = await json<InvalidWrite>(f.alice(codes.rows, 'POST', { schema: 1, values: { label: 'x' } }), 400);
    expect(noKey.problems[0]!.path).toBe('$.values.code');
    const first = await json<RowWritten>(
        f.alice(codes.rows, 'POST', { schema: 1, values: { code: 'ACME', label: 'Acme' } }),
        201,
    );
    expect(first.row.key).toBe('"ACME"');
    const taken = await json<{ code: string }>(
        f.alice(codes.rows, 'POST', { schema: 1, values: { code: 'ACME', label: 'Again' } }),
        409,
    );
    expect(taken.code).toBe('key_taken');
    // A key is held to its field's kind: it can't be fixed by an edit later.
    expect(
        (await f.alice(codes.field('code'), 'PUT', { schema: 1, kind: 'email', settings: {}, baseVersion: 0 })).status,
    ).toBe(200);
    const notEmail = invalidWrite.parse(
        await json<InvalidWrite>(
            f.alice(codes.rows, 'POST', { schema: 1, values: { code: 'not-an-email', label: 'x' } }),
            400,
        ),
    );
    expect(notEmail.problems.map((p) => p.path)).toEqual(['$.values.code']);
    const email = await json<RowWritten>(
        f.alice(codes.rows, 'POST', { schema: 1, values: { code: 'ada@example.com', label: 'Ada' } }),
        201,
    );
    expect(email.row.values.code).toBe('ada@example.com');
    // Another UNIQUE column's value taken: the dataset's own refusal.
    const unique = await json<{ code: string }>(
        f.alice(codes.rows, 'POST', { schema: 1, values: { code: 'other@example.com', label: 'Acme' } }),
        400,
    );
    expect(unique.code).toBe('dataspace.database_error');

    // A column's own ON CONFLICT REPLACE or IGNORE (an imported table): the
    // write aborts instead of deleting the other row or adding none.
    const data = f.platform.data as unknown as { row(id: string): { id: string; ownerUserId: string } };
    const db = new DatabaseSync(f.platform.data.datasetPath(data.row(f.dataset.id)));
    db.exec(
        "CREATE TABLE tags (id INTEGER PRIMARY KEY, label TEXT UNIQUE ON CONFLICT REPLACE); INSERT INTO tags VALUES (1, 'a'), (2, 'b'); CREATE TABLE marks (id INTEGER PRIMARY KEY, label TEXT UNIQUE ON CONFLICT IGNORE); INSERT INTO marks VALUES (1, 'a');",
    );
    db.close();
    const tags = viewRoutes(f.dataset.id, 'tags');
    const clash = await json<{ code: string }>(
        f.alice(tags.row('1'), 'PATCH', { schema: 1, field: 'label', from: 'a', to: 'b' }),
        400,
    );
    expect(clash.code).toBe('dataspace.database_error');
    const left = await json<{ rows: unknown[] }>(f.alice(tags.rowsPage('default'), 'POST', { schema: 1 }));
    expect(left.rows).toHaveLength(2);
    const marks = viewRoutes(f.dataset.id, 'marks');
    const ignored = await json<{ code: string }>(
        f.alice(marks.rows, 'POST', { schema: 1, values: { label: 'a' }, createId: 'c-0011-acme' }),
        400,
    );
    expect(ignored.code).toBe('dataspace.database_error');
    // Nothing was kept: the create id isn't bound to the existing row.
    const retried = await json<{ code: string }>(
        f.alice(marks.rows, 'POST', { schema: 1, values: { label: 'a' }, createId: 'c-0011-acme' }),
        400,
    );
    expect(retried.code).toBe('dataspace.database_error');
});

it('assigns only a rowid key: a BIGINT key, a DESC one or a WITHOUT ROWID table’s must be sent', async () => {
    const f = await fixture();
    // Tables made with SQL (an imported file): their keys aren't SQLite's rowid.
    const data = f.platform.data as unknown as { row(id: string): { id: string; ownerUserId: string } };
    const db = new DatabaseSync(f.platform.data.datasetPath(data.row(f.dataset.id)));
    db.exec(
        'CREATE TABLE items (id BIGINT PRIMARY KEY, label TEXT); CREATE TABLE pairs (id INTEGER PRIMARY KEY, label TEXT) WITHOUT ROWID; CREATE TABLE ranks (id INTEGER PRIMARY KEY DESC, label TEXT);',
    );
    db.close();
    for (const table of ['items', 'pairs', 'ranks']) {
        const routes = viewRoutes(f.dataset.id, table);
        const missing = invalidWrite.parse(
            await json<InvalidWrite>(f.alice(routes.rows, 'POST', { schema: 1, values: { label: 'New' } }), 400),
        );
        expect(
            missing.problems.map((p) => p.path),
            table,
        ).toEqual(['$.values.id']);
        const made = await json<RowWritten>(
            f.alice(routes.rows, 'POST', { schema: 1, values: { id: 7, label: 'New' } }),
            201,
        );
        expect(made.row, table).toMatchObject({ key: '7', values: { id: 7, label: 'New' } });
    }
});

it('answers a replayed create id even when its values no longer fit, and assigns rowids past 2^53', async () => {
    const f = await fixture();
    const create = { schema: 1, values: { title: 'Call Ada', status: 'opt_done' }, createId: 'c-0002-acme' };
    const made = await json<RowWritten>(f.alice(f.routes.rows, 'POST', create), 201);
    // The option it used is removed (confirmed): a new create with it is refused, the replay isn't.
    const removed = await f.alice(f.routes.field('status'), 'PUT', {
        schema: 1,
        kind: 'select',
        settings: { options: [OPTIONS[0]] },
        baseVersion: 1,
        confirmRemovedOptions: true,
    });
    expect(removed.status).toBe(200);
    const replay = await json<RowWritten>(f.alice(f.routes.rows, 'POST', create));
    expect(replay.row.key).toBe(made.row.key);
    expect((await f.alice(f.routes.rows, 'POST', { ...create, createId: 'c-0003-acme' })).status).toBe(400);

    // A rowid past 2^53 is read back exactly, and named by rowid.
    const data = f.platform.data as unknown as { row(id: string): { id: string; ownerUserId: string } };
    const db = new DatabaseSync(f.platform.data.datasetPath(data.row(f.dataset.id)));
    db.exec("INSERT INTO tasks (id, title) VALUES (9007199254740992, 'Far')");
    db.close();
    const far = await json<RowWritten>(
        f.alice(f.routes.rows, 'POST', { schema: 1, values: { title: 'Farther' } }),
        201,
    );
    expect(far.row).toMatchObject({ key: 'r:9007199254740993', values: { id: '9007199254740993', title: 'Farther' } });
    // With a create id too: its bookkeeping reads the rowid past 2^53 as well, and the replay answers it.
    const farthest = { schema: 1, values: { title: 'Farthest' }, createId: 'c-0010-acme' };
    const made2 = await json<RowWritten>(f.alice(f.routes.rows, 'POST', farthest), 201);
    expect(made2.row).toMatchObject({ key: 'r:9007199254740994', values: { title: 'Farthest' } });
    expect((await json<RowWritten>(f.alice(f.routes.rows, 'POST', farthest))).row.key).toBe('r:9007199254740994');
    // A cell edit on it.
    const edited = await json<RowWritten>(
        f.alice(f.routes.row('r:9007199254740994'), 'PATCH', { schema: 1, field: 'amount', from: null, to: 2 }),
    );
    expect(edited.row.values.amount).toBe(2);
});

it('answers a replayed create id as gone once its key names another row, or its table was replaced', async () => {
    const f = await fixture();
    const data = f.platform.data as unknown as { row(id: string): { id: string; ownerUserId: string } };
    const sql = (text: string) => {
        const db = new DatabaseSync(f.platform.data.datasetPath(data.row(f.dataset.id)));
        db.exec(text);
        db.close();
    };
    const replayGone = async (routes: ReturnType<typeof viewRoutes>, create: unknown) =>
        expect((await json<{ code: string }>(f.alice(routes.rows, 'POST', create), 404)).code).toBe('row_gone');

    // Deleted, and its key taken by another row: the replay never answers that row.
    const first = { schema: 1, values: { title: 'Call Ada' }, createId: 'c-0004-acme' };
    expect((await json<RowWritten>(f.alice(f.routes.rows, 'POST', first), 201)).row.key).toBe('4');
    sql('DELETE FROM tasks WHERE id = 4');
    // Through the token batch insert: the triggers write as the engine's own.
    const insert = { rows: [{ id: 4, title: 'Someone else’s row' }] };
    expect((await f.computer('/data/datasets/scratch/tables/tasks/rows', 'POST', insert)).status).toBe(200);
    await replayGone(f.routes, first);

    // A key changed onto it (and a REPLACE) count the same.
    const second = { schema: 1, values: { title: 'Call Bob' }, createId: 'c-0005-acme' };
    expect((await json<RowWritten>(f.alice(f.routes.rows, 'POST', second), 201)).row.key).toBe('5');
    sql('DELETE FROM tasks WHERE id = 5');
    const move = { statements: [{ sql: 'UPDATE tasks SET id = 5 WHERE id = 3', expectChanges: 1 }] };
    expect((await f.computer('/data/datasets/scratch/batch', 'POST', move)).status).toBe(200);
    await replayGone(f.routes, second);
    const third = { schema: 1, values: { title: 'Call Cy' }, createId: 'c-0006-acme' };
    expect((await json<RowWritten>(f.alice(f.routes.rows, 'POST', third), 201)).row.key).toBe('6');
    sql("INSERT OR REPLACE INTO tasks (id, title) VALUES (6, 'Replaced')");
    await replayGone(f.routes, third);
    // A row that is only edited is still the one it made.
    const fourth = { schema: 1, values: { title: 'Call Di' }, createId: 'c-0007-acme' };
    expect((await json<RowWritten>(f.alice(f.routes.rows, 'POST', fourth), 201)).row.key).toBe('7');
    sql("UPDATE tasks SET title = 'Called Di' WHERE id = 7");
    expect((await json<RowWritten>(f.alice(f.routes.rows, 'POST', fourth))).row).toMatchObject({
        key: '7',
        values: { title: 'Called Di' },
    });

    // Its table renamed away and another made under its name, with the same key.
    const codes = viewRoutes(f.dataset.id, 'codes');
    const code = { schema: 1, values: { code: 'ACME', label: 'Acme' }, createId: 'c-0008-acme' };
    expect((await json<RowWritten>(f.alice(codes.rows, 'POST', code), 201)).row.key).toBe('"ACME"');
    sql(
        "ALTER TABLE codes RENAME TO codes_before; CREATE TABLE codes (code TEXT PRIMARY KEY, label TEXT); INSERT INTO codes VALUES ('ACME', 'Not yours')",
    );
    await replayGone(codes, code);
    // A new create id there still works, and replays.
    const fresh = { schema: 1, values: { code: 'NEW', label: 'New' }, createId: 'c-0009-acme' };
    expect((await json<RowWritten>(f.alice(codes.rows, 'POST', fresh), 201)).row.key).toBe('"NEW"');
    expect((await json<RowWritten>(f.alice(codes.rows, 'POST', fresh))).row.key).toBe('"NEW"');
    // The first create id still answers gone after the new one put the triggers back.
    await replayGone(codes, code);
});

it('answers a replayed cell edit unchanged even when its value no longer fits', async () => {
    const f = await fixture();
    const edit = { schema: 1, field: 'status', from: 'opt_todo', to: 'opt_done' };
    await json<RowWritten>(f.alice(f.routes.row('1'), 'PATCH', edit));
    const removed = await f.alice(f.routes.field('status'), 'PUT', {
        schema: 1,
        kind: 'select',
        settings: { options: [OPTIONS[0]] },
        baseVersion: 1,
        confirmRemovedOptions: true,
    });
    expect(removed.status).toBe(200);
    const replay = await json<RowWritten>(f.alice(f.routes.row('1'), 'PATCH', edit));
    expect(replay.row).toMatchObject({ key: '1', values: { status: 'opt_done' } });
    // A new edit to the removed option is still refused.
    const again = invalidWrite.parse(
        await json<InvalidWrite>(
            f.alice(f.routes.row('3'), 'PATCH', { schema: 1, field: 'status', from: null, to: 'opt_done' }),
            400,
        ),
    );
    expect(again.problems[0]!.path).toBe('$.to');
});

it('refuses a person’s writes to a dataset a plugin writes', async () => {
    const f = await fixture();
    const views = f.platform.data.tableViews;
    // Bound to a plugin that writes it: read-only to people, owner or not.
    const data = f.platform.data as unknown as { liveWriter(id: string): unknown; pluginName(id: string): string };
    const writer = { pluginId: 'acme-events', access: 'write' };
    const live = data.liveWriter.bind(data);
    data.liveWriter = (id: string) => (id === f.dataset.id ? writer : live(id));
    try {
        const list = await json<ViewListResponse>(f.alice(f.routes.views));
        expect(list.rights).toMatchObject({ write: false, writtenBy: 'acme-events' });
        expect(() =>
            views.editCell('alice', f.dataset.id, 'tasks', '1', { schema: 1, field: 'title', from: 'x', to: 'y' }),
        ).toThrow(/Written by acme-events/);
        const refused = await json<{ code: string }>(
            f.alice(f.routes.rows, 'POST', { schema: 1, values: { title: 'x' } }),
            403,
        );
        expect(refused.code).toBe('read_only');
    } finally {
        data.liveWriter = live;
    }
});

it('exports what the view shows through the formula guard, and refuses one past the limit', async () => {
    const f = await fixture();
    const saved = await json<ViewSaved>(
        f.alice(f.routes.views, 'POST', {
            schema: 1,
            definition: {
                schema: 1,
                dataset: f.dataset.id,
                table: 'tasks',
                name: 'Money =owed',
                layout: 'table',
                query: {
                    filter: { field: 'amount', op: 'is_not_empty' },
                    sort: [{ field: 'amount', dir: 'asc' }],
                },
                fields: [
                    { field: 'title' },
                    { field: 'amount' },
                    { field: 'status' },
                    { field: 'tags' },
                    { field: 'owner' },
                    { field: 'site', hidden: true },
                ],
                options: {},
                visibility: 'personal',
            },
        }),
        201,
    );
    const answer = await f.alice(`${f.routes.exportCsv(saved.view.id)}?schema=1`);
    expect(answer.status).toBe(200);
    expect(answer.headers.get('content-type')).toBe('text/csv; charset=utf-8');
    expect(answer.headers.get('content-disposition')).toBe('attachment; filename="Money-owed.csv"');
    const bytes = new Uint8Array(await answer.arrayBuffer());
    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const text = new TextDecoder().decode(bytes.slice(3));
    expect(text.split('\r\n')).toEqual([
        'title,amount,status,tags,owner',
        // A formula is written as text; a negative number stays a number.
        `"'=HYPERLINK(""https://example.com"")",-5,Done,To do,`,
        'Ship the Acme brief,10,To do,,Alice',
        'Plan the week,30,To do,,Bob',
        '',
    ]);
    const audit = f.platform.data.auditFor('alice', { datasetId: f.dataset.id }).find((a) => a.action === 'export_csv');
    expect(audit?.detail).toContain(saved.view.id);

    // Bob can't read it: the dataset's 404. Malformed: 400.
    expect((await f.bob(`${f.routes.exportCsv('default')}?schema=1`)).status).toBe(404);
    expect((await f.alice(f.routes.exportCsv('default'))).status).toBe(400);

    // Past the limit, 413 with the count before any byte.
    const limits = VIEW_WRITE_LIMITS as { exportRows: number };
    const was = limits.exportRows;
    limits.exportRows = 2;
    try {
        const big = await json<{ code: string; rows: number; limit: number }>(
            f.alice(`${f.routes.exportCsv('default')}?schema=1`),
            413,
        );
        expect(big).toMatchObject({ code: 'too_many_rows', rows: 3, limit: 2, params: { rows: 3, limit: 2 } });
        // Rows added after the count: the stream fails before it passes the limit.
        limits.exportRows = 3;
        const growing = await f.alice(`${f.routes.exportCsv('default')}?schema=1`);
        expect(growing.status).toBe(200);
        const more = { rows: [{ id: 10, title: 'Late' }] };
        expect((await f.computer('/data/datasets/scratch/tables/tasks/rows', 'POST', more)).status).toBe(200);
        await expect(growing.text()).rejects.toThrow();
    } finally {
        limits.exportRows = was;
    }
});

it('writes instants as ISO 8601 in the view’s zone', () => {
    const at = Date.UTC(2026, 0, 31, 14, 30, 5);
    expect(isoInZone(at, 'UTC')).toBe('2026-01-31T14:30:05Z');
    // Milliseconds are kept: two instants never write the same text.
    expect(isoInZone(at + 123, 'America/New_York')).toBe('2026-01-31T09:30:05.123-05:00');
    expect(isoInZone(at, 'America/New_York')).toBe('2026-01-31T09:30:05-05:00');
    expect(isoInZone(at, 'Asia/Kolkata')).toBe('2026-01-31T20:00:05+05:30');
    expect(isoInZone(Date.UTC(2026, 0, 31, 23, 0), 'Asia/Tokyo', true)).toBe('2026-02-01');
});
