// The `/healthz` details reload off the main thread (CB-318). Its scans (the
// data files' and reply reports' seal counts, every dataset file, the
// Litestream replica) ran on the main thread and stalled the server for
// seconds on a large site (memos/reports, CBN v0.63.0 upgrade). Now they run
// in a worker or on libuv's thread pool: here another process holds the
// write lock while a reload scans a large database, and the event loop's lag
// is measured.
import { type ChildProcess, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { Context } from 'effect';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { readApart, ReadApartError } from '@socio/data/read-apart';
import { sealedKeySql, SecretBox } from '@socio/foundation/keys/secret-box';

import { BackupService } from '../src/server/backup/backup-service.js';
import { readCopyFacts, readCopyFactsSync } from '../src/server/backup/litestream-status.js';
import { ReplyReports } from '../src/server/cloud/contract.js';
import type { ReplyReportsService } from '../src/server/cloud/reply-reports.js';
import { DataKeyAdmin, type LargeSealCounts } from '../src/server/composition/app/data-keys.js';
import { AppStatus } from '../src/server/composition/app/status.js';
import { mountProcessRoutes } from '../src/server/composition/http/index.js';
import { OLAP_PARTS } from '../src/server/dataspace/analytics/declare.js';
import type { LeaderLease } from '../src/server/runtime/background.js';

import { testDatabaseFile } from './helpers/test-database.js';
import { makeTestRuntime } from './helpers/test-runtime.js';

/** The most the event loop may lag while the reload runs. */
const MAX_LAG_MS = 100;

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) {
        await cleanup();
    }
});

function tempDir() {
    const dir = mkdtempSync(join(tmpdir(), 'socio-healthz-reload-'));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    return dir;
}

/** The event loop's worst lateness while `work` runs, against a 10 ms timer, to its end. */
async function worstLag<T>(work: () => Promise<T>): Promise<{ lag: number; value: T }> {
    const every = 10;
    let last = performance.now();
    let lag = 0;
    const timer = setInterval(() => {
        const now = performance.now();
        lag = Math.max(lag, now - last - every);
        last = now;
    }, every);
    try {
        const value = await work();
        // The stretch since the last tick: a block that ends with `work` counts.
        lag = Math.max(lag, performance.now() - last - every);
        return { lag, value };
    } finally {
        clearInterval(timer);
    }
}

/** Another process that takes the write lock and holds it until killed. */
async function holdWriteLock(path: string) {
    const child: ChildProcess = spawn(
        process.execPath,
        [
            '-e',
            `const { DatabaseSync } = require('node:sqlite');
             const db = new DatabaseSync(process.argv[1]);
             db.exec('PRAGMA busy_timeout=5000');
             db.exec('BEGIN IMMEDIATE');
             db.exec('UPDATE settings SET value=value WHERE id=1');
             console.log('locked');
             setInterval(() => {}, 1000);`,
            path,
        ],
        { stdio: ['ignore', 'pipe', 'inherit'] },
    );
    cleanups.push(() => child.kill());
    await new Promise<void>((resolve, reject) => {
        child.stdout!.on('data', (chunk: Buffer) => (chunk.toString().includes('locked') ? resolve() : undefined));
        child.once('error', reject);
        child.once('exit', (code) => reject(new Error(`The lock holder exited with ${code}.`)));
    });
}

/**
 * A runtime over a large database: many sealed data files and unsent reply
 * reports, registered datasets whose files are missing, and workspace
 * datasets whose analytical catalogs list parts the disk lacks, all of
 * which the reload counts and checks.
 */
