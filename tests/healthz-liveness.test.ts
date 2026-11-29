// `/healthz` answers from memory (CB-318): a database held by another
// process (a new version's backup and migrations at an upgrade) can't make
// the container's liveness check time out. Its details come from a
// snapshot reloaded off the request path, with a staleness bound.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync, StatementSync } from 'node:sqlite';

import { Context } from 'effect';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { readsWithoutWaiting } from '@socio/data/lock-probe';

import { HEALTH_REFRESH_MS, HEALTH_STALE_MS, HealthSnapshot } from '../src/server/composition/app/health-snapshot.js';
import { AppStatus } from '../src/server/composition/app/status.js';
import { mountProcessRoutes } from '../src/server/composition/http/index.js';
import type { LeaderLease } from '../src/server/runtime/background.js';

import { testDatabaseFile } from './helpers/test-database.js';
import { makeTestRuntime } from './helpers/test-runtime.js';

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
    vi.restoreAllMocks();
    for (const cleanup of cleanups.splice(0).reverse()) {
        await cleanup();
    }
});

function tempDir() {
    const dir = mkdtempSync(join(tmpdir(), 'socio-healthz-'));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    return dir;
}

/** Blocks the thread, as a statement waiting out `busy_timeout` does. */
const block = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/**
 * Every statement on any connection from here on waits `ms` first, as
 * while another process holds the file, and is counted.
 */
function wedgeDatabase(ms: number) {
    const counts = { statements: 0 };
    const wrap = <T extends object>(proto: T, name: keyof T) => {
        const original = proto[name] as (...args: unknown[]) => unknown;
        vi.spyOn(proto, name as never).mockImplementation(function (this: unknown, ...args: unknown[]) {
            counts.statements++;
            block(ms);
            return original.apply(this, args);
        } as never);
    };
    wrap(DatabaseSync.prototype, 'prepare');
    wrap(DatabaseSync.prototype, 'exec');
    for (const name of ['get', 'all', 'run', 'iterate'] as const) {
        wrap(StatementSync.prototype, name);
    }
    return counts;
}

async function served() {
    const dir = tempDir();
    const path = testDatabaseFile(join(dir, 'app.db'));
    const t = await makeTestRuntime({ database: path, app: {} });
    cleanups.push(() => t.dispose());
    mountProcessRoutes(t.app, t.edge, { state: 'leader' } as LeaderLease);
    const status = Context.get(t.edge.services, AppStatus);
    // The first details, as before the server listens.
    await status.refreshHealth();
    return { ...t, path, status };
}

describe('/healthz', () => {
    it('answers at once, without the database, while another connection holds a write transaction', async () => {
        const { app, path, status } = await served();
        const other = new DatabaseSync(path);
        cleanups.push(() => other.close());
        other.exec('BEGIN IMMEDIATE');
        other.exec('UPDATE settings SET value=value WHERE id=1');
        cleanups.push(() => other.exec('ROLLBACK'));

        const counts = wedgeDatabase(3000);
        const started = performance.now();
        const response = await app.request('/healthz');
        const elapsed = performance.now() - started;

        expect(response.status).toBe(200);
        expect(elapsed).toBeLessThan(1000);
        expect(counts.statements).toBe(0);
        expect(await response.json()).toMatchObject({
            ok: true,
            leader: 'leader',
            version: expect.any(String),
            model: expect.any(Boolean),
            dataKey: 'not_set',
        });
        // The same details read now wait on the database: what /healthz did before.
        vi.restoreAllMocks();
        const slow = wedgeDatabase(200);
        const deep = performance.now();
        await status.health();
        expect(slow.statements).toBeGreaterThan(0);
        expect(performance.now() - deep).toBeGreaterThanOrEqual(200);
    });

    it('stays 200 with only liveness and draining when the details are stale', async () => {
        const { app, platform } = await served();
        const later = Date.now() + HEALTH_STALE_MS + 1000;
        vi.spyOn(Date, 'now').mockReturnValue(later);
        platform.drain();
        const started = performance.now();
        const response = await app.request('/healthz');
        expect(performance.now() - started).toBeLessThan(1000);
        expect(response.status).toBe(200);
        const body = await response.json();
        expect(body).toMatchObject({ ok: true, details: 'stale', draining: true, leader: 'leader' });
        expect(body).not.toHaveProperty('dataKey');
    });
});

