/**
 * `POST /dashboards/:id/newer/compare`: a metric's figures on a dashboard by the
 * version it uses and by the newest one, and what the two count differently.
 */
import { afterEach, expect, it, vi } from 'vitest';

import { sqliteData } from '@socio/data/open';
import type { BlockAnswer } from '@socio/shared/dashboards/api';
import { tileFigure } from '@socio/shared/dashboards/blocks';
import { versionChanges, type VersionComparison } from '@socio/shared/dashboards/newer-version';
import type { MetricDefinition } from '@socio/shared/metrics/definition';
import type { MetricUnit } from '@socio/shared/metrics/units';

import { SqliteDashboards } from '../src/server/dashboards/infra/sqlite/dashboards.js';
import { DashboardRuns } from '../src/server/dashboards/runs.js';
import { Dashboards } from '../src/server/dashboards/service.js';

import { flowMetric, make, metricsWorld, published, publishMetric, refundsMetric } from './helpers/metrics-world.js';

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
    vi.restoreAllMocks();
    for (const fn of cleanup.splice(0).reverse()) {
        await fn();
    }
});

type Json = Record<string, unknown>;
const row = (id: string, kind: string, amount_cents: number, day: string, region = 'north') => ({
    ...{ id, kind, amount_cents, paid_on: `${day}T00:00:00Z`, region, is_test: false },
});
const ROWS = [
    row('p1', 'charge', 1_000, '2025-11-01'),
    row('p2', 'charge', 400, '2025-11-28', 'south'),
    row('p3', 'refund', 250, '2025-11-29'),
    row('p4', 'charge', 70, '2025-12-02', 'south'),
];
const NOVEMBER = { between: ['2025-11-01', '2025-11-30'] };
const DECEMBER = { between: ['2025-12-01', '2025-12-31'] };
const SOUTH = { label: 'The south', when: { field: 'region', op: 'is', value: 'south' } };
const TESTS = flowMetric('any').exclude[0]!;

const tiles = (query: Json, measure = 'gross_sales') => ({ type: 'tiles', title: 'T', query, tiles: [{ measure }] });

const RUN = DashboardRuns.prototype.run;
async function world(rows: Json[] = ROWS) {
    const f = await metricsWorld(cleanup, rows);
    const editors = new Set(['alice', 'bob']);
    const changes = { version: undefined as (() => string) | undefined };
    const dashboards = new Dashboards({
        repo: new SqliteDashboards(sqliteData(f.db)),
        spaces: {
            spaces: () => [{ id: 's1' }],
            readsSpace: () => true,
            editsSpace: (userId: string) => editors.has(userId),
        } as never,
        specs: { ...f.specs, dataVersion: (...asked) => changes.version?.() ?? f.specs.dataVersion(...asked) },
        metrics: {
            on: () => true,
            used: (...asked) => f.service.used(...asked),
            unrecorded: async () => [],
            newerParts: async () => ({}),
            kept: (...asked) => f.service.kept(...asked),
            publishWith: (...asked) => f.service.publishWith(...asked),
            publishProblems: (...asked) => f.service.publishProblems(...asked),
        },
        workspaceTimeZone: () => 'UTC',
    });
    const save = async (blocks: Json, metrics: string[] = ['gross_sales'], more: Json = {}) => {
        const definition = {
            ...{ schema: 1, title: 'Acme', sources: {}, blocks },
            metrics: Object.fromEntries(metrics.map((name) => [name, { version: 1 }])),
            layout: { rows: Object.keys(blocks).map((name) => ({ blocks: [name] })) },
            ...more,
        };
        const { dashboard } = await dashboards.create('alice', { definition } as never);
        f.db.prepare("UPDATE dashboards SET status = 'published', spaceId = 's1' WHERE id = ?").run(dashboard.id);
        return { id: dashboard.id, version: dashboard.version, definition };
    };
    /** Version 2 of a metric, published. */
    const next = async (definition: Json) => {
        const name = String(definition.metric);
        const { revision } = (await f.repo.get(name))!;
        await f.service.save('alice', name, { version: 1, baseRevision: revision, definition });
        await publishMetric(f, name, 2, (await f.repo.get(name))!.revision);
    };
    /** Does this once both versions' figures are in: each time they are, or so many times. */
    const afterRuns = (act: () => unknown, times = Infinity) => {
        const run = RUN;
        let n = 0;
        vi.spyOn(DashboardRuns.prototype, 'run').mockImplementation(async function (this: DashboardRuns, ...asked) {
            const answer = await run.apply(this, asked);
            if (++n % 2 === 0 && n / 2 <= times) {
                await act();
            }
            return answer;
        });
    };
    const compare = async (id: string, who = 'alice', metric = 'gross_sales') =>
        (await dashboards.compareVersions(who, id, { metric })).comparison;
    return { ...f, dashboards, editors, changes, save, next, compare, afterRuns };
}
const valueOf = (answer: BlockAnswer, measure = 'gross_sales') =>
    answer.status === 'ok' ? tileFigure(answer.result, measure) : answer.status;
