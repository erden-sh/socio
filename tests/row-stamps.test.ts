import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Worker } from 'node:worker_threads';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { backupUserData } from '@socio/data/backup';
import { errorParamsOf } from '@socio/foundation/http/error-body';
import { rowChanges } from '@socio/shared/dataset-views/contract';
import { parseStamp, STAMP_GENERATION } from '@socio/shared/dataset-views/schema';

import { DatasetEngine, STAMP_BACKFILL_CHUNK } from '../src/server/dataspace/engine.js';
import { QueryRunner } from '../src/server/dataspace/query-runner.js';

import { exported } from './support/exported.js';
import { copyOf, dropTables } from './support/move-tables.js';

// CB-451 step 3b: row stamps, a per-file sequence that never goes back, a
// generation a restore replaces, tombstones, and `changes?since=`.

const MB = 1024 * 1024;
let dir: string;
let runner: QueryRunner;
let engine: DatasetEngine;
let n = 0;

beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'cb-row-stamps-'));
    runner = new QueryRunner();
    engine = new DatasetEngine(runner);
});
afterAll(() => {
    runner.close();
    rmSync(dir, { recursive: true, force: true });
});

const customers = {
    table: 'customers',
    columns: [
        { name: 'id', type: 'TEXT' as const, primaryKey: true },
        { name: 'name', type: 'TEXT' as const },
        { name: 'city', type: 'TEXT' as const },
    ],
};
/** A new dataset file with Acme's customers table. */
function file(table: Parameters<DatasetEngine['createTable']>[1] = customers) {
    const path = join(dir, `d${++n}.sqlite`);
    engine.create(path);
    engine.createTable(path, table, 10 * MB);
    return path;
}
const value = (token: string) => parseStamp(token)!.value;
const generation = (token: string) => parseStamp(token)!.generation;
const upsert = (path: string, rows: Array<Record<string, unknown>>) =>
    engine.insert(path, 'customers', rows, 10 * MB, ['id'], { writer: 'ada' });
const changes = (path: string, since: string, options: { cursor?: string; limit?: number } = {}) => {
    const page = engine.changes(path, 'customers', since, options);
    // Every answer is the shared contract's (#653).
    rowChanges.parse({ schema: 1, ...page });
    return page;
};

const RESERVE = 64 * MB;

/** Free space that falls as the file (and its journal) grows: `room` bytes at the start. */
function diskModel(path: string, room: number, elsewhere = 0) {
    const size = () =>
        [path, `${path}-wal`, `${path}-journal`].reduce(
            (sum, name) => sum + (existsSync(name) ? statSync(name).size : 0),
            0,
        );
    const start = size();
    let lowest = Infinity;
    let taken = 0;
    const now = () => room - (size() - start) - taken;
    return {
        free: () => {
            // Other writers use the disk too: each look finds `elsewhere` bytes gone.
            taken += elsewhere;
            lowest = Math.min(lowest, now());
            return now();
        },
        lowest: () => lowest,
        now,
    };
}

/**
 * Watches each backfill transaction of `path`. A worker thread stats the database
 * file plus its -journal and -wal files in a tight loop (the main thread blocks
 * during COMMIT, so it can't), and records the largest total it saw. `peaks` is,
 * per batch, that peak less what the files held at BEGIN, through COMMIT; `margins`
 * the free space each batch was admitted on (`engine.onStampBatch`).
 * With a disk `model`, `lowest` is the least free space seen through the batches.
 * `failOn`: the nth stamp insert (1-based) throws SQLite's disk-full error.
 */
function watchBatches(path: string, failOn = 0, model?: { now: () => number }) {
    const proto = DatabaseSync.prototype as unknown as {
        exec: (sql: string) => unknown;
        prepare: (sql: string) => { run: (...args: unknown[]) => unknown };
    };
    const exec = proto.exec;
    const prepare = proto.prepare;
    const files = [path, `${path}-wal`, `${path}-journal`];
    const bytes = () => files.reduce((sum, name) => sum + (existsSync(name) ? statSync(name).size : 0), 0);
    const shared = new SharedArrayBuffer(24);
    const max = new Float64Array(shared, 0, 1);
    const control = new Int32Array(shared, 8, 4);
    const worker = new Worker(
        `const { workerData } = require('node:worker_threads');
        const { statSync } = require('node:fs');
        const max = new Float64Array(workerData.shared, 0, 1);
        const control = new Int32Array(workerData.shared, 8, 4);
        Atomics.store(control, 1, 1);
        Atomics.notify(control, 1);
        while (Atomics.load(control, 0) === 0) {
            let total = 0;
            for (const name of workerData.files) {
                const stat = statSync(name, { throwIfNoEntry: false });
                if (stat) total += stat.size;
            }
            if (total > max[0]) max[0] = total;
        }`,
        { eval: true, workerData: { shared, files } },
    );
    Atomics.wait(control, 1, 0, 5000);
    let began = 0;
    let inserts = 0;
    let stamped = false;
    const peaks: number[] = [];
    const margins: number[] = [];
    let lowest = Infinity;
    engine.onStampBatch = (margin) => {
        margins.push(margin);
    };
    proto.exec = function (this: DatabaseSync, sql: string) {
        if (sql === 'BEGIN IMMEDIATE') {
            began = bytes();
            max[0] = 0;
        }
        if (sql === 'COMMIT' && began && stamped) {
            stamped = false;
            lowest = Math.min(lowest, model?.now() ?? Infinity);
            const result = exec.call(this, sql);
            peaks.push(Math.max(max[0], bytes()) - began);
            lowest = Math.min(lowest, model?.now() ?? Infinity);
            return result;
        }
        return exec.call(this, sql);
    };
    proto.prepare = function (this: DatabaseSync, sql: string) {
        const statement = prepare.call(this, sql);
        if (/INSERT INTO "_stamps_[^"]+".*DO NOTHING/.test(sql)) {
            const run = statement.run.bind(statement);
            statement.run = (...args: unknown[]) => {
                stamped = true;
                if (failOn && ++inserts === failOn) {
                    throw new Error('SQLITE_FULL: database or disk is full');
                }
                return run(...args);
            };
        }
        return statement;
    };
    return {
        peaks,
        margins,
        lowest: () => lowest,
        stop: () => {
            proto.exec = exec;
            proto.prepare = prepare;
            delete engine.onStampBatch;
            Atomics.store(control, 0, 1);
            void worker.terminate();
        },
    };
}

/** Every batch's measured peak stayed within the free space it was admitted on. */
function expectWithinMargins(watch: ReturnType<typeof watchBatches>) {
    expect(watch.peaks.length).toBeGreaterThan(0);
    expect(watch.margins.length).toBe(watch.peaks.length);
    watch.peaks.forEach((peak, index) => expect(peak).toBeLessThanOrEqual(watch.margins[index]!));
}

