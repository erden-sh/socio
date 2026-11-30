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