const figures = (comparison: VersionComparison | null, measure?: string) =>
    comparison!.figures.map(({ blocks, from, to }) => [
        blocks.map(({ block, detail }) => (detail ? `${block}.detail` : block)),
        valueOf(from, measure),
        valueOf(to, measure),
    ]);

it('gives each figure once by both versions, over the dates and rows its blocks show', async () => {
    const f = await world();
    await published(f, flowMetric(f.sales));
    const month = { metric: 'gross_sales', window: NOVEMBER };
    const blocks = {
        total: tiles(month),
        days: {
            ...{ type: 'line', title: 'Days', xLabel: 'Day', series: [{ column: 'gross_sales' }] },
            query: { ...month, bucket: 'day', compare: 'previous' },
        },
        regions: {
            ...{ type: 'table', title: 'Regions', label: { column: 'region', label: 'Region' } },
            columns: [{ column: 'gross_sales' }],
            query: { ...month, groupBy: ['region'] },
            detail: { query: { metric: 'gross_sales', window: DECEMBER, bucket: 'day' } },
        },
        south: tiles({ ...month, filter: { field: 'region', op: 'is', value: 'south' } }),
    };
    const saved = await f.save(blocks);
    // Nothing newer yet.
    expect(await f.compare(saved.id)).toBeNull();
    await f.next(flowMetric(f.sales, 'gross_sales', { exclude: [TESTS, SOUTH] }));
    const got = await f.compare(saved.id);
    expect(figures(got)).toEqual([
        [['total', 'days', 'regions'], 1_400, 1_000],
        [['regions.detail'], 70, null],
        [['south'], 400, null],
    ]);
    expect(got!.figures.map(({ filter }) => filter)).toEqual([undefined, undefined, SOUTH.when]);
    // Why there is none is said as on the dashboard.
    expect(got!.figures[1]!.to).toMatchObject({ result: { totalsEmpty: { gross_sales: 'no_rows' } } });
    expect(got).toMatchObject({
        ...{ metric: 'gross_sales', more: 0, ratios: [] },
        from: { version: 1, unit: { unit: 'money', currency: 'USD' } },
        to: { version: 2, label: 'Gross sales' },
        changes: [{ what: 'leaves_out', added: ['The south'], removed: [], changed: [] }],
    });
    expect(got).not.toHaveProperty('unsteady');
    expect(got!.to).not.toHaveProperty('recordedFrom');
    // What it says of the newer version is what the dashboard shows once it is moved.
    const definition = { ...saved.definition, metrics: { gross_sales: { version: 2 } } };
    await f.dashboards.update('alice', saved.id, { baseVersion: saved.version, definition } as never);
    const run = await f.dashboards.run('alice', saved.id, {} as never);
    expect(valueOf(run.blocks.total!)).toBe(1_000);
    expect(await f.compare(saved.id)).toBeNull();
});

