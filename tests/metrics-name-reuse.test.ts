/**
 * A metric removed for good after its dataset was deleted, and another that takes its name: nothing
 * kept of the first, its dashboards, ratios, nightly values and "Keep" choices, comes to mean the second.
 */
import { afterEach, expect, it, vi } from 'vitest';

import { sqliteData } from '@socio/data/open';

import { SqliteDashboards } from '../src/server/dashboards/infra/sqlite/dashboards.js';
import { Dashboards } from '../src/server/dashboards/service.js';

import {
    flowMetric as flow,
    metricsWorld,
    NOT_FOUND,
    problems,
    published,
    ratioMetric as rate,
    refundsMetric as refunds,
} from './helpers/metrics-world.js';

const cleanup: Array<() => unknown> = [];
/** Who can't change the dashboard. */
const readers = new Set<string>();
afterEach(async () => {
    readers.clear();
    for (const fn of cleanup.splice(0).reverse()) {
        await fn();
    }
});

const block = {
    type: 'tiles',
    title: 'Sales',
    query: { metric: 'gross_sales', window: 'this_month' },
    tiles: [{ measure: 'gross_sales' }],
};
const board = (version = 1) => ({
    schema: 1,
    title: 'Acme',
    sources: {},
    metrics: { gross_sales: { version } },
    layout: { rows: [{ blocks: ['sales'] }] },
    blocks: { sales: block },
});

/**
 * Alice's gross sales in three versions, on her published dashboard and in her ratio, both over the first, and
 * she keeps to that on both. Then its data is deleted, it is removed, and Bob makes three versions of his own.
 */
async function world() {
    const f = await metricsWorld(cleanup);
    const metrics = f.service;
    const dashboards: Dashboards = new Dashboards({
        repo: new SqliteDashboards(sqliteData(f.db)),
        spaces: { spaces: () => [], readsSpace: () => true, editsSpace: (who: string) => !readers.has(who) },
        specs: f.specs,
        metrics: {
            on: () => true,
            used: (...asked) => metrics.used(...asked),
            unrecorded: (...asked) => metrics.unrecorded(...asked),
            newerParts: (...asked) => metrics.newerParts(...asked),
            kept: (...asked) => metrics.kept(...asked),
            publishWith: (...asked) => metrics.publishWith(...asked),
            publishProblems: (...asked) => metrics.publishProblems(...asked),
        },
        workspaceTimeZone: () => 'UTC',
    });
    f.draftDashboards.forget = (metric) => dashboards.forgetMetric(metric);
    f.onBobsDashboard.length = 0;
    const versions = async (who: string, dataset: string) => {
        for (const [i, exclude] of [
            [],
            [{ label: 'North', when: { field: 'region', op: 'is', value: 'north' } }],
        ].entries()) {
            const definition = flow(dataset, 'gross_sales', { exclude });
            const { revision } = (await metrics.read(who, 'gross_sales')).metric;
            const saved = await metrics.save(who, 'gross_sales', {
                version: i + 1,
                baseRevision: revision!,
                definition,
            });
            await metrics.publish(who, 'gross_sales', { version: i + 2, baseRevision: saved.metric.revision! });
        }
    };
    await f.share(f.ledger);
    await published(f, flow(f.sales));
    await published(f, refunds(f.ledger));
    await published(f, rate());
    await versions('alice', f.sales);
    // It used her second version before.
    const { id, version } = (await dashboards.create('alice', { definition: board(2) })).dashboard;
    await dashboards.update('alice', id, { baseVersion: version, definition: board() });
    f.db.prepare("UPDATE dashboards SET status = 'published', spaceId = 'team' WHERE id = ?").run(id);
    await dashboards.keepVersions('alice', id, { keep: { gross_sales: 3 } });
    await metrics.keepParts('alice', 'refund_rate', { keep: { gross_sales: 3 } });
    const old = (await f.repo.get('gross_sales'))!.versions.map((version) => version.id!);
    for (const versionId of old) {
        f.db
            .prepare(
                `INSERT INTO metric_samples (versionId, day, split, datasetId, takenAt, timeZone, state)
            VALUES (?, '2026-11-30', '', ?, 1, 'UTC', 'timed_out')`,
            )
            .run(versionId, f.sales);
        f.db.prepare("INSERT INTO metric_lost_access VALUES (?, 'alice', '2026-11-30')").run(versionId);
    }
    f.data.deleteDataset('alice', f.sales);
    const { revision } = (await metrics.openGone('alice', 'gross_sales'))!.dataGone;
    await metrics.archive('alice', 'gross_sales', { baseRevision: revision });
    await metrics.remove('alice', 'gross_sales', { baseRevision: revision + 1 });
    await metrics.create('bob', { definition: flow(f.ledger) });
    await metrics.publish('bob', 'gross_sales', { version: 1, baseRevision: 1 });
    await versions('bob', f.ledger);
    const asShown = async (who: string) => {
        const { dashboard } = (await dashboards.read(who, id)).answer;
        return dashboards.shown(who, dashboard, false);
    };
    return { ...f, dashboards, id, old, asShown };
}

