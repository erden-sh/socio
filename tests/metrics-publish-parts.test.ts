/**
 * A ratio published over the newer versions of its parts its owner compared, in
 * one step: exactly those, or nothing at all.
 */
import { afterEach, expect, it } from 'vitest';

import type { PublishPartsBody } from '@socio/shared/metrics/api';

import {
    flowMetric as flow,
    metricsWorld,
    problems,
    published,
    ratioMetric as rate,
    refundsMetric as refunds,
    type MetricsWorld,
} from './helpers/metrics-world.js';
import { fixedDay } from './support/fixed-day.js';

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
    for (const fn of cleanup.splice(0).reverse()) {
        await fn();
    }
});

const leaving = (value: string) => ({ exclude: [{ label: value, when: { field: 'region', op: 'is', value } }] });
/** The next version of a metric of Alice's, published. */
async function next(f: MetricsWorld, definition: Record<string, unknown>) {
    const name = String(definition.metric);
    const { revision, versions } = (await f.repo.get(name))!;
    const { version } = versions[0]!;
    await f.service.save('alice', name, { version, baseRevision: revision, definition });
    await f.service.publish('alice', name, { version: version + 1, baseRevision: revision + 1 });
}
/** Refund rate, over version 1 of both its parts, which both have a version 2. */
async function world() {
    fixedDay();
    const f = await metricsWorld(cleanup);
    await published(f, flow(f.sales));
    await published(f, refunds(f.sales));
    await published(f, rate());
    await next(f, flow(f.sales, 'gross_sales', leaving('north')));
    await next(f, { ...refunds(f.sales), ...leaving('north') });
    return f;
}
/** Published by the comparison `of`, or by the one there is now. */
const publish = async (f: MetricsWorld, take: PublishPartsBody['take'], of?: string) =>
    f.service.publishParts('alice', 'refund_rate', { of: of ?? (await compared(f)), take });
const compared = async (f: MetricsWorld) => (await f.service.compareParts('alice', 'refund_rate')).comparison!.of;
const ratio = async (f: MetricsWorld) => (await f.repo.get('refund_rate'))!;
const CONFLICT = { status: 409, code: 'metrics.conflict' };

it('publishes the next version over the parts taken, and leaves the other as it was', async () => {
    const f = await world();
    await f.service.keepParts('alice', 'refund_rate', { keep: { refunds: 2 } });
    const { metric, versions } = await publish(f, { gross_sales: 2 });
    expect(metric).toMatchObject({
        ...{ version: 2, status: 'published', label: 'Refund rate', unit: { unit: 'percent' } },
        ratioOf: [
            { metric: 'refunds', version: 1 },
            { metric: 'gross_sales', version: 2 },
        ],
        // What they chose for the other stays.
        newerParts: [{ metric: 'refunds', version: 1, newer: 2, kept: true }],
    });
    expect(versions.map(({ version, status, publishedBy }) => [version, status, publishedBy])).toEqual([
        [2, 'published', 'alice'],
        [1, 'published', 'alice'],
    ]);
    // Saved over the versions themselves, as any ratio is.
    const [now] = (await ratio(f)).versions;
    const idOf = async (name: string, version: number) =>
        (await f.repo.get(name))!.versions.find((one) => one.version === version)!.id;
    expect(now!.parts).toEqual({ numerator: await idOf('refunds', 1), denominator: await idOf('gross_sales', 2) });
    expect((await publish(f, { refunds: 2 })).metric).not.toHaveProperty('newerParts');
});

it('publishes nothing that wasn’t compared', async () => {
    const f = await world();
    const before = await ratio(f);
    // Not that version of the part, nor a part.
    const others: PublishPartsBody['take'][] = [{ gross_sales: 1 }, { gross_sales: 3 }, { gross_sales: 2, tax: 1 }];
    for (const take of others) {
        await expect(publish(f, take)).rejects.toMatchObject(CONFLICT);
    }
    // By a comparison that isn't so any more, though the part taken is as it was (tests/metrics-compare-parts.test.ts has each case).
    const of = await compared(f);
    await next(f, { ...refunds(f.sales), ...leaving('south') });
    await expect(publish(f, { gross_sales: 2 }, of)).rejects.toMatchObject(CONFLICT);
    expect(await ratio(f)).toEqual(before);
});