it('compares only over one state of the data, and says when it can’t', async () => {
    const f = await world();
    await published(f, flowMetric(f.sales));
    const { id } = await f.save({ total: tiles({ metric: 'gross_sales', window: NOVEMBER }) });
    await f.next(flowMetric(f.sales, 'gross_sales', { exclude: [TESTS, SOUTH] }));
    const runs = vi.spyOn(DashboardRuns.prototype, 'run');
    let n = 0;
    // A write while both were read the first time, and none the second.
    f.changes.version = () => String(Math.min(++n, 2));
    expect(await f.compare(id)).not.toHaveProperty('unsteady');
    expect(runs).toHaveBeenCalledTimes(4);
    // One each time.
    f.changes.version = () => String(++n);
    expect(await f.compare(id)).toMatchObject({ unsteady: true });
    expect(runs).toHaveBeenCalledTimes(8);
    // A real write is one.
    f.changes.version = undefined;
    // A socio's write to a shared dataset waits for a person.
    await f.share(f.sales, false);
    const before = f.specs.dataVersion('alice', f.sales);
    expect(f.specs.dataVersion('alice', f.sales)).toBe(before);
    const more = [row('p9', 'charge', 5, '2025-11-03')];
    const wrote = await f.data.write(f.socio as never, f.sales, { op: 'insert', table: 'payments', rows: more });
    expect(wrote).not.toHaveProperty('approval');
    expect(f.specs.dataVersion('alice', f.sales)).not.toBe(before);
    expect(figures(await f.compare(id))).toEqual([[['total'], 1_405, 1_005]]);
});

it('is for who may change the dashboard and reads the newer version’s data', async () => {
    const f = await world();
    await published(f, flowMetric(f.sales));
    const { id } = await f.save({ total: tiles({ metric: 'gross_sales', window: NOVEMBER }) });
    // Over data that Bob doesn't read.
    await f.next(flowMetric(f.ledger));
    expect(await f.compare(id)).toMatchObject({
        changes: [
            { what: 'table', from: { dataset: 'Acme sales' }, to: { dataset: 'Acme ledger', table: 'payments' } },
        ],
    });
    expect(await f.compare(id, 'bob')).toBeNull();
    // The other way round, he is told of the newer one, and of the other only that he can't read it.
    await published(f, flowMetric(f.ledger, 'net_sales', { exclude: undefined }));
    const net = await f.save({ total: tiles({ metric: 'net_sales', window: NOVEMBER }, 'net_sales') }, ['net_sales']);
    await f.next(flowMetric(f.sales, 'net_sales', { exclude: [SOUTH] }));
    const his = await f.compare(net.id, 'bob', 'net_sales');
    expect(figures(his, 'net_sales')).toEqual([[['total'], 'no_access', 1_000]]);
    expect(his).not.toHaveProperty('unsteady');
    expect(his).not.toHaveProperty('changes');
    expect(his!.from).toEqual({ version: 1, label: 'Gross sales', meaning: 'Payments received.' });
    expect(JSON.stringify(his)).not.toMatch(new RegExp(`ledger|${f.ledger}`));
    f.editors.delete('bob');
    await expect(f.compare(id, 'bob')).rejects.toMatchObject({ status: 403 });
    expect(await f.compare(id, 'alice', 'refunds')).toBeNull();
    // Nothing may move to one that is archived.
    await f.service.archive('alice', 'gross_sales', { baseRevision: (await f.repo.get('gross_sales'))!.revision });
    expect(await f.compare(id)).toBeNull();
});

