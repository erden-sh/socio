/**
 * Dashboards over analytical tables when many ask at once: reads wait for the
 * engine rather than being refused, within one deadline a run, and what nobody
 * waits for any more stops. The engine is DuckDB; how long each read holds its
 * place is the test's.
 */
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';

import type { DashboardDefinition } from '@socio/shared/dashboards/definition';

import { DashboardRuns, RUN_MS } from '../src/server/dashboards/runs.js';
import { Line } from '../src/server/dataspace/analytics/line.js';
import type { DataReader } from '../src/server/dataspace/contract.js';
import { QueryBudget, SpecRunner } from '../src/server/dataspace/query-spec/run.js';

import { specFixture } from './helpers/spec-fixture.js';

// Real queries, dozens a test: a slow computer needs its time.
vi.setConfig({ testTimeout: 60_000 });

let f: Awaited<ReturnType<typeof specFixture>>;
beforeAll(async () => {
    f = await specFixture(
        [
            {
                name: 'payments',
                columns: [
                    { name: 'id', type: 'INTEGER', primaryKey: true },
                    { name: 'amount', type: 'INTEGER' },
                ],
                rows: [1, 2, 3].map((id) => ({ id, amount: 10 * id })),
            },
        ],
        {},
        {},
        { engine: 'duckdb' },
    );
});
afterAll(() => f.close());

/** The engine with two places, whose reads end when the test says, in the order they began. */
let line: Line;
let begun: Array<{ who: string; end: () => void; stopped: boolean }>;
/** While set, reads end by themselves. */
let quick: boolean;
beforeEach(() => {
    line = new Line();
    begun = [];
    quick = true;
});
const real = () => f.space.specAnalyticsQuery.bind(f.space);
/** A space's runner; `options` are its limits. */
const runner = (options: ConstructorParameters<typeof SpecRunner>[1] = {}) =>
    new SpecRunner(
        {
            ...f.sources,
            // Everyone reads what Ana may, under a name and a turn of their own.
            detailFor: (_who, id) => f.sources.detailFor('u_ana', id),
            datasetVersion: (_who, id) => f.sources.datasetVersion('u_ana', id),
            specAnalyticsQuery: async (who, id, sql, params, plugin, scheduled, turn) => {
                await line.enter(turn!, 2);
                try {
                    await new Promise<void>((resolve, reject) => {
                        const one = { who: String(who), end: resolve, stopped: false };
                        begun.push(one);
                        turn!.signal!.addEventListener('abort', () => {
                            one.stopped = true;
                            reject(turn!.signal!.reason as Error);
                        });
                        if (quick) {
                            resolve();
                        }
                    });
                    return await real()(typeof who === 'string' ? 'u_ana' : who, id, sql, params, plugin, scheduled);
                } finally {
                    line.leave();
                }
            },
        },
        options,
    );
const query = (more: number) => ({
    measures: [{ name: 'total', op: 'sum', field: 'amount' }],
    filter: { field: 'amount', op: 'gte', value: more },
});
/** A tile per number, each over rows of its own. */
const dashboard = (tiles: number, from = 0) =>
    ({
        schema: 1,
        title: 'Acme',
        sources: { payments: { dataset: f.dataset.id, table: 'payments' } },
        layout: { rows: [] },
        blocks: Object.fromEntries(
            Array.from({ length: tiles }, (_, i) => [
                `b${i}`,
                {
                    type: 'tiles',
                    title: 'Total',
                    query: { source: 'payments', ...query(from - i) },
                    tiles: [{ measure: 'total', label: 'Total' }],
                },
            ]),
        ),
    }) as unknown as DashboardDefinition;
const open = async (
    specs: SpecRunner,
    def: DashboardDefinition,
    { who = 'u_ana', signal, fresh = false }: { who?: string | DataReader; signal?: AbortSignal; fresh?: boolean } = {},
) => {
    const runs = new DashboardRuns({
        specs: {
            run: (reader, body, surface, at, exact, figure, stop, patient) =>
                specs.run(reader, body, surface, 'person', at, exact, stop, figure, patient),
        },
    });
    const { blocks } = await runs.run(who, def, {}, { workspaceTimeZone: 'UTC' }, { fresh, at: Date.now(), signal });
    return Object.values(blocks).map((answer) => ('code' in answer ? answer.code : answer.status));
};
const ok = (tiles: number) => Array<string>(tiles).fill('ok');
const busy = 'dataspace.analytics_busy';
const until = (done: () => boolean) => vi.waitFor(() => expect(done()).toBe(true), { timeout: 5_000, interval: 5 });