it('says the same to a reader of a metric that is gone as of one they can’t read', async () => {
    const f = await world();
    readers.add('bob');
    const answer = async () => (await f.dashboards.run('bob', f.id, {})).blocks.sales;
    expect((await f.dashboards.read('bob', f.id)).answer.dashboard.canEdit).toBe(false);
    // As `no_access` is of any metric: by the name the dashboard has it under.
    expect(await answer()).toEqual({ status: 'no_access', source: 'gross_sales' });
    // Alice, who can change it, is told what to replace.
    expect((await f.dashboards.run('alice', f.id, {})).blocks.sales).toMatchObject({
        code: 'dashboards.figure_gone',
    });
});

it('leaves a dashboard without its metric, until someone chooses the one that has its name now', async () => {
    const f = await world();
    for (const who of ['alice', 'bob']) {
        expect((await f.asShown(who)).metrics!.names).toEqual({ gross_sales: { version: 1, gone: true } });
        const { blocks } = await f.dashboards.run(who, f.id, {});
        expect(blocks.sales).toMatchObject({ status: 'error', code: 'dashboards.figure_gone' });
        await expect(f.dashboards.explain(who, f.id, { block: 'sales', metric: 'gross_sales' })).resolves.toMatchObject(
            {
                answer: { status: 'error', code: 'dashboards.figure_gone' },
            },
        );
    }
    const { version } = (await f.dashboards.read('alice', f.id)).answer.dashboard;
    const save = { baseVersion: version, definition: { ...board(), title: 'Again' } };
    await expect(f.dashboards.update('alice', f.id, save)).rejects.toMatchObject({
        extra: { problems: [{ code: 'metric_gone' }] },
    });
    await f.dashboards.update('alice', f.id, { ...save, repick: ['gross_sales'] });
    // A press on "Keep" from before that says nothing of the new one.
    await f.dashboards.keepVersions('alice', f.id, { keep: { gross_sales: 3 }, version });
    // The newer versions she kept to the first of were of the one before; and it is no move from a version of that.
    expect((await f.asShown('alice')).metrics!.names.gross_sales).toMatchObject({
        ownerUserId: 'bob',
        newer: { version: 3 },
    });
    expect((await f.asShown('alice')).metrics!.names.gross_sales).not.toHaveProperty('newer.kept');
    const { metric } = await f.dashboards.explain('alice', f.id, { block: 'sales', metric: 'gross_sales' });
    expect(metric).toMatchObject({ version: 1, ownerUserId: 'bob' });
    expect(metric).not.toHaveProperty('since');
});

it('writes no "Keep" that was on its way as the metric was removed and another chosen', async () => {
    const f = await world();
    const { version } = (await f.dashboards.read('alice', f.id)).answer.dashboard;
    await f.dashboards.update('alice', f.id, { baseVersion: version, definition: board(), repick: ['gross_sales'] });
    // Between what it checked first and the write, the dashboard gets this metric's next version.
    const { together } = SqliteDashboards.prototype;
    const waits = vi.spyOn(SqliteDashboards.prototype, 'together').mockImplementationOnce(async function (
        this: SqliteDashboards,
        work,
    ) {
        await f.dashboards.update('alice', f.id, { baseVersion: version + 1, definition: { ...board(), title: 'B' } });
        return together.call(this, work) as never;
    });
    await f.dashboards.keepVersions('alice', f.id, { keep: { gross_sales: 3 }, version: version + 1 });
    expect(waits).toHaveBeenCalled();
    expect((await f.asShown('alice')).metrics!.names.gross_sales).not.toHaveProperty('newer.kept');
});