it('names the ratios that stay on another version of it, and compares a ratio by its own', async () => {
    const f = await world();
    await published(f, flowMetric(f.sales));
    await published(f, refundsMetric(f.sales));
    const rate = (sales: number) => ({
        ...{ schema: 1, metric: 'refund_rate', label: 'Refund rate', meaning: 'Refunds of sales.', kind: 'ratio' },
        numerator: { metric: 'refunds', version: 1 },
        denominator: { metric: 'gross_sales', version: sales },
    });
    await make(f, rate(1));
    await publishMetric(f, 'refund_rate', 1, 1);
    const month = (metric: string) => tiles({ metric, window: NOVEMBER }, metric);
    const { id } = await f.save({ sales: month('gross_sales'), rate: month('refund_rate') }, [
        'gross_sales',
        'refund_rate',
    ]);
    await f.next(flowMetric(f.sales, 'gross_sales', { exclude: [TESTS, SOUTH] }));
    expect(await f.compare(id)).toMatchObject({ ratios: [{ metric: 'refund_rate', label: 'Refund rate', uses: 1 }] });
    // The ratio has no newer version until its owner publishes one.
    expect(await f.compare(id, 'alice', 'refund_rate')).toBeNull();
    await f.next(rate(2));
    const got = await f.compare(id, 'alice', 'refund_rate');
    expect(got!.changes).toEqual([
        {
            ...{ what: 'part', place: 1 },
            from: { metric: 'gross_sales', label: 'Gross sales', version: 1 },
            to: { metric: 'gross_sales', label: 'Gross sales', version: 2 },
        },
    ]);
    expect(figures(got, 'refund_rate')).toEqual([[['rate'], expect.closeTo(250 / 1_400), 0.25]]);
});

it('takes dates and filters for the same once their values are filled in, and names every block that shows them', async () => {
    const f = await world();
    await published(f, flowMetric(f.sales));
    const month = { metric: 'gross_sales', window: NOVEMBER };
    const inRegion = (value: unknown) => ({ field: 'region', op: 'is', value });
    const { id } = await f.save(
        {
            fixed: tiles(month),
            chosen: tiles({ ...month, window: { $param: 'dates' } }),
            shares: tiles({ block: 'fixed' }),
            south: tiles({ ...month, filter: inRegion('south') }),
            where: tiles({ ...month, filter: inRegion({ $param: 'where' }) }),
        },
        ['gross_sales'],
        {
            parameters: [
                { name: 'dates', label: 'Dates', kind: 'date_range', default: NOVEMBER.between },
                {
                    ...{ name: 'where', label: 'Where', kind: 'choice', default: 'south' },
                    choices: ['north', 'south'].map((value) => ({ value, label: value })),
                },
            ],
        },
    );
    await f.next(flowMetric(f.sales, 'gross_sales', { exclude: [TESTS, SOUTH] }));
    expect(figures(await f.compare(id))).toEqual([
        [['fixed', 'shares', 'chosen'], 1_400, 1_000],
        [['south', 'where'], 400, null],
    ]);
    const north = await f.dashboards.compareVersions('alice', id, {
        metric: 'gross_sales',
        params: { where: 'north' },
    });
    expect(figures(north.comparison)).toHaveLength(3);
});

it('tells nothing of data that was taken away while it was read', async () => {
    const f = await world();
    await published(f, flowMetric(f.sales));
    const { id } = await f.save({ total: tiles({ metric: 'gross_sales', window: NOVEMBER }) });
    await f.next(flowMetric(f.sales, 'gross_sales', { exclude: [TESTS, SOUTH] }));
    // Bob reads both until the figures are in, and then not the version used.
    const used = f.service.used.bind(f.service);
    let gone = false;
    vi.spyOn(f.service, 'used').mockImplementation(async (who, uses, through) => {
        const found = await used(who, uses, through);
        return gone && through === 'dashboard'
            ? found.map((one) => one && { ...one, reads: false, readsParts: [] })
            : found;
    });
    expect(await f.compare(id, 'bob')).toHaveProperty('changes');
    f.afterRuns(() => void (gone = true));
    const his = await f.compare(id, 'bob');
    expect(his!.figures[0]!.from).toEqual({ status: 'no_access', source: 'gross_sales' });
    expect(his!.from).toEqual({ version: 1, label: 'Gross sales', meaning: 'Payments received.' });
    expect(his).not.toHaveProperty('changes');
    // Without the newer one's data there is nothing to move to.
    gone = false;
    f.afterRuns(() => f.share(f.sales, false));
    expect(await f.compare(id, 'bob')).toBeNull();
});

