import { DatabaseSync } from 'node:sqlite';

import { datasetBusy } from '@socio/foundation/dataspace/dataset-busy';

/** SQLite's "busy", whichever of its forms. */
const busy = (error: unknown) => ((error as { errcode?: number } | undefined)?.errcode ?? 0) % 256 === 5;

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
    const db = new DatabaseSync(path, { allowExtension: false });
    const mode = () => (db.prepare('PRAGMA journal_mode').get() as { journal_mode: string }).journal_mode;
    try {
        for (;;) {
            try {
                db.exec(`PRAGMA busy_timeout=${Math.max(0, Math.floor(until - performance.now()))}`);
                if (mode() === 'wal') {
                    db.exec('PRAGMA journal_mode=DELETE');
                }
                db.exec('BEGIN EXCLUSIVE');
            } catch (error) {
                throw busy(error) ? datasetBusy() : error;
            }
            try {
                // Someone may have switched it back before the lock was held.
                if (mode() !== 'wal') {
                    return work();
                }
            } finally {
                db.exec('ROLLBACK');
            }
            if (performance.now() >= until) {
                throw datasetBusy();
            }
        }
    } finally {
        db.close();
    }
}
