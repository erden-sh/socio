import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, linkSync, mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { afterEach, expect, it, vi } from 'vitest';

import { backupUserData } from '@socio/data/backup';

import { copyDataset } from '../src/server/dataspace/dataset-copy.js';
import { DatasetEngine } from '../src/server/dataspace/engine.js';
import { QueryRunner } from '../src/server/dataspace/query-runner.js';
import { DatasetJobs, type JournalMode, WAL_LIMITS, walBytes, type WalLimits } from '../src/server/dataspace/wal.js';

/*
 * Datasets in WAL mode (analytics-85): writes beside reads, and every place
 * that has to know of the `-wal`. Reads and locks are real connections.
 */

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
    vi.restoreAllMocks();
    for (const fn of cleanup.splice(0).reverse()) {
        await fn();
    }
});

const ROOM = 2 ** 30;
const BY = { writer: 'alice' };
const CAPS = { maxRows: 10, maxBytes: 10_000, timeoutMs: 20_000 };
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function setup({
    limits,
    rows = 0,
    mode = 'wal',
}: { limits?: Partial<WalLimits>; rows?: number; mode?: JournalMode } = {}) {
    const root = mkdtempSync(join(tmpdir(), 'dataset-wal-'));
    const runner = new QueryRunner();
    const want = { mode };
    const engine = new DatasetEngine(runner, undefined, () => want.mode, { ...WAL_LIMITS, ...limits });
    cleanup.push(() => {
        engine.stop();
        runner.close();
        rmSync(root, { recursive: true, force: true });
    });
    const path = join(root, 'data', 'alice', 'datasets', 'd.sqlite');
    engine.create(path);
    const columns = [
        { name: 'id', type: 'INTEGER' as const, primaryKey: true },
        { name: 'note', type: 'TEXT' as const },
    ];
    engine.createTable(path, { table: 'orders', columns }, ROOM, BY);
    const add = (from: number, count = 1, note = 'n', room = ROOM) =>
        engine.insert(
            path,
            'orders',
            Array.from({ length: count }, (_, i) => ({ id: from + i, note })),
            room,
            undefined,
            BY,
        );
    if (rows) {
        add(1, rows);
    }
    const count = async () => Number((await engine.query(path, 'SELECT count(*) FROM orders', [], CAPS)).rows[0]![0]);
    return { root, engine, path, want, add, count };
}

/** Someone reading; ends the read. */
function reading(path: string) {
    const db = new DatabaseSync(path, { readOnly: true });
    db.exec('BEGIN');
    const rows = () => Number((db.prepare('SELECT count(*) AS n FROM orders').get() as { n: number }).n);
    rows();
    return Object.assign(() => db.close(), { rows });
}
const modeOf = (path: string) => {
    const db = new DatabaseSync(path, { readOnly: true });
    const { journal_mode: mode } = db.prepare('PRAGMA journal_mode').get() as { journal_mode: string };
    db.close();
    return mode;
};

it('saves a change while someone reads, and everyone who reads after sees it', async () => {
    const { root, engine, path, add, count } = setup({ rows: 3 });
    const read = reading(path);
    add(4);
    await engine.batch(path, [[{ sql: "INSERT INTO orders (id, note) VALUES (5, 'batch')", params: [] }]], ROOM, {
        ...BY,
        allowDelete: false,
        timeoutMs: 20_000,
    });
    // The read goes on over what it began with.
    expect(read.rows()).toBe(3);
    expect(walBytes(path)).toBeGreaterThan(0);
    expect(await count()).toBe(5);
    expect(engine.rowCount(path, 'orders')).toBe(5);
    const copy = join(root, 'export.sqlite');
    copyDataset(path, copy);
    expect(engine.rowCount(copy, 'orders')).toBe(5);
    read();
    // The last one out leaves one file.
    add(6);
    expect(walBytes(path)).toBe(0);
    engine.remove(path);
    expect(['', '-wal', '-shm'].filter((suffix) => existsSync(`${path}${suffix}`))).toEqual([]);
});

it.each(['delete', 'wal'] as const)('waits for another write to end, as before (%s)', async (mode) => {
    const { path, add, count } = setup({ rows: 1, mode });
    // Holds the whole file, as a commit does, for 400 ms, in a process of its own.
    const script = `const { DatabaseSync } = require('node:sqlite');
        const db = new DatabaseSync(process.argv[1]);
        db.exec('BEGIN EXCLUSIVE');
        console.log('held');
        setTimeout(() => { db.exec('COMMIT'); db.close(); }, 400);`;
    const other = spawn(process.execPath, ['-e', script, path], { stdio: ['ignore', 'pipe', 'inherit'] });
    await once(other.stdout, 'data');
    const started = performance.now();
    add(2);
    expect(performance.now() - started).toBeGreaterThan(200);
    await once(other, 'exit');
    expect(await count()).toBe(2);
});

