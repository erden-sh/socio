/**
 * A level's past on a dashboard: from its nightly samples, for who reads its data
 * now, beside today's figure from its table; and only with its dates for a client
 * that shows them. Saves refuse such blocks still, so these are put in the store.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { sqliteData } from '@socio/data/open';
import { tableRowKey } from '@socio/shared/dashboards/blocks';
import { firstOfLevel } from '@socio/shared/dashboards/level-results';
import type { ReadResult } from '@socio/shared/dashboards/metric-merge';
import { recordedNotes } from '@socio/shared/dashboards/recorded-notes';
import type { SpecResult } from '@socio/shared/dataset-query/result';
import { dividedFigure, type Figure } from '@socio/shared/metrics/figure';
import type { SampleGroup } from '@socio/shared/metrics/samples';

import { dataReads } from '../src/server/dashboards/agent-read.js';
import { SqliteDashboards } from '../src/server/dashboards/infra/sqlite/dashboards.js';
import { Dashboards } from '../src/server/dashboards/service.js';

import { flowMetric, metricsWorld, publishAsIs, published, ratioMetric } from './helpers/metrics-world.js';
import { namesOnlyInTotals } from './helpers/missing-names.js';

type Json = Record<string, unknown>;
const cleanup: Array<() => unknown> = [];
beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-12-10T12:00:00Z') });
});
afterEach(async () => {
    vi.useRealTimers();
    for (const fn of cleanup.splice(0).reverse()) {
        await fn();
    }
});

const OCTOBER_ON = { between: ['2026-10-01', '2026-12-31'] };
const NOVEMBER = { between: ['2026-11-01', '2026-11-30'] };
const open = { metric: 'open_orders' };

async function world(
    workspaceTimeZone = 'UTC',
    {
        counted = false,
        averaged = false,
        regions = ['n', null, 'elsewhere'],
        amounts = [500, 200, 40],
        shape,
        more = [],
    }: {
        counted?: boolean;
        averaged?: boolean;
        regions?: Array<string | null>;
        amounts?: Array<number | null>;
        /** What the balance is made of, for another than a sum, a count or an average. */
        shape?: Json;
        /** Rows beside those. */
        more?: Json[];
    } = {},
) {
    const paid = (id: string, amount_cents: number | null, region: string | null) => ({
        id,
        amount_cents,
        region,
        kind: 'charge',
        paid_on: '2026-11-20T10:00:00Z',
    });
    const rows = amounts.flatMap((amount, i) => (i < regions.length ? [paid('abc'[i]!, amount, regions[i]!)] : []));
    const f = await metricsWorld(cleanup, [...rows, ...more]);
    await f.declare(f.sales, 'region', {
        kind: 'select',
        settings: {
            options: [
                { id: 'n', label: 'North', color: 'green' },
                { id: 's', label: 'South', color: 'blue' },
            ],
        },
    });
    const dimensions = ['region', 'kind'];
    const { time: _, exclude: _e, ...rest } = flowMetric(f.sales, 'open_orders', { kind: 'balance', dimensions });
    const measure = counted
        ? { name: 'open', op: 'count' as const }
        : { name: 'open', op: averaged ? ('avg' as const) : ('sum' as const), field: 'amount_cents' };
    const made = { measures: [measure], value: 'open', ...shape };
    await published(f, { ...rest, ...(counted ? { basis: undefined } : {}), ...made });
    await published(f, flowMetric(f.sales, 'gross_sales', { dimensions }));
    const versionId = await f.service.versionId('alice', { metric: 'open_orders', version: 1 });
    const runs = vi.spyOn(f.specs, 'run');
    const dashboards = new Dashboards({
        repo: new SqliteDashboards(sqliteData(f.db)),
        spaces: { spaces: () => [{ id: 's1' }], readsSpace: () => true, editsSpace: () => true } as never,
        specs: f.specs,
        metrics: {
            on: () => true,
            used: (...asked) => f.service.used(...asked),
            unrecorded: async () => [],
            newerParts: async () => ({}),
            kept: (...asked) => f.service.kept(...asked),
            publishWith: (...asked) => f.service.publishWith(...asked),
            publishProblems: (...asked) => f.service.publishProblems(...asked),
        },
        workspaceTimeZone: () => workspaceTimeZone,
    });
    const keep = (day: string, kept: number | SampleGroup[] | 'failed', datasetId = f.sales, at = `${day}T23:30:00Z`) =>
        f.samples.record({
            versionId,
            day,
            split: Array.isArray(kept) ? 'region' : '',
            datasetId,
            takenAt: Date.parse(at),
            timeZone: 'UTC',
            ...(typeof kept === 'number'
                ? { state: 'taken' as const, figure: { value: kept }, groups: null }
                : Array.isArray(kept)
                  ? { state: 'taken' as const, figure: null, groups: kept }
                  : { state: kept, figure: null, groups: null }),
        });
    /** A dashboard everyone sees, over one block's query. */
    const make = async (query: Json, more: Json = {}, detail?: Json) => {
        const named = ({ metric, metrics }: Json) => (metrics ?? (metric ? [metric] : [])) as string[];
        const names = [...new Set([...named(query), ...(detail ? named(detail) : [])])];
        const definition = {
            schema: 1,
            title: 'Acme',
            sources: {},
            metrics: Object.fromEntries(names.map((name) => [name, { version: 1 }])),
            layout: { rows: [{ blocks: ['b'] }] },
            blocks: {
                b: { type: 'tiles', title: 'B', query: { metric: 'open_orders' }, tiles: [{ measure: 'open_orders' }] },
            },
            ...more,
        };
        const saved = { ...definition, metrics: { open_orders: { version: 1 } } };
        const { dashboard } = await dashboards.create('alice', { definition: saved } as never);
        if (names.includes('gross_sales')) {
            const sales = await f.service.versionId('alice', { metric: 'gross_sales', version: 1 });
            f.db
                .prepare(
                    `INSERT INTO dashboard_metrics (dashboardId, metric, version, versionId) VALUES (?, 'gross_sales', 1, ?)`,
                )
                .run(dashboard.id, sales);
        }
        definition.blocks.b = {
            ...definition.blocks.b,
            query: query as never,
            tiles: names.map((measure) => ({ measure })),
        };
        if (detail) {
            definition.blocks.b = {
                type: 'table',
                title: 'B',
                query,
                label: { column: 'region', label: 'Region' },
                columns: named(query).map((column) => ({ column })),
                detail: { query: detail },
            } as never;
        }
        f.db
            .prepare("UPDATE dashboards SET status = 'published', spaceId = 's1', definition = ? WHERE id = ?")
            .run(JSON.stringify(definition), dashboard.id);
        return dashboard.id;
    };
    const run = async (id: string, dated = true, who = 'alice') =>
        (await dashboards.run(who, id, {}, undefined, dated)).blocks.b!;
    const result = async (id: string, dated = true, who = 'alice') => {
        const answer = await run(id, dated, who);
        expect(answer).toMatchObject({ status: 'ok' });
        return namesOnlyInTotals((answer as { result: SpecResult }).result);
    };
    return { ...f, dashboards, keep, make, run, result, runs };
}

it('reads the past from its samples and the month with today from its table', async () => {
    const f = await world();
    await f.keep('2026-10-31', 300);
    await f.keep('2026-11-28', 450);
    await f.keep('2026-12-09', 9);
    const got = await f.result(await f.make({ ...open, window: OCTOBER_ON, bucket: 'month' }));
    expect(got.rows.map(({ values }) => Object.values(values))).toEqual([
        ['2026-10-01', 300],
        ['2026-11-01', 450],
        ['2026-12-01', 740],
    ]);
    expect(got.rows.map(({ recorded }) => recorded)).toEqual([
        undefined,
        { open_orders: { sampledOn: '2026-11-28' } },
        undefined,
    ]);
    // December's is how much there is today, not a part of December.
    expect(got.rows.map(({ now, partial }) => [now, partial])).toEqual([
        [undefined, undefined],
        [undefined, undefined],
        [true, undefined],
    ]);
    // Never added up over time.
    expect(got.totals).toEqual({ open_orders: 740 });
    expect(got.window).toMatchObject({ from: '2026-10-01', to: '2026-12-31', partial: false });
    expect(f.runs).toHaveBeenCalledTimes(1);
});

it('asks nothing of the table for dates that are over, and says why there is no figure', async () => {
    const f = await world();
    await f.keep('2026-11-03', 100);
    const id = await f.make({ ...open, window: NOVEMBER });
    const got = await f.result(id);
    expect(got).toMatchObject({
        totals: { open_orders: null },
        totalsEmpty: { open_orders: 'not_sampled' },
        totalsRecorded: { open_orders: { notSampled: { last: '2026-11-03' } } },
    });
    expect(f.runs).not.toHaveBeenCalled();
});

it('compares with the level at the end of the earlier dates', async () => {
    const f = await world();
    await f.keep('2026-10-31', 300);
    await f.keep('2026-11-30', 450);
    const got = await f.result(await f.make({ ...open, window: NOVEMBER, compare: 'previous' }));
    expect(got.totals).toMatchObject({ open_orders: 450, 'open_orders:previous': 300 });
});

it('reads both dates by the one step chosen, where the earlier ones alone would get another', async () => {
    const f = await world();
    const kept = { '2024-01-07': 10, '2024-01-28': 20, '2024-07-07': 30, '2025-01-05': 40, '2025-07-06': 50 };
    for (const [day, value] of Object.entries(kept)) {
        await f.keep(day, value);
    }
    // 189 days, by week; 190 the year before, with February 29.
    const window = { between: ['2025-01-01', '2025-07-08'] };
    const by = async (bucket: string) => f.result(await f.make({ ...open, window, bucket, compare: 'previous_year' }));
    const [auto, week] = [await by('auto'), await by('week')];
    expect(auto.step).toBe('week');
    expect(auto.rows).toEqual(week.rows);
    const levels = auto.rows.map(({ values }) => values['open_orders:previous_year']).filter((one) => one !== null);
    expect(levels).toEqual(expect.arrayContaining([10, 20]));
});

it('keeps the values that aren’t choices apart from the empty ones, now as in the past', async () => {
    const f = await world();
    await f.keep('2026-11-30', 600);
    await f.keep('2026-11-30', [
        { group: 'n', value: 400 },
        { group: null, value: 150 },
        { group: null, value: 50, other: true },
    ]);
    const id = await f.make({ ...open, window: OCTOBER_ON, bucket: 'month', groupBy: ['region'] });
    const rows = (result: SpecResult, month: string) =>
        result.rows
            .filter(({ values }) => Object.values(values).includes(month))
            .map(({ values, other }) => [values.region, values.open_orders, !!other]);
    const dated = await f.result(id);
    expect(rows(dated, '2026-11-01')).toEqual(
        expect.arrayContaining([
            ['n', 400, false],
            [null, 150, false],
            [null, 50, true],
        ]),
    );
    expect(rows(dated, '2026-12-01')).toEqual(
        expect.arrayContaining([
            ['n', 500, false],
            [null, 200, false],
            [null, 40, true],
        ]),
    );
    expect(JSON.stringify(dated)).not.toContain('elsewhere');
    // An older client has no other way to tell the two apart.
    expect(rows(await f.result(id, false), '2026-12-01')).toContainEqual(['Other values', 40, false]);
});

