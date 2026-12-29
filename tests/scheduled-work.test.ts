/**
 * What the server's own scheduled work asks before it reads: how long a read
 * may go on, and what a table's fields hold.
 */
import { afterEach, expect, it } from 'vitest';

import type { ScheduledReads } from '../src/server/dataspace/contract.js';

import { flowMetric, metricsWorld } from './helpers/metrics-world.js';
import { specFixture } from './helpers/spec-fixture.js';

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
    for (const fn of cleanup.splice(0).reverse()) {
        await fn();
    }
});

it('says what a field holds as a query takes it, to who reads the dataset', async () => {
    const f = await metricsWorld(cleanup);
    const { table } = flowMetric(f.sales).source;
    const options = [{ id: 'north', label: 'North', color: 'green' }];
    await f.declare(f.sales, 'region', { kind: 'select', settings: { options } });
    const kinds = f.specs.fieldKinds({ kind: 'user', userId: 'bob' }, f.sales, table);
    // A choice by its setting, a yes or no by its column, and text that nobody said more of.
    expect(['region', 'is_test', 'kind', 'gone'].map((name) => kinds.get(name))).toEqual([
        'select',
        'checkbox',
        'text',
        undefined,
    ]);
    expect(f.specs.fieldKinds({ kind: 'user', userId: 'alice' }, f.sales, 'gone').size).toBe(0);
    expect(() => f.specs.fieldKinds({ kind: 'user', userId: 'bob' }, f.ledger, table)).toThrow(
        expect.objectContaining({ status: 404 }),
    );
});

it('gives a read the time an analytical one may take, and the five seconds until it is killed', async () => {
    const f = await metricsWorld(cleanup);
    expect(f.specs.longestReadMs()).toBe(35_000);
});

it('never waits behind other analytical queries on a schedule, so that time holds, while a person’s does', async () => {
    const f = await specFixture(
        [{ name: 't', columns: [{ name: 'n', type: 'INTEGER' }], rows: [{ n: 5 }] }],
        {},
        { analyticsQueryConcurrency: 1 },
        { engine: 'duckdb' },
    );
    cleanup.push(f.close);
    const asked = { userId: 'u_ana', datasetId: f.dataset.id, upTo: 1, what: 'Nightly samples' };
    const scheduled = await f.space.scheduledReads(asked);
    const ask = (scheduled?: ScheduledReads) =>
        f.space.specAnalyticsQuery('u_ana', f.dataset.id, 'SELECT n FROM t', [], undefined, scheduled);
    const [running, waiting] = [ask(), ask()];
    await expect(ask(scheduled)).rejects.toMatchObject({ status: 429, code: 'dataspace.analytics_busy' });
    expect(f.space.analytics.status()).toMatchObject({ running: 1, queued: 1 });
    // Nothing was read, so its entry stays the only one.
    const lines = () => f.space.auditFor('u_ana', { datasetId: f.dataset.id }).filter((e) => e.actorKind === 'system');
    expect(lines()).toMatchObject([{ action: 'scheduled_reads' }]);
    await Promise.all([running, waiting]);
    expect((await ask(scheduled)).rows).toEqual([[5]]);
}, 60_000);
