/**
 * A draft beside what is published of its metric, for its owner, and publishing
 * it by that comparison: exactly what they looked at, or nothing at all.
 */
import { afterEach, expect, it } from 'vitest';

import type { MetricsWorld } from './helpers/metrics-world.js';
import {
    flowMetric as flow,
    make,
    metricsWorld,
    NOT_FOUND,
    problems,
    published,
    ratioMetric as rate,
    refundsMetric as refunds,
} from './helpers/metrics-world.js';

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
    for (const fn of cleanup.splice(0).reverse()) {
        await fn();
    }
});

/** A payment of `amount` cents, some days ago. */
const paid = (id: string, amount: number, region: string, daysAgo = 3) => ({
    ...{ id, amount_cents: amount, tax_cents: 0, raw: 0, kind: 'charge', region, is_test: 0 },
    paid_on: new Date(Date.now() - daysAgo * 86_400_000).toISOString(),
});
const leaving = (value: string) => ({ exclude: [{ label: value, when: { field: 'region', op: 'is', value } }] });
const without = (f: MetricsWorld, value: string, more: object = {}) =>
    flow(f.sales, 'gross_sales', { ...leaving(value), ...more });
/** Gross sales, published, with a draft of version 2 that leaves out the north. */
async function world() {
    const f = await metricsWorld(cleanup, [paid('a', 1000, 'north'), paid('b', 500, 'south'), paid('c', 9, 'x', 200)]);
    await published(f, flow(f.sales, 'gross_sales', { exclude: [] }));
    await save(f, without(f, 'north'));
    return f;
}
/** Alice's metric saved again, over its newest version. */
async function save(f: MetricsWorld, definition: Record<string, unknown>) {
    const name = String(definition.metric);
    const { revision, versions } = (await f.repo.get(name))!;
    await f.service.save('alice', name, { version: versions[0]!.version, baseRevision: revision, definition });
}
const compared = async (f: MetricsWorld, name = 'gross_sales') =>
    (await f.service.compareDraft('alice', name)).comparison!;
/** Publishes the draft as it is now, by the comparison `of`: only that can tell it isn't what they saw. */
const publish = async (f: MetricsWorld, of: string, name = 'gross_sales') => {
    const { revision, versions } = (await f.repo.get(name))!;
    return f.service.publish('alice', name, { version: versions[0]!.version, baseRevision: revision, of });
};
const CONFLICT = { status: 409, code: 'metrics.conflict' };

it('puts a draft beside what is published, for its owner alone', async () => {
    const f = await world();
    const money = { unit: 'money', basis: 'collected', currency: 'USD', minorUnits: true };
    const comparison = await compared(f);
    expect(comparison).toEqual({
        of: expect.any(String),
        revision: 3,
        draft: {
            ...{ version: 2, label: 'Gross sales', meaning: 'Payments received.', unit: money },
            figure: { value: 500 },
        },
        published: { version: 1, unit: money, figure: { value: 1500 } },
        changes: [{ what: 'leaves_out', added: ['north'], removed: [], changed: [] }],
        range: { from: expect.any(String), to: expect.any(String) },
        problems: [],
        losesDashboards: [],
        at: expect.any(Number),
    });
    // Rows that come since leave the choice as it is.
    // A socio's write to shared data waits for approval.
    await f.share(f.sales, false);
    const wrote = await f.data.write(f.socio, f.sales, {
        ...{ op: 'insert', table: 'payments' },
        rows: [paid('d', 70, 'south')],
    });
    expect(wrote).not.toHaveProperty('approval');
    await f.share(f.sales);
    const now = await compared(f);
    expect([now.of, now.draft.figure]).toEqual([comparison.of, { value: 570 }]);
    await expect(f.service.compareDraft('bob', 'gross_sales')).rejects.toMatchObject({ code: 'metrics.forbidden' });
    await f.share(f.sales, false);
    await expect(f.service.compareDraft('bob', 'gross_sales')).rejects.toMatchObject(NOT_FOUND);
    const { metric } = await publish(f, comparison.of);
    expect(metric).toMatchObject({ version: 2, status: 'published' });
    expect((await f.service.compareDraft('alice', 'gross_sales')).comparison).toBeNull();
    // Pressed twice, the second is told how it is.
    await expect(publish(f, comparison.of)).rejects.toMatchObject(CONFLICT);
});

