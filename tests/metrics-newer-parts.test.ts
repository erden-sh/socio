/**
 * A ratio is saved over fixed versions of its parts. When one of them is
 * published anew, the ratio's owner is told, and nobody else: of the newest
 * version whose data they read, until they choose to stay with what they have.
 */
import { afterEach, expect, it } from 'vitest';

import { sqliteData } from '@socio/data/open';

import { SqliteDashboards } from '../src/server/dashboards/infra/sqlite/dashboards.js';
import { Dashboards } from '../src/server/dashboards/service.js';
import type { DataReader } from '../src/server/dataspace/contract.js';
import { metricReads } from '../src/server/metrics/agent-read.js';
import { metricOwnership } from '../src/server/metrics/infra/sqlite/ownership.js';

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

/** Refund rate, over version 1 of refunds and of gross sales, all published. */
async function world(owner = 'alice') {
    const f = await metricsWorld(cleanup);
    await published(f, flow(f.sales));
    await published(f, refunds(f.sales));
    await stored(f, rate(), owner);
    await publishAsIs(f, 'refund_rate');
    return f;
}
const leaving = (value: string) => ({ exclude: [{ label: value, when: { field: 'region', op: 'is', value } }] });
/** The next version of a metric of Alice's, published. */
async function next(f: MetricsWorld, definition: Record<string, unknown>) {
    const name = String(definition.metric);
    const { revision, versions } = (await f.repo.get(name))!;
    const { version } = versions[0]!;
    await f.service.save('alice', name, { version, baseRevision: revision, definition });
    await f.service.publish('alice', name, { version: version + 1, baseRevision: revision + 1 });
}
const archive = async (f: MetricsWorld, name: string, archived: boolean) => {
    const { revision } = (await f.repo.get(name))!;
    await f.service.archive('alice', name, { baseRevision: revision }, archived);
};
const told = async (f: MetricsWorld, who: string | DataReader) =>
    (await f.service.read(who, 'refund_rate')).metric.newerParts;
const keep = async (f: MetricsWorld, versions: Record<string, number | null>, who = 'alice') =>
    (await f.service.keepParts(who, 'refund_rate', { keep: versions })).newerParts;
const sales = (newer: number, more = {}) => ({
    ...{ metric: 'gross_sales', version: 1, label: 'Gross sales', newer },
    ...more,
});

it('tells the owner of a ratio alone, where it is read and where it is listed', async () => {
    const f = await world();
    expect(await told(f, 'alice')).toBeUndefined();
    await next(f, flow(f.sales, 'gross_sales', { ...leaving('north'), label: 'All sales' }));
    expect(await told(f, 'alice')).toEqual([sales(2, { label: 'All sales' })]);
    // Bob reads the ratio and both parts, and it isn't theirs.
    expect((await f.service.read('bob', 'refund_rate')).metric.version).toBe(1);
    expect(await told(f, 'bob')).toBeUndefined();
    for (const query of [{}, { pick: 'published' as const }]) {
        const listed = async (who: string) =>
            (await f.service.list(who, query)).metrics.flatMap(({ metric, newerParts }) =>
                newerParts ? [[metric, newerParts]] : [],
            );
        expect(await listed('alice')).toEqual([['refund_rate', [sales(2, { label: 'All sales' })]]]);
        expect(await listed('bob')).toEqual([]);
    }
    await next(f, { ...refunds(f.sales), ...leaving('north') });
    expect((await told(f, 'alice'))!.map(({ metric }) => metric)).toEqual(['refunds', 'gross_sales']);
});

it('tells of the newest version whose data its owner reads, and nothing when they read none', async () => {
    const f = await world('bob');
    await next(f, flow(f.ledger, 'gross_sales'));
    expect(await told(f, 'bob')).toBeUndefined();
    await next(f, flow(f.sales, 'gross_sales', leaving('north')));
    await next(f, flow(f.ledger, 'gross_sales', leaving('north')));
    expect(await told(f, 'bob')).toEqual([sales(3)]);
    // Nor does Bob keep one away that they can't read.
    expect(await keep(f, { gross_sales: 4 }, 'bob')).toEqual([sales(3)]);
    expect(await f.repo.keptParts('bob')).toEqual([]);
});

it('says nothing of an archived part, of an archived ratio, nor of a ratio never published', async () => {
    const f = await world();
    await stored(f, { ...rate(), metric: 'draft_rate' });
    await next(f, flow(f.sales, 'gross_sales', leaving('north')));
    expect((await f.service.read('alice', 'draft_rate')).metric.newerParts).toBeUndefined();
    for (const name of ['gross_sales', 'refund_rate']) {
        await archive(f, name, true);
        expect(await told(f, 'alice'), name).toBeUndefined();
        await archive(f, name, false);
        expect(await told(f, 'alice'), name).toEqual([sales(2)]);
    }
});