it('counts a night recorded while both were read as another state of the data', async () => {
    const f = await world();
    const { time: _, exclude: _e, ...rest } = flowMetric(f.sales, 'open_orders', { kind: 'balance' });
    const level = { ...rest, measures: [{ name: 'open', op: 'sum', field: 'amount_cents' }], value: 'open' };
    await published(f, level);
    const { id } = await f.save({ open: tiles({ metric: 'open_orders' }, 'open_orders') }, ['open_orders']);
    await f.next({ ...level, exclude: [SOUTH] });
    const dated = { open: tiles({ metric: 'open_orders', window: NOVEMBER }, 'open_orders') };
    f.db
        .prepare("UPDATE dashboards SET definition = json_set(definition, '$.blocks', json(?)) WHERE id = ?")
        .run(JSON.stringify(dated), id);
    const versionId = await f.service.versionId('alice', { metric: 'open_orders', version: 2 });
    const night = (day: number) =>
        f.samples.record({
            ...{ versionId, day: `2025-11-${day}`, split: '', datasetId: f.sales, takenAt: 1, timeZone: 'UTC' },
            ...{ state: 'taken' as const, figure: { value: 7 }, groups: null },
        });
    let day = 29;
    f.afterRuns(() => night(++day), 1);
    const once = await f.compare(id, 'alice', 'open_orders');
    expect(once).not.toHaveProperty('unsteady');
    expect(figures(once, 'open_orders')).toEqual([[['open'], null, 7]]);
    expect(once!.to.recordedFrom).toBe('2025-11-30');
    day = 10;
    f.afterRuns(() => night(++day));
    expect(await f.compare(id, 'alice', 'open_orders')).toMatchObject({ unsteady: true });
});

it('says of a ratio which version it uses, of each part the person reads', async () => {
    const f = await world();
    await published(f, flowMetric(f.sales));
    const { id } = await f.save({ total: tiles({ metric: 'gross_sales', window: NOVEMBER }) });
    await f.next(flowMetric(f.sales, 'gross_sales', { exclude: [TESTS, SOUTH] }));
    const used = f.service.used.bind(f.service);
    let parts: Array<[version: number, reads: boolean]> = [];
    vi.spyOn(f.service, 'used').mockImplementation(async (...asked) =>
        (await used(...asked)).map(
            (one) =>
                one && {
                    ...one,
                    parts: parts.map(([version]) => ({ ...one.standing, version })),
                    readsParts: parts.map(([, reads]) => reads),
                },
        ),
    );
    const uses = async (...of: typeof parts) => {
        parts = of;
        return (await f.compare(id))!.ratios.map((ratio) => ratio.uses);
    };
    expect(await uses([2, true], [1, true])).toEqual([1]);
    expect(await uses([1, false], [2, true])).toEqual([]);
    expect(await uses([3, true], [1, true])).toEqual([3, 1]);
    expect(await uses([1, true], [1, true])).toEqual([1]);
});

it('tells that only verified rows are added up now', async () => {
    const f = await world();
    await published(f, flowMetric(f.sales));
    const { id } = await f.save({ total: tiles({ metric: 'gross_sales', window: NOVEMBER }) });
    const verified = { field: 'region', op: 'is', value: 'north' };
    await f.next(flowMetric(f.sales, 'gross_sales', { source: { dataset: f.sales, table: 'payments', verified } }));
    const got = await f.compare(id);
    expect(figures(got)).toEqual([[['total'], 1_400, 1_000]]);
    expect(got!.changes).toEqual([{ what: 'verified', to: verified }]);
});