it('says of one never published what it counts, and what keeps it from being published', async () => {
    const f = await world();
    await make(f, flow(f.sales, 'twin', { exclude: [], label: 'Twin' }), 'alice').catch(() => undefined);
    await make(f, refunds(f.sales));
    const first = await compared(f, 'refunds');
    expect(first).toMatchObject({ draft: { version: 1, label: 'Refunds' }, problems: [] });
    expect(first).not.toHaveProperty('published');
    expect(first).not.toHaveProperty('changes');
    // A ratio over a draft waits for that one.
    await make(f, rate());
    const ratio = await compared(f, 'refund_rate');
    expect(ratio.problems.map(({ code }) => code)).toEqual(['part_draft']);
    expect(await problems(publish(f, ratio.of, 'refund_rate'))).toEqual(['$.numerator part_draft']);
    await publish(f, first.of, 'refunds');
    // What kept it is part of what they saw.
    await expect(publish(f, ratio.of, 'refund_rate')).rejects.toMatchObject(CONFLICT);
    expect((await publish(f, (await compared(f, 'refund_rate')).of, 'refund_rate')).metric.status).toBe('published');
});

it.each<[string, (f: MetricsWorld) => Promise<unknown>]>([
    ['the draft was saved again', (f) => save(f, without(f, 'south'))],
    ['the draft has other words', (f) => save(f, without(f, 'north', { meaning: 'Other words.' }))],
    [
        'its column is in whole dollars now',
        (f) => f.declare(f.sales, 'amount_cents', { kind: 'currency', settings: { currency: 'USD' } }, 1),
    ],
    [
        'what is published has other words',
        async (f) => {
            const definition = flow(f.sales, 'gross_sales', { exclude: [], label: 'Sales' });
            const { revision } = (await f.repo.get('gross_sales'))!;
            await f.service.save('alice', 'gross_sales', { version: 1, baseRevision: revision, definition });
        },
    ],
    [
        'another metric counts the same by now',
        async (f) => {
            await f.share(f.sales);
            await f.service.create('bob', { definition: { ...without(f, 'north'), metric: 'bobs' } });
            await f.service.publish('bob', 'bobs', { version: 1, baseRevision: 1 });
        },
    ],
])('publishes nothing once %s', async (_, change) => {
    const f = await world();
    const { of } = await compared(f);
    await change(f);
    const before = await f.repo.get('gross_sales');
    await expect(publish(f, of)).rejects.toMatchObject(CONFLICT);
    expect(await f.repo.get('gross_sales')).toEqual(before);
    expect((await compared(f)).of).not.toBe(of);
});

it('publishes nothing once a ratio’s part has other words or another owner', async () => {
    const f = await metricsWorld(cleanup);
    await published(f, flow(f.sales));
    await published(f, refunds(f.sales));
    await make(f, rate());
    const first = await compared(f, 'refund_rate');
    await save(f, { ...refunds(f.sales), label: 'Money back' });
    await expect(publish(f, first.of, 'refund_rate')).rejects.toMatchObject(CONFLICT);
    const second = await compared(f, 'refund_rate');
    f.db.prepare(`UPDATE metrics SET ownerUserId = 'bob' WHERE name = 'refunds'`).run();
    await expect(publish(f, second.of, 'refund_rate')).rejects.toMatchObject(CONFLICT);
    expect((await compared(f, 'refund_rate')).of).not.toBe(second.of);
});

it('publishes nothing that changed while Erden checked it, and says so instead of Erden’s reasons', async () => {
    const f = await world();
    const { of } = await compared(f);
    f.erden.during = async () => {
        delete f.erden.during;
        await f.declare(f.sales, 'amount_cents', { kind: 'currency', settings: { currency: 'USD' } }, 1);
    };
    await expect(publish(f, of)).rejects.toMatchObject(CONFLICT);
    f.erden.metrics = async () => {
        await save(f, without(f, 'south'));
        return { status: 'failed', problems: [{ path: '$', message: 'Not this one.', code: 'check_failed' }] };
    };
    const { of: next } = await compared(f);
    await expect(publish(f, next)).rejects.toMatchObject(CONFLICT);
    // Refused for what they did compare, they get the reasons.
    f.erden.metrics = async () => ({
        ...{ status: 'failed', problems: [{ path: '$', message: 'Not this one.', code: 'check_failed' }] },
    });
    expect(await problems(publish(f, (await compared(f)).of))).toEqual(['$ check_failed']);
    expect((await f.repo.get('gross_sales'))!.versions.map(({ publishedAt }) => publishedAt !== null)).toEqual([
        false,
        true,
    ]);
});

