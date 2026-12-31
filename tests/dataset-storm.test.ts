import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { afterEach, expect, it, vi } from 'vitest';

import { ALONE_MS, DatasetDoors } from '../src/server/dataspace/doors.js';
import { DatasetEngine } from '../src/server/dataspace/engine.js';
import { QueryRunner } from '../src/server/dataspace/query-runner.js';
import { type JournalMode, WAL_LIMITS } from '../src/server/dataspace/wal.js';

/*
 * Everything that can happen to a dataset, at random and at once
 * (analytics-85): what a table of cases forgets. The order comes from a seed;
 * these three each found a fault that no other test had. Here they run for a
 * moment. `pnpm run storm:datasets` runs each for a minute, on a quiet
 * machine, with bounds on time too; DATASET_STORM_SEED picks one.
 */

const LONG = Number(process.env.DATASET_STORM_MS ?? 0);
const FOR_MS = LONG || 1_500;
const SEEDS = process.env.DATASET_STORM_SEED ? [Number(process.env.DATASET_STORM_SEED)] : [85, 7, 2026];
const ROOM = 2 ** 30;
const TIMEOUT_MS = 3_000;
const LIMITS = {
    ...WAL_LIMITS,
    softBytes: 100_000,
    firmBytes: 300_000,
    lastBytes: 800_000,
    lastWaitMs: 200,
    pauseMs: 20,
};
/** Someone the server doesn't know (a backup, an export): reads a dataset for a while, in a process of its own. */
const OUTSIDER = `const { DatabaseSync } = require('node:sqlite');
process.on('message', ({ path, ms }) => {
    const db = new DatabaseSync(path, { readOnly: true });
    const out = () => { try { db.close(); } catch {} process.send('out'); };
    try {
        db.exec('PRAGMA busy_timeout=50; BEGIN');
        db.prepare('SELECT count(*) FROM t').get();
        setTimeout(out, ms);
    } catch { out(); }
});
process.on('uncaughtException', () => process.send('out'));`;
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

afterEach(() => {
    vi.restoreAllMocks();
});