async function servedLarge(size: {
    files: number;
    reports: number;
    missing: number;
    catalogs: number;
    replica: { levels: number; files: number };
}) {
    const dir = tempDir();
    const path = testDatabaseFile(join(dir, 'app.db'));
    const seed = new DatabaseSync(path);
    const rows = (n: number, insert: string) =>
        seed.exec(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${n}) ${insert}`);
    rows(
        size.files,
        `INSERT INTO data_files (id, ownerUserId, path, size, storedSize, mediaType, createdAt, updatedAt, sealKey)
         SELECT 'file-' || i, 'alice', 'docs/' || i || '.txt', 10, 10, 'text/plain', 0, 0, 'legacy' FROM n`,
    );
    // Unsent bodies, sealed as the reply reports seal them: long texts.
    rows(
        size.reports,
        `INSERT INTO cloud_outbox (id, kind, threadId, messageId, userId, payload, createdAt, nextAt)
         SELECT 'report-' || i, 'ai-report', 'thread-' || i, 'message-' || i, 'alice',
                'v1.' || hex(randomblob(3000)), 0, 0 FROM n`,
    );
    rows(
        size.missing,
        `INSERT INTO data_datasets (id, ownerUserId, name, createdAt, updatedAt)
         SELECT 'gone-' || i, 'alice', 'Gone ' || i, 0, 0 FROM n`,
    );
    rows(
        size.catalogs,
        `INSERT INTO data_datasets (id, ownerUserId, name, createdAt, updatedAt)
         SELECT 'catalog-' || i, 'ws:workspace', 'Catalog ' || i, 0, 0 FROM n`,
    );
    seed.close();
    const t = await makeTestRuntime({ database: path, app: {} });
    cleanups.push(() => t.dispose());
    // Each catalog's file, listing two parts that aren't on disk.
    for (let i = 1; i <= size.catalogs; i++) {
        const file = t.platform.data.datasetPath({ id: `catalog-${i}`, ownerUserId: 'ws:workspace' });
        mkdirSync(dirname(file), { recursive: true });
        const catalog = new DatabaseSync(file);
        catalog.exec(`CREATE TABLE ${OLAP_PARTS} (id TEXT, table_id TEXT, partition TEXT, bytes INTEGER);
            INSERT INTO ${OLAP_PARTS} VALUES ('aaaaaaaa-0001', 'bbbbbbbb-0001', '2026-12', 10), ('aaaaaaaa-0002', 'bbbbbbbb-0001', '2026-12', 10);`);
        catalog.close();
    }
    // Litestream's replica, configured: many LTX files in each level.
    const replica = join(dir, 'replica');
    const ltx = (n: number) => `${n.toString(16).padStart(16, '0')}-${n.toString(16).padStart(16, '0')}.ltx`;
    for (let level = 0; level < size.replica.levels; level++) {
        mkdirSync(join(replica, 'ltx', String(level)), { recursive: true });
        for (let i = 1; i <= size.replica.files; i++) {
            writeFileSync(join(replica, 'ltx', String(level), ltx(i)), '');
        }
    }
    const backups = new BackupService({
        databasePath: path,
        userDataDir: join(dir, 'userdata'),
        settings: { directory: join(dir, 'backups'), keep: 3, intervalHours: 0, continuous: replica },
        log: () => {},
    });
    t.platform.useBackups(backups);
    mountProcessRoutes(t.app, t.edge, { state: 'leader' } as LeaderLease);
    const status = Context.get(t.edge.services, AppStatus);
    // The reload mounting started ends first: the measured one is a whole one.
    await status.refreshHealth();
    /** A newer copy in the replica, which only a reload after this reads. */
    const copyAgain = (at: number) => {
        const file = join(replica, 'ltx', '0', ltx(size.replica.files + 1));
        writeFileSync(file, '');
        utimesSync(file, at / 1000, at / 1000);
    };
    return { ...t, path, status, backups, replica, copyAgain };
}

/** The same scans as the reload, the way it ran them before: on the main thread. */
function scanOnMainThread(
    path: string,
    replica: string,
    data: { missingDatasetFiles(): unknown; sealStates(): unknown },
) {
    const started = performance.now();
    readCopyFactsSync(replica, path);
    const db = new DatabaseSync(path, { readOnly: true });
    const box = new SecretBox('a test secret', 'backups');
    for (const { payload } of db.prepare('SELECT payload FROM cloud_outbox WHERE payload IS NOT NULL').all() as Array<{
        payload: string;
    }>) {
        box.state(box.valueKey(payload));
    }
    db.close();
    data.sealStates();
    data.missingDatasetFiles();
    return performance.now() - started;
}

it('worstLag sees a synchronous block, one that ends with the work included', async () => {
    const { lag } = await worstLag(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300);
    });
    expect(lag).toBeGreaterThanOrEqual(250);
});

describe('the /healthz details reload', () => {
    it('scans a large database off the main thread while another process holds the write lock', async () => {
        const { app, path, status, platform, edge, backups, replica, copyAgain } = await servedLarge({
            files: 200_000,
            reports: 20_000,
            missing: 3_000,
            catalogs: 300,
            replica: { levels: 4, files: 25_000 },
        });
        // The load is heavy enough to stall the server, scanned the old way.
        expect(scanOnMainThread(path, replica, platform.data)).toBeGreaterThan(MAX_LAG_MS);
        await holdWriteLock(path);
        const copiedAt = Date.UTC(2030, 0, 1);
        copyAgain(copiedAt);
        // The seal counts the reload hands the data key's status.
        const keys = Context.get(edge.services, DataKeyAdmin);
        const counted: LargeSealCounts[] = [];
        const original = keys.status.bind(keys);
        vi.spyOn(keys, 'status').mockImplementation((large) => {
            if (large) {
                counted.push(large);
            }
            return original(large);
        });
        cleanups.push(() => vi.restoreAllMocks());
        let answeredIn = Infinity;
        const { lag, value: reloaded } = await worstLag(async () => {
            const reloading = status.refreshHealth();
            // `/healthz` answers from memory while the reload runs.
            const asked = performance.now();
            const response = await app.request('/healthz');
            answeredIn = performance.now() - asked;
            expect(response.status).toBe(200);
            return reloading;
        });
        expect(reloaded).toBe(true);
        expect(lag).toBeLessThan(MAX_LAG_MS);
        expect(answeredIn).toBeLessThan(50);
        // What this reload read, against the synchronous reads: every missing
        // dataset file and part, the replica's newest copy, every seal.
        expect(status.liveness()).toMatchObject({ ok: true, datasetFiles: { missing: 3_000 } });
        expect(platform.data.missingDatasetFiles()).toMatchObject({ missingParts: 600 });
        expect(readCopyFactsSync(replica, path).lastCopiedAt).toBe(copiedAt);
        expect(backups.status().continuous?.lastCopiedAt).toBe(copiedAt);
        expect(counted).toHaveLength(1);
        expect(counted[0]!.dataFiles).toEqual(platform.data.sealStates());
        const reports = Context.get(edge.services, ReplyReports) as unknown as ReplyReportsService;
        const outbox = counted[0]!.replyOutbox!;
        const key = reports.keySealStates();
        expect(
            Object.fromEntries(Object.entries(outbox).map(([state, n]) => [state, n + key[state as keyof typeof key]])),
        ).toEqual(reports.sealStates());
        expect(Object.values(outbox).reduce((total, n) => total + n, 0)).toBe(20_000);
    }, 240_000);
});

describe('the measured reload', () => {
    // The control for the test above: a scan that blocks the main thread
    // inside the reload shows up in the lag it measures.
    it.each(['data files seal count', 'replica read'] as const)(
        'catches a %s that blocks the main thread',
        async (scan) => {
            const { status, platform, backups } = await servedLarge({
                files: 10,
                reports: 10,
                missing: 1,
                catalogs: 1,
                replica: { levels: 1, files: 10 },
            });
            const block = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300);
            if (scan === 'data files seal count') {
                const original = platform.data.sealStatesApart.bind(platform.data);
                vi.spyOn(platform.data, 'sealStatesApart').mockImplementation(async () => {
                    block();
                    return original();
                });
            } else {
                const original = backups.refreshCopy.bind(backups);
                vi.spyOn(backups, 'refreshCopy').mockImplementation(async () => {
                    block();
                    return original();
                });
            }
            cleanups.push(() => vi.restoreAllMocks());
            const { lag, value: reloaded } = await worstLag(() => status.refreshHealth());
            expect(reloaded).toBe(true);
            expect(lag).toBeGreaterThanOrEqual(250);
        },
        60_000,
    );
});

describe('reads off the main thread', () => {
    it('readApart answers rows, and fails at once on a file locked exclusively', async () => {
        const path = join(tempDir(), 'locked.db');
        const holder = new DatabaseSync(path);
        cleanups.push(() => holder.close());
        holder.exec('PRAGMA journal_mode=DELETE; CREATE TABLE t (x); INSERT INTO t VALUES (1), (2)');
        expect(await readApart(path, 'SELECT x FROM t ORDER BY x')).toEqual([{ x: 1 }, { x: 2 }]);
        holder.exec('BEGIN EXCLUSIVE; INSERT INTO t VALUES (3)');
        const started = performance.now();
        await expect(readApart(path, 'SELECT x FROM t')).rejects.toBeInstanceOf(ReadApartError);
        expect(performance.now() - started).toBeLessThan(1000);
        holder.exec('COMMIT');
        expect(await readApart(path, 'SELECT count(*) AS n FROM t')).toEqual([{ n: 3 }]);
    });

    it('sealedKeySql names the same key as SecretBox.valueKey', () => {
        const box = new SecretBox({ legacy: 'a test secret', current: Buffer.alloc(32, 7) }, 'backups');
        const legacy = new SecretBox('a test secret', 'backups');
        const samples = [
            box.seal({ a: 1 }),
            legacy.seal({ a: 1 }),
            'v2.0123456789abcdef.rest',
            'v2.0123456789ABCDEF.rest',
            'v2.0123456789abcde.rest',
            'v2.0123456789abcdefg.rest',
            'v1',
            'plain text',
            '',
        ];
        const db = new DatabaseSync(':memory:');
        cleanups.push(() => db.close());
        for (const sealed of samples) {
            const { keyId } = db.prepare(`SELECT ${sealedKeySql('?1')} AS keyId`).get(sealed) as {
                keyId: string | null;
            };
            expect(keyId ?? undefined).toBe(box.valueKey(sealed));
        }
    });

    it('readCopyFacts reads what the synchronous walk reads', async () => {
        const dir = tempDir();
        const replica = join(dir, 'replica');
        const database = join(dir, 'app.db');
        for (const [level, names] of [
            ['0', ['0000000000000001-0000000000000001.ltx', '0000000000000002-0000000000000002.ltx']],
            ['1', ['0000000000000001-0000000000000002.ltx']],
        ] as const) {
            mkdirSync(join(replica, 'ltx', level), { recursive: true });
            names.forEach((name, n) => {
                const file = join(replica, 'ltx', level, name);
                writeFileSync(file, 'x');
                utimesSync(file, new Date(1_000_000 + n * 1000), new Date(1_000_000 + n * 1000 + Number(level)));
            });
        }
        writeFileSync(database, '');
        writeFileSync(`${database}-wal`, 'wal bytes');
        expect(await readCopyFacts(replica, database)).toEqual(readCopyFactsSync(replica, database));
        expect(await readCopyFacts(join(dir, 'none'), join(dir, 'none.db'))).toEqual({});
    });
});