it('compares an archived metric’s draft, which is published only once that is restored', async () => {
    const f = await world();
    await f.service.archive('alice', 'gross_sales', { baseRevision: 3 });
    const { of, problems: none, draft } = await compared(f);
    expect([none, draft.figure]).toEqual([[], { value: 500 }]);
    await expect(publish(f, of)).rejects.toMatchObject({ code: 'metrics.archived' });
    await f.service.archive('alice', 'gross_sales', { baseRevision: 4 }, false);
    await expect(publish(f, of)).rejects.toMatchObject(CONFLICT);
});

/** Bob is an admin and Alice has left, so what was hers is his to take over. */
const leaves = (f: MetricsWorld) => {
    f.admins.add('bob');
    f.left.add('alice');
};
/** All that Bob is answered of a metric's draft: its comparison, if any, or why not. */
const told = async (f: MetricsWorld, name: string) =>
    JSON.stringify(
        await f.service.compareDraft('bob', name).catch((error: { code?: string }) => ({ refused: error.code })),
    );

it('says nothing of a part someone else made since under the name of the one a draft divides', async () => {
    const f = await metricsWorld(cleanup);
    await published(f, flow(f.sales));
    await published(f, refunds(f.sales));
    await published(f, rate());
    await save(f, { ...refunds(f.sales), exclude: [] });
    const second = { ...rate(), numerator: { metric: 'refunds', version: 2 } };
    await save(f, second);
    expect((await compared(f, 'refund_rate')).changes).toMatchObject([{ what: 'part', to: { version: 2 } }]);
    // That draft is gone, and the metric is Bob's, who drafts a version 2 of his own.
    const { revision } = (await f.repo.get('refunds'))!;
    await f.service.discard('alice', 'refunds', { version: 2, baseRevision: revision });
    f.db.prepare(`UPDATE metrics SET ownerUserId = 'bob' WHERE name = 'refunds'`).run();
    const his = { ...refunds(f.sales), exclude: [], label: 'Bob’s secret' };
    const now = (await f.repo.get('refunds'))!;
    await f.service.save('bob', 'refunds', { version: 1, baseRevision: now.revision, definition: his });
    const comparison = await compared(f, 'refund_rate');
    expect(JSON.stringify(comparison)).not.toContain('secret');
    expect(comparison.changes).toEqual([]);
    expect(comparison.draft).not.toHaveProperty('figure');
});

it('tells who took a metric over nothing of a draft they never could read', async () => {
    const secret = { label: 'Severance pay', meaning: 'Paid to who leaves.' };
    // Its data was deleted before they took it over, and it is archived.
    const f = await world();
    f.admins.add('bob');
    await save(f, without(f, 'north', secret));
    f.data.deleteDataset('alice', f.sales);
    const { id } = (await f.service.openGone('bob', 'gross_sales'))!.dataGone;
    await f.service.takeOver('bob', 'gross_sales', { id: id! });
    expect(await told(f, 'gross_sales')).not.toMatch(/Severance|Paid to/);
    const { revision } = (await f.repo.get('gross_sales'))!;
    await f.service.archive('bob', 'gross_sales', { baseRevision: revision });
    expect(await told(f, 'gross_sales')).not.toMatch(/Severance|Paid to/);
    // Or the draft alone is over data they don't read, then or once that is deleted.
    const g = await world();
    await save(g, flow(g.ledger, 'gross_sales', secret));
    leaves(g);
    await g.service.takeOver('bob', 'gross_sales');
    expect(await told(g, 'gross_sales')).toBe('{"schema":1,"comparison":null}');
    g.data.deleteDataset('alice', g.ledger);
    expect(await told(g, 'gross_sales')).toBe('{"schema":1,"comparison":null}');
});

