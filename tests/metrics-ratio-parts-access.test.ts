/**
 * What a ratio divides is how it is worked out, and may be metrics someone never
 * sees otherwise. Who can't read all of its data gets its own name and meaning,
 * its owner and its version, and nothing of either part, wherever a ratio is told of.
 */
import { afterEach, expect, it } from 'vitest';

import { sqliteData } from '@socio/data/open';

import { SqliteDashboards } from '../src/server/dashboards/infra/sqlite/dashboards.js';
import { Dashboards } from '../src/server/dashboards/service.js';
import { metricReads } from '../src/server/metrics/agent-read.js';

import {
    flowMetric,
    make,
    metricsWorld,
    published,
    publishMetric,
    ratioMetric,
    refundsMetric,
} from './helpers/metrics-world.js';

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
    for (const fn of cleanup.splice(0).reverse()) {
        await fn();
    }
});

const OWN = { version: 1, label: 'Quality', meaning: 'Lower is better.', ownerUserId: 'alice' };
const row = (id: string, kind: string, amount_cents: number) => ({
    ...{ id, kind, amount_cents, paid_on: '2025-11-02T00:00:00Z', region: 'north', is_test: false },
});

/** Alice's ratio of refunds, in her ledger, over sales, which Bob may read or not. */
async function world(sharedSales: boolean) {
    const f = await metricsWorld(cleanup, [row('p1', 'charge', 1_000), row('p2', 'refund', 100)]);
    await published(f, flowMetric(f.sales, 'top_secret', { label: 'Launch budget' }));
    await published(f, { ...refundsMetric(f.ledger), label: 'Write-offs' });
    await make(
        f,
        ratioMetric(1, { label: OWN.label, meaning: OWN.meaning, denominator: { metric: 'top_secret', version: 1 } }),
    );
    await publishMetric(f, 'refund_rate', 1, 1);
    await f.share(f.sales, sharedSales);
    f.onBobsDashboard.push({ metric: 'refund_rate', version: 1 });
    const dashboards = new Dashboards({
        repo: new SqliteDashboards(sqliteData(f.db)),
        spaces: { spaces: () => [{ id: 's1' }], readsSpace: () => true, editsSpace: () => true } as never,
        specs: f.specs,
        metrics: {
            on: () => true,
            used: (...asked) => f.service.used(...asked),
            unrecorded: async () => [],
            newerParts: (...asked) => f.service.newerParts(...asked),
            kept: (...asked) => f.service.kept(...asked),
            publishWith: (...asked) => f.service.publishWith(...asked),
            publishProblems: (...asked) => f.service.publishProblems(...asked),
        },
        workspaceTimeZone: () => 'UTC',
    });
    const query = { metric: 'refund_rate', window: { between: ['2025-11-01', '2025-11-30'] } };
    const definition = {
        ...{ schema: 1, title: 'Acme', sources: {}, metrics: { refund_rate: { version: 1 } } },
        layout: { rows: [{ blocks: ['b'] }] },
        blocks: { b: { type: 'tiles', title: 'B', query, tiles: [{ measure: 'refund_rate' }] } },
    };
    const { id } = (await dashboards.create('alice', { definition } as never)).dashboard;
    f.db.prepare("UPDATE dashboards SET status = 'published', spaceId = 's1' WHERE id = ?").run(id);
    const asked = { block: 'b', metric: 'refund_rate' };
    /** Everything that tells `who` of the ratio, but the review, which is for who may change the dashboard. */
    const told = async (who: string) => {
        const { answer } = await dashboards.read(who, id);
        const reads = metricReads(f.service);
        const agent = { kind: 'user' as const, userId: who, agent: true as const };
        return {
            page: await dashboards.shown(who, answer.dashboard, false),
            agents: (await dashboards.written(agent, answer.dashboard)).definition,
            run: await dashboards.run(who, id, {} as never),
            explain: await dashboards.explain(who, id, asked),
            rows: await Promise.all([0, 1].map((read) => dashboards.explainRows(who, id, { ...asked, read } as never))),
            query: await Promise.all(
                [0, 1].map((read) => dashboards.explainQuery(who, id, { ...asked, read } as never)),
            ),
            metric: await f.service.open(who, 'refund_rate'),
            tool: await reads.read(agent, { metric: 'refund_rate' }),
        };
    };
    return { f, id, dashboards, told };
}

it.each([
    ['none of its data', false],
    ['one part’s data', true],
])('tells who reads %s nothing of what a ratio divides', async (_, sharedSales) => {
    const { f, told } = await world(sharedSales);
    const all = await told('bob');
    expect(all.page.metrics!.names).toEqual({ refund_rate: { ...OWN, reads: false } });
    expect(all.run.blocks).toEqual({ b: { status: 'no_access', source: 'Quality' } });
    expect(all.explain).toMatchObject({ metric: { ...OWN, metric: 'refund_rate' }, answer: { status: 'no_access' } });
    expect(all.metric).toEqual({ schema: 1, outline: { ...OWN, metric: 'refund_rate' } });
    // Not even of the part he reads: that this is one is the formula too.
    expect(JSON.stringify(all)).not.toMatch(/top_secret|Launch budget|"refunds"|Write-offs|parts/);
    // Nor in what he can list, where there is only what he reads.
    const listed = (await f.service.list({ kind: 'user', userId: 'bob' })).metrics.map(({ metric }) => metric);
    expect(listed).toEqual(sharedSales ? ['top_secret'] : []);
});

it('tells who reads both parts’ data what it divides', async () => {
    const { told } = await world(true);
    const all = await told('alice');
    expect(all.page.metrics!.names.refund_rate).toMatchObject({
        ...{ ...OWN, reads: true },
        parts: [
            { metric: 'refunds', label: 'Write-offs' },
            { metric: 'top_secret', label: 'Launch budget' },
        ],
    });
    expect(all.explain.answer).toMatchObject({
        status: 'ok',
        reads: [{ label: 'Write-offs' }, { label: 'Launch budget' }],
    });
    expect(all.metric).toMatchObject({
        metric: { ratioOf: [{ metric: 'refunds' }, { metric: 'top_secret' }] },
    });
});

it('names, to who reviews a dashboard, the parts they may read, and which of the two it is', async () => {
    const parts = async (who: string, sharedSales: boolean) => {
        const { id, dashboards } = await world(sharedSales);
        const review = await dashboards.review(who, id);
        expect(review.metrics).toMatchObject([{ ...OWN, metric: 'refund_rate' }]);
        const [ratio] = review.metrics!;
        return { ratio: ratio!, all: JSON.stringify(review) };
    };
    const both = (await parts('alice', true)).ratio.parts!;
    expect(both.map(({ metric, divides, unit }) => [metric, divides, unit?.unit])).toEqual([
        ['refunds', undefined, 'money'],
        ['top_secret', true, 'money'],
    ]);
    const one = await parts('bob', true);
    expect(one.ratio).not.toHaveProperty('unit');
    expect(one.ratio.parts).toEqual([
        expect.objectContaining({
            metric: 'top_secret',
            divides: true,
            unit: expect.objectContaining({ unit: 'money' }),
        }),
    ]);
    expect(one.all).not.toMatch(/"refunds"|Write-offs/);
    const none = await parts('bob', false);
    expect(none.ratio).not.toHaveProperty('parts');
    expect(none.all).not.toMatch(/top_secret|Launch budget|"refunds"|Write-offs/);
});
