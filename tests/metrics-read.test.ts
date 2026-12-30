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
    publishAsIs,
    published,
    ratioMetric as rate,
    refundsMetric as refunds,
    stored,
    type MetricsWorld,
} from './helpers/metrics-world.js';

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
    for (const fn of cleanup.splice(0).reverse()) {
        await fn();
    }
});
const fixture = () => metricsWorld(cleanup);
/** The next draft version of a metric, saved through the store. */
const next = async (f: MetricsWorld, version: number, definition: ReturnType<typeof flow>) => {
    const { revision, versions } = (await f.repo.get(definition.metric))!;
    const save = { ...versions[0]!, definition, formula: `formula ${version}`, savedAt: version };
    expect(await f.repo.save(definition.metric, version, save, revision)).toBe(true);
};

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

it.each([
    ['numerator', 'sales', 'ledger'],
    ['denominator', 'ledger', 'sales'],
] as const)('hides a ratio with its %s’s data', async (_, sales, returned) => {
    const f = await fixture();
    await published(f, flow(f[sales]));
    await published(f, refunds(f[returned]));
    await published(f, rate());
    await expect(f.service.read('bob', 'refund_rate')).rejects.toMatchObject(NOT_FOUND);
    await f.share(f.ledger);
    expect((await f.service.read('bob', 'refund_rate')).metric.kind).toBe('ratio');
});

it('answers only the versions a reader sees, and says nothing of the others', async () => {
    const f = await fixture();
    // Version 1 over the data Bob reads, 2 over data he doesn't, 3 Alice's draft over the first again.
    await published(f, flow(f.sales));
    await next(f, 2, flow(f.ledger));
    await publishAsIs(f, 'gross_sales');
    await next(f, 3, flow(f.sales, 'gross_sales', { exclude: [] }));
    const seen = async (who: string, version?: number) => {
        const { metric, versions } = await f.service.read(who, 'gross_sales', version);
        return { shown: metric.version, versions: versions.map((v) => `${v.version} ${v.status}`), metric };
    };
    const all = ['3 draft', '2 published', '1 published'];
    expect(await seen('alice')).toMatchObject({ shown: 2, versions: all, metric: { draftVersion: 3 } });
    expect(await seen('alice', 3)).toMatchObject({ shown: 3, metric: { status: 'draft' } });
    const bobs = await seen('bob');
    expect(bobs).toMatchObject({ shown: 1, versions: ['1 published'], metric: { definition: flow(f.sales) } });
    for (const only of ['revision', 'draftVersion']) {
        expect(bobs.metric).not.toHaveProperty(only);
    }
    // The hidden ones answer exactly as one that never was.
    for (const version of [2, 3, 4]) {
        await expect(seen('bob', version)).rejects.toMatchObject(NOT_FOUND);
    }
    // A dashboard adds the version it uses, not the draft beside it.
    f.onBobsDashboard.push({ metric: 'gross_sales', version: 2 }, { metric: 'gross_sales', version: 3 });
    const opened = (version?: number) => f.service.open('bob', 'gross_sales', version);
    expect(await opened()).toMatchObject({ metric: { version: 1 }, versions: [{ version: 1 }] });
    expect(await opened(2)).toMatchObject({ outline: { version: 2 } });
    await expect(opened(3)).rejects.toMatchObject(NOT_FOUND);
    await f.share(f.sales, false);
    expect(await opened()).toMatchObject({ outline: { version: 2 } });
    await expect(opened(1)).rejects.toMatchObject(NOT_FOUND);
});

// That a socio reaches nothing its person can't read is `sources`' own, tested in dataset-query-socio-analytical.test.ts.
it('reads for a socio only what it reaches itself, not all its person does', async () => {
    const f = await fixture();
    await stored(f, flow(f.sales));
    await published(f, flow(f.ledger, 'ledger_sales'));
    await expect(f.service.read(f.socio as DataReader, 'ledger_sales')).rejects.toMatchObject(NOT_FOUND);
    expect((await f.service.read(f.socio as DataReader, 'gross_sales')).metric.version).toBe(1);
    expect((await f.service.read('alice', 'ledger_sales')).metric.version).toBe(1);
});

it('tells a dashboard’s reader what its metric means and no more, and only while it uses it', async () => {
    const f = await fixture();
    await published(f, flow(f.ledger));
    await published(f, refunds(f.sales));
    await published(f, rate());
    await f.service.archive('alice', 'gross_sales', { baseRevision: 2 });
    const open = (name: string) => f.service.open('bob', name);
    await expect(open('gross_sales')).rejects.toMatchObject(NOT_FOUND);
    f.onBobsDashboard.push({ metric: 'gross_sales', version: 1 }, { metric: 'refund_rate', version: 1 });
    const words = { metric: 'gross_sales', version: 1, label: 'Gross sales', meaning: 'Payments received.' };
    // The whole answer: nothing else is said, not even that it is archived or what it counts in.
    expect(await open('gross_sales')).toEqual({ schema: 1, outline: { ...words, ownerUserId: 'alice' } });
    // A ratio over one table he reads and one he doesn't: the same words for both.
    expect(await open('refund_rate')).toEqual({
        schema: 1,
        outline: {
            ...{ metric: 'refund_rate', version: 1, label: 'Refund rate', ownerUserId: 'alice' },
            meaning: 'Refunds as a share of gross sales.',
            parts: [
                { ...words, metric: 'refunds', label: 'Refunds', ownerUserId: 'alice' },
                { ...words, ownerUserId: 'alice' },
            ],
        },
    });
    // Its definition stays with who reads its data.
    await expect(f.service.read('bob', 'gross_sales')).rejects.toMatchObject(NOT_FOUND);
    expect(await f.service.open('alice', 'gross_sales')).toMatchObject({ metric: { definition: flow(f.ledger) } });
    f.onBobsDashboard.length = 0;
    await expect(open('gross_sales')).rejects.toMatchObject(NOT_FOUND);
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
});