it('never takes an older version for the one that is published', async () => {
    const f = await metricsWorld(cleanup);
    await published(f, flow(f.sales));
    await save(f, flow(f.ledger, 'gross_sales', { label: 'From the ledger' }));
    const { revision } = (await f.repo.get('gross_sales'))!;
    await f.service.publish('alice', 'gross_sales', { version: 2, baseRevision: revision });
    await save(f, without(f, 'north'));
    // Alice's data is Bob's to read but for the ledger, which version 2 counts.
    f.db.prepare(`UPDATE metrics SET ownerUserId = 'bob' WHERE name = 'gross_sales'`).run();
    const { comparison } = await f.service.compareDraft('bob', 'gross_sales');
    expect(comparison).toMatchObject({ draft: { version: 3 } });
    expect(comparison).not.toHaveProperty('published');
    expect(comparison).not.toHaveProperty('changes');
});

it('refuses who isn’t its owner the same with a comparison as without', async () => {
    const f = await world();
    const pin = { version: 2, baseRevision: 3 };
    for (const of of [{}, { of: 'x' }]) {
        await expect(f.service.publish('bob', 'gross_sales', { ...pin, ...of })).rejects.toMatchObject(NOT_FOUND);
    }
});

it('names the dashboards that discarding the draft would leave without it, also through a ratio', async () => {
    const f = await metricsWorld(cleanup);
    await published(f, flow(f.sales));
    await make(f, refunds(f.sales));
    await make(f, rate());
    const idOf = async (name: string) => (await f.repo.get(name))!.versions[0]!.id!;
    const [draft, ratio] = [await idOf('refunds'), await idOf('refund_rate')];
    // What is on a dashboard is told by the ids of the versions there: here only the ratio.
    f.draftDashboards.of = async (_reader, ids) => (ids.includes(ratio) ? [{ id: 'd1', title: 'Refunds' }] : []);
    const { losesDashboards, revision } = await compared(f, 'refunds');
    expect(draft).not.toBe(ratio);
    expect(losesDashboards).toEqual([{ id: 'd1', title: 'Refunds' }]);
    const { dashboards } = await f.service.discard('alice', 'refunds', { version: 1, baseRevision: revision });
    expect(dashboards).toEqual(losesDashboards);
});

it('tells the owner alone of a published version whose data they can’t read', async () => {
    const f = await metricsWorld(cleanup);
    await published(f, flow(f.sales));
    expect((await f.service.read('alice', 'gross_sales')).metric).not.toHaveProperty('unseenVersion');
    await save(f, flow(f.ledger, 'gross_sales'));
    const { revision } = (await f.repo.get('gross_sales'))!;
    await f.service.publish('alice', 'gross_sales', { version: 2, baseRevision: revision });
    // Bob reads the sales, but not the ledger that version 2 counts.
    expect((await f.service.read('bob', 'gross_sales')).metric).not.toHaveProperty('unseenVersion');
    f.db.prepare(`UPDATE metrics SET ownerUserId = 'bob' WHERE name = 'gross_sales'`).run();
    expect((await f.service.read('bob', 'gross_sales')).metric).toMatchObject({ version: 1, unseenVersion: 2 });
});

it('says what one version says otherwise than any older one, to who reads both', async () => {
    const f = await metricsWorld(cleanup);
    await f.share(f.sales);
    const release = async (definition: Record<string, unknown>) => {
        await save(f, definition);
        const { revision, versions } = (await f.repo.get('gross_sales'))!;
        await f.service.publish('alice', 'gross_sales', { version: versions[0]!.version, baseRevision: revision });
    };
    await published(f, flow(f.sales, 'gross_sales', { exclude: [] }));
    await release(without(f, 'north'));
    await release(without(f, 'south'));
    const said = (from: number, to: number, who = 'bob') => f.service.compareVersions(who, 'gross_sales', { from, to });
    expect(await said(1, 2)).toEqual({
        ...{ schema: 1, from: 1, to: 2 },
        changes: [{ what: 'leaves_out', added: ['north'], removed: [], changed: [] }],
    });
    expect((await said(2, 3)).changes).toEqual([
        { what: 'leaves_out', added: ['south'], removed: ['north'], changed: [] },
    ]);
    expect((await said(1, 3)).changes).toEqual([{ what: 'leaves_out', added: ['south'], removed: [], changed: [] }]);
    // A draft is a version to its owner alone.
    await save(f, without(f, 'west'));
    expect((await said(3, 4, 'alice')).changes).toHaveLength(1);
    await expect(said(3, 4)).rejects.toMatchObject(NOT_FOUND);
    await expect(said(3, 5, 'alice')).rejects.toMatchObject(NOT_FOUND);
    await f.share(f.sales, false);
    await expect(said(1, 2)).rejects.toMatchObject(NOT_FOUND);
});