it('stays quiet about a version its owner keeps away, until a newer one or until they take that back', async () => {
    const f = await world();
    const before = await f.repo.get('refund_rate');
    await next(f, flow(f.sales, 'gross_sales', leaving('north')));
    // One not published yet, or a metric that is no part of it, changes nothing.
    expect(await keep(f, { gross_sales: 3, tax: 1 })).toEqual([sales(2)]);
    expect(await keep(f, { gross_sales: 2 })).toEqual([sales(2, { kept: true })]);
    expect(await told(f, 'alice')).toEqual([sales(2, { kept: true })]);
    expect(await keep(f, { gross_sales: null })).toEqual([sales(2)]);
    await keep(f, { gross_sales: 2 });
    await next(f, flow(f.sales, 'gross_sales', leaving('south')));
    expect(await told(f, 'alice')).toEqual([sales(3)]);
    await keep(f, { gross_sales: 3 });
    // A request for the older one that comes late.
    expect(await keep(f, { gross_sales: 2 })).toEqual([sales(3, { kept: true })]);
    // The ratio itself is as it was: nobody's change of it conflicts.
    expect(await f.repo.get('refund_rate')).toEqual(before);

    // A new version of the ratio with the other part newer asks about this one no more than before.
    await next(f, { ...refunds(f.sales), ...leaving('north') });
    await next(f, rate(2));
    expect(await told(f, 'alice')).toEqual([sales(3, { kept: true })]);
});

it('takes a "Keep" back also while nothing is told of that part', async () => {
    const f = await world();
    await next(f, flow(f.sales, 'gross_sales', leaving('north')));
    await keep(f, { gross_sales: 2 });
    await archive(f, 'refund_rate', true);
    expect(await keep(f, { gross_sales: null })).toEqual([]);
    await archive(f, 'refund_rate', false);
    expect(await told(f, 'alice')).toEqual([sales(2)]);
});

it('tells of the version before one that became a ratio, which no ratio can take', async () => {
    const f = await world();
    await next(f, flow(f.sales, 'gross_sales', leaving('north')));
    await published(f, flow(f.sales, 'orders', leaving('south')));
    const parts = { numerator: { metric: 'orders', version: 1 }, denominator: { metric: 'refunds', version: 1 } };
    await next(f, { ...rate(), ...parts, metric: 'gross_sales', label: 'Gross sales' });
    expect((await f.repo.get('gross_sales'))!.versions[0]).toMatchObject({ version: 3, publishedBy: 'alice' });
    expect(await told(f, 'alice')).toEqual([sales(2)]);
});

it('is kept by its owner alone, and whoever owns the ratio next is told anew', async () => {
    const f = await world();
    await next(f, flow(f.sales, 'gross_sales', leaving('north')));
    await expect(keep(f, { gross_sales: 2 }, 'bob')).rejects.toMatchObject({
        ...{ status: 403, code: 'metrics.forbidden' },
    });
    await expect(f.service.keepParts('bob', 'no_such', { keep: {} })).rejects.toMatchObject(NOT_FOUND);
    await keep(f, { gross_sales: 2 });
    metricOwnership(f.db).transfer({ from: 'alice', to: 'bob' } as never);
    expect(await told(f, 'bob')).toEqual([sales(2)]);
    expect(await told(f, 'alice')).toBeUndefined();
    await expect(keep(f, { gross_sales: null })).rejects.toMatchObject({ status: 403 });
});

it('lets a socio say so, as far as it reads the data itself, and leaves publishing to the person', async () => {
    const f = await world();
    const read = async () =>
        (await metricReads(f.service).read(f.socio, { metric: 'refund_rate' })) as {
            newerParts?: unknown;
            newerPartsNote?: string;
        };
    expect(await read()).not.toHaveProperty('newerPartsNote');
    await next(f, flow(f.sales, 'gross_sales', leaving('north')));
    // Of the ledger, which Alice reads and her socio doesn't.
    await next(f, flow(f.ledger, 'gross_sales', leaving('north')));
    expect(await told(f, 'alice')).toEqual([sales(3)]);
    const said = await read();
    expect(said.newerParts).toEqual([sales(2)]);
    expect(said.newerPartsNote).toContain('only they can publish it');
    await keep(f, { gross_sales: 3 });
    expect(await read()).not.toHaveProperty('newerParts');
});

