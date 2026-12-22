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

import { afterEach, expect, it, vi } from 'vitest';

import { QueryRunner } from '../src/server/dataspace/query-runner.js';
import { sharedQueryBudget, sharedSpecRunner } from '../src/server/dataspace/query-spec/run.js';
import { readAbort } from '../src/server/dataspace/table-views.js';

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
    return { r, job, path };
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

it('spends the person’s one budget on a view’s row, index and lookup reads, with the spec runner', async () => {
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
    const budget = sharedQueryBudget(f.space);
    const rows = (as: string) => tableViews.rows(as, f.dataset.id, 't', 'default', { schema: 1, limit: 1 }, 'UTC');
    const index = (as: string) => tableViews.index(as, f.dataset.id, 't', 'default', { schema: 1, limit: 10 }, 'UTC');
    const lookup = (as: string) => tableViews.lookup(as, f.dataset.id, 't', { schema: 1, keys: ['1'] });
    const limited = { status: 429, code: 'dataspace.query_rate_limited' };
    // The production spec runner and the views spend one budget: 118 of Ana's 120 are gone before the reads.
    expect(sharedSpecRunner(f.space)).toBeDefined();
    for (let i = 0; i < 118; i++) {
        budget.charge('u_ana');
    }
    await rows('u_ana');
    const spec = { source: { dataset: f.dataset.id, table: 't' }, measures: [{ name: 'm', op: 'sum', field: 'n' }] };
    expect('ok' in (await sharedSpecRunner(f.space).run('u_ana', { spec, fresh: true }, 'view'))).toBe(false);
    // That was the 120th: every read of a view is refused now.
    await expect(rows('u_ana')).rejects.toMatchObject(limited);
    await expect(index('u_ana')).rejects.toMatchObject(limited);
    await expect(lookup('u_ana')).rejects.toMatchObject(limited);
    await expect(
        sharedSpecRunner(f.space).run('u_ana', { spec, fresh: true }, 'plugin_page' as never),
    ).rejects.toMatchObject(limited);
    // Another person, who may read the dataset too (shared with a Space), has a budget of their own.
    const workspace = (f.space as unknown as { options: { workspace: { dot(id: string): { spaceId: string } } } })
        .options.workspace;
    const shared = f.space.createDataset('u_ana', { name: 'Acme shared' });
    f.space.setGrant('u_ana', { dotId: f.socio.dotId, datasetId: shared.id, access: 'write' });
    await f.space.write(f.socio, shared.id, {
        op: 'create_table',
        input: { table: 't', columns: [{ name: 'id', type: 'INTEGER', primaryKey: true }] },
    });
    f.space.updateDataset('u_ana', shared.id, { sharedSpaceId: workspace.dot(f.socio.dotId).spaceId });
    await expect(
        tableViews.rows('u_ben', shared.id, 't', 'default', { schema: 1, limit: 1 }, 'UTC'),
    ).resolves.toMatchObject({
        rows: [],
    });
    await expect(
        tableViews.index('u_ben', shared.id, 't', 'default', { schema: 1, limit: 10 }, 'UTC'),
    ).resolves.toBeTruthy();
    // Ana is still refused: the other person's reads didn't reset hers.
    await expect(rows('u_ana')).rejects.toMatchObject(limited);
}, 60_000);

it('stops a view’s counts and its export when the request is abandoned', async () => {
    const f = await specFixture([
        { name: 't', columns: [{ name: 'id', type: 'INTEGER', primaryKey: true }], rows: [{ id: 1 }] },
    ]);
    cleanup.push(f.close);
    const queries = vi.spyOn(f.space.engine, 'query');
    const stop = new AbortController();
    stop.abort();
    await expect(
        readAbort.run(stop.signal, () =>
            f.space.tableViews.exportCsv('u_ana', f.dataset.id, 't', 'default', { schema: '1' }, 'UTC'),
        ),
    ).rejects.toMatchObject({ code: 'dataspace.query_canceled' });
    expect(queries).not.toHaveBeenCalled();
});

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