it('gives a client that can’t say the day no figure of another day, and leaves everyone else’s whole', async () => {
    const f = await world();
    await f.keep('2026-10-31', 300);
    await f.keep('2026-11-28', 450);
    const id = await f.make({ ...open, window: OCTOBER_ON, bucket: 'month' });
    const figures = (result: SpecResult) => result.rows.map(({ values }) => values.open_orders);
    const [older, newer] = await Promise.all([f.result(id, false), f.result(id, true)]);
    expect(figures(older)).toEqual([300, null, 740]);
    expect(older.rows[1]).toEqual({
        values: { time: '2026-11-01', open_orders: null },
        empty: { open_orders: 'not_sampled' },
    });
    expect(older).not.toHaveProperty('totalsRecorded');
    expect(figures(newer)).toEqual([300, 450, 740]);
    // From the cache the older one's run left, too.
    const again = await f.result(id, true);
    expect(again.cached).toBe(true);
    expect(again.rows).toEqual(newer.rows);
});

it('shows the past only to who reads the data now, in the unit it was saved with', async () => {
    const f = await world();
    await f.keep('2026-11-30', 450);
    const id = await f.make({ ...open, window: NOVEMBER });
    expect((await f.result(id, true, 'bob')).totals).toEqual({ open_orders: 450 });
    await f.share(f.sales, false);
    const refused = await f.run(id, true, 'bob');
    expect(refused).toEqual({ status: 'no_access', source: expect.any(String) });
    // Lost while the samples were read.
    await f.share(f.sales);
    const between = f.samples.between.bind(f.samples);
    vi.spyOn(f.samples, 'between').mockImplementation(async (...asked) => {
        const samples = await between(...asked);
        await f.share(f.sales, false);
        return samples;
    });
    expect(await f.run(id, true, 'bob')).toMatchObject({ status: 'no_access' });
    vi.mocked(f.samples.between).mockRestore();
    await f.declare(f.sales, 'amount_cents', { kind: 'currency', settings: { currency: 'EUR', minorUnits: true } }, 1);
    expect(await f.run(id)).toMatchObject({ status: 'error', code: 'dashboards.figure_changed' });
});

it('explains to who can’t read the data neither a past figure, nor its day, nor why there is none', async () => {
    const f = await world();
    await f.keep('2026-11-30', 450);
    const told = async (id: string) => {
        const asked = { block: 'b', metric: 'open_orders' } as never;
        const { metric, answer } = await f.dashboards.explain('bob', id, asked, undefined, true);
        const [rows, query] = [
            await f.dashboards.explainRows('bob', id, asked),
            await f.dashboards.explainQuery('bob', id, asked),
        ];
        expect(query).toEqual(rows);
        return { answer, words: Object.keys(metric!).sort(), rows };
    };
    const kept = await f.make({ ...open, window: NOVEMBER });
    const never = await f.make({ ...open, window: { between: ['2026-10-01', '2026-10-31'] } });
    // The same words whether there is a record or not: all of the answer, so nothing else is in it.
    const refused = { status: 'no_access', source: expect.any(String) };
    const nothing = {
        answer: refused,
        words: ['label', 'meaning', 'metric', 'ownerUserId', 'version'],
        rows: { schema: 1, version: expect.any(Number), answer: refused },
    };
    await f.share(f.sales, false);
    expect(await told(kept)).toEqual(nothing);
    expect(await told(never)).toEqual(nothing);
    // Lost while the samples were read.
    const between = f.samples.between.bind(f.samples);
    vi.spyOn(f.samples, 'between').mockImplementation(async (...asked) => {
        const samples = await between(...asked);
        await f.share(f.sales, false);
        return samples;
    });
    for (const id of [kept, never]) {
        await f.share(f.sales);
        expect(await told(id)).toEqual(nothing);
    }
    // Lost before anyone is told that it was recorded.
    vi.mocked(f.samples.between).mockRestore();
    const used = f.service.used.bind(f.service);
    for (const ask of ['explainRows', 'explainQuery'] as const) {
        await f.share(f.sales);
        vi.spyOn(f.service, 'used').mockImplementationOnce(async (...asked) => {
            const found = await used(...asked);
            await f.share(f.sales, false);
            return found;
        });
        const { answer } = await f.dashboards[ask]('bob', kept, { block: 'b', metric: 'open_orders' });
        expect(answer).toEqual(refused);
    }
});

it('never shows a sample of another dataset', async () => {
    const f = await world();
    await f.keep('2026-11-30', 450, f.ledger);
    const got = await f.result(await f.make({ ...open, window: NOVEMBER }));
    expect(got.totals).toEqual({ open_orders: null });
});

it.each([
    ['Pacific/Kiritimati', 'ahead'],
    ['Pacific/Pago_Pago', 'behind'],
])('takes dates that end today for now when the workspace’s day is another (%s, %s)', async (zone) => {
    const f = await world(zone);
    vi.setSystemTime(Date.parse(zone.includes('Kiri') ? '2026-12-10T12:00:00Z' : '2026-12-10T05:00:00Z'));
    const today = { last_n: { count: 1, unit: 'day' } };
    const got = await f.result(await f.make({ ...open, window: today }, { timeZone: 'UTC' }));
    expect(got.totals).toEqual({ open_orders: 740 });
});

it('tells an agent the day in words', async () => {
    const f = await world();
    await f.keep('2026-11-28', 450);
    const id = await f.make({ ...open, window: OCTOBER_ON, bucket: 'month' });
    const reads = dataReads({ specs: f.specs, dashboards: f.dashboards } as never);
    const preview = (await reads.previewDashboard({ kind: 'user', userId: 'alice' }, { id })) as unknown as {
        blocks: Json[];
    };
    expect(preview.blocks[0]).toMatchObject({
        recordedInRows: {
            0: { open_orders: { recordedSince: '2026-11-28' } },
            1: { open_orders: { recordedOn: '2026-11-28' } },
        },
    });
});

it('tells an agent when groups were read hours before the day ended', async () => {
    const f = await world();
    await f.keep('2026-11-30', 450);
    await f.keep('2026-11-30', [{ group: 'north', value: 400 }], f.sales, '2026-11-30T19:00:00Z');
    const id = await f.make({ ...open, window: OCTOBER_ON, bucket: 'month', groupBy: ['region'] });
    const reads = dataReads({ specs: f.specs, dashboards: f.dashboards } as never);
    const preview = (await reads.previewDashboard({ kind: 'user', userId: 'alice' }, { id })) as unknown as {
        blocks: Json[];
    };
    expect(preview.blocks[0]).toMatchObject({
        groupsRecordedEarly: [{ day: '2026-11-30', at: '2026-11-30T19:00:00.000Z', timeZone: 'UTC' }],
        groupsRecordedEarlyNote: expect.stringContaining('may not add up to the total'),
    });
});

it('says when groups were read early also where the total is another day’s', async () => {
    const f = await world();
    await f.keep('2026-11-29', 450);
    await f.keep('2026-11-30', 'failed');
    await f.keep('2026-11-30', [{ group: 'n', value: 400 }], f.sales, '2026-11-30T19:00:00Z');
    const result = await f.result(await f.make({ ...open, window: NOVEMBER, groupBy: ['region'] }));
    expect(result).toMatchObject({
        totals: { open_orders: 450 },
        totalsRecorded: { open_orders: { sampledOn: '2026-11-29' } },
        recordedEarly: [{ day: '2026-11-30' }],
    });
});

it('says nothing of rows it leaves out of a preview that is too large', async () => {
    const texts = ['a', 'b', 'c', 'd', 'e'];
    const row: SpecResult['rows'][number] = {
        values: Object.fromEntries(texts.map((name) => [name, name.repeat(5000)])),
        recorded: { a: { sampledOn: '2026-11-28' } },
        other: true,
    };
    const result: SpecResult = {
        ...{ engine: 'sqlite', rows: [row], totals: null, truncated: false, timeZone: 'UTC', today: '2026-12-10' },
        columns: texts.map((name) => ({ name, kind: 'text', role: 'group' })),
        ...{ sourceRange: { from: '2026-11-01', to: '2026-11-30' }, at: 1, cached: false },
    };
    const names = Array.from({ length: 40 }, (_, i) => `b${i}`);
    const run = {
        ...{ schema: 1, version: 1, params: {}, timeZone: 'UTC', checks: [], at: 1 },
        blocks: Object.fromEntries(names.map((name) => [name, { status: 'ok', result }])),
    };
    const reads = dataReads({ specs: {}, dashboards: { run: async () => run } } as never);
    const { blocks, truncated } = (await reads.previewDashboard(
        { kind: 'user', userId: 'alice' },
        {
            id: 'd',
        },
    )) as unknown as { blocks: Json[]; truncated: boolean };
    expect(truncated).toBe(true);
    const about = blocks.map((block) => [
        (block.sample as unknown[]).length > 0,
        'recordedInRows' in block,
        'otherValuesRows' in block,
    ]);
    expect(about).toContainEqual([false, false, false]);
    expect(about.filter(([rows, ...said]) => said.some((is) => is !== rows))).toEqual([]);
});

it('doesn’t explain the past from today’s rows, and explains what stands beside it', async () => {
    const f = await world();
    await f.keep('2026-11-30', 450);
    const explained = async (id: string, metric: string) =>
        (await f.dashboards.explain('alice', id, { block: 'b', metric } as never)).answer;
    const both = { metrics: ['open_orders', 'gross_sales'] };
    const id = await f.make({ ...both, window: NOVEMBER });
    expect(await explained(id, 'open_orders')).toMatchObject({ status: 'error' });
    expect(await explained(id, 'gross_sales')).toMatchObject({ status: 'ok', value: 740 });
    // No sales beside what the level was then is 0, as the block shows it.
    const none = await f.make({ ...both, window: { between: ['2026-10-01', '2026-10-31'] } });
    expect(await explained(none, 'gross_sales')).toMatchObject({ value: null, empty: 'no_rows' });
    await f.keep('2026-10-31', 300);
    expect((await f.result(none)).totals).toEqual({ open_orders: 300, gross_sales: 0 });
    expect(await explained(none, 'gross_sales')).toMatchObject({ value: 0 });
    // Up to today, it is the level now.
    const now = await f.make({ ...open, window: OCTOBER_ON, bucket: 'month' });
    expect(await explained(now, 'open_orders')).toMatchObject({ status: 'ok', value: 740 });
});

it('explains a past figure by its sample, to clients that say its day', async () => {
    const f = await world('America/New_York');
    await f.keep('2026-11-28', 450);
    const explained = async (query: Json, metric = 'open_orders', dated = true) =>
        (await f.dashboards.explain('alice', await f.make(query), { block: 'b', metric } as never, undefined, dated))
            .answer;
    const november = { ...open, window: NOVEMBER };
    const asked = f.runs.mock.calls.length;
    expect(await explained(november)).toMatchObject({
        ...{ status: 'ok', value: 450, range: { from: '2026-11-01', to: '2026-11-30' } },
        ...{ timeZone: 'America/New_York', recordedZone: 'America/New_York' },
        reads: [
            {
                ...{ metric: 'open_orders', version: 1, value: 450, measures: [], leftOut: [] },
                // In the zone it was recorded in, which isn't the workspace's any more.
                recorded: { day: '2026-11-28', takenAt: Date.parse('2026-11-28T23:30:00Z'), timeZone: 'UTC' },
            },
        ],
    });
    // Its table, which only says what it is now, isn't asked, and today isn't its day.
    expect(f.runs.mock.calls).toHaveLength(asked);
    expect(await explained(november)).not.toHaveProperty('asOf');
    expect(await explained(november, 'open_orders', false)).toEqual({
        ...{ status: 'error', code: 'dashboards.query_failed' },
    });
    const october = { ...open, window: { between: ['2026-10-01', '2026-10-31'] } };
    expect(await explained(october)).toMatchObject({
        ...{ value: null, empty: 'not_sampled' },
        reads: [{ value: null, recorded: { notSampled: { since: '2026-11-28' } } }],
    });
    // What it is now is worked out from its table, whoever asks.
    const now = await explained({ ...open, window: OCTOBER_ON });
    expect(now).toMatchObject({ value: 740, asOf: '2026-12-10' });
    expect(now).not.toHaveProperty('recordedZone');
});

