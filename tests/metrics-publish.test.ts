/**
 * Publishing metrics, alone, together and in a caller's transaction, and taking
 * one out of use.
 */
import { afterEach, expect, it } from 'vitest';

import type { MetricResponse } from '@socio/shared/metrics/api';

import {
    flowMetric as flow,
    make,
    metricsWorld,
    NOT_FOUND,
    problems,
    publishAll,
    publishDuring,
    published,
    publishMetric as publish,
    ratioMetric as rate,
    refundsMetric as refunds,
} from './helpers/metrics-world.js';

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
    for (const fn of cleanup.splice(0).reverse()) {
        await fn();
    }
});
const fixture = () => metricsWorld(cleanup);

it('checks a ratio’s parts as its author sees them, and publishes it only with published parts', async () => {
    const f = await fixture();
    await make(f, flow(f.sales));
    await make(f, refunds(f.sales));
    // Bob can't tell Alice's drafts from metrics that don't exist.
    const bobs = await f.service.validate('bob', rate());
    expect(bobs.problems.map((p) => `${p.path} ${p.code}`)).toEqual([
        '$.numerator no_metric',
        '$.denominator no_metric',
    ]);
    await make(f, rate());
    expect(await problems(publish(f, 'refund_rate', 1, 1))).toEqual([
        '$.numerator part_draft',
        '$.denominator part_draft',
    ]);
    expect(
        await problems(
            make(f, { ...rate(), metric: 'rate_of_rate', numerator: { metric: 'refund_rate', version: 1 } }),
        ),
    ).toEqual(['$.numerator ratio_of_ratio']);
    // Together they go live at once, in any order.
    const pins = ['refund_rate', 'refunds', 'gross_sales'].map((metric) => ({ metric, version: 1 }));
    await expect(f.service.read('bob', 'refunds')).rejects.toMatchObject(NOT_FOUND);
    expect(await publishAll(f, pins)).toEqual(pins);
    expect((await f.service.read('bob', 'refund_rate')).metric).toMatchObject({ kind: 'ratio', status: 'published' });
    // Published again, nothing is left to do.
    expect(await publishAll(f, pins)).toEqual([]);
    // Without a part's data, there is no ratio either.
    await f.share(f.sales, false);
    await expect(f.service.read('bob', 'refund_rate')).rejects.toMatchObject(NOT_FOUND);
});

it('publishes with what its caller writes, and nothing when one of them moved', async () => {
    const f = await fixture();
    await make(f, flow(f.sales));
    await make(f, refunds(f.sales));
    const pins = ['gross_sales', 'refunds'].map((metric) => ({ metric, version: 1 }));
    await expect(
        f.service.publishWith('alice', pins, async () => {
            expect((await f.service.read('alice', 'gross_sales')).metric.status).toBe('published');
            throw new Error('the dashboard did not publish');
        }),
    ).rejects.toThrow('did not publish');
    expect((await f.service.read('alice', 'gross_sales')).metric.status).toBe('draft');
    const reword = () =>
        f.service.save('alice', 'refunds', {
            version: 1,
            baseRevision: 1,
            definition: { ...refunds(f.sales), label: 'Money returned' },
        });
    await expect(publishDuring(f, pins, reword)).rejects.toMatchObject({ code: 'metrics.conflict' });
    expect((await f.service.read('alice', 'gross_sales')).metric).toMatchObject({ status: 'draft', revision: 1 });
});

it('refuses a draft whose formula another published metric has', async () => {
    const f = await fixture();
    await make(f, flow(f.sales));
    await make(f, flow(f.sales, 'money_in'), 'bob');
    await publish(f, 'gross_sales', 1, 1);
    const publishing = f.service.publish('bob', 'money_in', { version: 1, baseRevision: 1 });
    await expect(publishing).rejects.toMatchObject({
        extra: { problems: [{ code: 'same_formula', metric: 'money_in', params: { name: 'gross_sales' } }] },
    });
});

it('gives the formula to one of two drafts published at the same moment', async () => {
    const f = await fixture();
    await make(f, flow(f.sales));
    await make(f, flow(f.sales, 'money_in'), 'bob');
    // Bob's goes live while Alice's is being checked.
    const theirs = async () => {
        delete f.erden.during;
        await f.service.publish('bob', 'money_in', { version: 1, baseRevision: 1 });
    };
    expect(await problems(publishDuring(f, [{ metric: 'gross_sales', version: 1 }], theirs))).toEqual([
        '$ same_formula',
    ]);
});