it('says nothing of a version whose data the person can’t read: that there is one only to its owner', async () => {
    const f = await metricsWorld(cleanup);
    await published(f, flow(f.sales));
    await save(f, flow(f.ledger, 'gross_sales', { label: 'From the ledger' }));
    const { revision } = (await f.repo.get('gross_sales'))!;
    await f.service.publish('alice', 'gross_sales', { version: 2, baseRevision: revision });
    const asked = { from: 1, to: 2 };
    expect((await f.service.compareVersions('alice', 'gross_sales', asked)).changes).not.toEqual([]);
    // Bob reads the sales, but not the ledger.
    await expect(f.service.compareVersions('bob', 'gross_sales', asked)).rejects.toMatchObject(NOT_FOUND);
    f.db.prepare(`UPDATE metrics SET ownerUserId = 'bob' WHERE name = 'gross_sales'`).run();
    await expect(f.service.compareVersions('bob', 'gross_sales', asked)).rejects.toMatchObject(NOT_FOUND);
    // On a dashboard he opens, it is among its versions, as his: then why nothing is told is.
    f.onBobsDashboard.push({ metric: 'gross_sales', version: 2 });
    expect(await f.service.compareVersions('bob', 'gross_sales', asked)).toEqual({ schema: 1, ...asked, hidden: 2 });
});

it('compares no version whose data was deleted, and says which one it is only to its owner, from a dashboard', async () => {
    const f = await metricsWorld(cleanup);
    await published(f, flow(f.sales));
    for (const exclude of [flow(f.ledger).exclude, []]) {
        await save(f, flow(f.ledger, 'gross_sales', { exclude }));
        const { revision, versions } = (await f.repo.get('gross_sales'))!;
        await f.service.publish('alice', 'gross_sales', { version: versions[0]!.version, baseRevision: revision });
    }
    f.db.prepare(`UPDATE metrics SET ownerUserId = 'bob' WHERE name = 'gross_sales'`).run();
    await f.share(f.ledger);
    f.data.deleteDataset('alice', f.sales);
    const said = (from: number, to: number) => f.service.compareVersions('bob', 'gross_sales', { from, to });
    expect((await said(2, 3)).changes).toEqual([expect.objectContaining({ what: 'leaves_out' })]);
    f.onBobsDashboard.push({ metric: 'gross_sales', version: 1 });
    expect(await said(1, 3)).toEqual({ schema: 1, from: 1, to: 3, hidden: 1 });
    await expect(f.service.compareVersions('alice', 'gross_sales', { from: 1, to: 3 })).rejects.toMatchObject(
        NOT_FOUND,
    );
    // Whatever is hidden of the one, the other has to be there, and be his to know of.
    await expect(said(1, 999)).rejects.toMatchObject(NOT_FOUND);
    // The newest one's data too: nothing is told of what it counted either.
    f.data.deleteDataset('alice', f.ledger);
    await expect(said(1, 3)).rejects.toMatchObject(NOT_FOUND);
    await expect(said(2, 3)).rejects.toMatchObject(NOT_FOUND);
});

it('names a ratio’s parts at the versions each version divides', async () => {
    const f = await metricsWorld(cleanup);
    await published(f, flow(f.sales));
    await published(f, refunds(f.sales));
    await published(f, rate());
    await save(f, { ...refunds(f.sales), exclude: [] });
    const { revision } = (await f.repo.get('refunds'))!;
    await f.service.publish('alice', 'refunds', { version: 2, baseRevision: revision });
    await save(f, { ...rate(), numerator: { metric: 'refunds', version: 2 } });
    const { changes } = await f.service.compareVersions('alice', 'refund_rate', { from: 1, to: 2 });
    expect(changes).toEqual([
        {
            ...{ what: 'part', place: 0 },
            from: { metric: 'refunds', label: expect.any(String), version: 1 },
            to: { metric: 'refunds', label: expect.any(String), version: 2 },
        },
    ]);
});
