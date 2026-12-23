import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { DatasetEngine, STAMP_BACKFILL_CHUNK } from '../src/server/dataspace/engine.js';
import { QueryRunner } from '../src/server/dataspace/query-runner.js';

// CB-451: what the row-stamp backfill logs, for whoever upgrades a site.

const MB = 1024 * 1024;
const RESERVE = 64 * MB;
const SECRET = 'Zed-Payroll-Secret';
let dir: string;
let runner: QueryRunner;
let engine: DatasetEngine;
let n = 0;

beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'cb-row-stamps-log-'));
    runner = new QueryRunner();
    engine = new DatasetEngine(runner);
});
afterAll(() => {
    runner.close();
    rmSync(dir, { recursive: true, force: true });
});
afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    engine.onStampBatch = undefined;
});

/** A file named `<id>.sqlite` whose rows were written before stamps existed. */
function dataset(id: string, rows: number, valueLength = 1) {
    const path = join(dir, `${id}-${++n}`, `${id}.sqlite`);
    engine.create(path);
    const db = new DatabaseSync(path);
    db.exec(`CREATE TABLE ${SECRET.replaceAll('-', '_')} (k TEXT PRIMARY KEY, v TEXT)`);
    db.exec('BEGIN');
    const insert = db.prepare(`INSERT INTO ${SECRET.replaceAll('-', '_')} (k, v) VALUES (?, ?)`);
    for (let i = 0; i < rows; i++) {
        insert.run(`${SECRET}-${String(i).padStart(6, '0')}-${'k'.repeat(valueLength)}`, SECRET);
    }
    db.exec('COMMIT');
    db.close();
    return path;
}
function capture(id: string) {
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    return {
        info: () => info.mock.calls.map((call) => call.join(' ')).filter((line) => line.includes(`dataset ${id}`)),
        warn: () => warn.mock.calls.map((call) => call.join(' ')).filter((line) => line.includes(`dataset ${id}`)),
    };
}
const expectNoLeak = (lines: string[], path: string) => {
    for (const line of lines) {
        expect(line).not.toContain(SECRET);
        expect(line.toLowerCase()).not.toContain('payroll');
        expect(line).not.toContain(path);
        expect(line).not.toContain(dir);
    }
};

describe('row stamp backfill log', () => {
    it('logs a start and a finish for a backfill that completes, by dataset id only', async () => {
        const path = dataset('ds_abc123', 50);
        const lines = capture('ds_abc123');
        const free = engine.freeBytes;
        engine.freeBytes = () => 1024 ** 3;
        try {
            engine.stampToken(path);
            await engine.stampsReady(path);
        } finally {
            engine.freeBytes = free;
        }
        const info = lines.info();
        expect(info).toHaveLength(2);
        expect(info[0]).toMatch(
            /^Data space: preparing row stamps for dataset ds_abc123: 1 tables, 50 rows, keeping 67108864 bytes/,
        );
        expect(info[1]).toMatch(/^Data space: row stamps for dataset ds_abc123 are ready: 50 rows, 1 tables, \d+ s\./);
        expect(lines.warn()).toEqual([]);
        expectNoLeak(info, path);
    });

    it('warns with the progress, free bytes and margin when the disk runs low', async () => {
        const path = dataset('ds_lowdisk', STAMP_BACKFILL_CHUNK * 3, 300);
        const lines = capture('ds_lowdisk');
        const free = engine.freeBytes;
        // Passes the start check, not a batch's margin (64 x its key bytes + 4 MiB).
        engine.freeBytes = () => RESERVE + 10 * MB;
        try {
            engine.stampToken(path);
            await engine.stampsReady(path);
        } finally {
            engine.freeBytes = free;
        }
        const warn = lines.warn();
        expect(warn).toHaveLength(1);
        const [, needs, reserve, margin] =
            /^Data space: row stamps for dataset ds_lowdisk stopped for lack of disk space at \d+\/\d+ rows \(free 77594624 bytes, needs (\d+) bytes: a reserve of (\d+) plus (\d+) for the stamps\)\./.exec(
                warn[0]!,
            ) ?? [];
        // What the refusal really needs: the reserve plus the batch's margin, more than is free.
        expect(Number(reserve)).toBe(RESERVE);
        expect(Number(needs)).toBe(RESERVE + Number(margin));
        expect(Number(needs)).toBeGreaterThan(77594624);
        expect(lines.info().some((line) => line.includes('are ready'))).toBe(false);
        expectNoLeak([...warn, ...lines.info()], path);
    });

    it('throttles warnings from when the last one was logged, not from when its run started', async () => {
        const path = dataset('ds_latefail', STAMP_BACKFILL_CHUNK * 3, 300);
        const lines = capture('ds_latefail');
        vi.useFakeTimers({ toFake: ['Date'] });
        const free = engine.freeBytes;
        // The first run takes minutes before the disk refuses it; the retry comes right after.
        let slow = true;
        engine.freeBytes = () => {
            if (slow) {
                vi.advanceTimersByTime(120_000);
            }
            return RESERVE + 10 * MB;
        };
        try {
            engine.stampToken(path);
            await engine.stampsReady(path);
            expect(lines.warn()).toHaveLength(1);
            slow = false;
            engine.stampToken(path);
            await engine.stampsReady(path);
        } finally {
            engine.freeBytes = free;
        }
        // The retry failed within the minute of the first warning: no second line.
        expect(lines.warn()).toHaveLength(1);
    });

    it('warns when the start check refuses the file', async () => {
        const path = dataset('ds_nostart', 20);
        const lines = capture('ds_nostart');
        const free = engine.freeBytes;
        engine.freeBytes = () => 1 * MB;
        try {
            engine.stampToken(path);
            await engine.stampsReady(path);
        } finally {
            engine.freeBytes = free;
        }
        // stampToken and stampsReady each start the job: one warning, not two.
        expect(lines.warn()).toHaveLength(1);
        expect(lines.warn()[0]).toMatch(/ds_nostart stopped for lack of disk space at 0\/20 rows \(free 1048576 bytes/);
        expectNoLeak(lines.warn(), path);
    });

    it('logs progress at most once a minute', async () => {
        const path = dataset('ds_slow', STAMP_BACKFILL_CHUNK * 5);
        const lines = capture('ds_slow');
        vi.useFakeTimers({ toFake: ['Date'] });
        // Each batch takes 40 simulated seconds.
        engine.onStampBatch = () => vi.advanceTimersByTime(40_000);
        const free = engine.freeBytes;
        engine.freeBytes = () => 1024 ** 3;
        try {
            engine.stampToken(path);
            await engine.stampsReady(path);
        } finally {
            engine.freeBytes = free;
        }
        const progress = lines.info().filter((line) => /\d+\/\d+ rows \(\d+%\)/.test(line));
        // Batches end at 0, 40, 80, 120, 160 s...: a line after the third (80 s) and
        // the fifth (160 s), none in between.
        expect(progress).toHaveLength(2);
        expect(progress[0]).toMatch(/^Data space: row stamps for dataset ds_slow: \d+\/\d+ rows \(\d+%\)\.$/);
        expect(lines.info().filter((line) => line.includes('are ready'))[0]).toMatch(
            /ready: \d+ rows, 1 tables, 2\d\d s\./,
        );
        expectNoLeak(lines.info(), path);
    });
});