it.each([
    // The day changes for the block and for the records at once; then for the block alone, and for the records alone.
    {
        block: 'UTC',
        recorded: 'UTC',
        drawn: '2026-12-10T12:00:00Z',
        asked: '2026-12-11T00:10:00Z',
        night: '2026-12-10',
    },
    {
        block: 'Asia/Tokyo',
        recorded: 'America/New_York',
        drawn: '2026-12-10T14:00:00Z',
        asked: '2026-12-10T16:00:00Z',
        night: '2026-12-10',
    },
    {
        block: 'UTC',
        recorded: 'America/New_York',
        drawn: '2026-12-10T03:00:00Z',
        asked: '2026-12-10T06:00:00Z',
        night: '2026-12-09',
    },
])('explains a level of the day before by what was recorded, never by its table: $block, $recorded', async (zones) => {
    const f = await world(zones.recorded);
    vi.setSystemTime(Date.parse(zones.drawn));
    const window = { last_n: { count: 30, unit: 'day' } };
    const range = { from: '2026-11-11', to: '2026-12-10' };
    const more = { timeZone: zones.block };
    /** How often its table was asked for the level, not for a figure beside it. */
    const reads = () => f.runs.mock.calls.filter((call) => JSON.stringify(call[1]).includes('"name":"open"')).length;
    // On its own, and beside a figure with dates.
    for (const query of [
        { ...open, window },
        { metrics: ['open_orders', 'gross_sales'], window },
    ]) {
        const id = await f.make(query, more);
        const { at, blocks } = await f.dashboards.run('alice', id, {}, undefined, true);
        expect((blocks.b as { result: SpecResult }).result.totals).toMatchObject({ open_orders: 740 });
        vi.setSystemTime(Date.parse(zones.asked));
        const asked = reads();
        expect(asked).toBeGreaterThan(0);
        const body = { block: 'b', metric: 'open_orders', at };
        const explained = async (dated = true) =>
            (await f.dashboards.explain('alice', id, body, undefined, dated)).answer;
        expect(await explained()).toMatchObject({ value: null, empty: 'not_sampled', range });
        await f.keep(zones.night, 735);
        const recorded = await explained();
        expect(recorded).toMatchObject({ value: 735, range, reads: [{ recorded: { day: zones.night } }] });
        expect(recorded).not.toHaveProperty('asOf');
        // A client that can't say the day gets no figure of it.
        expect(await explained(false)).toMatchObject({ status: 'error' });
        for (const answer of [
            (await f.dashboards.explainRows('alice', id, body)).answer,
            (await f.dashboards.explainQuery('alice', id, body)).answer,
        ]) {
            expect(answer).toEqual({ status: 'recorded' });
        }
        expect(reads()).toBe(asked);
        // Asked about without the moment it is today's, and says so.
        expect((await f.dashboards.explain('alice', id, { block: 'b', metric: 'open_orders' })).answer).toMatchObject({
            value: 740,
        });
        f.db.prepare('DELETE FROM metric_samples').run();
        vi.setSystemTime(Date.parse(zones.drawn));
    }
});

it.each([
    ['on its own', ['open_orders']],
    ['beside a figure with dates', ['open_orders', 'gross_sales']],
])(
    'explains a region’s level of the day before by its own record, or says that there is none, %s',
    async (_, metrics) => {
        const f = await world();
        const window = { last_n: { count: 30, unit: 'day' } };
        const id = await f.make({ metrics, window, groupBy: ['region'] });
        const { at, blocks } = await f.dashboards.run('alice', id, {}, undefined, true);
        const drawn = (blocks.b as { result: SpecResult }).result;
        expect(drawn.rows.find(({ values }) => values.region === 'n')!.values).toMatchObject({ open_orders: 500 });
        vi.setSystemTime(Date.parse('2026-12-11T00:10:00Z'));
        const reads = () =>
            f.runs.mock.calls.filter((call) => JSON.stringify(call[1]).includes('"name":"open"')).length;
        const asked = reads();
        const body = { block: 'b', metric: 'open_orders', row: JSON.stringify(['n']), at };
        const explained = async () => (await f.dashboards.explain('alice', id, body, undefined, true)).answer;
        expect(await explained()).toMatchObject({ value: null, empty: 'not_sampled' });
        // The whole's record says nothing of a region.
        await f.keep('2026-12-10', 735);
        expect(await explained()).toMatchObject({ value: null, empty: 'not_sampled' });
        await f.keep('2026-12-10', [{ group: 'n', value: 495 }]);
        expect(await explained()).toMatchObject({ value: 495, reads: [{ recorded: { day: '2026-12-10' } }] });
        expect((await f.dashboards.explainRows('alice', id, body)).answer).toEqual({ status: 'recorded' });
        expect(reads()).toBe(asked);
        // One the record doesn't have may have been on the screen that day: of it nothing was recorded.
        const gone = { ...body, row: '["s"]' };
        const said = await Promise.all([
            f.dashboards.explain('alice', id, gone, undefined, true),
            f.dashboards.explainRows('alice', id, gone),
            f.dashboards.explainQuery('alice', id, gone),
        ]);
        expect(said.map(({ answer }) => answer)).toMatchObject([
            { value: null, empty: 'not_sampled', reads: [{ recorded: { notSampled: {} } }] },
            { status: 'recorded' },
            { status: 'recorded' },
        ]);
        // What no key says isn't a row.
        for (const row of ['["n","n"]', '[{"other":true}]', 'n']) {
            await expect(f.dashboards.explain('alice', id, { ...body, row }, undefined, true)).rejects.toMatchObject({
                status: 404,
            });
        }
    },
);

it('says that a region on the screen wasn’t recorded, wherever it is asked about, once that night has none', async () => {
    const f = await world();
    const table = { metric: 'open_orders', window: 'this_month' };
    const id = await f.make({ ...table, groupBy: ['region'] }, {}, table);
    const { at } = await f.dashboards.run('alice', id, {}, undefined, true);
    await f.keep('2026-12-10', []);
    vi.setSystemTime(Date.parse('2026-12-11T12:00:00Z'));
    const body = { block: 'b', metric: 'open_orders', row: '["n"]', at };
    const { answer } = await f.dashboards.explain('alice', id, body, undefined, true);
    expect(answer).toMatchObject({ value: null, empty: 'not_sampled' });
    expect((await f.dashboards.explainRows('alice', id, body)).answer).toEqual({ status: 'recorded' });
    expect((await f.dashboards.explainQuery('alice', id, body)).answer).toEqual({ status: 'recorded' });
    const opened = (await f.dashboards.detail('alice', id, body, undefined, true)).answer;
    expect(opened).toMatchObject({
        status: 'ok',
        result: { totals: { open_orders: null }, totalsEmpty: { open_orders: 'not_sampled' } },
    });
});

it('explains a level without any dates as it is now, with today’s day, whenever it was drawn', async () => {
    const f = await world();
    const id = await f.make(open);
    const { at } = await f.dashboards.run('alice', id, {}, undefined, true);
    vi.setSystemTime(Date.parse('2026-12-11T00:10:00Z'));
    const { answer } = await f.dashboards.explain('alice', id, { block: 'b', metric: 'open_orders', at });
    expect(answer).toMatchObject({ value: 740, asOf: '2026-12-11' });
});

it('shows only its first groups as they are now, alone or beside a figure over the dates', async () => {
    const f = await world();
    const query = { window: OCTOBER_ON, groupBy: ['region'], limit: { rows: 1, others: true } };
    const figures = ({ rows, totals, limited }: SpecResult) => [
        rows.map(({ values: { region, ...rest }, other }) => [other ? 'others' : region, ...Object.values(rest)]),
        Object.values(totals!),
        limited,
    ];
    const limited = { groups: 1, of: 3 };
    const alone = await f.make({ ...open, ...query, sort: [{ field: 'open_orders', dir: 'desc' }] });
    expect(figures(await f.result(alone))).toEqual([
        [
            ['n', 500],
            ['others', 240],
        ],
        [740],
        limited,
    ]);
    const names = ['open_orders', 'gross_sales'];
    const beside = await f.make({ metrics: names, ...query, sort: [{ field: 'open_orders', dir: 'asc' }] });
    expect(figures(await f.result(beside))).toEqual([
        [
            ['elsewhere', 40, 40],
            ['others', 700, 700],
        ],
        [740, 740],
        limited,
    ]);
});

/** Two nights by region: what isn't among its choices is one group of them already. */
async function nights(f: Awaited<ReturnType<typeof world>>) {
    const by = (n: number, s: number, none: number, others: number): SampleGroup[] => [
        { group: 'n', value: n },
        { group: 's', value: s },
        { group: null, value: none },
        { group: null, value: others, other: true },
    ];
    await f.keep('2026-10-31', by(300, 100, 50, 25));
    await f.keep('2026-10-31', 475);
    await f.keep('2026-11-30', by(200, 400, 60, 40));
    await f.keep('2026-11-30', 700);
}
const regionOf = ({ values, other }: SpecResult['rows'][number]) => (other ? 'others' : values.region);
const LARGEST = { groupBy: ['region'], sort: [{ field: 'open_orders', dir: 'desc' }] };
const LARGEST_AND_REST = { ...LARGEST, limit: { rows: 1, others: true } };
/** The same by month, the first month first. */
const BY_MONTH = { ...LARGEST_AND_REST, bucket: 'month', sort: [{ field: 'time' }, ...LARGEST.sort] };

it('shows the first groups of a level’s past in each step, chosen at its end, and all the others as one', async () => {
    const f = await world();
    await nights(f);
    const steps = async (query: Json) => {
        const result = await f.result(await f.make({ ...open, ...BY_MONTH, ...query }));
        const rows = result.rows.map((row) => [row.values.time, regionOf(row), row.values.open_orders]);
        return { rows, totals: result.totals, limited: result.limited };
    };
    // At the end of November "s" is the largest, though it wasn't a month before.
    expect(await steps({ window: { between: ['2026-10-01', '2026-11-30'] } })).toEqual({
        rows: [
            ['2026-10-01', 's', 100],
            ['2026-11-01', 's', 400],
            ['2026-10-01', 'others', 375],
            ['2026-11-01', 'others', 300],
        ],
        totals: { open_orders: 700 },
        limited: { groups: 1, of: 4 },
    });
    expect(f.runs).not.toHaveBeenCalled();
    // With today among the dates it is the largest now: 500 of "n", 200 without a region, and 40 of no choice.
    const now = [
        ['2026-10-01', 'n', 300],
        ['2026-11-01', 'n', 200],
        ['2026-12-01', 'n', 500],
    ];
    expect(await steps({ window: OCTOBER_ON })).toEqual({
        rows: [...now, ['2026-10-01', 'others', 175], ['2026-11-01', 'others', 500], ['2026-12-01', 'others', 240]],
        totals: { open_orders: 740 },
        // "s" has a figure in the months before alone.
        limited: { groups: 1, of: 4 },
    });
    expect((await steps({ window: OCTOBER_ON, limit: { rows: 1 } })).rows).toEqual(now);
});

