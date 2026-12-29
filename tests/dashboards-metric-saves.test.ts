/**
 * Saving a dashboard that names metrics: what a new reference and one saved
 * before may mean, the version each stays tied to on the server, and nothing
 * at all of it without the `metrics` flag, nor for a dashboard without metrics.
 */
import { afterEach, expect, it } from 'vitest';

import { sqliteData } from '@socio/data/open';
import type { DashboardResponse } from '@socio/shared/dashboards/api';
import { checkDashboardDefinition, readDashboardDefinition } from '@socio/shared/dashboards/definition';

import { SqliteDashboards } from '../src/server/dashboards/infra/sqlite/dashboards.js';
import { Dashboards } from '../src/server/dashboards/service.js';
import type { DataWriter } from '../src/server/dataspace/contract.js';

import {
    flowMetric as flow,
    make,
    metricsWorld,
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

async function fixture() {
    const f = await metricsWorld(cleanup);
    const flag = { on: true };
    const service = new Dashboards({
        repo: new SqliteDashboards(sqliteData(f.db)),
        spaces: { spaces: () => [], readsSpace: () => true, editsSpace: () => true },
        specs: f.specs,
        metrics: { on: () => flag.on, used: (...asked) => f.service.used(...asked) },
        workspaceTimeZone: () => 'UTC',
    });
    /** What the server keeps beside a dashboard. */
    const ids = () => f.db.prepare('SELECT metric, version, versionId FROM dashboard_metrics ORDER BY metric').all();
    return { ...f, dashboards: service, flag, ids };
}
type World = Awaited<ReturnType<typeof fixture>>;

type Json = Record<string, unknown>;
const tiles = (query: Json, measure: string, extra: Json = {}) => ({
    type: 'tiles',
    title: 'Sales',
    query,
    tiles: [{ measure, ...extra }],
});
const dashboard = (blocks: Json, extra: Json = {}) => ({
    schema: 1,
    title: 'Acme',
    sources: {},
    layout: { rows: Object.keys(blocks).map((name) => ({ blocks: [name] })) },
    blocks,
    ...extra,
});
const month = { metric: 'gross_sales', window: 'this_month' };
const sales = (version = 1) =>
    dashboard({ sales: tiles(month, 'gross_sales') }, { metrics: { gross_sales: { version } } });
const plain = (dataset: string) =>
    dashboard(
        { sales: tiles({ source: 'pay', measures: [{ name: 'n', op: 'count' }] }, 'n', { label: 'Payments' }) },
        { sources: { pay: { dataset, table: 'payments' } } },
    );

/** What a refused save lists. */
const refused = async (work: Promise<unknown>) => {
    const error = (await work.then(
        () => ({}),
        (e: unknown) => e,
    )) as { code?: string; extra?: { problems?: Array<{ path: string; code?: string; message: string }> } };
    expect(error.code).toBe('dashboards.invalid');
    return error.extra!.problems!;
};
const codes = async (work: Promise<unknown>) => (await refused(work)).map((p) => `${p.path} ${p.code}`);
const create = (f: World, definition: unknown, who: string | DataWriter = 'alice') =>
    f.dashboards.create(who, { definition });
const update = (
    f: World,
    { dashboard: { id, version } }: DashboardResponse,
    definition: unknown,
    repick?: string[],
    who: string | DataWriter = 'alice',
) => f.dashboards.update(who, id, { baseVersion: version, definition, ...(repick ? { repick } : {}) });
const discard = (f: World) => f.service.discard('alice', 'gross_sales', { version: 1, baseRevision: 1 });

it('saves a reference as it is written, and which version it means beside it', async () => {
    const f = await fixture();
    await published(f, flow(f.sales));
    const saved = await create(f, sales());
    expect(saved.dashboard.definition).toMatchObject({
        metrics: { gross_sales: { version: 1 } },
        blocks: { sales: { query: month, tiles: [{ measure: 'gross_sales' }] } },
    });
    const versionId = await f.service.versionId('alice', { metric: 'gross_sales', version: 1 });
    expect(f.ids()).toEqual([{ metric: 'gross_sales', version: 1, versionId }]);
    // Nobody is told the id, not even by the conflict a stale save answers.
    const again = await update(f, saved, { ...sales(), title: 'Acme, again' });
    const conflict = await update(f, saved, sales()).catch((e: unknown) => e);
    for (const answer of [saved, again, conflict]) {
        expect(JSON.stringify(answer)).not.toContain(versionId);
    }
    expect(conflict).toMatchObject({ code: 'dashboards.conflict' });
    // Taken out of the definition, it is out of what is kept.
    await update(f, again, plain(f.sales));
    expect(f.ids()).toEqual([]);
});

it('checks each block as it will run, and says where the author wrote what is wrong', async () => {
    const f = await fixture();
    await published(f, flow(f.sales));
    await published(f, refunds(f.sales));
    await make(f, rate());
    const both = { metrics: ['gross_sales', 'refunds'], window: 'this_month', compare: 'previous', bucket: 'day' };
    const good = dashboard(
        {
            trend: {
                type: 'line',
                title: 'By day',
                xLabel: 'Day',
                query: both,
                series: [{ column: 'gross_sales' }, { column: 'refunds' }],
                comparison: { column: 'gross_sales:previous', label: 'Before' },
            },
            regions: {
                type: 'table',
                title: 'By region',
                query: { metric: 'refund_rate', window: 'this_month', groupBy: ['region'] },
                label: { column: 'region', label: 'Region' },
                columns: [{ column: 'refund_rate' }],
                detail: { query: { metrics: ['gross_sales', 'refunds'], window: 'this_month', bucket: 'day' } },
            },
        },
        { metrics: { gross_sales: { version: 1 }, refunds: { version: 1 }, refund_rate: { version: 1 } } },
    );
    expect(await f.dashboards.validate('alice', good)).toEqual({ ok: true, problems: [] });
    expect((await create(f, good)).dashboard.version).toBe(1);
    const wrong = structuredClone(good) as unknown as {
        blocks: { trend: Json; regions: { query: Json; columns: Json[] } };
    };
    wrong.blocks.trend.x = 'day';
    wrong.blocks.regions.columns.push({ column: 'orders', label: 'Orders' });
    wrong.blocks.regions.query.groupBy = ['kind'];
    expect(await codes(create(f, wrong))).toEqual(['$.blocks.regions.query.groupBy[0] split_unknown']);
    wrong.blocks.regions.query.groupBy = ['region'];
    expect((await refused(create(f, wrong))).map(({ path }) => path)).toEqual([
        '$.blocks.trend.x',
        '$.blocks.regions.columns[1].column',
    ]);
});

it('refuses a metric whose data they don’t read in the words for one that isn’t there', async () => {
    const f = await fixture();
    const missing = (version = 1) => [
        expect.objectContaining({
            code: 'metric_missing',
            path: '$.metrics.gross_sales',
            message: `There is no version ${version} of a metric "gross_sales" that you can use.`,
        }),
    ];
    expect(await refused(create(f, sales()))).toEqual(missing());
    await published(f, flow(f.ledger));
    // Bob doesn't read the ledger, and Alice's socio doesn't reach it.
    expect(await refused(create(f, sales(), 'bob'))).toEqual(missing());
    expect(await refused(create(f, sales(), f.socio))).toEqual(missing());
    expect(await refused(create(f, sales(2)))).toEqual(missing(2));
    // The one Alice saved, her socio can't check: she may open it, so it says why.
    const saved = await create(f, sales());
    expect(await codes(update(f, saved, sales(), undefined, f.socio))).toEqual(['$.metrics.gross_sales metric_unread']);
});

it('keeps an archived metric where it was, and takes it nowhere new', async () => {
    const f = await fixture();
    await published(f, flow(f.sales));
    const saved = await create(f, sales());
    await f.service.archive('alice', 'gross_sales', { baseRevision: 2 });
    expect((await update(f, saved, { ...sales(), title: 'Still here' })).dashboard.version).toBe(2);
    expect(await codes(create(f, sales()))).toEqual(['$.metrics.gross_sales metric_archived']);
});

it('refuses a new use of a metric whose columns say another unit', async () => {
    const f = await fixture();
    await published(f, flow(f.sales));
    const saved = await create(f, sales());
    await f.declare(f.sales, 'amount_cents', { kind: 'currency', settings: { currency: 'EUR', minorUnits: true } }, 1);
    expect(await codes(create(f, sales()))).toEqual(['$.metrics.gross_sales metric_unit_changed']);
    // Another block of a dashboard that has it already can still be changed.
    expect((await update(f, saved, sales())).dashboard.version).toBe(2);
});

it('takes another metric under a lost one’s name only when the person says so', async () => {
    const f = await fixture();
    await make(f, flow(f.sales));
    const saved = await create(f, sales());
    const [before] = f.ids() as Array<{ versionId: string }>;
    const only = ['$.metrics metric_not_gone'];
    expect(await codes(update(f, saved, sales(), ['gross_sales']))).toEqual(only);
    await discard(f);
    // Nothing has the name now: there is nothing to choose.
    expect(await codes(update(f, saved, sales()))).toEqual(['$.metrics.gross_sales metric_gone']);
    expect(await codes(update(f, saved, sales(), ['gross_sales']))).toEqual(['$.metrics.gross_sales metric_missing']);
    await make(f, flow(f.sales, 'gross_sales', { meaning: 'Something else.' }));
    expect(await codes(update(f, saved, sales()))).toEqual(['$.metrics.gross_sales metric_gone']);
    expect(await codes(update(f, saved, sales(), ['gross_sales', 'refunds']))).toEqual(only);
    // Never an agent or a socio, whatever they send.
    for (const who of [f.agent, f.socio]) {
        await expect(update(f, saved, sales(), ['gross_sales'], who)).rejects.toMatchObject({
            code: 'dashboards.forbidden',
        });
    }
    expect(f.ids()).toEqual([before]);
    const again = await update(f, saved, sales(), ['gross_sales']);
    expect((f.ids() as Array<{ versionId: string }>)[0]!.versionId).not.toBe(before!.versionId);
    expect((await update(f, again, sales())).dashboard.version).toBe(3);
});

it('stays a draft: neither a publish nor a save of a published dashboard takes a metric live', async () => {
    const f = await fixture();
    await published(f, flow(f.sales));
    const draft = await create(f, sales());
    const live = await f.dashboards.publish('alice', (await create(f, plain(f.sales))).dashboard.id);
    for (const work of [f.dashboards.publish('alice', draft.dashboard.id), update(f, live, sales())]) {
        expect((await refused(work)).map(({ path }) => path)).toEqual(['$.metrics']);
    }
    expect((await f.dashboards.read('alice', live.dashboard.id)).answer.dashboard).toMatchObject({
        status: 'published',
        version: 2,
    });
});

it('stores a dashboard without metrics as it always did', async () => {
    const f = await fixture();
    const row = (id: string) => f.db.prepare('SELECT definition FROM dashboards WHERE id = ?').get(id)!.definition;
    const made = [];
    for (const [on, definition] of [
        [false, plain(f.sales)],
        [true, plain(f.sales)],
        [true, { ...plain(f.sales), metrics: {} }],
    ] as const) {
        f.flag.on = on;
        made.push(row((await create(f, definition)).dashboard.id));
    }
    expect(new Set(made).size).toBe(1);
    expect(checkDashboardDefinition(JSON.parse(made[0] as string)).ok).toBe(true);
    expect(f.ids()).toEqual([]);
});

it('without the flag, refuses a reference in the words for any field there isn’t', async () => {
    const f = await fixture();
    await published(f, flow(f.sales));
    const saved = await create(f, sales());
    f.flag.on = false;
    /** The same dashboard with a word nobody knows for each of ours. */
    const other = (value: unknown) => JSON.parse(JSON.stringify(value).replaceAll('metric', 'widget')) as unknown;
    const words = async (definition: unknown) => {
        const { problems } = await f.dashboards.validate('alice', definition);
        expect(await refused(create(f, definition))).toEqual(problems);
        expect(await refused(update(f, saved, definition))).toEqual(problems);
        return problems;
    };
    expect(other(await words(sales()))).toEqual(await words(other(sales())));
    expect((await refused(f.dashboards.publish('alice', saved.dashboard.id))).map(({ path }) => path)).toContain('$');
    // It is still theirs to change back to one without metrics.
    expect((await update(f, saved, plain(f.sales))).dashboard.version).toBe(2);
    expect(f.ids()).toEqual([]);
});

it('is, for a release from before metrics, a dashboard it shows in part and never saves', async () => {
    const f = await fixture();
    await published(f, flow(f.sales));
    const both = { ...sales(), sources: plain(f.sales).sources } as ReturnType<typeof dashboard>;
    both.blocks = { ...both.blocks, count: (plain(f.sales).blocks as Json).sales };
    both.layout = { rows: [{ blocks: ['sales', 'count'] }] };
    const { definition } = (await create(f, both)).dashboard;
    // `checkDashboardDefinition` and `readDashboardDefinition` don't know metrics: they are what that release has.
    expect(checkDashboardDefinition(definition).ok).toBe(false);
    expect(readDashboardDefinition(definition)!.blocks).toMatchObject({
        sales: { type: 'unsupported', was: 'tiles', title: 'Sales' },
        count: { type: 'tiles' },
    });
});
