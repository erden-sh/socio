import { type ChildProcess, spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { blockedDuring, resetBlocking } from '@socio/data/blocking';
import { MutexTimeoutError } from '@socio/data/mutex';
import { openDatabase, sqliteData, transaction, transactionSync, writeSoon } from '@socio/data/open';
import { RuntimeSession } from '@socio/data/runtime-ownership';
import { stopLockWaits } from '@socio/data/sqlite-pragmas';
import { SqliteUnitOfWork, WriteLockBusyError } from '@socio/data/uow';

import { SqliteLaunchCodes } from '../src/server/apps/infra/launch-codes.js';
import { issueForOwner } from '../src/server/apps/owner-token.js';
import { DataTokens } from '../src/server/dataspace/tokens.js';
import { LeaderLease } from '../src/server/runtime/background.js';

import { testDatabaseFile } from './helpers/test-database.js';

/*
 * The CBN upgrade's 3.7 s stall (memos/reports): a write on the main thread
 * waited for another process's write lock with the connection's 5 s busy
 * timeout, and the whole process froze meanwhile. Here another process
 * holds the write lock while this one writes, and the event loop's lag is
 * measured: the waits happen off the thread, so it stays small, and every
 * write lands once the lock is free.
 */

/** The most the event loop may lag while another process holds the lock. */
const MAX_LAG_MS = 100;
/** How long the other process holds the write lock. */
const HOLD_MS = 1_500;

let dir: string;
const cleanup: Array<() => unknown> = [];
beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'write-lock-'));
    resetBlocking();
});
afterEach(async () => {
    for (const close of cleanup.splice(0).reverse()) {
        await close();
    }
    rmSync(dir, { recursive: true, force: true });
});

/** The app's database, migrated, opened as the server's shared connection is once it serves. */
function serving(): { path: string; db: DatabaseSync } {
    const path = testDatabaseFile(join(dir, 'app.sqlite'));
    const db = openDatabase(path, {});
    stopLockWaits(db);
    db.exec('CREATE TABLE IF NOT EXISTS probe_writes (label TEXT NOT NULL, at INTEGER NOT NULL)');
    cleanup.push(() => db.isOpen && db.close());
    return { path, db };
}

/**
 * Another process that takes the write lock and holds it for `ms`; resolves
 * once it holds it, and `released` once it committed (a time just before
 * it did, so a write after it is never earlier).
 */
async function holdWriteLock(path: string, ms: number) {
    const child: ChildProcess = spawn(
        process.execPath,
        [
            '-e',
            `const { DatabaseSync } = require('node:sqlite');
             const db = new DatabaseSync(process.argv[1]);
             db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000');
             db.exec('BEGIN IMMEDIATE');
             db.exec("CREATE TABLE IF NOT EXISTS holder_writes (at INTEGER)");
             console.log('locked');
             setTimeout(() => { const at = Date.now(); db.exec('COMMIT'); console.log('released ' + at); db.close(); }, Number(process.argv[2]));`,
            path,
            String(ms),
        ],
        { stdio: ['ignore', 'pipe', 'inherit'] },
    );
    cleanup.push(() => child.kill());
    let output = '';
    const released = new Promise<number>((resolve, reject) => {
        child.stdout!.on('data', (chunk: Buffer) => {
            output += chunk.toString();
            const match = /released (\d+)/.exec(output);
            if (match) {
                resolve(Number(match[1]));
            }
        });
        child.once('exit', (code) => (code ? reject(new Error(`The lock holder exited with ${code}.`)) : undefined));
    });
    await new Promise<void>((resolve, reject) => {
        const check = () => (output.includes('locked') ? resolve() : undefined);
        child.stdout!.on('data', check);
        child.once('error', reject);
    });
    return { released };
}

/**
 * The event loop's worst lateness while `work` runs, against a 10 ms
 * timer, the stretch since its last tick included: a block that ends with
 * `work` counts too.
 */
async function worstLag<T>(work: () => Promise<T>): Promise<{ lag: number; value: T }> {
    const every = 10;
    let last = performance.now();
    let lag = 0;
    const timer = setInterval(() => {
        const now = performance.now();
        lag = Math.max(lag, now - last - every);
        last = now;
    }, every);
    try {
        const value = await work();
        lag = Math.max(lag, performance.now() - last - every);
        return { lag, value };
    } finally {
        clearInterval(timer);
    }
}

function writes(db: DatabaseSync) {
    return db.prepare('SELECT label, at FROM probe_writes ORDER BY rowid').all() as Array<{
        label: string;
        at: number;
    }>;
}

