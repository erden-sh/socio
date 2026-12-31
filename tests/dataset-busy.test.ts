import { DatabaseSync } from 'node:sqlite';

import { Hono } from 'hono';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { AppEnv, DataTokenScope } from '@socio/foundation/http/app-env';
import type { DatasetView } from '@socio/shared/data-types';
import { rowKey } from '@socio/shared/dataset-views/schema';
import type { CreatedDataApiToken } from '@socio/shared/dataspace/api-tokens';
import type { CreatedIntakeToken } from '@socio/shared/dataspace/intake-tokens';

import type { DatasetEngine } from '../src/server/dataspace/engine.js';
import { dataTools } from '../src/server/dataspace/tools.js';
import { jobCheckpointRoutes } from '../src/server/schedules/checkpoint-routes.js';

import { cleanup, world } from './helpers/plugin-world.js';
import { moved } from './support/move-tables.js';

/*
 * A dataset's file held by another connection (analytics-85): what each
 * writer is told once its wait is over. The locks are real; only the wait of
 * the server's own thread is shortened, 2 s to 50 ms.
 */

/** Runs once, right after the next commit to this file. */
let afterCommit: { path: string; run: () => void } | undefined;

beforeEach(() => {
    afterCommit = undefined;
    const exec = DatabaseSync.prototype.exec;
    vi.spyOn(DatabaseSync.prototype, 'exec').mockImplementation(function (this: DatabaseSync, sql: string) {
        exec.call(this, sql.replace('busy_timeout=2000', 'busy_timeout=50'));
        if (sql === 'COMMIT' && afterCommit && this.location() === afterCommit.path) {
            const { run } = afterCommit;
            afterCommit = undefined;
            run();
        }
    });
});
afterEach(async () => {
    vi.restoreAllMocks();
    for (const fn of cleanup.splice(0).reverse()) {
        await fn();
    }
});

const BUSY = {
    error: 'This data is in use right now, so that didn’t go through. Try again in a moment.',
    code: 'dataspace.dataset_busy',
};
const COLUMNS = [
    { name: 'id', type: 'TEXT', primaryKey: true },
    { name: 'note', type: 'TEXT', unique: true },
];

/** Holds the file as a long read does (its shared lock), or whole, as a commit does; ends it. */
function hold(path: string, how: 'read' | 'whole' = 'read') {
    const db = new DatabaseSync(path);
    db.exec(how === 'read' ? 'BEGIN' : 'BEGIN EXCLUSIVE');
    db.prepare('SELECT count(*) FROM sqlite_master').get();
    return () => {
        db.exec('ROLLBACK');
        db.close();
    };
}

async function setup() {
    const f = await world({}, [], { 'dataset-views': true });
    const alice = await f.as('alice');
    const made = await alice('/data/api-tokens', 'POST', {
        name: 'Setup',
        scopes: ['data:read', 'data:write', 'data:admin'],
    });
    const script = f.withToken((made.body as unknown as CreatedDataApiToken).token);
    const id = String((await script('/data/datasets', 'POST', { name: 'Orders' })).body.id);
    await script(`/data/datasets/${id}/tables`, 'POST', { table: 'orders', columns: COLUMNS });
    const rows = `/data/datasets/${id}/tables/orders/rows`;
    expect((await script(rows, 'POST', { rows: [{ id: 'a', note: 'first' }] })).status).toBe(200);
    const { data } = f.platform;
    const [dataset] = ((await alice('/data/datasets')).body as unknown as DatasetView[]).filter((d) => d.id === id);
    const path = data.datasetPath({ id, ownerUserId: dataset!.ownerUserId });
    const saved = () => {
        const db = new DatabaseSync(path, { readOnly: true });
        const all = db
            .prepare('SELECT id, note FROM orders ORDER BY id')
            .all()
            .map((row) => ({ ...row }));
        db.close();
        return all;
    };
    return { f, alice, script, id, rows, path, saved, data };
}