it('refuses no block of six people’s dashboards at once, nor of refreshing a large one', async () => {
    const shared = runner();
    const all = await Promise.all(Array.from({ length: 6 }, (_, i) => open(shared, dashboard(4), { who: `p${i}` })));
    expect(all).toEqual(Array(6).fill(ok(4)));
    // More than the 30 analytical queries a person has a minute, twice over.
    const specs = runner();
    for (const fresh of [false, true]) {
        expect(await open(specs, dashboard(32), { fresh })).toEqual(ok(32));
    }
}, 60_000);

it('keeps the 30 a minute for a person’s other reads, and the 600 for their dashboards', async () => {
    const specs = runner({ analyticalPerMinute: 2, dashboardPerMinute: 5 });
    expect(await open(specs, dashboard(5))).toEqual(ok(5));
    expect(await open(specs, dashboard(1, 100))).toEqual(['dataspace.query_rate_limited']);
    const spec = (more: number) => ({ source: { dataset: f.dataset.id, table: 'payments' }, ...query(more) });
    const view = (more: number, surface: 'view' | 'dashboard' = 'view') =>
        specs.run('u_ana', { spec: spec(more) }, surface);
    await view(200);
    await view(201);
    await expect(view(202)).rejects.toMatchObject({ code: 'dataspace.query_rate_limited' });
    // What a person tries out counts as before, though it is a dashboard's kind of read.
    const other = runner({ analyticalPerMinute: 1 });
    await other.run('u_ana', { spec: spec(300) }, 'dashboard');
    await expect(other.run('u_ana', { spec: spec(301) }, 'dashboard')).rejects.toMatchObject({
        code: 'dataspace.query_rate_limited',
    });
    // An agent's preview is an agent's: it spends the 30 whatever the run says.
    const agent = runner({ analyticalPerMinute: 2 });
    const reader = { kind: 'user' as const, userId: 'u_ana', agent: true as const };
    expect((await open(agent, dashboard(3), { who: reader })).filter((code) => code !== 'ok')).toHaveLength(1);
});

it('opens a person’s view while their own 32 blocks refresh', async () => {
    quick = false;
    const specs = runner();
    const running = open(specs, dashboard(32), { fresh: true });
    await until(() => line.queued === 30);
    const view = specs.run('u_ana', { spec: { source: { dataset: f.dataset.id, table: 'payments' }, ...query(500) } });
    await until(() => line.queued === 31);
    begun[0]!.end();
    // The next place that comes free is the view's.
    await until(() => begun.length === 3);
    begun[2]!.end();
    await expect(view).resolves.toMatchObject({ cached: false });
    quick = true;
    begun.forEach((one) => one.end());
    expect(await running).toEqual(ok(32));
});

it('serves two people in turn, and a person’s dashboard before the same read of their agent', async () => {
    quick = false;
    const specs = runner();
    const ada = open(specs, dashboard(6), { who: 'ada' });
    await until(() => line.queued === 4);
    const agent = open(specs, dashboard(1, 700), { who: { kind: 'user', userId: 'bob', agent: true } });
    await until(() => line.queued === 5);
    // Not the agent's place in the line: his own.
    const bob = open(specs, dashboard(2, 700), { who: 'bob' });
    await until(() => line.queued === 7);
    for (let i = 0; i < 5; i++) {
        begun[i]!.end();
        await until(() => begun.length === i + 3);
    }
    expect(begun.map((one) => one.who).slice(0, 7)).toEqual(['ada', 'ada', 'bob', 'ada', 'bob', 'ada', 'ada']);
    quick = true;
    begun.forEach((one) => one.end());
    expect([await ada, await bob, await agent]).toEqual([ok(6), ok(2), ok(1)]);
});

