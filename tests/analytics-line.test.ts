/**
 * The line for the analytics process: who is served next, who is refused, and
 * who leaves; then the process under it, with a stand-in for DuckDB's.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import type { WorkerJob } from '../src/server/dataspace/analytics/ipc.js';
import { Line, LINE_MAX, WAIT_MS, type Turn } from '../src/server/dataspace/analytics/line.js';
import { DatasetAnalytics } from '../src/server/dataspace/analytics/process.js';
import type { ScheduledReads } from '../src/server/dataspace/contract.js';
import { SpecRunner } from '../src/server/dataspace/query-spec/run.js';

import { specFixture } from './helpers/spec-fixture.js';

// Real processes and queries: a slow computer needs its time.
vi.setConfig({ testTimeout: 60_000 });

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
    for (const fn of cleanup.splice(0).reverse()) {
        await fn();
    }
});

const BUSY = { status: 429, code: 'dataspace.analytics_busy' };
const settled = () => new Promise((resolve) => setImmediate(resolve));

describe('the line', () => {
    /** One place, taken: each asks by name, and `order` is who was served. */
    async function world() {
        const line = new Line();
        const order: string[] = [];
        await line.enter({ of: 'first', asks: 'person' }, 1);
        const ask = (name: string, turn: Turn) => {
            const asked = line.enter(turn, 1).then(() => order.push(name));
            asked.catch(() => {});
            return asked;
        };
        const all = async () => {
            while (line.queued || line.running) {
                line.leave();
                await settled();
            }
            return order.join(' ');
        };
        return { line, ask, all };
    }
    const dashboard = (of: string): Turn => ({ of, asks: 'person', patient: true });

    it('serves people in turn, whoever asked for more, or first', async () => {
        const { ask, all } = await world();
        for (let i = 1; i <= 4; i++) {
            void ask(`ada${i}`, dashboard('ada'));
        }
        void ask('bob1', dashboard('bob'));
        void ask('bob2', dashboard('bob'));
        expect(await all()).toBe('ada1 bob1 ada2 bob2 ada3 ada4');
    });

    it('serves a person’s view before their own dashboard, and people before agents', async () => {
        const { ask, all } = await world();
        void ask('agent', { of: 'agents of ada', asks: 'agent' });
        void ask('ada1', dashboard('ada'));
        void ask('ada2', dashboard('ada'));
        void ask('bob1', dashboard('bob'));
        void ask('view', { of: 'ada', asks: 'person' });
        expect(await all()).toBe('view bob1 ada1 ada2 agent');
    });

    it('refuses what waited long, but the dashboards, which end on their own signal', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        cleanup.push(() => vi.useRealTimers());
        const { line, ask, all } = await world();
        const [view, agent] = [
            ask('view', { of: 'ada', asks: 'person' }),
            ask('agent', { of: 'agents of ada', asks: 'agent' }),
        ];
        void ask('ada', dashboard('ada'));
        vi.advanceTimersByTime(WAIT_MS);
        await expect(view).rejects.toMatchObject(BUSY);
        await expect(agent).rejects.toMatchObject(BUSY);
        expect(line.queued).toBe(1);
        expect(await all()).toBe('ada');
    });

    it('refuses one read too many of a kind, never for the dashboards or the agents that wait', async () => {
        const { line, ask } = await world();
        for (let i = 0; i < 3 * LINE_MAX; i++) {
            void ask('dashboard', dashboard('ada'));
        }
        for (let i = 0; i < LINE_MAX; i++) {
            void ask('agent', { of: 'agents of ada', asks: 'agent' });
        }
        await expect(ask('agent', { of: 'agents of bob', asks: 'agent' })).rejects.toMatchObject(BUSY);
        for (let i = 0; i < LINE_MAX; i++) {
            void ask('view', { of: 'ada', asks: 'person' });
        }
        expect(line.queued).toBe(5 * LINE_MAX);
        await expect(ask('view', { of: 'bob', asks: 'person' })).rejects.toMatchObject(BUSY);
    });

    it('lets writes wait as long as it takes, however many people wait, up to a cap of their own', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        cleanup.push(() => vi.useRealTimers());
        const { line, ask, all } = await world();
        const write: Turn = { of: 'writes', asks: 'write' };
        for (let i = 0; i < LINE_MAX; i++) {
            void ask('view', { of: `p${i}`, asks: 'person' });
        }
        await expect(ask('view', { of: 'late', asks: 'person' })).rejects.toMatchObject(BUSY);
        for (let i = 0; i < LINE_MAX; i++) {
            void ask('write', write);
        }
        await expect(ask('write', write)).rejects.toMatchObject(BUSY);
        vi.advanceTimersByTime(10 * WAIT_MS);
        // The views were told to try again; no write was.
        expect(line.queued).toBe(LINE_MAX);
        expect(await all()).toBe(Array(LINE_MAX).fill('write').join(' '));
    });

    it('gives the schedule a free place, and never one in the line', async () => {
        const { line, ask } = await world();
        const nightly: Turn = { of: 'schedule', asks: 'schedule' };
        await expect(ask('nightly', nightly)).rejects.toMatchObject(BUSY);
        expect(line.queued).toBe(0);
        line.leave();
        await ask('nightly', nightly);
        expect(line.running).toBe(1);
    });

    it('drops who leaves, with their reason, and keeps to the places there are', async () => {
        const { line, ask, all } = await world();
        const leaves = new AbortController();
        const gone = ask('ada', { ...dashboard('ada'), signal: leaves.signal });
        void ask('bob', dashboard('bob'));
        leaves.abort(new Error('They left.'));
        await expect(gone).rejects.toThrow('They left.');
        await expect(ask('late', { ...dashboard('ada'), signal: leaves.signal })).rejects.toThrow('They left.');
        expect(line.queued).toBe(1);
        // The place goes to who waits, not to who asks as it comes free.
        line.leave();
        void ask('cam', dashboard('cam'));
        expect([line.running, line.queued]).toEqual([1, 1]);
        expect(await all()).toBe('bob cam');
        expect(line.running).toBe(0);
    });
});