it('chooses among the groups of every step, and counts the ones that only earlier steps have', async () => {
    const f = await world();
    // The largest isn't the first one kept.
    await f.keep('2026-10-31', [
        { group: null, value: 50 },
        { group: 's', value: 100 },
        { group: 'n', value: 300 },
    ]);
    await f.keep('2026-10-31', 450);
    const steps = async (limit: Json, more: Json = {}) => {
        const window = { between: ['2026-10-01', '2026-11-30'] };
        const result = await f.result(await f.make({ ...open, ...BY_MONTH, window, limit, ...more }));
        const rows = result.rows.map((row) => [row.values.time, regionOf(row), row.values.open_orders]);
        return { rows, limited: result.limited };
    };
    // Without a record of the last night there is still an order: the latest one's.
    const october = (await steps({ rows: 1 })).rows.filter(([, , figure]) => figure !== null);
    expect(october).toEqual([['2026-10-01', 'n', 300]]);
    await f.keep('2026-11-30', [{ group: 's', value: 400 }]);
    await f.keep('2026-11-30', 400);
    // "s" alone is left at the end: the others were there a month before.
    expect(await steps({ rows: 1, others: true })).toMatchObject({
        rows: expect.arrayContaining([
            ['2026-10-01', 's', 100],
            ['2026-11-01', 's', 400],
            ['2026-10-01', 'others', 350],
        ]),
        limited: { groups: 1, of: 3 },
    });
    const alone = await steps({ rows: 1 });
    expect(alone).toEqual({
        rows: [
            ['2026-10-01', 's', 100],
            ['2026-11-01', 's', 400],
        ],
        limited: { groups: 1, of: 3 },
    });
    // Where there is room for more, the largest of those before comes next.
    const two = await steps({ rows: 2 });
    expect([[...new Set(two.rows.map(([, region]) => region))].sort(), two.limited]).toEqual([
        ['n', 's'],
        { groups: 2, of: 3 },
    ]);
    const all = await steps({ rows: 3 });
    expect([new Set(all.rows.map(([, region]) => region)), all.limited]).toEqual([
        new Set(['n', 's', null]),
        undefined,
    ]);
});

/** By region: "-" is no region, "?" those that are no choice. */
const night = (figures: Record<string, number | null>): SampleGroup[] =>
    Object.entries(figures).map(([region, value]) => ({
        ...{ group: ['-', '?'].includes(region) ? null : region, value },
        ...(region === '?' ? { other: true as const } : {}),
    }));
const marked = (row: SpecResult['rows'][number]) => (row.other ? '?' : String(row.values.region ?? '-'));
const TO_NOVEMBER = { between: ['2026-09-01', '2026-11-30'] };

/**
 * What each night has at the end of September, October and November (none: no record), and which regions come
 * first, by the largest and by the smallest; `of`: among how many, those that are no choice being one.
 */
const NIGHTS: Array<{
    name: string;
    nights: Array<Record<string, number | null> | undefined>;
    window?: Json;
    largest: string;
    smallest: string;
    of: number;
}> = [
    {
        ...{
            name: 'every night recorded',
            nights: [
                { n: 1, s: 2, '-': 3 },
                { n: 1, s: 2, '-': 3 },
                { s: 20, '-': 10, n: 30 },
            ],
        },
        ...{ largest: 'ns-', smallest: '-sn', of: 3 },
    },
    {
        ...{ name: 'no record of the last', nights: [{ n: 1, s: 2, '-': 3 }, { '-': 50, s: 100, n: 300 }, undefined] },
        ...{ largest: 'ns-', smallest: '-sn', of: 3 },
    },
    {
        ...{
            name: 'none of one in the middle',
            nights: [{ n: 1, s: 2, '-': 3 }, undefined, { s: 20, '-': 10, n: 30 }],
        },
        ...{ largest: 'ns-', smallest: '-sn', of: 3 },
    },
    {
        ...{ name: 'none of the first', nights: [undefined, { n: 1, s: 2, '-': 3 }, { s: 20, '-': 10, n: 30 }] },
        ...{ largest: 'ns-', smallest: '-sn', of: 3 },
    },
    { ...{ name: 'none of any', nights: [undefined, undefined, undefined] }, ...{ largest: '', smallest: '', of: 0 } },
    {
        ...{ name: 'a last one without any group', nights: [{ n: 9 }, { '-': 50, s: 100, n: 300 }, {}] },
        ...{ largest: 'ns-', smallest: '-sn', of: 3 },
    },
    {
        // Those gone by the end come after, the ones there last first.
        ...{ name: 'groups missing on some', nights: [{ '-': 99, n: 2 }, { n: 1, s: 9 }, { s: 5 }] },
        ...{ largest: 'sn-', smallest: 'sn-', of: 3 },
    },
    {
        ...{ name: 'a 0 at the end', nights: [{ s: 1 }, { '-': 99, n: 7 }, { n: 0, s: 5 }] },
        ...{ largest: 'sn-', smallest: 'ns-', of: 3 },
    },
    {
        ...{ name: 'a 0 on the last one recorded', nights: [{ '-': 1, n: 99 }, { n: 0, s: 5 }, undefined] },
        ...{ largest: 'sn-', smallest: 'ns-', of: 3 },
    },
    {
        ...{ name: 'a group without a figure at the end', nights: [{ n: 1 }, { '-': 3, n: 7 }, { n: null, s: 5 }] },
        ...{ largest: 'sn-', smallest: 's-n', of: 3 },
    },
    {
        // By the order of the choices, and no region last.
        ...{ name: 'the same figures', nights: [undefined, undefined, { '-': 5, s: 5, n: 5 }] },
        ...{ largest: 'ns-', smallest: 'ns-', of: 3 },
    },
    {
        ...{ name: 'the same figures before the end', nights: [undefined, { '-': 5, s: 5, n: 5 }, undefined] },
        ...{ largest: 'ns-', smallest: 'ns-', of: 3 },
    },
    {
        ...{ name: 'some that are no choice', nights: [{ '-': 1 }, { n: 1, '?': 900 }, { s: 2, '?': 800, n: 3 }] },
        ...{ largest: 'ns-', smallest: 'sn-', of: 4 },
    },
    {
        ...{ name: 'only those that are no choice', nights: [undefined, { '?': 900 }, { '?': 800 }] },
        ...{ largest: '', smallest: '', of: 1 },
    },
    {
        // Now: 500 in "n", 200 without a region, and 40 in one that is no choice.
        ...{ name: 'today at the end', nights: [{ s: 9 }, { s: 900, n: 1 }, undefined], window: OCTOBER_ON },
        ...{ largest: 'n-s', smallest: '-ns', of: 4 },
    },
];

it.each(NIGHTS)('chooses the first groups by month: $name', async ({ nights, window, of, ...orders }) => {
    const f = await world();
    for (const [i, figures] of nights.entries()) {
        if (figures) {
            await f.keep(['2026-09-30', '2026-10-31', '2026-11-30'][i]!, night(figures));
        }
    }
    for (const [dir, order] of [
        ['desc', orders.largest],
        ['asc', orders.smallest],
    ] as const) {
        const sort = [{ field: 'time' }, { field: 'open_orders', dir }];
        for (const others of [false, true]) {
            for (const rows of [1, 2, 3]) {
                const query = { ...open, window: window ?? TO_NOVEMBER, bucket: 'month', groupBy: ['region'], sort };
                const result = await f.result(await f.make({ ...query, limit: { rows, others } }));
                const shown = new Set(result.rows.map(marked));
                const rest = shown.delete('?');
                const first = order.slice(0, rows);
                expect([[...shown].sort(), rest], `${dir} ${rows} ${others}`).toEqual([
                    [...first].sort(),
                    others && of > first.length,
                ]);
                // All of them are there when every group is, or the one of no choice beside them.
                const all = others ? first.length === order.length : of === first.length;
                expect(result.limited, `${dir} ${rows} ${others}`).toEqual(
                    all ? undefined : { groups: first.length, of },
                );
            }
        }
    }
});

it('orders the groups of a missing last night by the figure asked for, also beside sales, and by name', async () => {
    const f = await world();
    await f.keep('2026-10-31', night({ '-': 100, s: 5, n: 50 }));
    const first = async (query: Json, sort: Json) => {
        const more = { window: TO_NOVEMBER, bucket: 'month', groupBy: ['region'], sort: [{ field: 'time' }, sort] };
        const { rows } = await f.result(await f.make({ ...query, ...more, limit: { rows: 1 } }));
        return [...new Set(rows.map(marked))];
    };
    const both = { metrics: ['open_orders', 'gross_sales'] };
    // Sales of November, 500 in "n", 200 without a region, say nothing of the level's order.
    expect(await first(both, { field: 'open_orders', dir: 'desc' })).toEqual(['-']);
    expect(await first(both, { field: 'open_orders', dir: 'asc' })).toEqual(['s']);
    expect(await first(both, { field: 'gross_sales', dir: 'desc' })).toEqual(['n']);
    // By name it is the first of all there are, also of those gone by the end.
    await f.keep('2026-11-30', night({ s: 5 }));
    expect(await first(open, { field: 'region' })).toEqual(['n']);
});

it('says so where values that aren’t choices are left out, though there is room for more groups', async () => {
    const f = await world();
    await f.keep('2026-10-31', [{ group: 's', value: 100 }]);
    await f.keep('2026-10-31', 100);
    await f.keep('2026-11-30', [
        { group: 'n', value: 200 },
        { group: 's', value: 400 },
        { group: null, value: 40, other: true },
    ]);
    await f.keep('2026-11-30', 640);
    const asked = async (query: Json) => {
        const { rows, totals, limited } = await f.result(await f.make({ ...open, limit: { rows: 3 }, ...query }));
        return { regions: new Set(rows.map(regionOf)), total: totals!.open_orders, limited };
    };
    const left = { regions: new Set(['s', 'n']), total: 640, limited: { groups: 2, of: 3 } };
    expect(await asked({ window: NOVEMBER, ...LARGEST })).toEqual(left);
    const window = { between: ['2026-10-01', '2026-11-30'] };
    expect(await asked({ ...BY_MONTH, window, limit: { rows: 3 } })).toEqual(left);
});

it('shows no group, and says so, where there are only values that aren’t choices and no row for them', async () => {
    // One sale, of 500, in a region that is no choice.
    const f = await world('UTC', { regions: ['elsewhere'] });
    await f.keep('2026-11-30', [{ group: null, value: 40, other: true }]);
    await f.keep('2026-11-30', 40);
    const query = { metrics: ['open_orders', 'gross_sales'], groupBy: ['region'], sort: LARGEST.sort };
    for (const [more, open_orders] of [
        [{ window: NOVEMBER }, 40],
        [{ window: OCTOBER_ON, bucket: 'month' }, 500],
    ] as const) {
        const { rows, totals, limited } = await f.result(await f.make({ ...query, ...more, limit: { rows: 3 } }));
        expect([rows, totals, limited]).toEqual([[], { open_orders, gross_sales: 500 }, { groups: 0, of: 1 }]);
        const all = await f.result(await f.make({ ...query, ...more, limit: { rows: 3, others: true } }));
        expect([new Set(all.rows.map(regionOf)), all.limited]).toEqual([new Set(['others']), undefined]);
    }
});

it('says why the others have no figure where a step wasn’t recorded, as of any group', async () => {
    const f = await world();
    await f.keep('2026-11-30', [
        { group: 'n', value: 200 },
        { group: 's', value: 400 },
        { group: null, value: 60 },
    ]);
    const window = { between: ['2026-10-01', '2026-11-30'] };
    const { rows } = await f.result(await f.make({ ...open, window, ...BY_MONTH }));
    expect(rows.map((row) => [row.values.time, regionOf(row), row.values.open_orders, row.empty])).toEqual([
        ['2026-10-01', 's', null, { open_orders: 'not_sampled' }],
        ['2026-11-01', 's', 400, undefined],
        ['2026-10-01', 'others', null, { open_orders: 'not_sampled' }],
        ['2026-11-01', 'others', 260, undefined],
    ]);
});

