/**
 * Changing a metric: a new meaning is a new version, new wording isn't, saves
 * conflict by revision, and nobody but its owner changes it or learns of a draft.
 */
import { afterEach, expect, it } from 'vitest';

import type { MetricResponse } from '@socio/shared/metrics/api';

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

it('is changed by its owner alone, and says nothing of a draft to anyone else', async () => {
    const f = await fixture();
    await make(f, flow(f.sales));
    const change = { version: 1, baseRevision: 1 };
    const definition = flow(f.sales);
    for (const work of [
        f.service.save('bob', 'gross_sales', { ...change, definition }),
        f.service.publish('bob', 'gross_sales', change),
        f.service.archive('bob', 'gross_sales', change),
    ]) {
        await expect(work).rejects.toMatchObject(NOT_FOUND);
    }
    await publish(f, 'gross_sales', 1, 1);
    for (const work of [
        f.service.save('bob', 'gross_sales', { version: 1, baseRevision: 2, definition }),
        f.service.archive('bob', 'gross_sales', { baseRevision: 2 }),
    ]) {
        await expect(work).rejects.toMatchObject({ status: 403, code: 'metrics.forbidden' });
    }
    const renamed = { version: 1, baseRevision: 2, definition: flow(f.sales, 'sales') };
    expect(await problems(f.service.save('alice', 'gross_sales', renamed))).toEqual(['$.metric metric_renamed']);
});

it('makes a new meaning the next version, a draft nobody else can tell is there', async () => {
    const f = await fixture();
    await published(f, flow(f.sales));
    const before = await f.service.read('bob', 'gross_sales');
    const definition = flow(f.sales, 'gross_sales', { exclude: [] });
    const saved = await f.service.save('alice', 'gross_sales', { version: 1, baseRevision: 2, definition });
    expect(saved.metric).toMatchObject({ version: 2, status: 'draft', revision: 3, draftVersion: 2 });
    expect(saved.versions.map((v) => [v.version, v.status])).toEqual([
        [2, 'draft'],
        [1, 'published'],
    ]);
    expect(await f.service.read('bob', 'gross_sales')).toEqual(before);
    await expect(f.service.read('bob', 'gross_sales', 2)).rejects.toMatchObject(NOT_FOUND);
    // One draft at a time; the published version is still what the owner reads first.
    await expect(
        f.service.save('alice', 'gross_sales', {
            version: 1,
            baseRevision: 3,
            definition: flow(f.sales, 'gross_sales', { dimensions: [] }),
        }),
    ).rejects.toMatchObject({ code: 'metrics.draft_exists', extra: { params: { version: 2 } } });
    expect((await f.service.read('alice', 'gross_sales')).metric.version).toBe(1);
    // A draft changed back to what is published is no new version.
    expect(
        await problems(
            f.service.save('alice', 'gross_sales', { version: 2, baseRevision: 3, definition: flow(f.sales) }),
        ),
    ).toEqual(['$ same_meaning']);
    await publish(f, 'gross_sales', 2, 3);
    expect((await f.service.read('bob', 'gross_sales')).metric).toMatchObject({ version: 2, definition });
    expect((await f.service.read('bob', 'gross_sales', 1)).metric.definition).toEqual(flow(f.sales));
});

it('changes a published version’s wording at once, keeps every wording, and never its meaning', async () => {
    const f = await fixture();
    await published(f, flow(f.sales));
    const reworded = flow(f.sales, 'gross_sales', { label: 'Sales, gross', dimensions: ['region', 'kind'] });
    const saved = await f.service.save('alice', 'gross_sales', { version: 1, baseRevision: 2, definition: reworded });
    expect(saved.metric).toMatchObject({ version: 1, status: 'published', label: 'Sales, gross', revision: 3 });
    expect(saved.versions).toHaveLength(1);
    expect((await f.service.read('bob', 'gross_sales')).metric.definition).toEqual(reworded);
    const rows = f.db
        .prepare(`SELECT revision, version, json_extract(definition, '$.label') AS label FROM metric_revisions`)
        .all();
    expect(rows.map((row) => ({ ...row }))).toEqual([
        { revision: 1, version: 1, label: 'Gross sales' },
        { revision: 3, version: 1, label: 'Sales, gross' },
    ]);
    // A draft waiting doesn't stand in its way.
    const next = flow(f.sales, 'gross_sales', { exclude: [] });
    await f.service.save('alice', 'gross_sales', { version: 1, baseRevision: 3, definition: next });
    const again = await f.service.save('alice', 'gross_sales', {
        version: 1,
        baseRevision: 4,
        definition: { ...reworded, label: 'Sales' },
    });
    expect(again.versions.map((v) => v.version)).toEqual([2, 1]);
    expect(again.metric).toMatchObject({ version: 1, label: 'Sales' });
});