describe('the process', () => {
    /**
     * A stand-in that answers each query after the ms its SQL says, with how
     * often it was asked for this one; `stuck` never answers, and `cancel` ends one.
     */
    function analytics() {
        const dir = mkdtempSync(join(tmpdir(), 'cb-analytics-line-'));
        cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
        const entry = join(dir, 'worker.mjs');
        writeFileSync(
            entry,
            `const timers = new Map();
process.on('message', (m) => {
  if (m.shutdown) process.exit(0);
  if (m.cancel) {
    clearTimeout(timers.get(m.cancel));
    process.send({ id: m.cancel, ok: false, status: 409, error: 'Canceled.', code: 'dataspace.query_canceled' });
    return;
  }
  if (m.job.sql === 'stuck') return;
  timers.set(m.id, setTimeout(() => process.send({ id: m.id, ok: true, value: process.pid }), Number(m.job.sql)));
});
process.on('disconnect', () => process.exit(0));`,
        );
        const process = new DatasetAnalytics('child', { entry });
        cleanup.push(() => process.close());
        return process;
    }
    const query = (sql: string) => ({ kind: 'query', sql }) as unknown as WorkerJob;

    it('counts no waiting toward a query’s time', async () => {
        const process = analytics();
        await process.run({ kind: 'ping', sql: '0' } as never, { timeoutMs: 5_000, concurrency: 1 });
        const three = ['300', '300', '300'].map((ms) =>
            process.run(query(ms), { timeoutMs: 600, concurrency: 1, turn: { of: 'ada', asks: 'person' } }),
        );
        expect(await Promise.all(three)).toHaveLength(3);
    });

    it('runs again, once, what was beside a query past its time, and what waited as ever', async () => {
        const process = analytics();
        const first = await process.run<number>(query('0'), { timeoutMs: 5_000, concurrency: 2 });
        const stuck = process.run(query('stuck'), { timeoutMs: 400, concurrency: 2 });
        const beside = process.run<number>(query('800'), { timeoutMs: 5_000, concurrency: 2 });
        const waited = process.run<number>(query('10'), { timeoutMs: 5_000, concurrency: 2 });
        await expect(stuck).rejects.toMatchObject({ status: 504 });
        const [again, after] = [await beside, await waited];
        expect(again).not.toBe(first);
        expect(after).toBe(again);
    });

    it('refuses none of three appends behind two long queries', async () => {
        const process = analytics();
        const options = { timeoutMs: 5_000, concurrency: 2 };
        const long = [query('600'), query('600')].map((job) =>
            process.run(job, { ...options, turn: { of: 'ada', asks: 'person' } }),
        );
        const appends = [1, 2, 3].map(() => process.run({ kind: 'stage', sql: '20' } as never, options));
        await vi.waitFor(() => expect(process.status()).toMatchObject({ running: 2, queued: 3 }));
        expect(await Promise.all([...long, ...appends])).toHaveLength(5);
    });

    it('starts nothing once it closes, not even a job whose turn had just come', async () => {
        const shutDown = { status: 409, code: 'dataspace.shutting_down' };
        const process = analytics();
        const admitted = process.run(query('0'), { timeoutMs: 5_000, concurrency: 1 });
        const closing = process.close();
        await expect(admitted).rejects.toMatchObject(shutDown);
        await closing;
        expect(process.status()).toMatchObject({ state: 'idle', running: 0 });

        // One that waited, given the place as the job before it ends.
        const other = analytics();
        const first = other.run(query('50'), { timeoutMs: 5_000, concurrency: 1 });
        const next = other.run(query('0'), { timeoutMs: 5_000, concurrency: 1 });
        const closed = first.then(
            () => other.close(),
            () => other.close(),
        );
        await expect(next).rejects.toMatchObject(shutDown);
        await closed;
        expect(other.status()).toMatchObject({ state: 'idle', running: 0, queued: 0 });
    });

    it('lets writes, one after another, take a single turn between them', async () => {
        const process = analytics();
        const order: string[] = [];
        const write = (n: number) =>
            process
                .run({ kind: 'ping', sql: '20' } as never, { timeoutMs: 5_000, concurrency: 1 })
                .then(() => order.push(`write${n}`));
        const read = process.run(query('20'), {
            timeoutMs: 5_000,
            concurrency: 1,
            turn: { of: 'ada', asks: 'person', patient: true },
        });
        await Promise.all([
            read,
            write(1),
            write(2),
            write(3),
            process
                .run(query('20'), {
                    timeoutMs: 5_000,
                    concurrency: 1,
                    turn: { of: 'bob', asks: 'person', patient: true },
                })
                .then(() => order.push('bob')),
        ]);
        expect(order).toEqual(['write1', 'bob', 'write2', 'write3']);
    });

    it('stops a query under way that nobody waits for, and gives its place to the next', async () => {
        const process = analytics();
        const leaves = new AbortController();
        const turn: Turn = { of: 'ada', asks: 'person', signal: leaves.signal };
        await process.run(query('0'), { timeoutMs: 5_000, concurrency: 1 });
        const left = process.run(query('4000'), { timeoutMs: 5_000, concurrency: 1, turn });
        const next = process.run(query('0'), { timeoutMs: 5_000, concurrency: 1 });
        const from = Date.now();
        await new Promise((resolve) => setTimeout(resolve, 100));
        leaves.abort();
        await expect(left).rejects.toMatchObject({ code: 'dataspace.query_canceled' });
        await next;
        expect(Date.now() - from).toBeLessThan(2_000);
        // One who leaves just as their turn comes is sent nowhere.
        const early = new AbortController();
        const sent = process.run(query('4000'), {
            timeoutMs: 5_000,
            concurrency: 1,
            turn: { ...turn, signal: early.signal },
        });
        early.abort(new Error('They left.'));
        await expect(sent).rejects.toThrow('They left.');
        expect(process.status()).toMatchObject({ running: 0, queued: 0 });
    });
});

