import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { DrizzleQueryError } from 'drizzle-orm/errors';
import { Hono } from 'hono';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { MutexTimeoutError } from '@socio/data/mutex';
import { isBusyFailure, sqliteFailureOf, statementShapeOf } from '@socio/data/sqlite-errors';
import { stopLockWaits } from '@socio/data/sqlite-pragmas';
import { WriteLockBusyError } from '@socio/data/uow';
import type { AppEnv } from '@socio/foundation/http/app-env';

import { describeFailedRequest, mountErrorAnswer, ownFramesOf } from '../src/server/composition/http/edge.js';

import { cleanup, world } from './helpers/plugin-world.js';

/*
 * ING production, 2026-12-21: the Factory plugin's data API reads and
 * writes answered 500 about once a second, logged only as "API request
 * failed: DrizzleQueryError". The failing statement was the data audit's
 * row, a bare INSERT on the shared connection, which has no busy timeout
 * once it serves (`stopLockWaits`): it failed at once with SQLITE_BUSY
 * while Litestream's checkpoint held the write lock, after the read (or
 * the write) itself had succeeded.
 */

afterEach(async () => {
    vi.restoreAllMocks();
    for (const fn of cleanup.splice(0).reverse()) {
        await fn();
    }
});

/** What `node:sqlite` throws for a busy statement. */
const sqliteBusy = (errcode = 5) =>
    Object.assign(new Error('database is locked'), { code: 'ERR_SQLITE_ERROR', errcode, errstr: 'database is locked' });

/** What Drizzle wraps it in: its message carries the statement and its values. */
const drizzleError = (cause: Error) =>
    Object.assign(
        new Error(
            `Failed query: insert into "data_audit" ("id", "detail") values (?, ?)\nparams: ada-secret,SELECT 1`,
            {
                cause,
            },
        ),
        {
            name: 'DrizzleQueryError',
            query: 'insert into "data_audit" ("id", "detail") values (?, ?)',
            params: ['ada-secret', 'SELECT 1'],
        },
    );

describe('SQLite failures down a cause chain', () => {
    it('names the result code, extended ones included, and finds it under a wrapper', () => {
        expect(sqliteFailureOf(drizzleError(sqliteBusy()))).toEqual({ errcode: 5, name: 'SQLITE_BUSY' });
        expect(sqliteFailureOf(sqliteBusy(517))).toEqual({ errcode: 517, name: 'SQLITE_BUSY_SNAPSHOT' });
        expect(sqliteFailureOf(sqliteBusy(2067))).toEqual({ errcode: 2067, name: 'SQLITE_CONSTRAINT' });
        expect(sqliteFailureOf(new Error('plain'))).toBeUndefined();
        expect(isBusyFailure(drizzleError(sqliteBusy(517)))).toBe(true);
        expect(isBusyFailure(drizzleError(sqliteBusy(19)))).toBe(false);
        expect(statementShapeOf(drizzleError(sqliteBusy()))).toBe('insert data_audit');
    });

    it('stops on a cause chain that loops', () => {
        const a = new Error('a') as Error & { cause?: unknown };
        const b = new Error('b', { cause: a });
        a.cause = b;
        expect(sqliteFailureOf(a)).toBeUndefined();
    });
});

