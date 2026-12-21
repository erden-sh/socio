import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { drizzle, type NodeSQLiteDatabase } from 'drizzle-orm/node-sqlite';

import { applyConnectionPragmas } from './sqlite-pragmas.js';
import { SqliteUnitOfWork } from './uow.js';

/**
 * Opens the app's database (its folder is made if needed) with the
 * connection pragmas, from their one source (`applyConnectionPragmas`).
 * One connection serves the app's own tables: the core store, the
 * workspace and the repositories share it.
 */
export function openDatabase(path: string, env: Record<string, string | undefined> = process.env) {
    if (path !== ':memory:') {
        mkdirSync(dirname(path), { recursive: true });
    }
    const db = new DatabaseSync(path);
    applyConnectionPragmas(db, env);
    return db;
}

/** What repositories query with: Drizzle on the shared connection. */
export type SqliteHandle = NodeSQLiteDatabase;

/** The data layer of one connection: its unit of work and Drizzle handle. */
export interface SqliteData {
    uow: SqliteUnitOfWork<SqliteHandle>;
}

const layers = new WeakMap<DatabaseSync, SqliteData>();

/**
 * The data layer of a connection, made once: everything on one connection
 * must share one unit of work, whose lock is the connection's writer lock.
 * Drizzle runs on the `DatabaseSync` itself (`drizzle-orm/node-sqlite`), so
 * its queries and legacy SQL see the same transactions.
 */
export function sqliteData(db: DatabaseSync): SqliteData {
    let layer = layers.get(db);
    if (!layer) {
        layer = { uow: new SqliteUnitOfWork(db, drizzle({ client: db })) };
        layers.set(db, layer);
    }
    return layer;
}

/**
 * Legacy SQL (raw statements on the shared connection) as one transaction:
 * at once when the connection is free, else queued behind the open unit of
 * work (`SqliteUnitOfWork.transact`). Await it.
 */
export function transaction<T>(db: DatabaseSync, label: string, work: () => T): Promise<T> {
    return sqliteData(db).uow.transact(work, { label });
}

/**
 * `transaction` for a caller that can't wait: it fails loudly while
 * another context's unit of work is open, instead of joining it.
 */
export function transactionSync<T>(db: DatabaseSync, label: string, work: () => T): T {
    return sqliteData(db).uow.transactSync(work, { label });
}

/**
 * How long a queued `writeSoon` waits for the database, its turn behind
 * this process's other writes included, before it is given up (and
 * logged): much longer than an awaited write (`WRITE_LOCK_WAIT_MS`), since
 * its caller can't retry it. So `writeSoon` writes queued behind one that
 * waits for another process's lock wait as long, in order, and land; an
 * awaited write queued behind them still fails on the in-process lock's own
 * timeout, with nothing written.
 */
export const WRITE_SOON_WAIT_MS = 120_000;

/**
 * A record nothing reads back at once, on `uow`: at once, in a transaction
 * of its own (or this chain's open unit), when no other chain's unit of
 * work holds or waits for the connection and no other process holds the
 * write lock; else queued behind them, in order, waiting off the thread
 * (CB-110). Settles once it is written, or rejects when the queued write
 * failed; a write tried at once that fails for another reason than the
 * lock throws as it did.
 *
 * Never a bare statement: on the server's shared connection there is no
 * busy timeout once it serves (`stopLockWaits`), so an autocommit write
 * that meets another process's write lock (Litestream's checkpoint, a
 * backup CLI) fails at once with SQLITE_BUSY, failing the request that
 * only wanted to record it.
 */
export function writeNowOrQueue(
    uow: Pick<SqliteUnitOfWork<unknown>, 'writable' | 'transactNow' | 'transact'>,
    label: string,
    work: () => void,
    waitMs = WRITE_SOON_WAIT_MS,
): Promise<void> {
    if (uow.writable && uow.transactNow(work, label)) {
        return Promise.resolve();
    }
    // Nobody awaits it, so nobody could try it again: it waits for another
    // process's lock far longer than an awaited write does.
    return uow.transact(work, { label, waitMs });
}

/**
 * A record nothing reads back at once (an audit row, a usage stamp), as
 * `writeNowOrQueue` writes one, without making its caller wait; a queued
 * one that fails is logged.
 */
export function writeSoon(db: DatabaseSync, label: string, work: () => void): void {
    writeSoonOn(sqliteData(db).uow, label, work);
}

/** `writeSoon` on a connection's unit of work, for repositories that hold one. */
export function writeSoonOn(
    uow: Pick<SqliteUnitOfWork<unknown>, 'writable' | 'transactNow' | 'transact'>,
    label: string,
    work: () => void,
): void {
    writeNowOrQueue(uow, label, work).catch((error: unknown) =>
        console.error(`A queued write failed (${label}): ${error instanceof Error ? error.name : 'unknown'}`),
    );
}
