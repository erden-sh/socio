/**
 * Publishing metrics, alone, together and in a caller's transaction, and taking
 * one out of use.
 */
import { afterEach, expect, it } from 'vitest';

import { sqliteData } from '@socio/data/open';

import {
    flowMetric as flow,
    make,
    metricsWorld,
    NOT_FOUND,
    problems,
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
    const { drafts, commit } = await f.service.preparePublish('alice', pins);
    expect(drafts).toEqual(pins);
    await expect(f.service.read('bob', 'refunds')).rejects.toMatchObject(NOT_FOUND);
    await commit();
    expect((await f.service.read('bob', 'refund_rate')).metric).toMatchObject({ kind: 'ratio', status: 'published' });
    // Published again, nothing is left to do.
    expect((await f.service.preparePublish('alice', pins)).drafts).toEqual([]);
    // Without a part's data, there is no ratio either.
    await f.share(f.sales, false);
    await expect(f.service.read('bob', 'refund_rate')).rejects.toMatchObject(NOT_FOUND);
});

it('publishes in a caller’s transaction, and nothing when one of them moved', async () => {
    const f = await fixture();
    await make(f, flow(f.sales));
    await make(f, refunds(f.sales));
    const pins = ['gross_sales', 'refunds'].map((metric) => ({ metric, version: 1 }));
    const uow = sqliteData(f.db).uow;
    const first = await f.service.preparePublish('alice', pins);
    await expect(
        uow.run(async () => {
            await first.commit();
            throw new Error('the dashboard did not publish');
        }),
    ).rejects.toThrow('did not publish');
    expect((await f.service.read('alice', 'gross_sales')).metric.status).toBe('draft');
    const second = await f.service.preparePublish('alice', pins);
    await f.service.save('alice', 'refunds', {
        version: 1,
        baseRevision: 1,
        definition: { ...refunds(f.sales), label: 'Money returned' },
    });
    await expect(uow.run(() => second.commit())).rejects.toMatchObject({ code: 'metrics.conflict' });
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
    const mine = await f.service.preparePublish('alice', [{ metric: 'gross_sales', version: 1 }]);
    const theirs = await f.service.preparePublish('bob', [{ metric: 'money_in', version: 1 }]);
    await mine.commit();
    expect(await problems(theirs.commit())).toEqual(['$ same_formula']);
});

it('archives a metric out of use: what names it still reads it, nothing new may', async () => {
    const f = await fixture();
    await published(f, flow(f.sales));
    await published(f, refunds(f.sales));
    await published(f, rate());
    const { metric } = await f.service.archive('alice', 'refunds', { baseRevision: 2 });
    expect(metric).toMatchObject({ archivedAt: expect.any(Number), canEdit: false, revision: 3 });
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
    const back = await f.service.archive('alice', 'refunds', { baseRevision: 3 }, false);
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
    const { commit } = await f.service.preparePublish('alice', [{ metric: 'refund_rate', version: 1 }]);
    await f.service.archive('alice', 'refunds', { baseRevision: 2 });
    expect(await problems(commit())).toEqual(['$.numerator part_archived']);
    expect((await f.service.read('alice', 'refund_rate')).metric.status).toBe('draft');
});

it('publishes no figure in another unit than the one it was checked in', async () => {
    const f = await fixture();
    await make(f, flow(f.sales));
    const { commit } = await f.service.preparePublish('alice', [{ metric: 'gross_sales', version: 1 }]);
    const euros = { kind: 'currency', settings: { currency: 'EUR', minorUnits: true } };
    await f.declare(f.sales, 'amount_cents', euros, 1);
    await expect(commit()).rejects.toMatchObject({ status: 409, code: 'metrics.conflict' });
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