describe('the last-resort answer’s log line', () => {
    it('names the method, the route pattern and the SQLite code, never the URL, message or values', async () => {
        const lines: string[] = [];
        vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
            lines.push(args.map(String).join(' '));
        });
        const app = new Hono<AppEnv>();
        mountErrorAnswer(app);
        app.post('/api/data/datasets/:id/query', () => {
            throw drizzleError(sqliteBusy());
        });
        const response = await app.request('/api/data/datasets/ada-private/query?token=ada-secret', {
            method: 'POST',
        });
        expect(response.status).toBe(500);
        expect(lines).toHaveLength(1);
        expect(lines[0]).toMatch(
            /^API request failed: POST \/api\/data\/datasets\/:id\/query: DrizzleQueryError < Error \[ERR_SQLITE_ERROR\]: SQLITE_BUSY \(5\): statement: insert data_audit: at tests\/data-busy\.test\.ts:\d+/,
        );
        expect(lines.join('\n')).not.toMatch(/ada-private|ada-secret|SELECT 1|values|database is locked/);
    });

    it('logs an error with no SQLite in it by its name, its code and where it was thrown', () => {
        expect(describeFailedRequest('GET', '/api/x/:id', new TypeError('ada'))).toMatch(
            /^GET \/api\/x\/:id: TypeError: at tests\/data-busy\.test\.ts:\d+$/,
        );
        const reset = Object.assign(new Error('ada@example.com'), { code: 'ECONNRESET' });
        expect(describeFailedRequest('GET', '', new Error('ada', { cause: reset }))).toMatch(
            /^GET \(no route\): Error < Error \[ECONNRESET\]: at tests\/data-busy\.test\.ts:\d+$/,
        );
        expect(describeFailedRequest('GET', '', 'thrown')).toBe('GET (no route): string');
    });

    it('keeps only Socio’s own frames, shortened, never the stack’s message line', () => {
        const error = new Error('token=ada-secret');
        error.stack = [
            'Error: token=ada-secret',
            '    at dispatch (file:///app/node_modules/.pnpm/hono@4/node_modules/hono/dist/compose.js:22:23)',
            '    at node:internal/process/task_queues:105:5',
            '    at proxy (/app/dist/server/server/composition/http/apps.js:25:11)',
            '    at async /app/node_modules/@socio/data/dist/uow.js:72:9',
            '    at mount (/app/dist/server/server/web/mount.js:118:3)',
        ].join('\n');
        expect(ownFramesOf(error, '/app')).toEqual([
            'dist/server/server/composition/http/apps.js:25',
            '@socio/data/dist/uow.js:72',
        ]);
        expect(ownFramesOf(error, '/elsewhere')).toEqual([]);
    });

    it('never reads a multiline message as frames', () => {
        const root = process.cwd();
        const error = new DrizzleQueryError(
            'select * from "people" where "note" = ?',
            [`ada\n    at ${root}/private-value.ts:123:4`],
            sqliteBusy(),
        );
        const line = describeFailedRequest('GET', '/api/x', error);
        expect(line).not.toMatch(/private-value|ada/);
        expect(line).toMatch(/: at tests\/data-busy\.test\.ts:\d+/);
        const changed = new Error('first');
        changed.message = `later\n    at ${root}/private-value.ts:1:1`;
        changed.stack = `Error: first\n    at ${root}/private-value.ts:1:1\n    at ${root}/tests/x.ts:2:3`;
        expect(ownFramesOf(changed)).toEqual([]);
    });

    it('names an endpoint that threw by its own pattern, with no fallback after it', async () => {
        const lines: string[] = [];
        vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
            lines.push(args.map(String).join(' '));
        });
        const app = new Hono<AppEnv>();
        mountErrorAnswer(app);
        app.use('*', (_c, next) => next());
        app.get('/api/issues/:id', () => {
            throw new TypeError('ada');
        });
        // As production orders it (`mountWeb`): the fallbacks after every API route.
        app.all('/api/*', (c) => c.text('not found', 404));
        app.use('*', (_c, next) => next());
        app.all('*', (c) => c.text('page'));
        expect((await app.request('/api/issues/ada-private')).status).toBe(500);
        expect(lines[0]).toMatch(/^API request failed: GET \/api\/issues\/:id: TypeError: at /);
    });

    it('names the middleware a plain Error came from and the route it was for, not its message or the request', async () => {
        const lines: string[] = [];
        vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
            lines.push(args.map(String).join(' '));
        });
        const app = new Hono<AppEnv>();
        mountErrorAnswer(app);
        app.use('*', () => {
            throw new Error('lost ada@example.com');
        });
        app.get('/api/issues/:id', (c) => c.text('ok'));
        // As production orders it (`mountWeb`): the fallbacks after every API route.
        app.all('/api/*', (c) => c.text('not found', 404));
        app.use('*', (_c, next) => next());
        app.all('*', (c) => c.text('page'));
        const response = await app.request('/api/issues/ada-private?token=ada-secret', {
            headers: { cookie: 'session=ada-cookie' },
        });
        expect(response.status).toBe(500);
        expect(lines).toHaveLength(1);
        expect(lines[0]).toMatch(
            /^API request failed: GET \/\* \(for \/api\/issues\/:id\): Error: at tests\/data-busy\.test\.ts:\d+( < tests\/data-busy\.test\.ts:\d+)?$/,
        );
        expect(lines[0]).not.toMatch(/ada|lost|cookie|token/);
    });
    it('names the route a middleware failed for when that route is a sub-app’s with its own error answer', async () => {
        const lines: string[] = [];
        vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
            lines.push(args.map(String).join(' '));
        });
        const app = new Hono<AppEnv>();
        mountErrorAnswer(app);
        app.use('/api/*', (_c, _next) => {
            throw new Error('ada');
        });
        const issues = new Hono<AppEnv>();
        issues.onError((_error, c) => c.text('sub', 500));
        issues.get('/issues/:id', (c) => c.text('ok'));
        app.route('/api', issues);
        app.all('/api/*', (c) => c.text('not found', 404));
        app.all('*', (c) => c.text('page'));
        expect((await app.request('/api/issues/ada-private')).status).toBe(500);
        expect(lines[0]).toMatch(/^API request failed: GET \/api\/\* \(for \/api\/issues\/:id\): Error: at /);
    });
    it('names an any-method endpoint a middleware failed for, and one that threw by itself alone', async () => {
        const lines: string[] = [];
        vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
            lines.push(args.map(String).join(' '));
        });
        const app = new Hono<AppEnv>();
        mountErrorAnswer(app);
        app.use('/api/proxy/a/*', (_c, _next) => {
            throw new Error('ada');
        });
        app.all('/api/proxy/*', (c) => {
            if (c.req.path.startsWith('/api/proxy/b/')) {
                throw new Error('ada');
            }
            return c.text('ok');
        });
        app.all('/api/*', (c) => c.text('not found', 404));
        app.all('*', (c) => c.text('page'));
        expect((await app.request('/api/proxy/a/ada-private')).status).toBe(500);
        expect((await app.request('/api/proxy/b/ada-private')).status).toBe(500);
        expect(lines[0]).toMatch(/^API request failed: GET \/api\/proxy\/a\/\* \(for \/api\/proxy\/\*\): Error: at /);
        expect(lines[1]).toMatch(/^API request failed: GET \/api\/proxy\/\*: Error: at /);
    });
});