it('reads so many figures and counts the others', async () => {
    const f = await world();
    await published(f, flowMetric(f.sales));
    const day = (n: number) => `2025-11-${String(n).padStart(2, '0')}`;
    const windows = Array.from({ length: 10 }, (_, i) => ({ between: [day(1), day(i + 1)] }));
    const { id } = await f.save(
        Object.fromEntries(windows.map((window, i) => [`b${i}`, tiles({ metric: 'gross_sales', window })])),
    );
    await f.next(flowMetric(f.sales, 'gross_sales', { exclude: [TESTS, SOUTH] }));
    const got = await f.compare(id);
    expect([got!.figures.length, got!.more]).toEqual([8, 2]);
});

it('says from which day a level has figures by each version', async () => {
    const f = await world();
    const { time: _, exclude: _e, ...rest } = flowMetric(f.sales, 'open_orders', { kind: 'balance' });
    const level = { ...rest, measures: [{ name: 'open', op: 'sum', field: 'amount_cents' }], value: 'open' };
    await published(f, level);
    const { id } = await f.save({ open: tiles({ metric: 'open_orders' }, 'open_orders') }, ['open_orders']);
    await f.next({ ...level, exclude: [SOUTH] });
    // Without dates it shows only what it is now, so no past is lost.
    const now = await f.compare(id, 'alice', 'open_orders');
    expect(figures(now, 'open_orders')).toEqual([[['open'], 1_720, 1_250]]);
    expect([now!.from, now!.to].some((one) => 'recordedFrom' in one)).toBe(false);

    const dated = { open: tiles({ metric: 'open_orders', window: NOVEMBER }, 'open_orders') };
    f.db
        .prepare("UPDATE dashboards SET definition = json_set(definition, '$.blocks', json(?)) WHERE id = ?")
        .run(JSON.stringify(dated), id);
    const keep = async (version: number, day: string, value: number) =>
        f.samples.record({
            versionId: await f.service.versionId('alice', { metric: 'open_orders', version }),
            ...{ day, split: '', datasetId: f.sales, takenAt: 1, timeZone: 'UTC', state: 'taken' as const },
            ...{ figure: { value }, groups: null },
        });
    await keep(1, '2025-10-01', 300);
    await keep(1, '2025-11-30', 500);
    const before = await f.compare(id, 'alice', 'open_orders');
    expect([before!.from.recordedFrom, before!.to.recordedFrom]).toEqual(['2025-10-01', null]);
    // The newer one has no past to show.
    expect(figures(before, 'open_orders')).toEqual([[['open'], 500, null]]);
    await keep(2, '2025-12-30', 480);
    expect((await f.compare(id, 'alice', 'open_orders'))!.to.recordedFrom).toBe('2025-12-30');
});

