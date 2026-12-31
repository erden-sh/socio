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
import { type JournalMode, LOCK_MS, WAL_LIMITS, walBytes, type WalLimits } from '../src/server/dataspace/wal.js';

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
    return { root, runner, engine, path, want, add, count };
}

/** Someone reading; ends the read. */
function reading(path: string) {
    const db = new DatabaseSync(path, { readOnly: true });
    db.exec('PRAGMA busy_timeout=2000; BEGIN');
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

it('puts a switch off for a long job or someone else in the file, and pauses longer each time', async () => {
    const { runner, engine, path, want, add } = setup({ rows: 1, mode: 'delete' });
    const now = vi.spyOn(Date, 'now');
    const later = (ms: number) => now.mockReturnValue(Date.parse('2030-01-01') + ms);
    later(0);
    // A job that may take long: nobody waits for it, and reads go on.
    const leave = runner.doors.enter({ path, writes: false, until: performance.now() + 60_000 });
    const read = reading(path);
    want.mode = 'wal';
    expect(await engine.wal.switchSoon(path, 'wal')).toBe('long');
    leave();
    // Not again at once.
    expect(await engine.wal.switchSoon(path, 'wal')).toBeUndefined();
    // Then someone the server doesn't know of. Jobs wait a second at most, off the thread.
    later(61_000);
    const beat = vi.fn();
    const ticking = setInterval(beat, 20);
    const put = engine.wal.switchSoon(path, 'wal');
    const query = engine.query(path, 'SELECT count(*) FROM orders', [], { ...CAPS, timeoutMs: 10_000 });
    expect(await put).toBe('inUse');
    expect((await query).rows).toEqual([[1]]);
    clearInterval(ticking);
    expect(beat.mock.calls.length).toBeGreaterThan(1);
    read();
    // The first pause was a minute, this one two.
    later(61_000 + 110_000);
    expect(await engine.wal.switchSoon(path, 'wal')).toBeUndefined();
    later(61_000 + 121_000);
    expect(await engine.wal.switchSoon(path, 'wal')).toBe('switched');
    expect(modeOf(path)).toBe('wal');
    now.mockRestore();
    add(2);
});

it('never gives a file with two names a -wal, and takes it out of WAL before a second name is made', async () => {
    const { engine, path, want, add } = setup({ rows: 1, mode: 'delete' });
    const second = `${path}.second`;
    linkSync(path, second);
    want.mode = 'wal';
    add(2);
    expect(modeOf(path)).toBe('delete');
    rmSync(second);
    add(3);
    expect(modeOf(path)).toBe('wal');
    // Refused at once, however small the -wal: another process has to do it.
    expect(() => engine.whileLocked(path, () => linkSync(path, second))).toThrow(
        expect.objectContaining({ code: 'dataspace.dataset_busy' }) as Error,
    );
    expect(existsSync(second)).toBe(false);
    const read = reading(path);
    add(4);
    await expect(engine.wal.single(path, AbortSignal.timeout(300))).rejects.toMatchObject({
        code: 'dataspace.dataset_busy',
    });
    read();
    const letGo = await engine.wal.single(path);
    // Kept out meanwhile, whatever is written.
    add(5);
    expect(modeOf(path)).toBe('delete');
    engine.whileLocked(path, () => linkSync(path, second));
    expect(engine.rowCount(second, 'orders')).toBe(5);
    rmSync(second);
    letGo();
    add(6);
    expect(modeOf(path)).toBe('wal');
});

const insert = (id: number, bytes = 50_000) => [
    [{ sql: `INSERT INTO orders (id, note) VALUES (${id}, '${'x'.repeat(bytes)}')`, params: [] }],
];
const BATCH = { ...BY, allowDelete: false, timeoutMs: 20_000 };
/** One other thread's work: `checkpoint` never gets to it. */
const never = () => vi.spyOn(QueryRunner.prototype, 'checkpoint').mockImplementation(() => new Promise(() => {}));

it('holds batches that were sent together to the last bound too', async () => {
    const lastBytes = 100_000;
    const { path, engine, count } = setup({ limits: { softBytes: 50_000, firmBytes: 80_000, lastBytes } });
    never();
    const read = reading(path);
    const sent = await Promise.allSettled([1, 2, 3, 4, 5, 6].map((id) => engine.batch(path, insert(id), ROOM, BATCH)));
    const refused = sent.filter((one) => one.status === 'rejected');
    expect(refused.length).toBeGreaterThan(0);
    for (const { reason } of refused) {
        expect(reason).toMatchObject({ status: 503, code: 'dataspace.dataset_busy' });
    }
    // By no more than the one that crossed it.
    expect(walBytes(path)).toBeLessThan(lastBytes + 150_000);
    read();
    expect(await count()).toBe(sent.length - refused.length);
});

it.each(['batch', 'compaction'] as const)(
    'has what a %s left in the -wal brought in, with no write after it',
    async (by) => {
        const { path, engine, add } = setup({ rows: 1, limits: { softBytes: 100_000, pauseMs: 20 } });
        const read = reading(path);
        if (by === 'batch') {
            await engine.batch(path, insert(2, 300_000), ROOM, BATCH);
        } else {
            for (let id = 2; id < 6; id++) {
                add(id, 1, 'x'.repeat(20_000));
            }
            await engine.vacuum(path, 20_000);
        }
        expect(walBytes(path)).toBeGreaterThan(100_000);
        read();
        await vi.waitFor(() => expect(walBytes(path)).toBeLessThan(100_000), 25_000);
    },
);

it('never brings a -wal in on its own thread: not when it stops, moves the file or leaves WAL', async () => {
    const { path, engine, want, add, count } = setup({ limits: { softBytes: 100_000 } });
    const { checkpoint } = QueryRunner.prototype;
    const none = never();
    add(1, 1, 'x'.repeat(300_000));
    const large = walBytes(path);
    expect(large).toBeGreaterThan(300_000);
    const move = vi.fn();
    expect(() => engine.whileLocked(path, move, 50)).toThrow(
        expect.objectContaining({ code: 'dataspace.dataset_busy' }) as Error,
    );
    want.mode = 'delete';
    add(2);
    engine.stop();
    add(3);
    expect(walBytes(path)).toBeGreaterThanOrEqual(large);
    expect(move).not.toHaveBeenCalled();
    expect(await count()).toBe(3);
    // Another process first, then this one.
    none.mockImplementation(checkpoint);
    const runner = new QueryRunner();
    cleanup.push(() => runner.close());
    const later = new DatasetEngine(runner, undefined, () => 'wal');
    const letGo = await later.wal.single(path);
    later.whileLocked(path, move);
    letGo();
    expect(move).toHaveBeenCalledOnce();
    expect(modeOf(path)).toBe('delete');
});

it('leaves WAL only in another process, though a large batch comes just before', async () => {
    const { path, engine, want, add, count } = setup({ rows: 1 });
    const exec = vi.spyOn(DatabaseSync.prototype, 'exec');
    const left = () => exec.mock.calls.filter(([sql]) => /journal_mode *= *DELETE/i.test(sql));
    // Someone's connection stays, so its closing brings nothing in: 6 MB that no size looked at before knew of.
    const others: DatabaseSync[] = [];
    const large = (id: number) => {
        const other = new DatabaseSync(path);
        other.exec(
            `PRAGMA wal_autocheckpoint=0; INSERT INTO orders (id, note) VALUES (${id}, '${'x'.repeat(6_000_000)}')`,
        );
        others.push(other);
    };
    const { checkpoint } = QueryRunner.prototype;
    const none = vi
        .spyOn(QueryRunner.prototype, 'checkpoint')
        .mockImplementation(async () => ({ left: Infinity, single: false }));
    // A move: the batch commits after the size was looked at and before the lock is held.
    const { prepare } = DatabaseSync.prototype;
    const once = vi.spyOn(DatabaseSync.prototype, 'prepare').mockImplementation(function (this: DatabaseSync, sql) {
        if (sql === 'PRAGMA journal_mode' && !others.length) {
            large(100);
        }
        return prepare.call(this, sql);
    });
    expect(() => engine.whileLocked(path, () => undefined)).toThrow(
        expect.objectContaining({ code: 'dataspace.dataset_busy' }) as Error,
    );
    expect(others).toHaveLength(1);
    others.pop()!.close();
    once.mockRestore();
    // A write, and a switch, once the setting is the other one.
    want.mode = 'delete';
    large(101);
    add(2);
    await pause(50);
    expect(left()).toEqual([]);
    expect(modeOf(path)).toBe('wal');
    others.pop()!.close();
    none.mockImplementation(checkpoint);
    expect(await engine.wal.leave(path)).toBe('switched');
    expect(left()).toEqual([]);
    expect(await count()).toBe(4);
});

it.each(['leave', 'single'] as const)('ends %s at its limit, though another dataset has the turn', async (how) => {
    const { path, engine } = setup({ rows: 1 });
    const { checkpoint } = QueryRunner.prototype;
    let release = () => {};
    let running = 0;
    let most = 0;
    const spy = vi.spyOn(QueryRunner.prototype, 'checkpoint').mockImplementation(async function (
        this: QueryRunner,
        ...args
    ) {
        most = Math.max(most, ++running);
        await new Promise<void>((resolve) => (release = resolve));
        const result = await checkpoint.apply(this, args);
        running--;
        return result;
    });
    const second = `${path}.second.sqlite`;
    engine.create(second);
    engine.createTable(second, { table: 'orders', columns: [{ name: 'id', type: 'INTEGER' }] }, ROOM, BY);
    const first = engine.wal.leave(second);
    await vi.waitFor(() => expect(spy).toHaveBeenCalledOnce());
    const from = performance.now();
    const ended = engine.wal[how](path, AbortSignal.timeout(100));
    await (how === 'leave'
        ? expect(ended).resolves.toBe('inUse')
        : expect(ended).rejects.toMatchObject({ code: 'dataspace.dataset_busy' }));
    expect(performance.now() - from).toBeLessThan(1_500);
    // It never starts now, and the next one still waits for the first.
    const third = engine.wal.leave(path);
    await pause(50);
    expect(spy).toHaveBeenCalledOnce();
    release();
    expect(await first).toBe('switched');
    await vi.waitFor(() => expect(spy).toHaveBeenCalledTimes(2));
    release();
    expect(await third).toBe('switched');
    expect(most).toBe(1);
});

it('leaves WAL when it is told to, whatever the setting', async () => {
    const { path, engine } = setup({ rows: 1 });
    expect(await engine.wal.leave(path)).toBe('switched');
    expect(modeOf(path)).toBe('delete');
    expect(await engine.wal.leave(path)).toBe('single');
    // While someone has the whole file it can't be told: another try, not an error.
    const other = new DatabaseSync(path);
    other.exec('BEGIN EXCLUSIVE');
    expect(await engine.wal.leave(path, AbortSignal.timeout(100))).toBe('inUse');
    other.close();
});

it('refuses a read at once while another process has the whole file, with a rollback journal', () => {
    const { path, engine } = setup({ rows: 1, mode: 'delete' });
    const other = new DatabaseSync(path);
    other.exec('BEGIN EXCLUSIVE');
    const exec = vi.spyOn(DatabaseSync.prototype, 'exec');
    expect(() => engine.rowCount(path, 'orders')).toThrow();
    expect(exec).not.toHaveBeenCalledWith(`PRAGMA busy_timeout=${LOCK_MS}`);
    other.close();
});

it('stops bringing a -wal in when its dataset is deleted, and never makes the file again', async () => {
    const { path, engine, add } = setup({ limits: { softBytes: 100_000 } });
    const checkpoint = vi.spyOn(QueryRunner.prototype, 'checkpoint');
    add(1, 1, 'x'.repeat(300_000));
    await vi.waitFor(() => expect(checkpoint).toHaveBeenCalledOnce());
    engine.remove(path);
    expect(checkpoint.mock.calls[0]![2]!.aborted).toBe(true);
    await checkpoint.mock.results[0]!.value.catch(() => undefined);
    const runner = new QueryRunner();
    cleanup.push(() => runner.close());
    await runner.checkpoint({ path, waitMs: 0, restBytes: 0 }, 20_000, new AbortController().signal);
    expect(existsSync(path)).toBe(false);
});

it('counts a batch of reads by the time all of it may take', async () => {
    const { path, runner, engine } = setup({ rows: 1 });
    const enter = vi.spyOn(runner.doors, 'enter');
    const from = performance.now();
    const caps = { ...CAPS, maxTotalBytes: 10_000, timeoutMs: 5_000, totalTimeoutMs: 60_000 };
    await engine.readBatch(path, [{ sql: 'SELECT 1' }], caps);
    expect(enter.mock.calls[0]![0].until - from).toBeGreaterThan(59_000);
});

it('does one such job at a time on the server, and none while a process holds the dataset', async () => {
    const { path, runner, engine, add } = setup({ limits: { softBytes: 100_000, pauseMs: 20 } });
    let under = 0;
    let most = 0;
    const run = QueryRunner.prototype.checkpoint;
    const checkpoint = vi.spyOn(QueryRunner.prototype, 'checkpoint').mockImplementation(async function (
        this: QueryRunner,
        ...args
    ) {
        most = Math.max(most, ++under);
        const result = await run.apply(this, args);
        under--;
        return result;
    });
    const letGo = await runner.doors.hold(path);
    const other = new DatabaseSync(path);
    other.exec(`PRAGMA wal_autocheckpoint=0; INSERT INTO orders (id, note) VALUES (900, '${'x'.repeat(300_000)}')`);
    engine.wal.tend(path);
    other.close();
    await pause(100);
    expect(checkpoint).not.toHaveBeenCalled();
    expect(() => add(1)).toThrow(expect.objectContaining({ code: 'dataspace.dataset_busy' }) as Error);
    letGo();
    await Promise.all([engine.wal.leave(path), engine.wal.leave(path), engine.wal.leave(path)]);
    await vi.waitFor(() => expect(modeOf(path)).toBe('delete'), 25_000);
    expect(most).toBe(1);
});

it('tells once when the last bound is reached', async () => {
    const { path, engine, add } = setup({
        limits: { softBytes: 50_000, firmBytes: 80_000, lastBytes: 100_000, lastWaitMs: 50, pauseMs: 10 },
    });
    const full = vi.fn();
    engine.wal.onFull = full;
    const read = reading(path);
    add(1, 1, 'x'.repeat(300_000));
    await pause(500);
    expect(full.mock.calls).toEqual([[path]]);
    read();
    await vi.waitFor(() => expect(walBytes(path)).toBe(0), 25_000);
});

it('with the setting off, asks SQLite for nothing it didn’t before a write has its lock, and never shuts a door', async () => {
    const { path, engine, runner, add, count } = setup({ rows: 1, mode: 'delete' });
    const exec = vi.spyOn(DatabaseSync.prototype, 'exec');
    const prepare = vi.spyOn(DatabaseSync.prototype, 'prepare');
    const alone = vi.spyOn(runner.doors, 'alone');
    const order = () =>
        [exec, prepare]
            .flatMap(({ mock }) => mock.calls.map(([sql], i) => ({ sql, at: mock.invocationCallOrder[i]! })))
            .sort((a, b) => a.at - b.at)
            .map(({ sql }) => sql);
    add(2);
    const lock = order().indexOf('BEGIN IMMEDIATE');
    expect(order().slice(0, lock)).toEqual(['PRAGMA busy_timeout=2000; PRAGMA trusted_schema=OFF;']);
    expect(order().filter((sql) => sql === 'BEGIN IMMEDIATE')).toHaveLength(1);
    exec.mockClear();
    engine.rowCount(path, 'orders');
    expect(exec.mock.calls.flat().filter((sql) => sql.includes('busy_timeout'))).toEqual([]);
    const read = reading(path);
    expect(await count()).toBe(2);
    read();
    expect(alone).not.toHaveBeenCalled();
    expect(existsSync(`${path}-wal`)).toBe(false);
}, 60_000);

it('shuts the door only once little is left: not while a read holds the pages back', async () => {
    const limits = { softBytes: 100_000, firmBytes: 200_000, restBytes: 50_000, pauseMs: 20 };
    const { path, runner, add } = setup({ rows: 1, limits });
    const alone = vi.spyOn(runner.doors, 'alone');
    const checkpoint = vi.spyOn(QueryRunner.prototype, 'checkpoint');
    const read = reading(path);
    add(2, 1, 'x'.repeat(1_000_000));
    await vi.waitFor(() => expect(checkpoint.mock.results.length).toBeGreaterThan(2), 25_000);
    // It says how much: all of it, as the read began before.
    expect((await (checkpoint.mock.results[0]!.value as Promise<{ left: number }>)).left).toBeGreaterThan(1_000_000);
    expect(alone).not.toHaveBeenCalled();
    // One that began later holds back nothing, but the -wal can't be started afresh: now the door is shut for that.
    const late = reading(path);
    read();
    await vi.waitFor(() => expect(alone).toHaveBeenCalled(), 25_000);
    const before = await Promise.all(
        checkpoint.mock.results
            .filter((_, i) => checkpoint.mock.invocationCallOrder[i]! < alone.mock.invocationCallOrder[0]!)
            .map(({ value }) => value as Promise<{ left: number }>),
    );
    expect(before.at(-1)!.left).toBeLessThanOrEqual(50_000);
    late();
    await vi.waitFor(() => expect(walBytes(path)).toBe(0), 25_000);
});

it.each(['checkpoint', 'leave', 'switch'] as const)(
    'brings nothing large in while the door is shut, though writes went on until the last read ended (%s)',
    async (how) => {
        const limits = { softBytes: 100_000, firmBytes: 200_000, restBytes: 50_000, pauseMs: 20 };
        const { path, runner, engine, add, count } = setup({ rows: 1, limits });
        // What the process had to bring in, and how it was told to.
        const jobs: Array<{ shut: boolean; before: number }> = [];
        const { checkpoint } = QueryRunner.prototype;
        vi.spyOn(QueryRunner.prototype, 'checkpoint').mockImplementation(async function (this: QueryRunner, ...args) {
            const [size, shut] = [statSync(path).size, runner.doors.shut(path)];
            expect(!!args[0].shut).toBe(shut);
            const result = await checkpoint.apply(this, args);
            jobs.push({ shut, before: existsSync(path) ? statSync(path).size - size : 0 });
            return result;
        });
        // A job the server knows of, which the door waits for.
        const leave = runner.doors.enter({ path, writes: false, until: performance.now() + 5_000 });
        const read = reading(path);
        const { alone } = runner.doors;
        let wrote = false;
        vi.spyOn(runner.doors, 'alone').mockImplementation((...args) => {
            const result = alone.apply(runner.doors, args);
            if (!wrote) {
                wrote = true;
                expect(runner.doors.shut(path)).toBe(true);
                // The server's own writes don't ask at the door.
                add(3, 1, 'x'.repeat(1_000_000));
                leave();
                read();
            }
            return result;
        });
        if (how === 'checkpoint') {
            // All of it can be brought in, but not started afresh.
            const late = new DatabaseSync(path);
            late.exec(
                `PRAGMA wal_autocheckpoint=0; INSERT INTO orders (id, note) VALUES (2, '${'x'.repeat(300_000)}')`,
            );
            late.close();
            read();
            const after = reading(path);
            engine.wal.tend(path);
            await vi.waitFor(() => expect(wrote).toBe(true), 25_000);
            after();
            await vi.waitFor(() => expect(walBytes(path)).toBeLessThan(100_000), 25_000);
        } else if (how === 'leave') {
            expect(await engine.wal.leave(path)).toBe('switched');
        } else {
            expect(await engine.wal.switchSoon(path, 'delete')).toBe('inUse');
        }
        expect(wrote).toBe(true);
        expect(jobs.some(({ shut }) => shut)).toBe(true);
        if (how === 'switch') {
            // The door opened at once: nobody looked a second time behind it.
            expect(jobs.filter(({ shut }) => shut)).toHaveLength(1);
        }
        for (const { shut, before } of jobs) {
            expect(shut ? before : 0).toBeLessThan(100_000);
        }
        expect(await count()).toBe(how === 'checkpoint' ? 3 : 2);
    },
);

it('starts the next job only once a process that was told to stop is gone', async () => {
    const { path, runner, engine } = setup({ rows: 1 });
    const second = `${path}.second.sqlite`;
    engine.create(second);
    engine.createTable(second, { table: 'orders', columns: [{ name: 'id', type: 'INTEGER' }] }, ROOM, BY);
    const { checkpoint } = QueryRunner.prototype;
    const seen: string[] = [];
    vi.spyOn(QueryRunner.prototype, 'checkpoint').mockImplementation(async function (this: QueryRunner, ...args) {
        const [job, , signal] = args;
        const name = job.path === path ? 'first' : 'second';
        seen.push(`${name} starts`);
        if (job.shut && name === 'first') {
            // One that takes a while to end, after the door has long opened.
            await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
            await pause(400);
        }
        const result = await checkpoint.apply(this, args);
        seen.push(`${name} ends`);
        return result;
    });
    // Someone in the file, so that it comes to the door.
    const read = reading(path);
    const first = engine.wal.leave(path, AbortSignal.timeout(600));
    await vi.waitFor(() => expect(runner.doors.shut(path)).toBe(true));
    const next = engine.wal.leave(second);
    expect(await first).toBe('inUse');
    expect(await next).toBe('switched');
    read();
    for (let i = 0; i < seen.length; i += 2) {
        expect(seen[i + 1]).toBe(seen[i]!.replace('starts', 'ends'));
    }
});

it('leaves the door open while a read holds back what leaving WAL has to bring in', async () => {
    const limits = { softBytes: 100_000, firmBytes: 200_000, restBytes: 50_000, pauseMs: 20 };
    const { path, runner, engine, add } = setup({ rows: 1, limits });
    const alone = vi.spyOn(runner.doors, 'alone');
    const read = reading(path);
    add(2, 1, 'x'.repeat(1_000_000));
    const left = engine.wal.leave(path);
    await pause(600);
    expect(alone).not.toHaveBeenCalled();
    read();
    expect(await left).toBe('switched');
});

it('never puts a dataset back into WAL that someone took while the switch waited for a read', async () => {
    const { path, runner, engine, want, add } = setup({ rows: 1, mode: 'delete' });
    want.mode = 'wal';
    const leave = runner.doors.enter({ path, writes: false, until: performance.now() + 10_000 });
    const put = engine.wal.switchSoon(path, 'wal');
    await vi.waitFor(() => expect(runner.doors.shut(path)).toBe(true));
    const letGo = await engine.wal.single(path);
    leave();
    expect(await put).toBeUndefined();
    expect(modeOf(path)).toBe('delete');
    engine.whileLocked(path, () => undefined);
    letGo();
    // Not put off: the next write does it.
    add(2);
    expect(modeOf(path)).toBe('wal');
});
