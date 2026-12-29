/**
 * Discarding a draft: a version of a published metric, or a metric never
 * published with its name, by whom, and what is left of the ratios that used it.
 */
import { afterEach, expect, it } from 'vitest';

import { metricOwnership } from '../src/server/metrics/infra/sqlite/ownership.js';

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

it('discards a draft version, or a metric never published with its name', async () => {
    const f = await fixture();
    await published(f, flow(f.sales));
    const next = flow(f.sales, 'gross_sales', { exclude: [] });
    await f.service.save('alice', 'gross_sales', { version: 1, baseRevision: 2, definition: next });
    await make(f, refunds(f.sales));
    await make(f, rate(1, { denominator: { metric: 'gross_sales', version: 2 } }));
    const gone = { version: 2, baseRevision: 3 };
    await expect(f.service.discard('bob', 'gross_sales', gone)).rejects.toMatchObject({ code: 'metrics.forbidden' });
    await expect(f.service.discard('alice', 'gross_sales', { ...gone, version: 1 })).rejects.toMatchObject({
        code: 'metrics.published',
    });
    await expect(f.service.discard('alice', 'gross_sales', { ...gone, baseRevision: 2 })).rejects.toMatchObject({
        code: 'metrics.conflict',
    });
    // It says which of the person's drafts used it.
    expect(await f.service.discard('alice', 'gross_sales', gone)).toMatchObject({
        discarded: { metric: 'gross_sales', version: 2 },
        freed: false,
        metric: { version: 1, status: 'published', revision: 4 },
        usedBy: ['refund_rate'],
    });
    expect(
        (await f.service.validate('alice', rate(1, { denominator: { metric: 'gross_sales', version: 2 } }))).ok,
    ).toBe(false);
    // Never published: all of it goes, archived or not, and anyone may use the name.
    await f.service.archive('alice', 'refunds', { baseRevision: 1 });
    const freed = await f.service.discard('alice', 'refunds', { version: 1, baseRevision: 2 });
    expect(freed).toMatchObject({ freed: true, metric: null, usedBy: ['refund_rate'] });
    await expect(f.service.read('alice', 'refunds')).rejects.toMatchObject(NOT_FOUND);
    expect(f.db.prepare("SELECT count(*) AS n FROM metric_revisions WHERE metric = 'refunds'").get()).toEqual({ n: 0 });
    expect((await make(f, refunds(f.sales), 'bob')).ownerUserId).toBe('bob');
});

it('keeps a ratio over a discarded draft in its owner’s hands, and its number from the next draft', async () => {
    const f = await fixture();
    await published(f, flow(f.sales));
    const next = flow(f.sales, 'gross_sales', { exclude: [] });
    await f.service.save('alice', 'gross_sales', { version: 1, baseRevision: 2, definition: next });
    await make(f, refunds(f.sales));
    const over = (version: number) => rate(1, { denominator: { metric: 'gross_sales', version } });
    await make(f, over(2));
    await f.service.discard('alice', 'gross_sales', { version: 2, baseRevision: 3 });
    // A new version 2 would be another figure under the ratio.
    const again = { version: 1, baseRevision: 4, definition: next };
    await expect(f.service.save('alice', 'gross_sales', again)).rejects.toMatchObject({
        extra: { problems: [{ code: 'version_pinned', params: { version: 2, metrics: 'refund_rate' } }] },
    });
    // Its owner still opens the ratio, corrects it, and then has the number back.
    expect((await f.service.read('alice', 'refund_rate')).metric.definition).toEqual(over(2));
    await expect(f.service.read('bob', 'refund_rate')).rejects.toMatchObject(NOT_FOUND);
    await f.service.save('alice', 'refund_rate', { version: 1, baseRevision: 1, definition: over(1) });
    expect((await f.service.save('alice', 'gross_sales', again)).metric.version).toBe(2);
    // The same for a whole metric; someone else may take its name, and the ratio stays Alice's to discard.
    await f.service.discard('alice', 'refunds', { version: 1, baseRevision: 1 });
    expect(await problems(make(f, refunds(f.sales)))).toEqual(['$ version_pinned']);
    await make(f, refunds(f.sales), 'bob');
    expect((await f.service.read('alice', 'refund_rate')).metric.version).toBe(1);
    expect(await problems(publish(f, 'refund_rate', 1, 2))).toEqual(['$.numerator no_metric']);
    await f.service.discard('alice', 'refund_rate', { version: 1, baseRevision: 2 });
});

