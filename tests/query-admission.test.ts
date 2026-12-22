/**
 * Query admission (CB-451, CB-452): the work a request can start is
 * bounded. The runner's waiting queue is bounded and its deadline counts
 * the wait; an abandoned job leaves; a view's reads (rows, indexes,
 * lookups) spend the person's one query budget; a dashboard's runs have
 * a budget of their own, so they can't starve what other surfaces need.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { afterEach, expect, it } from 'vitest';

import { QueryRunner } from '../src/server/dataspace/query-runner.js';

import { specFixture } from './helpers/spec-fixture.js';

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
    for (const fn of cleanup.splice(0).reverse()) {
        await fn();
    }
});

const SLOW = 'WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c) SELECT count(*) FROM c';

function runner(options: ConstructorParameters<typeof QueryRunner>[0]) {
    const dir = mkdtempSync(join(tmpdir(), 'cb-admission-'));
    const path = join(dir, 'd.sqlite');
    const db = new DatabaseSync(path);
    db.exec('CREATE TABLE t (id INTEGER)');
    db.close();
    const r = new QueryRunner(options);
    cleanup.push(() => {
        r.close();
        rmSync(dir, { recursive: true, force: true });
    });
    const job = (sql = SLOW) => ({ path, sql, params: [], maxRows: 10, maxBytes: 10_000 });
    return { r, job };
}

const settle = <T>(promise: Promise<T>) =>
    promise.then(
        () => 'ok',
        (error: { code?: string }) => error.code ?? 'error',
    );

it('refuses a job when the waiting queue is full, and counts the wait in the deadline', async () => {
    const { r, job } = runner({ maxConcurrent: 1, maxQueued: 1 });
    const started = Date.now();
    const running = settle(r.run(job(), 700));
    const waiting = settle(r.run(job(), 700));
    // The queue holds one: the next is refused at once, not queued.
    expect(await settle(r.run(job(), 700))).toBe('dataspace.query_busy');
    expect(Date.now() - started).toBeLessThan(400);
    expect(await running).toBe('dataspace.query_timeout');
    expect(await waiting).toBe('dataspace.query_timeout');
    // Both were stopped at their own deadline from the start: not one after the other.
    expect(Date.now() - started).toBeLessThan(1_300);
});

it('takes an abandoned job out of the queue, and stops one that runs', async () => {
    const { r, job } = runner({ maxConcurrent: 1, maxQueued: 1 });
    const running = new AbortController();
    const queued = new AbortController();
    const first = settle(r.run(job(), 20_000, running.signal));
    const second = settle(r.run(job(), 20_000, queued.signal));
    queued.abort();
    expect(await second).toBe('dataspace.query_canceled');
    // Its place in the queue is free again: a job queues behind the running one.
    const third = settle(r.run(job('SELECT 1'), 20_000));
    running.abort();
    expect(await first).toBe('dataspace.query_canceled');
    // The running one was killed, so the process is free for the third.
    expect(await third).toBe('ok');
    const stop = new AbortController();
    stop.abort();
    expect(await settle(r.run(job('SELECT 1'), 5_000, stop.signal))).toBe('dataspace.query_canceled');
}, 30_000);

it('spends the person’s one budget on a view’s row, index and lookup reads', async () => {
    const f = await specFixture([
        {
            name: 't',
            columns: [
                { name: 'id', type: 'INTEGER', primaryKey: true },
                { name: 'n', type: 'INTEGER' },
            ],
            rows: [
                { id: 1, n: 5 },
                { id: 2, n: 7 },
            ],
        },
    ]);
    cleanup.push(f.close);
    const { tableViews } = f.space;
    const read = () => tableViews.rows('u_ana', f.dataset.id, 't', 'default', { schema: 1, limit: 1 }, 'UTC');
    // 120 reads a minute for a person, whatever they read with.
    let refused: unknown;
    let done = 0;
    for (; done < 130; done++) {
        try {
            await read();
        } catch (error) {
            refused = error;
            break;
        }
    }
    expect(done).toBeGreaterThan(50);
    expect(done).toBeLessThanOrEqual(120);
    expect(refused).toMatchObject({ status: 429, code: 'dataspace.query_rate_limited' });
    // Another person has a budget of their own.
    await expect(
        tableViews.rows('u_ben', f.dataset.id, 't', 'default', { schema: 1, limit: 1 }, 'UTC'),
    ).rejects.not.toMatchObject({ code: 'dataspace.query_rate_limited' });
    // The lookup and the index are charged the same.
    await expect(tableViews.lookup('u_ana', f.dataset.id, 't', { schema: 1, keys: ['1'] })).rejects.toMatchObject({
        code: 'dataspace.query_rate_limited',
    });
}, 60_000);

it('gives a dashboard’s runs a budget of their own', async () => {
    const f = await specFixture([{ name: 't', columns: [{ name: 'n', type: 'INTEGER' }], rows: [{ n: 1 }] }], {
        perMinute: 3,
        dashboardPerMinute: 50,
    });
    cleanup.push(f.close);
    const spec = (i: number) => ({
        source: { dataset: f.dataset.id, table: 't' },
        measures: [{ name: `m${i}`, op: 'sum', field: 'n' }],
    });
    // Twenty distinct block queries: more than the person's budget for everything else.
    for (let i = 0; i < 20; i++) {
        const answer = await f.runner.run('u_ana', { spec: spec(i) }, 'dashboard');
        expect('ok' in answer).toBe(false);
    }
    // They left the budget of views, plugin pages and agents untouched.
    for (let i = 100; i < 103; i++) {
        expect('ok' in (await f.runner.run('u_ana', { spec: spec(i) }, 'view'))).toBe(false);
    }
    await expect(f.runner.run('u_ana', { spec: spec(104) }, 'view')).rejects.toMatchObject({ status: 429 });
});
