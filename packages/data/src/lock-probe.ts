import { DatabaseSync } from 'node:sqlite';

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
