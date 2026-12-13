// A scheduled backup in a process of its own, for tests/backup-stall.test.ts:
// it reads the run from BACKUP_STALL_RUN (JSON), runs one backup to leave a
// copy for the next run to prune, then a second one while a 10 ms interval
// timer measures how late the event loop answers, as a server's requests
// would. Prints the largest lateness, in milliseconds, and the run's counts
// as JSON on stdout.
import { runBackup } from '../../src/server/backup/backup-service.js';
import type { BackupSettings } from '../../src/server/backup/contract.js';

interface StallRun {
    databasePath: string;
    userDataDir: string;
    settings: BackupSettings;
    /** The data key, base64. */
    key: string;
}

const run = JSON.parse(process.env.BACKUP_STALL_RUN ?? '') as StallRun;
const backup = (now: Date) =>
    runBackup({
        databasePath: run.databasePath,
        userDataDir: run.userDataDir,
        settings: run.settings,
        keys: { current: Buffer.from(run.key, 'base64'), legacy: 'backup-stall-test-secret-0123456' },
        now,
    });

await backup(new Date(Date.now() - 6 * 3600_000));
const TICK = 10;
let last = performance.now();
let maxLate = 0;
const timer = setInterval(() => {
    const now = performance.now();
    maxLate = Math.max(maxLate, now - last - TICK);
    last = now;
}, TICK);
const result = await backup(new Date());
// One more tick: a stall at the run's very end shows only when the timer runs again.
await new Promise((resolve) => setTimeout(resolve, 5 * TICK));
clearInterval(timer);
process.stdout.write(
    `${JSON.stringify({ maxLate, database: result.database, datasets: result.datasets, files: result.files })}\n`,
);
