/**
 * What Socio reads on a schedule, with a person's access and nobody there (a
 * metric's nightly sample): never more than the person may, on record as
 * Socio's, from an allowance of its own, and stopped when it is told to.
 */
import { afterEach, expect, it, vi } from 'vitest';

import { sqliteData } from '@socio/data/open';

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
const person = { kind: 'user' as const, userId: 'u_ana' };
const limited = { status: 429, code: 'dataspace.query_rate_limited' };
const uncovered = /needs an audit entry/;
const night = 'Nightly samples of November 30';

async function world(engine: 'sqlite' | 'duckdb' = 'sqlite') {
    const f = await specFixture([TABLE], {}, {}, { engine });
    cleanup.push(f.close);
    const spec = (name = 'total') => ({
        spec: { source: { dataset: f.dataset.id, table: 't' }, measures: [{ name, op: 'sum', field: 'n' }] },
    });
    /** A reader for up to `upTo` figures of the dataset. */
    const scheduled = async (upTo = 10) => ({
        ...person,
        scheduled: await f.space.scheduledReads({ userId: 'u_ana', datasetId: f.dataset.id, upTo, what: night }),
    });
    const audited = () =>
        f.space['db']
            .prepare(
                `SELECT ownerUserId AS owner, actorKind AS kind, actorId AS actor, action, outcome, detail FROM data_audit
                 WHERE action IN ('query', 'analytics_query', 'scheduled_reads') ORDER BY createdAt, rowid`,
            )
            .all() as Array<Record<'owner' | 'kind' | 'actor' | 'action' | 'outcome' | 'detail', string | null>>;
    return { ...f, spec, scheduled, audited };
}
const entry = {
    owner: 'u_ana',
    kind: 'system',
    actor: null,
    action: 'scheduled_reads',
    outcome: 'ok',
    detail: `${night}: up to 2 figures`,
};

it('stores one entry for all its reads before the first starts, on either engine', async () => {
    for (const engine of ['sqlite', 'duckdb'] as const) {
        const f = await world(engine);
        const reader = await f.scheduled(2);
        // Another connection would see it too: it isn't waiting for anything.
        expect(f.space['db'].isTransaction).toBe(false);
        expect(f.audited()).toEqual([entry]);
        for (const name of ['a', 'b']) {
            expect(await f.runner.run(reader, f.spec(name))).toMatchObject({
                engine,
                rows: [{ values: { [name]: 12 } }],
            });
        }
        expect(f.audited()).toEqual([entry]);
        // The person's own reads keep an entry each.
        await f.runner.run(person, f.spec());
        expect(f.audited().slice(1)).toMatchObject([{ kind: 'user', actor: 'u_ana', outcome: 'ok' }]);
    }
}, 60_000);

it('lets nothing read when the entry can’t be stored', async () => {
    const f = await world();
    vi.spyOn(f.space['repos'].audit, 'recordNow').mockRejectedValue(new Error('disk full'));
    await expect(f.scheduled()).rejects.toThrow('disk full');
});

it('refuses a scheduled read that no entry covers, on either engine', async () => {
    for (const engine of ['sqlite', 'duckdb'] as const) {
        const f = await world(engine);
        const reader = await f.scheduled(1);
        const other = f.space.createDataset('u_ana', { name: 'Other' });
        const elsewhere = await f.space.scheduledReads({
            userId: 'u_ana',
            datasetId: other.id,
            upTo: 1,
            what: night,
        });
        // Made up, copied, or another dataset's.
        for (const scheduled of [{ id: 'made-up' }, { ...reader.scheduled }, elsewhere]) {
            await expect(f.runner.run({ ...person, scheduled }, f.spec())).rejects.toThrow(uncovered);
        }
        // Another person's.
        const theirs = { kind: 'user' as const, userId: 'u_ben', scheduled: reader.scheduled };
        expect(() => f.space['spendScheduled'](theirs.scheduled, 'u_ben', f.dataset.id)).toThrow(uncovered);
        // More than it says.
        await f.runner.run(reader, f.spec('a'));
        await expect(f.runner.run(reader, f.spec('b'))).rejects.toThrow(uncovered);
    }
}, 60_000);

