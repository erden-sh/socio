/**
 * Reading a metric: who sees a draft and a published version, a ratio with its
 * parts, what a dashboard's reader may read, and units that changed since a save.
 * Metrics are placed through the store here; tests/metrics-define.test.ts saves them.
 */
import { afterEach, expect, it } from 'vitest';

import type { DataReader } from '../src/server/dataspace/contract.js';

import {
    flowMetric as flow,
    metricsWorld,
    NOT_FOUND,
    published,
    ratioMetric as rate,
    refundsMetric as refunds,
    stored,
} from './helpers/metrics-world.js';

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
    for (const fn of cleanup.splice(0).reverse()) {
        await fn();
    }
});
const fixture = () => metricsWorld(cleanup);

it('shows a draft to its owner alone, and a published metric to whoever reads its data', async () => {
    const f = await fixture();
    await stored(f, flow(f.sales));
    expect((await f.service.read('alice', 'gross_sales')).metric).toMatchObject({
        metric: 'gross_sales',
        version: 1,
        status: 'draft',
        revision: 1,
        draftVersion: 1,
        canEdit: true,
    });
    // Another person's draft answers exactly as a metric that isn't there.
    await expect(f.service.read('bob', 'gross_sales')).rejects.toMatchObject(NOT_FOUND);
    await expect(f.service.read('bob', 'nothing_here')).rejects.toMatchObject(NOT_FOUND);
    await published(f, refunds(f.sales));
    const { metric } = await f.service.read('bob', 'refunds');
    expect(metric).toMatchObject({ status: 'published', canEdit: false, definition: refunds(f.sales) });
    expect(metric).not.toHaveProperty('revision');
    // Losing the dataset loses the definition, of one's own metrics too.
    await stored(
        f,
        flow(f.sales, 'rows', { measures: [{ name: 'n', op: 'count' }], value: 'n', basis: undefined }),
        'bob',
    );
    await f.share(f.sales, false);
    for (const name of ['refunds', 'rows']) {
        await expect(f.service.read('bob', name)).rejects.toMatchObject(NOT_FOUND);
    }
});

it('hides a ratio with either part’s data', async () => {
    const f = await fixture();
    await published(f, flow(f.sales));
    await published(f, refunds(f.ledger));
    await published(f, rate());
    await expect(f.service.read('bob', 'refund_rate')).rejects.toMatchObject(NOT_FOUND);
    await f.share(f.ledger);
    expect((await f.service.read('bob', 'refund_rate')).metric.kind).toBe('ratio');
});

it('reads for a socio only what both it and its person reach', async () => {
    const f = await fixture();
    await stored(f, flow(f.sales));
    await published(f, flow(f.ledger, 'ledger_sales'));
    await expect(f.service.read(f.socio as DataReader, 'ledger_sales')).rejects.toMatchObject(NOT_FOUND);
    expect((await f.service.read(f.socio as DataReader, 'gross_sales')).metric.version).toBe(1);
    expect((await f.service.read('alice', 'ledger_sales')).metric.version).toBe(1);
});

it('lets a dashboard’s reader read the version it uses, and nothing more', async () => {
    const f = await fixture();
    await published(f, flow(f.ledger));
    await expect(f.service.read('bob', 'gross_sales')).rejects.toMatchObject(NOT_FOUND);
    f.onBobsDashboard.push({ metric: 'gross_sales', version: 1 });
    expect((await f.service.read('bob', 'gross_sales')).metric.version).toBe(1);
    f.onBobsDashboard.length = 0;
    await expect(f.service.read('bob', 'gross_sales')).rejects.toMatchObject(NOT_FOUND);
});

it('says when the columns no longer mean what the metric was published in', async () => {
    const f = await fixture();
    await published(f, flow(f.sales));
    await published(f, refunds(f.sales));
    await published(f, rate());
    const USD = { unit: 'money', basis: 'collected', currency: 'USD', minorUnits: true };
    const read = async (name: string) => (await f.service.read('bob', name)).metric;
    expect(await read('gross_sales')).toMatchObject({ unit: USD });
    expect(await read('gross_sales')).not.toHaveProperty('unitChanged');
    // The same amounts, called dollars instead of cents: a hundred times the figure, with nothing else changed.
    await f.declare(f.sales, 'amount_cents', { kind: 'currency', settings: { currency: 'USD' } }, 1);
    const now = { ...USD, minorUnits: false };
    expect(await read('gross_sales')).toMatchObject({ unit: USD, unitChanged: { now } });
    // The ratio is still a percentage, of parts that no longer hold.
    expect(await read('refund_rate')).toMatchObject({
        unit: { unit: 'percent' },
        unitChanged: { now: { unit: 'percent' } },
    });
    // Not an amount any more: there is no unit to give.
    await f.declare(f.sales, 'amount_cents', { kind: 'number', settings: {} }, 2);
    expect((await read('gross_sales')).unitChanged).toEqual({ now: null });
    // Someone who only sees it on a dashboard is told the unit, not what the columns say.
    await f.share(f.sales, false);
    f.onBobsDashboard.push({ metric: 'gross_sales', version: 1 });
    expect(await read('gross_sales')).toMatchObject({ unit: USD });
    expect(await read('gross_sales')).not.toHaveProperty('unitChanged');
});
