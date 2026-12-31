import { existsSync, linkSync, mkdtempSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { ALONE_MS, DatasetDoors, LONG_VISIT_MS } from '../src/server/dataspace/doors.js';
import { DatasetEngine } from '../src/server/dataspace/engine.js';
import { QueryRunner } from '../src/server/dataspace/query-runner.js';

/*
 * One door per dataset (analytics-85): who may start now, who waits outside
 * and for how long, and what becomes of them when the dataset goes.
 */

const cleanup: Array<() => unknown> = [];
afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    for (const fn of cleanup.splice(0).reverse()) {
        fn();
    }
});

const ROOM = 2 ** 30;
const CAPS = { maxRows: 10, maxBytes: 10_000, timeoutMs: 20_000 };
const SLOW = 'SELECT count(*) FROM t a, t b, t c, t d WHERE a.id + b.id + c.id + d.id < 0';
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const code = (promise: Promise<unknown>) =>
    promise.then(
        () => 'ok',
        (error: { code?: string }) => error.code,
    );

function setup(options: ConstructorParameters<typeof QueryRunner>[0] = {}) {
    const dir = mkdtempSync(join(tmpdir(), 'dataset-doors-'));
    const runner = new QueryRunner(options);
    const engine = new DatasetEngine(runner);
    const make = (name: string) => {
        const path = join(dir, `${name}.sqlite`);
        engine.create(path);
        engine.createTable(path, { table: 't', columns: [{ name: 'id', type: 'INTEGER', primaryKey: true }] }, ROOM);
        engine.insert(
            path,
            't',
            Array.from({ length: 300 }, (_, i) => ({ id: i + 1 })),
            ROOM,
        );
        return path;
    };
    cleanup.push(() => {
        runner.close();
        rmSync(dir, { recursive: true, force: true });
    });
    const read = (path: string, timeoutMs = 20_000) =>
        engine.query(path, 'SELECT count(*) FROM t', [], { ...CAPS, timeoutMs });
    const batch = (path: string, id: number) =>
        engine.batch(path, [[{ sql: `INSERT INTO t (id) VALUES (${id})`, params: [] }]], ROOM, {
            writer: 'alice',
            allowDelete: false,
            timeoutMs: 20_000,
        });
    return { dir, runner, engine, doors: runner.doors, path: make('d'), make, read, batch };
}
/** Shuts a dataset's door until told otherwise, for `ALONE_MS` at most. */
function shut(doors: DatasetDoors, path: string) {
    let open = () => {};
    const started = new Promise<void>((begun) => {
        void doors.alone(path, async () => {
            begun();
            await new Promise<void>((resolve) => (open = resolve));
            return true;
        });
    });
    return started.then(() => () => open());
}