it('tells a person, a script and an intake token that the data is in use, and takes the same request after', async () => {
    const { f, alice, script, id, rows, path, saved } = await setup();
    const token = (await alice('/data/intake-tokens', 'POST', { name: 'Form', datasetId: id, table: 'orders' }))
        .body as unknown as CreatedIntakeToken;
    const form = f.withToken(token.token);
    const sends = {
        person: () =>
            alice(`${rows}/${encodeURIComponent(rowKey('a'))}`, 'PATCH', {
                schema: 1,
                field: 'note',
                from: 'first',
                to: 'new',
            }),
        script: () => script(rows, 'POST', { rows: [{ id: 'b', note: 'by a script' }] }),
        batch: () =>
            script(`/data/datasets/${id}/batch`, 'POST', {
                statements: [{ op: 'insert', table: 'orders', rows: [{ id: 'c', note: 'in a batch' }] }],
            }),
        form: () => form(rows, 'POST', { rows: [{ id: 'd', note: 'by a form' }], key: ['id'] }),
    };
    const requests = vi.spyOn(f.http, 'request');
    const release = hold(path);
    for (const [who, send] of Object.entries(sends)) {
        const answer = await send();
        expect({ who, status: answer.status, body: answer.body }).toEqual({ who, status: 503, body: BUSY });
        expect((await requests.mock.results.at(-1)!.value).headers.get('retry-after'), who).toBe('2');
    }
    release();
    expect(saved()).toEqual([{ id: 'a', note: 'first' }]);
    for (const [who, send] of Object.entries(sends)) {
        expect((await send()).status, who).toBe(200);
    }
    expect(saved()).toEqual([
        { id: 'a', note: 'new' },
        { id: 'b', note: 'by a script' },
        { id: 'c', note: 'in a batch' },
        { id: 'd', note: 'by a form' },
    ]);
    // The table's own rule is another matter: the same request fails again.
    const clash = await script(rows, 'POST', { rows: [{ id: 'e', note: 'new' }] });
    expect(clash).toMatchObject({ status: 400, body: { code: 'dataspace.database_error' } });
});

it('never says so of a change that is saved, when the file is taken right after its commit', async () => {
    const { f, alice, script, id, rows, path, saved } = await setup();
    const token = (await alice('/data/intake-tokens', 'POST', { name: 'Form', datasetId: id, table: 'orders' }))
        .body as unknown as CreatedIntakeToken;
    const form = f.withToken(token.token);
    const sends = {
        cell: () =>
            alice(`${rows}/${encodeURIComponent(rowKey('a'))}`, 'PATCH', {
                schema: 1,
                field: 'note',
                from: 'first',
                to: 'new',
            }),
        script: () => script(rows, 'POST', { rows: [{ id: 'b', note: 'by a script' }] }),
        form: () => form(rows, 'POST', { rows: [{ id: 'd', note: 'by a form' }], key: ['id'] }),
        table: () => script(`/data/datasets/${id}/tables`, 'POST', { table: 'more', columns: COLUMNS }),
    };
    for (const [who, send] of Object.entries(sends)) {
        let release: (() => void) | undefined;
        afterCommit = { path, run: () => (release = hold(path, 'whole')) };
        const { status } = await send();
        expect({ who, status, held: !!release }).toEqual({ who, status: 200, held: true });
        release!();
    }
    expect(saved().map((row) => row.id)).toEqual(['a', 'b', 'd']);
    // The table it couldn't count is counted by the next write.
    await script(rows, 'POST', { rows: [{ id: 'e', note: 'later' }] });
    const listed = (await alice('/data/datasets')).body as unknown as DatasetView[];
    expect(listed.find((d) => d.id === id)).toMatchObject({ tableCount: 2 });
});