describe('the stamp sequence', () => {
    it('takes one value per write and never goes back, across restarts and history prunes', async () => {
        const path = file();
        const start = engine.stampToken(path);
        expect(STAMP_GENERATION.test(generation(start))).toBe(true);
        upsert(path, [{ id: 'c1', name: 'Acme', city: 'Lisbon' }]);
        const one = engine.stampToken(path);
        expect(value(one)).toBe(value(start) + 1);
        // A write of many rows is one stamp.
        upsert(path, [
            { id: 'c2', name: 'Acme Labs', city: 'Porto' },
            { id: 'c3', name: 'Acme Works', city: 'Faro' },
        ]);
        expect(value(engine.stampToken(path))).toBe(value(one) + 1);
        // Replace and delete rows, so history and `_writes` fill, then prune
        // all of it: the next write id is `max(id) + 1` again, the stamp isn't.
        upsert(path, [{ id: 'c1', name: 'Acme Inc', city: 'Lisbon' }]);
        engine.deleteRows(path, 'customers', [2], { writer: 'ada' });
        // A write that keeps no history: `_writes` gets no row for it.
        upsert(path, [{ id: 'c5', name: 'Ada', city: 'Faro' }]);
        const before = engine.stampToken(path);
        const writeIds = () => {
            const db = new DatabaseSync(path, { readOnly: true });
            try {
                return db.prepare('SELECT count(*) AS n, coalesce(max(id), 0) AS max FROM _writes').get() as {
                    n: number;
                    max: number;
                };
            } finally {
                db.close();
            }
        };
        const used = writeIds().max;
        expect(used).toBeGreaterThan(1);
        const pruned = await engine.pruneHistory(path, Date.now() + 1000, { now: Date.now() + 2 * 86_400_000 });
        expect(pruned.writes).toBeGreaterThan(0);
        // Nothing is left, so the next write id is one a pruned write had.
        expect(writeIds()).toEqual({ n: 0, max: 0 });
        // A restart: a new engine and runner on the same file.
        const later = new QueryRunner();
        try {
            const restarted = new DatasetEngine(later);
            expect(restarted.stampToken(path)).toBe(before);
            restarted.insert(path, 'customers', [{ id: 'c4', name: 'Acme East', city: 'Braga' }], 10 * MB, undefined, {
                writer: 'ada',
            });
            const after = restarted.stampToken(path);
            expect(generation(after)).toBe(generation(before));
            expect(value(after)).toBe(value(before) + 1);
            // The pruned history's writes are still in the changes.
            const page = changes(path, one);
            expect(page.upserts.map((row) => row.key).sort()).toEqual(['"c1"', '"c3"', '"c4"', '"c5"']);
            expect(page.deleted.map((row) => row.key)).toEqual(['"c2"']);
            expect(page.token).toBe(after);
        } finally {
            later.close();
        }
    });

    it('gives concurrent writers one value each, in commit order', async () => {
        const path = file();
        const start = value(engine.stampToken(path));
        const writers = Array.from({ length: 6 }, (_, i) =>
            engine.batch(
                path,
                [
                    [
                        {
                            sql: 'INSERT INTO customers (id, name, city) VALUES (?, ?, ?)',
                            params: [`b${i}`, 'Acme', 'Lisbon'],
                        },
                    ],
                ],
                10 * MB,
                { writer: `ada-${i}`, allowDelete: false, timeoutMs: 10_000 },
            ),
        );
        // In-process writes between the batches. Under load a writer may give
        // up waiting for the lock ("database is locked"); one that does keeps
        // nothing and takes no stamp, so only the committed ones are counted.
        let committed = 0;
        for (let i = 0; i < 3; i++) {
            try {
                upsert(path, [{ id: `w${i}`, name: 'Acme', city: 'Porto' }]);
                committed++;
            } catch (error) {
                expect(String(error)).toMatch(/locked|busy/i);
            }
        }
        for (const outcome of await Promise.allSettled(writers)) {
            if (outcome.status === 'fulfilled') {
                committed++;
            } else {
                expect(String(outcome.reason)).toMatch(/locked|busy/i);
            }
        }
        expect(committed).toBeGreaterThan(1);
        const token = engine.stampToken(path);
        expect(value(token)).toBe(start + committed);
        const page = changes(path, `${generation(token)}.${start}`);
        const stamps = page.upserts.map((row) => value(row.stamp));
        // One distinct stamp per committed write, each in the sequence, no gap.
        expect(page.upserts).toHaveLength(committed);
        expect(new Set(stamps).size).toBe(committed);
        expect(stamps).toEqual([...stamps].sort((a, b) => a - b));
        expect(Math.min(...stamps)).toBe(start + 1);
        expect(Math.max(...stamps)).toBe(start + committed);
    });
});

