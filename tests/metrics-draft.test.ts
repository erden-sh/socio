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