it('takes a backup during a stream of writes that restores complete and consistent', async () => {
    const { root, path, add } = setup({ rows: 1_000 });
    let next = 1_001;
    let on = true;
    const stream = (async () => {
        while (on) {
            add(next++);
            await pause(1);
        }
    })();
    const readers = (async () => {
        while (on) {
            const read = reading(path);
            await pause(15);
            read();
        }
    })();
    await pause(50);
    const before = next;
    for (let i = 0; i < 3; i++) {
        await backupUserData(join(root, 'data'), join(root, `copies-${i}`), 14);
    }
    const after = next;
    on = false;
    await Promise.all([stream, readers]);
    expect(after).toBeGreaterThan(before);
    for (let i = 0; i < 3; i++) {
        const copies = join(root, `copies-${i}`);
        const run = readdirSync(copies).find((name) => name.startsWith('userdata-'))!;
        const restored = join(copies, run, 'alice', 'datasets', 'd.sqlite');
        expect(existsSync(`${restored}-wal`)).toBe(false);
        const db = new DatabaseSync(restored);
        const get = (sql: string) => Object.values(db.prepare(sql).get()!)[0];
        expect(get('PRAGMA integrity_check')).toBe('ok');
        // Every row up to some moment during the backup, none missing, each with its stamp.
        const rows = Number(get('SELECT count(*) FROM orders'));
        expect(rows).toBeGreaterThanOrEqual(before - 1);
        expect(rows).toBeLessThanOrEqual(after);
        expect(get('SELECT max(id) FROM orders')).toBe(rows);
        expect(get('SELECT count(*) FROM _stamps_orders')).toBe(rows);
        db.close();
        // And it is written to like any dataset.
        new DatabaseSync(restored).exec(`INSERT INTO orders (id, note) VALUES (${rows + 1}, 'restored')`);
    }
});

it('counts rows that are only in the -wal toward the size limit and in the sizes', () => {
    const { engine, path, add } = setup();
    const read = reading(path);
    const file = statSync(path).size;
    const small = 400_000;
    let from = 1;
    expect(() => {
        for (; from < 100_000; from += 100) {
            add(from, 100, 'x'.repeat(200), small);
        }
    }).toThrow(expect.objectContaining({ code: 'dataspace.quota_full' }) as Error);
    // Nothing of it has reached the file, and all of it counts.
    expect(statSync(path).size).toBe(file);
    const { sizeBytes } = engine.sizes(path);
    expect(sizeBytes).toBeGreaterThan(300_000);
    expect(sizeBytes).toBeLessThanOrEqual(small);
    expect(engine.size(path)).toBe(file + walBytes(path));
    read();
});

it('has another process bring a large -wal in, once the reads that hold it are over', async () => {
    const { path, add, count } = setup({ limits: { softBytes: 200_000, pauseMs: 50 } });
    const spawned = vi.spyOn(QueryRunner.prototype, 'checkpoint');
    const read = reading(path);
    for (let from = 1; from < 2_000; from += 100) {
        add(from, 100, 'x'.repeat(200));
    }
    const large = walBytes(path);
    expect(large).toBeGreaterThan(400_000);
    read();
    // No write comes to do it.
    await vi.waitFor(() => expect(walBytes(path)).toBe(0), 25_000);
    expect(spawned).toHaveBeenCalled();
    expect(statSync(path).size).toBeGreaterThan(400_000);
    expect(await count()).toBe(2_000);
});

/**
 * Writes one row after another until the `-wal` was started afresh three
 * times, however long that takes here: how many were saved and refused, and
 * the largest it was.
 */
async function stream(path: string, add: (id: number, count: number, note: string) => unknown) {
    const seen = { saved: 0, refused: 0, largest: 0, afresh: 0 };
    for (let size = walBytes(path); seen.afresh < 3; await pause(1)) {
        try {
            add(10_000 + seen.saved, 1, 'x'.repeat(500));
            seen.saved++;
        } catch (error) {
            expect(error).toMatchObject({ status: 503, code: 'dataspace.dataset_busy' });
            seen.refused++;
        }
        const now = walBytes(path);
        seen.afresh += now < size ? 1 : 0;
        seen.largest = Math.max(seen.largest, now);
        size = now;
    }
    return seen;
}

it('starts the -wal afresh again and again while queries overlap: they wait a moment, and no write is refused', async () => {
    const limits = { softBytes: 200_000, firmBytes: 1_000_000, pauseMs: 20 };
    const { engine, path, add, count } = setup({ rows: 2_000, limits });
    let on = true;
    // Each a good 100 ms, three at a time.
    const slow =
        'SELECT count(*) FROM orders a, orders b WHERE a.id < 1000 AND b.id < 2000 AND length(a.note || b.note) = 2';
    const queries = Array.from({ length: 3 }, async (_, i) => {
        await pause(i * 40);
        while (on) {
            await engine.query(path, slow, [], { ...CAPS, timeoutMs: 15_000 });
        }
    });
    const seen = await stream(path, add);
    on = false;
    await Promise.all(queries);
    expect(seen.refused).toBe(0);
    expect(await count()).toBe(2_000 + seen.saved);
}, 60_000);