it('lists what a definition counts differently, and nothing of what it only words otherwise', () => {
    const usd: MetricUnit = { unit: 'money', basis: 'collected', currency: 'USD', minorUnits: true };
    const of = (extra: Json = {}, unit: MetricUnit = usd) => ({
        definition: flowMetric('ds_acme', 'gross_sales', extra) as unknown as MetricDefinition,
        unit,
        version: 1,
    });
    const changes = (extra: Json, unit?: MetricUnit) => versionChanges(of(), of(extra, unit), (id) => `the ${id}`);
    const [charges] = flowMetric('any').measures;
    expect(changes({})).toEqual([]);
    // Another label for the same rows, and a measure nothing uses.
    expect(changes({ exclude: [{ ...TESTS, label: 'Trials' }] })).toEqual([]);
    expect(changes({ measures: [charges, { name: 'n', op: 'count' }] })).toEqual([]);
    expect(changes({ label: 'Sales', meaning: 'Money in.' })).toEqual([
        { what: 'label', from: 'Gross sales', to: 'Sales' },
        { what: 'meaning', from: 'Payments received.', to: 'Money in.' },
    ]);
    expect(changes({ exclude: [{ ...TESTS, when: SOUTH.when }, SOUTH] })).toEqual([
        { what: 'leaves_out', added: ['The south'], removed: [], changed: ['Test orders'] },
    ]);
    expect(changes({ exclude: undefined, dimensions: ['kind'] })).toEqual([
        { what: 'leaves_out', added: [], removed: ['Test orders'], changed: [] },
        { what: 'splits', added: ['kind'], removed: ['region'] },
    ]);
    expect(changes({ time: { field: { coalesce: ['paid_on', 'made_on'] } } })).toEqual([
        { what: 'date', from: ['paid_on'], to: ['paid_on', 'made_on'] },
    ]);
    expect(changes({ source: { dataset: 'ds_acme', table: 'orders' } })).toEqual([
        {
            what: 'table',
            from: { id: 'ds_acme', dataset: 'the ds_acme', table: 'payments' },
            to: { id: 'ds_acme', dataset: 'the ds_acme', table: 'orders' },
        },
    ]);
    // Another dataset, though it goes by the same name.
    const other = { ...of({}), definition: flowMetric('ds_other') as unknown as MetricDefinition };
    expect(versionChanges(of(), other, () => 'Acme')).toEqual([
        {
            what: 'table',
            from: { id: 'ds_acme', dataset: 'Acme', table: 'payments' },
            to: { id: 'ds_other', dataset: 'Acme', table: 'payments' },
        },
    ]);
    const tax = { name: 'tax', op: 'sum', field: 'tax_cents' };
    expect(
        changes({ measures: [charges, tax], value: { sub: ['charges', 'tax'] } }, { ...usd, basis: 'booked' }),
    ).toEqual([
        { what: 'unit', from: usd, to: { ...usd, basis: 'booked' } },
        {
            what: 'figure',
            from: { value: 'charges', measures: [charges] },
            to: { value: { sub: ['charges', 'tax'] }, measures: [charges, tax] },
        },
    ]);
});

// `POST /dashboards/:id/newer/figure`: the one figure beside the words for what a newer version counts otherwise.
const newer = async (f: Awaited<ReturnType<typeof world>>, id: string, more: Json = {}, who = 'alice') =>
    (await f.dashboards.newerFigure(who, id, { block: 'total', metric: 'gross_sales', ...more } as never)).figure;
const USD = { unit: 'money', currency: 'USD', minorUnits: true };
const pair = (from: number, to: number) => ({
    from: { value: from, unit: expect.objectContaining(USD) },
    to: { value: to, unit: expect.objectContaining(USD) },
    since: expect.any(Number),
});

it('tells who sees a figure what it comes to the newer way, for the dates and rows its block shows', async () => {
    const f = await world();
    await published(f, flowMetric(f.sales));
    const { id } = await f.save(
        {
            total: tiles({ metric: 'gross_sales', window: { $param: 'dates' } }),
            north: tiles({
                ...{ metric: 'gross_sales', window: { $param: 'dates' } },
                filter: { field: 'region', op: 'is', value: 'north' },
            }),
        },
        ['gross_sales'],
        { parameters: [{ name: 'dates', label: 'Dates', kind: 'date_range', default: NOVEMBER.between }] },
    );
    // Nothing newer yet, and nothing read for it.
    const runs = vi.spyOn(DashboardRuns.prototype, 'run');
    expect(await newer(f, id)).toBeUndefined();
    expect(runs).not.toHaveBeenCalled();
    await f.next(flowMetric(f.sales, 'gross_sales', { exclude: [TESTS, SOUTH] }));
    // An editor, and someone who only reads it.
    f.editors.delete('bob');
    for (const who of ['alice', 'bob']) {
        expect(await newer(f, id, {}, who)).toEqual(pair(1_400, 1_000));
        expect(await newer(f, id, { block: 'north' }, who)).toEqual(pair(1_000, 1_000));
        expect(await newer(f, id, { params: { dates: ['2025-11-01', '2025-12-31'] } }, who)).toEqual(
            pair(1_470, 1_000),
        );
    }
    // It says which way it is of, as the words beside it do: one published in between is told apart.
    const told = async () =>
        (await f.service.used('bob', [{ metric: 'gross_sales', version: 1 }], 'dashboard'))[0]!.recounted!.changedAt;
    const [figure, since] = [await newer(f, id), await told()];
    expect(figure!.since).toBe(since);
    // The south's sales are all it had in December: no figure is no amount to say.
    expect(await newer(f, id, { params: { dates: DECEMBER.between } })).toBeUndefined();
    for (const other of [{ block: 'none' }, { metric: 'refunds' }]) {
        expect(await newer(f, id, other)).toBeUndefined();
    }
    await f.service.save('alice', 'gross_sales', {
        ...{ version: 2, baseRevision: (await f.repo.get('gross_sales'))!.revision },
        definition: flowMetric(f.sales, 'gross_sales', { exclude: [SOUTH] }),
    });
    await publishMetric(f, 'gross_sales', 3, (await f.repo.get('gross_sales'))!.revision);
    f.db.prepare('UPDATE metric_versions SET publishedAt = publishedAt + 5 WHERE version = 3').run();
    expect((await newer(f, id))!.since).toBe(await told());
    expect(await told()).not.toBe(since);
});

