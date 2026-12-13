import { randomBytes } from 'node:crypto';
import {
    existsSync,
    mkdirSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    rmSync,
    statSync,
    writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { afterEach, expect, it } from 'vitest';

import { backupDatabase, pruneBackups } from '@socio/data/backup';
import { openFile } from '@socio/foundation/keys/sealed-files';
import { SecretBox } from '@socio/foundation/keys/secret-box';

import { BACKUP_CONTEXT } from '../src/server/backup/backup-offsite.js';
import { runBackup } from '../src/server/backup/backup-service.js';
import type { BackupSettings } from '../src/server/backup/contract.js';
import { localSealer, openLocalBackup, sealLocalBackups } from '../src/server/backup/local-seal.js';
import { keptRunStamps } from '../src/server/backup/plugin-store.js';
import { S3ObjectStore } from '../src/server/storage/s3-store.js';
import { checkRequest } from '../src/updater/updater.js';

import { startFakeS3 } from './fixtures/fake-s3.js';
import { memoryTmpdir } from './helpers/memory-tmpdir.js';

const SECRET = 'local-seal-test-secret-0123456789';
const KEY = randomBytes(32);
const KEYS = { current: KEY, legacy: SECRET };
const SQLITE_HEADER = Buffer.from('SQLite format 3\0', 'latin1');

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
    for (const fn of cleanup.splice(0).reverse()) {
        await fn();
    }
});
const scratch = () => {
    const dir = mkdtempSync(join(memoryTmpdir(), 'cb-local-seal-'));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    return dir;
};

/** A database with a row, and one person's dataset with a row. */
function workspace() {
    const dir = scratch();
    const database = join(dir, 'brain.sqlite');
    const db = new DatabaseSync(database);
    db.exec("CREATE TABLE notes (body TEXT); INSERT INTO notes VALUES ('in the database')");
    db.close();
    const userData = join(dir, 'userdata');
    mkdirSync(join(userData, 'alice', 'datasets'), { recursive: true });
    const dataset = new DatabaseSync(join(userData, 'alice', 'datasets', 'ds1.sqlite'));
    dataset.exec("CREATE TABLE rows (body TEXT); INSERT INTO rows VALUES ('in the dataset')");
    dataset.close();
    return { dir, database, userData, backups: join(dir, 'backups') };
}
const settingsOf = (directory: string, more: Partial<BackupSettings> = {}): BackupSettings => ({
    directory,
    keep: 14,
    localKeep: 3,
    sealLocal: true,
    intervalHours: 24,
    ...more,
});
const at = (second: number) => new Date(Date.UTC(2026, 10, 30, 12, 0, second));
const head = (path: string) => readFileSync(path).subarray(0, 16);
const read = (path: string, sql: string) => {
    const db = new DatabaseSync(path, { readOnly: true });
    try {
        return db.prepare(sql).get();
    } finally {
        db.close();
    }
};

it('seals a new backup on disk: no SQLite header in the database or dataset copies', async () => {
    const w = workspace();
    const result = await runBackup({
        databasePath: w.database,
        userDataDir: w.userData,
        settings: settingsOf(w.backups),
        keys: KEYS,
        now: at(0),
    });
    expect(result.database).toMatch(/company-brain-20261130-120000\.sqlite\.sealed$/);
    const sealed = readFileSync(result.database);
    expect(sealed.subarray(0, 4).toString('ascii')).toBe('CBF2');
    expect(sealed.includes(SQLITE_HEADER)).toBe(false);
    expect(sealed.includes(Buffer.from('in the database'))).toBe(false);
    expect(statSync(result.database).mode & 0o777).toBe(0o600);
    const datasets = join(result.userdata, 'alice', 'datasets');
    expect(readdirSync(datasets)).toEqual(['ds1.sqlite.sealed']);
    expect(head(join(datasets, 'ds1.sqlite.sealed')).includes(SQLITE_HEADER)).toBe(false);
    // Nothing plaintext or half-written left beside them.
    expect(readdirSync(w.backups).filter((name) => /\.sqlite$|\.partial$/.test(name))).toEqual([]);
    // The run's stamp, for the plugin snapshots that follow runs.
    expect(keptRunStamps(w.backups)).toEqual(['20261130-120000']);
});