it('takes each read’s turn from who asks, and lets no person wait in their agent’s place', async () => {
    const tables = [{ name: 't', columns: [{ name: 'n', type: 'INTEGER' as const }], rows: [{ n: 5 }] }];
    const f = await specFixture(tables, {}, {}, { engine: 'duckdb' });
    cleanup.push(f.close);
    const turns: Turn[] = [];
    const leave: unknown[] = [];
    const held: Array<() => void> = [];
    const runner = new SpecRunner({
        ...f.sources,
        specAnalyticsQuery: async (who, id, sql, params, plugin, reads, turn) => {
            turns.push(turn!);
            leave.push(reads);
            await new Promise<void>((resolve) => held.push(resolve));
            // Each at once: the line is tested above.
            return f.space.specAnalyticsQuery(who, id, sql, params, plugin);
        },
    });
    const spec = { source: { dataset: f.dataset.id, table: 't' }, measures: [{ name: 'n', op: 'count' }] };
    const ask = (reader: { agent?: true; scheduled?: ScheduledReads }) =>
        runner.run({ kind: 'user', userId: 'u_ana', ...reader }, { spec, fresh: true });
    const scheduled = await f.space.scheduledReads({
        userId: 'u_ana',
        datasetId: f.dataset.id,
        upTo: 1,
        what: 'Test',
    });
    const asked = [ask({ agent: true }), ask({}), ask({}), ask({ scheduled })];
    await vi.waitFor(() => expect(held).toHaveLength(3));
    // The person's second read shares their first.
    expect(turns.map(({ of, asks }) => ({ of, asks }))).toEqual([
        { of: 'agents of u_ana', asks: 'agent' },
        { of: 'u_ana', asks: 'person' },
        { of: 'schedule', asks: 'schedule' },
    ]);
    // The very object handed out: a copy covers no read.
    expect(leave.map((reads) => reads === scheduled)).toEqual([false, false, true]);
    held.forEach((end) => end());
    expect((await Promise.all(asked)).map((answer) => 'rows' in answer && answer.rows[0]!.values)).toEqual(
        Array(4).fill({ n: 1 }),
    );
});