describe('the door', () => {
    it('lets work have the dataset once the jobs inside have ended, and nobody in meanwhile', async () => {
        const { doors, path } = setup();
        const visit = (ms: number) => ({ path, writes: false, until: performance.now() + ms });
        const leave = [doors.enter(visit(5_000)), doors.enter(visit(5_000))];
        const work = vi.fn(() => true);
        const alone = doors.alone(path, work);
        await pause(30);
        expect(doors.admits(visit(5_000))).toBe(false);
        leave[0]!();
        await pause(30);
        expect(work).not.toHaveBeenCalled();
        leave[1]!();
        expect(await alone).toBe('done');
        expect(work).toHaveBeenCalledOnce();
        expect(doors.admits(visit(5_000))).toBe(true);
    });

    it('is not shut for a job inside that may take long, for another one alone, or for a held dataset', async () => {
        const { doors, path } = setup();
        const work = vi.fn(() => true);
        const leave = doors.enter({ path, writes: false, until: performance.now() + LONG_VISIT_MS + 5_000 });
        expect(await doors.alone(path, work)).toBe('long');
        leave();
        const open = await shut(doors, path);
        expect(await doors.alone(path, work)).toBe('inUse');
        open();
        await vi.waitFor(() => expect(doors.shut(path)).toBe(false));
        const letGo = await doors.hold(path);
        expect(await doors.alone(path, work)).toBe('inUse');
        letGo();
        expect(work).not.toHaveBeenCalled();
        expect(await doors.alone(path, work)).toBe('done');
    });

    it.each(['work that never ends', 'a job that outstays its time', 'work that fails'])(
        'opens again after %s, and no later than it has to',
        async (what) => {
            const { doors, path } = setup();
            vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
            const leave = what.startsWith('a job')
                ? doors.enter({ path, writes: false, until: performance.now() + 100 })
                : () => {};
            let told: AbortSignal | undefined;
            const started = performance.now();
            const alone = doors.alone(path, (signal) => {
                told = signal;
                if (what.endsWith('fails')) {
                    throw new Error('disk');
                }
                return new Promise(() => {});
            });
            if (what.endsWith('fails')) {
                await expect(alone).rejects.toThrow('disk');
                expect(performance.now()).toBe(started);
            } else {
                const last = what.startsWith('a job') ? 100 : 0;
                await vi.advanceTimersByTimeAsync(last + ALONE_MS - 2);
                expect(doors.shut(path)).toBe(true);
                await vi.advanceTimersByTimeAsync(4);
                expect(doors.shut(path)).toBe(false);
                expect(await alone).toBe('inUse');
            }
            expect(doors.shut(path)).toBe(false);
            expect(told?.aborted ?? true).toBe(true);
            leave();
        },
    );

    it('counts holds, and each lets go once', async () => {
        const { doors, path } = setup();
        const first = await doors.hold(path);
        const second = await doors.hold(path);
        first();
        first();
        expect(doors.has(path)).toBe(true);
        second();
        expect(doors.has(path)).toBe(false);
    });

    it('lets a hold in only once work alone is over, and then before any other', async () => {
        const { doors, path } = setup();
        const open = await shut(doors, path);
        const held = vi.fn();
        const holds = [doors.hold(path), doors.hold(path)];
        void holds[0]!.then(held);
        await pause(50);
        expect([held.mock.calls.length, doors.has(path)]).toEqual([0, false]);
        // Work that asks in the moment the door opens finds it held.
        const later = new Promise((resolve) => {
            const wait = () => (doors.shut(path) ? setImmediate(wait) : resolve(doors.alone(path, () => true)));
            wait();
        });
        open();
        expect(await later).toBe('inUse');
        for (const letGo of await Promise.all(holds)) {
            expect(doors.has(path)).toBe(true);
            letGo();
        }
        expect(doors.has(path)).toBe(false);
        expect(await doors.alone(path, () => true)).toBe('done');
    });
});