it('worstLag sees a synchronous block, one that ends with the work included', async () => {
    const block = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
    const { lag } = await worstLag(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
        block(300);
    });
    expect(lag).toBeGreaterThanOrEqual(250);
});

describe('writes while another process holds the write lock', () => {
    it('a unit of work waits off the thread, then commits', async () => {
        const { path, db } = serving();
        const { uow } = sqliteData(db);
        const holder = await holdWriteLock(path, HOLD_MS);
        const { lag, value: committedAt } = await worstLag(() =>
            uow.run(
                async () => {
                    db.prepare('INSERT INTO probe_writes VALUES (?, ?)').run('unit', Date.now());
                    return Date.now();
                },
                { label: 'probe unit' },
            ),
        );
        expect(lag).toBeLessThan(MAX_LAG_MS);
        expect(committedAt).toBeGreaterThanOrEqual(await holder.released);
        expect(writes(db).map((row) => row.label)).toEqual(['unit']);
    });

    it('transaction() and writeSoon wait off the thread, in order, and land', async () => {
        const { path, db } = serving();
        const holder = await holdWriteLock(path, HOLD_MS);
        const { lag } = await worstLag(async () => {
            writeSoon(db, 'probe soon', () => {
                db.prepare('INSERT INTO probe_writes VALUES (?, ?)').run('soon', Date.now());
            });
            await transaction(db, 'probe transaction', () =>
                db.prepare('INSERT INTO probe_writes VALUES (?, ?)').run('transaction', Date.now()),
            );
        });
        const released = await holder.released;
        expect(lag).toBeLessThan(MAX_LAG_MS);
        expect(writes(db).map((row) => row.label)).toEqual(['soon', 'transaction']);
        expect(writes(db).every((row) => row.at >= released)).toBe(true);
    });

    it('the leader lease and the runtime heartbeat wait off the thread', async () => {
        const { path, db } = serving();
        const session = new RuntimeSession({ heartbeat: false });
        const ownership = session.attach(db);
        cleanup.push(() => db.isOpen && session.detachSync(db));
        const started: number[] = [];
        const leader = new LeaderLease(ownership, 'leader', {
            start: async () => {
                started.push(Date.now());
            },
            stop: async () => {},
        });
        cleanup.push(() => leader.stop());
        const holder = await holdWriteLock(path, HOLD_MS);
        const { lag } = await worstLag(async () => {
            await Promise.all([leader.check(), ownership.heartbeat()]);
        });
        expect(lag).toBeLessThan(MAX_LAG_MS);
        expect(leader.state).toBe('leader');
        expect(started[0]).toBeGreaterThanOrEqual(await holder.released);
    });

    it('a unit that waited past its deadline fails with WriteLockBusyError, writes nothing, and the next one runs', async () => {
        const { path, db } = serving();
        const uow = new SqliteUnitOfWork(db, undefined, { writeLockWaitMs: 200 });
        const holder = await holdWriteLock(path, HOLD_MS);
        const { lag, value: failure } = await worstLag(() =>
            uow
                .run(
                    async () => {
                        db.prepare('INSERT INTO probe_writes VALUES (?, ?)').run('late', Date.now());
                    },
                    { label: 'probe deadline' },
                )
                .then(
                    () => undefined,
                    (error: unknown) => error,
                ),
        );
        expect(lag).toBeLessThan(MAX_LAG_MS);
        expect(failure).toBeInstanceOf(WriteLockBusyError);
        expect((failure as WriteLockBusyError).label).toBe('probe deadline');
        expect((failure as WriteLockBusyError).waitedMs).toBeGreaterThanOrEqual(200);
        expect(writes(db)).toEqual([]);
        await holder.released;
        await uow.run(async () => {
            db.prepare('INSERT INTO probe_writes VALUES (?, ?)').run('next', Date.now());
        });
        expect(writes(db).map((row) => row.label)).toEqual(['next']);
    });

    it('a unit whose loop resumed past its deadline fails, even if the lock is free by then', async () => {
        const { path, db } = serving();
        const holder = new DatabaseSync(path);
        cleanup.push(() => holder.isOpen && holder.close());
        holder.exec('BEGIN IMMEDIATE');
        let calls = 0;
        // The first reading starts the wait. The next one frees the lock and
        // is long past the deadline, so the retry would find the lock free.
        const now = () => {
            if (calls++ === 0) {
                return 0;
            }
            if (holder.isTransaction) {
                holder.exec('COMMIT');
            }
            return 1_000;
        };
        const uow = new SqliteUnitOfWork(db, undefined, { writeLockWaitMs: 100, now });
        let ran = false;
        await expect(
            uow.run(async () => {
                ran = true;
                db.prepare('INSERT INTO probe_writes VALUES (?, ?)').run('late', Date.now());
            }),
        ).rejects.toBeInstanceOf(WriteLockBusyError);
        expect(holder.isTransaction).toBe(false);
        expect(ran).toBe(false);
        expect(writes(db)).toEqual([]);
        // The lock was free: the next unit takes it at once.
        await uow.run(async () => {
            db.prepare('INSERT INTO probe_writes VALUES (?, ?)').run('next', Date.now());
        });
        expect(writes(db).map((row) => row.label)).toEqual(['next']);
    });

    it('writes given a long wait, queued behind one that waits for the lock, wait their turn and land', async () => {
        const { path, db } = serving();
        // The in-process lock's own timeout, far shorter than the hold.
        const uow = new SqliteUnitOfWork(db, undefined, { acquireTimeoutMs: 200 });
        const holder = await holdWriteLock(path, 700);
        const write = (label: string) => () => {
            db.prepare('INSERT INTO probe_writes VALUES (?, ?)').run(label, Date.now());
        };
        const { lag, value } = await worstLag(() =>
            Promise.allSettled([
                uow.transact(write('first'), { label: 'first', waitMs: 5_000 }),
                uow.transact(write('second'), { label: 'second', waitMs: 5_000 }),
                uow.transact(write('third'), { label: 'third', waitMs: 5_000 }),
                // An awaited write with the usual wait: a clear error, nothing written.
                uow.transact(write('awaited'), { label: 'awaited' }),
            ]),
        );
        expect(lag).toBeLessThan(MAX_LAG_MS);
        expect(value.slice(0, 3).map((result) => result.status)).toEqual(['fulfilled', 'fulfilled', 'fulfilled']);
        expect(value[3]).toMatchObject({ status: 'rejected', reason: expect.any(MutexTimeoutError) });
        expect(writes(db).map((row) => row.label)).toEqual(['first', 'second', 'third']);
        const released = await holder.released;
        expect(writes(db)[0]!.at).toBeGreaterThanOrEqual(released);
    });

    it('a launch code is handed out only once stored, and another runtime redeems it', async () => {
        const { path, db } = serving();
        db.exec(
            'CREATE TABLE IF NOT EXISTS app_launch_codes (hash TEXT PRIMARY KEY, appId TEXT, userId TEXT, next TEXT, expiresAt INTEGER)',
        );
        const other = openDatabase(path, {});
        cleanup.push(() => other.isOpen && other.close());
        const holder = await holdWriteLock(path, 300);
        const code = { appId: 'board', userId: 'alice', next: '/', expiresAt: Date.now() + 60_000 };
        let stored = false;
        const { lag } = await worstLag(async () => {
            const adding = new SqliteLaunchCodes(db).add('h1', code, Date.now()).then(() => {
                stored = true;
            });
            await new Promise((resolve) => setTimeout(resolve, 100));
            // The other process still holds the lock: not handed out yet.
            expect(stored).toBe(false);
            await adding;
        });
        expect(lag).toBeLessThan(MAX_LAG_MS);
        await holder.released;
        // The issuer's queue has nothing left; the other runtime has the code.
        expect(await new SqliteLaunchCodes(other).take('h1')).toEqual(code);
    });

    it('a launch code that could not be stored fails its launch', async () => {
        const { db } = serving();
        const busy = new WriteLockBusyError('app launch code', 10_000);
        vi.spyOn(sqliteData(db).uow, 'transact').mockRejectedValueOnce(busy);
        cleanup.push(() => vi.restoreAllMocks());
        const code = { appId: 'board', userId: 'alice', next: '/', expiresAt: Date.now() + 60_000 };
        await expect(new SqliteLaunchCodes(db).add('h1', code, Date.now())).rejects.toBe(busy);
    });

    it('a data token is handed out only once stored, and another runtime accepts it', async () => {
        const { path, db } = serving();
        const other = openDatabase(path, {});
        cleanup.push(() => other.isOpen && other.close());
        const issuer = new RuntimeSession({ heartbeat: false });
        const peer = new RuntimeSession({ heartbeat: false });
        const onIssuer = new DataTokens(60_000, { ownership: issuer.attach(db) });
        const onPeer = new DataTokens(60_000, { ownership: peer.attach(other) });
        cleanup.push(() => {
            if (db.isOpen) {
                issuer.detachSync(db);
            }
            if (other.isOpen) {
                peer.detachSync(other);
            }
        });
        const scope = { userId: 'u1', dotId: 'dot-1', purpose: 'job' as const, session: 'run:1' };
        const holder = await holdWriteLock(path, 300);
        let token: string | undefined;
        const { lag } = await worstLag(async () => {
            const issuing = onIssuer.issue(scope).then((value) => {
                token = value;
            });
            await new Promise((resolve) => setTimeout(resolve, 100));
            expect(token).toBeUndefined();
            await issuing;
        });
        expect(lag).toBeLessThan(MAX_LAG_MS);
        await holder.released;
        expect(onPeer.resolve(token)).toMatchObject(scope);
    });

    it('a data token that could not be stored is not issued', async () => {
        const { db } = serving();
        const issuer = new RuntimeSession({ heartbeat: false });
        const tokens = new DataTokens(60_000, { ownership: issuer.attach(db) });
        cleanup.push(() => db.isOpen && issuer.detachSync(db));
        const busy = new WriteLockBusyError('issue data token', 10_000);
        vi.spyOn(sqliteData(db).uow, 'transact').mockRejectedValueOnce(busy);
        cleanup.push(() => vi.restoreAllMocks());
        await expect(tokens.issue({ userId: 'u1', dotId: 'dot-1', purpose: 'job', session: 'run:1' })).rejects.toBe(
            busy,
        );
        expect(db.prepare('SELECT COUNT(*) AS n FROM runtime_data_tokens').get()).toEqual({ n: 0 });
    });

    /** Two runtimes on the file, each with its data tokens; a token issued on the first. */
    async function tokenRuntimes() {
        const { path, db } = serving();
        const other = openDatabase(path, {});
        cleanup.push(() => other.isOpen && other.close());
        const issuer = new RuntimeSession({ heartbeat: false });
        const peer = new RuntimeSession({ heartbeat: false });
        const onIssuer = new DataTokens(60_000, { ownership: issuer.attach(db) });
        const onPeer = new DataTokens(60_000, { ownership: peer.attach(other) });
        cleanup.push(() => {
            if (db.isOpen) {
                issuer.detachSync(db);
            }
            if (other.isOpen) {
                peer.detachSync(other);
            }
        });
        const token = await onIssuer.issue({ userId: 'u1', dotId: 'dot-1', purpose: 'job', session: 'run:1' });
        expect(onPeer.resolve(token)).toBeDefined();
        return { path, db, onIssuer, onPeer, token };
    }

    it('a revocation that meets the lock is refused here at once, and everywhere once it lands', async () => {
        const { path, onIssuer, onPeer, token } = await tokenRuntimes();
        const holder = await holdWriteLock(path, 300);
        onIssuer.revokeSession('run:1');
        expect(onIssuer.resolve(token)).toBeUndefined();
        expect(onPeer.resolve(token)).toBeDefined();
        await holder.released;
        await vi.waitFor(() => expect(onPeer.resolve(token)).toBeUndefined());
        expect(onIssuer.resolve(token)).toBeUndefined();
    });

    it.each(['at once', 'queued behind a unit of work'] as const)(
        'a revocation whose commit fails (%s) stays refused here and lands on a retry',
        async (when) => {
            const { db, onIssuer, onPeer, token } = await tokenRuntimes();
            vi.spyOn(console, 'error').mockImplementation(() => undefined);
            cleanup.push(() => vi.restoreAllMocks());
            // SQLite refuses the revocation's first commit: it rolls back.
            const exec = db.exec.bind(db);
            const rows = () =>
                (
                    db.prepare('SELECT COUNT(*) AS n FROM runtime_data_tokens WHERE session=?').get('run:1') as {
                        n: number;
                    }
                ).n;
            let refused = false;
            vi.spyOn(db, 'exec').mockImplementation((sql: string) => {
                if (sql === 'COMMIT' && !refused && db.isTransaction && rows() === 0) {
                    refused = true;
                    throw new Error('The commit was refused.');
                }
                return exec(sql);
            });
            if (when === 'at once') {
                onIssuer.revokeSession('run:1');
            } else {
                // Another unit holds the connection: the revocation queues.
                let queued = false;
                await Promise.all([
                    sqliteData(db).uow.run(async () => {
                        await Promise.resolve();
                        await Promise.resolve();
                    }),
                    (async () => {
                        await Promise.resolve();
                        queued = !sqliteData(db).uow.writable;
                        onIssuer.revokeSession('run:1');
                    })(),
                ]);
                expect(queued).toBe(true);
            }
            await vi.waitFor(() => expect(refused).toBe(true));
            // Rolled back: the other runtime still has the row, this one refuses it.
            expect(onIssuer.resolve(token)).toBeUndefined();
            expect(onPeer.resolve(token)).toBeDefined();
            // Tried again a second later, and landed.
            await vi.waitFor(() => expect(onPeer.resolve(token)).toBeUndefined(), { timeout: 3_000 });
            expect(onIssuer.resolve(token)).toBeUndefined();
        },
    );

    it.each([
        'a unit of work whose commit fails',
        'a unit of work that rolls back',
        'a transaction whose commit fails',
    ] as const)('a revocation asked inside %s still lands, and stays refused here until it does', async (inside) => {
        const { db, onIssuer, onPeer, token } = await tokenRuntimes();
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        cleanup.push(() => vi.restoreAllMocks());
        // The enclosing transaction's own commit is refused once.
        const exec = db.exec.bind(db);
        let refuseNext = false;
        vi.spyOn(db, 'exec').mockImplementation((sql: string) => {
            if (sql === 'COMMIT' && refuseNext) {
                refuseNext = false;
                throw new Error('The commit was refused.');
            }
            return exec(sql);
        });
        const enclosing = async () => {
            if (inside === 'a transaction whose commit fails') {
                return transactionSync(db, 'enclosing', () => {
                    onIssuer.revokeSession('run:1');
                    refuseNext = true;
                });
            }
            return sqliteData(db).uow.run(async () => {
                onIssuer.revokeSession('run:1');
                if (inside === 'a unit of work that rolls back') {
                    throw new Error('The unit failed.');
                }
                refuseNext = true;
            });
        };
        await expect(enclosing()).rejects.toThrow();
        expect(onIssuer.resolve(token)).toBeUndefined();
        await vi.waitFor(() => expect(onPeer.resolve(token)).toBeUndefined());
        expect(onIssuer.resolve(token)).toBeUndefined();
    });

    it('a token issued while the app changes owner on another runtime is the new owner’s', async () => {
        const { path, db, onIssuer, onPeer } = await tokenRuntimes();
        db.exec(
            "CREATE TABLE probe_owners (appId TEXT PRIMARY KEY, userId TEXT); INSERT INTO probe_owners VALUES ('board', 'alice')",
        );
        const owner = () =>
            (db.prepare("SELECT userId FROM probe_owners WHERE appId='board'").get() as { userId: string }).userId;
        // The other runtime holds the write lock: it moves the app to bob and
        // ends the app's tokens before it lets go.
        const other = openDatabase(path, {});
        cleanup.push(() => other.isOpen && other.close());
        other.exec('BEGIN IMMEDIATE');
        const issuing = issueForOwner(
            onIssuer,
            owner,
            (userId) => ({ userId, dotId: 'dot-1', purpose: 'app', session: 'app:board', appId: 'board' }),
            60_000,
        );
        await new Promise((resolve) => setTimeout(resolve, 30));
        other.exec("UPDATE probe_owners SET userId='bob' WHERE appId='board'");
        other.exec("DELETE FROM runtime_data_tokens WHERE session='app:board'");
        other.exec('COMMIT');
        const { token, userId } = await issuing;
        expect(userId).toBe('bob');
        expect(onPeer.resolve(token)).toMatchObject({ userId: 'bob' });
        expect(
            db
                .prepare(
                    "SELECT COUNT(*) AS n FROM runtime_data_tokens WHERE session='app:board' AND scope LIKE '%alice%'",
                )
                .get(),
        ).toEqual({ n: 0 });
    });

    it('a synchronous transaction fails at once with WriteLockBusyError instead of waiting', async () => {
        const { path, db } = serving();
        await holdWriteLock(path, HOLD_MS);
        const started = Date.now();
        expect(() =>
            transactionSync(db, 'probe sync', () =>
                db.prepare('INSERT INTO probe_writes VALUES (?, ?)').run('sync', Date.now()),
            ),
        ).toThrow(WriteLockBusyError);
        expect(Date.now() - started).toBeLessThan(MAX_LAG_MS);
        expect(writes(db)).toEqual([]);
    });

    it('a synchronous wait that remains is named for the stall line', async () => {
        const { path, db } = serving();
        // A connection that still waits on the thread (as at boot).
        db.exec('PRAGMA busy_timeout=300');
        await holdWriteLock(path, HOLD_MS);
        const from = Date.now();
        expect(() => transactionSync(db, 'probe boot write', () => undefined)).toThrow(WriteLockBusyError);
        expect(blockedDuring(from, Date.now()).join()).toMatch(/^write lock wait: probe boot write \(0\.\d s\)$/);
    });
});

it('stopLockWaits leaves the shared connection with no busy timeout', () => {
    const { db } = serving();
    expect((db.prepare('PRAGMA busy_timeout').get() as { timeout: number }).timeout).toBe(0);
});
