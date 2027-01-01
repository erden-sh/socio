/**
 * Saving a dashboard that names metrics: what a new reference and one saved
 * before may mean, the version each stays tied to on the server, and nothing
 * at all of it without the `metrics` flag, nor for a dashboard without metrics.
 * And reading it back: as the plain dashboard every client draws, with what
 * its metrics are beside it.
 */
import { rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { sqliteData } from '@socio/data/open';
import dashboardWords from '@socio/i18n/locales/en-US/dashboards.json' with { type: 'json' };
import type { DashboardResponse, DashboardRunResponse } from '@socio/shared/dashboards/api';
import {
    checkDashboardDefinition,
    DASHBOARD_LIMITS,
    DASHBOARD_SCHEMA_PATH,
    readDashboardDefinition,
} from '@socio/shared/dashboards/definition';
import { usesMetrics } from '@socio/shared/dashboards/metric-refs';
import type { SpecResult } from '@socio/shared/dataset-query/result';
import { METRIC_API_LIMITS } from '@socio/shared/metrics/api';

import { dataReads } from '../src/server/dashboards/agent-read.js';
import { SqliteDashboards } from '../src/server/dashboards/infra/sqlite/dashboards.js';
import { Dashboards } from '../src/server/dashboards/service.js';
import type { DataReader, DataWriter } from '../src/server/dataspace/contract.js';
import type { MetricsAnswer } from '../src/server/erden/contract.js';

import { V0_78_0 } from './helpers/dashboard-releases.js';
import {
    flowMetric as flow,
    make,
    metricsWorld,
    publishAsIs,
    published,
    ratioMetric as rate,
    refundsMetric as refunds,
    stored,
} from './helpers/metrics-world.js';

const WORDS: Record<string, string> = dashboardWords.problems;
const cleanup: Array<() => unknown> = [];
afterEach(async () => {
    for (const fn of cleanup.splice(0).reverse()) {
        await fn();
    }
});

async function fixture(rows: Json[] = []) {
    const f = await metricsWorld(cleanup, rows);
    /** Who may change what is in the Space. */
    const editors = new Set(['alice', 'bob']);
    /** Who reads the Space only as an admin. */
    const asAdmin = new Set<string>();
    /** Whether the server has metrics, and who doesn't. */
    const flag = { on: true, without: [] as string[] };
    /** What happens once a dashboard's checks passed, before it goes live. */
    const meanwhile: { run?: () => Promise<unknown> } = {};
    const store = new SqliteDashboards(sqliteData(f.db));
    const service: Dashboards = new Dashboards({
        repo: store,
        spaces: {
            spaces: () => [],
            readsSpace: () => true,
            readsSpaceAsAdmin: (userId) => asAdmin.has(userId),
            editsSpace: (userId) => editors.has(userId),
        },
        specs: f.specs,
        metrics: {
            on: (userId) => flag.on && !flag.without.includes(userId),
            used: (...asked) => f.service.used(...asked),
            over: (...asked) => f.service.over(...asked),
            unrecorded: (...asked) => f.service.unrecorded(...asked),
            newerParts: (...asked) => f.service.newerParts(...asked),
            kept: (...asked) => f.service.kept(...asked),
            publishWith: async (...asked) => {
                await meanwhile.run?.();
                return f.service.publishWith(...asked);
            },
            publishProblems: (...asked) => f.service.publishProblems(...asked),
        },
        personName: (userId) => (userId === 'alice' ? 'Alice' : undefined),
        workspaceTimeZone: () => 'UTC',
    });
    f.draftDashboards.of = (...asked) => service.draftsOver(...asked);
    f.draftDashboards.keepLabels = (lost) => service.keepMetricLabels(lost);
    /** What the server keeps beside a dashboard. */
    const ids = () => f.db.prepare('SELECT metric, version, versionId FROM dashboard_metrics ORDER BY metric').all();
    return { ...f, dashboards: service, store, flag, editors, asAdmin, ids, meanwhile };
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

/** A sentence without its name or number would show the placeholder. */
function worded({ code, params = {} }: { code?: string; params?: Json }) {
    for (const [, name] of (WORDS[code!] ?? '').matchAll(/\{\{(\w+)/g)) {
        expect(params, code).toHaveProperty(name!);
    }
}
/** What a refused save lists. */
const refused = async (work: Promise<unknown>) => {
    const error = (await work.then(
        () => ({}),
        (e: unknown) => e,
    )) as { code?: string; extra?: { problems?: Array<{ path: string; code?: string; message: string }> } };
    expect(error.code).toBe('dashboards.invalid');
    error.extra!.problems!.forEach(worded);
    return error.extra!.problems!;
};
const codes = async (work: Promise<unknown>) => (await refused(work)).map((p) => `${p.path} ${p.code}`);
const create = (f: World, definition: unknown, who: string | DataWriter = 'alice') =>
    f.dashboards.create(who, { definition });
const update = (
    f: World,
    { dashboard: { id, version } }: DashboardResponse,
    definition: unknown,
    who: string | DataWriter = 'alice',
    repick?: string[],
) => f.dashboards.update(who, id, { baseVersion: version, definition, ...(repick ? { repick } : {}) });
/** The dashboard as a client draws it. */
const shown = (f: World, { dashboard }: DashboardResponse, who = 'alice', whole = false) =>
    f.dashboards.shown(who, dashboard, whole);
/** Published to everyone through the store: publishing metrics with it comes later. */
const goLive = (f: World, { dashboard: { id } }: DashboardResponse) =>
    f.db.prepare("UPDATE dashboards SET status = 'published', spaceId = 'team' WHERE id = ?").run(id);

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
    // Nobody is told the id, not even by the conflict a stale save f.dashboards.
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
    const saved = await create(f, good);
    expect(saved.dashboard.version).toBe(1);
    expect((await shown(f, saved)).metrics).toMatchObject({ details: { regions: ['gross_sales', 'refunds'] } });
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
    expect(await codes(update(f, saved, sales(), f.socio))).toEqual(['$.metrics.gross_sales metric_unread']);
});

describe('an unsaved dashboard, tried', () => {
    const paid = [
        {
            id: 'p1',
            amount_cents: 1000,
            kind: 'charge',
            region: 'West',
            is_test: false,
            paid_on: '2025-11-02T12:00:00Z',
        },
        {
            id: 'p2',
            amount_cents: 200,
            kind: 'refund',
            region: 'West',
            is_test: false,
            paid_on: '2025-11-03T12:00:00Z',
        },
    ];
    const window = { between: ['2025-11-01', '2025-11-30'] };
    const naming = (metric: string) =>
        dashboard({ one: tiles({ metric, window }, metric) }, { metrics: { [metric]: { version: 1 } } });
    const totals = ({ blocks }: { blocks: DashboardRunResponse['blocks'] }) =>
        (blocks.one as { result: SpecResult }).result.totals;

    it('shows its owner a draft metric as it counts now, says it is one, and keeps nothing', async () => {
        const f = await fixture(paid);
        const metric = await make(f, flow(f.sales));
        const first = await f.dashboards.preview('alice', naming('gross_sales'));
        expect(totals(first)).toEqual({ gross_sales: 1000 });
        expect(first.draftMetrics).toEqual(['gross_sales']);
        const refunded = { ...refunds(f.sales), metric: 'gross_sales' };
        await f.service.save('alice', 'gross_sales', {
            version: 1,
            baseRevision: metric.revision!,
            definition: refunded,
        });
        expect(totals(await f.dashboards.preview('alice', naming('gross_sales')))).toEqual({ gross_sales: 200 });
        expect(f.ids()).toEqual([]);
        expect((await f.dashboards.list('alice')).dashboards).toEqual([]);
        // One that names none is a dashboard without metrics, as it is to a save.
        await expect(f.dashboards.preview('alice', { ...plain(f.sales), metrics: {} })).resolves.toBeDefined();
        // Published, it is a figure like any other.
        await published(f, refunds(f.sales));
        expect(await f.dashboards.preview('alice', naming('refunds'))).not.toHaveProperty('draftMetrics');
    });

    it('refuses someone else’s draft in the words for one that isn’t there', async () => {
        const f = await fixture(paid);
        const tried = (metric: string) => refused(f.dashboards.preview('bob', naming(metric)));
        const missing = (metric: string) => [
            {
                path: `$.metrics.${metric}`,
                code: 'metric_missing',
                message: `There is no version 1 of a metric "${metric}" that you can use.`,
                params: { name: metric, version: 1 },
            },
        ];
        expect(await tried('gross_sales')).toEqual(missing('gross_sales'));
        // Alice's, over data Bob reads: that it is there, whose it is and what it counts is hers to tell.
        await make(f, flow(f.sales));
        await make(f, refunds(f.sales));
        expect(await tried('gross_sales')).toEqual(missing('gross_sales'));
        // His own ratio over hers says no more.
        await stored(f, rate(), 'bob');
        expect(await tried('refund_rate')).toEqual(missing('refund_rate'));
    });

    describe('on a plugin’s page', () => {
        const onPage = { unreadable: 'blocks' } as const;
        const table = (metric: string, detail = metric) => ({
            type: 'table',
            title: 'Regions',
            query: { metric, window, groupBy: ['region'] },
            label: { column: 'region', label: 'Region' },
            columns: [{ column: metric }],
            detail: { query: { metric: detail, window, bucket: 'month' } },
        });
        const page = (blocks: Json, metrics: string[]) =>
            dashboard(blocks, { metrics: Object.fromEntries(metrics.map((name) => [name, { version: 1 }])) });

        it('stops only the blocks whose metric the person can’t use, whether it is there or not', async () => {
            const f = await fixture(paid);
            await published(f, flow(f.sales));
            // One Bob can't read, a draft of Alice's over data he reads, and none.
            await published(f, flow(f.ledger, 'fees', { value: 'charges', dimensions: ['region', 'kind'] }));
            await make(f, refunds(f.sales));
            const hidden = ['fees', 'refunds', 'nothing'];
            const blocks = {
                sales: tiles({ metric: 'gross_sales', window }, 'gross_sales'),
                ...Object.fromEntries(hidden.map((name) => [name, tiles({ metric: name, window }, name)])),
                same: { ...tiles({}, 'refunds'), query: { block: 'refunds' } },
                both: tiles({ metrics: ['gross_sales', 'nothing'], window }, 'gross_sales'),
            };
            const definition = page(blocks, ['gross_sales', ...hidden]);
            const bobs = await f.dashboards.preview('bob', definition, undefined, onPage);
            expect(bobs.blocks.sales).toMatchObject({ result: { totals: { gross_sales: 1000 } } });
            const stopped = (source: string) => ({ status: 'no_access', source });
            expect(bobs.blocks).toMatchObject({
                fees: stopped('fees'),
                refunds: stopped('refunds'),
                nothing: stopped('nothing'),
                same: stopped('refunds'),
                both: stopped('nothing'),
            });
            // Nothing of the hidden ones but the names the page wrote.
            const told = JSON.stringify(bobs);
            expect(told).toContain('Gross sales');
            for (const words of ['Refunds', f.ledger, 'draftMetrics']) {
                expect(told).not.toContain(words);
            }
            // The page draws the metrics filled in, as any dashboard's are.
            expect(readDashboardDefinition(bobs.definition)).toEqual(bobs.definition);
            const alices = await f.dashboards.preview('alice', definition, undefined, onPage);
            expect(alices.blocks.refunds).toMatchObject({ result: { totals: { refunds: 200 } } });
            expect(alices.draftMetrics).toEqual(['refunds']);
            // Which are drafts is for who has metrics, though this one is her own.
            f.flag.without = ['alice'];
            const without = await f.dashboards.preview('alice', definition, undefined, onPage);
            expect(without.blocks.refunds).toMatchObject({ result: { totals: { refunds: 200 } } });
            expect(without).not.toHaveProperty('draftMetrics');
        });

        it('opens a row, unless its table or its detail has one they can’t use', async () => {
            const f = await fixture(paid);
            await published(f, flow(f.sales));
            const blocks = {
                a: table('gross_sales'),
                b: table('gross_sales', 'nothing'),
                c: table('nothing', 'gross_sales'),
            };
            const definition = page(blocks, ['gross_sales', 'nothing']);
            const run = await f.dashboards.preview('bob', definition, undefined, onPage);
            expect(run.blocks).toMatchObject({ a: { status: 'ok' }, b: { status: 'ok' }, c: { status: 'no_access' } });
            const opened = async (block: string, row = '["West"]') =>
                (await f.dashboards.previewDetail('bob', definition, { block, row }, 'blocks')).answer;
            expect(await opened('a')).toMatchObject({ result: { totals: { gross_sales: 1000 } } });
            for (const block of ['b', 'c']) {
                expect(await opened(block)).toEqual({ status: 'no_access', source: 'nothing' });
            }
            await expect(opened('a', '["Nowhere"]')).rejects.toMatchObject({ status: 404 });
        });

        it('tells nothing of a metric whose data the person stops reading while it is read', async () => {
            const f = await fixture(paid);
            await published(f, flow(f.sales));
            const definition = page({ a: table('gross_sales') }, ['gross_sales']);
            const real = f.specs.run;
            const during = async <T>(ask: () => Promise<T>) => {
                let reads = 0;
                f.specs.run = async (...asked) => {
                    const answer = await real(...asked);
                    if (!reads++) {
                        await f.share(f.sales, false);
                    }
                    return answer;
                };
                const answer = await ask();
                f.specs.run = real;
                expect(reads).toBeGreaterThan(0);
                await f.share(f.sales);
                return answer;
            };
            const run = await during(() => f.dashboards.preview('bob', definition, undefined, onPage));
            expect(run.blocks).toEqual({ a: { status: 'no_access', source: 'gross_sales' } });
            const row = { block: 'a', row: '["West"]' };
            const opened = await during(() => f.dashboards.previewDetail('bob', definition, row, 'blocks'));
            expect(opened.answer).toEqual({ status: 'no_access', source: 'gross_sales' });
            for (const words of ['Gross sales', f.sales, 'payments']) {
                expect(JSON.stringify([run, opened])).not.toContain(words);
            }
        });

        it('goes on when a metric they can’t use has the name of a table on the page', async () => {
            const f = await fixture(paid);
            await published(f, flow(f.sales));
            const blocks = {
                a: table('gross_sales', 'payments'),
                b: table('payments', 'gross_sales'),
                c: tiles({ metric: 'pay', window }, 'pay'),
                d: tiles({ source: 'pay', measures: [{ name: 'n', op: 'count' }] }, 'n', { label: 'Payments' }),
            };
            const definition = {
                ...page(blocks, ['gross_sales', 'payments', 'pay']),
                sources: { pay: { dataset: f.sales, table: 'payments' } },
            };
            const run = await f.dashboards.preview('bob', definition, undefined, onPage);
            expect(run.blocks).toMatchObject({
                a: { status: 'ok' },
                b: { status: 'no_access', source: 'payments' },
                c: { status: 'no_access', source: 'pay' },
                d: { status: 'ok' },
            });
            const row = { block: 'a', row: '["West"]' };
            const { answer } = await f.dashboards.previewDetail('bob', definition, row, 'blocks');
            expect(answer).toEqual({ status: 'no_access', source: 'payments' });
        });

        it('refuses a page put together wrong, whoever can use its metrics', async () => {
            const f = await fixture(paid);
            await published(f, flow(f.ledger));
            const two = { ...tiles({}, ''), tiles: [{ measure: 'gross_sales', highlight: true }] };
            const query = { metric: 'gross_sales', window };
            const good = tiles(query, 'gross_sales');
            const wrong = [
                { ...page({ a: good, b: good }, ['gross_sales']), layout: { rows: [{ blocks: ['a'] }] } },
                page({ a: { ...two, query, tiles: [...two.tiles, ...two.tiles] } }, ['gross_sales']),
                page({ a: good, b: { ...good, query: { block: 'nowhere' } } }, ['gross_sales']),
                // Names alone say these: a split twice, a column nothing gives, in a table's query and in its detail's.
                ...[
                    { groupBy: ['region', 'region'] },
                    { groupBy: ['region'], sort: [{ field: 'nothing', dir: 'asc' }] },
                    { groupBy: ['region', 'gross_sales'] },
                ].flatMap((more) => {
                    const shown = table('gross_sales');
                    const asked = { ...query, ...more };
                    return [
                        page({ a: { ...shown, query: asked } }, ['gross_sales']),
                        page({ a: { ...shown, detail: { query: asked } } }, ['gross_sales']),
                    ];
                }),
                page({ a: { ...table('gross_sales'), columns: [{ column: 'nothing', label: 'N' }] } }, ['gross_sales']),
                page({ a: tiles(query, 'nothing', { label: 'N' }) }, ['gross_sales']),
                page({ a: { ...table('gross_sales'), detail: { query, label: { column: 'nothing', label: 'N' } } } }, [
                    'gross_sales',
                ]),
                {
                    ...page({ a: good }, ['gross_sales']),
                    sources: Object.fromEntries(
                        Array.from({ length: 11 }, (_, i) => [`s${i}`, { dataset: f.sales, table: 'payments' }]),
                    ),
                },
            ];
            for (const definition of wrong) {
                const [alices, bobs] = await Promise.all(
                    ['alice', 'bob'].map((who) => refused(f.dashboards.preview(who, definition, undefined, onPage))),
                );
                expect(alices!.length, JSON.stringify(definition)).toBeGreaterThan(0);
                expect(bobs).toEqual(alices);
                f.flag.without = ['alice'];
                expect(await refused(f.dashboards.preview('alice', definition, undefined, onPage))).toEqual(alices);
                f.flag.without = [];
            }
            // Ten tables of its own are allowed, whatever the metric he can't use reads.
            const ten = Array.from({ length: 10 }, (_, i) => [`s${i}`, { dataset: f.sales, table: `t${i}` }]);
            const full = { ...page({ a: good }, ['gross_sales']), sources: Object.fromEntries(ten) };
            const { blocks } = await f.dashboards.preview('bob', full, undefined, onPage);
            expect(blocks).toEqual({ a: { status: 'no_access', source: 'gross_sales' } });
            // The table of one he can use is the eleventh, also in a query that has the other as well.
            await published(f, { ...refunds(f.sales), dimensions: [] });
            const mixed = { metrics: ['refunds', 'gross_sales'], window };
            const split = { ...table('refunds'), query: { ...mixed, groupBy: ['region'] } };
            for (const more of [{ a: tiles(mixed, 'refunds') }, { a: split }]) {
                const eleven = { ...page(more, ['refunds', 'gross_sales']), sources: Object.fromEntries(ten) };
                const problems = await refused(f.dashboards.preview('bob', eleven, undefined, onPage));
                const message = 'Use at most 10 tables: this page reads 11, the tables of its metrics included.';
                expect(problems).toContainEqual(expect.objectContaining({ code: 'sources_max', message }));
            }
        });

        describe('beside an ordinary block', () => {
            const RETAKEN = { label: 'Other sales', dimensions: ['kind'] };
            /** A change to the tables themselves, in the dataset's own file. */
            const sql = (f: World, statement: string) => {
                const db = new DatabaseSync(f.data.datasetPath({ id: f.sales, ownerUserId: 'alice' }));
                db.exec(statement);
                db.close();
            };
            /** What happens to the metric once the page names it, and how its block then answers Bob. */
            const cases: Array<[string, (f: World) => Promise<unknown>, Json]> = [
                ['never was', async () => {}, { status: 'no_access', source: 'gross_sales' }],
                [
                    'is over data they can’t read',
                    (f) => published(f, flow(f.ledger)),
                    { status: 'no_access', source: 'gross_sales' },
                ],
                [
                    'is someone else’s draft',
                    (f) => make(f, flow(f.sales)),
                    { status: 'no_access', source: 'gross_sales' },
                ],
                [
                    'was archived',
                    async (f) => {
                        await published(f, flow(f.sales));
                        await f.service.archive('alice', 'gross_sales', { baseRevision: 2 });
                    },
                    { status: 'ok', result: { totals: { gross_sales: 1000 } } },
                ],
                [
                    'was discarded, and its name given to one that splits otherwise',
                    async (f) => {
                        await make(f, flow(f.sales));
                        await f.service.discard('alice', 'gross_sales', { version: 1, baseRevision: 1 });
                        await published(f, flow(f.sales, 'gross_sales', RETAKEN));
                    },
                    { status: 'error', code: 'dataspace.spec_problems' },
                ],
                [
                    'lost a column it reads',
                    async (f) => {
                        await published(f, flow(f.sales));
                        await sql(f, 'ALTER TABLE payments RENAME COLUMN is_test TO tested');
                    },
                    { status: 'error', code: 'dataspace.spec_problems' },
                ],
                [
                    'lost its amounts',
                    async (f) => {
                        await published(f, flow(f.sales));
                        await sql(f, 'ALTER TABLE payments RENAME COLUMN amount_cents TO amount');
                    },
                    { status: 'error', code: 'dashboards.figure_changed' },
                ],
                [
                    'lost its table',
                    async (f) => {
                        await published(f, flow(f.sales));
                        await sql(f, 'ALTER TABLE payments RENAME TO payments_before');
                    },
                    { status: 'error', code: 'dashboards.figure_changed' },
                ],
                [
                    'lost its dataset',
                    async (f) => {
                        await published(f, flow(f.sales));
                        f.data.deleteDataset('alice', f.sales);
                    },
                    { status: 'no_access', source: 'gross_sales' },
                ],
            ];
            it.each(cases)('stops at most its own block when the metric %s', async (_, happens, answer) => {
                for (const without of [[], ['bob']]) {
                    const f = await fixture(paid);
                    f.flag.without = without;
                    const notes = f.data.createDataset('alice', { name: 'Acme notes' }).id;
                    f.data.setGrant('alice', { dotId: f.dotId, datasetId: notes, access: 'write' });
                    const columns = [{ name: 'id', type: 'TEXT' as const, primaryKey: true }];
                    await f.data.write(f.socio, notes, { op: 'create_table', input: { table: 'notes', columns } });
                    await f.data.write(f.socio, notes, { op: 'insert', table: 'notes', rows: [{ id: 'n1' }] });
                    await f.share(notes);
                    await happens(f);
                    const definition = {
                        ...page(
                            {
                                metric: table('gross_sales'),
                                same: { ...tiles({}, 'gross_sales'), query: { block: 'metric' } },
                                notes: tiles({ source: 'notes', measures: [{ name: 'n', op: 'count' }] }, 'n', {
                                    label: 'Notes',
                                }),
                            },
                            ['gross_sales'],
                        ),
                        sources: { notes: { dataset: notes, table: 'notes' } },
                    };
                    const run = await f.dashboards.preview('bob', definition, undefined, onPage);
                    expect(run.blocks.notes).toMatchObject({ status: 'ok', result: { rows: [{ values: { n: 1 } }] } });
                    expect(run.blocks.metric).toMatchObject(answer);
                    expect(run.blocks.same).toEqual(run.blocks.metric);
                    expect(readDashboardDefinition(run.definition)).toEqual(run.definition);
                    const row = { block: 'metric', row: '["West"]' };
                    const opened = await f.dashboards.previewDetail('bob', definition, row, 'blocks');
                    expect(opened.answer).toMatchObject(answer);
                    // What is wrong names what the metric is made of: for who has metrics.
                    if (without.length) {
                        expect(JSON.stringify([run.blocks, opened])).not.toMatch(/is_test|amount_cents|can be split/);
                    }
                }
            });
        });

        it('says what stops a block to who has metrics, and still refuses what is wrong with the page', async () => {
            const f = await fixture(paid);
            await published(f, flow(f.sales));
            const tried = (blocks: Json) =>
                f.dashboards.preview('bob', page(blocks, ['gross_sales', 'nothing']), undefined, onPage);
            const query = { metric: 'gross_sales', window };
            const split = { ...table('gross_sales'), query: { ...query, groupBy: ['raw'] } };
            const blocks = {
                own: { ...split, label: { column: 'raw', label: 'Raw' } },
                detail: { ...table('gross_sales'), detail: { query: { ...query, groupBy: ['raw'] } } },
                two: tiles({ metric: 'nothing', window }, 'nothing'),
            };
            const run = await tried(blocks);
            expect(run.blocks).toMatchObject({
                own: { status: 'error', code: 'dataspace.spec_problems', message: expect.stringContaining('"raw"') },
                detail: { status: 'ok' },
                two: { status: 'no_access' },
            });
            const row = { block: 'detail', row: '["West"]' };
            const definition = page(blocks, ['gross_sales', 'nothing']);
            const { answer } = await f.dashboards.previewDetail('bob', definition, row, 'blocks');
            expect(answer).toMatchObject({ status: 'error', code: 'dataspace.spec_problems' });
            // Its label is of no column its query gives, whatever the metric is.
            const problems = await refused(tried({ ...blocks, own: split }));
            expect(problems.map(({ path }) => path)).toEqual(['$.blocks.own.label.column']);
        });

        const notes = { pay: tiles({ source: 'pay', measures: [{ name: 'n', op: 'count' }] }, 'n', { label: 'N' }) };
        const counted = { status: 'ok', result: { rows: [{ values: { n: 2 } }] } };
        const beside = (f: World, blocks: Json, metrics: string[], extra: Json = {}) => ({
            ...page({ ...notes, ...blocks }, metrics),
            sources: { pay: { dataset: f.sales, table: 'payments' } },
            ...extra,
        });

        const withAndWithout = [
            ['with the flag', []],
            ['without it', ['bob']],
        ] as Array<[string, string[]]>;
        it.each(withAndWithout)('stops only the blocks over metrics that take too many checks, %s', async (_, off) => {
            const f = await fixture(paid);
            f.flag.without = off;
            await published(f, flow(f.sales));
            const filter = { field: 'region', op: 'is', value: { $param: 'region' } };
            const regions = Array.from({ length: 8 }, (_, i) => ({ value: `r${i}`, label: `Region ${i}` }));
            const names = Array.from({ length: 30 }, (_, i) => `b${i}`);
            const blocks = Object.fromEntries(
                names.map((name, i) => [
                    name,
                    tiles(
                        { metric: 'gross_sales', window: { last_n: { count: i + 1, unit: 'day' } }, filter },
                        'gross_sales',
                    ),
                ]),
            );
            const rows = Array.from({ length: 8 }, (_, i) => ({ blocks: names.slice(i * 4, i * 4 + 4) }));
            const definition = beside(f, blocks, ['gross_sales'], {
                parameters: [{ name: 'region', label: 'Region', kind: 'choice', choices: regions, default: 'r0' }],
                layout: { rows: [...rows, { blocks: ['pay'] }] },
            });
            const check = vi.spyOn(f.specs, 'validate');
            const run = await f.dashboards.preview('bob', definition, undefined, onPage);
            expect(check.mock.calls.length).toBeLessThanOrEqual(DASHBOARD_LIMITS.liveChecks);
            // The one without a metric is last on the page, and checked first.
            expect(run.blocks).toMatchObject({
                pay: counted,
                b0: { status: 'ok' },
                b29: { status: 'error', code: 'dataspace.spec_problems' },
            });
        });

        it.each(withAndWithout)(
            'takes a page of the most bytes, whatever its metrics’ words add, %s',
            async (_, off) => {
                const f = await fixture(paid);
                f.flag.without = off;
                await published(f, flow(f.sales, 'gross_sales', { label: 'S'.repeat(80) }));
                const definition = beside(f, { metric: tiles({ metric: 'gross_sales', window }, 'gross_sales') }, [
                    'gross_sales',
                ]);
                const { bytes, markdown } = DASHBOARD_LIMITS;
                const size = () => JSON.stringify(definition).length;
                for (let i = 0; size() < bytes; i++) {
                    const text = { type: 'text', title: 'Text', markdown: '' };
                    Object.assign(definition.blocks, { [`t${i}`]: text });
                    definition.layout.rows.push({ blocks: [`t${i}`] });
                    text.markdown = 'x'.repeat(Math.min(markdown, bytes - size()));
                }
                expect(size()).toBe(bytes);
                const run = await f.dashboards.preview('bob', definition, undefined, onPage);
                expect(JSON.stringify(run.definition).length).toBeGreaterThan(bytes);
                expect(run.blocks).toMatchObject({ pay: counted, metric: { status: 'ok' } });
            },
        );

        it('tells who loses metrics during a run nothing of why a block was stopped before it', async () => {
            const f = await fixture(paid);
            await published(f, flow(f.sales));
            const query = { metric: 'gross_sales', window, groupBy: ['raw'] };
            const own = { ...table('gross_sales'), query, label: { column: 'raw', label: 'Raw' } };
            const run = () => f.dashboards.preview('bob', beside(f, { own }, ['gross_sales']), undefined, onPage);
            const failed = { status: 'error', code: 'dataspace.spec_problems' };
            expect((await run()).blocks.own).toMatchObject({ ...failed, message: expect.stringContaining('"raw"') });
            const real = f.specs.run;
            f.specs.run = (...asked) => {
                f.flag.without = ['bob'];
                return real(...asked);
            };
            const { blocks } = await run();
            expect(blocks).toMatchObject({ pay: counted });
            expect(blocks.own).toEqual(failed);
        });
    });

    /** The table in the pull request that made this so (#838): every kind of block, with a metric and without. */
    describe.each(['a plugin’s page', 'a saved dashboard'])('what %s gives', (where) => {
        const saved = where === 'a saved dashboard';
        /** What a metric is made of: its fields, its measure, and what a ratio divides. */
        const WORKINGS = /charges|refunded|amount_cents|is_test|paid_on|"gross_sales"|Test orders/;
        const real = { field: 'is_test', op: 'is', value: false };
        const west = { field: 'region', op: 'is', value: { $param: 'region' } };
        const choices = ['West', 'East'].map((value) => ({ value, label: value }));
        const plainly = (more: Json = {}) => ({
            ...{ source: 'pay', filter: { all: [real, west] }, measures: [{ name: 'n', op: 'count' }], ...more },
        });
        const grid = (query: Json, column: string, detail: Json) => ({
            ...{ type: 'table', title: 'Regions', query, label: { column: 'region', label: 'Region' } },
            ...{ columns: [{ column, label: 'Figure' }], detail: { query: detail } },
        });
        const bars = (block: string, column: string) => ({
            ...{ type: 'bar', title: 'Chart', query: { block }, x: 'region', xLabel: 'Region' },
            series: [{ column, label: 'Figure' }],
        });
        const share = { metric: 'refund_rate', window, filter: west };
        const definition = (f: World) => ({
            ...dashboard(
                {
                    tile: tiles(plainly(), 'n', { label: 'N' }),
                    table: grid(plainly({ groupBy: [{ field: 'region' }] }), 'n', plainly()),
                    chart: bars('table', 'n'),
                    metric_tile: tiles(share, 'refund_rate'),
                    metric_table: grid({ ...share, groupBy: ['region'] }, 'refund_rate', { ...share, bucket: 'month' }),
                    metric_chart: bars('metric_table', 'refund_rate'),
                },
                { metrics: { refund_rate: { version: 1 } } },
            ),
            sources: { pay: { dataset: f.sales, table: 'payments' } },
            parameters: [{ name: 'region', label: 'Region', kind: 'choice', choices, default: 'West' }],
            checks: [
                {
                    name: 'real',
                    label: 'Real',
                    count: { source: 'pay', where: { ...real, value: true }, expect: 'zero' },
                },
            ],
        });
        /** Everything Bob is answered: its blocks, its check, and a row of either table opened. */
        const asked = async () => {
            const f = await fixture([...paid, { ...paid[0], id: 'p3', amount_cents: null }]);
            for (const metric of [flow(f.sales), refunds(f.sales), rate()]) {
                await published(f, metric);
            }
            const { id } = (await create(f, definition(f))).dashboard;
            goLive(f, { dashboard: { id } } as DashboardResponse);
            return { f, id };
        };
        const answers = async (
            { f, id }: Awaited<ReturnType<typeof asked>>,
            before: () => unknown = () => {},
            after: () => unknown = () => {},
        ) => {
            const once = async <T>(ask: () => Promise<T>) => {
                const run = f.specs.run;
                let first = true;
                f.specs.run = async (...args) => {
                    if (first) {
                        first = false;
                        await before();
                    }
                    return run(...args);
                };
                try {
                    return await ask();
                } finally {
                    f.specs.run = run;
                    after();
                }
            };
            const row = (block: string) => ({ block, row: '["West"]' });
            const def = definition(f);
            const open = (block: string) =>
                once(() =>
                    saved
                        ? f.dashboards.detail('bob', id, { ...row(block), fresh: true })
                        : f.dashboards.previewDetail('bob', def, { ...row(block), fresh: true }, 'blocks'),
                );
            const run = await once<Pick<DashboardRunResponse, 'blocks' | 'checks' | 'params'>>(async () =>
                saved
                    ? f.dashboards.run('bob', id, { fresh: true })
                    : f.dashboards.preview('bob', def, undefined, { unreadable: 'blocks', fresh: true }),
            );
            return { run, row: (await open('table')).answer, metric_row: (await open('metric_table')).answer };
        };
        const flags = [
            ['with the flag', false, false],
            ['without it', true, true],
            ['when they lose it meanwhile', false, true],
        ] as const;
        const setFlag = (f: World, off: boolean) => (f.flag.without = off ? ['bob'] : []);
        const PLAIN = ['tile', 'table', 'chart'];
        const METRIC = ['metric_tile', 'metric_table', 'metric_chart'];
        const of = ({ run, row, metric_row }: Awaited<ReturnType<typeof answers>>) => ({
            plain: [...PLAIN.map((name) => run.blocks[name]), row],
            metric: [...METRIC.map((name) => run.blocks[name]), metric_row],
            check: run.checks[0],
            filters: run.params,
        });

        it.each(flags)(
            'is every figure, and how one is worked out only for who has metrics: %s',
            async (_, off, end) => {
                const world = await asked();
                setFlag(world.f, off);
                const got = of(
                    await answers(
                        world,
                        () => setFlag(world.f, end),
                        () => setFlag(world.f, off),
                    ),
                );
                for (const answer of got.plain) {
                    expect(answer).toMatchObject({ status: 'ok', result: { rows: [{ values: { n: 3 } }] } });
                }
                for (const answer of got.metric) {
                    // The row without an amount is told to everyone, and which amount it is isn't.
                    const lacks = { refund_rate: [{ rows: 1 }] };
                    // Which rows they are: of a block's own total, as nothing but a text that shows no part of it.
                    const [one] = (answer as { result: SpecResult }).result.totalsMissing!.refund_rate!;
                    const isRow = answer === got.metric.at(-1);
                    expect(one!.question ?? '').toMatch(isRow ? /^$/ : /^[0-9a-f]{32}$/);
                    expect(answer).toMatchObject({ result: { totals: { refund_rate: 0.2 }, totalsMissing: lacks } });
                    (end ? expect(JSON.stringify(answer)).not : expect(JSON.stringify(answer))).toMatch(WORKINGS);
                }
                expect(got.check).toMatchObject({ status: 'pass' });
                expect(got.filters).toEqual({ region: 'West' });
            },
        );

        it.each(flags)('is what went wrong, and a metric’s only for who has metrics: %s', async (_, off, end) => {
            const world = await asked();
            const { f } = world;
            setFlag(f, off);
            const db = new DatabaseSync(f.data.datasetPath({ id: f.sales, ownerUserId: 'alice' }));
            const name = (from: string, to: string) => db.exec(`ALTER TABLE payments RENAME COLUMN ${from} TO ${to}`);
            const got = of(
                await answers(
                    world,
                    () => (name('is_test', 'tested'), setFlag(f, end)),
                    () => (name('tested', 'is_test'), setFlag(f, off)),
                ),
            );
            db.close();
            const failed = { status: 'error', code: 'dataspace.spec_problems' };
            const told = { ...failed, message: expect.stringContaining('is_test') };
            got.plain.forEach((answer) => expect(answer).toEqual(told));
            got.metric.forEach((answer) => expect(answer).toEqual(end ? failed : told));
            expect(got.check).toMatchObject({ status: 'unknown', reasonCode: 'query_failed' });
        });

        it.each(flags)('is that there is nothing for them where they can’t read the data: %s', async (_, off, end) => {
            const world = await asked();
            const { f } = world;
            setFlag(f, off);
            const got = of(
                await answers(
                    world,
                    async () => {
                        await f.share(f.sales, false);
                        setFlag(f, end);
                    },
                    () => setFlag(f, off),
                ),
            );
            for (const answer of [...got.plain, ...got.metric]) {
                expect(answer).toEqual({ status: 'no_access', source: expect.any(String) });
            }
            expect(got.check).toMatchObject({ status: 'unknown', reasonCode: 'no_access' });
            // A saved dashboard's say something of the data, but to who may change it; a page wrote its own.
            expect(got.filters).toEqual(saved && end ? {} : { region: 'West' });
            expect(JSON.stringify(got)).not.toMatch(WORKINGS);
        });

        it.each(['is missing', 'is in use'])('goes on beside a metric whose dataset’s file %s', async (how) => {
            const f = await fixture(paid);
            await published(f, flow(f.ledger));
            await f.share(f.ledger);
            const blocks = { metric: tiles(month, 'gross_sales'), notes: plain(f.sales).blocks.sales };
            const both = { ...plain(f.sales), ...dashboard(blocks, { metrics: { gross_sales: { version: 1 } } }) };
            both.sources = plain(f.sales).sources;
            const made = await create(f, both);
            goLive(f, made);
            const file = f.data.datasetPath({ id: f.ledger, ownerUserId: 'alice' });
            const db = new DatabaseSync(file);
            if (how === 'is missing') {
                rmSync(file);
            } else {
                db.exec('BEGIN EXCLUSIVE');
            }
            const got = saved
                ? await f.dashboards.run('bob', made.dashboard.id, {})
                : await f.dashboards.preview('bob', both, undefined, { unreadable: 'blocks' });
            expect(got.blocks).toMatchObject({ metric: { status: 'error' }, notes: { status: 'ok' } });
            if (saved) {
                const { answer } = await f.dashboards.read('bob', made.dashboard.id);
                expect(await f.dashboards.shown('bob', answer.dashboard, false)).toMatchObject({ title: 'Acme' });
            }
            db.close();
        });
    });

    it('is refused a metric as any unknown field without the flag', async () => {
        const f = await fixture(paid);
        await published(f, flow(f.sales));
        f.flag.on = false;
        const saved = await codes(create(f, naming('gross_sales')));
        expect(await codes(f.dashboards.preview('alice', naming('gross_sales')))).toEqual(saved);
        expect(saved.join()).not.toContain('metric_missing');
        // A plugin's page isn't theirs to write: it shows its figures, as a dashboard others published does.
        const page = await f.dashboards.preview('alice', naming('gross_sales'), undefined, { unreadable: 'blocks' });
        expect(totals(page)).toEqual({ gross_sales: 1000 });
    });

    it('says nothing of how a figure is worked out to who loses metrics meanwhile, and runs nothing unsaved for them', async () => {
        const f = await fixture(paid);
        await published(f, flow(f.sales));
        const region = { metric: 'gross_sales', window, groupBy: ['region'] };
        const table = {
            type: 'table',
            title: 'Regions',
            query: region,
            label: { column: 'region', label: 'Region' },
            columns: [{ column: 'gross_sales' }],
            detail: { query: { metric: 'gross_sales', window, bucket: 'day' } },
        };
        const { id } = (await create(f, dashboard({ one: table }, { metrics: { gross_sales: { version: 1 } } })))
            .dashboard;
        const real = f.specs.run;
        const during = async (ask: () => Promise<unknown>) => {
            f.flag.on = true;
            let reads = 0;
            f.specs.run = async (...asked) => {
                const answer = await real(...asked);
                reads++;
                f.flag.on = false;
                return answer;
            };
            const error = await ask().then(
                (answer) => answer,
                (e: unknown) => e,
            );
            f.specs.run = real;
            expect(reads).toBeGreaterThan(0);
            return error;
        };
        const gone = {
            status: 404,
            message: 'This dashboard isn’t available. It may have been deleted, or it isn’t shared with you.',
        };
        // The dashboard itself is drawn as before.
        expect(await during(() => f.dashboards.run('alice', id, {}))).toMatchObject({
            blocks: { one: { status: 'ok' } },
        });
        const opened = () => f.dashboards.detail('alice', id, { block: 'one', row: '["West"]' });
        expect(await during(opened)).toMatchObject({ answer: { status: 'ok' } });
        const explained = () => f.dashboards.explain('alice', id, { block: 'one', metric: 'gross_sales' });
        expect(await during(explained)).toMatchObject(gone);
        const listed = () => f.dashboards.explainRows('alice', id, { block: 'one', metric: 'gross_sales' });
        expect(await during(listed)).toMatchObject(gone);
        const definition = dashboard({ one: table }, { metrics: { gross_sales: { version: 1 } } });
        const row = { block: 'one', row: '["West"]' };
        const unsaved = () => f.dashboards.preview('alice', definition);
        const refusedNow = await during(unsaved);
        expect(refusedNow).toMatchObject({ code: 'dashboards.invalid' });
        expect(refusedNow).toEqual(await unsaved().catch((e: unknown) => e));
        // A plugin's page is drawn as the dashboard is.
        const onPage = () => f.dashboards.preview('alice', definition, undefined, { unreadable: 'blocks' });
        expect(await during(onPage)).toMatchObject({ blocks: { one: { status: 'ok' } } });
        const onRow = () => f.dashboards.previewDetail('alice', definition, row, 'blocks');
        expect(await during(onRow)).toMatchObject({ answer: { status: 'ok' } });
    });
});

it('keeps an archived metric where it was, and takes it nowhere new', async () => {
    const f = await fixture();
    await published(f, flow(f.sales));
    const saved = await create(f, sales());
    await f.service.archive('alice', 'gross_sales', { baseRevision: 2 });
    expect((await update(f, saved, { ...sales(), title: 'Still here' })).dashboard.version).toBe(2);
    expect(await codes(create(f, sales()))).toEqual(['$.metrics.gross_sales metric_archived']);
    // A check says what the save would: over the dashboard that has it already, it is fine.
    const check = async (over?: string, who = 'alice') =>
        (await f.dashboards.validate(who, sales(), over)).problems.map(({ code }) => code);
    expect(await check()).toEqual(['metric_archived']);
    expect(await check(saved.dashboard.id)).toEqual([]);
    await expect(check(saved.dashboard.id, 'bob')).rejects.toMatchObject({ status: 404 });
});

it('refuses a new use of a metric whose columns say another unit', async () => {
    const f = await fixture();
    await published(f, flow(f.sales));
    const saved = await create(f, sales());
    await f.declare(f.sales, 'amount_cents', { kind: 'currency', settings: { currency: 'EUR', minorUnits: true } }, 1);
    expect(await codes(create(f, sales()))).toEqual(['$.metrics.gross_sales metric_unit_changed']);
    // The owner of a draft has only to save it again: there is no version to confirm.
    const g = await fixture();
    await make(g, flow(g.sales));
    await g.declare(g.sales, 'amount_cents', { kind: 'currency', settings: { currency: 'EUR', minorUnits: true } }, 1);
    expect(await codes(create(g, sales()))).toEqual(['$.metrics.gross_sales metric_draft_unit_changed']);
    // Another block of a dashboard that has it already can still be changed.
    expect((await update(f, saved, { ...sales(), title: 'Changed' })).dashboard.version).toBe(2);
});

it('never takes another metric for the one it was saved over', async () => {
    const f = await fixture();
    await make(f, flow(f.sales));
    const saved = await create(f, sales());
    await f.service.discard('alice', 'gross_sales', { version: 1, baseRevision: 1 });
    expect(await codes(update(f, saved, sales()))).toEqual(['$.metrics.gross_sales metric_gone']);
    await make(f, flow(f.sales, 'gross_sales', { meaning: 'Something else.' }));
    expect(await codes(update(f, saved, sales()))).toEqual(['$.metrics.gross_sales metric_gone']);
    // A dashboard that never had the other one may name this one.
    expect((await create(f, sales())).dashboard.version).toBe(1);
});

describe('where others see it', () => {
    const over = (metric: string, version = 1) =>
        dashboard({ one: tiles({ ...month, metric }, metric) }, { metrics: { [metric]: { version } } });
    const codes = async (work: Promise<unknown>) =>
        ((await refused(work)) as Array<{ code?: string }>).map(({ code }) => code);
    const now = async (f: World, { dashboard: { id } }: DashboardResponse) =>
        (await f.dashboards.read('alice', id)).answer.dashboard;
    /** Something else that happens once the checks passed, and once. */
    const meanwhile = (f: World, work: () => Promise<unknown>) => {
        f.meanwhile.run = async () => {
            delete f.meanwhile.run;
            await work();
        };
    };
    /** A published dashboard in no Space, over a published metric. */
    const live = async () => {
        const f = await fixture();
        await published(f, flow(f.sales));
        const made = await f.dashboards.publish('alice', (await create(f, sales())).dashboard.id);
        expect(made.dashboard).toMatchObject({ status: 'published', version: 2 });
        return { f, made };
    };

    it('publishes, saves and shares one over published metrics, which others then read', async () => {
        const { f, made } = await live();
        const saved = await update(f, made, { ...sales(), title: 'Renamed' });
        expect(saved.dashboard).toMatchObject({ title: 'Renamed', version: 3 });
        const { id } = saved.dashboard;
        await f.dashboards.share('alice', id, { baseVersion: 3, spaceId: 'team' });
        expect((await f.dashboards.run('bob', id, { fresh: true })).blocks.sales).toMatchObject({ status: 'ok' });
        // Pressed again: as it is.
        const again = await f.dashboards.publish('alice', id, { baseVersion: 1 });
        expect(again.dashboard).toMatchObject({ status: 'published', version: 4 });
    });

    it('takes no quarter as a default and no automatic step yet, on any way of saving, though it runs them', async () => {
        const f = await fixture();
        await published(f, flow(f.sales));
        const range = { name: 'range', label: 'Dates', kind: 'window', default: 'previous_quarter', remember: 'url' };
        for (const usual of [sales(), plain(f.sales)]) {
            const quarterly = { ...usual, parameters: [range] };
            const no = ['window_not_saved'];
            expect(await codes(create(f, quarterly))).toEqual(no);
            expect((await f.dashboards.validate('alice', quarterly)).problems).toHaveLength(1);
            const made = await create(f, usual);
            const { id } = made.dashboard;
            expect(await codes(update(f, made, quarterly))).toEqual(no);
            // One is stored all the same, by a later release that saves them and was then taken back.
            const store = (definition: Json) =>
                f.db.prepare('UPDATE dashboards SET definition = ? WHERE id = ?').run(JSON.stringify(definition), id);
            store(quarterly);
            expect(await codes(f.dashboards.publish('alice', id))).toEqual(no);
            store(usual);
            const live = await f.dashboards.publish('alice', id);
            expect(await codes(update(f, live, quarterly))).toEqual(no);
            store(quarterly);
            const to = { baseVersion: live.dashboard.version, spaceId: 'team' };
            expect(await codes(f.dashboards.share('alice', id, to))).toEqual(no);
            expect((await f.dashboards.run('alice', id, {})).params).toEqual({ range: 'previous_quarter' });
            expect((await f.dashboards.preview('alice', quarterly)).params).toEqual({ range: 'previous_quarter' });
        }
        // With drafts that would go live with it: the review says so, and none of it does.
        await make(f, refunds(f.ledger));
        const { id } = (await create(f, over('refunds'))).dashboard;
        const chart = {
            type: 'bar',
            title: 'Refunds',
            xLabel: 'When',
            series: [{ column: 'refunds', label: 'Refunds' }],
        };
        const automatic = { ...chart, query: { ...month, metric: 'refunds', bucket: 'auto' } };
        const metrics = { refunds: { version: 1 } };
        for (const [definition, code] of [
            [{ ...over('refunds'), parameters: [range] }, 'window_not_saved'],
            [dashboard({ one: automatic }, { metrics }), 'auto_step_not_saved'],
        ] as const) {
            expect(await codes(create(f, definition))).toEqual([code]);
            f.db.prepare('UPDATE dashboards SET definition = ? WHERE id = ?').run(JSON.stringify(definition), id);
            const { review, problems } = await f.dashboards.review('alice', id);
            expect(problems).toMatchObject([{ code }]);
            expect(await codes(f.dashboards.publish('alice', id, { review }))).toEqual([code]);
            expect((await f.dashboards.read('alice', id)).answer.dashboard.status).toBe('draft');
            expect((await f.service.read('alice', 'refunds')).metric.status).toBe('draft');
        }
    });

    it('asks for dates on a new check of every date once what it marks follows the range, and lets an old one be', async () => {
        const f = await fixture();
        await published(f, flow(f.sales));
        const range = { name: 'range', label: 'Dates', kind: 'window', default: 'this_month', remember: 'url' };
        const share = { source: 'pay', where: { field: 'region', op: 'is_empty' }, of: { op: 'count' }, max: 0.5 };
        const check = { name: 'named', label: 'Payments have a region', share };
        const follows = { time: { field: 'paid_on' }, window: { $param: 'range' } };
        const count = { source: 'pay', measures: [{ name: 'n', op: 'count' }] };
        const marked = (block: Json, more: Json = {}) => ({
            ...dashboard({ one: { ...block, unverifiedWhen: ['named'] } }, more),
            sources: { pay: { dataset: f.sales, table: 'payments' } },
            parameters: [range],
            checks: [check],
        });
        const metrics = { metrics: { gross_sales: { version: 1 } } };
        for (const old of [
            marked(tiles({ ...count, ...follows }, 'n', { label: 'Payments' })),
            marked(tiles({ metric: 'gross_sales', window: { $param: 'range' } }, 'gross_sales'), metrics),
        ]) {
            const asked = ['check_dates'];
            expect(await codes(create(f, old))).toEqual(asked);
            expect(await f.dashboards.validate('alice', old)).toMatchObject({ ok: false });
            // It can be looked at: only a save asks.
            expect((await f.dashboards.preview('alice', old)).blocks.one).toMatchObject({ status: 'ok' });
            const dated = { ...old, checks: [{ ...check, share: { ...share, ...follows } }] };
            const made = await create(f, dated);

            // One saved before saves asked.
            const { id } = made.dashboard;
            const text = JSON.stringify(old);
            f.db.prepare('UPDATE dashboards SET definition = ? WHERE id = ?').run(text, id);
            expect(await f.dashboards.validate('alice', old, id)).toEqual({ ok: true, problems: [] });
            const saved = await update(f, made, { ...old, title: 'Renamed' });
            const stricter = { ...old, checks: [{ ...check, share: { ...share, max: 0.1 } }] };
            expect(await codes(update(f, saved, stricter))).toEqual(asked);
            const { review, problems } = await f.dashboards.review('alice', id);
            expect(problems).toBeUndefined();
            const live = await f.dashboards.publish('alice', id, { review });
            await f.dashboards.share('alice', id, { baseVersion: live.dashboard.version, spaceId: 'team' });
        }
    });

    it('asks it of a check over the table of any metric the block shows, and of either part of a ratio', async () => {
        const f = await fixture();
        await published(f, flow(f.sales));
        await published(f, refunds(f.ledger));
        await published(f, rate());
        const range = { name: 'range', label: 'Dates', kind: 'window', default: 'this_month', remember: 'url' };
        const over = (names: string[], dataset: string) => {
            const query = {
                ...(names.length > 1 ? { metrics: names } : { metric: names[0] }),
                window: { $param: 'range' },
            };
            const share = { source: 'rows', where: { field: 'region', op: 'is_empty' }, of: { op: 'count' }, max: 0.5 };
            const one = { ...tiles(query, names[0]!), unverifiedWhen: ['named'] };
            return {
                ...dashboard({ one, two: { ...tiles({ block: 'one' }, names[0]!), unverifiedWhen: ['shared'] } }),
                sources: { rows: { dataset, table: 'payments' } },
                metrics: Object.fromEntries(names.map((name) => [name, { version: 1 }])),
                parameters: [range],
                checks: ['named', 'shared'].map((name) => ({ name, label: name, share })),
            };
        };
        const asked = ['$.checks[0].share', '$.checks[1].share'];
        for (const names of [['gross_sales', 'refunds'], ['refunds', 'gross_sales'], ['refund_rate']]) {
            for (const dataset of [f.sales, f.ledger]) {
                const { problems } = await f.dashboards.validate('alice', over(names, dataset));
                expect(
                    problems.map(({ path }) => path),
                    names.join(),
                ).toEqual(asked);
            }
        }
        expect(await f.dashboards.validate('alice', over(['gross_sales'], f.ledger))).toEqual({
            ok: true,
            problems: [],
        });
    });

    it('takes no draft live, and says which metric and what to do', async () => {
        const { f, made } = await live();
        await make(f, refunds(f.sales));
        const draft = await create(f, over('refunds'));
        await expect(f.dashboards.publish('alice', draft.dashboard.id)).rejects.toMatchObject({
            code: 'dashboards.reload_to_edit',
            extra: { reviewFirst: true },
        });
        const [saving] = await refused(update(f, made, over('refunds')));
        expect(saving).toMatchObject({
            code: 'metric_draft',
            message: expect.stringMatching(/"refunds" .*Publish the metric first, or return the dashboard to draft\.$/),
        });
        expect(await now(f, draft)).toMatchObject({ status: 'draft', version: 1 });
        expect(await now(f, made)).toMatchObject({ version: 2, definition: sales() });
        expect((await f.service.read('alice', 'refunds')).metric.status).toBe('draft');
        // Once that one is live, both go through.
        await f.service.publish('alice', 'refunds', { version: 1, baseRevision: 1 });
        await f.dashboards.publish('alice', draft.dashboard.id);
        expect((await update(f, made, over('refunds'))).dashboard.version).toBe(3);
    });

    it('holds what others don’t see yet to a new use, and leaves what they do', async () => {
        const { f, made } = await live();
        const draft = await create(f, sales());
        await f.service.archive('alice', 'gross_sales', { baseRevision: 2 });
        // The draft was saved over it while it was in use; going live is what counts.
        expect(await codes(f.dashboards.publish('alice', draft.dashboard.id))).toEqual(['metric_archived']);
        const { id } = (await update(f, made, { ...sales(), title: 'Renamed' })).dashboard;
        await f.dashboards.share('alice', id, { baseVersion: 3, spaceId: 'team' });
        // Back to a draft, others don't see it any more: publishing it is a new use again.
        await f.dashboards.returnToDraft('alice', id, { baseVersion: 4 });
        expect(await codes(f.dashboards.publish('alice', id))).toEqual(['metric_archived']);
    });

    it('writes nothing when the metric changed after the checks', async () => {
        const f = await fixture();
        await published(f, flow(f.sales));
        const other = await f.dashboards.publish('alice', (await create(f, plain(f.sales))).dashboard.id);
        const draft = await create(f, sales());
        const archive = () => f.service.archive('alice', 'gross_sales', { baseRevision: 2 });
        meanwhile(f, archive);
        expect(await codes(f.dashboards.publish('alice', draft.dashboard.id))).toEqual(['metric_archived']);
        expect(await now(f, draft)).toMatchObject({ status: 'draft', version: 1 });
        await f.service.archive('alice', 'gross_sales', { baseRevision: 3 }, false);
        meanwhile(f, () => f.service.archive('alice', 'gross_sales', { baseRevision: 4 }));
        expect(await codes(update(f, other, sales()))).toEqual(['metric_archived']);
        expect(await now(f, other)).toMatchObject({ version: 2, definition: plain(f.sales) });
    });

    it('writes nothing when a unit changed after the checks, a ratio’s part’s too', async () => {
        const f = await fixture();
        await published(f, flow(f.sales));
        await published(f, refunds(f.ledger));
        await published(f, rate());
        const other = await f.dashboards.publish('alice', (await create(f, plain(f.sales))).dashboard.id);
        let changes = 0;
        const declare = (currency: string) =>
            f.declare(
                f.ledger,
                'amount_cents',
                { kind: 'currency', settings: { currency, minorUnits: true } },
                ++changes,
            );
        for (const metric of ['refunds', 'refund_rate']) {
            const draft = await create(f, over(metric));
            for (const work of [
                () => f.dashboards.publish('alice', draft.dashboard.id),
                () => update(f, other, over(metric)),
            ]) {
                meanwhile(f, () => declare('EUR'));
                expect(await codes(work()), metric).toEqual(['metric_unit_changed']);
                await declare('USD');
            }
            expect(await now(f, draft)).toMatchObject({ status: 'draft', version: 1 });
        }
        expect(await now(f, other)).toMatchObject({ version: 2, definition: plain(f.sales) });
        // One that others see already stays as it is, and says so itself.
        const seen = await f.dashboards.publish('alice', (await create(f, over('refunds'))).dashboard.id);
        meanwhile(f, () => declare('EUR'));
        expect((await update(f, seen, { ...over('refunds'), title: 'Renamed' })).dashboard.version).toBe(3);
    });

    it('answers a conflict when the dashboard was saved after the checks', async () => {
        const f = await fixture();
        await published(f, flow(f.sales));
        const draft = await create(f, sales());
        meanwhile(f, () => update(f, draft, { ...sales(), title: 'Theirs' }));
        await expect(f.dashboards.publish('alice', draft.dashboard.id)).rejects.toMatchObject({
            code: 'dashboards.conflict',
            extra: { current: { title: 'Theirs', status: 'draft', version: 2 } },
        });
    });

    describe('with drafts of metrics', () => {
        /** A draft dashboard over a draft ratio, whose one part is a draft too and the other is published. */
        const drafted = async () => {
            const f = await fixture();
            await published(f, flow(f.sales));
            await make(f, refunds(f.ledger));
            await make(f, rate());
            const draft = await create(f, over('refund_rate'));
            const { id } = draft.dashboard;
            const review = () => f.dashboards.review('alice', id);
            const publish = (reviewed: string) =>
                f.dashboards.publish('alice', id, { baseVersion: 1, review: reviewed });
            const statuses = async () => [
                (await now(f, draft)).status,
                ...(await Promise.all(
                    ['refund_rate', 'refunds'].map(async (name) => (await f.service.read('alice', name)).metric.status),
                )),
            ];
            return { f, draft, id, review, publish, statuses };
        };
        const all = (status: string) => [status, status, status];

        it('says which of them are levels, and the save looked at to its owner alone', async () => {
            const f = await fixture();
            await published(f, flow(f.sales));
            await make(f, { ...flow(f.sales, 'open'), kind: 'balance', time: undefined });
            const both = dashboard(
                { a: tiles(month, 'gross_sales'), b: tiles({ metric: 'open' }, 'open') },
                { metrics: { gross_sales: { version: 1 }, open: { version: 1 } } },
            );
            const { id } = (await create(f, both)).dashboard;
            const said = async (who = 'alice') =>
                Object.fromEntries((await f.dashboards.review(who, id)).metrics!.map((one) => [one.metric, one]));
            const { gross_sales, open } = await said();
            const saved = async (name: string) => (await f.service.read('alice', name)).metric.revision;
            expect(open).toMatchObject({ draft: true, level: true, saved: await saved('open') });
            expect(gross_sales).toMatchObject({ saved: await saved('gross_sales') });
            expect(gross_sales).not.toHaveProperty('level');
        });

        it('shows what goes live, then publishes it all together, once', async () => {
            const { f, id, review, publish, statuses } = await drafted();
            const seen = await review();
            const part = (metric: string, label: string, more: object = {}) =>
                expect.objectContaining({
                    metric,
                    version: 1,
                    label,
                    meaning: expect.any(String),
                    ownerUserId: 'alice',
                    ...more,
                });
            expect(seen).toMatchObject({
                ...{ version: 1, spaceId: null, checks: [], mustPass: [] },
                audience: { people: 1 },
                metrics: [
                    {
                        ...{ metric: 'refund_rate', draft: true, unit: { unit: 'percent' } },
                        parts: [part('refunds', 'Refunds', { draft: true }), part('gross_sales', 'Gross sales')],
                    },
                ],
            });
            expect(seen).not.toHaveProperty('problems');
            expect(seen.metrics![0]!.parts![1]).not.toHaveProperty('draft');
            // Which version a name means is never told.
            for (const { versionId } of f.ids() as Array<{ versionId: string }>) {
                expect(JSON.stringify(seen)).not.toContain(versionId);
            }
            const metrics = [{ ...seen.metrics![0]!, figure: expect.anything() }];
            expect(await review()).toEqual({ ...seen, metrics, audience: expect.anything() });
            const done = await publish(seen.review);
            expect(done.dashboard).toMatchObject({ status: 'published', version: 2 });
            expect(await statuses()).toEqual(all('published'));
            // Pressed again, or without the answer to the first: as it is.
            expect((await publish(seen.review)).dashboard).toMatchObject({ status: 'published', version: 2 });
            expect((await f.dashboards.versions('alice', id)).versions).toHaveLength(2);
        });

        it('answers both of two presses at once as published', async () => {
            const { review, publish, statuses } = await drafted();
            const { review: seen } = await review();
            const both = await Promise.all([publish(seen), publish(seen)]);
            expect(both.map(({ dashboard: d }) => [d.status, d.version])).toEqual([
                ['published', 2],
                ['published', 2],
            ]);
            expect(await statuses()).toEqual(all('published'));
        });

        const reword = (f: World) =>
            f.service.save('alice', 'refunds', {
                version: 1,
                baseRevision: 1,
                definition: { ...refunds(f.ledger), label: 'Money back' },
            });
        it('has another revision for whatever changed, its calculation alone too', async () => {
            const { f, review } = await drafted();
            const revisions = async () => {
                const [is] = (await review()).metrics!;
                return [is!, ...is!.parts!].map(({ revision }) => revision);
            };
            const seen = await revisions();
            expect(await revisions()).toEqual(seen);
            const { exclude: _, ...counted } = refunds(f.ledger) as Json;
            await f.service.save('alice', 'refunds', { version: 1, baseRevision: 1, definition: counted });
            const now = await revisions();
            expect([now[0], now[2]]).toEqual([seen[0], seen[2]]);
            expect(now[1]).not.toBe(seen[1]);
        });

        const euros = (f: World) =>
            f.declare(
                f.ledger,
                'amount_cents',
                { kind: 'currency', settings: { currency: 'EUR', minorUnits: true } },
                1,
            );

        it.each([
            ['a draft', reword],
            [
                'the wording of a published part',
                async (f: World) =>
                    f.service.save('alice', 'gross_sales', {
                        version: 1,
                        baseRevision: 2,
                        definition: { ...flow(f.sales), meaning: 'All that came in.' },
                    }),
            ],
        ])('publishes nothing when %s changed since the review, before or after the checks', async (_, change) => {
            for (const late of [false, true]) {
                const { f, review, publish, statuses } = await drafted();
                const seen = await review();
                if (late) {
                    meanwhile(f, () => change(f));
                } else {
                    await change(f);
                }
                await expect(publish(seen.review), String(late)).rejects.toMatchObject({
                    status: 409,
                    code: 'dashboards.review_changed',
                });
                expect(await statuses()).toEqual(all('draft'));
                // Looked at again, it goes live as it is now.
                const again = await review();
                expect(again.review).not.toBe(seen.review);
                await publish(again.review);
                expect(await statuses()).toEqual(all('published'));
            }
        });

        it('publishes nothing when a unit changed, and says so in the review', async () => {
            for (const late of [false, true]) {
                const { f, review, publish, statuses } = await drafted();
                const seen = await review();
                if (late) {
                    meanwhile(f, () => euros(f));
                } else {
                    await euros(f);
                }
                await expect(publish(seen.review)).rejects.toMatchObject({
                    code: expect.stringMatching(/^dashboards\./),
                });
                expect(await statuses()).toEqual(all('draft'));
                expect((await review()).problems).toMatchObject([
                    { code: expect.any(String), path: expect.stringMatching(/^\$\.metrics\.refund/) },
                ]);
            }
        });

        /** Something that happens while Erden checks, once, and what Erden then says. */
        const whileChecked = (f: World, work: () => Promise<unknown>, answer: MetricsAnswer = { status: 'passed' }) => {
            f.erden.metrics = async () => {
                f.erden.metrics = async () => ({ status: 'passed' });
                await work();
                return answer;
            };
        };

        it('publishes nothing for someone who lost the Space while Erden checked', async () => {
            const f = await fixture();
            await make(f, flow(f.sales));
            const { dashboard: d } = await f.dashboards.create('alice', { definition: sales(), spaceId: 'team' });
            const { review: seen } = await f.dashboards.review('alice', d.id);
            whileChecked(f, async () => void f.editors.delete('alice'));
            await expect(f.dashboards.publish('alice', d.id, { review: seen })).rejects.toMatchObject({
                code: expect.stringMatching(/^dashboards\.(forbidden|not_found)$/),
            });
            f.editors.add('alice');
            expect((await f.dashboards.read('alice', d.id)).answer.dashboard.status).toBe('draft');
            expect((await f.service.read('alice', 'gross_sales')).metric.status).toBe('draft');
        });

        it('says that a draft changed while Erden checked it', async () => {
            const { f, review, publish, statuses } = await drafted();
            const seen = await review();
            whileChecked(f, () => reword(f));
            await expect(publish(seen.review)).rejects.toMatchObject({ code: 'dashboards.review_changed' });
            expect(await statuses()).toEqual(all('draft'));
        });

        it('answers as published when another press got there first, whatever Erden says of this one', async () => {
            for (const answer of [
                { status: 'busy' },
                { status: 'failed', problems: [{ metric: 'refunds', path: '$', code: 'erden_x', message: 'Not so.' }] },
            ] as MetricsAnswer[]) {
                const { f, review, publish, statuses } = await drafted();
                const seen = await review();
                whileChecked(f, () => publish(seen.review), answer);
                expect((await publish(seen.review)).dashboard).toMatchObject({ status: 'published', version: 2 });
                expect(await statuses()).toEqual(all('published'));
            }
        });

        it('takes the metrics back when the dashboard can’t be written', async () => {
            const { f, draft, review, publish, statuses } = await drafted();
            const seen = await review();
            meanwhile(f, () => update(f, draft, { ...over('refund_rate'), title: 'Theirs' }));
            await expect(publish(seen.review)).rejects.toMatchObject({
                code: 'dashboards.conflict',
                extra: { current: { title: 'Theirs', status: 'draft' } },
            });
            expect(await statuses()).toEqual(all('draft'));
            f.db.exec(
                "CREATE TRIGGER broken BEFORE UPDATE ON dashboards BEGIN SELECT RAISE(ABORT, 'disk trouble'); END",
            );
            const now = await review();
            await expect(f.dashboards.publish('alice', draft.dashboard.id, { review: now.review })).rejects.toThrow();
            f.db.exec('DROP TRIGGER broken');
            expect(await statuses()).toEqual(all('draft'));
        });

        it('says what is wrong with a draft whose table changed since, and to save it again where nothing is', async () => {
            const { f, review } = await drafted();
            const declare = (kind: string, revision: number, settings: Json = {}) =>
                f.declare(f.ledger, 'amount_cents', { kind, settings }, revision);
            const found = async () => {
                const { problems = [] } = await review();
                problems.forEach(worded);
                return problems.map(({ path, code, params }) => ({ path, code, params }));
            };
            await declare('number', 1);
            expect(await found()).toEqual([
                {
                    path: '$.metrics.refund_rate',
                    code: 'part_unfit',
                    params: { name: 'refunds', label: 'Refund rate' },
                },
                {
                    path: '$.metrics.refunds',
                    code: 'basis_not_money',
                    params: { label: 'Refunds' },
                },
            ]);
            // Euros now, beside the other part's dollars.
            await declare('currency', 2, { currency: 'EUR', minorUnits: true });
            expect(await found()).toMatchObject([{ path: '$.metrics.refund_rate', code: 'ratio_currencies' }]);
            // Alone, euros are as good as dollars, but not what was saved.
            const alone = await create(f, plain(f.sales));
            await declare('currency', 3, { currency: 'USD', minorUnits: true });
            const { dashboard: refundsOnly } = await update(f, alone, over('refunds'));
            await declare('currency', 4, { currency: 'EUR', minorUnits: true });
            expect((await f.dashboards.review('alice', refundsOnly.id)).problems).toMatchObject([
                { path: '$.metrics.refunds', code: 'metric_draft_unit_changed', params: { label: 'Refunds' } },
            ]);
        });

        it('still says what is wrong when one of its metrics can’t be asked about', async () => {
            const euros = { kind: 'currency', settings: { currency: 'EUR', minorUnits: true } };
            const both = dashboard(
                {
                    one: tiles({ ...month, metric: 'refunds' }, 'refunds'),
                    two: tiles({ ...month, metric: 'gross_sales' }, 'gross_sales'),
                },
                { metrics: { refunds: { version: 1 }, gross_sales: { version: 1 } } },
            );
            const world = async (publishes: boolean, who = 'alice') => {
                const f = await fixture();
                await (publishes ? published : make)(f, flow(f.sales));
                await f.share(f.ledger);
                await make(f, refunds(f.ledger), who);
                const { dashboard: made } = await create(f, both, who);
                await f.declare(f.ledger, 'amount_cents', { kind: 'number', settings: {} }, 1);
                const found = async () => {
                    const { problems = [] } = await f.dashboards.review(who, made.id);
                    problems.forEach(worded);
                    return problems.map(({ path, code }) => `${path} ${code}`);
                };
                return { f, found };
            };
            // A draft that is archived, beside one whose table changed.
            const archived = await world(false);
            await archived.f.service.archive('alice', 'gross_sales', { baseRevision: 1 });
            expect(await archived.found()).toEqual([
                '$.metrics.gross_sales metric_archived',
                '$.metrics.refunds basis_not_money',
            ]);
            // A published one whose data they can't read any more.
            const unread = await world(true, 'bob');
            await unread.f.share(unread.f.sales, false);
            expect(await unread.found()).toEqual([
                '$.metrics.gross_sales metric_unread',
                '$.metrics.refunds basis_not_money',
            ]);
            // A ratio's part, archived, and its unit changed too.
            const { f, id } = await drafted();
            await f.service.archive('alice', 'refunds', { baseRevision: 1 });
            await f.declare(f.ledger, 'amount_cents', euros, 1);
            const { problems } = await f.dashboards.review('alice', id);
            expect(problems).toMatchObject([{ path: '$.metrics.refund_rate' }]);
        });

        it('says which metric it is when its date isn’t one any more, though its unit is the same', async () => {
            const f = await fixture();
            // A text column that someone declared to hold dates, and later doesn't.
            await f.declare(f.sales, 'id', { kind: 'date', settings: {} });
            await make(f, flow(f.sales, 'gross_sales', { time: { field: 'id' } }));
            const { dashboard: made } = await create(f, sales());
            await f.declare(f.sales, 'id', { kind: 'text', settings: {} }, 1);
            const { problems = [] } = await f.dashboards.review('alice', made.id);
            problems.forEach(worded);
            expect(problems).toMatchObject([
                { path: '$.metrics.gross_sales', code: 'time_unfit', params: { label: 'Gross sales' } },
            ]);
        });

        it('hides nothing of one metric behind what is said of another, in a table, its detail or one query', async () => {
            /** Two metrics whose dates stop being dates: `gross_sales` published, `refunds` a draft. */
            const found = async (blocks: Json, broken: { draft?: true; live?: true }) => {
                const f = await fixture();
                for (const id of [f.sales, f.ledger]) {
                    await f.declare(id, 'id', { kind: 'date', settings: {} });
                }
                const time = { field: 'id' };
                await published(f, flow(f.sales, 'gross_sales', { time }));
                await make(f, { ...refunds(f.ledger), time });
                const board = dashboard(blocks, { metrics: { gross_sales: { version: 1 }, refunds: { version: 1 } } });
                const { dashboard: made } = await create(f, board);
                for (const id of [...(broken.live ? [f.sales] : []), ...(broken.draft ? [f.ledger] : [])]) {
                    await f.declare(id, 'id', { kind: 'text', settings: {} }, 1);
                }
                const { problems = [] } = await f.dashboards.review('alice', made.id);
                problems.forEach(worded);
                return problems.map(({ path, code }) => (code ? `${path} ${code}` : path));
            };
            const window = 'this_month';
            const table = (metric: string, detail: string) => ({
                ...{ type: 'table', title: 'By region' },
                query: { metric, window, groupBy: ['region'] },
                label: { column: 'region', label: 'Region' },
                columns: [{ column: metric }],
                detail: { query: { metric: detail, window, bucket: 'month' } },
            });
            const draft = '$.metrics.refunds time_unfit';
            // A sound table, and a broken draft in its detail: once, by name.
            expect(await found({ one: table('gross_sales', 'refunds') }, { draft: true })).toEqual([draft]);
            // Both broken: the published one has only what its query says.
            expect(await found({ one: table('refunds', 'gross_sales') }, { draft: true, live: true })).toEqual([
                '$.blocks.one.detail.query.metric',
                draft,
            ]);
            const together = { one: tiles({ metrics: ['gross_sales', 'refunds'], window }, 'gross_sales') };
            expect(await found(together, { draft: true, live: true })).toEqual(['$.blocks.one.query.metrics', draft]);
        });

        it('publishes nothing that Erden refuses or is too busy to check', async () => {
            const { f, review, publish, statuses } = await drafted();
            const seen = await review();
            f.erden.metrics = async () => ({ status: 'busy' });
            await expect(publish(seen.review)).rejects.toMatchObject({ status: 409, code: 'dashboards.check_again' });
            f.erden.metrics = async () => ({
                status: 'failed',
                problems: [{ metric: 'refunds', path: '$.value', code: 'erden_x', message: 'Not so.' }],
            });
            expect(await refused(publish(seen.review))).toMatchObject([
                { path: '$.metrics.refunds', message: 'Not so.', params: { label: 'Refunds' } },
            ]);
            expect(await statuses()).toEqual(all('draft'));
            // Without Erden, Socio's own checks stand.
            delete f.erden.metrics;
            await publish(seen.review);
            expect(await statuses()).toEqual(all('published'));
        });

        it('says which newer version there is, and what stops it', async () => {
            const { f, made } = await live();
            await f.service.save('alice', 'gross_sales', {
                version: 1,
                baseRevision: 2,
                definition: flow(f.sales, 'gross_sales', { exclude: undefined }),
            });
            const draft = await create(f, sales());
            const before = await f.dashboards.review('alice', draft.dashboard.id);
            expect(before.metrics![0]).not.toHaveProperty('newer');
            meanwhile(f, () => f.service.publish('alice', 'gross_sales', { version: 2, baseRevision: 3 }));
            await expect(
                f.dashboards.publish('alice', draft.dashboard.id, { review: before.review }),
            ).rejects.toMatchObject({ code: 'dashboards.review_changed' });
            const seen = await f.dashboards.review('alice', draft.dashboard.id);
            expect(seen.metrics).toMatchObject([{ version: 1, newer: 2 }]);
            expect(seen).not.toHaveProperty('problems');
            await f.dashboards.publish('alice', draft.dashboard.id, { review: seen.review });
            await f.service.archive('alice', 'gross_sales', { baseRevision: 4 });
            const other = await now(f, made);
            await f.dashboards.returnToDraft('alice', other.id, { baseVersion: other.version });
            expect((await f.dashboards.review('alice', other.id)).problems).toMatchObject([
                { code: 'metric_archived' },
            ]);
            f.editors.delete('bob');
            await expect(f.dashboards.review('bob', other.id)).rejects.toMatchObject({ status: 404 });
        });
    });
});

it('tells who may change a dashboard of a newer version, until they keep theirs', async () => {
    const f = await fixture();
    await published(f, flow(f.sales));
    const saved = await create(f, sales());
    goLive(f, saved);
    const { id } = saved.dashboard;
    const told = async (who: string) => {
        const { answer } = await f.dashboards.read(who, id);
        const { names } = (await shown(f, answer, who)).metrics!;
        const { newer } = await f.dashboards.written(who, answer.dashboard);
        return [(names.gross_sales as { newer?: unknown }).newer, newer];
    };
    const keep = (who: string, versions: Record<string, number | null>) =>
        f.dashboards.keepVersions(who, id, { keep: versions });
    /** Version `version`, over the one before; each save and each publish is a revision. */
    const publish = async (version: number, exclude: Json[]) => {
        const revision = 2 * version - 1;
        await f.service.save('alice', 'gross_sales', {
            ...{ version: version - 1, baseRevision: revision - 1 },
            definition: flow(f.sales, 'gross_sales', { exclude }),
        });
        await f.service.publish('alice', 'gross_sales', { version, baseRevision: revision });
    };
    const leave = (label: string, value: string) => ({ label, when: { field: 'region', op: 'is', value } });
    expect(await told('alice')).toEqual([undefined, {}]);
    await publish(2, [leave('North', 'north')]);
    // Anyone who may change it, and nobody who only opens it.
    expect(await told('alice')).toEqual([{ version: 2 }, { gross_sales: 2 }]);
    expect(await told('bob')).toEqual(await told('alice'));
    f.editors.delete('bob');
    expect(await told('bob')).toEqual([undefined, {}]);
    await expect(keep('bob', { gross_sales: 2 })).rejects.toMatchObject({ status: 403 });
    f.editors.add('bob');

    // One not published yet can't be kept away, nor one of a metric it doesn't use.
    await keep('alice', { gross_sales: 3 });
    await keep('alice', { refunds: 1 });
    expect(await told('alice')).toEqual([{ version: 2 }, { gross_sales: 2 }]);
    // For the person alone, beside what they last chose; a socio still says it when asked.
    await f.dashboards.saveState('alice', id, { open: {} });
    const answered = await keep('alice', { gross_sales: 2 });
    expect(JSON.stringify(answered.state)).not.toContain('2');
    expect(await told('alice')).toEqual([{ version: 2, kept: true }, { gross_sales: 2 }]);
    expect(await told('bob')).toEqual([{ version: 2 }, { gross_sales: 2 }]);

    // A release before this one saves the state without knowing the column, and it stays.
    f.db
        .prepare(
            `INSERT INTO dashboard_state(dashboardId, userId, parameters, open, updatedAt) VALUES (?, 'alice', '{}', '{"t":["1"]}', 5)
         ON CONFLICT(dashboardId, userId) DO UPDATE SET open=excluded.open, updatedAt=excluded.updatedAt`,
        )
        .run(id);
    expect((await told('alice'))[0]).toEqual({ version: 2, kept: true });

    await publish(3, [leave('South', 'south')]);
    expect(await told('alice')).toEqual([{ version: 3 }, { gross_sales: 3 }]);
    // One tab's late answer to version 2 doesn't undo another's to version 3.
    await keep('alice', { gross_sales: 3 });
    await keep('alice', { gross_sales: 2 });
    expect((await told('alice'))[0]).toEqual({ version: 3, kept: true });
    // They may take it back.
    await keep('alice', { gross_sales: null });
    expect((await told('alice'))[0]).toEqual({ version: 3 });
    await keep('alice', { gross_sales: 3 });
    // Who can't read its data isn't told, though they may change the dashboard.
    await f.share(f.sales, false);
    expect((await told('bob'))[0]).toBeUndefined();
    // Nothing may move to one that is archived.
    await f.service.archive('alice', 'gross_sales', { baseRevision: 6 });
    expect(await told('alice')).toEqual([undefined, {}]);
});

it('tells of a newer version by who reads that one’s data, whichever the dashboard’s own is over', async () => {
    const f = await fixture();
    // Bob reads the sales and not the ledger.
    const all = (dataset: string) => flow(dataset, 'net_sales', { exclude: undefined });
    await published(f, flow(f.ledger));
    await published(f, all(f.sales));
    const names = { gross_sales: { version: 1 }, net_sales: { version: 1 } };
    const blocks = { a: tiles(month, 'gross_sales'), b: tiles({ ...month, metric: 'net_sales' }, 'net_sales') };
    const saved = await create(f, dashboard(blocks, { metrics: names }));
    goLive(f, saved);
    const move = async (metric: string, definition: Json) => {
        await f.service.save('alice', metric, { version: 1, baseRevision: 2, definition });
        await f.service.publish('alice', metric, { version: 2, baseRevision: 3 });
    };
    await move('gross_sales', flow(f.sales));
    await move('net_sales', all(f.ledger));
    const { id } = saved.dashboard;
    const newerTo = async (who: string) => {
        const { answer } = await f.dashboards.read(who, id);
        const told = (await shown(f, answer, who)).metrics!.names as Record<string, { newer?: unknown }>;
        return Object.entries(told).map(([name, { newer }]) => [name, newer]);
    };
    expect(await newerTo('alice')).toEqual([
        ['gross_sales', { version: 2 }],
        ['net_sales', { version: 2 }],
    ]);
    expect(await newerTo('bob')).toEqual([
        ['gross_sales', { version: 2 }],
        ['net_sales', undefined],
    ]);
    await f.dashboards.keepVersions('bob', id, { keep: { gross_sales: 2, net_sales: 2 } });
    expect((await newerTo('bob'))[0]).toEqual(['gross_sales', { version: 2, kept: true }]);
});

it('stores what was sent, and nothing more for a dashboard without metrics than the release before takes', async () => {
    const f = await fixture();
    await published(f, flow(f.sales));
    const rows = f.db.prepare('SELECT definition FROM dashboards UNION ALL SELECT definition FROM dashboard_versions');
    const stored = () => rows.all().map((row) => JSON.parse(String(row.definition)) as unknown);
    const sent = plain(f.sales);
    for (const [on, definition] of [
        [false, sent],
        [true, sent],
        [true, { ...sent, metrics: {} }],
    ] as const) {
        f.flag.on = on;
        await create(f, definition);
    }
    expect(stored()).toEqual(Array.from({ length: 6 }, () => sent));
    stored().forEach((definition) => V0_78_0.parse(definition));
    expect(f.ids()).toEqual([]);
    // The same again makes no version, with metrics as without.
    const named = await create(f, { $schema: DASHBOARD_SCHEMA_PATH, ...sales() });
    expect(named.dashboard.definition).toEqual(sales());
    expect((await update(f, named, sales())).dashboard.version).toBe(1);
    expect(f.ids()).toHaveLength(1);
    expect(stored().filter(usesMetrics)).toEqual([sales(), sales()]);
});

it('without the flag, refuses a reference in the words for any field there isn’t', async () => {
    const f = await fixture();
    await published(f, flow(f.sales));
    const before = await create(f, plain(f.sales));
    f.flag.on = false;
    /** The same dashboard with a word nobody knows for each of ours. */
    const other = (value: unknown) => JSON.parse(JSON.stringify(value).replaceAll('metric', 'widget')) as unknown;
    const words = async (definition: unknown) => {
        const { problems } = await f.dashboards.validate('alice', definition);
        expect(await refused(create(f, definition))).toEqual(problems);
        expect(await refused(update(f, before, definition))).toEqual(problems);
        return problems;
    };
    expect(other(await words(sales()))).toEqual(await words(other(sales())));
});

it('draws one with metrics for who doesn’t have them, who may take it back or delete it but not change it', async () => {
    const f = await fixture();
    await published(f, flow(f.sales));
    const { dashboards } = f;
    const mine = async () =>
        (await dashboards.create('alice', { spaceId: 'team', definition: sales() } as never)).dashboard;
    const { id } = await mine();
    await dashboards.publish('alice', id);
    const draft = await mine();
    const personal = (await create(f, sales())).dashboard;
    const drawn = async () =>
        JSON.stringify(await dashboards.run('bob', id, {}), (key, value: unknown) =>
            ['at', 'cached'].includes(key) ? undefined : value,
        );
    const withFlag = await drawn();
    f.flag.on = false;

    // Bob sees it, with its figures, in every place it shows. Nothing says what a metric is.
    expect(await drawn()).toBe(withFlag);
    expect(withFlag).toContain('"status":"ok"');
    expect((await dashboards.list('alice')).dashboards.map((d) => d.id)).toContain(personal.id);
    const { answer } = await dashboards.read('bob', id);
    for (const edit of [false, true]) {
        expect(JSON.stringify((await dashboards.shown('bob', answer.dashboard, edit)).definition)).not.toMatch(
            /metric/i,
        );
    }
    const agents = await dashboards.written({ kind: 'user', userId: 'bob' }, answer.dashboard);
    expect(JSON.stringify(agents)).not.toMatch(/metric/i);
    await expect(dashboards.explain('bob', id, { block: 'sales', metric: 'gross_sales' })).rejects.toMatchObject({
        status: 404,
    });
    // As many people as do with metrics on.
    const { people } = await dashboards.audience('alice', id);
    f.flag.on = true;
    expect(await dashboards.audience('alice', id)).toMatchObject({ people });
    f.flag.on = false;

    // Its owner neither changes, publishes nor shares one.
    const { dashboard } = (await dashboards.read('alice', id)).answer;
    expect(dashboard).toMatchObject({
        ...{ canEdit: false, canPublish: false, needsMetrics: true },
        ...{ canReturnToDraft: true, canUnshare: true },
    });
    const cant = { status: 403, code: 'dashboards.forbidden' };
    for (const work of [
        () => dashboards.update('alice', id, { baseVersion: dashboard.version, definition: plain(f.sales) }),
        () => dashboards.publish('alice', draft.id),
        () => dashboards.review('alice', draft.id),
        () => dashboards.audience('alice', draft.id, { published: true }),
    ]) {
        await expect(work()).rejects.toMatchObject(cant);
    }
    // They take it back, and out of the Space, but not into one again.
    const back = (await dashboards.returnToDraft('alice', id, { baseVersion: dashboard.version })).dashboard;
    await expect(dashboards.read('bob', id)).rejects.toMatchObject({ status: 404 });
    const own = (await dashboards.unshare('alice', id, { baseVersion: back.version })).dashboard;
    expect(own).not.toHaveProperty('canShare');
    await expect(dashboards.share('alice', id, { baseVersion: own.version, spaceId: 'team' })).rejects.toMatchObject(
        cant,
    );
    await expect(dashboards.remove('bob', id)).rejects.toMatchObject({ status: 404 });
    await dashboards.remove('alice', id);
    await dashboards.remove('alice', draft.id);
});

it('is, for a release from before metrics, a dashboard it shows in part and never saves', async () => {
    const f = await fixture();
    await published(f, flow(f.sales));
    const both = { ...sales(), sources: plain(f.sales).sources } as ReturnType<typeof dashboard>;
    both.blocks = { ...both.blocks, count: (plain(f.sales).blocks as Json).sales };
    both.layout = { rows: [{ blocks: ['sales', 'count'] }] };
    const { definition } = (await create(f, both)).dashboard;
    // `checkDashboardDefinition` and `readDashboardDefinition` don't know metrics: they are what that release has.
    expect(V0_78_0.safeParse(definition).success).toBe(false);
    expect(checkDashboardDefinition(definition).ok).toBe(false);
    expect(readDashboardDefinition(definition)!.blocks).toMatchObject({
        sales: { type: 'unsupported', was: 'tiles', title: 'Sales' },
        count: { type: 'tiles' },
    });
});

it('takes another metric under a lost one’s name only when the person says so', async () => {
    const f = await fixture();
    await make(f, flow(f.sales));
    const saved = await create(f, sales());
    const [before] = f.ids() as Array<{ versionId: string }>;
    const repick = (names = ['gross_sales'], who: string | DataWriter = 'alice', definition = sales()) =>
        update(f, saved, definition, who, names);
    const only = ['$.metrics metric_not_gone'];
    expect(await codes(repick())).toEqual(only);
    expect(await codes(repick(['gross_sales'], 'alice', plain(f.sales)))).toEqual(only);
    await f.service.discard('alice', 'gross_sales', { version: 1, baseRevision: 1 });
    // Nothing has the name now: there is nothing to choose.
    expect(await codes(repick())).toEqual(['$.metrics.gross_sales metric_missing']);
    await make(f, flow(f.sales, 'gross_sales', { meaning: 'Something else.' }));
    expect(await codes(repick(['gross_sales', 'refunds']))).toEqual(only);
    // Never an agent or a socio, whatever they send.
    for (const who of [f.agent, f.socio]) {
        await expect(repick(['gross_sales'], who)).rejects.toMatchObject({ code: 'dashboards.forbidden' });
    }
    expect(f.ids()).toEqual([before]);
    // The definition is the same, and what it means isn't: a version of its own.
    const again = await repick();
    expect(again.dashboard).toMatchObject({ version: 2, definition: sales() });
    expect((f.ids() as Array<{ versionId: string }>)[0]!.versionId).not.toBe(before!.versionId);
    expect((await update(f, again, sales())).dashboard.version).toBe(2);
    // An answer from before it still means the lost one, however late it is drawn.
    expect((await shown(f, saved)).metrics!.names).toEqual({ gross_sales: { version: 1, gone: true } });
    expect((await shown(f, again)).metrics!.names).toMatchObject({ gross_sales: { meaning: 'Something else.' } });
});

it('reads as the plain dashboard every client draws, and to edit as it was saved', async () => {
    const f = await fixture();
    await published(f, flow(f.sales));
    await published(f, refunds(f.sales));
    await published(f, rate());
    const definition = dashboard(
        {
            sales: tiles(month, 'gross_sales'),
            rate: tiles({ metric: 'refund_rate', window: 'this_month' }, 'refund_rate', { label: 'Refunded' }),
            same: tiles({ block: 'sales' }, 'gross_sales'),
            note: { type: 'text', title: 'Note', markdown: 'Hello.' },
        },
        { metrics: { gross_sales: { version: 1 }, refund_rate: { version: 1 } } },
    );
    const saved = await create(f, definition);
    const read = await shown(f, saved);
    // Old clients read it whole: the check a release without metrics makes finds nothing it doesn't know.
    expect(checkDashboardDefinition(read.definition)).toMatchObject({ ok: true });
    expect(read.definition).toMatchObject({
        sources: { payments: { dataset: f.sales, table: 'payments' } },
        blocks: {
            sales: { tiles: [{ measure: 'gross_sales', label: 'Gross sales' }] },
            rate: { tiles: [{ measure: 'refund_rate', label: 'Refunded' }] },
        },
    });
    const usd = { unit: 'money', basis: 'collected', currency: 'USD', minorUnits: true };
    const words = { label: 'Gross sales', meaning: 'Payments received.', ownerUserId: 'alice' };
    expect(read.metrics).toEqual({
        names: {
            gross_sales: { version: 1, ...words, unit: usd, reads: true },
            refund_rate: {
                version: 1,
                label: 'Refund rate',
                meaning: 'Refunds as a share of gross sales.',
                unit: { unit: 'percent' },
                ownerUserId: 'alice',
                reads: true,
                parts: [
                    expect.objectContaining({ metric: 'refunds', version: 1, label: 'Refunds', ownerUserId: 'alice' }),
                    { metric: 'gross_sales', version: 1, ...words },
                ],
            },
        },
        blocks: { sales: ['gross_sales'], rate: ['refund_rate'], same: ['gross_sales'] },
    });
    const edited = await shown(f, saved, 'alice', true);
    expect(edited).toEqual({ ...saved.dashboard, notes: read.notes, metrics: read.metrics });
    expect(edited.definition).toEqual(definition);
    expect(JSON.stringify([read, edited])).not.toContain((f.ids()[0] as { versionId: string }).versionId);

    // What a client was shown is no definition to save: not over this one, and not as a new one.
    const { id } = saved.dashboard;
    const stale = f.dashboards.update('alice', id, { baseVersion: 1, definition: read.definition }, { partial: true });
    await expect(stale).rejects.toMatchObject({ code: 'dashboards.reload_to_edit' });
    const paths = (await refused(create(f, read.definition))).map(({ path }) => path);
    expect(paths).toEqual(expect.arrayContaining([expect.stringMatching(/^\$\.blocks\.(sales|rate)\.query/)]));
    // Without the flag nothing beside it, and no word of it inside.
    f.flag.on = false;
    const without = await shown(f, saved);
    expect(without).toEqual({ ...saved.dashboard, definition: read.definition, notes: read.notes });
    expect(JSON.stringify(without)).not.toMatch(/metric/i);
});

it('says what its figures mean and who defined them, to whoever reads them and to nobody else', async () => {
    const f = await fixture();
    // Gross sales over data Bob reads, refunds and so the rate over data only Alice does.
    await published(f, flow(f.sales));
    await published(f, refunds(f.ledger));
    await published(f, rate());
    const table = (name: string, detail: string) => ({
        type: 'table',
        title: 'Regions',
        query: { metric: name, window: 'this_month', groupBy: ['region'] },
        label: { column: 'region', label: 'Region' },
        columns: [{ column: name }],
        detail: { query: { metric: detail, window: 'this_month', bucket: 'day' } },
    });
    const saved = await create(
        f,
        dashboard(
            {
                sales: tiles(month, 'gross_sales'),
                same: tiles({ block: 'sales' }, 'gross_sales'),
                rate: tiles({ metric: 'refund_rate', window: 'this_month' }, 'refund_rate'),
                both: {
                    ...{ type: 'bar', title: 'Both', xLabel: 'Month', series: [{ column: 'gross_sales' }] },
                    query: { metrics: ['gross_sales', 'refunds'], window: 'this_month', bucket: 'month' },
                },
                opens: table('gross_sales', 'refunds'),
                rows: tiles({ source: 'pay', measures: [{ name: 'gross_sales', op: 'count' }] }, 'gross_sales', {
                    label: 'Rows',
                }),
            },
            {
                sources: { pay: { dataset: f.sales, table: 'payments' } },
                metrics: { gross_sales: { version: 1 }, refunds: { version: 1 }, refund_rate: { version: 1 } },
            },
        ),
    );
    goLive(f, saved);
    f.editors.delete('bob');
    const told = async (who: string) =>
        (await shown(f, (await f.dashboards.read(who, saved.dashboard.id)).answer, who)).notes!.meanings;
    const sale = { gross_sales: { meaning: 'Payments received.', basis: 'collected', owner: 'Alice' } };
    const bobs = { sales: sale, same: sale, opens: sale };
    f.flag.without.push('bob');
    // Neither of the others, nor that they are there, nor of a plain count that has a metric's name.
    expect(await told('bob')).toEqual(bobs);
    f.flag.without.pop();
    expect(await told('bob')).toEqual(bobs);
    // A ratio is no kind of money.
    expect((await told('alice'))!.rate).toEqual({
        refund_rate: expect.not.objectContaining({ basis: expect.anything() }),
    });
    expect(Object.keys((await told('alice'))!).sort()).toEqual(['both', 'opens', 'rate', 'sales', 'same']);
    // Once he may read none of it, nothing is said of it; and someone the workspace doesn't know isn't named.
    await f.share(f.sales, false);
    expect(await told('bob')).toBeUndefined();
    await f.share(f.sales);
    f.db.prepare("UPDATE metrics SET ownerUserId = 'carol' WHERE name = 'gross_sales'").run();
    expect((await told('bob'))!.sales).toEqual({ gross_sales: { meaning: 'Payments received.', basis: 'collected' } });
});

describe('a dashboard that stays with a version while a newer one counts otherwise', () => {
    /** A metric whose versions each come out on a day of their own. */
    async function versions(name = 'gross_sales') {
        const f = await fixture();
        const day = (version: number) => version * 100;
        let revision = 2;
        /** The next version, published on its day; with `draft`, only saved. */
        const next = async (version: number, more: Json, draft = false) => {
            await f.service.save('alice', name, {
                ...{ version: version - 1, baseRevision: revision },
                definition: flow(f.sales, name, more),
            });
            revision += 1;
            if (!draft) {
                await f.service.publish('alice', name, { version, baseRevision: revision });
                revision += 1;
                f.db
                    .prepare('UPDATE metric_versions SET publishedAt = ? WHERE metric = ? AND version = ?')
                    .run(day(version), name, version);
            }
        };
        /** What someone is told on a dashboard: behind the "i", in the panel, and in a metric's list of its dashboards. */
        const told = async (who: string, saved: DashboardResponse, metric = name) => {
            const { answer } = await f.dashboards.read(who, saved.dashboard.id);
            const { notes } = await shown(f, answer, who);
            const { metric: words } = await f.dashboards.explain(who, saved.dashboard.id, {
                block: 'sales',
                metric,
            } as never);
            const versionId = (await f.repo.get(metric))!.versions.find(({ version }) => version === 1)!.id!;
            (f.service as unknown as { ports: Json }).ports.dashboardsUsing = async () => [
                { id: 'd1', title: 'Acme', status: 'published', versionId },
            ];
            const { dashboards } = await f.service.dashboards(who, metric);
            const { countedUntil, newest, changes } = dashboards[0]!;
            const listed = countedUntil === undefined ? undefined : { countedUntil, newest, changes };
            // Whether they may switch to it has its own tests, below.
            const { canSwitch: _, stays: _stays, ...said } = words!.recounted ?? {};
            return [notes!.meanings?.sales?.[metric]?.recounted, words!.recounted && said, listed];
        };
        return { f, next, told, day };
    }
    const NOTHING = [undefined, undefined, undefined];

    it('says so to whoever reads both, and nobody else', async () => {
        const { f, next, told } = await versions();
        await published(f, flow(f.sales));
        const saved = await create(f, sales());
        goLive(f, saved);
        f.editors.delete('bob');
        expect(await told('bob', saved)).toEqual(NOTHING);
        // It may be split no more: the same figure. (One that only says it better is saved over the version it is of.)
        await next(2, { meaning: 'Money received.', dimensions: [] });
        expect(await told('bob', saved)).toEqual(NOTHING);
        await next(3, { exclude: undefined });
        const changes = { changes: [{ what: 'leaves_out', how: 'removed', names: ['Test orders'] }] };
        const third = [
            { at: 300, by: 'Alice', changes },
            { version: 3, publishedAt: 300, changedAt: 300, changes },
            { countedUntil: 300, newest: 3, changes },
        ];
        expect(await told('bob', saved)).toEqual(third);
        // Who may change the dashboard, too, and still when they keep its version.
        expect(await told('alice', saved)).toEqual(third);
        await f.dashboards.keepVersions('alice', saved.dashboard.id, { keep: { gross_sales: 3 } });
        expect(await told('alice', saved)).toEqual(third);
        // A later one that counts the same as the third: the way it counts came out before.
        await next(4, { exclude: undefined, dimensions: [] });
        const fourth = [
            third[0],
            { version: 4, publishedAt: 400, changedAt: 300, changes },
            { ...third[2], newest: 4 },
        ];
        expect(await told('bob', saved)).toEqual(fourth);
        // Over data Bob can't read: he is told what he was, and nothing of this one.
        await next(5, { source: { dataset: f.ledger, table: 'payments' } });
        expect(await told('bob', saved)).toEqual(fourth);
        const moved = { changes: [{ what: 'table' }] };
        expect(await told('alice', saved)).toEqual([
            { at: 500, by: 'Alice', changes: moved },
            { version: 5, publishedAt: 500, changedAt: 500, changes: moved },
            { countedUntil: 300, newest: 5, changes: moved },
        ]);
        // Without metrics: the day and a name, no version, and nothing that says there are any.
        f.flag.without.push('bob');
        const { answer } = await f.dashboards.read('bob', saved.dashboard.id);
        const bobs = await shown(f, answer, 'bob');
        expect(bobs.notes!.meanings!.sales!.gross_sales).toEqual({
            ...{
                meaning: 'Payments received.',
                basis: 'collected',
                owner: 'Alice',
                recounted: { at: 300, by: 'Alice', changes },
            },
        });
        expect(JSON.stringify(bobs)).not.toMatch(/metric/i);
        f.flag.without.pop();
        // Who published it isn't known any more.
        f.db.prepare("UPDATE metric_versions SET publishedBy = 'carol' WHERE version = 3").run();
        expect((await told('bob', saved))[0]).toEqual({ at: 300, changes });
        // Out of use, its page still opens with the other figure.
        const { revision } = (await f.repo.get('gross_sales'))!;
        await f.service.archive('alice', 'gross_sales', { baseRevision: revision });
        expect((await told('bob', saved)).slice(1)).toEqual(fourth.slice(1));
        // Who can't read what the dashboard shows sees no figure to wonder about.
        await f.share(f.sales, false);
        const lost = await f.dashboards.read('bob', saved.dashboard.id);
        expect((await shown(f, lost.answer, 'bob')).notes!.meanings).toBeUndefined();
        const { metric } = await f.dashboards.explain('bob', saved.dashboard.id, {
            ...{ block: 'sales', metric: 'gross_sales' },
        } as never);
        expect(metric).not.toHaveProperty('recounted');
    });

    it('says nothing of a draft, nor once the newest counts as this one does again', async () => {
        const { f, next, told } = await versions();
        await published(f, flow(f.sales));
        const saved = await create(f, sales());
        goLive(f, saved);
        await next(2, { exclude: undefined }, true);
        expect(await told('alice', saved)).toEqual(NOTHING);
        await f.service.publish('alice', 'gross_sales', { version: 2, baseRevision: 3 });
        expect(await told('alice', saved)).not.toEqual(NOTHING);
        await f.service.save('alice', 'gross_sales', {
            ...{ version: 2, baseRevision: 4 },
            definition: flow(f.sales),
        });
        await f.service.publish('alice', 'gross_sales', { version: 3, baseRevision: 5 });
        expect(await told('alice', saved)).toEqual(NOTHING);
    });

    it('names a date as people call it on the data, and never how it is worked out', async () => {
        const { f, next, told } = await versions();
        await published(f, flow(f.sales));
        const saved = await create(f, sales());
        goLive(f, saved);
        await next(2, {
            time: { field: 'made_on' },
            measures: [
                {
                    name: 'paid',
                    op: 'sum',
                    field: 'amount_cents',
                    where: { field: 'region', op: 'is_not', value: 'north' },
                },
            ],
            value: 'paid',
        });
        const said = async () => (await told('alice', saved)).map((one) => (one as { changes: unknown }).changes);
        const unnamed = { changes: [{ what: 'date' }, { what: 'other' }] };
        expect(await said()).toEqual([unnamed, unnamed, unnamed]);
        expect(JSON.stringify(await told('alice', saved))).not.toMatch(/made_on|paid_on|amount_cents|north/);
        const call = async (column: string, label: string) =>
            expect(
                await f.data.saveFieldSetting('alice', f.sales, 'payments', column, {
                    ...{ schema: 1, kind: 'datetime', label, settings: {}, baseVersion: 0 },
                } as never),
            ).toMatchObject({ ok: true });
        await call('paid_on', 'Paid');
        // One name alone would leave the reader to guess the other.
        expect(await said()).toEqual([unnamed, unnamed, unnamed]);
        await call('made_on', 'Ordered');
        const named = { changes: [{ what: 'date', from: 'Paid', to: 'Ordered' }, { what: 'other' }] };
        expect(await said()).toEqual([named, named, named]);
    });

    describe('whether the person may switch the dashboard to it, each time the panel is opened', () => {
        const opened = async () => {
            const { f, next } = await versions();
            await published(f, flow(f.sales));
            const saved = await create(f, sales());
            goLive(f, saved);
            await next(2, { exclude: undefined });
            const may = async (who: string) => {
                const asked = { block: 'sales', metric: 'gross_sales' } as never;
                const { metric } = await f.dashboards.explain(who, saved.dashboard.id, asked);
                const { canSwitch, stays } = metric!.recounted!;
                return { canSwitch, stays };
            };
            expect(await may('bob')).toEqual({ canSwitch: true });
            return { f, may };
        };

        it('is no longer said once the metric is archived: nobody can', async () => {
            const { f, may } = await opened();
            const { revision } = (await f.repo.get('gross_sales'))!;
            await f.service.archive('alice', 'gross_sales', { baseRevision: revision });
            for (const who of ['alice', 'bob']) {
                expect(await may(who)).toEqual({ stays: true });
            }
        });

        it('is no longer said once they may not edit it: others still can', async () => {
            const { f, may } = await opened();
            f.editors.delete('bob');
            expect(await may('bob')).toEqual({});
            expect(await may('alice')).toEqual({ canSwitch: true });
        });
    });

    it('says that nobody can change to it once the metric is archived, to who has no metrics too', async () => {
        const { f, next } = await versions();
        await published(f, flow(f.sales));
        const saved = await create(f, sales());
        goLive(f, saved);
        await next(2, { exclude: undefined });
        f.flag.on = false;
        const note = async () =>
            (await shown(f, (await f.dashboards.read('bob', saved.dashboard.id)).answer, 'bob')).notes!.meanings!.sales!
                .gross_sales!.recounted;
        expect(await note()).not.toHaveProperty('stays');
        const { revision } = (await f.repo.get('gross_sales'))!;
        await f.service.archive('alice', 'gross_sales', { baseRevision: revision });
        expect(await note()).toMatchObject({ at: 200, stays: true });
    });

    it('doesn’t say that all rows were counted where a measure counted only verified ones', async () => {
        const { f, next, told } = await versions();
        const region = (value: string) => ({ field: 'region', op: 'is', value });
        const measures = [{ name: 'paid', op: 'sum', field: 'amount_cents', verified: region('north') }];
        await published(f, flow(f.sales, 'gross_sales', { measures, value: 'paid' }));
        const saved = await create(f, sales());
        goLive(f, saved);
        const source = { dataset: f.sales, table: 'payments', verified: region('south') };
        await next(2, { measures, value: 'paid', source });
        for (const one of await told('alice', saved)) {
            expect(one).toMatchObject({ changes: { changes: [{ what: 'verified', how: 'other' }] } });
        }
    });

    it('says it of a ratio only when what it divides counts otherwise', async () => {
        const { f, next, told } = await versions();
        await published(f, flow(f.sales));
        await published(f, refunds(f.sales));
        await published(f, rate());
        const saved = await create(
            f,
            dashboard(
                { sales: tiles({ metric: 'refund_rate', window: 'this_month' }, 'refund_rate') },
                { metrics: { refund_rate: { version: 1 } } },
            ),
        );
        goLive(f, saved);
        const over = async (version: number, sales: number) => {
            const { revision } = (await f.repo.get('refund_rate'))!;
            await f.service.save('alice', 'refund_rate', {
                ...{ version: version - 1, baseRevision: revision },
                definition: rate(1, { denominator: { metric: 'gross_sales', version: sales } }),
            });
            await f.service.publish('alice', 'refund_rate', { version, baseRevision: revision + 1 });
            f.db
                .prepare("UPDATE metric_versions SET publishedAt = ? WHERE metric = 'refund_rate' AND version = ?")
                .run(version * 100 + 1, version);
        };
        // The ratio itself is as it was: so is its figure, here and on its page.
        await next(2, { dimensions: [] });
        expect(await told('alice', saved, 'refund_rate')).toEqual(NOTHING);
        // Over the part that counts the same.
        await over(2, 2);
        expect(await told('alice', saved, 'refund_rate')).toEqual(NOTHING);
        await next(3, { exclude: undefined });
        await over(3, 3);
        const part = { changes: [{ what: 'part', names: ['Gross sales'] }] };
        expect(await told('alice', saved, 'refund_rate')).toEqual([
            // Which numbers it divides is for who has metrics.
            { at: 301, by: 'Alice', changes: { changes: [{ what: 'other' }] } },
            { version: 3, publishedAt: 301, changedAt: 301, changes: part },
            { countedUntil: 301, newest: 3, changes: part },
        ]);
    });
});

it('says which blocks have no dates of their own, whoever reads it', async () => {
    const f = await fixture();
    const { time: _, exclude: _e, ...level } = flow(f.sales, 'stock', { kind: 'balance' });
    await published(f, level);
    await published(f, flow(f.sales));
    const saved = await create(
        f,
        dashboard(
            { now: tiles({ metric: 'stock' }, 'stock'), month: tiles(month, 'gross_sales') },
            { metrics: { stock: { version: 1 }, gross_sales: { version: 1 } } },
        ),
    );
    for (const on of [true, false]) {
        f.flag.on = on;
        expect((await shown(f, saved)).notes).toMatchObject({ dateless: ['now'] });
    }
});

it('never lets the plain form of a level be saved as a count', async () => {
    const f = await fixture();
    await published(
        f,
        flow(f.sales, 'stock', {
            kind: 'balance',
            time: undefined,
            measures: [{ name: 'held', op: 'sum', field: 'amount_cents' }],
            value: 'held',
        }),
    );
    const saved = await create(
        f,
        dashboard({ stock: tiles({ metric: 'stock' }, 'stock') }, { metrics: { stock: { version: 1 } } }),
    );
    expect((await refused(create(f, (await shown(f, saved)).definition))).length).toBeGreaterThan(0);
});

it('draws the metrics whose data someone reads, and says what the others mean', async () => {
    const f = await fixture();
    await published(f, flow(f.ledger));
    await published(f, refunds(f.sales));
    await published(f, rate());
    const saved = await create(
        f,
        dashboard(
            {
                ours: tiles({ metric: 'refunds', window: 'this_month' }, 'refunds'),
                theirs: tiles(month, 'gross_sales'),
                rate: tiles({ metric: 'refund_rate', window: 'this_month' }, 'refund_rate'),
                count: tiles({ source: 'pay', measures: [{ name: 'n', op: 'count' }] }, 'n', { label: 'Payments' }),
            },
            {
                sources: { pay: { dataset: f.sales, table: 'payments' } },
                metrics: { gross_sales: { version: 1 }, refunds: { version: 1 }, refund_rate: { version: 1 } },
            },
        ),
    );
    const repo = new SqliteDashboards(sqliteData(f.db));
    expect(await repo.pinnedVersions()).toEqual([]);
    goLive(f, saved);
    const { id } = saved.dashboard;
    // What it uses goes on being sampled while it is published.
    expect((await repo.pinnedVersions()).sort()).toEqual(
        f
            .ids()
            .map(({ versionId }) => versionId)
            .sort(),
    );
    const read = await shown(f, (await f.dashboards.read('bob', id)).answer, 'bob');
    expect(read.metrics!.names).toMatchObject({
        gross_sales: { meaning: 'Payments received.', reads: false },
        refunds: { reads: true },
        refund_rate: { reads: false },
    });
    // The table he reads is named; the other isn't.
    const { sources } = read.definition as { sources: Record<string, { dataset: string }> };
    expect(Object.values(sources).map(({ dataset }) => dataset)).toEqual([f.sales, 'hidden']);
    const { blocks } = await f.dashboards.run('bob', id, { fresh: true });
    expect(blocks).toMatchObject({
        theirs: { status: 'no_access', source: 'Gross sales' },
        rate: { status: 'no_access', source: 'Refund rate' },
        ours: { status: 'ok' },
        count: { status: 'ok' },
    });
});

it('gives a socio no figure over a table it doesn’t reach, though its person does', async () => {
    const f = await fixture();
    await published(f, flow(f.ledger));
    await published(f, refunds(f.sales));
    await published(f, rate());
    const definition = dashboard(
        { rate: tiles({ metric: 'refund_rate', window: 'this_month' }, 'refund_rate') },
        { metrics: { refund_rate: { version: 1 } } },
    );
    const saved = await create(f, definition);
    const { blocks } = await f.dashboards.run(f.socio, saved.dashboard.id, {});
    expect(blocks.rate).toEqual({ status: 'no_access', source: 'Refund rate' });
});

it('still draws the rest when a metric is gone, and says which one', async () => {
    const f = await fixture();
    await make(f, flow(f.sales));
    const saved = await create(f, { ...sales(), sources: { gross_sales: { dataset: f.sales, table: 'payments' } } });
    await f.service.discard('alice', 'gross_sales', { version: 1, baseRevision: 1 });
    await make(f, flow(f.sales, 'gross_sales', { label: 'Other sales', meaning: 'Something else.' }));
    const read = await shown(f, (await f.dashboards.read('alice', saved.dashboard.id)).answer);
    expect(read.metrics!.names).toEqual({ gross_sales: { version: 1, gone: true } });
    expect(read.definition).toMatchObject({
        // Its own label, not the one of what has the name since.
        blocks: { sales: { title: 'Sales', tiles: [{ measure: 'gross_sales', label: 'Gross sales' }] } },
    });
    // A source that has the lost metric's name isn't read in its place.
    expect((await f.dashboards.run('alice', saved.dashboard.id, {})).blocks.sales).toMatchObject({
        status: 'error',
        code: 'dashboards.figure_gone',
    });
    expect((await f.dashboards.versions('alice', saved.dashboard.id)).versions).toMatchObject([{ version: 1 }]);
});

it('knows a metric that is only in a table’s detail from the table’s own column of the same name', async () => {
    const f = await fixture();
    await published(f, flow(f.sales));
    const region = { column: 'region', label: 'Region' };
    const board = dashboard(
        {
            regions: {
                type: 'table',
                title: 'By region',
                query: {
                    source: 'pay',
                    groupBy: [{ field: 'region' }],
                    measures: [{ name: 'gross_sales', op: 'count' }],
                },
                label: region,
                columns: [{ column: 'gross_sales', label: 'Payments' }],
                detail: { query: { metric: 'gross_sales', window: 'this_month', bucket: 'day' } },
            },
        },
        {
            sources: { pay: { dataset: f.sales, table: 'payments' } },
            metrics: { gross_sales: { version: 1 } },
        },
    );
    const of = { regions: ['gross_sales'] };
    expect((await shown(f, await create(f, board))).metrics).toMatchObject({ blocks: of, details: of });
});

it('tells the owner and admins which of its metrics aren’t recorded any more, a ratio’s parts too', async () => {
    const f = await fixture();
    const {
        time: _,
        exclude: _e,
        ...level
    } = flow(f.sales, 'open_orders', {
        kind: 'balance',
        label: 'Open orders',
    });
    await published(f, level);
    await published(f, flow(f.sales));
    const parts = { numerator: { metric: 'open_orders', version: 1 } };
    await published(f, rate(1, { metric: 'open_rate', ...parts }));
    const query = { metric: 'open_rate', window: 'this_month' };
    const board = dashboard({ open: tiles(query, 'open_rate') }, { metrics: { open_rate: { version: 1 } } });
    const saved = await create(f, board);
    expect((await shown(f, saved)).metrics).not.toHaveProperty('unrecorded');
    await f.samples.record({
        versionId: await f.service.versionId('alice', { metric: 'open_orders', version: 1 }),
        day: '2026-01-01',
        split: '',
        datasetId: f.sales,
        takenAt: 1,
        timeZone: 'UTC',
        state: 'taken',
        figure: { value: 5 },
        groups: null,
    });
    const told = [{ metric: 'open_orders', label: 'Open orders', since: '2026-01-02' }];
    expect((await shown(f, saved)).metrics!.unrecorded).toEqual(told);
    goLive(f, saved);
    const bobs = async () =>
        (await shown(f, (await f.dashboards.read('bob', saved.dashboard.id)).answer, 'bob')).metrics!;
    expect(await bobs()).not.toHaveProperty('unrecorded');
    f.admins.add('bob');
    expect((await bobs()).unrecorded).toEqual(told);
    // That it is a level, and why it stopped, says something of data an admin can't read.
    await f.share(f.sales, false);
    expect(await bobs()).not.toHaveProperty('unrecorded');
    expect((await shown(f, saved)).metrics!.unrecorded).toEqual(told);
    // Beside the figures it is said the same without the flag, by the blocks and not the metric's name.
    const { notes } = await shown(f, saved);
    expect(notes).toMatchObject({
        dateless: [],
        unrecorded: [{ label: 'Open orders', since: '2026-01-02', blocks: ['open'] }],
    });
    f.flag.on = false;
    const without = await shown(f, saved);
    expect(without).not.toHaveProperty('metrics');
    expect(without.notes).toEqual(notes);
});

it('knows which dashboards read a column through a metric, for who sees them', async () => {
    const f = await fixture();
    await published(f, flow(f.sales));
    await f.dashboards.create('alice', { definition: { ...sales(), title: 'Through a metric' } } as never);
    await f.dashboards.create('alice', { definition: { ...plain(f.sales), title: 'Counts rows' } } as never);
    const using = (userId: string, column: string, dataset = f.sales) =>
        f.dashboards.using(userId, { dataset, table: 'payments', column });
    // Its sum, its date, what it counts and what it leaves out; not what it only may be split by.
    for (const column of ['amount_cents', 'paid_on', 'kind', 'is_test']) {
        expect(await using('alice', column), column).toEqual(['Through a metric']);
    }
    expect(await using('alice', 'region')).toEqual([]);
    expect(await using('alice', 'amount_cents', f.ledger)).toEqual([]);
    expect(await using('bob', 'amount_cents')).toEqual([]);
    const split = dashboard(
        { sales: { ...tiles({ ...month, groupBy: ['region'] }, 'gross_sales'), type: 'table' } },
        { metrics: { gross_sales: { version: 1 } } },
    );
    const { tiles: _tiles, ...table } = split.blocks.sales as Json;
    const columns = {
        label: { column: 'region', label: 'Region' },
        columns: [{ column: 'gross_sales', label: 'Sales' }],
    };
    const definition = { ...split, title: 'Split', blocks: { sales: { ...table, ...columns } } };
    await f.dashboards.create('alice', { definition } as never);
    expect(await using('alice', 'region')).toEqual(['Split']);
    // Rows as they are, in a table and in what its rows open to.
    const rows = { source: 'pay' };
    const shown = { label: { column: 'kind', label: 'Kind' }, columns: [{ column: 'amount_cents', label: 'Amount' }] };
    const raw = (title: string, block: Json) => ({
        ...plain(f.sales),
        title,
        blocks: { sales: { ...table, ...block } },
    });
    await f.dashboards.create('alice', { definition: raw('Rows', { query: rows, ...shown }) } as never);
    const summed = { ...rows, groupBy: [{ field: 'kind' }], measures: [{ name: 'amount_cents', op: 'count' }] };
    const opens = { query: summed, ...shown, detail: { query: rows, label: shown.label } };
    await f.dashboards.create('alice', { definition: raw('Opens to rows', opens) } as never);
    expect(await using('alice', 'amount_cents')).toEqual(['Opens to rows', 'Rows', 'Split', 'Through a metric']);
    // Rows a detail opens to without a label of its own: under the table's first column, and no other hidden one.
    const counted = { ...rows, groupBy: [{ field: 'kind' }], measures: [{ name: 'n', op: 'count' }] };
    const unlabeled = {
        query: counted,
        label: shown.label,
        columns: [{ column: 'n', label: 'N' }],
        detail: { query: rows },
    };
    await f.dashboards.create('alice', { definition: raw('Unlabeled', unlabeled) } as never);
    expect(await using('alice', 'amount_cents')).not.toContain('Unlabeled');
    expect(await using('alice', 'id')).toEqual(['Unlabeled']);
    // Also those of dashboards with metrics, for who doesn't have them.
    const all = await using('alice', 'amount_cents');
    f.flag.on = false;
    expect(await using('alice', 'amount_cents')).toEqual(all);
});

it('tells who can delete a dataset what they see that takes figures from it, and never that there is more', async () => {
    const f = await fixture();
    const named = (metric: string, title: string, version = 1) => ({
        ...dashboard({ one: tiles({ metric, window: 'this_month' }, metric) }, { metrics: { [metric]: { version } } }),
        title,
    });
    const over = async (dataset = f.sales) => {
        const { dashboards, metrics } = await f.dashboards.over('alice', dataset);
        return [dashboards.map(({ title }) => title), metrics?.map(({ label }) => label)];
    };
    expect(await over()).toEqual([[], []]);
    await published(f, { ...flow(f.sales), label: 'Gross sales' });
    await published(f, { ...refunds(f.ledger), label: 'Refunds' });
    await published(f, rate(1, { label: 'Refund rate' }));
    await create(f, { ...plain(f.sales), title: 'Its own' });
    await create(f, named('gross_sales', 'By a metric'));
    await create(f, named('refund_rate', 'By a ratio’s part'));
    await create(f, named('refunds', 'Of another dataset'));
    const seen = [
        ['By a metric', 'By a ratio’s part', 'Its own'],
        ['Gross sales', 'Refund rate'],
    ];
    expect(await over()).toEqual(seen);
    expect(await over(f.ledger)).toEqual([
        ['By a ratio’s part', 'Of another dataset'],
        ['Refund rate', 'Refunds'],
    ]);

    // Bob's own, which Alice can't see: her answer is the same to the letter.
    const before = JSON.stringify(await f.dashboards.over('alice', f.sales));
    await create(f, { ...plain(f.sales), title: 'Bob’s' }, 'bob');
    await stored(f, { ...flow(f.sales), metric: 'bobs_sales', label: 'Bob’s sales' }, 'bob');
    expect(JSON.stringify(await f.dashboards.over('alice', f.sales))).toBe(before);
    expect(before).not.toContain('Bob');

    // Who only reads it is told what someone is told of one that isn't there.
    const refusal = async (who: string, dataset: string) =>
        f.dashboards.over(who, dataset).then(
            () => 'told',
            ({ status, code, message }) => ({ status, code, message }),
        );
    expect(await refusal('bob', f.sales)).toEqual(await refusal('bob', 'none'));
    expect(await refusal('bob', f.sales)).toMatchObject({ status: 404 });

    // An archived metric loses its figures too. Without the flag no metric is named, and the dashboards still are.
    await f.service.archive('alice', 'refund_rate', { baseRevision: 2 });
    expect(await over()).toEqual(seen);
    f.flag.on = false;
    expect(await over()).toEqual([seen[0], undefined]);
});

it('checks again who sees a dashboard after reading it', async () => {
    const f = await fixture();
    await published(f, flow(f.sales));
    await create(f, sales());
    const give = (owner: string) => f.db.prepare('UPDATE dashboards SET ownerUserId = ?').run(owner);
    const asked = [
        async () => (await f.dashboards.over('alice', f.sales)).dashboards.map(({ title }) => title),
        () => f.dashboards.using('alice', { dataset: f.sales, table: 'payments', column: 'kind' }),
    ];
    const { all } = SqliteDashboards.prototype;
    onTestFinished(() => void vi.restoreAllMocks());
    for (const titles of asked) {
        give('alice');
        expect(await titles()).toEqual(['Acme']);
        const read = vi.spyOn(SqliteDashboards.prototype, 'all').mockImplementation(function (
            this: SqliteDashboards,
            ids,
        ) {
            give('bob');
            return all.call(this, ids);
        });
        expect(await titles()).toEqual([]);
        expect(read).toHaveBeenCalledTimes(1);
        read.mockRestore();
    }
});

it('names no dashboard for a dataset that only another version of its metric reads', async () => {
    const f = await fixture();
    await published(f, flow(f.sales));
    await create(f, sales());
    const { revision } = (await f.repo.get('gross_sales'))!;
    await f.service.save('alice', 'gross_sales', {
        version: 1,
        baseRevision: revision,
        definition: flow(f.ledger),
    } as never);
    expect((await f.dashboards.over('alice', f.sales)).dashboards).toHaveLength(1);
    expect((await f.dashboards.over('alice', f.ledger)).dashboards).toEqual([]);
});

it('names every metric over a dataset, however many answers of the list they take', async () => {
    const f = await fixture();
    const many = METRIC_API_LIMITS.listed + 2;
    for (let n = 0; n < many; n++) {
        await stored(f, { ...flow(f.sales), metric: `sales_${n}`, label: `Sales ${n}` });
    }
    const { metrics } = await f.dashboards.over('alice', f.sales);
    expect(new Set(metrics!.map(({ metric }) => metric)).size).toBe(many);
});

it('keeps every period of what a row opens to when one of its metrics counts on another date', async () => {
    const row = (id: string, amount_cents: number, paid: string, made: string | null) => ({
        id,
        amount_cents,
        kind: 'charge',
        region: 'West',
        is_test: false,
        paid_on: `${paid}T12:00:00Z`,
        made_on: made && `${made}T12:00:00Z`,
    });
    const f = await fixture([
        row('a', 1000, '2025-11-02', '2025-10-20'),
        row('b', 200, '2025-11-03', '2025-11-05'),
        row('c', 50, '2025-11-04', null),
        row('d', 7, '2025-10-04', '2025-11-09'),
    ]);
    await published(f, flow(f.sales));
    await published(f, flow(f.sales, 'made', { time: { field: 'made_on' } }));
    await published(f, flow(f.sales, 'either', { time: { field: { coalesce: ['made_on', 'paid_on'] } } }));
    const window = { between: ['2025-10-01', '2025-11-30'] };
    const opened = async (metrics: string[]) => {
        const table = {
            type: 'table',
            title: 'Months',
            query: {
                source: 'pay',
                measures: [{ name: 'n', op: 'count' }],
                groupBy: [{ field: 'paid_on', bucket: 'month' }],
            },
            label: { column: 'paid_on', label: 'Month' },
            columns: [{ column: 'n', label: 'Payments' }],
            detail: { query: { metrics, window, bucket: 'month' } },
        };
        const definition = dashboard(
            { b: table },
            {
                sources: { pay: { dataset: f.sales, table: 'payments' } },
                metrics: Object.fromEntries(metrics.map((name) => [name, { version: 1 }])),
            },
        );
        const { id } = (await create(f, definition)).dashboard;
        const { answer } = await f.dashboards.detail('alice', id, { block: 'b', row: '["2025-11-01"]' });
        return (answer as { result: SpecResult }).result.rows.map(({ values }) => Object.values(values));
    };
    // Paid in November: that is one month, but what was made then was made in two.
    expect(await opened(['gross_sales'])).toEqual([['2025-11-01', 1250]]);
    for (const metric of ['made', 'either']) {
        const november = metric === 'made' ? 200 : 250;
        for (const metrics of [
            ['gross_sales', metric],
            [metric, 'gross_sales'],
        ]) {
            const figures = (paid: number, made: number) => metrics.map((name) => (name === metric ? made : paid));
            expect(await opened(metrics)).toEqual([
                ['2025-10-01', ...figures(0, 1000)],
                ['2025-11-01', ...figures(1250, november)],
            ]);
        }
    }
});

describe('someone who can open it but not read its metrics’ data', () => {
    /** The words of the two metrics' definitions, and of the data under them. */
    const secrets = (f: World) => [f.ledger, 'payments', 'amount_cents', 'is_test', 'paid_on', 'Test orders', 'USD'];
    const both = dashboard(
        {
            refunds: tiles({ ...month, metric: 'refunds' }, 'refunds'),
            rate: tiles({ ...month, metric: 'refund_rate' }, 'refund_rate'),
        },
        { metrics: { refunds: { version: 1 }, refund_rate: { version: 1 } } },
    );
    const world = async () => {
        const f = await fixture();
        await published(f, flow(f.sales));
        await published(f, refunds(f.ledger));
        await published(f, rate());
        const saved = await create(f, both);
        goLive(f, saved);
        return { ...f, id: saved.dashboard.id };
    };

    it('gets none of the controls that only such blocks use, nor their values, and neither does an agent', async () => {
        const f = await world();
        const choice = (name: string) => ({
            ...{ name, label: `The ${name}`, kind: 'choice', default: `${name}_code` },
            choices: [
                { value: `${name}_code`, label: 'West' },
                { value: `${name}_code_2`, label: 'East' },
            ],
        });
        const filter = (name: string) => ({ field: 'region', op: 'is', value: { $param: name } });
        const window = { $param: 'dates' };
        const definition = {
            ...both,
            parameters: [
                choice('area'),
                choice('unit'),
                { name: 'dates', label: 'Dates', kind: 'window', default: 'previous_month' },
                { name: 'between', label: 'Paid', kind: 'date_range', default: ['2025-01-01', '2025-01-31'] },
            ],
            blocks: {
                refunds: tiles({ window, metric: 'refunds', filter: filter('area') }, 'refunds'),
                trend: {
                    ...{
                        type: 'bar',
                        title: 'Trend',
                        x: 'date',
                        xLabel: 'Day',
                        series: [{ column: 'refunds', label: 'Refunds' }],
                    },
                    query: { window, metric: 'refunds', bucket: 'day', filter: filter('unit') },
                },
                rate: tiles(
                    {
                        ...{ window, metric: 'refund_rate' },
                        filter: { field: 'paid_on', op: 'between', value: { $param: 'between' } },
                    },
                    'refund_rate',
                ),
            },
            layout: { rows: [{ blocks: ['refunds', 'trend', 'rate'] }] },
        };
        f.db.prepare('UPDATE dashboards SET definition=? WHERE id=?').run(JSON.stringify(definition), f.id);
        f.editors.delete('bob');
        const names = (one: unknown) => (one as typeof definition).parameters.map(({ name }) => name);
        const { answer } = await f.dashboards.read('bob', f.id);
        const seen = await f.dashboards.shown('bob', answer.dashboard, false);
        const whole = await f.dashboards.shown('bob', answer.dashboard, true);
        const { definition: written } = await f.dashboards.written('bob', answer.dashboard);
        for (const form of [seen.definition, whole.definition, written]) {
            expect(names(form)).toEqual(['dates', 'between']);
        }
        const drawn = readDashboardDefinition(seen.definition)!;
        expect(Object.values(drawn.blocks).map(({ type }) => type)).toEqual(['tiles', 'bar', 'tiles']);
        const run = await f.dashboards.run('bob', f.id, { params: { area: 'area_code' } });
        expect(run.params).toEqual({ dates: 'previous_month', between: ['2025-01-01', '2025-01-31'] });
        const state = await f.dashboards.saveState('bob', f.id, { params: { area: 'area_code' } });
        expect(JSON.stringify([seen, whole, written, run, state])).not.toMatch(/_code|The (area|unit)|West/);
        // Its author has them all.
        const own = (await f.dashboards.read('alice', f.id)).answer.dashboard;
        expect(names((await f.dashboards.shown('alice', own, false)).definition)).toHaveLength(4);
        expect(Object.keys((await f.dashboards.run('alice', f.id, {})).params)).toHaveLength(4);
    });

    it('gets no more of it when this server can’t read its form, as after going back to an older one', async () => {
        const f = await world();
        f.editors.delete('bob');
        const filter = { field: 'region', op: 'is', value: 'internal_west_code' };
        const query = { window: { $param: 'dates' }, metric: 'refunds', filter, groupBy: ['region'] };
        const stored = {
            ...both,
            more: { about: query },
            parameters: [{ name: 'dates', label: 'Dates', kind: 'window', default: 'previous_month' }],
            blocks: {
                ...both.blocks,
                refunds: { ...tiles(query, 'refunds'), newer: { than: 'this' } },
                later: { type: 'later', title: 'Later', query },
                nested: { type: 'later', title: 'Nested', parts: [{ of: query }] },
            },
        };
        f.db.prepare('UPDATE dashboards SET definition=? WHERE id=?').run(JSON.stringify(stored), f.id);
        const { dashboard: it } = (await f.dashboards.read('bob', f.id)).answer;
        const told = [
            await f.dashboards.shown('bob', it, false),
            await f.dashboards.shown('bob', it, true),
            (await f.dashboards.written('bob', it)).definition,
            await f.dashboards.run('bob', f.id, {}).catch((error: unknown) => String(error)),
        ];
        expect(JSON.stringify(told)).not.toMatch(/internal_west_code|region/);
        const seen = told[0] as DashboardResponse['dashboard'];
        expect(seen.locked).toEqual(['refunds', 'rate', 'later', 'nested']);
        expect(seen.unread).toEqual(seen.locked);
        expect(Object.values(readDashboardDefinition(seen.definition)!.blocks).map(({ title }) => title)).toEqual([
            ...['Sales', 'Sales', 'Later', 'Nested'],
        ]);
        expect(seen.definition).not.toHaveProperty('metrics');
        // Its dates are the page's.
        expect(seen.definition).toMatchObject({ parameters: [{ name: 'dates' }] });
        expect(seen.definition).not.toHaveProperty('more');
        // Its author gets it as it was saved.
        const own = (await f.dashboards.read('alice', f.id)).answer.dashboard;
        expect((await f.dashboards.shown('alice', own, true)).definition).toEqual(stored);
    });

    it('gets what each means, whose it is and which version, and nothing of how or over what it is worked out', async () => {
        const f = await world();
        const { answer } = await f.dashboards.read('bob', f.id);
        const seen = await f.dashboards.shown('bob', answer.dashboard, false);
        const words = { version: 1, meaning: 'Payments received.', ownerUserId: 'alice' };
        expect(seen.metrics!.names).toEqual({
            refunds: { ...words, label: 'Refunds', reads: false },
            refund_rate: {
                ...{ ...words, label: 'Refund rate', meaning: 'Refunds as a share of gross sales.', reads: false },
            },
        });
        // Every client still draws it: one table that says nothing, for them all.
        const { sources } = readDashboardDefinition(seen.definition)!;
        expect(Object.values(sources)).toEqual([{ dataset: 'hidden', table: 'hidden' }]);
        const run = await f.dashboards.run('bob', f.id, {});
        expect(run.blocks).toEqual({
            refunds: { status: 'no_access', source: 'Refunds' },
            rate: { status: 'no_access', source: 'Refund rate' },
        });
        const explained = [];
        for (const [block, metric] of [
            ['refunds', 'refunds'],
            ['rate', 'refund_rate'],
        ] as const) {
            explained.push(await f.dashboards.explain('bob', f.id, { block, metric }));
            explained.push(await f.dashboards.explainRows('bob', f.id, { block, metric }));
        }
        expect(explained[0]).toEqual({
            ...{ schema: 1, version: 1, answer: { status: 'no_access', source: 'Refunds' } },
            metric: { ...words, metric: 'refunds', label: 'Refunds' },
        });
        // The rows, asked for by themselves, of either part: the refusal and nothing else.
        for (const read of [0, 1] as const) {
            expect(await f.dashboards.explainRows('bob', f.id, { block: 'rate', metric: 'refund_rate', read })).toEqual(
                { schema: 1, version: 1, answer: { status: 'no_access', source: 'Refund rate' } },
            );
        }
        // Its id is random letters, which may happen to spell one of them.
        const told = JSON.stringify([seen, run, explained, await f.dashboards.versions('bob', f.id)]).replaceAll(
            f.id,
            '',
        );
        for (const word of secrets(f)) {
            expect(told, word).not.toContain(word);
        }
        // Whoever reads the data still gets it all.
        const alices = await f.dashboards.shown(
            'alice',
            (await f.dashboards.read('alice', f.id)).answer.dashboard,
            false,
        );
        expect(alices.metrics!.names.refunds).toMatchObject({ reads: true, unit: { currency: 'USD' } });
        expect(JSON.stringify(alices.definition)).toContain(f.ledger);
    });

    it('isn’t told how the dashboard narrows and splits such a metric either, unless they may change it', async () => {
        const f = await world();
        const west = { field: 'region', op: 'is', value: 'West' };
        const table = (metric: string) => ({
            type: 'table',
            title: 'By place',
            query: {
                metric,
                window: 'this_month',
                groupBy: ['region'],
                filter: west,
                sort: [{ field: 'region', dir: 'asc' }],
            },
            label: { column: 'region', label: 'Place' },
            columns: [{ column: metric }],
            detail: {
                query: { metric, window: 'this_month', groupBy: ['region'], filter: west },
                label: { column: 'region', label: 'Place' },
            },
        });
        const chart = {
            ...{ type: 'bar', title: 'In a chart', x: 'region', xLabel: 'Place' },
            query: { metric: 'refunds', window: 'this_month', groupBy: ['region'], filter: west },
            series: [{ column: 'refunds' }],
        };
        const { query: _, detail: _d, ...borrowed } = table('refunds');
        const saved = await create(
            f,
            dashboard(
                {
                    theirs: table('refunds'),
                    chart,
                    // Another block's figures, whose columns it names itself.
                    same: { ...borrowed, query: { block: 'theirs' } },
                    ours: table('gross_sales'),
                },
                { metrics: { refunds: { version: 1 }, gross_sales: { version: 1 } } },
            ),
        );
        goLive(f, saved);
        const { id } = saved.dashboard;
        const seen = async (who: string, whole: boolean) => {
            const { answer } = await f.dashboards.read(who, id);
            const { definition } = await f.dashboards.shown(who, answer.dashboard, whole);
            return (definition as { blocks: Record<string, unknown> }).blocks;
        };
        const agents = async (who: string) => {
            const reads = dataReads({ specs: f.specs, dashboards: f.dashboards });
            const answer = await reads.readDashboard({ kind: 'user', userId: who, agent: true }, id);
            return (answer as { definition: { blocks: Record<string, unknown> } }).definition.blocks;
        };
        f.editors.delete('bob');
        for (const blocks of [await seen('bob', false), await seen('bob', true), await agents('bob')]) {
            const { ours, ...locked } = blocks;
            expect(JSON.stringify(locked)).not.toMatch(/region|West/);
            expect(locked).toMatchObject({
                chart: { x: 'split_1', xLabel: 'Place' },
                same: { label: { column: 'split_1', label: 'Place' } },
            });
            // Still a block every client can draw, with its author's own words.
            expect(blocks.theirs).toMatchObject({
                title: 'By place',
                label: { column: 'split_1', label: 'Place' },
                detail: { label: { column: 'split_1' } },
            });
            // What he reads the data of is as it was.
            expect(ours).toMatchObject({ label: { column: 'region' }, query: { filter: west } });
        }
        expect(
            readDashboardDefinition(
                (await f.dashboards.shown('bob', (await f.dashboards.read('bob', id)).answer.dashboard, false))
                    .definition,
            )!.blocks.theirs,
        ).toMatchObject({ type: 'table' });
        // Whoever may change it gets it as it was saved: saving less would lose the rest.
        f.editors.add('bob');
        expect((await seen('bob', true)).theirs).toEqual(table('refunds'));
        expect((await agents('bob')).theirs).toEqual(table('refunds'));
        expect(JSON.stringify((await seen('bob', false)).theirs)).not.toMatch(/region|West/);
    });

    it('sees a metric through a dashboard only while it is published, there, and theirs to open', async () => {
        const f = await world();
        const { versionId } = (f.ids() as Array<{ metric: string; versionId: string }>).find(
            ({ metric }) => metric === 'refunds',
        )!;
        const shows = (who: string | DataReader = 'bob') => f.dashboards.shows(who, versionId);
        expect([await shows(), await shows('alice')]).toEqual([true, true]);
        expect(await f.dashboards.shows('bob', 'another')).toBe(false);
        // Without metrics the dashboard isn't there.
        f.flag.without = ['bob'];
        expect([await shows(), await shows('alice')]).toEqual([false, true]);
        f.flag.without = [];
        // A socio outside a chat reaches no Space's dashboards.
        expect(await shows(f.socio as DataReader)).toBe(false);
        const set = (column: string, value: unknown) =>
            f.db.prepare(`UPDATE dashboards SET ${column} = ? WHERE id = ?`).run(value as string, f.id);
        set('status', 'draft');
        expect([await shows(), await shows('alice')]).toEqual([false, false]);
        set('status', 'published');
        set('deletedAt', 5);
        expect(await shows('alice')).toBe(false);
    });
});

it('finds the person’s draft dashboards a discarded metric was in, through a ratio too', async () => {
    const f = await fixture();
    await published(f, flow(f.sales));
    await make(f, refunds(f.sales));
    await make(f, rate());
    const named = (title: string, metric: string) => ({
        ...dashboard({ one: tiles({ ...month, metric }, metric) }, { metrics: { [metric]: { version: 1 } } }),
        title,
    });
    const [ratio, direct, other] = [
        await create(f, named('Rates', 'refund_rate')),
        await create(f, named('Money back', 'refunds')),
        await create(f, named('Sales', 'gross_sales')),
    ].map(({ dashboard: d }) => d);
    const gone = await f.service.discard('alice', 'refunds', { version: 1, baseRevision: 1 });
    expect(gone).toMatchObject({
        usedBy: ['refund_rate'],
        dashboards: [
            { id: direct!.id, title: 'Money back' },
            { id: ratio!.id, title: 'Rates' },
        ],
    });
    // They still open, and say it is gone; the other one is as it was.
    const names = async (id: string) =>
        (await f.dashboards.shown('alice', (await f.dashboards.read('alice', id)).answer.dashboard, false)).metrics!
            .names;
    expect(await names(direct!.id)).toEqual({ refunds: { version: 1, gone: true } });
    expect(await names(ratio!.id)).toEqual({ refund_rate: { version: 1, gone: true } });
    expect(await names(other!.id)).toMatchObject({ gross_sales: { reads: true } });
    // Told only to who sees them, of drafts, and with metrics.
    const ids = (f.ids() as Array<{ versionId: string }>).map(({ versionId }) => versionId);
    expect(await f.dashboards.draftsOver('alice', ids)).toHaveLength(3);
    expect(await f.dashboards.draftsOver('bob', ids)).toEqual([]);
    goLive(f, { dashboard: other } as DashboardResponse);
    expect((await f.dashboards.draftsOver('alice', ids)).map(({ title }) => title)).toEqual(['Money back', 'Rates']);
    f.flag.without = ['alice'];
    expect(await f.dashboards.draftsOver('alice', ids)).toEqual([]);
});

it('finds one over a ratio whose other part the person can’t read any more', async () => {
    const f = await fixture();
    await f.share(f.ledger);
    await published(f, flow(f.sales));
    await make(f, refunds(f.ledger), 'bob');
    await make(f, rate(), 'bob');
    const definition = dashboard(
        { one: tiles({ ...month, metric: 'refund_rate' }, 'refund_rate') },
        { metrics: { refund_rate: { version: 1 } } },
    );
    const { dashboard: mine } = await f.dashboards.create('bob', { definition });
    await f.share(f.sales, false);
    // The ratio isn't named, since he doesn't see it now; his dashboard he does.
    expect(await f.service.discard('bob', 'refunds', { version: 1, baseRevision: 1 })).toMatchObject({
        usedBy: [],
        dashboards: [{ id: mine.id, title: 'Acme' }],
    });
});

describe('who sees one', () => {
    const counted = (people: number, withoutData: number) => ({ schema: 1, people, withoutData });
    const unknown = { schema: 1, people: 2, unknown: 'no_access' };

    it('counts the data its metrics read, a ratio’s two tables too', async () => {
        const f = await fixture();
        await published(f, flow(f.sales));
        await published(f, refunds(f.ledger));
        await published(f, rate());
        const named = (metric: string) =>
            dashboard({ one: tiles({ ...month, metric }, metric) }, { metrics: { [metric]: { version: 1 } } });
        const ask = async (definition: unknown, who = 'alice') => {
            const saved = await create(f, definition);
            goLive(f, saved);
            return f.dashboards.audience(who, saved.dashboard.id);
        };
        // Bob reads the sales, and not the ledger the refunds are in.
        expect(await ask(sales())).toEqual(counted(2, 0));
        expect(await ask(named('refunds'))).toEqual(counted(2, 1));
        expect(await ask(named('refund_rate'))).toEqual(counted(2, 1));
        // He isn't told who reads what he can't.
        expect(await ask(sales(), 'bob')).toEqual(counted(2, 0));
        expect(await ask(named('refunds'), 'bob')).toEqual(unknown);
        expect(await ask(named('refund_rate'), 'bob')).toEqual(unknown);
        // Beside a plain table: either is enough.
        const both = { ...sales(), sources: { pay: { dataset: f.ledger, table: 'payments' } } };
        expect(await ask(both)).toEqual(counted(2, 1));
        await f.share(f.sales, false);
        expect(await ask(sales())).toEqual(counted(2, 1));
    });

    it('says how many of the others see it only as admins, never that the person does', async () => {
        const f = await fixture();
        await published(f, flow(f.sales));
        const saved = await create(f, sales());
        goLive(f, saved);
        const ask = (who: string) => f.dashboards.audience(who, saved.dashboard.id);
        f.asAdmin.add('bob');
        expect(await ask('alice')).toEqual({ ...counted(2, 0), admins: 1 });
        expect(await ask('bob')).toEqual(counted(2, 0));
    });

    it('counts those without metrics too, who see it all the same', async () => {
        const f = await fixture();
        await published(f, flow(f.sales));
        const [metrics, without] = [await create(f, sales()), await create(f, plain(f.sales))];
        goLive(f, metrics);
        goLive(f, without);
        const ask = (saved: DashboardResponse) => f.dashboards.audience('alice', saved.dashboard.id);
        expect([await ask(metrics), await ask(without)]).toEqual([counted(2, 0), counted(2, 0)]);
        f.flag.without = ['bob'];
        await f.dashboards.read('bob', metrics.dashboard.id);
        expect([await ask(metrics), await ask(without)]).toEqual([counted(2, 0), counted(2, 0)]);
    });
});

describe('the rows left open in a table', () => {
    const table = (query: Json) => ({
        type: 'table',
        title: 'By region',
        query: { window: 'this_month', groupBy: ['region'], ...query },
        label: { column: 'region', label: 'Region' },
        columns: [{ column: 'gross_sales' }],
        detail: { query: { metric: 'gross_sales', window: 'this_month', bucket: 'day' } },
    });
    const byRegion = (version: number, query: Json = { metric: 'gross_sales' }, more: Json = {}) =>
        dashboard({ regions: table(query) }, { metrics: { gross_sales: { version }, ...more } });
    const open = { regions: ['["West"]'] };
    const rows = async (f: World, id: string) => (await f.store.state(id, 'alice'))?.open;
    /** A next version of the metric, published through the store as the first was. */
    const next = async (f: World, definition: Json) => {
        const { revision, versions } = (await f.repo.get('gross_sales'))!;
        await f.service.save('alice', 'gross_sales', {
            version: versions[0]!.version,
            baseRevision: revision,
            definition,
        });
        await publishAsIs(f, 'gross_sales');
    };

    it('stay with another figure or version of the same table, and go with a version that reads another', async () => {
        const f = await fixture();
        await published(f, flow(f.sales));
        await published(f, refunds(f.sales));
        await next(f, flow(f.sales, 'gross_sales', { exclude: [] }));
        const verified = { field: 'kind', op: 'is', value: 'charge' };
        await next(f, flow(f.sales, 'gross_sales', { source: { dataset: f.sales, table: 'payments', verified } }));
        await next(f, flow(f.ledger));
        let saved = await create(f, byRegion(1));
        const { id } = saved.dashboard;
        await f.dashboards.saveState('alice', id, { open }, 1);
        saved = await update(f, saved, byRegion(2));
        expect(await rows(f, id)).toEqual(open);
        const both = byRegion(2, { metrics: ['gross_sales', 'refunds'] }, { refunds: { version: 1 } });
        saved = await update(f, saved, both);
        expect(await rows(f, id)).toEqual(open);
        // Other rows are verified: other figures, in the same rows.
        saved = await update(f, saved, byRegion(3));
        expect(await rows(f, id)).toEqual(open);
        saved = await update(f, saved, byRegion(4));
        expect(await rows(f, id)).toEqual({});
    });

    it('aren’t brought back by a request that a save of the dashboard overtakes', async () => {
        const f = await fixture();
        await published(f, flow(f.sales));
        await next(f, flow(f.ledger));
        const saved = await create(f, byRegion(1));
        const { id } = saved.dashboard;
        await f.dashboards.saveState('alice', id, { open }, 1);
        // The request has read version 1 when version 2 is written; then its own write runs.
        const write = f.store.updateState.bind(f.store);
        for (const version of [1, undefined]) {
            const now = (await f.store.get(id))!;
            const other = now.version % 2 ? byRegion(2) : byRegion(1);
            f.store.updateState = async (...asked) => {
                await f.dashboards.update('alice', id, { baseVersion: now.version, definition: other });
                return write(...asked);
            };
            await f.dashboards.saveState('alice', id, { open }, version && now.version);
            f.store.updateState = write;
            expect((await f.store.get(id))!.version).toBe(now.version + 1);
            expect(await rows(f, id)).toEqual({});
        }
    });
});