it('chooses a level’s first groups by either of two dates, and shows the same ones of both', async () => {
    const f = await world();
    await nights(f);
    const both = async (field: string) => {
        const query = { ...open, window: NOVEMBER, compare: 'previous', groupBy: ['region'] };
        const sort = [{ field, dir: 'desc' }];
        const result = await f.result(await f.make({ ...query, sort, limit: { rows: 1, others: true } }));
        return result.rows.map((row) => [regionOf(row), row.values.open_orders, row.values['open_orders:previous']]);
    };
    expect(await both('open_orders')).toEqual([
        ['s', 400, 100],
        ['others', 300, 375],
    ]);
    expect(await both('open_orders:previous')).toEqual([
        ['n', 200, 300],
        ['others', 500, 175],
    ]);
});

it('shows every group where no more than the limit are choices, and no second row for the others', async () => {
    const f = await world();
    await nights(f);
    const query = { ...open, window: NOVEMBER, ...LARGEST, limit: { rows: 3, others: true } };
    const all = await f.result(await f.make(query));
    expect(all.rows.map((row) => [regionOf(row), row.values.open_orders])).toEqual([
        ['s', 400],
        ['n', 200],
        [null, 60],
        ['others', 40],
    ]);
    expect(all.limited).toBeUndefined();
    // Without a row for them, they are what isn't shown.
    const three = await f.result(await f.make({ ...query, limit: { rows: 3 } }));
    expect([three.rows.map(regionOf), three.limited]).toEqual([['s', 'n', null], { groups: 3, of: 4 }]);
});

it('ranks a level’s past beside a metric counted over the same dates by whichever the order names', async () => {
    const f = await world();
    await nights(f);
    const ranked = async (field: string) => {
        const query = { metrics: ['open_orders', 'gross_sales'], window: NOVEMBER, groupBy: ['region'] };
        const sort = [{ field, dir: 'desc' }];
        const { rows } = await f.result(await f.make({ ...query, sort, limit: { rows: 1, others: true } }));
        return rows.map((row) => [regionOf(row), row.values.open_orders, row.values.gross_sales]);
    };
    // Sales of November: 500 in "n", 200 without a region, and 40 in one that is no choice.
    expect(await ranked('open_orders')).toEqual([
        ['s', 400, 0],
        ['others', 300, 740],
    ]);
    expect(await ranked('gross_sales')).toEqual([
        ['n', 200, 500],
        ['others', 500, 240],
    ]);
});

/** What a block says of its missing figures, its others called that. */
const whyOf = (result: SpecResult) =>
    recordedNotes(result, {
        columns: [{ column: 'open_orders', label: 'Open orders' }],
        rowName: ({ values, other }) => (other ? 'Other values' : String(values.region)),
    }).reasons;

it('gives the others of an average no figure, and never what their averages add up to', async () => {
    const f = await world('UTC', { averaged: true });
    const averages = [
        { group: 'n', value: 200 },
        { group: 's', value: 400 },
        { group: null, value: 60 },
    ];
    await f.keep('2026-11-30', averages);
    await f.keep('2026-11-30', 230);
    const past = await f.result(await f.make({ ...open, window: NOVEMBER, ...LARGEST_AND_REST }));
    const { rows, totals } = past;
    expect(rows.map((row) => [regionOf(row), row.values.open_orders])).toEqual([
        ['s', 400],
        ['others', null],
    ]);
    // An app from before would have no words for a reason, so the answer says it beside those.
    expect(rows[1]).not.toHaveProperty('empty');
    expect(rows[1]).toHaveProperty('cannotAdd', ['open_orders']);
    expect(whyOf(past)).toEqual([{ key: 'not-added-up', values: { others: ['Other values'] } }]);
    // Of a night before the last too, whose day the row has.
    expect(
        whyOf({
            ...past,
            rows: rows.map((row) => ({ ...row, recorded: { open_orders: { sampledOn: '2026-11-28' } } })),
        }),
    ).toEqual(whyOf(past));
    expect(totals).toEqual({ open_orders: 230 });
    // Read from the table, they are worked out from their own rows: 200 and 40.
    const now = await f.result(await f.make({ ...open, window: OCTOBER_ON, ...LARGEST_AND_REST }));
    expect(now.rows.map((row) => [regionOf(row), row.values.open_orders])).toEqual([
        ['n', 500],
        ['others', 120],
    ]);
    expect(whyOf(now)).toEqual([]);
});

it('doesn’t say figures can’t be added up where they can, and only came out too close to tell', async () => {
    const f = await world();
    await f.keep('2026-11-30', [
        { group: 'n', value: 20_000_000_000 },
        { group: 's', value: 10_000_000_000 },
        { group: null, value: -9_999_999_999 },
    ]);
    await f.keep('2026-11-30', 20_000_000_001);
    const past = await f.result(await f.make({ ...open, window: NOVEMBER, ...LARGEST_AND_REST }));
    expect(past.columns.at(-1)).toMatchObject({ name: 'open_orders', adds: true });
    expect(past.rows.map((row) => [regionOf(row), row.values.open_orders])).toEqual([
        ['n', 20_000_000_000],
        ['others', null],
    ]);
    expect(whyOf(past)).toEqual([]);
});

it('adds up the others of a night only where that is what they come to together', () => {
    const night = (groups: readonly SampleGroup[]) =>
        ({
            columns: [{ name: 'region', kind: 'select', role: 'group' }],
            rows: groups.map(({ group, other, ...figure }) => ({
                values: { region: group },
                figure,
                ...(other ? { other } : {}),
            })),
        }) as unknown as ReadResult;
    const first = { rows: 1, others: true, chosen: { groups: [['n']], of: 3 } };
    const others = (groups: readonly SampleGroup[], adds: boolean) =>
        firstOfLevel(night(groups), 'region', first, { adds })
            .rows.filter(({ other }) => other)
            .map(({ figure }) => figure);
    const lacks = (rows: number) => [{ metric: 'open_orders', measure: 'open', rows }];
    const groups: SampleGroup[] = [
        { group: 'n', value: 5 },
        { group: 's', value: 0.1, missing: lacks(2) },
        { group: null, value: 0.2, missing: lacks(1) },
    ];
    expect(others(groups, true)).toEqual([{ value: 0.1 + 0.2, missing: lacks(3) }]);
    // An average of two groups isn't known from theirs; of one, it is its own.
    expect(others(groups, false)).toEqual([{ value: null }]);
    expect(others(groups.slice(0, 2), false)).toEqual([{ value: 0.1, missing: lacks(2) }]);
    // None of them has an amount: neither have they together.
    const empty = groups.map((one) => (one.group === 'n' ? one : { ...one, value: null, why: 'no_amounts' as const }));
    expect(others(empty, true)).toEqual([{ value: null, why: 'no_amounts', missing: lacks(3) }]);
    expect(others(groups.slice(0, 1), true)).toEqual([]);
});

/** A ratio of sales by what was open, in a block; and every row's figures as the block shows them and as they are explained. */
async function ratioWorld(more: Parameters<typeof world>[1] = {}) {
    const f = await world('UTC', more);
    const rate = {
        numerator: { metric: 'gross_sales', version: 1 },
        denominator: { metric: 'open_orders', version: 1 },
    };
    await published(f, ratioMetric(1, { metric: 'sold_rate', ...rate }));
    const versionId = await f.service.versionId('alice', { metric: 'sold_rate', version: 1 });
    const make = async (query: Json) => {
        const id = await f.make(query);
        f.db
            .prepare(
                `INSERT INTO dashboard_metrics (dashboardId, metric, version, versionId) VALUES (?, 'sold_rate', 1, ?)`,
            )
            .run(id, versionId);
        return id;
    };
    const explained = async (id: string, metric: string, row: string, dated = true) =>
        (await f.dashboards.explain('alice', id, { block: 'b', metric, row } as never, undefined, dated)).answer;
    /** By its place, what each row of a block says of a metric, once its explanation says the same. */
    const rows = async (id: string, metric: string) => {
        const result = await f.result(id);
        const out: Record<string, Json> = {};
        for (const row of result.rows.filter(({ other }) => !other)) {
            const key = tableRowKey(result, row, '');
            const answer = (await explained(id, metric, key)) as Json;
            expect([key, answer.status, answer.value, answer.empty]).toEqual([
                ...[key, 'ok', row.values[metric], row.empty?.[metric]],
            ]);
            out[key] = answer;
        }
        return out;
    };
    return { ...f, make, explained, rows };
}

it('tells an agent that a ratio only uses a figure read hours before the day ended', async () => {
    const f = await ratioWorld();
    await f.keep('2026-11-30', [{ group: 'n', value: 400 }], f.sales, '2026-11-30T19:00:00Z');
    const id = await f.make({ metric: 'sold_rate', window: NOVEMBER, groupBy: ['region'] });
    const reads = dataReads({ specs: f.specs, dashboards: f.dashboards } as never);
    const preview = await reads.previewDashboard({ kind: 'user', userId: 'alice' }, { id });
    const [block] = (preview as unknown as { blocks: Json[] }).blocks;
    expect(block).toMatchObject({
        ratiosUseFiguresRecordedEarly: [{ day: '2026-11-30', at: '2026-11-30T19:00:00.000Z', timeZone: 'UTC' }],
        ratiosUseFiguresRecordedEarlyNote: expect.stringContaining('One of the two figures each ratio divides'),
    });
    expect(block).not.toHaveProperty('groupsRecordedEarly');
});

it('shows only the first groups of a ratio over a level as it is now, and the rest as its own ratio', async () => {
    const f = await ratioWorld();
    const filter = { field: 'region', op: 'is_not_empty' };
    const query = { metric: 'sold_rate', window: OCTOBER_ON, groupBy: ['region'], filter };
    const sort = [{ field: 'region', dir: 'desc' }];
    const { rows, limited, totals } = await f.result(
        await f.make({ ...query, sort, limit: { rows: 1, others: true } }),
    );
    expect(rows.map(({ values, other }) => [other ? 'others' : values.region, values.sold_rate])).toEqual([
        ['elsewhere', 1],
        ['others', 1],
    ]);
    expect([limited, totals]).toEqual([{ groups: 1, of: 2 }, { sold_rate: 1 }]);
});

it('ranks a ratio over a level’s past, and divides the others’ own two parts', async () => {
    const f = await ratioWorld();
    await nights(f);
    // Sales of November over what was open at its end: 500 / 200 in "n", 0 / 400 in "s", 200 / 60 without a region.
    const query = { metric: 'sold_rate', window: NOVEMBER, groupBy: ['region'], limit: { rows: 1, others: true } };
    const result = await f.result(await f.make({ ...query, sort: [{ field: 'sold_rate', dir: 'desc' }] }));
    expect(result.rows.map((row) => [regionOf(row), row.values.sold_rate])).toEqual([
        [null, 200 / 60],
        ['others', 540 / 640],
    ]);
    expect(result.totals).toEqual({ sold_rate: 740 / 700 });
});

it('orders the groups of a ratio by its latest week with a record, when the last one has none', async () => {
    const f = await ratioWorld();
    // Sales of that week: 500 / 100 in "n", 200 / 10 without a region, 0 / 1,000 in "s".
    await f.keep('2026-11-22', night({ n: 100, s: 1000, '-': 10 }));
    const window = { between: ['2026-11-16', '2026-12-06'] };
    const query = { metric: 'sold_rate', window, bucket: 'week', groupBy: ['region'] };
    for (const [dir, first] of [
        ['desc', '-'],
        ['asc', 's'],
    ]) {
        const sort = [{ field: 'time' }, { field: 'sold_rate', dir }];
        const { rows, limited } = await f.result(await f.make({ ...query, sort, limit: { rows: 1 } }));
        expect([new Set(rows.map(marked)), limited]).toEqual([new Set([first]), { groups: 1, of: 4 }]);
    }
});

