import { DatabaseSync } from 'node:sqlite';

/** What `PRAGMA busy_timeout` answers. */
interface BusyTimeoutRow {
    timeout: number;
}

/**
 * Whether a read of the database at `path` can start now, without waiting
 * on another connection's lock: a read from a read-only connection of its
 * own with no busy timeout, so it never blocks the caller's thread. False
 * when the read is refused (`SQLITE_BUSY` while another process holds the
 * file, say during a backup or migration) or the file can't be opened.
 *
 * For optional reads on the main thread (the health snapshot, CB-318):
 * skip them while this is false, rather than let the shared connection's
 * `busy_timeout` stall the event loop. It doesn't reserve anything: a lock
 * taken just after it answers still makes the next read wait.
 */
export function readsWithoutWaiting(path: string): boolean {
    let db: DatabaseSync | undefined;
    try {
        db = new DatabaseSync(path, { readOnly: true, timeout: 0 });
        db.prepare('SELECT count(*) FROM sqlite_master').get();
        return true;
    } catch {
        return false;
    } finally {
        db?.close();
    }
}

/**
 * Runs `work` with `db`'s busy timeout at `ms`, then puts the timeout back:
 * a statement that meets another connection's lock fails at once instead
 * of blocking the thread for the connection's usual wait (5 s,
 * `applyConnectionPragmas`). For optional reads only (the health snapshot,
 * CB-318), whose caller keeps what it had on failure. The connection is
 * shared, so anything else that runs on it before `work` settles gets the
 * short timeout too: keep `work` to reads that settle without real I/O.
 */
export async function withBusyTimeout<T>(db: DatabaseSync, ms: number, work: () => Promise<T>): Promise<T> {
    const previous = (db.prepare('PRAGMA busy_timeout').get() as BusyTimeoutRow | undefined)?.timeout ?? 0;
    db.exec(`PRAGMA busy_timeout=${Math.max(0, Math.floor(ms))}`);
    try {
        return await work();
    } finally {
        if (db.isOpen) {
            db.exec(`PRAGMA busy_timeout=${Math.max(0, Math.floor(previous))}`);
        }
    }
}

/** SQLite's busy and locked result codes, as `node:sqlite` reports them. */
const SQLITE_BUSY = 5;
const SQLITE_LOCKED = 6;

/**
 * Whether `db` could take the write lock this moment: `BEGIN IMMEDIATE`
 * with no busy timeout, rolled back at once. True inside a transaction
 * (its lock, or its own wait, is the caller's), and for any error but
 * busy or locked (the write itself then reports it).
 */
export function writableNow(db: DatabaseSync): boolean {
    if (db.isTransaction) {
        return true;
    }
    const previous = (db.prepare('PRAGMA busy_timeout').get() as BusyTimeoutRow | undefined)?.timeout ?? 0;
    db.exec('PRAGMA busy_timeout=0');
    try {
        db.exec('BEGIN IMMEDIATE');
        db.exec('ROLLBACK');
        return true;
    } catch (error) {
        const code = (error as { errcode?: number }).errcode;
        return code !== SQLITE_BUSY && code !== SQLITE_LOCKED;
    } finally {
        db.exec(`PRAGMA busy_timeout=${Math.max(0, Math.floor(previous))}`);
    }
}

/**
 * Runs `work` once `db` could take the write lock, waiting for that off the
 * thread for at most `withinMs`, and answers what `work` answered. For a
 * request's synchronous writes on a connection with the usual 5 s
 * `busy_timeout`: without it, a write that meets another connection's
 * lock waits on the main thread. When that holder is a unit of work in this
 * same process, open across an `await` (packages/data/src/uow.ts), it can't
 * finish while the thread waits, so the write blocks the whole process for
 * the full timeout and then fails.
 *
 * `work` runs in the same synchronous stretch as the check that found the
 * lock free, so nothing else in this process (not even a queued microtask)
 * can take it in between; its writes must come before its first `await`
 * (an async `work` runs synchronously up to there). Another process still
 * can take the lock, and the write then waits as it would have. After
 * `withinMs` with the lock still taken, `work` runs anyway, with the usual
 * wait.
 */
export async function whenWritable<T>(
    db: DatabaseSync,
    work: () => T,
    { withinMs = 5_000, now = () => Date.now() }: { withinMs?: number; now?: () => number } = {},
): Promise<Awaited<T>> {
    const deadline = now() + withinMs;
    for (let pause = 2; ; pause = Math.min(pause * 2, 50)) {
        if (writableNow(db) || now() >= deadline) {
            return await work();
        }
        await new Promise((resolve) => setTimeout(resolve, pause));
    }
}
