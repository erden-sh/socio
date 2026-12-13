import type { DatabaseSync } from 'node:sqlite';

/**
 * The pragmas every connection to the app's database gets (CB-110).
 *
 * synchronous=NORMAL is the safe pairing for WAL: a crash can lose the last
 * commits but never corrupts the file. Litestream is configured when
 * LITESTREAM_REPLICA_DIR is set (CB-109); it must own checkpoints, because
 * a checkpoint that runs between its syncs can recycle WAL frames it hasn't
 * copied yet. So the app turns its own automatic checkpoints off then, and
 * leaves SQLite's default alone when Litestream isn't there to do it.
 */
export function applyConnectionPragmas(db: DatabaseSync, env: Record<string, string | undefined> = process.env) {
    db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; PRAGMA synchronous=NORMAL;');
    if (env.LITESTREAM_REPLICA_DIR?.trim()) {
        db.exec('PRAGMA wal_autocheckpoint=0');
    }
}

/**
 * The server's shared connection once it serves: no busy timeout. Its
 * writes go through the unit of work, which waits for another process's
 * write lock off the thread (`packages/data/src/uow.ts`), so a synchronous
 * wait could only freeze the process: a write that still can't wait
 * (`transactionSync`, a bare statement) fails at once with SQLITE_BUSY
 * (`WriteLockBusyError` from `transactionSync`) instead. Boot runs before
 * this, with the usual 5 s wait, while nothing is served yet.
 */
export function stopLockWaits(db: DatabaseSync) {
    db.exec('PRAGMA busy_timeout=0');
}
