/**
 * What the server's own scheduled work asks before it reads: how long a read
 * may go on, and what a table's fields hold.
 */
import { afterEach, expect, it } from 'vitest';

import { flowMetric, metricsWorld } from './helpers/metrics-world.js';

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