it('reserves a slot as it admits: concurrent run, batch and readBatch calls never exceed the limit', async () => {
    const { r, job, path } = runner({ maxConcurrent: 1, maxQueued: 10 });
    const read = { path, statements: [{ sql: SLOW, params: [] }], maxRows: 1, maxBytes: 1_000, maxTotalBytes: 1_000 };
    const batch = { path, statements: [], writer: 'tests', maxBytes: 1_000_000, allowDelete: false, marker: 'm' };
    const calls = [
        settle(r.readBatch(read, 400, 400)),
        settle(r.readBatch(read, 400, 400)),
        settle(r.run(job(), 400)),
        settle(r.run(job(), 400)),
        settle(r.batch(batch as never, 400, () => false)),
    ];
    // One runs; the others wait their turn, and no more than one process ever works at once.
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(r.workers()).toEqual({ used: 1, waiting: 4, processes: 1 });
    await Promise.all(calls);
    expect(r.workers().used).toBe(0);
});

it('hands a slot on when the job that was given it is abandoned first', async () => {
    const { r, job } = runner({ maxConcurrent: 1, maxQueued: 10 });
    const first = new AbortController();
    const second = new AbortController();
    const a = settle(r.run(job(), 20_000, first.signal));
    const b = settle(r.run(job('SELECT 1'), 20_000, second.signal));
    const c = settle(r.run(job('SELECT 1'), 20_000));
    // The first ends and hands its slot to the second in the same tick the second is abandoned.
    first.abort();
    second.abort();
    expect(await a).toBe('dataspace.query_canceled');
    expect(await b).toBe('dataspace.query_canceled');
    expect(await c).toBe('ok');
    expect(r.workers().used).toBe(0);
});

it('counts a write batch’s wait in its time limit, and refuses jobs after the runner closes', async () => {
    const { r, job, path } = runner({ maxConcurrent: 1, maxQueued: 10 });
    const running = settle(r.run(job(), 300));
    const started = Date.now();
    const batch = { path, statements: [], writer: 'tests', maxBytes: 1_000_000, allowDelete: false, marker: 'm' };
    const queued = await settle(r.batch(batch as never, 600, () => false));
    void running;
    // It waited about 300 ms for the process, then had what was left of its 600 ms, not a new 600.
    expect(['dataspace.batch_timeout', 'dataspace.batch_failed', 'ok']).toContain(queued);
    expect(Date.now() - started).toBeLessThan(1_000);
    const waiting = settle(r.run(job(), 5_000));
    const second = settle(r.run(job(), 5_000));
    r.close();
    expect(await second).toBe('dataspace.shutting_down');
    void waiting;
    expect(await settle(r.run(job('SELECT 1'), 5_000))).toBe('dataspace.shutting_down');
    expect(await settle(r.readBatch({ path, statements: [], maxRows: 1, maxBytes: 1, maxTotalBytes: 1 }, 1, 1))).toBe(
        'dataspace.shutting_down',
    );
});

it('stops a read batch that waits or runs when its request is abandoned', async () => {
    const { r, path } = runner({ maxConcurrent: 1, maxQueued: 10 });
    const read = { path, statements: [{ sql: SLOW, params: [] }], maxRows: 1, maxBytes: 1_000, maxTotalBytes: 1_000 };
    const running = new AbortController();
    const waiting = new AbortController();
    const first = settle(r.readBatch(read, 20_000, 20_000, running.signal));
    const second = settle(r.readBatch(read, 20_000, 20_000, waiting.signal));
    waiting.abort();
    expect(await second).toBe('dataspace.query_canceled');
    running.abort();
    expect(await first).toBe('dataspace.query_canceled');
    expect(r.workers()).toEqual({ used: 0, waiting: 0, processes: 0 });
});