it('seals the migrations’ backup at boot too', async () => {
    const w = workspace();
    const { path } = backupDatabase(w.database, w.backups, 3, at(0), { seal: localSealer(KEYS) });
    expect(path).toMatch(/\.sqlite\.sealed$/);
    expect(head(path).includes(SQLITE_HEADER)).toBe(false);
    expect(readdirSync(w.backups)).toEqual(['company-brain-20261130-120000.sqlite.sealed']);
    // The synchronous seal is the same format: it opens like the others.
    const restored = join(w.dir, 'restored.sqlite');
    await openLocalBackup(KEYS, path, restored);
    expect(read(restored, 'SELECT body FROM notes')).toEqual({ body: 'in the database' });
});

it('restores from a sealed local backup: the database and the userdata run', async () => {
    const w = workspace();
    const result = await runBackup({
        databasePath: w.database,
        userDataDir: w.userData,
        settings: settingsOf(w.backups),
        keys: KEYS,
        now: at(0),
    });
    const restored = join(w.dir, 'restored.sqlite');
    expect(await openLocalBackup(KEYS, result.database, restored)).toEqual({ kind: 'file', opened: 1, copied: 0 });
    expect(read(restored, 'SELECT body FROM notes')).toEqual({ body: 'in the database' });
    expect(read(restored, 'PRAGMA integrity_check')).toEqual({ integrity_check: 'ok' });

    const userdata = join(w.dir, 'restored-userdata');
    const opened = await openLocalBackup(KEYS, result.userdata, userdata);
    expect(opened).toMatchObject({ kind: 'directory', opened: 1 });
    expect(read(join(userdata, 'alice', 'datasets', 'ds1.sqlite'), 'SELECT body FROM rows')).toEqual({
        body: 'in the dataset',
    });
    // Never over something already there.
    await expect(openLocalBackup(KEYS, result.database, restored)).rejects.toThrow(/already exists/);
    // A sealed dataset whose header is damaged fails the restore; it is never copied as it is.
    const dataset = join(result.userdata, 'alice', 'datasets', 'ds1.sqlite.sealed');
    const bytes = readFileSync(dataset);
    bytes[0] ^= 0xff;
    writeFileSync(dataset, bytes);
    await expect(openLocalBackup(KEYS, result.userdata, join(w.dir, 'damaged-userdata'))).rejects.toThrow(/damaged/);
    expect(existsSync(join(w.dir, 'damaged-userdata'))).toBe(false);
    expect(existsSync(join(w.dir, 'damaged-userdata.partial'))).toBe(false);
});

it('still lists and restores a plaintext local backup from before sealing', async () => {
    const w = workspace();
    const legacy = await runBackup({
        databasePath: w.database,
        userDataDir: w.userData,
        settings: settingsOf(w.backups, { sealLocal: false }),
        now: at(0),
    });
    expect(legacy.database).toMatch(/\.sqlite$/);
    expect(head(legacy.database).equals(SQLITE_HEADER)).toBe(true);
    const sealed = await runBackup({
        databasePath: w.database,
        userDataDir: w.userData,
        settings: settingsOf(w.backups),
        keys: KEYS,
        now: at(1),
    });
    // Both runs are listed, plaintext and sealed alike.
    expect(keptRunStamps(w.backups)).toEqual(['20261130-120000', '20261130-120001']);
    // Restored as it is, no key needed.
    const restored = join(w.dir, 'restored.sqlite');
    expect(await openLocalBackup(undefined, legacy.database, restored)).toEqual({ kind: 'file', opened: 0, copied: 1 });
    expect(read(restored, 'SELECT body FROM notes')).toEqual({ body: 'in the database' });
    const userdata = join(w.dir, 'restored-userdata');
    expect(await openLocalBackup(undefined, legacy.userdata, userdata)).toMatchObject({ opened: 0 });
    expect(read(join(userdata, 'alice', 'datasets', 'ds1.sqlite'), 'SELECT body FROM rows')).toEqual({
        body: 'in the dataset',
    });
    // Pruning counts both kinds as runs: the plaintext one is older, so it goes first.
    await pruneBackups(w.backups, 1);
    expect(existsSync(legacy.database)).toBe(false);
    expect(existsSync(sealed.database)).toBe(true);
});

