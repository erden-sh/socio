/**
 * What Socio reads on a schedule, with a person's access and nobody there (a
 * metric's nightly sample): never more than the person may, on record as
 * Socio's, from an allowance of its own, and stopped when it is told to.
 */
import { afterEach, expect, it, vi } from 'vitest';

import type { DataSpecsShape } from '../src/server/dataspace/contract.js';
import { QueryBudget, SpecRunner } from '../src/server/dataspace/query-spec/run.js';

import { metricsWorld } from './helpers/metrics-world.js';
import { specFixture, type SpecTable } from './helpers/spec-fixture.js';

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
    vi.restoreAllMocks();
    for (const fn of cleanup.splice(0).reverse()) {
        await fn();
    }
});

const TABLE: SpecTable = { name: 't', columns: [{ name: 'n', type: 'INTEGER' }], rows: [{ n: 5 }, { n: 7 }] };
const scheduled = (userId = 'u_ana') => ({ kind: 'user' as const, userId, scheduled: true as const });
const person = { kind: 'user' as const, userId: 'u_ana' };
const limited = { status: 429, code: 'dataspace.query_rate_limited' };

async function world(engine: 'sqlite' | 'duckdb' = 'sqlite') {
    const f = await specFixture([TABLE], {}, {}, { engine });
    cleanup.push(f.close);
    const spec = (name = 'total') => ({
        spec: { source: { dataset: f.dataset.id, table: 't' }, measures: [{ name, op: 'sum', field: 'n' }] },
    });
    const audited = () =>
        f.space['db']
            .prepare(
                "SELECT ownerUserId AS owner, detail FROM data_audit WHERE action IN ('query', 'analytics_query') ORDER BY createdAt, rowid",
            )
            .all() as Array<{ owner: string; detail: string }>;
    return { ...f, spec, audited };
}

it('says in the audit that Socio read it, on a schedule, on either engine', async () => {
    for (const engine of ['sqlite', 'duckdb'] as const) {
        const f = await world(engine);
        const before = f.audited().length;
        expect(await f.runner.run(scheduled(), f.spec())).toMatchObject({ engine, rows: [{ values: { total: 12 } }] });
        await f.runner.run(person, f.spec());
        const [socios, theirs] = f.audited().slice(before);
        expect(socios).toMatchObject({ owner: 'u_ana', detail: expect.stringMatching(/^by Socio, on a schedule: /) });
        expect(theirs!.detail).not.toContain('schedule');
    }
}, 60_000);

it('reads nothing the person can’t', async () => {
    const f = await world();
    await expect(f.runner.run(scheduled('u_ben'), f.spec())).rejects.toMatchObject({ status: 404 });
});

it('shares no answer with the person, neither way', async () => {
    const f = await world();
    expect(await f.runner.run(person, f.spec())).toMatchObject({ cached: false });
    expect(await f.runner.run(scheduled(), f.spec())).toMatchObject({ cached: false });
    expect(await f.runner.run(scheduled(), f.spec())).toMatchObject({ cached: false });
    expect(await f.runner.run(person, f.spec())).toMatchObject({ cached: true });
});

it('spends an allowance of its own, one for all whose access it uses', async () => {
    const f = await world();
    const runner = new SpecRunner(f.sources, { budget: new QueryBudget(1, 1, 1, 2, 1) });
    await runner.run(scheduled(), f.spec('a'), 'dashboard');
    await runner.run(scheduled(), f.spec('b'), 'dashboard');
    await expect(runner.run(scheduled(), f.spec('c'), 'dashboard')).rejects.toMatchObject(limited);
    // The person's own are all still there, and spending them gives it none.
    await runner.run(person, f.spec('d'), 'dashboard');
    await runner.run(person, f.spec('e'), 'view');
    await expect(runner.run(person, f.spec('f'), 'view')).rejects.toMatchObject(limited);
    await expect(runner.run(scheduled(), f.spec('g'), 'dashboard')).rejects.toMatchObject(limited);

    const budget = new QueryBudget(1, 1, 1, 5, 1);
    budget.chargeScheduled(true);
    expect(() => budget.chargeScheduled(true)).toThrow(expect.objectContaining(limited));
    budget.chargeScheduled(false);
    budget.chargeAnalytical('u_ana');
});

it('stops a read that is told to, and the query with it', async () => {
    const f = await metricsWorld(cleanup, [{ id: 'a', amount_cents: 500 }]);
    const run = (signal: AbortSignal) =>
        (f.specs as DataSpecsShape).run(
            { kind: 'user', userId: 'alice', scheduled: true },
            { spec: { source: { dataset: f.sales, table: 'payments' }, measures: [{ name: 'n', op: 'count' }] } },
            'dashboard',
            undefined,
            undefined,
            undefined,
            signal,
        );
    const canceled = { status: 409, code: 'dataspace.query_canceled' };
    let stopped: AbortSignal | undefined;
    const started = new Promise<void>((resolve) => {
        vi.spyOn(f.engine, 'query').mockImplementation((_path, _sql, _params, options) => {
            stopped = options!.signal;
            resolve();
            return new Promise((_, reject) => {
                stopped!.addEventListener('abort', () => reject(new Error('stopped')));
            });
        });
    });
    const stop = new AbortController();
    const reading = run(stop.signal);
    reading.catch(() => undefined);
    await started;
    stop.abort();
    await expect(reading).rejects.toMatchObject(canceled);
    expect(stopped!.aborted).toBe(true);
    await expect(run(AbortSignal.abort())).rejects.toMatchObject(canceled);
});
