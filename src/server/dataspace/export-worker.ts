/**
 * The process that makes one export (`exports.ts` starts it, and ends it when
 * nobody wants the file any more). It gets paths and says how it went; it has
 * no access to the app's state.
 */
import { setPriority } from 'node:os';

import { type ExportJob, makeExport } from './dataset-copy.js';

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
        process.send!({ ok: false, error: String(error instanceof Error ? error.message : error).slice(0, 300) });
    }
});
