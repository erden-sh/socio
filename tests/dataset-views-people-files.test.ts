/**
 * Dataset views, people and file fields (CB-451, build step 10): the
 * workspace's directory (`GET /api/people`, `POST /api/people/lookup`),
 * person fields checked against it, and each dataset's attachment
 * namespace (`data_dataset_files`): uploads into it, file cells that may
 * name only its files, and downloads only from it, for people who may
 * read the dataset. All behind the `dataset-views` flag.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';

import { afterEach, expect, it } from 'vitest';

import { sqliteData } from '@socio/data/open';
import type { DatasetView } from '@socio/shared/data-types';
import type { SpecResult } from '@socio/shared/dataset-query/result';
import {
    datasetFileUploaded,
    invalidWrite,
    peopleDirectory,
    peopleLookup,
    rowWritten,
    viewRoutes,
    viewRowsPage,
    DATASET_UPLOADS_PER_MINUTE,
    PEOPLE_DIRECTORY_PATH,
    PEOPLE_LOOKUP_PATH,
    VIEW_WRITE_LIMITS,
    type DatasetFileUploaded,
    type InvalidWrite,
    type PeopleDirectory,
    type PeopleLookup,
    type RowWritten,
    type ViewRowsPage,
} from '@socio/shared/dataset-views/contract';

import { DEFAULT_MOCK_USERS } from '../src/server/auth/config.js';
import { MockAuthProvider } from '../src/server/auth/mock.js';
import { UploadRate } from '../src/server/dataspace/dataset-files.js';

import { makeTestRuntime } from './helpers/test-runtime.js';

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
    for (const fn of cleanup.splice(0).reverse()) {
        await fn();
    }
});

const SECRET = 'secret-0123456789abcdef-files';
const MB = 1_048_576;
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const PDF = new TextEncoder().encode('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF\n');
const SVG = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');

async function fixture(flags: Record<string, boolean> = { 'dataset-views': true }) {
    const dir = mkdtempSync(join(tmpdir(), 'cb-data-files-'));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const { app, workspace, platform, dispose } = await makeTestRuntime({
        config: {
            sessionSecret: SECRET,
            data: { userDataDir: dir, limits: { fileMaxBytes: 1 * MB } },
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
        const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
        const call = (path: string, method = 'GET', body?: unknown, headers: Record<string, string> = {}) =>
            app.request(path.startsWith('/api') ? path : `/api${path}`, {
                method,
                headers: { cookie, ...(method === 'GET' ? {} : { 'Content-Type': 'application/json' }), ...headers },
                ...(body === undefined ? {} : { body: JSON.stringify(body) }),
            });
        const upload = (path: string, bytes: Uint8Array, name = 'file', headers: Record<string, string> = {}) =>
            app.request(path, {
                method: 'POST',
                headers: {
                    cookie,
                    'Content-Type': 'application/octet-stream',
                    'X-CB-Upload': '1',
                    'X-File-Name': encodeURIComponent(name),
                    ...headers,
                },
                body: new Uint8Array(bytes),
            });
        return Object.assign(call, { upload });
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
    expect(
        (
            await computer('/data/datasets/scratch/tables', 'POST', {
                table: 'tasks',
                columns: [
                    { name: 'id', type: 'INTEGER', primaryKey: true },
                    { name: 'title', type: 'TEXT' },
                    { name: 'owner', type: 'TEXT' },
                    { name: 'attachment', type: 'TEXT' },
                ],
            })
        ).status,
    ).toBe(200);
    expect(
        (
            await computer('/data/datasets/scratch/tables/tasks/rows', 'POST', {
                rows: [{ id: 1, title: 'Ship the Acme brief', owner: 'alice' }],
            })
        ).status,
    ).toBe(200);
    const alice = await as('alice');
    const datasets = (await (await alice('/data/datasets')).json()) as DatasetView[];
    const dataset = datasets.find((d) => d.kind === 'scratch')!;
    const routes = viewRoutes(dataset.id, 'tasks');
    if (flags['dataset-views']) {
        for (const [name, kind] of [
            ['owner', 'person'],
            ['attachment', 'file'],
        ] as const) {
            expect(
                (await alice(routes.field(name), 'PUT', { schema: 1, kind, settings: {}, baseVersion: 0 })).status,
            ).toBe(200);
        }
    }
    const share = async () =>
        expect((await alice(`/data/datasets/${dataset.id}`, 'PATCH', { sharedSpaceId: dot.spaceId })).status).toBe(200);
    return { app, workspace, platform, alice, bob: await as('bob'), computer, dataset, dot, routes, share };
}

const json = async <T>(response: Response | Promise<Response>, status = 200): Promise<T> => {
    const answer = await response;
    const text = await answer.text();
    expect([answer.status, text.slice(0, 400)]).toEqual([status, expect.any(String)]);
    return JSON.parse(text) as T;
};

it('answers as absent while the flag is off', async () => {
    const f = await fixture({ 'dataset-views': false });
    expect((await f.alice(PEOPLE_DIRECTORY_PATH)).status).toBe(404);
    expect((await f.alice(PEOPLE_LOOKUP_PATH, 'POST', { schema: 1, ids: ['alice'] })).status).toBe(404);
    expect((await f.alice.upload(f.routes.files, PNG, 'a.png')).status).toBe(404);
    expect((await f.alice(f.routes.file('nope'))).status).toBe(404);
});

it('lists active people by name for every member, never deactivated people or service accounts', async () => {
    const f = await fixture();
    f.workspace.recordUser({ id: 'ada', name: 'Ada', role: 'member' });
    f.workspace.recordUser({ id: 'zoe', name: 'Zoë Acme', role: 'member' });
    f.workspace.recordUser({ id: 'svc', name: 'Acme importer', role: 'member' });
    f.workspace.db.prepare('INSERT INTO service_accounts (userId, createdAt) VALUES (?, ?)').run('svc', Date.now());
    f.workspace.useDeactivated(() => ['ada']);

    // A member reads it: ids, names and avatars, nothing else.
    const all = peopleDirectory.parse(await json<PeopleDirectory>(f.bob(PEOPLE_DIRECTORY_PATH)));
    expect(all.people).toEqual([
        { id: 'alice', name: 'Alice', avatar: null },
        { id: 'bob', name: 'Bob', avatar: null },
        { id: 'zoe', name: 'Zoë Acme', avatar: null },
    ]);
    expect(all.next).toBeNull();

    // A search, without regard to case or accents.
    const found = await json<PeopleDirectory>(f.bob(`${PEOPLE_DIRECTORY_PATH}?q=ZOE`));
    expect(found.people.map((p) => p.id)).toEqual(['zoe']);
    expect((await json<PeopleDirectory>(f.bob(`${PEOPLE_DIRECTORY_PATH}?q=acme`))).people.map((p) => p.id)).toEqual([
        'zoe',
    ]);

    // Paged: `next` is the next page's cursor.
    const first = await json<PeopleDirectory>(f.bob(`${PEOPLE_DIRECTORY_PATH}?limit=2`));
    expect(first.people.map((p) => p.id)).toEqual(['alice', 'bob']);
    const second = await json<PeopleDirectory>(f.bob(`${PEOPLE_DIRECTORY_PATH}?limit=2&cursor=${first.next}`));
    expect(second.people.map((p) => p.id)).toEqual(['zoe']);
    expect(second.next).toBeNull();
    expect((await f.bob(`${PEOPLE_DIRECTORY_PATH}?limit=0`)).status).toBe(400);
    expect((await f.bob(`${PEOPLE_DIRECTORY_PATH}?cursor=-1`)).status).toBe(400);

    // Conditional: the same directory answers 304.
    const tagged = await f.bob(PEOPLE_DIRECTORY_PATH);
    const etag = tagged.headers.get('etag')!;
    expect((await f.bob(PEOPLE_DIRECTORY_PATH, 'GET', undefined, { 'If-None-Match': etag })).status).toBe(304);

    // A socio's data token never reads it.
    expect((await f.computer(PEOPLE_DIRECTORY_PATH)).status).not.toBe(200);
});

it('looks people up by id, deactivated ones too, within its bound', async () => {
    const f = await fixture();
    f.workspace.useDeactivated(() => ['bob']);
    const answer = peopleLookup.parse(
        await json<PeopleLookup>(
            f.alice(PEOPLE_LOOKUP_PATH, 'POST', { schema: 1, ids: ['alice', 'bob', 'nobody', 'alice'] }),
        ),
    );
    expect(answer.users).toEqual({
        alice: { name: 'Alice', avatar: null, active: true },
        bob: { name: 'Bob', avatar: null, active: false },
    });
    const ids = Array.from({ length: VIEW_WRITE_LIMITS.lookupPeople + 1 }, (_, i) => `u${i}`);
    const refused = invalidWrite.parse(
        await json<InvalidWrite>(f.alice(PEOPLE_LOOKUP_PATH, 'POST', { schema: 1, ids }), 400),
    );
    expect(refused.problems[0]!.path).toBe('$.ids');
    expect((await f.alice(PEOPLE_LOOKUP_PATH, 'POST', { schema: 1, ids: [] })).status).toBe(400);
});

it('writes a person field only with an active person of the directory', async () => {
    const f = await fixture();
    f.workspace.useDeactivated(() => ['bob']);
    const edit = (from: unknown, to: unknown) =>
        f.alice(f.routes.row('1'), 'PATCH', { schema: 1, field: 'owner', from, to });
    expect((await json<InvalidWrite>(edit('alice', 'bob'), 400)).problems[0]!.path).toBe('$.to');
    expect((await json<InvalidWrite>(edit('alice', 'svc'), 400)).problems[0]!.path).toBe('$.to');
    f.workspace.useDeactivated(() => []);
    const written = rowWritten.parse(await json<RowWritten>(edit('alice', 'bob')));
    expect(written.users).toEqual({ bob: { name: 'Bob', avatar: null, active: true } });
});

it('uploads a file by its content, within the size limit, only for people who may write the dataset', async () => {
    const f = await fixture();
    const uploaded = datasetFileUploaded.parse(
        await json<DatasetFileUploaded>(f.alice.upload(f.routes.files, PNG, 'Acme logo.png'), 201),
    );
    expect(uploaded.file).toEqual({
        id: expect.any(String),
        name: 'Acme logo.png',
        size: PNG.length,
        type: 'image/png',
        thumb: false,
    });
    // Stored under the owner's dataset folder, by a path the server made.
    const record = f.platform.data.fileRecord('alice', uploaded.file.id)!;
    expect(record.path).toMatch(new RegExp(`^datasets/${f.dataset.id}/files/[0-9a-f-]{36}\\.png$`));
    // A name with a path in it is only a name.
    const traversal = await json<DatasetFileUploaded>(
        f.alice.upload(f.routes.files, PDF, '../../etc/"passwd".pdf'),
        201,
    );
    expect(traversal.file).toMatchObject({ name: 'passwd.pdf', type: 'application/pdf' });
    expect(f.platform.data.fileRecord('alice', traversal.file.id)!.path).toMatch(
        /^datasets\/[^/]+\/files\/[^/]+\.pdf$/,
    );

    // By content: SVG, HTML and bytes that only claim a type are refused.
    for (const bytes of [SVG, new TextEncoder().encode('<html></html>'), new Uint8Array()]) {
        const refused = await json<{ code: string }>(
            f.alice.upload(f.routes.files, bytes, 'pic.png', { 'X-File-Type': 'image/png' }),
            415,
        );
        expect(refused.code).toBe('unsupported_file');
    }
    // Over the data space's per-file limit.
    const big = new Uint8Array(MB + 1);
    big.set(PNG);
    const tooLarge = await json<{ code: string; params: { max: number } }>(
        f.alice.upload(f.routes.files, big, 'big.png'),
        413,
    );
    expect(tooLarge).toMatchObject({ code: 'file_too_large', params: { max: 1 } });
    // Only as a raw upload with its header.
    const plain = await f.alice(f.routes.files, 'POST', { bytes: 'x' });
    expect(plain.status).toBe(415);

    // Bob can't read the dataset: it doesn't exist for him. Shared, he reads but may not write it.
    expect((await f.bob.upload(f.routes.files, PNG, 'b.png')).status).toBe(404);
    await f.share();
    expect((await json<{ code: string }>(f.bob.upload(f.routes.files, PNG, 'b.png'), 403)).code).toBe('read_only');
    // A socio's data token reaches no upload or download.
    expect((await f.computer(f.routes.file(uploaded.file.id))).status).toBe(403);
});

it('records an upload in a unit of work of its own, whatever another request rolls back', async () => {
    const f = await fixture();
    const space = f.platform.data;
    const db = (space as unknown as { db: DatabaseSync }).db;
    // Another request opens a transaction on the same connection right
    // after the file is stored, and rolls it back a moment later.
    let other: Promise<string> | undefined;
    const put = space.putFile.bind(space);
    space.putFile = async (...args: Parameters<typeof put>) => {
        const stored = await put(...args);
        let opened!: () => void;
        const open = new Promise<void>((resolve) => (opened = resolve));
        other = sqliteData(db)
            .uow.run(
                async () => {
                    opened();
                    await new Promise((resolve) => setTimeout(resolve, 50));
                    throw new Error('rolled back');
                },
                { label: 'another request' },
            )
            .catch((error: unknown) => (error as Error).message);
        await open;
        return stored;
    };
    const uploaded = (await json<DatasetFileUploaded>(f.alice.upload(f.routes.files, PNG, 'held.png'), 201)).file;
    expect(await other).toBe('rolled back');
    expect((await f.alice(f.routes.file(uploaded.id))).status).toBe(200);
});

it('rechecks the dataset under its owner’s file lock: an upload paused across a transfer adds nothing', async () => {
    const f = await fixture();
    const space = f.platform.data;
    const db = (space as unknown as { db: DatabaseSync }).db;
    let send!: (bytes: Uint8Array) => void;
    const body = new Promise<Uint8Array>((resolve) => (send = resolve));
    // Alice's upload has passed its first checks and waits for its body.
    const uploading = space.uploadDatasetFile('alice', f.dataset.id, { fileName: 'late.png', body: () => body }).then(
        () => 'uploaded',
        (error: { status?: number }) => error.status,
    );
    await new Promise((resolve) => setTimeout(resolve, 10));
    // Meanwhile her data space moves to Bob.
    const handle = await space.prepareTransfer({ from: 'alice', to: 'bob', fromName: 'Alice', toName: 'Bob' });
    db.exec('BEGIN');
    try {
        handle.commit();
        db.exec('COMMIT');
    } catch (error) {
        db.exec('ROLLBACK');
        throw error;
    }
    await handle.finish();
    send(PNG);
    expect(await uploading).toBe(404);
    // Nothing was stored for either of them, nor added to the dataset.
    const stored = db
        .prepare("SELECT COUNT(*) AS n FROM data_files WHERE path LIKE 'datasets/%' AND deletedAt IS NULL")
        .get() as { n: number };
    expect(stored.n).toBe(0);
    expect((db.prepare('SELECT COUNT(*) AS n FROM data_dataset_files').get() as { n: number }).n).toBe(0);
});

it('counts uploads a minute per person', () => {
    const rate = new UploadRate();
    for (let i = 0; i < DATASET_UPLOADS_PER_MINUTE; i++) {
        expect(rate.take('alice', 1_000)).toBe(true);
    }
    expect(rate.take('alice', 1_000)).toBe(false);
    expect(rate.take('bob', 1_000)).toBe(true);
    expect(rate.take('alice', 61_001)).toBe(true);
});

it('takes in a file cell only files uploaded to that dataset, from a view and from a token', async () => {
    const f = await fixture();
    const mine = (await json<DatasetFileUploaded>(f.alice.upload(f.routes.files, PNG, 'logo.png'), 201)).file;
    // Another dataset's attachment, and a file of Alice's own.
    const other = await json<DatasetView>(f.alice('/data/datasets', 'POST', { name: 'Other' }), 201);
    const foreign = (
        await json<DatasetFileUploaded>(f.alice.upload(viewRoutes(other.id, 'x').files, PNG, 'other.png'), 201)
    ).file;
    await json(
        f.alice('/data/files', 'PUT', { path: 'notes/private.png', content: 'iVBORw0KGgo=', encoding: 'base64' }),
    );
    const own = f.platform.data.fileAt('alice', 'notes/private.png')!;

    const edit = (to: unknown) =>
        f.alice(f.routes.row('1'), 'PATCH', { schema: 1, field: 'attachment', from: null, to });
    for (const to of [foreign.id, [mine.id, foreign.id], own.id, 'f_unknown', [''], 7]) {
        expect((await json<InvalidWrite>(edit(to), 400)).problems[0]!.path, JSON.stringify(to)).toBe('$.to');
    }
    const written = rowWritten.parse(await json<RowWritten>(edit([mine.id])));
    expect(written.row.values.attachment).toBe(JSON.stringify([mine.id]));
    expect(written.files).toEqual({
        [mine.id]: { name: 'logo.png', size: PNG.length, type: 'image/png', thumb: false },
    });
    // A new row too.
    const created = await json<InvalidWrite>(
        f.alice(f.routes.rows, 'POST', { schema: 1, values: { id: 2, attachment: foreign.id } }),
        400,
    );
    expect(created.problems[0]!.path).toBe('$.values.attachment');

    // A token's insert and upsert, and a batch's, are held to the same rule.
    const refused = await json<{ code: string }>(
        f.computer('/data/datasets/scratch/tables/tasks/rows', 'POST', { rows: [{ id: 3, attachment: foreign.id }] }),
        400,
    );
    expect(refused.code).toBe('dataspace.file_not_in_dataset');
    const batch = await json<{ code: string }>(
        f.computer('/data/datasets/scratch/batch', 'POST', {
            statements: [{ op: 'upsert', table: 'tasks', key: ['id'], rows: [{ id: 1, attachment: [foreign.id] }] }],
        }),
        400,
    );
    expect(batch.code).toBe('dataspace.file_not_in_dataset');
    expect(
        (
            await json<{ status: string }>(
                f.computer('/data/datasets/scratch/tables/tasks/rows', 'POST', {
                    rows: [{ id: 4, attachment: mine.id }],
                }),
            )
        ).status,
    ).toBe('done');
});

it('serves an attachment only from its dataset, to people who may read it, never as something a browser runs', async () => {
    const f = await fixture();
    const png = (await json<DatasetFileUploaded>(f.alice.upload(f.routes.files, PNG, 'Café "logo".png'), 201)).file;
    const pdf = (await json<DatasetFileUploaded>(f.alice.upload(f.routes.files, PDF, 'brief.pdf'), 201)).file;

    const shown = await f.alice(f.routes.file(png.id));
    expect(shown.status).toBe(200);
    expect(new Uint8Array(await shown.arrayBuffer())).toEqual(PNG);
    expect(shown.headers.get('content-type')).toBe('image/png');
    expect(shown.headers.get('x-content-type-options')).toBe('nosniff');
    expect(shown.headers.get('content-security-policy')).toBe("default-src 'none'; sandbox");
    expect(shown.headers.get('content-disposition')).toBe(
        `inline; filename="Caf_ logo.png"; filename*=UTF-8''${encodeURIComponent('Café logo.png')}`,
    );
    const etag = shown.headers.get('etag')!;
    expect((await f.alice(f.routes.file(png.id), 'GET', undefined, { 'If-None-Match': etag })).status).toBe(304);
    const downloaded = await f.alice(f.routes.file(png.id, { download: true }));
    expect(downloaded.headers.get('content-disposition')).toMatch(/^attachment;/);
    const brief = await f.alice(f.routes.file(pdf.id));
    expect(brief.headers.get('content-type')).toBe('application/pdf');
    expect(brief.headers.get('content-disposition')).toMatch(/^attachment; filename="brief.pdf"/);

    // Another dataset's file, or one of Alice's own, isn't served through this one, even when a row names it.
    const other = await json<DatasetView>(f.alice('/data/datasets', 'POST', { name: 'Other' }), 201);
    const foreign = (
        await json<DatasetFileUploaded>(f.alice.upload(viewRoutes(other.id, 'x').files, PNG, 'other.png'), 201)
    ).file;
    // Planted with raw SQL, which the write check doesn't read.
    await json(
        f.computer('/data/datasets/scratch/batch', 'POST', {
            statements: [{ sql: 'UPDATE tasks SET attachment = ? WHERE id = 1', params: [foreign.id] }],
        }),
    );
    expect((await f.alice(f.routes.file(foreign.id))).status).toBe(404);
    expect((await f.alice(viewRoutes(other.id, 'x').file(foreign.id))).status).toBe(200);
    const page = viewRowsPage.parse(
        await json<ViewRowsPage>(f.alice(f.routes.rowsPage('default'), 'POST', { schema: 1 })),
    );
    expect(page.rows[0]!.values.attachment).toBe(foreign.id);
    expect(page.files).toEqual({});

    // Bob reads it only once it is shared with his Space.
    expect((await f.bob(f.routes.file(png.id))).status).toBe(404);
    await f.share();
    expect((await f.bob(f.routes.file(png.id))).status).toBe(200);
    // A deleted file is gone from the dataset too.
    const path = f.platform.data.fileRecord('alice', png.id)!.path;
    await json(f.alice(`/data/files?path=${encodeURIComponent(path)}`, 'DELETE'));
    expect((await f.bob(f.routes.file(png.id))).status).toBe(404);
});

it('names in a query’s answer whom the views name: a service account by neither', async () => {
    const f = await fixture();
    f.workspace.recordUser({ id: 'svc', name: 'Acme importer', role: 'member' });
    f.workspace.db.prepare('INSERT INTO service_accounts (userId, createdAt) VALUES (?, ?)').run('svc', Date.now());
    const rows = [{ id: 2, title: 'Import the orders', owner: 'svc' }];
    expect((await f.computer('/data/datasets/scratch/tables/tasks/rows', 'POST', { rows })).status).toBe(200);
    const spec = {
        source: { dataset: f.dataset.id, table: 'tasks' },
        groupBy: [{ field: 'owner' }],
        measures: [{ name: 'n', op: 'count' }],
    };
    const answer = await json<SpecResult>(f.alice('/data/specs/run', 'POST', { spec }));
    expect(answer.rows.map(({ values }) => values.owner).toSorted()).toEqual(['alice', 'svc']);
    expect(answer.users).toEqual({ alice: { name: 'Alice' } });
    // Who can't read the dataset gets no answer, so no name either.
    expect((await f.bob('/data/specs/run', 'POST', { spec })).status).toBe(404);
});