it('names to a socio no draft ratio over data it can’t reach', async () => {
    const f = await fixture();
    await published(f, flow(f.ledger));
    const mine = refunds(f.sales);
    await make(f, mine, f.socio);
    await make(f, rate());
    const gone = await f.service.discard(f.socio, 'refunds', { version: 1, baseRevision: 1 });
    expect(gone.usedBy).toEqual([]);
    const refused = await f.service.create(f.socio, { definition: mine }).catch((e: unknown) => e);
    expect(refused).toMatchObject({ extra: { problems: [{ code: 'version_pinned', params: { metrics: '' } }] } });
    expect(JSON.stringify((refused as { extra: unknown }).extra)).not.toContain('refund_rate');
});

it('lets an agent discard only a draft it made alone', async () => {
    const f = await fixture();
    await make(f, flow(f.sales), f.agent);
    const draft = { version: 1, baseRevision: 1 };
    await expect(f.service.discard(f.socio, 'gross_sales', draft)).rejects.toMatchObject({
        status: 403,
        code: 'metrics.not_its_draft',
    });
    await f.service.save('alice', 'gross_sales', {
        ...draft,
        definition: flow(f.sales, 'gross_sales', { label: 'Mine' }),
    });
    await expect(f.service.discard(f.agent, 'gross_sales', { version: 1, baseRevision: 2 })).rejects.toMatchObject({
        code: 'metrics.not_its_draft',
    });
    await make(f, refunds(f.sales), f.agent);
    expect((await f.service.discard(f.agent, 'refunds', draft)).metric).toBeNull();
});

it('lets no request meant for a discarded metric change the next one of its name', async () => {
    const f = await fixture();
    await make(f, flow(f.sales));
    const old = { version: 1, baseRevision: 1 };
    await f.service.discard('alice', 'gross_sales', old);
    const again = await make(f, flow(f.sales));
    expect(again.revision).toBe(3);
    const conflict = { code: 'metrics.conflict', extra: { current: { revision: 3 } } };
    await expect(f.service.discard('alice', 'gross_sales', old)).rejects.toMatchObject(conflict);
    await expect(f.service.archive('alice', 'gross_sales', old)).rejects.toMatchObject(conflict);
    await expect(publish(f, 'gross_sales', 1, 1)).rejects.toMatchObject(conflict);
    await expect(f.service.save('alice', 'gross_sales', { ...old, definition: flow(f.sales) })).rejects.toMatchObject(
        conflict,
    );
    // Discarded again, it goes on; for someone else, nothing says the name was used before.
    await f.service.discard('alice', 'gross_sales', { version: 1, baseRevision: 3 });
    const bobs = await make(f, flow(f.sales), 'bob');
    expect(bobs.revision).toBe(1);
    await f.service.discard('bob', 'gross_sales', old);
    expect((await make(f, flow(f.sales))).revision).toBe(5);
});

it('discards nothing of someone who took the name since it was checked', async () => {
    const f = await fixture();
    await make(f, flow(f.sales));
    const draft = { version: 1, baseRevision: 1 };
    const together = f.repo.together.bind(f.repo);
    f.repo.together = async (work) => {
        f.repo.together = together;
        await f.service.discard('alice', 'gross_sales', draft);
        await make(f, flow(f.sales), 'bob');
        return together(work);
    };
    await expect(f.service.discard('alice', 'gross_sales', draft)).rejects.toMatchObject(NOT_FOUND);
    expect((await f.service.read('bob', 'gross_sales')).metric).toMatchObject({ ownerUserId: 'bob', revision: 1 });
});