it('tells the owner on every dashboard that shows the ratio, also one they can only see', async () => {
    const f = await world();
    let editable = true;
    const dashboards = new Dashboards({
        repo: new SqliteDashboards(sqliteData(f.db)),
        spaces: {
            ...{ spaces: () => [{ id: 's1' }], readsSpace: () => true },
            editsSpace: (userId: string) => editable || userId === 'bob',
        } as never,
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
    const definition = {
        ...{ schema: 1, title: 'Acme', sources: {}, metrics: { refund_rate: { version: 1 } } },
        layout: { rows: [{ blocks: ['b'] }] },
        blocks: {
            b: {
                ...{ type: 'tiles', title: 'B', tiles: [{ measure: 'refund_rate' }] },
                query: { metric: 'refund_rate', window: { between: ['2025-11-01', '2025-11-30'] } },
            },
        },
    };
    const { id } = (await dashboards.create('bob', { definition } as never)).dashboard;
    f.db.prepare("UPDATE dashboards SET status = 'published', spaceId = 's1' WHERE id = ?").run(id);
    const info = async (who: string) => {
        const { answer } = await dashboards.read(who, id);
        const { canEdit, metrics } = await dashboards.shown(who, answer.dashboard, false);
        const { newer, newerParts } = metrics!.names.refund_rate as { newer?: unknown; newerParts?: unknown };
        return { canEdit, newer, newerParts };
    };
    await next(f, flow(f.sales, 'gross_sales', leaving('north')));
    expect(await info('alice')).toEqual({ canEdit: true, newer: undefined, newerParts: [sales(2)] });
    // Also where the dashboard's version wasn't a ratio yet: it is the newest one that is asked about.
    await published(f, flow(f.sales, 'share', leaving('south')));
    await next(f, {
        ...rate(),
        metric: 'share',
        numerator: { metric: 'gross_sales', version: 1 },
        denominator: { metric: 'refunds', version: 1 },
    });
    expect((await f.service.read('alice', 'share', 1)).metric).toMatchObject({ kind: 'flow', newerParts: [sales(2)] });
    const older = { ...definition, metrics: { share: { version: 1 } } };
    const query = { ...definition.blocks.b.query, metric: 'share' };
    const blocks = { b: { ...definition.blocks.b, query, tiles: [{ measure: 'share' }] } };
    const made = (await dashboards.create('alice', { definition: { ...older, blocks } } as never)).dashboard;
    const { metrics } = await dashboards.shown('alice', made, false);
    expect(metrics!.names.share).toMatchObject({ version: 1, newerParts: [sales(2)] });
    editable = false;
    expect(await info('alice')).toEqual({ canEdit: false, newer: undefined, newerParts: [sales(2)] });
    expect(await info('bob')).toEqual({ canEdit: true, newer: undefined, newerParts: undefined });
    await keep(f, { gross_sales: 2 });
    expect((await info('alice')).newerParts).toEqual([sales(2, { kept: true })]);

    // Once a version over the newer part is out, the ratio needs nothing: the dashboard has its own newer version.
    await next(f, rate(1, { denominator: { metric: 'gross_sales', version: 2 } }));
    expect(await info('alice')).toEqual({ canEdit: false, newer: undefined, newerParts: undefined });
    expect(await info('bob')).toEqual({ canEdit: true, newer: { version: 2 }, newerParts: undefined });
});

it('says which of them the owner’s draft has already, and tells the others as before', async () => {
    const f = await world();
    await next(f, flow(f.sales, 'gross_sales', leaving('north')));
    await next(f, { ...refunds(f.sales), ...leaving('north') });
    /** Alice's draft of the ratio, over these versions of its parts. */
    const draft = async (refundsAt: number, salesAt: number) => {
        const { revision: baseRevision, versions } = (await f.repo.get('refund_rate'))!;
        const definition = {
            ...rate(),
            numerator: { metric: 'refunds', version: refundsAt },
            denominator: { metric: 'gross_sales', version: salesAt },
        };
        await f.service.save('alice', 'refund_rate', { version: versions[0]!.version, baseRevision, definition });
    };
    const drafted = async () => (await told(f, 'alice'))!.map((part) => [part.metric, part.newer, !!part.drafted]);
    await draft(2, 1);
    expect(await drafted()).toEqual([
        ['refunds', 2, true],
        ['gross_sales', 2, false],
    ]);
    await draft(2, 2);
    expect((await drafted()).map(([, , is]) => is)).toEqual([true, true]);
    // One after the draft's is news again.
    await next(f, flow(f.sales, 'gross_sales', leaving('south')));
    expect(await drafted()).toEqual([
        ['refunds', 2, true],
        ['gross_sales', 3, false],
    ]);
});