describe('a read that meets a locked database at the last-resort answer', () => {
    const quiet = () => {
        const warned: string[] = [];
        vi.spyOn(console, 'warn').mockImplementation((...args: unknown[]) => {
            warned.push(args.map(String).join(' '));
        });
        const failed = vi.spyOn(console, 'error').mockImplementation(() => {});
        return { warned, failed };
    };
    const appThrowing = (error: unknown) => {
        const app = new Hono<AppEnv>();
        mountErrorAnswer(app);
        app.use('*', () => {
            throw error;
        });
        app.post('/api/x', (c) => c.text('ok'));
        app.get('/api/x', (c) => c.text('ok'));
        return app;
    };

    it('answers 503 with Retry-After for SQLITE_BUSY, SQLITE_LOCKED and Socio’s lock waits, logged as a warning', async () => {
        const { warned, failed } = quiet();
        for (const error of [
            drizzleError(sqliteBusy()),
            sqliteBusy(6),
            sqliteBusy(517),
            new WriteLockBusyError('boot', 0),
            new Error('wrapped', { cause: new MutexTimeoutError('read', 'migrate', 15_000) }),
        ]) {
            const response = await appThrowing(error).request('/api/x');
            expect(response.status).toBe(503);
            expect(response.headers.get('retry-after')).toBe('1');
            expect(await response.json()).toMatchObject({ code: 'http.database_busy' });
        }
        expect(warned).toHaveLength(5);
        expect(warned[0]).toMatch(/^API request deferred, database busy: GET \/\* \(for \/api\/x\): /);
        expect(failed).not.toHaveBeenCalled();
    });

    it('stays a 500 for a write, and for an error that is not a lock', async () => {
        quiet();
        const write = await appThrowing(drizzleError(sqliteBusy())).request('/api/x', { method: 'POST' });
        expect(write.status).toBe(500);
        expect(write.headers.get('retry-after')).toBeNull();
        const other = await appThrowing(sqliteBusy(19)).request('/api/x');
        expect(other.status).toBe(500);
    });
});