describe('readsWithoutWaiting', () => {
    it('says no at once while another connection holds the file exclusively, and yes after', () => {
        const path = join(tempDir(), 'locked.db');
        const holder = new DatabaseSync(path);
        cleanups.push(() => holder.close());
        // A rollback journal, where an exclusive lock keeps readers out.
        holder.exec('PRAGMA journal_mode=DELETE; CREATE TABLE t (x)');
        expect(readsWithoutWaiting(path)).toBe(true);
        holder.exec('BEGIN EXCLUSIVE; INSERT INTO t VALUES (1)');
        const started = performance.now();
        expect(readsWithoutWaiting(path)).toBe(false);
        expect(performance.now() - started).toBeLessThan(500);
        holder.exec('COMMIT');
        expect(readsWithoutWaiting(path)).toBe(true);
    });

    it('says no for a file that is not there', () => {
        expect(readsWithoutWaiting(join(tempDir(), 'missing.db'))).toBe(false);
    });
});

describe('HealthSnapshot', () => {
    function snapshot(options: { free?: () => boolean; load?: () => Promise<number> } = {}) {
        let now = 0;
        let loads = 0;
        const deferred: Array<() => void> = [];
        const logs: string[] = [];
        const s = new HealthSnapshot({
            load: options.load ?? (async () => ++loads),
            ...(options.free ? { free: options.free } : {}),
            now: () => now,
            defer: (run) => deferred.push(run),
            log: (line) => logs.push(line),
        });
        const flush = async () => {
            for (const run of deferred.splice(0)) {
                run();
            }
            await s.refresh();
        };
        return {
            s,
            flush,
            logs,
            deferred,
            advance: (ms: number) => (now += ms),
            loads: () => loads,
        };
    }

    it('is pending before the first load, and the read only schedules one', async () => {
        const { s, flush, deferred, loads } = snapshot();
        expect(s.read()).toEqual({ state: 'pending' });
        expect(deferred).toHaveLength(1);
        expect(loads()).toBe(0);
        // One scheduled reload at a time.
        s.read();
        expect(deferred).toHaveLength(1);
        await flush();
        expect(s.read()).toEqual({ state: 'fresh', value: 1 });
    });

    it('reloads after the refresh interval, off the read', async () => {
        const { s, flush, deferred, advance, loads } = snapshot();
        await s.refresh();
        advance(HEALTH_REFRESH_MS - 1);
        expect(s.read()).toEqual({ state: 'fresh', value: 1 });
        expect(deferred).toHaveLength(0);
        advance(1);
        // Due: still the old details for this read, a reload after it.
        expect(s.read()).toEqual({ state: 'fresh', value: 1 });
        expect(loads()).toBe(1);
        await flush();
        expect(loads()).toBe(2);
        expect(s.read()).toEqual({ state: 'fresh', value: 2 });
    });

    it('skips reloads while the database is busy, and goes stale past the bound', async () => {
        let free = true;
        const { s, flush, advance, loads } = snapshot({ free: () => free });
        await s.refresh();
        free = false;
        advance(HEALTH_REFRESH_MS);
        s.read();
        await flush();
        expect(loads()).toBe(1);
        advance(HEALTH_STALE_MS - HEALTH_REFRESH_MS);
        expect(s.read()).toEqual({ state: 'fresh', value: 1 });
        advance(1);
        expect(s.read()).toEqual({ state: 'stale' });
        free = true;
        await flush();
        expect(s.read()).toEqual({ state: 'fresh', value: 2 });
    });

    it('keeps the old details when a load fails, logs once, and goes stale', async () => {
        let fail = false;
        let value = 0;
        const { s, advance, logs } = snapshot({
            load: async () => {
                if (fail) {
                    throw new Error('locked');
                }
                return ++value;
            },
        });
        await s.refresh();
        fail = true;
        advance(HEALTH_REFRESH_MS);
        expect(await s.refresh()).toBe(false);
        expect(await s.refresh()).toBe(false);
        expect(logs).toHaveLength(1);
        expect(logs[0]).toContain('locked');
        expect(s.read()).toEqual({ state: 'fresh', value: 1 });
        advance(HEALTH_STALE_MS);
        expect(s.read()).toEqual({ state: 'stale' });
    });

    it('runs one load at a time', async () => {
        let release!: () => void;
        let loads = 0;
        const s = new HealthSnapshot({
            load: () =>
                new Promise<number>((resolve) => {
                    loads++;
                    release = () => resolve(loads);
                }),
            defer: () => {},
        });
        const first = s.refresh();
        expect(s.refresh()).toBe(first);
        release();
        expect(await first).toBe(true);
        expect(loads).toBe(1);
    });
});