it('explains a ratio over a past level in each region by that region’s own record', async () => {
    const f = await ratioWorld();
    // What was kept of the whole that day is another figure, of a later day: never a region's.
    await f.keep('2026-11-30', 450);
    await f.keep('2026-11-28', [
        { group: 'n', value: 400 },
        { group: 's', value: 25 },
        { group: null, value: 20, other: true },
    ]);
    const id = await f.make({ metrics: ['sold_rate', 'gross_sales'], window: NOVEMBER, groupBy: ['region'] });
    const by = await f.rows(id, 'sold_rate');
    const recorded = { day: '2026-11-28', takenAt: Date.parse('2026-11-28T23:30:00Z'), timeZone: 'UTC' };
    expect(Object.keys(by).sort()).toEqual(['["n"]', '["s"]', '[null]']);
    expect(by['["n"]']).toMatchObject({
        ...{ value: 500 / 400, range: { from: '2026-11-01', to: '2026-11-30' }, recordedZone: 'UTC' },
        reads: [
            { metric: 'gross_sales', value: 500, measures: [{ rows: 1 }] },
            { metric: 'open_orders', value: 400, recorded, measures: [] },
        ],
    });
    expect((by['["n"]']!.reads as Json[])[0]).not.toHaveProperty('recorded');
    // None sold beside what was open is 0.
    expect(by['["s"]']).toMatchObject({ value: 0, reads: [{ value: null }, { value: 25, recorded }] });
    // Recorded that day, when nothing without a region was open: the day is said, and that nothing says how much.
    expect(by['[null]']).toMatchObject({
        ...{ value: null, empty: 'no_level' },
        reads: [{ value: 200 }, { value: null, empty: 'no_level', recorded }],
    });
    // The other values together are no one row, and a client that wouldn't say the day gets none of it.
    const failed = { status: 'error', code: 'dashboards.query_failed' };
    const result = await f.result(id);
    const other = result.rows.find((row) => row.other)!;
    expect(other.values).toMatchObject({ gross_sales: 40, sold_rate: 40 / 20 });
    expect(await f.explained(id, 'sold_rate', tableRowKey(result, other, ''))).toEqual(failed);
    expect(await f.explained(id, 'sold_rate', '["n"]', false)).toEqual(failed);
    // Its sales are listed, and only that region's; of what was open then there is no list.
    const asked = (read: number) => ({ block: 'b', metric: 'sold_rate', row: '["n"]', read });
    const listed = async (read: number) => (await f.dashboards.explainRows('alice', id, asked(read))).answer;
    expect(await listed(0)).toMatchObject({ status: 'ok', total: { rows: 1 } });
    expect(await listed(1)).toEqual({ status: 'recorded' });
    // So is the query of its sales, narrowed to the region; there is none of what was open then.
    const query = async (read: number) => (await f.dashboards.explainQuery('alice', id, asked(read))).answer;
    const sales = await query(0);
    expect(sales.status).toBe('ok');
    expect('steps' in sales && sales.steps.map(({ sql }) => sql).join('\n')).toContain("'n'");
    expect(await query(1)).toEqual({ status: 'recorded' });
});

it('explains a ratio in a region of a month by that month’s record of the region, or says why there is none', async () => {
    const f = await ratioWorld();
    await f.keep('2026-10-31', [
        { group: 'n', value: 300 },
        { group: null, value: 10 },
    ]);
    await f.keep('2026-11-29', [
        { group: 'n', value: 400 },
        { group: null, value: 50 },
    ]);
    const query = { metrics: ['sold_rate', 'open_orders'], window: OCTOBER_ON, bucket: 'month', groupBy: ['region'] };
    const id = await f.make(query);
    await f.rows(id, 'open_orders');
    const by = await f.rows(id, 'sold_rate');
    const level = (month: string, region: string | null) =>
        (by[JSON.stringify([region, month])]!.reads as Json[])[1] as Json;
    expect(level('2026-10-01', 'n')).toMatchObject({ value: 300, recorded: { day: '2026-10-31' } });
    expect(level('2026-11-01', 'n')).toMatchObject({ value: 400, recorded: { day: '2026-11-29' } });
    expect(level('2026-11-01', null)).toMatchObject({ value: 50, recorded: { day: '2026-11-29' } });
    expect(by['["n","2026-11-01"]']).toMatchObject({
        ...{ value: 500 / 400, range: { from: '2026-11-01', to: '2026-11-30' } },
    });
    // The month with today in it is worked out from the table, as ever.
    expect(level('2026-12-01', 'n')).toMatchObject({ value: 500, measures: [{ rows: 1 }] });
    expect(level('2026-12-01', 'n')).not.toHaveProperty('recorded');
});

it('says why a row’s level wasn’t recorded, never the whole’s figure in its place', async () => {
    const f = await ratioWorld();
    await f.keep('2026-11-30', 450);
    const metrics = ['sold_rate', 'open_orders'];
    // By region, reading it failed that night; by kind it is never kept; by two at once, neither.
    const versionId = (await f.service.versionId('alice', { metric: 'open_orders', version: 1 }))!;
    const night = { versionId, day: '2026-11-30', split: 'region', datasetId: f.sales, takenAt: 1, timeZone: 'UTC' };
    await f.samples.record({ ...night, state: 'timed_out', figure: null, groups: null });
    for (const [groupBy, notSampled] of [
        [['region'], { why: 'timed_out' }],
        [['kind'], { never: 'not_a_choice' }],
        [['region', 'kind'], { never: 'several_splits' }],
    ] as const) {
        const id = await f.make({ metrics, window: NOVEMBER, groupBy });
        for (const metric of metrics) {
            const by = Object.values(await f.rows(id, metric));
            expect(by.length).toBeGreaterThan(0);
            for (const { value, empty, reads } of by) {
                expect([value, empty]).toEqual([null, 'not_sampled']);
                expect((reads as Json[]).at(-1)).toMatchObject({ value: null, recorded: { notSampled } });
            }
        }
    }
    // By month alone, each has the whole's.
    const id = await f.make({ metrics, window: OCTOBER_ON, bucket: 'month' });
    const by = await f.rows(id, 'open_orders');
    expect(by['["2026-10-01"]']).toMatchObject({
        reads: [{ recorded: { notSampled: { since: '2026-11-30' } } }],
    });
    expect(by['["2026-11-01"]']).toMatchObject({ value: 450, reads: [{ recorded: { day: '2026-11-30' } }] });
});

it('explains a past figure by the version it was recorded with, whatever the metric has become', async () => {
    const f = await world();
    await f.keep('2026-11-30', 450);
    const id = await f.make({ ...open, window: NOVEMBER });
    const first = (await f.repo.get('open_orders'))!.versions[0]!.definition as Json;
    const where = { field: 'region', op: 'is', value: 'n' };
    const measures = [{ name: 'open', op: 'sum', field: 'amount_cents', where }];
    const next = { ...first, meaning: 'Open orders in the north.', measures };
    const draft = { version: 1, baseRevision: 2, definition: next };
    expect((await f.service.save('alice', 'open_orders', draft)).metric.version).toBe(2);
    await publishAsIs(f, 'open_orders');
    const versionId = (await f.service.versionId('alice', { metric: 'open_orders', version: 2 }))!;
    const taken = { day: '2026-11-30', split: '', datasetId: f.sales, takenAt: 1, timeZone: 'UTC' };
    await f.samples.record({ versionId, ...taken, state: 'taken', figure: { value: 300 }, groups: null });
    const { answer } = await f.dashboards.explain(
        'alice',
        id,
        { block: 'b', metric: 'open_orders' } as never,
        undefined,
        true,
    );
    expect(answer).toMatchObject({
        value: 450,
        reads: [{ version: 1, definition: first, recorded: { day: '2026-11-30' } }],
    });
});

it('never lists today’s rows behind a past figure, nor those of a ratio over one', async () => {
    const f = await world();
    await f.keep('2026-11-30', 450);
    const listed = async (id: string, metric: string, read = 0) => {
        vi.mocked(f.specs.run).mockClear();
        const { answer } = await f.dashboards.explainRows('alice', id, { block: 'b', metric, read });
        const rows = vi.mocked(f.specs.run).mock.calls.length;
        // The query behind it the same way: of the same parts, and none for what was recorded.
        const query = (await f.dashboards.explainQuery('alice', id, { block: 'b', metric, read })).answer;
        expect(query.status).toBe(answer.status);
        expect('steps' in query && query.steps.map(({ sql }) => sql).join('\n')).toEqual(
            answer.status === 'ok' && expect.stringContaining('payments'),
        );
        expect(vi.mocked(f.specs.run).mock.calls).toHaveLength(2 * rows);
        return { answer, asked: rows };
    };
    // It says that it was recorded, and the table isn't asked.
    const recorded = { answer: { status: 'recorded' }, asked: 0 };
    const past = await f.make({ metrics: ['open_orders', 'gross_sales'], window: NOVEMBER });
    expect(await listed(past, 'open_orders')).toEqual(recorded);
    expect(await listed(past, 'gross_sales')).toMatchObject({ answer: { status: 'ok', total: { rows: 3 } } });
    const rate = {
        numerator: { metric: 'gross_sales', version: 1 },
        denominator: { metric: 'open_orders', version: 1 },
    };
    await published(f, ratioMetric(1, { metric: 'sold_rate', ...rate }));
    const versionId = await f.service.versionId('alice', { metric: 'sold_rate', version: 1 });
    const ratio = async (window: Json, more: Json = { metric: 'sold_rate' }) => {
        const id = await f.make({ window, ...more });
        f.db
            .prepare(
                `INSERT INTO dashboard_metrics (dashboardId, metric, version, versionId) VALUES (?, 'sold_rate', 1, ?)`,
            )
            .run(id, versionId);
        return id;
    };
    const then = await ratio(NOVEMBER);
    // Its sales are counted over the same days as ever.
    expect(await listed(then, 'sold_rate')).toMatchObject({ answer: { status: 'ok', total: { rows: 3 } }, asked: 1 });
    expect(await listed(then, 'sold_rate', 1)).toEqual(recorded);
    // Up to today, they are the rows of now.
    const now = await f.make({ ...open, window: OCTOBER_ON });
    const rows = { answer: { status: 'ok', total: { rows: 3 } }, asked: 1 };
    expect(await listed(now, 'open_orders')).toMatchObject(rows);
    expect(await listed(await f.make(open), 'open_orders')).toMatchObject(rows);
    expect(await listed(await ratio(OCTOBER_ON), 'sold_rate', 1)).toMatchObject(rows);
    // A month without sales beside a level its block only divides by: 0 there, and explained as 0.
    await f.keep('2026-10-31', 300);
    const beside = await ratio(OCTOBER_ON, { metrics: ['gross_sales', 'sold_rate'], bucket: 'month' });
    expect((await f.result(beside)).rows[0]!.values).toMatchObject({ gross_sales: 0, sold_rate: 0 });
    const october = { block: 'b', metric: 'gross_sales', row: '["2026-10-01"]' };
    expect((await f.dashboards.explain('alice', beside, october)).answer).toMatchObject({ status: 'ok', value: 0 });
});