it('archives a metric out of use: what names it still reads it, nothing new may', async () => {
    const f = await fixture();
    await published(f, flow(f.sales));
    await published(f, refunds(f.sales));
    await published(f, rate());
    // Who may is said to its owner alone, and never to an agent of theirs.
    type Who = Parameters<typeof f.service.read>[0];
    const may = async (who: Who) => {
        const { canArchive, canRestore } = (await f.service.read(who, 'refunds')).metric;
        return [canArchive, canRestore];
    };
    const agent: Who = { kind: 'user', userId: 'alice', agent: true };
    expect([await may('alice'), await may('bob'), await may(agent)]).toEqual([
        [true, undefined],
        [undefined, undefined],
        [undefined, undefined],
    ]);
    const { metric } = (await f.service.archive('alice', 'refunds', { baseRevision: 2 })) as MetricResponse;
    expect(metric).toMatchObject({ archivedAt: expect.any(Number), canEdit: false, revision: 3 });
    expect([await may('alice'), await may('bob'), await may(agent)]).toEqual([
        [undefined, true],
        [undefined, undefined],
        [undefined, undefined],
    ]);
    expect((await f.service.read('bob', 'refunds')).metric.archivedAt).toBeDefined();
    expect((await f.service.read('bob', 'refund_rate')).metric.status).toBe('published');
    await expect(
        f.service.save('alice', 'refunds', { version: 1, baseRevision: 3, definition: refunds(f.sales) }),
    ).rejects.toMatchObject({ code: 'metrics.archived' });
    expect(await problems(make(f, { ...rate(), metric: 'other_rate', comparedBecause: 'x' }))).toEqual([
        '$.numerator part_archived',
        '$ same_formula',
    ]);
    // The ratio over it can still be reworded.
    await f.service.save('alice', 'refund_rate', {
        version: 1,
        baseRevision: 2,
        definition: rate(1, { label: 'Share refunded' }),
    });
    // Its formula is free meanwhile, so it can't come back beside another with it.
    await published(f, { ...refunds(f.sales), metric: 'returned' });
    expect(await problems(f.service.archive('alice', 'refunds', { baseRevision: 3 }, false))).toEqual([
        '$ same_formula',
    ]);
    await f.service.archive('alice', 'returned', { baseRevision: 2 });
    const back = (await f.service.archive('alice', 'refunds', { baseRevision: 3 }, false)) as MetricResponse;
    expect(back.metric).not.toHaveProperty('archivedAt');
});

it('publishes in the unit just checked, and asks for a new version once it changes', async () => {
    const f = await fixture();
    await make(f, flow(f.sales));
    const dollars = { kind: 'currency', settings: { currency: 'USD' } };
    await f.declare(f.sales, 'amount_cents', dollars, 1);
    const { metric } = await publish(f, 'gross_sales', 1, 1);
    expect(metric).toMatchObject({ revision: 2, unit: { currency: 'USD', minorUnits: false } });
    expect(metric).not.toHaveProperty('unitChanged');
    await f.declare(f.sales, 'amount_cents', { kind: 'currency', settings: { currency: 'EUR' } }, 2);
    // The same words, or new ones, are now a new version in euros; the published one stays in dollars.
    const definition = flow(f.sales, 'gross_sales', { label: 'Sales' });
    const saved = await f.service.save('alice', 'gross_sales', { version: 1, baseRevision: 2, definition });
    expect(saved.metric).toMatchObject({ version: 2, status: 'draft', unit: { currency: 'EUR' } });
    expect((await f.service.read('bob', 'gross_sales')).metric).toMatchObject({
        label: 'Gross sales',
        unit: { currency: 'USD' },
        unitChanged: { now: { currency: 'EUR' } },
    });
    await publish(f, 'gross_sales', 2, 3);
    expect((await f.service.read('bob', 'gross_sales')).metric).not.toHaveProperty('unitChanged');
});

it('publishes no ratio over a part that changed after it was checked', async () => {
    const f = await fixture();
    await published(f, flow(f.sales));
    await published(f, refunds(f.sales));
    await make(f, rate());
    const archive = () => f.service.archive('alice', 'refunds', { baseRevision: 2 });
    expect(await problems(publishDuring(f, [{ metric: 'refund_rate', version: 1 }], archive))).toEqual([
        '$.numerator part_archived',
    ]);
    expect((await f.service.read('alice', 'refund_rate')).metric.status).toBe('draft');
});

