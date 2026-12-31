/**
 * The process that makes one export (`exports.ts` starts it, and ends it when
 * nobody wants the file any more). It gets paths and says how it went; it has
 * no access to the app's state.
 */
import { setPriority } from 'node:os';

import { sqliteFailureOf } from '@socio/data/sqlite-errors';

import { type ExportJob, makeExport, NoSpace } from './dataset-copy.js';

process.on('disconnect', () => process.exit());
/** What people wait for on the server goes first, once nobody waits for the dataset itself. */
const giveWay = () => {
    try {
        setPriority(10);
    } catch {
        // As it is, then.
    }
};
process.once('message', (job: ExportJob) => {
    try {
        makeExport(job, giveWay);
        process.send!({ ok: true });
    } catch (error) {
        // SQLite's busy: a write had the dataset for as long as the copy may wait.
        const code = (sqliteFailureOf(error)?.errcode ?? 0) & 0xff;
        const full = error instanceof NoSpace || code === 13 || (error as { code?: unknown }).code === 'ENOSPC';
        process.send!({
            ok: false,
            busy: code === 5,
            full,
            error: String(error instanceof Error ? error.message : error).slice(0, 300),
        });
    }
});