describe('jobs at the door', () => {
    it('wait outside in the one queue, while other datasets go on, and start in order when it opens', async () => {
        const { runner, doors, path, make, read } = setup({ maxConcurrent: 1 });
        const other = make('other');
        const open = await shut(doors, path);
        const order: string[] = [];
        const waiting = ['first', 'second'].map((name) => read(path).then(() => order.push(name)));
        expect((await read(other)).rows).toEqual([[300]]);
        // None of them holds a process while it waits.
        expect(runner.workers()).toEqual({ used: 0, waiting: 2, processes: 0 });
        open();
        await Promise.all(waiting);
        expect(order).toEqual(['first', 'second']);
        expect(runner.workers()).toEqual({ used: 0, waiting: 0, processes: 0 });
    });

    it('wait no longer than their own time limit', async () => {
        const { runner, doors, path, read } = setup();
        const open = await shut(doors, path);
        const started = performance.now();
        expect(await code(read(path, 150))).toBe('dataspace.query_timeout');
        expect(performance.now() - started).toBeLessThan(ALONE_MS);
        expect(runner.workers()).toEqual({ used: 0, waiting: 0, processes: 0 });
        open();
    });

    it('give their place back when their process is killed, and when they are canceled', async () => {
        const { runner, engine, doors, path } = setup();
        expect(await code(engine.query(path, SLOW, [], { ...CAPS, timeoutMs: 300 }))).toBe('dataspace.query_timeout');
        expect(await doors.alone(path, () => true)).toBe('done');
        const stop = new AbortController();
        const canceled = code(engine.query(path, SLOW, [], { ...CAPS, signal: stop.signal }));
        stop.abort();
        expect(await canceled).toBe('dataspace.query_canceled');
        const dying = code(engine.query(path, SLOW, [], CAPS));
        for (const child of (runner as unknown as { busy: Set<{ kill: (signal: string) => void }> }).busy) {
            child.kill('SIGKILL');
        }
        expect(await dying).toBe('dataspace.query_crashed');
        expect(await doors.alone(path, () => true)).toBe('done');
    });

    it('are turned away when the dataset is deleted, and none of them makes its file again', async () => {
        const { runner, engine, doors, path, read, batch } = setup();
        const open = await shut(doors, path);
        const waiting = [read(path), batch(path, 1_000), engine.vacuum(path, 20_000)].map(code);
        engine.remove(path);
        expect(await Promise.all(waiting)).toEqual(Array(3).fill('dataspace.dataset_file_missing'));
        open();
        // Nor does one whose dataset goes in the moment it starts.
        const late = { path, sql: 'SELECT 1', params: [], maxRows: 1, maxBytes: 100 };
        expect(await code(runner.run(late, 5_000))).toBe('dataspace.dataset_file_missing');
        vi.spyOn(doors, 'admits').mockReturnValue(true);
        expect(await code(runner.vacuum({ path }, 5_000, () => undefined))).toBe('dataspace.dataset_file_missing');
        expect(existsSync(path)).toBe(false);
    });

    it('are turned away when the file moves, but not when it gets a second name', async () => {
        const { runner, engine, doors, path, read } = setup();
        const open = await shut(doors, path);
        const waiting = code(read(path));
        engine.whileLocked(path, () => linkSync(path, `${path}.second`));
        expect(runner.workers().waiting).toBe(1);
        open();
        expect(await waiting).toBe('ok');

        const again = await shut(doors, path);
        const late = code(read(path));
        rmSync(`${path}.second`);
        engine.whileLocked(path, () => renameSync(path, `${path}.moved`));
        expect(await late).toBe('dataspace.dataset_file_missing');
        again();
    });

    it('are out of the dataset when the server stops, whatever they were at', async () => {
        const { runner, doors, path, engine, batch } = setup();
        const running = code(engine.query(path, SLOW, [], { ...CAPS, timeoutMs: 60_000 }));
        await vi.waitFor(() => expect(runner.workers().processes).toBe(1));
        expect(await doors.alone(path, () => true)).toBe('long');
        // Another has its place, and hears of the stop before it has a process.
        const enter = doors.enter.bind(doors);
        vi.spyOn(doors, 'enter').mockImplementationOnce((visit) => {
            const leave = enter(visit);
            runner.close();
            return leave;
        });
        expect(await code(batch(path, 1_000))).toBe('dataspace.shutting_down');
        expect(await running).not.toBe('ok');
        expect(await doors.alone(path, () => true)).toBe('done');
    });

    it('refuse to write at once while a process holds the dataset, also those that waited; reads go on', async () => {
        const { runner, engine, doors, path, read, batch } = setup();
        const open = await shut(doors, path);
        const waited = code(batch(path, 1_000));
        const holding = doors.hold(path);
        open();
        const letGo = await holding;
        expect(await waited).toBe('dataspace.dataset_busy');
        const started = performance.now();
        expect(() => engine.insert(path, 't', [{ id: 1_001 }], ROOM)).toThrow(
            expect.objectContaining({ code: 'dataspace.dataset_busy' }) as Error,
        );
        expect(await code(batch(path, 1_002))).toBe('dataspace.dataset_busy');
        // Without the 2 s a write waits for SQLite's lock.
        expect(performance.now() - started).toBeLessThan(1_500);
        expect((await read(path)).rows).toEqual([[300]]);
        letGo();
        expect(await code(batch(path, 1_003))).toBe('ok');
        expect(runner.workers().used).toBe(0);
    });
});