it('checks each read by itself, also while the same one runs', async () => {
    for (const engine of ['sqlite', 'duckdb'] as const) {
        const f = await world(engine);
        const reader = await f.scheduled(1);
        const running = f.runner.run(reader, f.spec());
        // The same leave, spent, and a copy of it.
        const others = [reader, { ...person, scheduled: { ...reader.scheduled } }];
        const asked = others.map((other) => f.runner.run(other, f.spec()));
        await Promise.all(asked.map((other) => expect(other).rejects.toThrow(uncovered)));
        expect(await running).toMatchObject({ rows: [{ values: { total: 12 } }] });
    }
    // Bob reads the dataset too, but not with Alice's leave.
    const f = await metricsWorld(cleanup, [{ id: 'a', amount_cents: 500 }]);
    const { scheduledReads, run } = f.specs as DataSpecsShape;
    const scheduled = await scheduledReads({ userId: 'alice', datasetId: f.sales, upTo: 5, what: night });
    const spec = { source: { dataset: f.sales, table: 'payments' }, measures: [{ name: 'n', op: 'count' }] };
    const [alices, bobs] = ['alice', 'bob'].map((userId) =>
        run({ kind: 'user', userId, scheduled }, { spec }, 'dashboard'),
    );
    await expect(bobs).rejects.toThrow(uncovered);
    expect(await alices).toMatchObject({ rows: [{ values: { n: 1 } }] });
}, 60_000);

it('gives no leave in a transaction, which could still undo the entry, nor for a number that never runs out', async () => {
    const f = await world();
    const { uow } = sqliteData(f.space['db']);
    let got: unknown;
    await uow
        .run(async () => {
            got = await f.scheduled().catch((error: Error) => error.message);
            throw new Error('rolled back');
        })
        .catch(() => undefined);
    expect(got).toMatch(/inside a transaction/);
    for (const upTo of [Number.NaN, Number.POSITIVE_INFINITY, 2 ** 60, 1.5, 0, -1]) {
        await expect(f.scheduled(upTo)).rejects.toThrow('whole number');
    }
    expect(f.audited()).toEqual([]);
});

it('reads on a schedule by a spec alone, and spends nothing when asked another way', async () => {
    const f = await world();
    const reader = await f.scheduled(1);
    await expect(f.space.readBatch(reader, f.dataset.id, [{ sql: 'SELECT 1' }])).rejects.toThrow('this way');
    await expect(f.space.analyticsQuery(reader, f.dataset.id, 'SELECT 1')).rejects.toThrow('this way');
    expect(await f.runner.run(reader, f.spec())).toMatchObject({ rows: [{ values: { total: 12 } }] });
    expect(f.audited()).toHaveLength(1);
});

it('keeps an entry for each read that fails, as Socio’s, which counts for none', async () => {
    for (const engine of ['sqlite', 'duckdb'] as const) {
        const f = await world(engine);
        const reader = await f.scheduled(1);
        const failing =
            engine === 'sqlite'
                ? vi.spyOn(f.space.engine, 'query').mockRejectedValue(new Error('too slow'))
                : vi.spyOn(f.space.analytics, 'run').mockRejectedValue(new Error('too slow'));
        await expect(f.runner.run(reader, f.spec())).rejects.toThrow('too slow');
        failing.mockRestore();
        expect(f.audited().slice(1)).toMatchObject([{ owner: 'u_ana', kind: 'system', actor: null, outcome: 'error' }]);
        expect(f.audited()[1]!.detail).toMatch(/^on a schedule: .*too slow/);
        await f.runner.run(reader, f.spec());
        expect(f.audited()).toHaveLength(2);
    }
}, 60_000);

it('shows the entry to whose access it was and who manages the dataset, and names the person', async () => {
    // Alice's dataset, which Bob reads in a Space.
    const f = await metricsWorld(cleanup, [{ id: 'a', amount_cents: 500 }]);
    const ask = (userId: string, upTo: number) =>
        (f.specs as DataSpecsShape).scheduledReads({ userId, datasetId: f.sales, upTo, what: night });
    await ask('bob', 1);
    await f.data.query({ kind: 'user', userId: 'bob' }, f.sales, 'SELECT 1');
    const seen = (userId: string, datasetId?: string) =>
        f.data
            .auditFor(userId, datasetId ? { datasetId } : {})
            .filter(({ action }) => action === 'scheduled_reads' || action === 'query')
            .map(({ actorKind, action, detail }) => [actorKind, action, action === 'query' ? '' : detail]);
    const bobs = ['system', 'scheduled_reads', `${night}: up to 1 figure, with Bob’s access`];
    // Alice manages it: she sees Socio's reads, not what Bob does himself.
    expect(seen('alice', f.sales)).toEqual([bobs]);
    expect(seen('bob', f.sales)).toEqual([['user', 'query', ''], bobs]);
    expect(seen('bob')).toContainEqual(bobs);
    // With Alice's own access, Bob isn't told.
    await ask('alice', 3);
    expect(seen('alice', f.sales)[0]![2]).toBe(`${night}: up to 3 figures, with Alice’s access`);
    expect(seen('bob', f.sales)).toHaveLength(2);
    // The stored line names nobody, so it can't outlive a name.
    const stored = f.db.prepare("SELECT detail FROM data_audit WHERE action='scheduled_reads'").all();
    expect(JSON.stringify(stored)).not.toMatch(/Alice|Bob/);
});