it('lets no such request through either once the next one comes to them by a transfer', async () => {
    const f = await fixture();
    await make(f, flow(f.sales));
    await f.service.save('alice', 'gross_sales', { version: 1, baseRevision: 1, definition: flow(f.sales) });
    await f.service.save('alice', 'gross_sales', { version: 1, baseRevision: 2, definition: flow(f.sales) });
    await f.service.discard('alice', 'gross_sales', { version: 1, baseRevision: 3 });
    await make(f, flow(f.sales), 'bob');
    await f.service.publish('bob', 'gross_sales', { version: 1, baseRevision: 1 });
    metricOwnership(f.db).transfer({ from: 'bob', to: 'alice', fromName: 'Bob', toName: 'Alice' });
    expect((await f.service.read('alice', 'gross_sales')).metric).toMatchObject({ ownerUserId: 'alice', revision: 5 });
    const conflict = { code: 'metrics.conflict' };
    for (let baseRevision = 1; baseRevision < 5; baseRevision++) {
        await expect(f.service.archive('alice', 'gross_sales', { baseRevision })).rejects.toMatchObject(conflict);
        const reworded = { version: 1, baseRevision, definition: flow(f.sales, 'gross_sales', { label: 'Old' }) };
        await expect(f.service.save('alice', 'gross_sales', reworded)).rejects.toMatchObject(conflict);
    }
});

it('says what it discarded, whoever takes the name right after', async () => {
    const f = await fixture();
    await make(f, flow(f.sales));
    const together = f.repo.together.bind(f.repo);
    f.repo.together = async (work) => {
        f.repo.together = together;
        const done = await together(work);
        await make(f, flow(f.sales), 'bob');
        await f.service.publish('bob', 'gross_sales', { version: 1, baseRevision: 1 });
        return done;
    };
    const gone = await f.service.discard('alice', 'gross_sales', { version: 1, baseRevision: 1 });
    expect(gone).toMatchObject({ freed: true, metric: null });
});

it('answers a discard that was done, though its owner can’t read what is left', async () => {
    const f = await fixture();
    await f.share(f.ledger);
    await make(f, flow(f.ledger), 'bob');
    await f.service.publish('bob', 'gross_sales', { version: 1, baseRevision: 1 });
    await f.service.save('bob', 'gross_sales', { version: 1, baseRevision: 2, definition: flow(f.sales) });
    await f.share(f.ledger, false);
    expect(await f.service.discard('bob', 'gross_sales', { version: 2, baseRevision: 3 })).toEqual({
        schema: 1,
        discarded: { metric: 'gross_sales', version: 2 },
        freed: false,
        metric: null,
        usedBy: [],
    });
    expect(await f.repo.get('gross_sales')).toMatchObject({ revision: 4, versions: [{ version: 1 }] });
});

it('names a ratio only to who sees the draft of it that uses the part', async () => {
    const f = await fixture();
    // Version 1 of the ratio is over sales alone; its draft also divides a metric over the ledger.
    await published(f, flow(f.sales));
    await published(f, refunds(f.sales));
    await published(f, rate());
    await published(f, flow(f.ledger, 'ledger_sales'));
    const next = flow(f.sales, 'refunds', { exclude: [] });
    await f.service.save(f.socio, 'refunds', { version: 1, baseRevision: 2, definition: next });
    const over = rate(2, { denominator: { metric: 'ledger_sales', version: 1 } });
    await f.service.save('alice', 'refund_rate', { version: 1, baseRevision: 2, definition: over });
    const gone = await f.service.discard(f.socio, 'refunds', { version: 2, baseRevision: 3 });
    expect(gone.usedBy).toEqual([]);
    expect((await f.service.read('alice', 'refund_rate')).metric.draftVersion).toBe(2);
});