describe('changes?since=', () => {
    it('answers inserts, updates and tombstones in stamp order, with all fields, history or not', () => {
        for (const history of [true, false]) {
            const path = file({ ...customers, history });
            const t0 = engine.stampToken(path);
            upsert(path, [
                { id: 'c1', name: 'Acme', city: 'Lisbon' },
                { id: 'c2', name: 'Acme Labs', city: 'Porto' },
            ]);
            const t1 = engine.stampToken(path);
            upsert(path, [{ id: 'c1', name: 'Acme Inc', city: 'Lisbon' }]);
            engine.deleteRows(path, 'customers', [2], { writer: 'ada' });
            // The same values again change nothing, so take no stamp on the row.
            upsert(path, [{ id: 'c1', name: 'Acme Inc', city: 'Lisbon' }]);
            const all = changes(path, t0);
            expect(all.upserts).toEqual([
                {
                    key: '"c1"',
                    stamp: `${generation(t0)}.${value(t1) + 1}`,
                    values: { id: 'c1', name: 'Acme Inc', city: 'Lisbon' },
                },
            ]);
            expect(all.deleted).toEqual([{ key: '"c2"', stamp: `${generation(t0)}.${value(t1) + 2}` }]);
            expect(all.next).toBeNull();
            expect(all.token).toBe(engine.stampToken(path));
            // Nothing after the last token.
            expect(changes(path, all.token)).toMatchObject({ upserts: [], deleted: [], next: null });
            // A deleted row inserted again is live again, with the new stamp.
            upsert(path, [{ id: 'c2', name: 'Acme Labs', city: 'Faro' }]);
            const back = changes(path, all.token);
            expect(back.deleted).toEqual([]);
            expect(back.upserts.map((row) => [row.key, row.values.city])).toEqual([['"c2"', 'Faro']]);
        }
    });

    it('sends a changed primary key as a tombstone of the old key and the new row', async () => {
        const path = file();
        upsert(path, [{ id: 'c1', name: 'Acme', city: 'Lisbon' }]);
        const t = engine.stampToken(path);
        await engine.batch(path, [[{ sql: "UPDATE customers SET id = 'c9' WHERE id = 'c1'", params: [] }]], 10 * MB, {
            writer: 'ada',
            allowDelete: false,
            timeoutMs: 10_000,
        });
        const page = changes(path, t);
        expect(page.deleted.map((row) => row.key)).toEqual(['"c1"']);
        expect(page.upserts.map((row) => row.key)).toEqual(['"c9"']);
    });

    it('writes composite and numeric keys as the wire’s JCS row keys', () => {
        const path = file({
            table: 'customers',
            columns: [
                { name: 'region', type: 'TEXT', primaryKey: true },
                { name: 'n', type: 'INTEGER', primaryKey: true },
                { name: 'name', type: 'TEXT' },
            ],
        });
        const t = engine.stampToken(path);
        engine.insert(path, 'customers', [{ region: 'eu', n: 7, name: 'Acme' }], 10 * MB);
        expect(changes(path, t).upserts.map((row) => row.key)).toEqual(['["eu",7]']);
        const ints = file({
            table: 'customers',
            columns: [
                { name: 'id', type: 'INTEGER', primaryKey: true },
                { name: 'logo', type: 'BLOB' },
            ],
        });
        const u = engine.stampToken(ints);
        engine.insert(ints, 'customers', [{ id: 42, logo: { $blob: 'AAE=' } }], 10 * MB);
        expect(changes(ints, u).upserts).toEqual([
            { key: '42', stamp: `${generation(u)}.${value(u) + 1}`, values: { id: 42, logo: { $blob: true } } },
        ]);
    });

    it('answers resync, never an empty page, once a key can’t be named on the wire (blob or NULL)', async () => {
        for (const key of ["x'0102'", 'NULL']) {
            const path = file({
                table: 'customers',
                columns: [
                    { name: 'id', type: 'BLOB', primaryKey: true },
                    { name: 'name', type: 'TEXT' },
                ],
            });
            const t = engine.stampToken(path);
            await engine.batch(
                path,
                [[{ sql: `INSERT INTO customers (id, name) VALUES (${key}, 'Acme')`, params: [] }]],
                10 * MB,
                { writer: 'ada', allowDelete: false, timeoutMs: 10_000 },
            );
            expect(changes(path, t), key).toMatchObject({ resync: true, upserts: [], deleted: [], next: null });
        }
    });

    it('answers resync for integer keys past 2^53, which a client would read as one another', async () => {
        for (const composite of [false, true]) {
            const path = file({
                table: 'customers',
                columns: [
                    { name: 'id', type: 'INTEGER', primaryKey: true },
                    ...(composite ? [{ name: 'region', type: 'TEXT' as const, primaryKey: true }] : []),
                    { name: 'name', type: 'TEXT' },
                ],
            });
            const t = engine.stampToken(path);
            await engine.batch(
                path,
                [
                    [
                        {
                            sql: `INSERT INTO customers (id, ${composite ? 'region, ' : ''}name) VALUES (9007199254740992, ${composite ? "'eu', " : ''}'Acme'), (9007199254740993, ${composite ? "'eu', " : ''}'Ada')`,
                            params: [],
                        },
                    ],
                ],
                10 * MB,
                { writer: 'ada', allowDelete: false, timeoutMs: 10_000 },
            );
            expect(changes(path, t)).toMatchObject({ resync: true, upserts: [], deleted: [] });
            const u = engine.stampToken(path);
            await engine.batch(
                path,
                [[{ sql: 'DELETE FROM customers WHERE id = 9007199254740993', params: [] }]],
                10 * MB,
                {
                    writer: 'ada',
                    allowDelete: true,
                    timeoutMs: 10_000,
                },
            );
            expect(changes(path, u)).toMatchObject({ resync: true, upserts: [], deleted: [] });
        }
        // At the edge of the safe range, keys are named exactly.
        const path = file({
            table: 'customers',
            columns: [
                { name: 'id', type: 'INTEGER', primaryKey: true },
                { name: 'name', type: 'TEXT' },
            ],
        });
        const t = engine.stampToken(path);
        engine.insert(path, 'customers', [{ id: Number.MAX_SAFE_INTEGER, name: 'Acme' }], 10 * MB);
        expect(changes(path, t).upserts.map((row) => row.key)).toEqual(['9007199254740991']);
    });

    it('keeps a blob key and the text that spells it apart', async () => {
        const path = file({
            table: 'customers',
            columns: [
                { name: 'id', type: 'BLOB', primaryKey: true },
                { name: 'name', type: 'TEXT' },
            ],
        });
        await engine.batch(
            path,
            [[{ sql: "INSERT INTO customers (id, name) VALUES (x'0102', 'Acme'), ('x:0102', 'Ada')", params: [] }]],
            10 * MB,
            { writer: 'ada', allowDelete: false, timeoutMs: 10_000 },
        );
        const db = new DatabaseSync(path, { readOnly: true });
        try {
            expect(db.prepare('SELECT count(*) AS n FROM _stamps_customers WHERE deleted = 0').get()).toEqual({ n: 2 });
        } finally {
            db.close();
        }
    });

    it('restamps every row when a column is added, since each row gains a field', () => {
        const path = file();
        upsert(path, [{ id: 'c1', name: 'Acme', city: 'Lisbon' }]);
        const t = engine.stampToken(path);
        engine.addColumn(path, 'customers', { name: 'tier', type: 'TEXT', default: 'gold' }, 10 * MB);
        const page = changes(path, t);
        expect(page.upserts.map((row) => [row.key, row.values.tier])).toEqual([['"c1"', 'gold']]);
        expect(page.token).toBe(engine.stampToken(path));
    });

    it('pages by stamp and key, splitting one write across answers', () => {
        const path = file();
        const t0 = engine.stampToken(path);
        upsert(
            path,
            Array.from({ length: 5 }, (_, i) => ({ id: `c${i}`, name: 'Acme', city: 'Lisbon' })),
        );
        upsert(path, [{ id: 'c9', name: 'Ada', city: 'Porto' }]);
        const first = changes(path, t0, { limit: 3 });
        expect(first.upserts.map((row) => row.key)).toEqual(['"c0"', '"c1"', '"c2"']);
        expect(first.next).not.toBeNull();
        // A client that stops here goes on from before the split write.
        expect(first.token).toBe(t0);
        // Writes between pages show up later, never lost.
        upsert(path, [{ id: 'c0', name: 'Acme Moved', city: 'Faro' }]);
        const second = changes(path, t0, { limit: 3, cursor: first.next! });
        expect(second.upserts.map((row) => row.key)).toEqual(['"c3"', '"c4"', '"c9"']);
        const third = changes(path, t0, { limit: 3, cursor: second.next! });
        expect(third.upserts.map((row) => [row.key, row.values.city])).toEqual([['"c0"', 'Faro']]);
        expect(third.next).toBeNull();
        expect(third.token).toBe(engine.stampToken(path));
        expect(() => engine.changes(path, 'customers', t0, { cursor: 'nope' })).toThrow(/cursor/);
        expect(() => engine.changes(path, 'customers', 'nope')).toThrow(/since/);
    });

    it('answers resync for tables without a primary key, and for analytical tables', () => {
        const path = file({ table: 'visits', columns: [{ name: 'note', type: 'TEXT' }] });
        engine.insert(path, 'visits', [{ note: 'Acme' }], 10 * MB);
        const t = engine.stampToken(path);
        expect(engine.changes(path, 'visits', t)).toEqual({
            token: t,
            resync: true,
            upserts: [],
            deleted: [],
            next: null,
        });
        engine.createAnalyticalTable(path, {
            table: 'events',
            kind: 'analytical',
            columns: [{ name: 'day', type: 'DATE', notNull: true }],
            partitionBy: { column: 'day', grain: 'day' },
        });
        const u = engine.stampToken(path);
        expect(value(u)).toBe(value(t) + 1);
        expect(engine.changes(path, 'events', u)).toMatchObject({ resync: true, upserts: [] });
        expect(() => engine.changes(path, 'nothing', u)).toThrow(/No table/);
    });

    it('reconciles from a token of another generation, past the file, or below the floor', async () => {
        const path = file();
        upsert(path, [{ id: 'c1', name: 'Acme', city: 'Lisbon' }]);
        const t = engine.stampToken(path);
        const g = generation(t);
        const reconcile = { token: t, reconcile: true, upserts: [], deleted: [], next: null };
        expect(changes(path, `other.${value(t) - 1}`)).toEqual(reconcile);
        expect(changes(path, `${g}.${value(t) + 5}`)).toEqual(reconcile);
        // A tombstone pruned: a token from before it can't learn of the delete.
        engine.deleteRows(path, 'customers', [1], { writer: 'ada' });
        upsert(path, [{ id: 'c2', name: 'Ada', city: 'Porto' }]);
        const deletedAt = value(t) + 1;
        const pruned = await engine.pruneHistory(path, null, { tombstonesBefore: Date.now() + 1000 });
        expect(pruned.tombstones).toBe(1);
        const now = engine.stampToken(path);
        expect(changes(path, t)).toEqual({ ...reconcile, token: now });
        // At the floor or above, it is answered: nothing it needs was pruned.
        expect(changes(path, `${g}.${deletedAt}`).upserts.map((row) => row.key)).toEqual(['"c2"']);
    });

    it('reconciles after a table is deleted, so a table made later under its name never mixes in', () => {
        const path = file();
        upsert(path, [{ id: 'c1', name: 'Acme', city: 'Lisbon' }]);
        const t = engine.stampToken(path);
        engine.deleteTable(path, 'customers');
        engine.createTable(path, customers, 10 * MB);
        upsert(path, [{ id: 'c2', name: 'Ada', city: 'Porto' }]);
        expect(changes(path, t)).toMatchObject({ reconcile: true, upserts: [] });
        const fresh = engine.stampToken(path);
        upsert(path, [{ id: 'c3', name: 'Ada', city: 'Faro' }]);
        expect(changes(path, fresh).upserts.map((row) => row.key)).toEqual(['"c3"']);
    });
});