it('still reads sensibly once the person whose access it was is deleted', async () => {
    const f = await metricsWorld(cleanup, [{ id: 'a', amount_cents: 500 }]);
    await (f.specs as DataSpecsShape).scheduledReads({ userId: 'bob', datasetId: f.sales, upTo: 12, what: night });
    // As the purge leaves it: the audit keeps their id, and nobody has it any more.
    f.db.prepare("DELETE FROM users WHERE id = 'bob'").run();
    const [line] = f.data.auditFor('alice', { datasetId: f.sales });
    expect(line).toMatchObject({
        actorKind: 'system',
        action: 'scheduled_reads',
        detail: `${night}: up to 12 figures, with the access of someone who is gone`,
    });
    expect(JSON.stringify(line)).not.toMatch(/bob|undefined|null’s/i);
});

it('reads nothing the person can’t, nor once they can’t any more', async () => {
    const f = await metricsWorld(cleanup, [{ id: 'a', amount_cents: 500 }]);
    const { scheduledReads, run } = f.specs as DataSpecsShape;
    const ask = (datasetId: string) => scheduledReads({ userId: 'bob', datasetId, upTo: 5, what: night });
    await expect(ask(f.ledger)).rejects.toMatchObject({ status: 404 });
    const reader = { kind: 'user' as const, userId: 'bob', scheduled: await ask(f.sales) };
    const spec = { source: { dataset: f.sales, table: 'payments' }, measures: [{ name: 'n', op: 'count' }] };
    expect(await run(reader, { spec }, 'dashboard')).toMatchObject({ rows: [{ values: { n: 1 } }] });
    await f.share(f.sales, false);
    await expect(run(reader, { spec }, 'dashboard')).rejects.toMatchObject({ status: 404 });
});

it('shares no answer with the person, neither way', async () => {
    const f = await world();
    const reader = await f.scheduled();
    expect(await f.runner.run(person, f.spec())).toMatchObject({ cached: false });
    expect(await f.runner.run(reader, f.spec())).toMatchObject({ cached: false });
    expect(await f.runner.run(reader, f.spec())).toMatchObject({ cached: false });
    expect(await f.runner.run(person, f.spec())).toMatchObject({ cached: true });
});

it('spends an allowance of its own, one for all whose access it uses', async () => {
    const f = await world();
    const reader = await f.scheduled();
    const runner = new SpecRunner(f.sources, { budget: new QueryBudget(1, 1, 1, 2, 1) });
    await runner.run(reader, f.spec('a'), 'dashboard');
    await runner.run(reader, f.spec('b'), 'dashboard');
    await expect(runner.run(reader, f.spec('c'), 'dashboard')).rejects.toMatchObject(limited);
    // The person's own are all still there, and spending them gives it none.
    await runner.run(person, f.spec('d'), 'dashboard');
    await runner.run(person, f.spec('e'), 'view');
    await expect(runner.run(person, f.spec('f'), 'view')).rejects.toMatchObject(limited);
    await expect(runner.run(reader, f.spec('g'), 'dashboard')).rejects.toMatchObject(limited);

    const budget = new QueryBudget(1, 1, 1, 5, 1);
    expect(budget.scheduledRoomIn(1_000)).toBe(0);
    budget.chargeScheduled(true, 1_000);
    expect(() => budget.chargeScheduled(true, 2_000)).toThrow(expect.objectContaining(limited));
    // It says when there is room again, and then there is.
    expect(budget.scheduledRoomIn(2_000)).toBe(59_000);
    budget.chargeScheduled(false, 60_999);
    expect(budget.scheduledRoomIn(61_000)).toBe(0);
    budget.chargeScheduled(true, 61_000);
    budget.chargeAnalytical('u_ana');
});

it('stops a read that is told to, and the query with it', async () => {
    const f = await metricsWorld(cleanup, [{ id: 'a', amount_cents: 500 }]);
    const reads = await (f.specs as DataSpecsShape).scheduledReads({
        userId: 'alice',
        datasetId: f.sales,
        upTo: 5,
        what: night,
    });
    const run = (signal: AbortSignal) =>
        (f.specs as DataSpecsShape).run(
            { kind: 'user', userId: 'alice', scheduled: reads },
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