it('leaves a ratio without its part: not its wording, nor what counts the same, nor what its owner kept takes the new one', async () => {
    const f = await world();
    // Someone else's ratio over the new one isn't the old ratio, which they aren't told of either.
    await f.service.create('bob', { definition: rate(1, { metric: 'his_rate' }) });
    await f.service.publish('bob', 'his_rate', { version: 1, baseRevision: 1 });
    await expect(f.service.open('bob', 'refund_rate')).rejects.toMatchObject(NOT_FOUND);

    // Its other part has a newer version: taking that would put Bob's in the place of the one that is gone.
    const { revision } = (await f.repo.get('refunds'))!;
    const south = [{ label: 'South', when: { field: 'region', op: 'is', value: 'south' } }];
    const other = { version: 1, baseRevision: revision, definition: { ...refunds(f.ledger), exclude: south } };
    await f.service.save('alice', 'refunds', other);
    await f.service.publish('alice', 'refunds', { version: 2, baseRevision: revision + 1 });
    expect(await f.service.newerParts('alice', ['refund_rate'])).toEqual({});
    expect((await f.service.compareParts('alice', 'refund_rate')).comparison).toBeNull();
    const taken = { of: 'x', take: { refunds: 2 } };
    await expect(f.service.publishParts('alice', 'refund_rate', taken)).rejects.toMatchObject({ status: 409 });

    const gone = (await f.service.openGone('alice', 'refund_rate'))!.dataGone;
    expect(gone).toMatchObject({ metric: 'refund_rate', version: 1 });
    // New words for it would be a published ratio over another metric: it is its next version, which counts the same as his.
    const reworded = { version: 1, baseRevision: gone.revision, definition: rate(1, { label: 'Share refunded' }) };
    expect(await problems(f.service.save('alice', 'refund_rate', reworded))).toEqual(['$ same_formula']);
    await f.service.archive('bob', 'his_rate', { baseRevision: 2 });
    const saved = await f.service.save('alice', 'refund_rate', reworded);
    expect(saved.metric).toMatchObject({ version: 2, status: 'draft' });
    await f.service.publish('alice', 'refund_rate', { version: 2, baseRevision: saved.metric.revision! });
    const { refund_rate: parts } = await f.service.newerParts('alice', ['refund_rate']);
    const now = parts!.find(({ metric }) => metric === 'gross_sales');
    expect(now).toMatchObject({ newer: 3 });
    expect(now).not.toHaveProperty('kept');
});

it('keeps no nightly value of it, nor who was told that it stopped', async () => {
    const f = await world();
    const now = (await f.repo.get('gross_sales'))!.versions.map((version) => version.id!);
    expect(now.filter((id) => f.old.includes(id))).toEqual([]);
    for (const table of ['metric_samples', 'metric_lost_access']) {
        expect(f.db.prepare(`SELECT count(*) AS n FROM ${table}`).get(), table).toEqual({ n: 0 });
    }
});

it('gives the one before nothing of the new one but what anyone gets, nor a way to change it', async () => {
    const f = await world();
    // She reads its data, so she sees it as Bob's; what she sent for hers is refused.
    expect((await f.service.read('alice', 'gross_sales')).metric).toMatchObject({ ownerUserId: 'bob', canEdit: false });
    for (let baseRevision = 1; baseRevision < 9; baseRevision++) {
        for (const late of [
            () => f.service.archive('alice', 'gross_sales', { baseRevision }),
            () => f.service.save('alice', 'gross_sales', { version: 3, baseRevision, definition: flow(f.ledger) }),
            () => f.service.discard('alice', 'gross_sales', { version: 3, baseRevision }),
            () => f.service.remove('alice', 'gross_sales', { baseRevision }),
        ]) {
            await expect(late()).rejects.toMatchObject({ code: 'metrics.forbidden' });
        }
    }
    await f.share(f.ledger, false);
    // Bob made it over data he no longer reads; for her it is there, for him it isn't.
    await expect(f.service.read('bob', 'gross_sales')).rejects.toMatchObject(NOT_FOUND);
});

it('keeps nothing of a ratio by a comparison of one that had its name, its parts’ names and their numbers', async () => {
    const f = await metricsWorld(cleanup);
    f.onBobsDashboard.length = 0;
    await f.share(f.ledger);
    /** Alice's ratio, whose part has a second version. */
    const make = async (dataset: string) => {
        for (const definition of [flow(dataset), refunds(dataset), rate()]) {
            await published(f, definition);
        }
        const exclude = [{ label: 'North', when: { field: 'region', op: 'is', value: 'north' } }];
        const definition = flow(dataset, 'gross_sales', { exclude });
        const baseRevision = (await f.repo.get('gross_sales'))!.revision;
        await f.service.save('alice', 'gross_sales', { version: 1, baseRevision, definition });
        await f.service.publish('alice', 'gross_sales', { version: 2, baseRevision: baseRevision + 1 });
        return (await f.service.compareParts('alice', 'refund_rate')).comparison!;
    };
    const { of } = await make(f.sales);
    f.data.deleteDataset('alice', f.sales);
    for (const metric of ['refund_rate', 'gross_sales', 'refunds']) {
        const { revision } = (await f.service.openGone('alice', metric))!.dataGone;
        await f.service.archive('alice', metric, { baseRevision: revision });
        await f.service.remove('alice', metric, { baseRevision: revision + 1 });
    }
    const now = await make(f.ledger);
    expect(now.parts).toMatchObject([{ metric: 'gross_sales', version: 1, newer: 2 }]);
    const keep = { gross_sales: 2 };
    await expect(f.service.keepParts('alice', 'refund_rate', { keep, of })).rejects.toMatchObject({
        code: 'metrics.conflict',
    });
    expect(await f.repo.keptParts('alice')).toEqual([]);
    await f.service.keepParts('alice', 'refund_rate', { keep, of: now.of });
    expect(await f.repo.keptParts('alice')).toHaveLength(1);
});