it('refuses Socio’s own reads on a schedule while people use the engine, at no cost to its allowance', async () => {
    quick = false;
    const specs = runner({ budget: new QueryBudget(120, 30, 600, 1) });
    const running = open(specs, dashboard(2));
    await until(() => begun.length === 2);
    const spec = { source: { dataset: f.dataset.id, table: 'payments' }, ...query(900) };
    const scheduled = await f.space.scheduledReads({
        userId: 'u_ana',
        datasetId: f.dataset.id,
        upTo: 1,
        what: 'Test',
    });
    const nightly = () => specs.run({ kind: 'user', userId: 'u_ana', scheduled }, { spec }, 'dashboard');
    await expect(nightly()).rejects.toMatchObject({ status: 429, code: busy });
    expect(line.queued).toBe(0);
    quick = true;
    begun.forEach((one) => one.end());
    expect(await running).toEqual(ok(2));
    await expect(nightly()).resolves.toMatchObject({ rows: [{ values: { total: null } }] });
});

it('answers by one deadline for the whole run, and has the figure ready for the next', async () => {
    quick = false;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
        const specs = runner({ dashboardPerMinute: 6 });
        const running = open(specs, dashboard(6));
        await vi.waitFor(() => expect(line.queued).toBe(4), { interval: 5 });
        begun[0]!.end();
        await vi.waitFor(() => expect(begun).toHaveLength(3), { interval: 5 });
        vi.advanceTimersByTime(RUN_MS);
        expect(await running).toEqual(['ok', busy, busy, busy, busy, busy]);
        // Nothing waits on; the two under way finish, as the person is still there.
        expect([line.queued, line.running]).toEqual([0, 2]);
        vi.advanceTimersByTime(60_000);
        expect(begun.map(({ stopped }) => stopped)).toEqual([false, false, false]);
        quick = true;
        begun.forEach((one) => one.end());
        await vi.waitFor(() => expect(line.running).toBe(0), { interval: 5 });
        // Three are kept, and the three the engine never saw cost nothing: six a minute is enough.
        expect(await open(specs, dashboard(6))).toEqual(ok(6));
        expect(begun).toHaveLength(6);
    } finally {
        vi.useRealTimers();
    }
});

it('draws the blocks over other tables while those on the engine wait', async () => {
    quick = false;
    const specs = runner();
    const def = dashboard(8);
    const asked: string[] = [];
    const runs = new DashboardRuns({
        specs: {
            run: (reader, body, surface, at, exact, figure, stop, patient) => {
                const { table } = (body.spec as { source: { table: string } }).source;
                asked.push(table);
                return table === 'small'
                    ? Promise.resolve({ ok: false, problems: [] })
                    : specs.run(reader, body, surface, 'person', at, exact, stop, figure, patient);
            },
        },
    });
    const sources = { ...def.sources, small: { dataset: f.dataset.id, table: 'small' } };
    const blocks = { ...def.blocks, last: { ...def.blocks.b0!, query: { source: 'small', ...query(0) } } };
    const running = runs.run(
        'u_ana',
        { ...def, sources, blocks } as unknown as DashboardDefinition,
        {},
        {
            workspaceTimeZone: 'UTC',
        },
        { fresh: false, at: Date.now() },
    );
    await until(() => asked.includes('small'));
    expect(line.queued).toBe(6);
    quick = true;
    begun.forEach((one) => one.end());
    await until(() => line.running === 0);
    await running;
});

it('gives a run as long as the workspace lets one read take', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
        let signal: AbortSignal | undefined;
        const runs = new DashboardRuns({
            specs: {
                longestReadMs: () => 2 * RUN_MS,
                run: (_reader, _body, _surface, _at, _exact, _figure, stop) =>
                    new Promise((_, reject) => {
                        signal = stop;
                        stop!.addEventListener('abort', () => reject(stop!.reason as Error));
                    }),
            },
        });
        const running = runs.run('u_ana', dashboard(1), {}, { workspaceTimeZone: 'UTC' }, { fresh: false, at: 0 });
        // Not `waitFor`, which moves the clock.
        await new Promise((resolve) => setImmediate(resolve));
        vi.advanceTimersByTime(2 * RUN_MS - 1);
        expect(signal!.aborted).toBe(false);
        vi.advanceTimersByTime(1);
        expect((await running).blocks).toMatchObject({ b0: { status: 'error', code: busy } });
    } finally {
        vi.useRealTimers();
    }
});