it('keeps 3 runs locally and BACKUP_KEEP off-site, sending sealed copies as stored', async () => {
    const w = workspace();
    const fake = await startFakeS3({ region: 'eu-west-1' });
    cleanup.push(() => fake.close());
    const settings = settingsOf(w.backups, {
        keep: 14,
        offsite: { ...fake.settings({ bucket: 'brain-offsite' }), prefix: 'cb/' },
    });
    const offsiteStore = new S3ObjectStore(settings.offsite!, { backoffMs: 1 });
    let last;
    for (let second = 0; second < 5; second++) {
        last = await runBackup({
            databasePath: w.database,
            userDataDir: w.userData,
            settings,
            offsiteStore,
            keys: KEYS,
            now: at(second),
        });
        expect(last.offsiteError).toBeUndefined();
    }
    const local = readdirSync(w.backups)
        .filter((name) => /^(company-brain-|userdata-)/.test(name))
        .sort();
    expect(local).toEqual([
        'company-brain-20261130-120002.sqlite.sealed',
        'company-brain-20261130-120003.sqlite.sealed',
        'company-brain-20261130-120004.sqlite.sealed',
        'userdata-20261130-120002',
        'userdata-20261130-120003',
        'userdata-20261130-120004',
    ]);
    const listed = await offsiteStore.list('cb/snapshots/');
    const snapshots = new Set(listed.keys.map(({ key }) => key.split('/')[2]));
    expect(snapshots.size).toBe(5);
    // The off-site database is the local sealed file, byte for byte, and opens.
    const remote = await offsiteStore.get('cb/snapshots/20261130-120004/company-brain.sqlite.sealed');
    expect(Buffer.from(remote!).equals(readFileSync(last!.database))).toBe(true);
    const dataset = await offsiteStore.get('cb/snapshots/20261130-120004/userdata/alice/datasets/ds1.sqlite.sealed');
    expect(dataset).toBeDefined();
    const box = new SecretBox(KEYS, 'backups');
    expect(box.openBytes(dataset!, BACKUP_CONTEXT).subarray(0, 16).equals(SQLITE_HEADER)).toBe(true);
});

it('seals plaintext local backups in place, checking each round trip before removing the plaintext', async () => {
    const w = workspace();
    for (const second of [0, 1]) {
        await runBackup({
            databasePath: w.database,
            userDataDir: w.userData,
            settings: settingsOf(w.backups, { sealLocal: false }),
            now: at(second),
        });
    }
    const before = readFileSync(join(w.backups, 'company-brain-20261130-120000.sqlite'));
    // A dry run lists, changes nothing.
    const dry = await sealLocalBackups({ directory: w.backups, keys: KEYS, apply: false });
    expect(dry.found).toEqual([
        'company-brain-20261130-120000.sqlite',
        'company-brain-20261130-120001.sqlite',
        'userdata-20261130-120000/alice/datasets/ds1.sqlite',
        'userdata-20261130-120001/alice/datasets/ds1.sqlite',
    ]);
    expect(dry.sealed).toEqual([]);
    expect(existsSync(join(w.backups, 'company-brain-20261130-120000.sqlite'))).toBe(true);

    const applied = await sealLocalBackups({ directory: w.backups, keys: KEYS, apply: true });
    expect(applied.sealed).toEqual(dry.found);
    expect(applied.failed).toEqual([]);
    expect(readdirSync(w.backups).filter((name) => /\.sqlite$|\.partial$|^\.seal-local$/.test(name))).toEqual([]);
    expect(readdirSync(join(w.backups, 'userdata-20261130-120000', 'alice', 'datasets'))).toEqual([
        'ds1.sqlite.sealed',
    ]);
    // The sealed file opens to the very bytes it replaced.
    const opened = join(w.dir, 'opened.sqlite');
    await openLocalBackup(KEYS, join(w.backups, 'company-brain-20261130-120000.sqlite.sealed'), opened);
    expect(readFileSync(opened).equals(before)).toBe(true);
    // Nothing left to seal.
    expect((await sealLocalBackups({ directory: w.backups, keys: KEYS, apply: true })).found).toEqual([]);
});