it('publishes no figure in another unit than the one it was checked in', async () => {
    const f = await fixture();
    await make(f, flow(f.sales));
    const euros = { kind: 'currency', settings: { currency: 'EUR', minorUnits: true } };
    const change = () => f.declare(f.sales, 'amount_cents', euros, 1);
    await expect(publishDuring(f, [{ metric: 'gross_sales', version: 1 }], change)).rejects.toMatchObject({
        status: 409,
        code: 'metrics.conflict',
    });
    // Checked again, it is what the person now sees.
    await publish(f, 'gross_sales', 1, 1);
    expect((await f.service.read('bob', 'gross_sales')).metric).toMatchObject({ unit: { currency: 'EUR' } });
});

it('keeps one of two changes that give two metrics the same formula at the same moment', async () => {
    const f = await fixture();
    await make(f, flow(f.sales));
    await make(f, refunds(f.sales));
    // Both drafts become the same third thing.
    const change = (name: string) =>
        f.service.save('alice', name, {
            version: 1,
            baseRevision: 1,
            definition: flow(f.sales, name, { exclude: [] }),
        });
    const done = await Promise.allSettled([change('gross_sales'), change('refunds')]);
    expect(done.map((one) => one.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(done.find((one) => one.status === 'rejected')).toMatchObject({
        reason: { code: 'metrics.invalid', extra: { problems: [{ code: 'same_formula' }] } },
    });
});

it('compares a draft with what is published, also over data its owner lost', async () => {
    const f = await fixture();
    // Bob's metric: version 1 over what he reads, 2 over a ledger, 3 as version 1 was. Then he loses the ledger.
    await f.share(f.ledger);
    await make(f, flow(f.sales), 'bob');
    await f.service.publish('bob', 'gross_sales', { version: 1, baseRevision: 1 });
    await f.service.save('bob', 'gross_sales', { version: 1, baseRevision: 2, definition: flow(f.ledger) });
    await f.service.publish('bob', 'gross_sales', { version: 2, baseRevision: 3 });
    const back = { version: 2, baseRevision: 4, definition: flow(f.sales) };
    expect((await f.service.save('bob', 'gross_sales', back)).metric.version).toBe(3);
    await f.share(f.ledger, false);
    const live = await f.service.publish('bob', 'gross_sales', { version: 3, baseRevision: 5 });
    expect(live.metric).toMatchObject({ version: 3, status: 'published' });
});

it('puts no archived metric to a new use, nor one whose data the person doesn’t read', async () => {
    const f = await fixture();
    await published(f, flow(f.sales));
    const pin = { metric: 'gross_sales', version: 1 };
    expect(await publishAll(f, [pin])).toEqual([]);
    await f.service.archive('alice', 'gross_sales', { baseRevision: 2 });
    expect(await problems(publishAll(f, [pin]))).toEqual(['$ metric_archived']);
    // What is published already uses it, and may be published again.
    expect(await publishAll(f, [{ ...pin, inUse: true }])).toEqual([]);
    // Bob sees one on a dashboard: enough to keep it there, not to use it elsewhere.
    await published(f, flow(f.ledger, 'ledger_sales'));
    const other = { metric: 'ledger_sales', version: 1 };
    f.onBobsDashboard.push(other);
    await expect(publishAll(f, [other], 'bob')).rejects.toMatchObject(NOT_FOUND);
    expect(await publishAll(f, [{ ...other, inUse: true }], 'bob')).toEqual([]);
});

it('names no metric the person can’t see when it refuses to restore theirs', async () => {
    const f = await fixture();
    await make(f, flow(f.sales), 'bob');
    await f.service.publish('bob', 'gross_sales', { version: 1, baseRevision: 1 });
    await f.service.archive('bob', 'gross_sales', { baseRevision: 2 });
    await published(f, flow(f.sales, 'money_in'));
    const restore = () => f.service.archive('bob', 'gross_sales', { baseRevision: 3 }, false);
    await expect(restore()).rejects.toMatchObject({ extra: { problems: [{ params: { name: 'money_in' } }] } });
    // He still opens his own on a dashboard, without its data.
    await f.share(f.sales, false);
    f.onBobsDashboard.push({ metric: 'gross_sales', version: 1 });
    const refused = (await restore().catch((e: unknown) => e)) as { extra: unknown };
    expect(refused).toMatchObject({ extra: { problems: [{ code: 'same_formula_hidden' }] } });
    expect(JSON.stringify(refused.extra)).not.toContain('money_in');
});
