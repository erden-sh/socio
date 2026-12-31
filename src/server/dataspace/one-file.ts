import { DatabaseSync, type DatabaseSyncOptions } from 'node:sqlite';
import { pathToFileURL } from 'node:url';

import { datasetBusy } from '@socio/foundation/dataspace/dataset-busy';

/** SQLite's "busy", whichever of its forms. */
export const busy = (error: unknown) => ((error as { errcode?: number } | undefined)?.errcode ?? 0) % 256 === 5;

/** Opens a dataset to write to it. Never makes a file: a dataset that was deleted or moved stays gone. */
export function openToWrite(path: string, options: DatabaseSyncOptions = {}) {
    const url = pathToFileURL(path);
    url.searchParams.set('mode', 'rw');
    return new DatabaseSync(url, { allowExtension: false, ...options });
}

/** Between two tries to get the lock. */
const RETRY_MS = 20;

/**
 * Runs `work` while the dataset is one file that nobody else writes, for a
 * caller that moves or links the file itself. It holds the EXCLUSIVE lock
 * every writer's transaction needs, on every runtime: a hot journal a
 * crashed write left is rolled back first, a write in flight finishes first,
 * and the next one waits until `work` is done. Whoever may still be in it
 * after `waitMs` makes this throw `datasetBusy`, with nothing done.
 *
 * A file in WAL mode keeps its newest rows in a `-wal` beside it, and that
 * lock leaves them there: refused at once, as this thread mustn't bring them
 * in, however few they seem (`WalKeeper.single` does it first). `close`
 * closes the connection, which in that case would bring them in too.
 */
export function whileOneFile<T>(
    path: string,
    work: () => T,
    waitMs: number,
    close = (db: DatabaseSync) => db.close(),
): T {
    const until = performance.now() + waitMs;
    const db = openToWrite(path);
    const oneFile = () => {
        const { journal_mode: mode } = db.prepare('PRAGMA journal_mode').get() as { journal_mode: string };
        if (mode === 'wal') {
            throw datasetBusy();
        }
    };
    /** Holds the lock; false when that isn't possible at this moment. */
    const locked = () => {
        try {
            db.exec(`PRAGMA busy_timeout=${Math.max(0, Math.floor(until - performance.now()))}`);
            oneFile();
            db.exec('BEGIN EXCLUSIVE');
        } catch (error) {
            if (busy(error)) {
                return false;
            }
            throw error;
        }
        // Someone may have switched it before the lock was held.
        oneFile();
        return true;
    };
    try {
        while (!locked()) {
            if (performance.now() >= until) {
                throw datasetBusy();
            }
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, RETRY_MS);
        }
        return work();
    } finally {
        if (db.isTransaction) {
            db.exec('ROLLBACK');
        }
        close(db);
    }
}