describe('generations', () => {
    it('starts a new generation at each restore of a backup, and keeps the rows’ own stamps', async () => {
        // A data space as USER_DATA_DIR holds it.
        const root = join(dir, `space${++n}`);
        const datasets = join(root, 'ada', 'datasets');
        mkdirSync(datasets, { recursive: true });
        const path = join(datasets, 'acme.sqlite');
        engine.create(path);
        engine.createTable(path, customers, 10 * MB);
        upsert(path, [
            { id: 'c1', name: 'Acme', city: 'Lisbon' },
            { id: 'c2', name: 'Acme Labs', city: 'Porto' },
        ]);
        const atBackup = engine.stampToken(path);
        const g1 = generation(atBackup);
        const backups = join(dir, `backups${n}`);
        const backup = await backupUserData(root, backups, 3, new Date());
        // Live writes after the backup, seen by a client at `client`.
        upsert(path, [{ id: 'c2', name: 'Acme Labs', city: 'Faro' }]);
        upsert(path, [{ id: 'c3', name: 'Ada', city: 'Braga' }]);
        const client = engine.stampToken(path);
        const cachedC1 = changes(path, `${g1}.0`).upserts.find((row) => row.key === '"c1"')!.stamp;
        // Restore: the backup's file back in place.
        const restore = () => copyFileSync(join(backup.path, 'ada', 'datasets', 'acme.sqlite'), path);
        restore();
        const restored = engine.stampToken(path);
        const g2 = generation(restored);
        expect(g2).not.toBe(g1);
        expect(value(restored)).toBe(value(atBackup));
        // Writes past the client's token reuse numbers the old generation handed out.
        upsert(path, [{ id: 'c2', name: 'Acme Labs', city: 'Evora' }]);
        upsert(path, [{ id: 'c4', name: 'Ada', city: 'Faro' }]);
        expect(value(engine.stampToken(path))).toBe(value(client));
        expect(changes(path, client)).toMatchObject({ reconcile: true, upserts: [], deleted: [] });
        // From the new generation on, changes answer; the untouched row kept its stamp.
        const since = changes(path, restored);
        expect(since.upserts.map((row) => [row.key, row.values.city, generation(row.stamp)])).toEqual([
            ['"c2"', 'Evora', g2],
            ['"c4"', 'Faro', g2],
        ]);
        const db = new DatabaseSync(path, { readOnly: true });
        try {
            const stored = db
                .prepare(
                    "SELECT g.generation || '.' || s.stamp AS stamp FROM _stamps_customers s JOIN _stamp_generations g ON g.id = s.gen WHERE s.key = ?",
                )
                .get('["c1"]') as { stamp: string };
            expect(stored.stamp).toBe(cachedC1);
        } finally {
            db.close();
        }
        // The same backup restored again: another generation still.
        restore();
        const again = engine.stampToken(path);
        expect(generation(again)).not.toBe(g1);
        expect(generation(again)).not.toBe(g2);
    });

    it('gives a copy that is written on its own a generation of its own', () => {
        const path = file();
        upsert(path, [{ id: 'c1', name: 'Acme', city: 'Lisbon' }]);
        const target = join(dir, `copy${++n}.sqlite`);
        copyOf(path, target);
        expect(generation(engine.stampToken(target))).not.toBe(generation(engine.stampToken(path)));
        expect(value(engine.stampToken(target))).toBe(value(engine.stampToken(path)));
    });

    it('stamps a file from before row stamps on first use, every live row with the first value', async () => {
        const path = file();
        upsert(path, [
            { id: 'c1', name: 'Acme', city: 'Lisbon' },
            { id: 'c2', name: 'Ada', city: 'Porto' },
        ]);
        // Back to a file as the engine wrote it before stamps (user_version 1).
        const db = new DatabaseSync(path);
        for (const row of db
            .prepare("SELECT name FROM sqlite_master WHERE type='trigger' AND name GLOB '_keep_stamp_*'")
            .all()) {
            db.exec(`DROP TRIGGER "${String(row.name)}"`);
        }
        db.exec(
            'DROP TABLE _stamps_customers; DROP TABLE _stamp_seq; DROP TABLE _stamp_generations; ALTER TABLE _writer DROP COLUMN stampFloor; PRAGMA user_version=1;',
        );
        db.close();
        const token = engine.stampToken(path);
        expect(value(token)).toBe(1);
        await engine.stampsReady(path);
        const page = changes(path, `${generation(token)}.0`);
        expect(page.upserts.map((row) => [row.key, row.stamp])).toEqual([
            ['"c1"', token],
            ['"c2"', token],
        ]);
        upsert(path, [{ id: 'c1', name: 'Acme Inc', city: 'Lisbon' }]);
        expect(changes(path, token).upserts.map((row) => [row.key, value(row.stamp)])).toEqual([['"c1"', 2]]);
    });

    /** A file as the engine wrote it before row stamps, with `rows` customers. */
    function beforeStamps(rows: number) {
        const path = file();
        const db = new DatabaseSync(path);
        db.exec('BEGIN');
        const insert = db.prepare('INSERT INTO customers (id, name, city) VALUES (?, ?, ?)');
        for (let i = 0; i < rows; i++) {
            insert.run(`c${String(i).padStart(6, '0')}`, `Customer ${i}`, 'Lisbon');
        }
        db.exec('COMMIT');
        for (const row of db
            .prepare("SELECT name FROM sqlite_master WHERE type='trigger' AND name GLOB '_keep_stamp_*'")
            .all()) {
            db.exec(`DROP TRIGGER "${String(row.name)}"`);
        }
        db.exec(
            'DROP TABLE _stamps_customers; DROP TABLE _stamp_seq; DROP TABLE _stamp_generations; ALTER TABLE _writer DROP COLUMN stampFloor; PRAGMA user_version=1;',
        );
        db.close();
        return path;
    }
    const stampsCount = (path: string, table = 'customers') => {
        const db = new DatabaseSync(path, { readOnly: true });
        try {
            return (db.prepare('SELECT count(*) AS n FROM _stamps_' + table).get() as { n: number }).n;
        } finally {
            db.close();
        }
    };

    it('answers a changes read of an upgraded file with a coded preparing state while its rows are stamped in batches', async () => {
        const rows = STAMP_BACKFILL_CHUNK * 8 + 5;
        const path = beforeStamps(rows);
        // The install is the tables and triggers only: nothing is stamped on the request.
        const token = engine.stampToken(path);
        expect(value(token)).toBe(1);
        expect(stampsCount(path)).toBe(0);
        const percents: number[] = [];
        let page: ReturnType<typeof changes> | undefined;
        for (let i = 0; i < 1000 && !page; i++) {
            try {
                page = changes(path, `${generation(token)}.0`, { limit: 1 });
            } catch (error) {
                expect(error).toMatchObject({ status: 503, code: 'dataspace.stamps_preparing' });
                const { percent, done, total } = errorParamsOf(error) as {
                    percent: number;
                    done: number;
                    total: number;
                };
                expect(total).toBeGreaterThanOrEqual(done);
                percents.push(percent);
                // The server stays free between batches.
                await new Promise((resolve) => setImmediate(resolve));
            }
        }
        // Progress was seen part way, and only grew.
        expect(percents.some((percent) => percent > 0 && percent < 100)).toBe(true);
        expect(percents).toEqual([...percents].sort((a, b) => a - b));
        expect(page).toBeDefined();
        expect(stampsCount(path)).toBe(rows);
        // Every row is read once at the first value, in key order.
        let seen = 0;
        let next: string | null = null;
        do {
            const more: ReturnType<typeof changes> = changes(path, `${generation(token)}.0`, {
                limit: 5000,
                ...(next ? { cursor: next } : {}),
            });
            seen += more.upserts.length;
            expect(more.upserts.every((row) => value(row.stamp) === 1)).toBe(true);
            next = more.next;
        } while (next);
        expect(seen).toBe(rows);
    });

    it('shows progress by rows for a table past the count cap, from its rowids or its statistics, and never 100 before done', async () => {
        // A cap of 1,000 rows stands in for the real one: past it, each table's size is estimated.
        const small = new DatasetEngine(runner, 1000);
        const rows = STAMP_BACKFILL_CHUNK * 8 + 5;
        // Both files are made by this engine alone: no other engine's backfill stamps them first.
        const fixture = (create: string, table: string, analyze: boolean) => {
            const path = join(dir, `d${++n}.sqlite`);
            small.create(path);
            const db = new DatabaseSync(path);
            db.exec(create);
            db.exec('BEGIN');
            const insert = db.prepare(`INSERT INTO ${table} VALUES (?, ?)`);
            for (let i = 0; i < rows; i++) {
                insert.run(`k${String(i).padStart(6, '0')}`, 'v');
            }
            db.exec('COMMIT');
            if (analyze) {
                db.exec('ANALYZE');
            }
            db.close();
            return path;
        };
        const rowidTable = fixture('CREATE TABLE customers (id TEXT PRIMARY KEY, name TEXT)', 'customers', false);
        // A WITHOUT ROWID table has no rowids: its size comes from ANALYZE's statistics.
        const keyed = fixture('CREATE TABLE wide (k TEXT PRIMARY KEY, v TEXT) WITHOUT ROWID', 'wide', true);
        for (const [path, table] of [
            [rowidTable, 'customers'],
            [keyed, 'wide'],
        ] as const) {
            const token = small.stampToken(path);
            const seen: Array<{ percent: number; done: number; total: number }> = [];
            let answered = false;
            for (let i = 0; i < 1000 && !answered; i++) {
                try {
                    small.changes(path, table, `${generation(token)}.0`, { limit: 1 });
                    answered = true;
                } catch (error) {
                    expect(error).toMatchObject({ status: 503, code: 'dataspace.stamps_preparing' });
                    seen.push(errorParamsOf(error) as { percent: number; done: number; total: number });
                    await new Promise((resolve) => setImmediate(resolve));
                }
            }
            expect(answered).toBe(true);
            // One table, so by tables it would read 0 until the end: by rows it climbs part way.
            const percents = seen.map((step) => step.percent);
            expect(percents.some((percent) => percent > 0 && percent < 100)).toBe(true);
            expect(percents.every((percent) => percent <= 99)).toBe(true);
            expect(percents).toEqual([...percents].sort((a, b) => a - b));
            // The total is the estimate, not the cap.
            expect(seen.every((step) => step.total >= step.done && step.total >= rows)).toBe(true);
            expect(stampsCount(path, table)).toBe(rows);
        }
    });

    it('falls back to progress by tables when a capped table’s rowid span is past 2^53, and still finishes', async () => {
        const small = new DatasetEngine(runner, 1000);
        const rows = STAMP_BACKFILL_CHUNK * 4;
        // Made by this engine alone: no other engine's backfill stamps it first.
        const path = join(dir, `d${++n}.sqlite`);
        small.create(path);
        const db = new DatabaseSync(path);
        db.exec('CREATE TABLE customers (id INTEGER PRIMARY KEY, name TEXT)');
        db.exec('BEGIN');
        const insert = db.prepare('INSERT INTO customers (id, name) VALUES (?, ?)');
        // Rowids from -2^52 to 2^52: a span of 2^53 + 1, which no JavaScript number holds exactly.
        insert.run(-4503599627370496n, 'first');
        insert.run(4503599627370496n, 'last');
        for (let i = 1; i < rows - 1; i++) {
            insert.run(i, `Customer ${i}`);
        }
        db.exec('COMMIT');
        db.close();
        const token = small.stampToken(path);
        const percents: number[] = [];
        let answered = false;
        for (let i = 0; i < 1000 && !answered; i++) {
            try {
                small.changes(path, 'customers', `${generation(token)}.0`, { limit: 1 });
                answered = true;
            } catch (error) {
                expect(error).toMatchObject({ status: 503, code: 'dataspace.stamps_preparing' });
                percents.push((errorParamsOf(error) as { percent: number }).percent);
                await new Promise((resolve) => setImmediate(resolve));
            }
        }
        expect(answered).toBe(true);
        expect(stampsCount(path)).toBe(rows);
        // No estimate: one table, so by tables it reads 0 until done.
        expect(percents.length).toBeGreaterThan(0);
        expect(percents.every((percent) => percent === 0)).toBe(true);
    });

    it('keeps what writes stamp while the backfill is still going, and never overwrites a stamp', async () => {
        const path = beforeStamps(STAMP_BACKFILL_CHUNK * 3);
        const token = engine.stampToken(path);
        // Before the first batch: an edit, a new row and a delete.
        engine.insert(
            path,
            'customers',
            [
                { id: 'c000001', name: 'Renamed', city: 'Porto' },
                { id: 'zz', name: 'New', city: 'Faro' },
            ],
            10 * MB,
            ['id'],
            { writer: 'ada' },
        );
        engine.deleteRows(path, 'customers', [3]);
        await engine.stampsReady(path);
        const all: ReturnType<typeof changes> = { ...changes(path, `${generation(token)}.0`, { limit: 1000 }) };
        for (let next = all.next; next;) {
            const more = changes(path, `${generation(token)}.0`, { cursor: next, limit: 1000 });
            all.upserts.push(...more.upserts);
            all.deleted.push(...more.deleted);
            next = more.next;
        }
        const stamps = new Map(all.upserts.map((row) => [row.key, value(row.stamp)]));
        expect(stamps.get('"c000001"')).toBeGreaterThan(1);
        expect(stamps.get('"zz"')).toBeGreaterThan(1);
        expect(stamps.get('"c000000"')).toBe(1);
        expect(all.upserts.length).toBe(STAMP_BACKFILL_CHUNK * 3);
        expect(all.deleted.map((row) => row.key)).toEqual(['"c000002"']);
    });

    it('lets a row be edited mid-backfill, holds back only a read of a row still unstamped, and ends with every row stamped', async () => {
        const rows = STAMP_BACKFILL_CHUNK * 6;
        const path = beforeStamps(rows);
        const token = engine.stampToken(path);
        // Before the first batch: the edit succeeds and its row has its stamp now.
        upsert(path, [{ id: 'c000007', name: 'Edited', city: 'Porto' }]);
        const edited = engine.rowStamps(path, 'customers', [['c000007']]);
        expect(value([...edited.stamps.values()][0]!)).toBeGreaterThan(1);
        // A row nothing has stamped yet is read once the backfill reaches it.
        expect(() => engine.rowStamps(path, 'customers', [['c000008']])).toThrowError(
            expect.objectContaining({ status: 503, code: 'dataspace.stamps_preparing' }),
        );
        await engine.stampsReady(path);
        expect(engine.rowStamps(path, 'customers', [['c000008']]).stamps.size).toBe(1);
        expect(stampsCount(path)).toBe(rows);
        // Only the edit is newer than the backfill's stamp.
        expect(changes(path, `${generation(token)}.1`).upserts.map((row) => row.key)).toEqual(['"c000007"']);
    });

    /** An old file with tables `a` and `b` of 3 rows each, no stamps. */
    function twoTablesBeforeStamps() {
        const path = join(dir, `d${++n}.sqlite`);
        engine.create(path);
        for (const table of ['a', 'b']) {
            engine.createTable(
                path,
                {
                    table,
                    columns: [
                        { name: 'id', type: 'TEXT' as const, primaryKey: true },
                        { name: 'v', type: 'TEXT' as const },
                    ],
                },
                10 * MB,
            );
            engine.insert(
                path,
                table,
                [
                    { id: '1', v: 'x' },
                    { id: '2', v: 'y' },
                    { id: '3', v: 'z' },
                ],
                10 * MB,
                ['id'],
            );
        }
        const db = new DatabaseSync(path);
        for (const row of db
            .prepare("SELECT name FROM sqlite_master WHERE type='trigger' AND name GLOB '_keep_stamp_*'")
            .all()) {
            db.exec(`DROP TRIGGER "${String(row.name)}"`);
        }
        db.exec(
            'DROP TABLE _stamps_a; DROP TABLE _stamps_b; DROP TABLE _stamp_seq; DROP TABLE _stamp_generations; ALTER TABLE _writer DROP COLUMN stampFloor; PRAGMA user_version=1;',
        );
        db.close();
        return path;
    }

    it('unlists a table deleted or moved away before its stamps were built, so the dataset still gets ready', async () => {
        const deleted = twoTablesBeforeStamps();
        // The first thing done to the old file: a table is deleted.
        engine.deleteTable(deleted, 'a');
        await engine.stampsReady(deleted);
        const token = engine.stampToken(deleted);
        expect(token).toBeTruthy();
        expect(engine.rowStamps(deleted, 'b', [['1'], ['2'], ['3']]).stamps.size).toBe(3);
        const moved = twoTablesBeforeStamps();
        dropTables(moved, ['a']);
        await engine.stampsReady(moved);
        expect(engine.rowStamps(moved, 'b', [['1'], ['2'], ['3']]).stamps.size).toBe(3);
    });

    it('stamps a one-row table whose rowid is huge, and a WITHOUT ROWID table, whatever the free space says about rowids', async () => {
        for (const id of [1_000_000_000_000n, 9_007_199_254_740_993n]) {
            const path = file({
                table: 'customers',
                columns: [
                    { name: 'id', type: 'INTEGER', primaryKey: true },
                    { name: 'name', type: 'TEXT' },
                ],
            });
            const db = new DatabaseSync(path);
            db.exec(`INSERT INTO customers (id, name) VALUES (${id}, 'Ada')`);
            db.exec(
                'DROP TRIGGER IF EXISTS _keep_stamp_insert_customers; DROP TRIGGER IF EXISTS _keep_stamp_update_customers; DROP TRIGGER IF EXISTS _keep_stamp_delete_customers; DROP TABLE _stamps_customers; DROP TABLE _stamp_seq; DROP TABLE _stamp_generations; ALTER TABLE _writer DROP COLUMN stampFloor; PRAGMA user_version=1;',
            );
            db.close();
            const free = engine.freeBytes;
            engine.freeBytes = () => 1024 ** 3;
            try {
                engine.stampToken(path);
                await engine.stampsReady(path);
                expect(stampsCount(path)).toBe(1);
                expect(engine.rowStamps(path, 'customers', []).keys).toEqual(['id']);
            } finally {
                engine.freeBytes = free;
            }
        }
    });

    it('stops with no_space when the disk runs low between batches, for a WITHOUT ROWID table with long keys too', async () => {
        const path = join(dir, `d${++n}.sqlite`);
        engine.create(path);
        const db = new DatabaseSync(path);
        db.exec('CREATE TABLE wide (k TEXT PRIMARY KEY, v TEXT) WITHOUT ROWID');
        db.exec('BEGIN');
        const insert = db.prepare('INSERT INTO wide (k, v) VALUES (?, ?)');
        for (let i = 0; i < STAMP_BACKFILL_CHUNK * 12; i++) {
            insert.run(`${String(i).padStart(6, '0')}-${'k'.repeat(300)}`, 'v');
        }
        db.exec('COMMIT');
        db.close();
        // Free space falls as the file grows: the estimate before each batch ends the job.
        const free = engine.freeBytes;
        const model = diskModel(path, RESERVE + 90 * MB, 20 * MB);
        engine.freeBytes = model.free;
        try {
            engine.stampToken(path);
            await engine.stampsReady(path);
            expect(model.now()).toBeGreaterThan(0);
            expect(stampsCount(path, 'wide')).toBeGreaterThan(0);
            expect(stampsCount(path, 'wide')).toBeLessThan(STAMP_BACKFILL_CHUNK * 12);
            expect(() => engine.rowStamps(path, 'wide', [['005999-' + 'k'.repeat(300)]])).toThrowError(
                expect.objectContaining({ status: 503, code: 'dataspace.stamps_no_space' }),
            );
        } finally {
            engine.freeBytes = free;
        }
        // The same file under a start check that its bytes can't pass is refused up front.
        engine.freeBytes = () => 20 * MB;
        try {
            engine.stampToken(path);
            await engine.stampsReady(path);
            expect(() => engine.rowStamps(path, 'wide', [['005000-' + 'k'.repeat(300)]])).toThrowError(
                expect.objectContaining({ code: 'dataspace.stamps_no_space' }),
            );
        } finally {
            engine.freeBytes = free;
        }
        await engine.stampsReady(path);
        expect(engine.rowStamps(path, 'wide', [['005000-' + 'k'.repeat(300)]]).stamps.size).toBe(1);
    });

    it('stops before the disk runs out when keys are long: 6,000 WITHOUT ROWID rows with 10,000-quote keys', async () => {
        const path = join(dir, `d${++n}.sqlite`);
        engine.create(path);
        const db = new DatabaseSync(path);
        db.exec('CREATE TABLE wide (k TEXT PRIMARY KEY, v TEXT) WITHOUT ROWID');
        db.exec('BEGIN');
        const insert = db.prepare('INSERT INTO wide (k, v) VALUES (?, ?)');
        for (let i = 0; i < 6000; i++) {
            insert.run(`${String(i).padStart(6, '0')}${'"'.repeat(10_000)}`, 'v');
        }
        db.exec('COMMIT');
        db.close();
        // The start check passes, but the JSON-escaped keys (in the table and both indexes) need more.
        const free = engine.freeBytes;
        const model = diskModel(path, 400 * MB);
        engine.freeBytes = model.free;
        const watch = watchBatches(path, 0, model);
        try {
            engine.stampToken(path);
            await engine.stampsReady(path);
            watch.stop();
            // Each batch's peak (file, journal and WAL around COMMIT) stayed within half its admitted margin (64 x 1 MiB of keys + 4 MiB, halved: the rest covers growth inside COMMIT).
            expect(watch.peaks.length).toBeGreaterThan(1);
            expectWithinMargins(watch);
            expect(() => engine.rowStamps(path, 'wide', [['005999' + '"'.repeat(10_000)]])).toThrowError(
                expect.objectContaining({ status: 503, code: 'dataspace.stamps_no_space' }),
            );
            // No batch ran past what the free space held, the reserve included.
            expect(model.lowest()).toBeGreaterThanOrEqual(RESERVE);
            expect(watch.lowest()).toBeGreaterThanOrEqual(RESERVE);
            expect(model.now()).toBeGreaterThanOrEqual(RESERVE);
            expect(stampsCount(path, 'wide')).toBeLessThan(6000);
        } finally {
            watch.stop();
            engine.freeBytes = free;
        }
    }, 120_000);

    it('keeps each batch within its margin for 30,000 out-of-order 1,010-byte keys (a large stamp index)', async () => {
        const path = join(dir, `d${++n}.sqlite`);
        engine.create(path);
        const db = new DatabaseSync(path);
        db.exec('CREATE TABLE wide (k TEXT PRIMARY KEY, v TEXT)');
        db.exec('BEGIN');
        const insert = db.prepare('INSERT INTO wide (k, v) VALUES (?, ?)');
        for (let i = 0; i < 30_000; i++) {
            // Out of key order: the stamp indexes split pages all over.
            insert.run(`${String((i * 7919) % 30_000).padStart(6, '0')}${'x'.repeat(1000)}`, 'v');
        }
        db.exec('COMMIT');
        db.close();
        const free = engine.freeBytes;
        const model = diskModel(path, 1024 * MB, 0);
        engine.freeBytes = model.free;
        const watch = watchBatches(path, 0, model);
        try {
            engine.stampToken(path);
            await engine.stampsReady(path);
            watch.stop();
            expect(stampsCount(path, 'wide')).toBe(30_000);
            expect(watch.peaks.length).toBeGreaterThan(20);
            expectWithinMargins(watch);
            expect(model.lowest()).toBeGreaterThanOrEqual(RESERVE);
            expect(watch.lowest()).toBeGreaterThanOrEqual(RESERVE);
        } finally {
            watch.stop();
            engine.freeBytes = free;
        }
    }, 120_000);

    it('keeps each batch within its margin for 300,000 short keys inserted out of order, with free space falling between batches', async () => {
        const path = join(dir, `d${++n}.sqlite`);
        engine.create(path);
        const db = new DatabaseSync(path);
        db.exec('CREATE TABLE wide (k TEXT PRIMARY KEY, v TEXT)');
        db.exec('BEGIN');
        const insert = db.prepare('INSERT INTO wide (k, v) VALUES (?, ?)');
        for (let i = 0; i < 300_000; i++) {
            // 7,919 is prime and 300,000 isn't a multiple of it: every key once, scattered.
            insert.run(String((i * 7919) % 300_000), 'v');
        }
        db.exec('COMMIT');
        db.close();
        const free = engine.freeBytes;
        const model = diskModel(path, 4096 * MB, 1 * MB);
        engine.freeBytes = model.free;
        const watch = watchBatches(path, 0, model);
        try {
            engine.stampToken(path);
            await engine.stampsReady(path);
            watch.stop();
            expect(stampsCount(path, 'wide')).toBe(300_000);
            expectWithinMargins(watch);
            expect(watch.lowest()).toBeGreaterThanOrEqual(RESERVE);
        } finally {
            watch.stop();
            engine.freeBytes = free;
        }
    }, 280_000);

    it('stamps a small final batch (2,001 integer keys) without touching the reserve', async () => {
        const path = join(dir, `d${++n}.sqlite`);
        engine.create(path);
        const db = new DatabaseSync(path);
        db.exec('CREATE TABLE small (id INTEGER PRIMARY KEY, v TEXT)');
        db.exec('BEGIN');
        const insert = db.prepare('INSERT INTO small (id, v) VALUES (?, ?)');
        for (let i = 1; i <= STAMP_BACKFILL_CHUNK + 1; i++) {
            insert.run(i, 'v');
        }
        db.exec('COMMIT');
        db.close();
        const free = engine.freeBytes;
        // Exactly what the last batch needs past the reserve, plus a little: nothing more.
        const model = diskModel(path, RESERVE + 13 * MB);
        engine.freeBytes = model.free;
        const watch = watchBatches(path, 0, model);
        try {
            engine.stampToken(path);
            await engine.stampsReady(path);
            watch.stop();
            expect(stampsCount(path, 'small')).toBe(STAMP_BACKFILL_CHUNK + 1);
            expectWithinMargins(watch);
            expect(watch.lowest()).toBeGreaterThanOrEqual(RESERVE);
        } finally {
            watch.stop();
            engine.freeBytes = free;
        }
    });

    it('keeps answering no_space on repeated reads after a batch-level refusal, until a batch makes progress', async () => {
        const path = join(dir, `d${++n}.sqlite`);
        engine.create(path);
        const db = new DatabaseSync(path);
        db.exec('CREATE TABLE wide (k TEXT PRIMARY KEY, v TEXT)');
        db.exec('BEGIN');
        const insert = db.prepare('INSERT INTO wide (k, v) VALUES (?, ?)');
        for (let i = 0; i < 2000; i++) {
            insert.run(`${String(i).padStart(6, '0')}${'x'.repeat(300)}`, 'v');
        }
        db.exec('COMMIT');
        db.close();
        const free = engine.freeBytes;
        // Passes the start check, but not a batch's margin (64 x its key bytes + 4 MiB).
        engine.freeBytes = () => RESERVE + 10 * MB;
        try {
            engine.stampToken(path);
            await engine.stampsReady(path);
            for (let read = 0; read < 3; read++) {
                expect(() => engine.changes(path, 'wide', `${generation(engine.stampToken(path))}.0`)).toThrowError(
                    expect.objectContaining({ status: 503, code: 'dataspace.stamps_no_space' }),
                );
                await engine.stampsReady(path);
            }
            expect(stampsCount(path, 'wide')).toBe(0);
        } finally {
            engine.freeBytes = free;
        }
        await engine.stampsReady(path);
        expect(stampsCount(path, 'wide')).toBe(2000);
    });

    it('rolls a batch back and stops with no_space when SQLite reports the disk full, then goes on', async () => {
        const path = join(dir, `d${++n}.sqlite`);
        engine.create(path);
        const db = new DatabaseSync(path);
        db.exec('CREATE TABLE wide (k TEXT PRIMARY KEY, v TEXT) WITHOUT ROWID');
        db.exec('BEGIN');
        const insert = db.prepare('INSERT INTO wide (k, v) VALUES (?, ?)');
        for (let i = 0; i < STAMP_BACKFILL_CHUNK * 2 + 5; i++) {
            insert.run(`${String(i).padStart(6, '0')}-key`, 'v');
        }
        db.exec('COMMIT');
        db.close();
        const free = engine.freeBytes;
        engine.freeBytes = () => 1024 ** 3;
        const watch = watchBatches(path, 2);
        try {
            engine.stampToken(path);
            await engine.stampsReady(path);
            watch.stop();
            // The first batch is committed, the second rolled back whole.
            expect(stampsCount(path, 'wide')).toBe(STAMP_BACKFILL_CHUNK);
            expect(
                (engine as unknown as { backfills: Map<string, { failed?: string }> }).backfills.get(path)?.failed,
            ).toBe('no_space');
        } finally {
            watch.stop();
        }
        try {
            await engine.stampsReady(path);
            expect(stampsCount(path, 'wide')).toBe(STAMP_BACKFILL_CHUNK * 2 + 5);
        } finally {
            engine.freeBytes = free;
        }
    });

    it('refuses to build stamps without disk space for them, tells why, and goes on when there is room', async () => {
        const path = beforeStamps(1000);
        const free = engine.freeBytes;
        engine.freeBytes = () => 1024;
        const token = engine.stampToken(path);
        try {
            await engine.stampsReady(path);
            expect(() => changes(path, `${generation(token)}.0`)).toThrowError(
                expect.objectContaining({ status: 503, code: 'dataspace.stamps_no_space' }),
            );
            expect(stampsCount(path)).toBe(0);
        } finally {
            engine.freeBytes = free;
        }
        await engine.stampsReady(path);
        expect(changes(path, `${generation(token)}.0`).upserts.length).toBe(1000);
    });

    it('keeps row stamps out of the SQLite export, listings and the quota', () => {
        const path = file();
        upsert(path, [{ id: 'c1', name: 'Acme', city: 'Lisbon' }]);
        expect(engine.tables(path).map((table) => table.name)).toEqual(['customers']);
        const target = join(dir, `export${++n}.sqlite`);
        writeFileSync(target, exported(path, 'sqlite'));
        const db = new DatabaseSync(target, { readOnly: true });
        try {
            expect(db.prepare("SELECT name FROM sqlite_master WHERE name GLOB '*stamp*'").all()).toEqual([]);
        } finally {
            db.close();
        }
        expect(() => engine.createTable(path, { ...customers, table: '_stamps_x' }, 10 * MB)).toThrow(/reserved/);
    });
});