it('makes no version beside a draft there is, nor one that can’t be published', async () => {
    const f = await world();
    const taxes = flow(f.sales, 'gross_sales').measures.map((one) => ({ ...one, field: 'tax_cents' }));
    await next(f, flow(f.sales, 'gross_sales', { measures: taxes }));
    expect(await problems(publish(f, { gross_sales: 3 }))).toEqual(['$.denominator ratio_currencies']);
    expect((await ratio(f)).versions).toHaveLength(1);
    const { revision } = await ratio(f);
    await f.service.save('alice', 'refund_rate', { version: 1, baseRevision: revision, definition: rate(2) });
    const before = await ratio(f);
    await expect(publish(f, { refunds: 2 })).rejects.toMatchObject({
        ...{ status: 409, code: 'metrics.draft_exists', extra: { params: { version: 2 } } },
    });
    expect(await ratio(f)).toEqual(before);
});

it.each([
    ['a still newer version of the part', (f: MetricsWorld) => next(f, flow(f.sales, 'gross_sales', leaving('south')))],
    [
        'other words of the ratio',
        async (f: MetricsWorld) => {
            const { revision } = await ratio(f);
            const definition = rate(1, { label: 'Money back' });
            await f.service.save('alice', 'refund_rate', { version: 1, baseRevision: revision, definition });
        },
    ],
    [
        'the part put out of use',
        async (f: MetricsWorld) => {
            const { revision } = (await f.repo.get('gross_sales'))!;
            await f.service.archive('alice', 'gross_sales', { baseRevision: revision });
        },
    ],
    ['another owner of a part', (f: MetricsWorld) => f.repo.handOver('refunds', 'alice', 'bob', 3)],
])('publishes nothing when there is %s while it is checked', async (_what, act) => {
    const f = await world();
    let after: unknown;
    f.erden.during = async () => {
        // Once: a part published meanwhile is checked too.
        delete f.erden.during;
        await act(f);
        after = await ratio(f);
    };
    await expect(publish(f, { gross_sales: 2 })).rejects.toMatchObject(CONFLICT);
    expect(await ratio(f)).toEqual(after);
});

it('saves nothing that Erden’s check refuses', async () => {
    const f = await world();
    const before = await ratio(f);
    let asked: unknown;
    f.erden.metrics = async (drafts, parts) => {
        asked = [
            drafts.map(({ version }) => version),
            parts.map(({ definition, version }) => [definition.metric, version]),
        ];
        return {
            status: 'failed',
            problems: [{ path: '$', message: 'No.', code: 'check_failed', metric: 'refund_rate' }],
        };
    };
    expect(await problems(publish(f, { gross_sales: 2 }))).toEqual(['$ check_failed']);
    expect(asked).toEqual([
        [2],
        [
            ['refunds', 1],
            ['gross_sales', 2],
        ],
    ]);
    expect(await ratio(f)).toEqual(before);
});

it('says that what was compared changed, and not why Erden refused it, once both are so', async () => {
    const f = await world();
    f.erden.metrics = async () => {
        delete f.erden.metrics;
        await next(f, flow(f.sales, 'gross_sales', leaving('south')));
        return {
            status: 'failed',
            problems: [{ path: '$', message: 'No.', code: 'check_failed', metric: 'refund_rate' }],
        };
    };
    await expect(publish(f, { gross_sales: 2 })).rejects.toMatchObject(CONFLICT);
    // Busy says nothing of them: the same request may pass in a moment.
    f.erden.metrics = async () => ({ status: 'busy' }) as never;
    await expect(publish(f, { gross_sales: 3 })).rejects.toMatchObject({ code: 'metrics.check_again' });
    expect((await ratio(f)).versions).toHaveLength(1);
});