/** A plugin world on a file, served as production serves it, and a table to read. */
async function servedWorld() {
    const dir = mkdtempSync(join(tmpdir(), 'data-busy-'));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const path = join(dir, 'app.sqlite');
    const f = await world({ statementsPerMinute: 1_000, pluginStatementsPerMinute: 1_000 }, [], {}, path);
    const { api } = await f.datasync();
    const made = await api('/data/datasets/marts/tables', 'POST', {
        table: 'daily',
        columns: [
            { name: 'day', type: 'TEXT', primaryKey: true },
            { name: 'total', type: 'INTEGER' },
        ],
    });
    expect(made.status).toBe(200);
    stopLockWaits(f.workspace.db);
    return { f, api, path };
}

/**
 * Another connection holding the app database's write lock as Litestream's
 * passive checkpoint does (`BEGIN` and an insert into its lock table, held
 * across its sync and checkpoint, then rolled back).
 */
function litestreamBarrier(path: string) {
    const other = new DatabaseSync(path);
    other.exec('PRAGMA busy_timeout=0');
    other.exec('CREATE TABLE IF NOT EXISTS _litestream_lock (id INTEGER)');
    other.exec('BEGIN');
    other.exec('INSERT INTO _litestream_lock (id) VALUES (1)');
    return {
        release: () => {
            other.exec('ROLLBACK');
            other.close();
        },
    };
}

const auditCount = (db: DatabaseSync, action: string) =>
    (db.prepare('SELECT count(*) AS n FROM data_audit WHERE action=?').get(action) as { n: number }).n;

describe('the data API while another process holds the write lock', () => {
    it('reads and writes, and their audit rows land once the lock is free', async () => {
        const { f, api, path } = await servedWorld();
        const lines: string[] = [];
        vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
            lines.push(args.map(String).join(' '));
        });
        const before = { query: auditCount(f.workspace.db, 'query'), batch: auditCount(f.workspace.db, 'read_batch') };
        const lock = litestreamBarrier(path);
        let released = false;
        try {
            const query = await api('/data/datasets/marts/query', 'POST', { sql: 'SELECT count(*) FROM daily' });
            expect(query.status).toBe(200);
            const read = await api('/data/datasets/marts/read-batch', 'POST', { statements: [{ sql: 'SELECT 1' }] });
            expect(read.status).toBe(200);
            const write = await api('/data/datasets/marts/batch', 'POST', {
                statements: [{ sql: "INSERT INTO daily(day, total) VALUES ('2026-12-21', 1)" }],
            });
            expect(write.status).toBe(200);
            // Queued, not lost: nothing is in the audit while the lock is held.
            expect(auditCount(f.workspace.db, 'query')).toBe(before.query);
            lock.release();
            released = true;
            await vi.waitFor(
                () => {
                    expect(auditCount(f.workspace.db, 'query')).toBe(before.query + 1);
                    expect(auditCount(f.workspace.db, 'read_batch')).toBe(before.batch + 1);
                },
                { timeout: 5_000, interval: 20 },
            );
        } finally {
            if (!released) {
                lock.release();
            }
        }
        // The row was written once: the write was not tried again.
        const rows = await api('/data/datasets/marts/query', 'POST', { sql: 'SELECT count(*) AS n FROM daily' });
        expect(rows.body.rows).toEqual([[1]]);
        expect(lines.filter((line) => line.startsWith('API request failed'))).toEqual([]);
    });
});