it('says no figure to who doesn’t read both versions’ data, nor over data that changed meanwhile', async () => {
    const f = await world();
    await published(f, flowMetric(f.sales));
    const { id } = await f.save({ total: tiles({ metric: 'gross_sales', window: NOVEMBER }) });
    await f.next(flowMetric(f.ledger));
    const runs = vi.spyOn(DashboardRuns.prototype, 'run');
    expect(await newer(f, id, {}, 'bob')).toBeUndefined();
    await published(f, flowMetric(f.ledger, 'net_sales', { exclude: undefined }));
    const net = await f.save({ total: tiles({ metric: 'net_sales', window: NOVEMBER }, 'net_sales') }, ['net_sales']);
    await f.next(flowMetric(f.sales, 'net_sales', { exclude: [SOUTH] }));
    expect(await newer(f, net.id, { metric: 'net_sales' }, 'bob')).toBeUndefined();
    expect(runs).not.toHaveBeenCalled();
    const own = await f.save({ total: tiles({ metric: 'gross_sales', window: NOVEMBER }) });
    await f.service.save('alice', 'gross_sales', {
        ...{ version: 2, baseRevision: (await f.repo.get('gross_sales'))!.revision },
        definition: flowMetric(f.sales, 'gross_sales', { exclude: [TESTS, SOUTH] }),
    });
    await publishMetric(f, 'gross_sales', 3, (await f.repo.get('gross_sales'))!.revision);
    expect(await newer(f, own.id, {}, 'bob')).toEqual(pair(1_400, 1_000));
    let n = 0;
    f.changes.version = () => String(++n);
    expect(await newer(f, own.id, {}, 'bob')).toBeUndefined();
    f.changes.version = undefined;
    // Its data was taken away while it was read.
    f.afterRuns(() => f.share(f.sales, false));
    expect(await newer(f, own.id, {}, 'bob')).toBeUndefined();
});

it('says what a level comes to now, and none for a level over dates', async () => {
    const f = await world();
    const { time: _, exclude: _e, ...rest } = flowMetric(f.sales, 'open_orders', { kind: 'balance' });
    const level = { ...rest, measures: [{ name: 'open', op: 'sum', field: 'amount_cents' }], value: 'open' };
    await published(f, level);
    const total = tiles({ metric: 'open_orders' }, 'open_orders');
    const { id } = await f.save({ total }, ['open_orders']);
    await f.next({ ...level, exclude: [SOUTH] });
    expect(await newer(f, id, { metric: 'open_orders' })).toEqual({
        ...pair(1_720, 1_250),
        level: true,
    });
    const dated = { total: tiles({ metric: 'open_orders', window: NOVEMBER }, 'open_orders') };
    f.db
        .prepare("UPDATE dashboards SET definition = json_set(definition, '$.blocks', json(?)) WHERE id = ?")
        .run(JSON.stringify(dated), id);
    expect(await newer(f, id, { metric: 'open_orders' })).toBeUndefined();
});
