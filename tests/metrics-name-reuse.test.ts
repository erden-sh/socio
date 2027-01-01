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
/** Who doesn't have metrics. */
const withoutMetrics = new Set<string>();
/** Who can't change the dashboard. */
const readers = new Set<string>();
afterEach(async () => {
    readers.clear();
    withoutMetrics.clear();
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
/** Its rows open to more of the same figure. */
const regions = {
    type: 'table',
    title: 'Regions',
    query: { metric: 'gross_sales', window: 'this_month', groupBy: ['region'] },
    label: { column: 'region', label: 'Region' },
    columns: [{ column: 'gross_sales' }],
    detail: { query: { metric: 'gross_sales', window: 'this_month', bucket: 'day' } },
};
const board = (version = 1, blocks: Record<string, unknown> = { sales: block }) => ({
    schema: 1,
    title: 'Acme',
    sources: {},
    metrics: { gross_sales: { version }, ...('both' in blocks ? { refunds: { version: 1 } } : {}) },
    layout: { rows: Object.keys(blocks).map((name) => ({ blocks: [name] })) },
    blocks,
});

/** What each calls their gross sales, from the second version on: her first is "Gross sales". */
const labels: Record<string, string> = { alice: 'Sales before refunds', bob: 'Bob’s sales' };

/**
 * Alice's gross sales in three versions, on her published dashboard and in her ratio, both over the first, and
 * she keeps to that on both. Then its data is deleted, it is removed, and Bob makes three versions of his own.
 */
async function world(removed = true, blocks?: Record<string, unknown>) {
    const f = await metricsWorld(cleanup);
    const metrics = f.service;
    const dashboards: Dashboards = new Dashboards({
        repo: new SqliteDashboards(sqliteData(f.db)),
        spaces: { spaces: () => [], readsSpace: () => true, editsSpace: (who: string) => !readers.has(who) },
        specs: f.specs,
        metrics: {
            on: (who) => !withoutMetrics.has(who),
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
    f.draftDashboards.keepLabels = (lost) => dashboards.keepMetricLabels(lost);
    f.onBobsDashboard.length = 0;
    const versions = async (who: string, dataset: string) => {
        for (const [i, exclude] of [
            [],
            [{ label: 'North', when: { field: 'region', op: 'is', value: 'north' } }],
        ].entries()) {
            const definition = flow(dataset, 'gross_sales', { exclude, label: labels[who] });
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
    const { id, version } = (await dashboards.create('alice', { definition: board(2, blocks) })).dashboard;
    await dashboards.update('alice', id, { baseVersion: version, definition: board(1, blocks) });
    f.db.prepare("UPDATE dashboards SET status = 'published', spaceId = 'team' WHERE id = ?").run(id);
    await dashboards.keepVersions('alice', id, { keep: { gross_sales: 3 } });
    await metrics.keepParts('alice', 'refund_rate', { keep: { gross_sales: 3 } });
    const asShown = async (who: string) => {
        const { dashboard } = (await dashboards.read(who, id)).answer;
        return dashboards.shown(who, dashboard, false);
    };
    const remove = async () => {
        f.data.deleteDataset('alice', f.sales);
        const { revision } = (await metrics.openGone('alice', 'gross_sales'))!.dataGone;
        await metrics.archive('alice', 'gross_sales', { baseRevision: revision });
        await metrics.remove('alice', 'gross_sales', { baseRevision: revision + 1 });
    };
    if (!removed) {
        return { ...f, dashboards, id, old: [], asShown, remove };
    }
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
    await remove();
    await metrics.create('bob', { definition: flow(f.ledger, 'gross_sales', { label: labels.bob }) });
    await metrics.publish('bob', 'gross_sales', { version: 1, baseRevision: 1 });
    await versions('bob', f.ledger);
    return { ...f, dashboards, id, old, asShown, remove };
}

/** What `who` is told of its figures: in a run, in one opened row, and asked how one is worked out. */
async function toldOf(removed: boolean, who: string) {
    const f = await world(removed, { sales: block, regions });
    if (!removed) {
        // Only Alice reads its data.
        await f.share(f.sales, false);
    }
    const answerOf = (asked: Promise<{ answer: unknown }>) =>
        asked.then(
            ({ answer }) => answer,
            ({ code }: { code: string }) => code,
        );
    const { blocks } = await f.dashboards.run(who, f.id, {});
    return {
        ...blocks,
        row: await answerOf(f.dashboards.detail(who, f.id, { block: 'regions', row: '["north"]' })),
        explained: await answerOf(f.dashboards.explain(who, f.id, { block: 'sales', metric: 'gross_sales' })),
    };
}

it.each([
    ['who has metrics', true],
    ['who doesn’t have metrics', false],
])('tells a reader %s the same of a figure whose metric is gone as of one they can’t read', async (_who, has) => {
    readers.add('bob');
    if (!has) {
        withoutMetrics.add('bob');
    }
    const gone = await toldOf(true, 'bob');
    // As `no_access` is of any metric: by the name the dashboard has it under.
    const refused = { status: 'no_access', source: 'gross_sales' };
    // How it is worked out isn't told without metrics, of any figure.
    expect(gone).toEqual({
        sales: refused,
        regions: refused,
        row: refused,
        explained: has ? refused : 'dashboards.not_found',
    });
    expect(await toldOf(false, 'bob')).toEqual(gone);
});

it('names the same metric of a block over several, whichever of them is gone and which can’t be read', async () => {
    const both = {
        type: 'bar',
        title: 'Both',
        query: { metrics: ['refunds', 'gross_sales'], window: 'this_month', bucket: 'day' },
        xLabel: 'Day',
        series: [{ column: 'refunds' }, { column: 'gross_sales' }],
    };
    const turned = { ...both, query: { ...both.query, metrics: ['gross_sales', 'refunds'] } };
    readers.add('bob');
    const told = async (removed: boolean, readsRefunds: boolean) => {
        const f = await world(removed, { both, turned });
        if (!removed) {
            await f.share(f.sales, false);
        }
        await f.share(f.ledger, readsRefunds);
        const { blocks } = await f.dashboards.run('bob', f.id, {});
        return Object.values(blocks).map((answer) => (answer as { source?: string }).source ?? answer.status);
    };
    // Neither can be read, or one of them is gone.
    expect(await told(false, false)).toEqual(['refunds', 'gross_sales']);
    expect(await told(true, false)).toEqual(['refunds', 'gross_sales']);
    // Refunds can be.
    expect(await told(false, true)).toEqual(['gross_sales', 'gross_sales']);
    expect(await told(true, true)).toEqual(['gross_sales', 'gross_sales']);
});

it.each(['removed', 'taken back'])('tells a reader the same when it is %s while it is read', async (change) => {
    const f = await world(false, { sales: block });
    readers.add('bob');
    const run = f.specs.run.bind(f.specs);
    vi.spyOn(f.specs, 'run').mockImplementationOnce(async (...asked) => {
        const answer = await run(...asked);
        await (change === 'removed' ? f.remove() : f.share(f.sales, false));
        return answer;
    });
    const { blocks } = await f.dashboards.run('bob', f.id, {});
    expect(f.specs.run).toHaveBeenCalled();
    expect(blocks).toEqual({ sales: { status: 'no_access', source: 'gross_sales' } });
});

/** What each figure of the dashboard is called, as its page draws it. */
const wordsOf = async (f: Awaited<ReturnType<typeof world>>, who: string) => {
    const { blocks } = (await f.asShown(who)).definition as { blocks: Record<string, Record<string, unknown>> };
    return Object.fromEntries(
        Object.entries(blocks).map(([name, { tiles, columns, series }]) => [
            name,
            ((tiles ?? columns ?? series) as Array<{ label?: string }>).map(({ label }) => label),
        ]),
    );
};
const chart = {
    type: 'line',
    title: 'By day',
    query: { metric: 'gross_sales', window: 'this_month', bucket: 'day' },
    xLabel: 'Day',
    series: [{ column: 'gross_sales' }],
};
const own = { ...block, tiles: [{ measure: 'gross_sales', label: 'Our sales' }] };

it('calls the figures of a removed metric what it was called, for everyone, and never what has its name now', async () => {
    readers.add('bob');
    withoutMetrics.add('bob');
    const blocks = { sales: block, regions, chart, own };
    const words = { sales: ['Gross sales'], regions: ['Gross sales'], chart: ['Gross sales'], own: ['Our sales'] };
    const before = await world(false, blocks);
    expect([await wordsOf(before, 'alice'), await wordsOf(before, 'bob')]).toEqual([words, words]);
    // Of the version it uses: the ones since say "Sales before refunds". Bob's own metric has the name by now.
    const f = await world(true, blocks);
    expect([await wordsOf(f, 'alice'), await wordsOf(f, 'bob')]).toEqual([words, words]);
    expect(JSON.stringify((await f.dashboards.read('bob', f.id)).answer)).not.toContain('versionId');
    // Until someone chooses that one.
    const { version } = (await f.dashboards.read('alice', f.id)).answer.dashboard;
    await f.dashboards.update('alice', f.id, {
        baseVersion: version,
        definition: board(1, blocks),
        repick: ['gross_sales'],
    });
    expect((await wordsOf(f, 'alice')).sales).toEqual(['Bob’s sales']);
});

it('calls them the last thing they were called: also where only the words changed since', async () => {
    const f = await world(false, { sales: block });
    f.db
        .prepare(
            "UPDATE metric_revisions SET definition = json_set(definition, '$.label', 'Takings') WHERE version = 1",
        )
        .run();
    expect(await wordsOf(f, 'alice')).toEqual({ sales: ['Takings'] });
    await f.remove();
    expect(await wordsOf(f, 'alice')).toEqual({ sales: ['Takings'] });
});

it('tells who can change the dashboard that the metric is gone', async () => {
    const gone = { status: 'error', code: 'dashboards.figure_gone' };
    expect(await toldOf(true, 'alice')).toMatchObject({ sales: gone, regions: gone, row: gone, explained: gone });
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