describe('a busy statement on the data API', () => {
    it('is tried again for a read, which then answers', async () => {
        const { f, api } = await servedWorld();
        const real = f.platform.data.query.bind(f.platform.data);
        let calls = 0;
        vi.spyOn(f.platform.data, 'query').mockImplementation(async (...args) => {
            calls += 1;
            if (calls <= 2) {
                throw drizzleError(sqliteBusy(517));
            }
            return real(...args);
        });
        const query = await api('/data/datasets/marts/query', 'POST', { sql: 'SELECT count(*) FROM daily' });
        expect(query.status).toBe(200);
        expect(calls).toBe(3);
    });

    it('answers 503 database_busy with Retry-After once a read’s tries run out', async () => {
        const { f, withToken, token } = await servedWorldWithRaw();
        let calls = 0;
        vi.spyOn(f.platform.data, 'readBatch').mockImplementation(async () => {
            calls += 1;
            throw drizzleError(sqliteBusy());
        });
        const started = performance.now();
        const response = await withToken(token)('/data/datasets/marts/read-batch', 'POST', {
            statements: [{ sql: 'SELECT 1' }],
        });
        expect(response.status).toBe(503);
        expect(response.body).toMatchObject({ code: 'dataspace.database_busy' });
        expect(response.retryAfter).toBe('1');
        // The first try and four more, within about half a second.
        expect(calls).toBe(5);
        expect(performance.now() - started).toBeLessThan(2_000);
    });

    it('is not tried again for a write: a raw busy error stays a 500', async () => {
        const { f, api } = await servedWorld();
        vi.spyOn(console, 'error').mockImplementation(() => {});
        let calls = 0;
        vi.spyOn(f.platform.data, 'batch').mockImplementation(async () => {
            calls += 1;
            throw drizzleError(sqliteBusy());
        });
        const write = await api('/data/datasets/marts/batch', 'POST', {
            statements: [{ sql: "INSERT INTO daily(day, total) VALUES ('2026-12-21', 1)" }],
        });
        expect(write.status).toBe(500);
        expect(calls).toBe(1);
    });

    it('is not tried again or answered 503 for a write that waited for the lock either', async () => {
        // Part of a write may have taken effect before the step that waited
        // (a file's bytes, a delete before its cleanup), so it is no retry signal.
        const { f, api } = await servedWorld();
        vi.spyOn(console, 'error').mockImplementation(() => {});
        let calls = 0;
        vi.spyOn(f.platform.data, 'batch').mockImplementation(async () => {
            calls += 1;
            throw new WriteLockBusyError('data batch', 10_000);
        });
        const write = await api('/data/datasets/marts/batch', 'POST', {
            statements: [{ sql: "INSERT INTO daily(day, total) VALUES ('2026-12-21', 1)" }],
        });
        expect(write.status).toBe(500);
        expect(calls).toBe(1);
    });

    it('charges a retried read against the budget once', async () => {
        // A budget of 2: the table made above is one, the query the other.
        const dir = mkdtempSync(join(tmpdir(), 'data-busy-'));
        cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
        const f = await world(
            { statementsPerMinute: 1_000, pluginStatementsPerMinute: 2 },
            [],
            {},
            join(dir, 'app.sqlite'),
        );
        const { api } = await f.datasync();
        const made = await api('/data/datasets/marts/tables', 'POST', {
            table: 'daily',
            columns: [{ name: 'day', type: 'TEXT', primaryKey: true }],
        });
        expect(made.status).toBe(200);
        // Busy below the budget's charge (the dataset's lookup, after it), twice.
        const space = f.platform.data as unknown as { resolve: (...args: unknown[]) => unknown };
        const real = space.resolve.bind(space);
        let busy = 2;
        vi.spyOn(space, 'resolve').mockImplementation((...args: unknown[]) => {
            if (busy > 0) {
                busy -= 1;
                throw drizzleError(sqliteBusy());
            }
            return real(...args);
        });
        const query = await api('/data/datasets/marts/query', 'POST', { sql: 'SELECT count(*) FROM daily' });
        expect(query.status).toBe(200);
        expect(busy).toBe(0);
        // The budget is spent: the next operation is refused.
        const next = await api('/data/datasets/marts/query', 'POST', { sql: 'SELECT count(*) FROM daily' });
        expect(next.status).toBe(429);
    });
});

/** `servedWorld`, with a caller that also reads the answer's Retry-After. */
async function servedWorldWithRaw() {
    const { f, path } = await servedWorld();
    const issued = await f.exchange(f.delivered('datasync'), f.proof('datasync'));
    const token = issued.body.token;
    const withToken = (bearer: string) => async (route: string, method: string, body: unknown) => {
        const response = await f.http.request(`http://company-brain-app:4310/api${route}`, {
            method,
            headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' },
            body: JSON.stringify(body),
        });
        return {
            status: response.status,
            retryAfter: response.headers.get('retry-after'),
            body: (await response.json()) as Record<string, unknown>,
        };
    };
    return { f, path, token, withToken };
}