it('explains a level in the step with today in it, never in one that is over, and what stands beside either', async () => {
    const f = await world();
    await f.keep('2026-10-31', 300);
    await f.keep('2026-11-30', 450);
    const metrics = ['open_orders', 'gross_sales'];
    const id = await f.make({ metrics, window: OCTOBER_ON, bucket: 'month' });
    const rows = (await f.result(id)).rows.map(({ values }) => [values.open_orders, values.gross_sales]);
    expect(rows).toEqual([
        [300, 0],
        [450, 740],
        [740, 0],
    ]);
    const asked = async (metric: string, month: string) => {
        const body = { block: 'b', metric, row: JSON.stringify([month]) };
        const { answer } = await f.dashboards.explain('alice', id, body);
        const listed = (await f.dashboards.explainRows('alice', id, body)).answer;
        return [answer, listed].map((one) =>
            one.status !== 'ok' ? one.status : 'value' in one ? one.value : one.rows.length,
        );
    };
    expect(await asked('open_orders', '2026-11-01')).toEqual(['error', 'recorded']);
    expect(await asked('open_orders', '2026-12-01')).toEqual([740, 3]);
    expect(await asked('gross_sales', '2026-11-01')).toEqual([740, 3]);
    // No sales beside what the level was is 0, as the block shows it.
    expect(await asked('gross_sales', '2026-10-01')).toEqual([0, 0]);
    expect(await asked('gross_sales', '2026-12-01')).toEqual([0, 0]);
    // A block of the level alone has steps too, though it has no date of its own.
    const alone = await f.make({ ...open, window: OCTOBER_ON, bucket: 'month' });
    const now = { block: 'b', metric: 'open_orders', row: '["2026-12-01"]' };
    expect((await f.dashboards.explain('alice', alone, now)).answer).toMatchObject({ status: 'ok', value: 740 });
});

it('says nothing of the empty group there is only in what it is compared with, beside values that aren’t choices', async () => {
    const f = await world('UTC', { counted: true, regions: ['n', 'elsewhere'] });
    for (const day of ['2025-12-10', '2025-12-31']) {
        await f.keep(day, 3);
        await f.keep(day, [{ group: null, value: 3 }]);
    }
    const window = { between: ['2026-12-01', '2026-12-31'] };
    const id = await f.make({ ...open, window, groupBy: ['region'], compare: 'previous_year' });
    const { rows } = await f.result(id);
    expect(rows.map(({ values, other }) => [values.region, values.open_orders, !!other])).toEqual(
        expect.arrayContaining([
            [null, 1, true],
            [null, null, false],
        ]),
    );
    const { answer } = await f.dashboards.explain('alice', id, { block: 'b', metric: 'open_orders', row: '[null]' });
    expect(answer).toMatchObject({ status: 'ok', value: null, empty: 'no_level', reads: [{ value: null }] });
});

it('has nothing by two splits or a filter, and says which', async () => {
    const f = await world();
    await f.keep('2026-11-30', 450);
    const filter = { field: 'region', op: 'is', value: 'n' };
    const filtered = await f.result(await f.make({ ...open, window: NOVEMBER, filter }));
    expect(filtered.totalsRecorded).toEqual({ open_orders: { notSampled: { never: 'filtered' } } });
    expect(filtered.totals).toEqual({ open_orders: null });
    // By two at once, the whole is still known.
    const split = { window: NOVEMBER, groupBy: ['region', 'kind'] };
    const several = { open_orders: { notSampled: { never: 'several_splits' } } };
    const two = await f.result(await f.make({ ...open, ...split }));
    expect([two.rows, two.ungrouped, two.totals]).toEqual([[], several, { open_orders: 450 }]);
    // Each group that another metric has says why.
    const beside = await f.result(await f.make({ metrics: ['open_orders', 'gross_sales'], ...split }));
    expect(beside.rows).toHaveLength(3);
    for (const { values, recorded } of beside.rows) {
        expect([values.open_orders, recorded]).toEqual([null, several]);
    }
});

it('stands beside a metric counted over the same dates', async () => {
    const f = await world();
    await f.keep('2026-11-30', 450);
    const both = { metrics: ['open_orders', 'gross_sales'], window: NOVEMBER };
    const got = await f.result(await f.make(both));
    expect(got.totals).toEqual({ open_orders: 450, gross_sales: 740 });
});

it('opens a row of a past table to its own figures, and to none of a level’s past', async () => {
    const f = await world();
    const region = { ...open, window: NOVEMBER, groupBy: ['region'] };
    await f.keep('2026-11-30', 450);
    await f.keep('2026-11-30', [
        { group: 'n', value: 400 },
        { group: null, value: 30 },
        { group: null, value: 20, other: true },
    ]);
    const openRow = async (id: string, row: unknown[]) =>
        (await f.dashboards.detail('alice', id, { block: 'b', row: JSON.stringify(row) } as never)).answer;
    const sales = await f.make(region, {}, { metric: 'gross_sales', window: NOVEMBER });
    expect(await openRow(sales, ['n'])).toMatchObject({ status: 'ok', result: { totals: { gross_sales: 500 } } });
    expect(await openRow(sales, [null])).toMatchObject({ status: 'ok', result: { totals: { gross_sales: 200 } } });
    // Several values together: no rows are theirs alone.
    await expect(openRow(sales, [null, { other: true }])).rejects.toMatchObject({ code: 'dashboards.no_detail' });
    f.runs.mockClear();
    expect(await openRow(await f.make(region, {}, { ...open, window: NOVEMBER }), ['n'])).toMatchObject({
        status: 'ok',
        result: { totals: { open_orders: null }, totalsEmpty: { open_orders: 'not_sampled' } },
    });
    // Today's figure isn't even read for it.
    expect(f.runs).not.toHaveBeenCalled();
});

it('opens a month of a level by the date of what it opens to', async () => {
    const f = await world();
    await f.keep('2026-10-31', [{ group: 'n', value: 300 }]);
    await f.keep('2026-11-30', [{ group: 'n', value: 400 }]);
    const monthly = { ...open, window: OCTOBER_ON, bucket: 'month', groupBy: ['region'] };
    /** The row of a month for the region `n`, by its key: its cells in the order of the columns. */
    const opened = async (id: string, month: string) => {
        const { columns } = await f.result(id);
        const cells = columns.flatMap(({ role }) => (role === 'time' ? [month] : role === 'group' ? ['n'] : []));
        const body = { block: 'b', row: JSON.stringify(cells) };
        const { answer } = await f.dashboards.detail('alice', id, body as never);
        return (answer as { result: SpecResult }).result;
    };
    const sales = await f.make(monthly, {}, { metric: 'gross_sales', window: OCTOBER_ON });
    expect((await opened(sales, '2026-11-01')).totals).toEqual({ gross_sales: 500 });
    expect((await opened(sales, '2026-10-01')).totals).toEqual({ gross_sales: null });
    // The rows of a source, by the date they are read by.
    const rows = {
        source: 'pay',
        window: OCTOBER_ON,
        time: { field: 'paid_on' },
        measures: [{ name: 'n', op: 'count' }],
    };
    const sources = { pay: { dataset: f.sales, table: 'payments' } };
    const plain = await f.make(monthly, { sources }, rows);
    expect((await opened(plain, '2026-11-01')).rows).toMatchObject([{ values: { n: 1 } }]);
});

it('leaves a level empty in what a month opens to, and gives the figures beside it', async () => {
    const f = await world();
    await f.keep('2026-10-31', [{ group: 'n', value: 300 }]);
    await f.keep('2026-11-30', [{ group: 'n', value: 400 }]);
    const both = ['open_orders', 'gross_sales'];
    const dated = { window: OCTOBER_ON, bucket: 'month', groupBy: ['region'] };
    const row = async (id: string, more: Json = {}) => {
        const { columns } = await f.result(id);
        const cells = columns.flatMap(({ role }) => (role === 'time' ? ['2026-11-01'] : role === 'group' ? ['n'] : []));
        const body = { block: 'b', row: JSON.stringify(cells), ...more };
        const { answer } = await f.dashboards.detail('alice', id, body as never, undefined, true);
        expect(answer).toMatchObject({ status: 'ok' });
        return (answer as { result: SpecResult }).result;
    };
    const why = { notSampled: { never: 'filtered' } };
    // From a table of a level alone, and from one with a metric beside it.
    for (const table of [open, { metrics: both }, { metrics: both.toReversed() }]) {
        for (const detail of [{ metrics: both }, { metrics: both.toReversed() }]) {
            const id = await f.make({ ...table, ...dated }, {}, { ...detail, window: OCTOBER_ON });
            const { totals, totalsRecorded } = await row(id);
            expect(totals).toEqual({ open_orders: null, gross_sales: 500 });
            expect(totalsRecorded).toEqual({ open_orders: why });
        }
        // By month itself, it lists the month that was opened, not the ones around it.
        for (const detail of [open, { metrics: both }, { metrics: both.toReversed() }]) {
            const byMonth = { ...detail, window: OCTOBER_ON, bucket: 'month' };
            for (const compare of [undefined, 'previous']) {
                const id = await f.make({ ...table, ...dated }, {}, { ...byMonth, ...(compare ? { compare } : {}) });
                const { rows, window } = await row(id);
                expect(rows).toHaveLength(1);
                expect(rows[0]).toMatchObject({
                    values: { time: '2026-11-01', open_orders: null, ...(detail === open ? {} : { gross_sales: 500 }) },
                    recorded: { open_orders: why },
                });
                expect(window).toMatchObject({ from: '2026-10-01', to: '2026-12-31' });
            }
        }
        // What it is now isn't what it was in that month: its table isn't read for it.
        const alone = await f.make({ ...table, ...dated }, {}, { ...open, window: OCTOBER_ON });
        expect(await row(alone)).toMatchObject({
            totals: { open_orders: null },
            totalsRecorded: { open_orders: why },
        });
    }
    // Sales alone list that month alone too, and by region as well; weeks are those with a day in it.
    const sales = { metric: 'gross_sales', window: OCTOBER_ON };
    const steps = async (detail: Json) =>
        (await row(await f.make({ metric: 'gross_sales', ...dated }, {}, detail))).rows.map(
            ({ values }) => values.time,
        );
    expect(await steps({ ...sales, bucket: 'month' })).toEqual(['2026-11-01']);
    expect(await steps({ ...sales, bucket: 'month', groupBy: ['kind'] })).toEqual(['2026-11-01']);
    const weeks = await steps({ ...sales, bucket: 'week' });
    expect([weeks[0], weeks.at(-1)]).toEqual(['2026-10-26', '2026-11-30']);
    // Compared, the sales are still held against the month before.
    const compared = { metrics: both, window: OCTOBER_ON, compare: 'previous' };
    const { totals } = await row(await f.make({ ...open, ...dated }, {}, compared));
    expect(totals).toMatchObject({ open_orders: null, 'open_orders:previous': null, gross_sales: 500 });
});

it('sends a choice’s label with its column, from the table and from samples alone, as it is named now', async () => {
    const f = await world();
    await f.keep('2026-11-30', [{ group: 'n', value: 400 }]);
    const live = await f.make({ metric: 'gross_sales', window: NOVEMBER, groupBy: ['region'] });
    const past = await f.make({ ...open, window: NOVEMBER, groupBy: ['region'] });
    const region = async (id: string) => (await f.result(id)).columns.find(({ name }) => name === 'region');
    const named = (label: string) => ({
        ...{ name: 'region', kind: 'select', role: 'group', field: 'region' },
        options: [
            { id: 'n', label },
            { id: 's', label: 'South' },
        ],
    });
    expect(await region(live)).toEqual(named('North'));
    expect(await region(past)).toEqual(named('North'));
    // The rows keep the id: what a row is opened by.
    expect((await f.result(live)).rows.map(({ values }) => values.region)).toContain('n');
    const options = [
        { id: 'n', label: 'Far North', color: 'green' },
        { id: 's', label: 'South', color: 'blue' },
    ];
    await f.declare(f.sales, 'region', { kind: 'select', settings: { options } }, 1);
    expect(await region(live)).toEqual(named('Far North'));
    expect(await region(past)).toEqual(named('Far North'));
});