it('shows a ratio another way without a new version, like new wording', async () => {
    const f = await fixture();
    await published(f, flow(f.sales));
    await published(f, refunds(f.sales));
    await published(f, rate());
    const definition = rate(1, { shownAs: 'number' });
    const saved = await f.service.save('alice', 'refund_rate', { version: 1, baseRevision: 2, definition });
    expect(saved.versions).toHaveLength(1);
    expect(saved.metric).toMatchObject({ version: 1, status: 'published', revision: 3, definition });
    expect((await f.service.validate('alice', definition)).problems).toEqual([]);
    // Shown another way it is still the same figure, so it isn't a second metric.
    expect(await problems(make(f, { ...definition, metric: 'returns_per_sale' }))).toEqual(['$ same_formula']);
});

it('refuses a change that starts from an older revision, with the metric as it is now', async () => {
    const f = await fixture();
    await make(f, flow(f.sales));
    const save = (label: string) =>
        f.service.save('alice', 'gross_sales', {
            version: 1,
            baseRevision: 1,
            definition: flow(f.sales, 'gross_sales', { label }),
        });
    const both = await Promise.allSettled([save('Mine'), save('Theirs')]);
    expect(both.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    const lost = both.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(lost.reason).toMatchObject({ status: 409, code: 'metrics.conflict', extra: { current: { revision: 2 } } });
    // A publish names the draft its person looked at.
    await expect(publish(f, 'gross_sales', 1, 1)).rejects.toMatchObject({ code: 'metrics.conflict' });
    await expect(f.service.archive('alice', 'gross_sales', { baseRevision: 1 })).rejects.toMatchObject({
        code: 'metrics.conflict',
    });
    // Published already: a second click is answered as it is.
    await publish(f, 'gross_sales', 1, 2);
    expect((await publish(f, 'gross_sales', 1, 2)).metric).toMatchObject({ status: 'published', revision: 3 });
});

it('lets agents and socios draft the next version, never write what others already see', async () => {
    const f = await fixture();
    await published(f, flow(f.sales));
    for (const writer of [f.agent, f.socio]) {
        await expect(
            f.service.save(writer, 'gross_sales', {
                version: 1,
                baseRevision: 2,
                definition: flow(f.sales, 'gross_sales', { label: 'Mine' }),
            }),
        ).rejects.toMatchObject({ status: 403, code: 'metrics.drafts_only' });
    }
    const drafted = await f.service.save(f.socio, 'gross_sales', {
        version: 1,
        baseRevision: 2,
        definition: flow(f.sales, 'gross_sales', { exclude: [] }),
    });
    expect(drafted.versions[0]).toMatchObject({ version: 2, status: 'draft', via: { kind: 'socio', id: f.dotId } });
});

it('checks a change exactly as saving it does', async () => {
    const f = await fixture();
    await published(f, flow(f.sales));
    await published(f, refunds(f.sales));
    await published(f, rate());
    // New wording goes live over a part archived since, so its check says so too.
    await f.service.archive('alice', 'refunds', { baseRevision: 2 });
    const reworded = rate(1, { label: 'Refunds, as a share' });
    expect((await f.service.validate('alice', reworded)).problems).toEqual([]);
    await f.service.save('alice', 'refund_rate', { version: 1, baseRevision: 2, definition: reworded });
    // A draft turned back into what is published isn't a new version, for either.
    const next = flow(f.sales, 'gross_sales', { exclude: [] });
    await f.service.save('alice', 'gross_sales', { version: 1, baseRevision: 2, definition: next });
    const back = await f.service.validate('alice', flow(f.sales));
    expect(back.problems.map((p) => p.code)).toEqual(['same_meaning']);
    expect(
        await problems(
            f.service.save('alice', 'gross_sales', { version: 2, baseRevision: 3, definition: flow(f.sales) }),
        ),
    ).toEqual(['$ same_meaning']);
    // From the published version it is new wording, which an agent may not write.
    expect((await f.service.validate('alice', flow(f.sales), 1)).ok).toBe(true);
    await expect(f.service.validate(f.agent, flow(f.sales), 1)).rejects.toMatchObject({ code: 'metrics.drafts_only' });
    await expect(
        f.service.validate(
            'alice',
            {
                ...next,
                dimensions: [],
                value: 'charges',
                kind: 'flow',
                exclude: [],
                measures: [{ name: 'charges', op: 'sum', field: 'amount_cents' }],
            },
            1,
        ),
    ).rejects.toMatchObject({ code: 'metrics.draft_exists' });
});

it('lets an admin take over a metric once its owner has left, with the draft waiting on it', async () => {
    const f = await fixture();
    await published(f, flow(f.sales));
    const next = flow(f.sales, 'gross_sales', { exclude: [] });
    await f.service.save('alice', 'gross_sales', { version: 1, baseRevision: 2, definition: next });
    await make(f, refunds(f.sales));
    const refused = { status: 403, code: 'metrics.not_yours' };
    // Not while she is here, and not by just anyone after.
    f.admins.add('bob');
    await expect(f.service.takeOver('bob', 'gross_sales')).rejects.toMatchObject(refused);
    f.admins.clear();
    f.left.add('alice');
    await expect(f.service.takeOver('bob', 'gross_sales')).rejects.toMatchObject(refused);
    f.admins.add('bob');
    expect((await f.service.read('bob', 'gross_sales')).metric).toMatchObject({ canEdit: false, canTakeOver: true });
    const { metric, versions } = (await f.service.takeOver('bob', 'gross_sales')) as MetricResponse;
    expect(metric).toMatchObject({ ownerUserId: 'bob', canEdit: true, canArchive: true, revision: 4, draftVersion: 2 });
    expect(versions).toHaveLength(2);
    expect(f.audited).toMatchObject([{ actor: 'bob', targetKind: 'metric', targetId: 'gross_sales' }]);
    // He can go on from there. What she never published stays unseen.
    await f.service.publish('bob', 'gross_sales', { version: 2, baseRevision: 4 });
    await expect(f.service.takeOver('bob', 'refunds')).rejects.toMatchObject(NOT_FOUND);
    await f.service.takeOver('bob', 'gross_sales');
    expect(f.audited).toHaveLength(1);
});

it('tells who takes a metric over nothing of a draft over data they can’t read', async () => {
    const f = await fixture();
    await published(f, flow(f.sales));
    const secret = flow(f.ledger, 'gross_sales', { label: 'Severance pay', meaning: 'Paid to who leaves.' });
    await f.service.save('alice', 'gross_sales', { version: 1, baseRevision: 2, definition: secret });
    f.admins.add('bob');
    f.left.add('alice');
    const taken = (await f.service.takeOver('bob', 'gross_sales')) as MetricResponse;
    expect(taken.metric).toMatchObject({ ownerUserId: 'bob', version: 1 });
    expect(taken.metric).not.toHaveProperty('draftVersion');
    expect(taken.versions.map(({ version }) => version)).toEqual([1]);
    const all = [taken, await f.service.open('bob', 'gross_sales'), await f.service.list('bob')];
    expect(JSON.stringify(all)).not.toMatch(/Severance|Paid to who/);
    await expect(f.service.open('bob', 'gross_sales', 2)).rejects.toMatchObject(NOT_FOUND);
    await expect(f.service.query('bob', 'gross_sales', { version: 2 })).rejects.toMatchObject(NOT_FOUND);
});

it('lets an admin take over a metric whose owner can no longer read its data, if the admin can', async () => {
    const f = await fixture();
    const refused = { status: 403, code: 'metrics.not_yours' };
    f.admins.add('alice');
    // Bob's ratio divides a metric over Alice's ledger, while she shares it with him.
    await f.share(f.ledger);
    await published(f, flow(f.ledger));
    await published(f, refunds(f.sales));
    await make(f, rate(), 'bob');
    await f.service.publish('bob', 'refund_rate', { version: 1, baseRevision: 1 });
    await expect(f.service.takeOver('alice', 'refund_rate')).rejects.toMatchObject(refused);
    expect((await f.service.read('alice', 'refund_rate')).metric).not.toHaveProperty('canTakeOver');
    // One part lost is the ratio lost: nobody could correct it.
    await f.share(f.ledger, false);
    await expect(f.service.read('bob', 'refund_rate')).rejects.toMatchObject(NOT_FOUND);
    expect((await f.service.list('alice')).metrics.filter((m) => m.canTakeOver).map((m) => m.metric)).toEqual([
        'refund_rate',
    ]);
    f.admins.clear();
    await expect(f.service.takeOver('alice', 'refund_rate')).rejects.toMatchObject(refused);
    f.admins.add('alice');
    expect(((await f.service.takeOver('alice', 'refund_rate')) as MetricResponse).metric).toMatchObject({
        ownerUserId: 'alice',
    });
    expect(f.audited).toMatchObject([
        {
            actor: 'alice',
            action: 'transfer',
            targetId: 'refund_rate',
            detail: 'taken over from bob, who can’t read its data',
        },
    ]);
});

it('moves a metric taken over past the revisions of one the admin discarded', async () => {
    const f = await fixture();
    f.admins.add('bob');
    await make(f, flow(f.sales), 'bob');
    for (const baseRevision of [1, 2, 3]) {
        await f.service.save('bob', 'gross_sales', { version: 1, baseRevision, definition: flow(f.sales) });
    }
    await f.service.discard('bob', 'gross_sales', { version: 1, baseRevision: 4 });
    await published(f, flow(f.sales));
    f.left.add('alice');
    expect(((await f.service.takeOver('bob', 'gross_sales')) as MetricResponse).metric.revision).toBe(6);
    await expect(f.service.archive('bob', 'gross_sales', { baseRevision: 3 })).rejects.toMatchObject({
        code: 'metrics.conflict',
    });
});

it('gives no metric to an admin who can’t read its data either', async () => {
    const f = await fixture();
    await published(f, flow(f.ledger));
    f.admins.add('bob');
    f.left.add('alice');
    await expect(f.service.takeOver('bob', 'gross_sales')).rejects.toMatchObject(NOT_FOUND);
    // Seen on a dashboard alone, it can be read, not looked after.
    f.onBobsDashboard.push({ metric: 'gross_sales', version: 1 });
    expect(await f.service.open('bob', 'gross_sales')).toMatchObject({ outline: { version: 1 } });
    await expect(f.service.takeOver('bob', 'gross_sales')).rejects.toMatchObject({ code: 'metrics.not_yours' });
    expect(f.audited).toEqual([]);
});