it('leaves no copy behind when tables can’t leave a busy dataset', async () => {
    const { data } = await setup();
    // A person's own dataset, with a table in it.
    const id = data.createDataset('alice', { name: 'Mine' }).id;
    const path = data.datasetPath({ id, ownerUserId: 'alice' });
    const file = () => new DatabaseSync(path);
    const setUp = file();
    setUp.exec('CREATE TABLE orders (id TEXT PRIMARY KEY)');
    setUp.close();
    const tables = () => {
        const db = file();
        const found = db.prepare("SELECT name FROM sqlite_master WHERE name='orders'").all().length;
        db.close();
        return found;
    };
    const names = () => data.datasetsFor('alice').map((d) => d.name);
    const before = names();
    const release = hold(path, 'whole');
    const move = () => moved(data.moveToNewDataset('alice', id, { name: 'Moved', tables: ['orders'] }));
    await expect(move()).rejects.toThrow(BUSY.error);
    release();
    expect(names()).toEqual(before);
    expect(tables()).toBe(1);
    // Somebody who only reads keeps no move from being made: the tables leave once they are done.
    const done = hold(path);
    setTimeout(done, 1_500);
    expect((await move()).name).toBe('Moved');
    expect(tables()).toBe(0);
});

it('tells a socio, and a job that marks an item done', async () => {
    const { f, data } = await setup();
    const dot = f.workspace.dots()[0]!;
    const table = { table: 'orders', columns: COLUMNS };
    const socio = { kind: 'dot' as const, userId: 'alice', dotId: dot.id };
    await data.write(socio, undefined, { op: 'create_table', input: table } as Parameters<typeof data.write>[2]);
    const release = hold(data.datasetPath(data.sharedDatasetFor('alice', dot.id)!));
    const turn = { userId: 'alice', dot, threadId: undefined, check: () => {} } as unknown as Parameters<
        typeof dataTools
    >[1];
    const insert = dataTools(data, turn).find(({ name }) => name === 'data_insert')!;
    const told = await insert.execute!({ table: 'orders', rows: [{ id: 'a' }] });
    expect(told).toEqual({ error: BUSY.error, code: 'http_503' });

    const write = { op: 'upsert' as const, table: 'orders', rows: [{ id: 'a' }], key: ['id'] };
    const app = new Hono<AppEnv>();
    app.use(async (c, next) => {
        c.set('dataToken', { purpose: 'job' } as DataTokenScope);
        await next();
    });
    app.route(
        '/',
        jobCheckpointRoutes({
            longRuns: { done: () => data.write(socio, undefined, write) },
        } as unknown as Parameters<typeof jobCheckpointRoutes>[0]),
    );
    const done = () => app.request('/done', { method: 'POST', body: JSON.stringify({ key: 'a' }) });
    const answer = await done();
    expect([answer.status, answer.headers.get('retry-after'), await answer.json()]).toEqual([503, '2', BUSY]);
    release();
    expect((await done()).status).toBe(200);
});

it('says the same from the query process, for a batch, a query and a read batch', async () => {
    const { data, path, saved } = await setup();
    const { engine } = data as unknown as { engine: DatasetEngine };
    const caps = { maxRows: 10, maxBytes: 10_000, timeoutMs: 20_000 };
    const batch = engine.batch(path, [[{ sql: "INSERT INTO orders (id) VALUES ('z')", params: [] }]], 2 ** 30, {
        writer: 'alice',
        allowDelete: false,
        timeoutMs: 20_000,
    });
    // Its own first step is over by now: the process it runs in finds the file held.
    const release = hold(path, 'whole');
    const answers = await Promise.allSettled([
        batch,
        engine.query(path, 'SELECT * FROM orders', [], caps),
        engine.readBatch(path, [{ sql: 'SELECT * FROM orders' }], {
            ...caps,
            maxTotalBytes: 10_000,
            totalTimeoutMs: 20_000,
        }),
    ]);
    release();
    for (const answer of answers) {
        expect(answer).toMatchObject({
            status: 'rejected',
            reason: { status: 503, code: BUSY.code, message: BUSY.error },
        });
    }
    expect(saved()).toHaveLength(1);
});
