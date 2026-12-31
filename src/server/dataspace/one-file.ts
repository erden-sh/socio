import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';

import { datasetBusy } from '@socio/foundation/dataspace/dataset-busy';

/** SQLite's "busy", whichever of its forms. */
export const busy = (error: unknown) => ((error as { errcode?: number } | undefined)?.errcode ?? 0) % 256 === 5;

/** Opens a dataset to write to it. Never makes a file: a dataset that was deleted or moved stays gone. */
export function openToWrite(path: string) {
    const url = pathToFileURL(path);
    url.searchParams.set('mode', 'rw');
    return new DatabaseSync(url, { allowExtension: false });
}

/** Opens a dataset to write to it. Never makes a file: a dataset that was deleted or moved stays gone. */
export function openToWrite(path: string) {
    const url = pathToFileURL(path);
    url.searchParams.set('mode', 'rw');
    return new DatabaseSync(url, { allowExtension: false });
}

/** Between two tries to bring a file in WAL mode into one. */
const RETRY_MS = 20;

/**
 * Runs `work` while the dataset is one file that nobody else writes, for a
 * caller that moves or links the file itself. It holds the EXCLUSIVE lock
 * every writer's transaction needs, on every runtime: a hot journal a
 * crashed write left is rolled back first, a write in flight finishes first,
 * and the next one waits until `work` is done.
 *
 * A file in WAL mode keeps its newest rows in a `-wal` beside it, and that
 * lock leaves them there. So it goes back to a rollback journal first, which
 * brings them in and needs everybody else out, readers too. Whoever may
 * still be in it after `waitMs` makes this throw `datasetBusy`, with nothing
 * done (analytics-85).
 */
export function whileOneFile<T>(path: string, work: () => T, waitMs: number): T {
    const until = performance.now() + waitMs;
    const db = openToWrite(path);
    const mode = () => (db.prepare('PRAGMA journal_mode').get() as { journal_mode: string }).journal_mode;
    /** Holds the lock with everything in the one file; false when that isn't possible at this moment. */
    const locked = () => {
        try {
            db.exec(`PRAGMA busy_timeout=${Math.max(0, Math.floor(until - performance.now()))}`);
            if (mode() === 'wal') {
                db.exec('PRAGMA journal_mode=DELETE');
            }
            db.exec('BEGIN EXCLUSIVE');
        } catch (error) {
            if (busy(error)) {
                return false;
            }
            throw error;
        }
        // Someone may have switched it back before the lock was held.
        if (mode() !== 'wal') {
            return true;
        }
        db.exec('ROLLBACK');
        return false;
    };
    try {
        while (!locked()) {
            if (performance.now() >= until) {
                throw datasetBusy();
            }
            // SQLite waits for a lock by itself, but refuses to leave WAL at once while anyone is in the file.
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, RETRY_MS);
        }
        try {
            return work();
        } finally {
            db.exec('ROLLBACK');
        }
    } finally {
        db.close();
    }
}