/** Mulberry32: the same numbers for the same seed. */
function random(seed: number) {
    let a = seed;
    return () => {
        a = (a + 0x6d2b79f5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

/** What a dataset must have, and may have: a batch that was stopped can have been kept. */
interface Known {
    path: string;
    kept: Set<number>;
    unsure: Set<number>;
    gone: boolean;
}

/** Refusals that say that nothing happened, or for a batch that it isn't known. */
const REFUSED = new Set([
    'dataspace.dataset_busy',
    'dataspace.dataset_file_missing',
    'dataspace.query_timeout',
    'dataspace.batch_timeout',
    'dataspace.read_batch_timeout',
    'dataspace.compact_timeout',
    'dataspace.query_canceled',
    'dataspace.query_busy',
]);
const UNSURE = new Set(['dataspace.batch_stopped_unknown', 'dataspace.batch_stopped_committed']);

it.each(SEEDS.flatMap((seed) => (['wal', 'delete'] as const).map((setting) => ({ seed, setting }))))(
    'loses nothing and holds nobody up, whatever comes together ($setting, seed $seed)',
    async ({ setting, seed }) => {
        const next = random(seed);
        const upTo = (n: number) => Math.floor(next() * n);
        const dir = mkdtempSync(join(tmpdir(), 'dataset-storm-'));
        const runner = new QueryRunner();
        let want: JournalMode = setting;
        const engine = new DatasetEngine(runner, undefined, () => want, LIMITS);

        // Nobody else is inside while something has a dataset for itself, and only one brings a -wal in.
        const inside = new Map<string, number>();
        const enter = DatasetDoors.prototype.enter;
        const alone = DatasetDoors.prototype.alone;
        const having = new Set<string>();
        const wrong: string[] = [];
        let shut = 0;
        vi.spyOn(DatasetDoors.prototype, 'enter').mockImplementation(function (this: DatasetDoors, visit) {
            if (this.shut(visit.path)) {
                wrong.push('a job got in while the dataset was taken');
            }
            inside.set(visit.path, (inside.get(visit.path) ?? 0) + 1);
            const leave = enter.call(this, visit);
            let here = true;
            return () => {
                if (here) {
                    here = false;
                    inside.set(visit.path, inside.get(visit.path)! - 1);
                }
                leave();
            };
        });
        vi.spyOn(DatasetDoors.prototype, 'alone').mockImplementation(async function (this: DatasetDoors, path, work) {
            let mine = false;
            try {
                return await alone.call(this, path, (signal) => {
                    if (!mine) {
                        if (having.has(path) || inside.get(path)) {
                            wrong.push('two had a dataset for themselves, or a job was still inside');
                        }
                        mine = true;
                        shut++;
                        having.add(path);
                    }
                    return work(signal);
                });
            } finally {
                if (mine) {
                    having.delete(path);
                }
            }
        });
        const checkpoint = QueryRunner.prototype.checkpoint;
        let bringing = 0;
        let brought = 0;
        vi.spyOn(QueryRunner.prototype, 'checkpoint').mockImplementation(async function (this: QueryRunner, ...args) {
            brought++;
            if (++bringing > 1) {
                wrong.push('two checkpoints at once');
            }
            await checkpoint.apply(this, args).finally(() => bringing--);
        });

        const outsider = spawn(process.execPath, ['--no-warnings', '-e', OUTSIDER], {
            stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
        });
        let reading = 0;
        outsider.on('message', () => reading--);
        let made = 0;
        let id = 0;
        const all: Known[] = [];
        const make = () => {
            const known: Known = {
                path: join(dir, `d${made++}.sqlite`),
                kept: new Set(),
                unsure: new Set(),
                gone: false,
            };
            engine.create(known.path);
            const columns = [
                { name: 'id', type: 'INTEGER' as const, primaryKey: true },
                { name: 'note', type: 'TEXT' as const },
            ];
            engine.createTable(known.path, { table: 't', columns }, ROOM);
            all.push(known);
            return known;
        };
        const live = [make(), make(), make()];
        const paths = new Set<string>();

        const did: Record<string, number> = {};
        const ended: Record<string, number> = {};
        /** On the server's thread, by the journal the file had: one that was just moved has today's until it is switched. */
        const slowest: Record<string, { what: string; ms: number }> = {};
        const modeOf = (path: string) => {
            const db = new DatabaseSync(path, { readOnly: true });
            try {
                return String(Object.values(db.prepare('PRAGMA journal_mode').get()!)[0]);
            } catch {
                return 'delete';
            } finally {
                db.close();
            }
        };
        let longest = { what: '', ms: 0 };
        const refused = (error: unknown) => {
            const { code } = error as { code?: string };
            if (!code || !(REFUSED.has(code) || UNSURE.has(code))) {
                wrong.push(`unexpected: ${code} ${error instanceof Error ? error.message : ''}`);
            }
            ended[code ?? 'none'] = (ended[code ?? 'none'] ?? 0) + 1;
            return code ?? '';
        };
        /** Work on the server's own thread: how long it kept everybody else waiting. */
        const here = (what: string, path: string, work: () => void) => {
            did[what] = (did[what] ?? 0) + 1;
            const mode = modeOf(path);
            const from = performance.now();
            try {
                work();
            } catch (error) {
                refused(error);
            }
            const ms = performance.now() - from;
            // One that took the file into WAL or out of it waited as today.
            const kind = mode === 'wal' && (!existsSync(path) || modeOf(path) === 'wal') ? 'wal' : 'delete';
            slowest[kind] = ms > (slowest[kind]?.ms ?? 0) ? { what, ms } : slowest[kind]!;
        };
        /** Work elsewhere, which has its time limit. */
        const there = async (
            what: string,
            limitMs: number,
            work: () => Promise<unknown>,
            failed?: (code: string) => void,
        ) => {
            did[what] = (did[what] ?? 0) + 1;
            const from = performance.now();
            try {
                await work();
            } catch (error) {
                const code = refused(error);
                failed?.(code);
            }
            const over = performance.now() - from - limitMs;
            longest = over > longest.ms ? { what, ms: over } : longest;
        };
        const rows = (from: number, n: number, bytes: number) =>
            Array.from({ length: n }, (_, i) => ({ id: from + i, note: 'x'.repeat(bytes) }));

        const running = new Set<Promise<unknown>>();
        const start = (work: Promise<unknown>) => {
            running.add(work);
            void work.finally(() => running.delete(work));
        };
        const caps = { maxRows: 5, maxBytes: 10_000, timeoutMs: TIMEOUT_MS };
        const act = () => {
            const which = upTo(live.length);
            const known = live[which]!;
            const { path } = known;
            const dice = upTo(100);
            if (dice < 35) {
                here('write', path, () => {
                    const [from, n] = [(id += 10), 1 + upTo(3)];
                    engine.insert(path, 't', rows(from, n, 20 + upTo(4_000)), ROOM);
                    for (let i = 0; i < n; i++) {
                        known.kept.add(from + i);
                    }
                });
            } else if (dice < 50) {
                const mine = (id += 10);
                const sql = `INSERT INTO t (id, note) VALUES (${mine}, '${'b'.repeat(upTo(20_000))}')`;
                const batch = () =>
                    engine.batch(path, [[{ sql, params: [] }]], ROOM, {
                        writer: 'a',
                        allowDelete: false,
                        timeoutMs: TIMEOUT_MS,
                    });
                start(
                    there(
                        'batch',
                        TIMEOUT_MS,
                        () => batch().then(() => known.kept.add(mine)),
                        (code) => UNSURE.has(code) && known.unsure.add(mine),
                    ),
                );
            } else if (dice < 72) {
                const must = [...known.kept].slice(-3);
                const sql = `SELECT count(*) FROM t WHERE id IN (${must.join(',') || 0})`;
                start(
                    there('read', TIMEOUT_MS, async () => {
                        const { rows: got } = await engine.query(path, sql, [], caps);
                        if (got[0]![0] !== must.length) {
                            wrong.push('a read did not see what was saved before it');
                        }
                    }),
                );
            } else if (dice < 77) {
                // A long one, stopped at its limit or by whoever asked.
                const stop = new AbortController();
                setTimeout(() => stop.abort(), upTo(600));
                const sql =
                    'SELECT count(*) FROM t a, t b, t c, t d WHERE length(a.note || b.note || c.note || d.note) = 1';
                start(
                    there('long read', TIMEOUT_MS, () => engine.query(path, sql, [], { ...caps, signal: stop.signal })),
                );
            } else if (dice < 82) {
                const statements = [1, 2, 3].map(() => ({ sql: 'SELECT count(*) FROM t' }));
                start(
                    there('read batch', TIMEOUT_MS, async () => {
                        const limits = { ...caps, maxTotalBytes: 100_000, totalTimeoutMs: TIMEOUT_MS };
                        const got = await engine.readBatch(path, statements, limits);
                        if (new Set(got.map((one) => one.rows[0]![0])).size !== 1) {
                            wrong.push('a read batch saw two moments');
                        }
                    }),
                );
            } else if (dice < 86) {
                here('read here', path, () => engine.rows(path, 't', 0, 5));
            } else if (dice < 90) {
                reading++;
                outsider.send({ path, ms: upTo(400) });
            } else if (dice < 92) {
                start(there('compact', TIMEOUT_MS, () => engine.vacuum(path, TIMEOUT_MS)));
            } else if (dice < 94) {
                const [asked, ms] = [performance.now(), upTo(150)];
                start(
                    engine.held.hold(path).then(async (letGo) => {
                        // No job here may take longer than its limit, and work alone has a second after them.
                        if (performance.now() - asked > TIMEOUT_MS + ALONE_MS + 1_000) {
                            wrong.push('a hold waited too long at a shut door');
                        }
                        await pause(ms);
                        letGo();
                    }),
                );
            } else if (dice < 96) {
                here('move', path, () => {
                    const to = join(dir, `d${made++}.sqlite`);
                    engine.whileLocked(path, () => renameSync(path, to), 50);
                    paths.add(path);
                    known.path = to;
                });
            } else if (dice < 97) {
                here('delete', path, () => {
                    engine.remove(path);
                    paths.add(path);
                    known.gone = true;
                    live[which] = make();
                });
            } else if (dice < 99) {
                // Its own wait for its turn, and the door's.
                start(there('leave', 60_000, () => engine.wal.leave(path)));
            } else if (setting === 'wal') {
                want = want === 'wal' ? 'delete' : 'wal';
            }
        };
        const until = performance.now() + FOR_MS;
        try {
            while (performance.now() < until) {
                act();
                await pause(running.size > 30 ? 20 : upTo(8));
            }
            want = setting;
            await Promise.all(running);
            await vi.waitFor(() => expect(reading).toBeLessThanOrEqual(0), 25_000);
            for (const known of all) {
                if (known.gone) {
                    continue;
                }
                expect(runner.doors.has(known.path), 'still held').toBe(false);
                // Everybody is out in the end, whatever was held or shut.
                const got = await vi.waitFor(
                    () =>
                        engine.query(known.path, 'SELECT group_concat(id) FROM t', [], {
                            ...caps,
                            maxBytes: 10_000_000,
                        }),
                    { timeout: 20_000, interval: 50 },
                );
                const ids = new Set(
                    String(got.rows[0]![0] ?? '')
                        .split(',')
                        .filter(Boolean)
                        .map(Number),
                );
                expect(
                    [...known.kept].filter((one) => !ids.has(one)),
                    'saved and lost',
                ).toEqual([]);
                const extra = [...ids].filter((one) => !known.kept.has(one) && !known.unsure.has(one));
                expect(extra, 'refused and kept').toEqual([]);
                const db = new DatabaseSync(known.path, { readOnly: true });
                expect(Object.values(db.prepare('PRAGMA integrity_check').get()!)).toEqual(['ok']);
                db.close();
            }
            const summary = JSON.stringify({ setting, seed, did, ended, shut, brought, slowest, longest });
            if (LONG) {
                process.stderr.write(`${summary}\n`);
            }
            expect([...new Set(wrong)], summary).toEqual([]);
            expect(
                [...paths].filter((path) => existsSync(path)),
                'made again after it was gone',
            ).toEqual([]);
            expect(runner.workers()).toEqual({ used: 0, waiting: 0, processes: expect.any(Number) as number });
            if (setting === 'delete') {
                expect({ shut, brought }).toEqual({ shut: 0, brought: 0 });
            } else {
                expect(LONG ? brought : 1).toBeGreaterThan(0);
            }
            if (LONG) {
                // The server answers again within a quarter of a second. In today's mode a write may wait 2 s for
                // another one, and 2 s more for the readers when it commits.
                expect(slowest.wal?.ms ?? 0, summary).toBeLessThan(250);
                expect(slowest.delete?.ms ?? 0, summary).toBeLessThan(4_250);
                // A time limit can only be kept once the server's thread is free.
                expect(longest.ms, summary).toBeLessThan(500 + (slowest.delete?.ms ?? 0));
            }
        } finally {
            outsider.kill('SIGKILL');
            engine.stop();
            runner.close();
            rmSync(dir, { recursive: true, force: true });
        }
    },
    FOR_MS + 120_000,
);