const TOTAL = { name: 'total', op: 'sum', field: 'amount_cents' };
/** What a balance may be made of: its value only adds, takes away or scales measures. */
const SHAPES = {
    'a sum': { measures: [TOTAL], value: 'total' },
    'a sum times a number': { measures: [TOTAL], value: { mul: ['total', 2] } },
    'an average': { measures: [{ ...TOTAL, op: 'avg' }], value: 'total' },
    // Its value doesn't use the average.
    'a sum beside an average': { measures: [TOTAL, { ...TOTAL, name: 'each', op: 'avg' }], value: 'total' },
    // A measure with the metric's own name, which its query doesn't work out again.
    'a sum of its own name beside an average': {
        ...{
            measures: [
                { ...TOTAL, name: 'open_orders' },
                { ...TOTAL, name: 'each', op: 'avg' },
            ],
            value: 'open_orders',
        },
    },
    'an average of its own name': { measures: [{ ...TOTAL, name: 'open_orders', op: 'avg' }], value: 'open_orders' },
    // Of rows of its own, none of which has an amount in the tests that lack them.
    'an average less a sum': {
        measures: [
            { ...TOTAL, op: 'avg' },
            { ...TOTAL, name: 'fees', where: { field: 'kind', op: 'is', value: 'refund' } },
        ],
        value: { sub: ['total', 'fees'] },
    },
    'a distinct count': {
        ...{ basis: undefined, measures: [{ name: 'ids', op: 'count_distinct', field: 'id' }], value: 'ids' },
    },
};
type Shape = keyof typeof SHAPES;
/** The others of a night, by what is the matter with them; "n" is the block's first group. */
const CAUSES: Record<string, SampleGroup[] | 'timed_out' | 'owner_no_access' | 'too_many_groups' | undefined> = {
    'several have a figure': [
        { group: 's', value: 40 },
        { group: null, value: 60 },
    ],
    'their sum is too large to tell': [
        { group: 's', value: 10_000_000_000 },
        { group: null, value: -9_999_999_999 },
    ],
    'together they are 0': [
        { group: 's', value: 40 },
        { group: null, value: -40 },
    ],
    'one has a figure, one no amounts': [
        { group: 's', value: 40 },
        { group: null, value: null, why: 'no_amounts' },
    ],
    'none has an amount': [
        { group: 's', value: null, why: 'no_amounts' },
        { group: null, value: null, why: 'no_amounts' },
    ],
    'there is only one': [{ group: 's', value: 40 }],
    'the read ran out of time': 'timed_out',
    'its owner lost access': 'owner_no_access',
    'too much to read': 'too_many_groups',
    'no record': undefined,
};
const saidOfOthers = (result: SpecResult) => {
    const columns = result.columns.flatMap(({ name, role }) =>
        role === 'measure' ? [{ column: name, label: name }] : [],
    );
    const { reasons } = recordedNotes(result, {
        columns,
        rowName: ({ values, other }) => (other ? 'Other values' : String(values.region)),
    });
    return reasons.filter(({ key }) => key.startsWith('not-added-up')).map(({ key, values }) => [key, values.parts]);
};
const LINE = [['not-added-up', undefined]];

it.each([
    ['a sum', false],
    ['a sum times a number', false],
    ['a sum beside an average', false],
    ['a sum of its own name beside an average', false],
    ['an average of its own name', true],
    ['an average less a sum', true],
    ['an average', true],
    ['a distinct count', true],
] as const)('says the others of a night can’t be added up only where that is why: %s', async (shape, apart) => {
    const f = await world('UTC', { shape: SHAPES[shape as Shape] });
    const id = await f.make({ ...open, window: NOVEMBER, ...LARGEST_AND_REST });
    const by = await f.make({ ...open, window: OCTOBER_ON, ...BY_MONTH });
    for (const [cause, others] of Object.entries(CAUSES)) {
        if (others) {
            const night = Array.isArray(others) ? [{ group: 'n', value: 20_000_000_000 }, ...others] : others;
            // A night is kept once: each cause has its own.
            f.db.prepare('DELETE FROM metric_samples').run();
            await (Array.isArray(night)
                ? f.keep('2026-11-30', night)
                : f.samples.record({
                      ...{ versionId: await f.service.versionId('alice', { metric: 'open_orders', version: 1 }) },
                      ...{ day: '2026-11-30', split: 'region', datasetId: f.sales, takenAt: 1, timeZone: 'UTC' },
                      ...{ state: night, figure: null, groups: null },
                  } as never));
        } else {
            f.db.prepare('DELETE FROM metric_samples').run();
        }
        const line =
            apart && ['several have a figure', 'their sum is too large to tell', 'together they are 0'].includes(cause);
        const past = await f.result(id);
        expect([cause, saidOfOthers(past)]).toEqual([cause, line ? LINE : []]);
        // With today in it, whose others have a figure from their own rows.
        const steps = await f.result(by);
        expect([cause, saidOfOthers(steps)]).toEqual([cause, line ? [['not-added-up-earlier', undefined]] : []]);
    }
});

it.each([
    ['a sum', 'amounts', [500, 200, 40], []],
    ['a sum', 'too large', [500, 10_000_000_000, -9_999_999_999], []],
    ['a sum times a number', 'too large', [500, 10_000_000_000, -9_999_999_999], []],
    ['a sum beside an average', 'amounts', [500, 200, 40], []],
    ['a sum of its own name beside an average', 'amounts', [500, 200, 40], []],
    ['an average of its own name', 'amounts', [500, 200, 40], LINE],
    ['an average less a sum', 'amounts', [500, 200, 40], LINE],
    ['a sum', 'no amounts', [500, null, null], []],
    ['an average', 'amounts', [500, 200, 40], LINE],
    ['an average', 'one amount', [500, 200, null], []],
    ['an average', 'no amounts', [500, null, null], []],
    ['a distinct count', 'amounts', [500, 200, 40], LINE],
] as const)(
    'says it of today’s values that aren’t choices only where that is why: %s, %s',
    async (shape, _, amounts, line) => {
        const f = await world('UTC', { shape: SHAPES[shape], amounts: [...amounts], regions: ['n', 'x', 'y'] });
        const result = await f.result(
            await f.make({ ...open, window: OCTOBER_ON, bucket: 'month', groupBy: ['region'] }),
        );
        // October and November, which weren't recorded, have a reason of their own.
        expect(result.rows.filter(({ other, empty }) => other && empty?.open_orders !== 'not_sampled')).toHaveLength(1);
        expect(saidOfOthers(result)).toEqual(line);
    },
);

it.each([
    ['a sum', 'several have a figure', false],
    ['a sum', 'their sum is too large to tell', false],
    ['a sum', 'together they are 0', false],
    ['an average', 'several have a figure', true],
] as const)('says it of a ratio over %s where %s only if its part can’t be added up', async (shape, cause, apart) => {
    const f = await ratioWorld({ shape: SHAPES[shape] });
    await f.keep('2026-11-30', [{ group: 'n', value: 20_000_000_000 }, ...(CAUSES[cause] as SampleGroup[])]);
    const query = { window: NOVEMBER, groupBy: ['region'], limit: { rows: 1, others: true } };
    const sort = [{ field: 'region', dir: 'asc' }];
    const result = await f.result(await f.make({ metric: 'sold_rate', ...query, sort }));
    const others = result.rows.find(({ other }) => other)!;
    expect(others.values.sold_rate === null).toBe(apart || cause !== 'several have a figure');
    expect(others.empty?.sold_rate).toBe(cause === 'together they are 0' ? 'no_divisor' : undefined);
    expect(saidOfOthers(result)).toEqual(apart ? LINE : []);
});

it('says of which of several figures it is, and nothing of a flow whose sum is too large to tell', async () => {
    const amounts = [500, 10_000_000_000, -9_999_999_999];
    const f = await world('UTC', { averaged: true, amounts, regions: ['n', 'x', 'y'] });
    await f.keep('2026-11-30', [
        { group: 'n', value: 200 },
        { group: 's', value: 40 },
        { group: null, value: 60 },
    ]);
    const query = { metrics: ['open_orders', 'gross_sales'], window: NOVEMBER, ...LARGEST_AND_REST };
    const result = await f.result(await f.make(query));
    expect(result.sampled).toBe(true);
    expect(saidOfOthers(result)).toEqual([['not-added-up-under', ['open_orders']]]);
});

it('says of groups that lack the amounts of one measure that they do, not that they can’t be added up', async () => {
    const f = await world('UTC', {
        shape: SHAPES['an average less a sum'],
        regions: ['n', 'x', 'y'],
        more: ['x', 'y'].map((region, i) => ({ id: `r${i}`, amount_cents: null, region, kind: 'refund' })),
    });
    const by = { window: OCTOBER_ON, bucket: 'month', groupBy: ['region'] };
    const { rows } = await f.result(await f.make({ ...open, ...by }));
    const today = rows.find(({ values, other }) => other && values.time === '2026-12-01')!;
    expect(today).toMatchObject({ values: { open_orders: null }, empty: { open_orders: 'no_amounts' } });
    expect(today).not.toHaveProperty('cannotAdd');
});

it('says a ratio has nothing to divide by, or lacks a part’s amounts, before that a part can’t be added up', () => {
    const [apart, other]: Figure[] = [{ value: null, cannotAdd: true }, { value: 40 }];
    const divided = (top: Figure, bottom: Figure) => dividedFigure(top, bottom, 'balance');
    expect(divided(apart!, { value: 0 })).toEqual({ value: null, why: 'no_divisor' });
    expect(divided(apart!, { value: null, why: 'no_rows' })).toEqual({ value: null, why: 'no_divisor' });
    for (const why of ['no_amounts', 'not_sampled'] as const) {
        expect(divided(apart!, { value: null, why })).toEqual({ value: null, why });
        expect(divided({ value: null, why }, apart!)).toEqual({ value: null, why });
    }
    expect([divided(apart!, other!), divided(other!, apart!)]).toEqual([apart, apart]);
    // Too large to tell: nothing says why.
    expect(divided({ value: null }, other!)).toEqual({ value: null });
});

it('says which rows lack an amount of what a level is now, and not of a past night, whose rows weren’t kept', async () => {
    const f = await world('UTC', { amounts: [500, null, 40] });
    const versionId = await f.service.versionId('alice', { metric: 'open_orders', version: 1 });
    const missing = [{ metric: 'open_orders', measure: 'open', rows: 1 }];
    f.samples.record({
        ...{ versionId, day: '2026-11-30', split: '', datasetId: f.sales, timeZone: 'UTC' },
        ...{
            takenAt: Date.parse('2026-11-30T23:30:00Z'),
            state: 'taken',
            figure: { value: 540, missing },
            groups: null,
        },
    });
    const past = await f.result(await f.make({ ...open, window: NOVEMBER }));
    expect(past.totalsMissing).toEqual({ open_orders: missing });
    // Alone, and by steps whose last has today in it.
    const alone = await f.result(await f.make({ ...open, window: OCTOBER_ON }));
    const stepped = await f.result(await f.make({ ...open, window: OCTOBER_ON, bucket: 'month' }));
    const question = expect.stringMatching(/^[0-9a-f]{32}$/);
    expect(alone.totalsMissing).toEqual({ open_orders: [{ ...missing[0], question, table: 'payments' }] });
    expect(stepped.totalsMissing).toEqual(alone.totalsMissing);
    // Its last step is what it is today, too: that row says how many, and not which.
    expect(stepped.rows.at(-1)!.missing).toEqual({ open_orders: missing });
    const split = { ...open, window: OCTOBER_ON, bucket: 'month', groupBy: ['kind'] };
    const each = await f.result(await f.make(split));
    expect(each.subtotals![each.columns.find(({ role }) => role === 'time')!.name]!.at(-1)!.missing).toEqual({
        open_orders: missing,
    });
});
