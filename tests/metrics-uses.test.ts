/**
 * What a dashboard's reference to a metric means: the version it was saved
 * over, for whoever opens the dashboard; its figures' unit and its standing;
 * and nothing at all of what they may not see.
 */
import { Context } from 'effect';
import { afterEach, expect, it } from 'vitest';

import { MetricUses, type MetricUse } from '../src/server/metrics/contract.js';

import {
    flowMetric as flow,
    make,
    metricsWorld,
    published,
    publishMetric as publish,
    ratioMetric as rate,
    refundsMetric as refunds,
    type MetricsWorld,
} from './helpers/metrics-world.js';
import { makeTestRuntime } from './helpers/test-runtime.js';

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
    for (const fn of cleanup.splice(0).reverse()) {
        await fn();
    }
});
const fixture = () => metricsWorld(cleanup);
const usd = { unit: 'money', basis: 'collected', currency: 'USD', minorUnits: true };
type Who = Parameters<MetricsWorld['service']['used']>[0];
/** What one use means for `who`. */
const used = async (f: MetricsWorld, who: Who, use: MetricUse, through: 'data' | 'dashboard' = 'dashboard') =>
    (await f.service.used(who, [use], through))[0];
const gross = { metric: 'gross_sales', version: 1 };
const refundRate = { metric: 'refund_rate', version: 1 };

it('gives a version with its unit and standing, and a ratio with its two parts', async () => {
    const f = await fixture();
    await published(f, flow(f.sales));
    await published(f, refunds(f.sales));
    await make(f, rate());
    await publish(f, 'refund_rate', 1, 1);
    const [sales, nothing, ratio] = await f.service.used(
        'bob',
        [gross, { metric: 'gross_sales', version: 2 }, refundRate],
        'data',
    );
    expect(sales).toEqual({
        standing: {
            ...gross,
            versionId: await f.service.versionId('bob', gross),
            ownerUserId: 'alice',
            published: true,
        },
        metric: { definition: flow(f.sales), unit: usd, version: 1 },
        parts: [],
        readsParts: [],
        archived: false,
        reads: true,
        madeAt: expect.any(Number),
    });
    expect(nothing).toBeUndefined();
    expect(ratio!.metric).toEqual({
        definition: rate(),
        unit: { unit: 'percent' },
        version: 1,
        parts: {
            numerator: { definition: refunds(f.sales), unit: usd, version: 1 },
            denominator: { definition: flow(f.sales), unit: usd, version: 1 },
        },
    });
    expect(ratio!.parts.map(({ metric, version, ownerUserId }) => [metric, version, ownerUserId])).toEqual([
        ['refunds', 1, 'alice'],
        ['gross_sales', 1, 'alice'],
    ]);
    expect(ratio!.readsParts).toEqual([true, true]);
});

it('gives the definition without the figures to who opens a dashboard but doesn’t read its data', async () => {
    const f = await fixture();
    await published(f, flow(f.ledger));
    await published(f, refunds(f.sales));
    await make(f, rate());
    await publish(f, 'refund_rate', 1, 1);
    // Bob reads the refunds' dataset, not the ledger, so half of the ratio.
    expect(await used(f, 'bob', refundRate)).toMatchObject({ readsParts: [true, false] });
    for (const use of [gross, refundRate]) {
        expect(await used(f, 'bob', use)).toMatchObject({ reads: false, metric: { version: 1 } });
        expect(await used(f, 'bob', use, 'data')).toBeUndefined();
    }
    // A column now says something else: only who reads it is told.
    await f.declare(f.ledger, 'amount_cents', { kind: 'currency', settings: { currency: 'EUR', minorUnits: true } }, 1);
    for (const use of [gross, refundRate]) {
        expect(await used(f, 'alice', use)).toMatchObject({ reads: true, unitChanged: true });
        expect(await used(f, 'bob', use)).not.toHaveProperty('unitChanged');
    }
    expect((await used(f, 'bob', gross))!.metric.unit).toEqual(usd);
});

it('shows a draft to its owner alone, whoever vouches for the dashboard', async () => {
    const f = await fixture();
    await make(f, flow(f.sales));
    await make(f, refunds(f.sales));
    await make(f, rate());
    for (const use of [gross, refundRate]) {
        expect(await used(f, 'alice', use)).toMatchObject({ standing: { published: false }, reads: true });
        expect(await used(f, 'bob', use)).toBeUndefined();
    }
    // Through a socio that doesn't reach the data, the person's own draft is a definition without figures.
    await make(f, flow(f.ledger, 'ledger_sales'));
    const ledger = { metric: 'ledger_sales', version: 1 };
    expect(await used(f, 'alice', ledger, 'data')).toMatchObject({ reads: true });
    expect(await used(f, f.socio, ledger, 'data')).toBeUndefined();
    expect(await used(f, f.socio, ledger)).toMatchObject({ reads: false });
});

it('means the version it was saved over, not what has its name and number since', async () => {
    const f = await fixture();
    await make(f, flow(f.sales));
    const { versionId } = (await used(f, 'alice', gross))!.standing;
    const saved = { ...gross, versionId };
    expect(await used(f, 'alice', saved)).toBeDefined();
    await f.service.discard('alice', 'gross_sales', { version: 1, baseRevision: 1 });
    expect(await used(f, 'alice', saved)).toBeUndefined();
    await make(f, flow(f.sales, 'gross_sales', { exclude: [] }), 'bob');
    await f.service.publish('bob', 'gross_sales', { version: 1, baseRevision: 1 });
    expect(await used(f, 'alice', saved)).toBeUndefined();
    // Bob's is there for whoever names it anew.
    const again = (await used(f, 'alice', gross))!;
    expect(again.standing).toMatchObject({ ownerUserId: 'bob', published: true });
    expect(again.standing.versionId).not.toBe(versionId);
});

it('is nothing for a ratio that lost a part', async () => {
    const f = await fixture();
    await published(f, flow(f.sales));
    await make(f, refunds(f.sales));
    await make(f, rate());
    expect(await used(f, 'alice', refundRate)).toMatchObject({ parts: [{ published: false }, { published: true }] });
    await f.service.discard('alice', 'refunds', { version: 1, baseRevision: 1 });
    expect(await used(f, 'alice', refundRate)).toBeUndefined();
    expect(await used(f, 'alice', gross)).toBeDefined();
});

it('says that a metric is archived, and still shows it', async () => {
    const f = await fixture();
    await published(f, flow(f.sales));
    const { revision } = (await f.service.read('alice', 'gross_sales')).metric;
    await f.service.archive('alice', 'gross_sales', { baseRevision: revision! });
    expect(await used(f, 'bob', gross)).toMatchObject({ archived: true, reads: true });
});

it('is one of the app’s services', async () => {
    const { edge, dispose } = await makeTestRuntime();
    cleanup.push(dispose);
    const uses = Context.get(edge.services, MetricUses);
    expect(await uses.used('alice', [gross], 'dashboard')).toEqual([undefined]);
});