it('keeps the plaintext when a sealed copy doesn’t open to the same bytes', async () => {
    const w = workspace();
    const legacy = await runBackup({
        databasePath: w.database,
        userDataDir: w.userData,
        settings: settingsOf(w.backups, { sealLocal: false }),
        now: at(0),
    });
    const before = readFileSync(legacy.database);
    const box = new SecretBox(KEYS, 'backups');
    const result = await sealLocalBackups({
        directory: w.backups,
        keys: KEYS,
        apply: true,
        // The check opens something else: one byte flipped.
        openForCheck: async (input, output) => {
            await openFile(box, input, output, BACKUP_CONTEXT);
            const bytes = readFileSync(output);
            bytes[bytes.length - 1] ^= 1;
            writeFileSync(output, bytes);
        },
    });
    expect(result.sealed).toEqual([]);
    expect(result.failed).toEqual([
        { file: 'company-brain-20261130-120000.sqlite', reason: 'The sealed copy didn’t open to the same bytes.' },
        {
            file: 'userdata-20261130-120000/alice/datasets/ds1.sqlite',
            reason: 'The sealed copy didn’t open to the same bytes.',
        },
    ]);
    // The plaintext stays, and no sealed or half-sealed copy is left.
    expect(readFileSync(legacy.database).equals(before)).toBe(true);
    expect(readdirSync(w.backups).filter((name) => name.includes('.sealed') || name === '.seal-local')).toEqual([]);
    expect(readdirSync(join(legacy.userdata, 'alice', 'datasets'))).toEqual(['ds1.sqlite']);
});

it('fails clearly without the data key, with another key, or on a damaged file', async () => {
    const w = workspace();
    const result = await runBackup({
        databasePath: w.database,
        userDataDir: w.userData,
        settings: settingsOf(w.backups),
        keys: KEYS,
        now: at(0),
    });
    const out = (name: string) => join(w.dir, name);
    await expect(openLocalBackup(undefined, result.database, out('a.sqlite'))).rejects.toThrow(
        /This backup is sealed: set DATA_ENCRYPTION_KEY/,
    );
    const other = { current: randomBytes(32), legacy: SECRET };
    await expect(openLocalBackup(other, result.database, out('b.sqlite'))).rejects.toThrow(
        /sealed under data key [0-9a-f]{16}, which isn't DATA_ENCRYPTION_KEY or DATA_ENCRYPTION_KEY_PREVIOUS/,
    );
    // The old key as the previous one opens it (a rotation).
    await openLocalBackup({ ...other, previous: KEY }, result.database, out('c.sqlite'));
    expect(read(out('c.sqlite'), 'SELECT body FROM notes')).toEqual({ body: 'in the database' });
    const damaged = readFileSync(result.database);
    damaged[damaged.length - 1] ^= 1;
    writeFileSync(out('damaged.sealed'), damaged);
    await expect(openLocalBackup(KEYS, out('damaged.sealed'), out('d.sqlite'))).rejects.toThrow(/damaged/);
    expect(existsSync(out('d.sqlite'))).toBe(false);
    writeFileSync(out('junk'), 'not a backup');
    await expect(openLocalBackup(KEYS, out('junk'), out('e.sqlite'))).rejects.toThrow(/isn’t a backup/);
    // A run that should seal refuses without the key, and leaves nothing behind.
    await expect(
        runBackup({
            databasePath: w.database,
            userDataDir: w.userData,
            settings: settingsOf(w.backups),
            now: at(1),
        }),
    ).rejects.toThrow('Sealed local backups need DATA_ENCRYPTION_KEY.');
    expect(keptRunStamps(w.backups)).toEqual(['20261130-120000']);
    // The seal-local command needs it too, and leaves the plaintext as it is.
    const { path: plain } = backupDatabase(w.database, w.backups, 3, at(2));
    await expect(sealLocalBackups({ directory: w.backups, keys: { legacy: SECRET }, apply: true })).rejects.toThrow(
        'Sealing local backups needs DATA_ENCRYPTION_KEY.',
    );
    expect(head(plain).equals(SQLITE_HEADER)).toBe(true);
});

it('lets the updater accept a sealed pre-update backup', () => {
    const now = Date.now();
    const request = checkRequest(
        {
            target: 'v0.22.0',
            from: '0.21.0',
            requestedBy: 'olga',
            backup: {
                database: 'company-brain-20261130-120000.sqlite.sealed',
                userdata: 'userdata-20261130-120000',
                offsite: true,
                at: now,
            },
        },
        now,
        60_000,
    );
    expect(request.backup.database).toBe('company-brain-20261130-120000.sqlite.sealed');
});

it('forwards the local backup settings into the stack’s app container', () => {
    const compose = readFileSync(join(import.meta.dirname, '..', '.docker', 'compose.yml'), 'utf8');
    expect(compose).toContain('BACKUP_KEEP: ${BACKUP_KEEP:-14}');
    expect(compose).toContain('BACKUP_LOCAL_KEEP: ${BACKUP_LOCAL_KEEP:-3}');
    // Empty means the default: sealed with a data key.
    expect(compose).toContain('BACKUP_LOCAL_SEAL: ${BACKUP_LOCAL_SEAL:-}');
});