it('refuses writes, as a last resort, when reads nobody can hold keep the -wal in use, and never lets it grow past that', async () => {
    const lastBytes = 600_000;
    const { path, add, count } = setup({
        limits: { softBytes: 200_000, firmBytes: 400_000, lastBytes, lastWaitMs: 5_000, pauseMs: 20 },
    });
    // As when the other process is slow to start: nothing is brought in for a while.
    const checkpoint = QueryRunner.prototype.checkpoint;
    const slowly = vi.spyOn(QueryRunner.prototype, 'checkpoint').mockImplementation(async function (
        this: QueryRunner,
        ...args
    ) {
        await pause(300);
        return checkpoint.apply(this, args);
    });
    let on = true;
    const reads = (async () => {
        let current = reading(path);
        while (on) {
            await pause(120);
            const next = reading(path);
            current();
            current = next;
        }
        current();
    })();
    const seen = await stream(path, add);
    on = false;
    await reads;
    expect(slowly).toHaveBeenCalled();
    expect(seen.refused).toBeGreaterThan(0);
    // By no more than the one write that crossed it (about 25 kB).
    expect(seen.largest).toBeLessThan(lastBytes + 100_000);
    expect(await count()).toBe(seen.saved);
}, 60_000);

it('is switched on a dataset whose reads never leave a gap, and none of them fails', async () => {
    const { engine, path, want, add } = setup({ rows: 2_000, mode: 'delete' });
    want.mode = 'wal';
    let on = true;
    let answers = 0;
    // Each about 300 ms, started 100 ms apart.
    const slow = 'SELECT count(*) FROM orders a, orders b WHERE a.id + b.id > 5 AND length(a.note) = 1';
    const readers = Array.from({ length: 3 }, async (_, i) => {
        await pause(i * 100);
        while (on) {
            await engine.query(path, slow, [], { ...CAPS, timeoutMs: 5_000 });
            answers++;
        }
    });
    await pause(400);
    try {
        add(2_001);
    } catch {
        // Refused by the reads: with a rollback journal it is so.
    }
    await vi.waitFor(() => expect(modeOf(path)).toBe('wal'), 25_000);
    const before = answers;
    await vi.waitFor(() => expect(answers).toBeGreaterThan(before + 3), 25_000);
    const started = performance.now();
    add(3_000);
    // Not the 2 s it waits for a lock.
    expect(performance.now() - started).toBeLessThan(1_900);
    on = false;
    await Promise.all(readers);
}, 90_000);

it('puts the switch off, without making anyone wait for a long read, and pauses longer each time', async () => {
    const jobs = new DatasetJobs();
    let end = () => {};
    const long = jobs.run('d', 60_000, () => new Promise<void>((resolve) => (end = resolve)));
    const started = performance.now();
    expect(await jobs.soon('d', () => true)).toBe('long');
    expect(await jobs.run('d', 5_000, async () => 'read')).toBe('read');
    // Not the minute the long one may take.
    expect(performance.now() - started).toBeLessThan(10_000);
    // Not again at once.
    end();
    await long;
    expect(await jobs.soon('d', () => true)).toBeUndefined();
    // Then someone the server doesn't run itself: half a second, with new reads waiting beside, not on the thread.
    const now = vi.spyOn(Date, 'now');
    const later = (ms: number) => now.mockReturnValue(Date.parse('2030-01-01') + ms);
    later(0);
    const beat = vi.fn();
    const ticking = setInterval(beat, 20);
    const put = jobs.soon('d', () => false);
    const read = jobs.run('d', 5_000, async () => 'read');
    expect(await put).toBe('inUse');
    expect(await read).toBe('read');
    clearInterval(ticking);
    expect(beat.mock.calls.length).toBeGreaterThan(1);
    // The first pause was a minute, this one two.
    later(110_000);
    expect(await jobs.soon('d', () => true)).toBeUndefined();
    later(121_000);
    expect(await jobs.soon('d', () => true)).toBe('switched');
});

it('never gives a file with two names a -wal, and brings one in before a second name is made', () => {
    const { engine, path, want, add } = setup({ rows: 1, mode: 'delete' });
    const second = `${path}.second`;
    linkSync(path, second);
    want.mode = 'wal';
    add(2);
    expect(modeOf(path)).toBe('delete');
    rmSync(second);
    add(3);
    expect(modeOf(path)).toBe('wal');
    const read = reading(path);
    add(4);
    expect(() => engine.whileLocked(path, () => linkSync(path, second), 50)).toThrow(
        expect.objectContaining({ code: 'dataspace.dataset_busy' }) as Error,
    );
    expect(existsSync(second)).toBe(false);
    read();
    engine.whileLocked(path, () => linkSync(path, second));
    expect(engine.rowCount(second, 'orders')).toBe(4);
    expect(modeOf(path)).toBe('delete');
});
