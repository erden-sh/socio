import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { closeSync, mkdirSync, mkdtempSync, openSync, readdirSync, rmSync, statfsSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { afterAll, beforeAll, expect, it } from 'vitest';

import type { BackupSettings } from '../src/server/backup/contract.js';

// A scheduled backup must not hold the server's main thread. On a site's
// slow disk under load, v0.62.0 stalled for 2.2 to 3.0 s at every 6-hourly
// backup: after the copy, it removed the plaintext copy once sealed,
// copied every stored file, and removed the run it pruned, all with
// synchronous file calls, each as large as the data. Here a database of
// DATABASE_MB and stored files of FILES_MB are backed up (sealed, as on a
// site) in a child process, as the server's scheduler runs it, while this
// process writes to the database; the child's event loop may answer at
// most CEILING_MS late. The old code was 230 ms late here on an NVMe
// disk; off the main thread it is 10 to 25 ms.
//
// On disk it needs about four times the data at its peak (the database,
// a plaintext and a sealed copy, the pruned run): in the system's
// temporary directory, which should be a real disk (TMPDIR). Without the
// room it is skipped, and says why. BACKUP_STALL_PRINT=1 prints what was
// measured.
const MB = 1024 * 1024;
const DATABASE_MB = 160;
const FILES_MB = 64;
const CEILING_MS = 100;
const NEEDED = (DATABASE_MB + FILES_MB) * 4 * MB + 64 * MB;

const free = (path: string) => {
    try {
        const stats = statfsSync(path);
        return stats.bavail * stats.bsize;
    } catch {
        return 0;
    }
};
const room = free(tmpdir()) >= NEEDED;
if (!room) {
    console.warn(
        `backup-stall.test.ts skipped: ${tmpdir()} has ${Math.floor(free(tmpdir()) / MB)} MB free, the fixture needs ${NEEDED / MB} MB.`,
    );
}

let dir: string | undefined;
beforeAll(() => {
    if (room) {
        dir = mkdtempSync(join(tmpdir(), 'backup-stall-'));
    }
});
afterAll(() => {
    if (dir) {
        rmSync(dir, { recursive: true, force: true });
    }
});

/** A WAL database of about `mb` megabytes of random rows. */
function database(path: string, mb: number) {
    const db = new DatabaseSync(path);
    try {
        db.exec('PRAGMA journal_mode=WAL; CREATE TABLE rows (id INTEGER PRIMARY KEY, body BLOB)');
        const insert = db.prepare('INSERT INTO rows (body) VALUES (randomblob(?))');
        db.exec('BEGIN');
        for (let i = 0; i < mb * 16; i++) {
            insert.run(64 * 1024);
        }
        db.exec('COMMIT');
    } finally {
        db.close();
    }
}
/** A stored file of `mb` megabytes, written a megabyte at a time. */
function storedFile(path: string, mb: number) {
    const fd = openSync(path, 'w', 0o600);
    try {
        for (let i = 0; i < mb; i++) {
            writeSync(fd, randomBytes(MB));
        }
    } finally {
        closeSync(fd);
    }
}

it.skipIf(!room)(
    'keeps the event loop answering during a scheduled backup of a large database',
    async () => {
        const root = dir!;
        const databasePath = join(root, 'company-brain.sqlite');
        database(databasePath, DATABASE_MB);
        const userDataDir = join(root, 'userdata');
        mkdirSync(join(userDataDir, 'ada', 'files'), { recursive: true });
        for (let i = 0; i < 4; i++) {
            storedFile(join(userDataDir, 'ada', 'files', `report-${i}.bin`), FILES_MB / 4);
        }
        const directory = join(root, 'backups');
        // One run kept, as BACKUP_LOCAL_KEEP=1: the measured run prunes the first.
        const settings: BackupSettings = { directory, keep: 1, localKeep: 1, sealLocal: true, intervalHours: 6 };
        const child = spawn(process.execPath, ['--import', 'tsx', 'tests/fixtures/backup-stall-child.ts'], {
            env: {
                PATH: process.env.PATH,
                HOME: process.env.HOME,
                TMPDIR: process.env.TMPDIR,
                BACKUP_STALL_RUN: JSON.stringify({
                    databasePath,
                    userDataDir,
                    settings,
                    key: randomBytes(32).toString('base64'),
                }),
            },
            stdio: ['ignore', 'pipe', 'pipe'],
        });
        let out = '';
        let err = '';
        child.stdout.on('data', (chunk) => (out += chunk));
        child.stderr.on('data', (chunk) => (err += chunk));
        const closed = new Promise<number | null>((resolve) => child.on('close', resolve));

        // The server's other process: it keeps writing while the backups run.
        const writer = new DatabaseSync(databasePath);
        writer.exec('PRAGMA busy_timeout=5000');
        const insert = writer.prepare('INSERT INTO rows (body) VALUES (randomblob(?))');
        let writes = 0;
        const writing = setInterval(() => {
            insert.run(4096);
            writes++;
        }, 20);
        let code: number | null;
        try {
            code = await closed;
        } finally {
            clearInterval(writing);
            writer.close();
        }

        expect(err).toBe('');
        expect(code).toBe(0);
        const measured = JSON.parse(out) as { maxLate: number; database: string; files: number };
        if (process.env.BACKUP_STALL_PRINT) {
            console.log(`backup stall: ${JSON.stringify({ ...measured, writes })}`);
        }
        expect(writes).toBeGreaterThan(0);
        expect(measured.files).toBe(4);
        expect(measured.database).toMatch(/\.sqlite\.sealed$/);
        // The first run was pruned: one sealed copy and one userdata run are left.
        expect(readdirSync(directory).filter((name) => /^company-brain-.*\.sqlite\.sealed$/.test(name))).toHaveLength(
            1,
        );
        expect(readdirSync(directory).filter((name) => name.startsWith('userdata-'))).toHaveLength(1);
        expect(measured.maxLate).toBeLessThan(CEILING_MS);
    },
    300_000,
);
