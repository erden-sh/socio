/**
 * What a run says of figures without rows in their dates: the day of the newest
 * row they do count, up to those dates' end, and only to who reads the data.
 */
import { afterEach, expect, it, vi } from 'vitest';

import { sqliteData } from '@socio/data/open';
import type { BlockAnswer } from '@socio/shared/dashboards/api';
import type { MetricRead } from '@socio/shared/dashboards/metric-expand';

import { SqliteDashboards } from '../src/server/dashboards/infra/sqlite/dashboards.js';
import { newestRowQuery } from '../src/server/dashboards/newest-row.js';
import { Dashboards } from '../src/server/dashboards/service.js';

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
    vi.restoreAllMocks();
    for (const fn of cleanup.splice(0).reverse()) {
        await fn();
    }
});

type Json = Record<string, unknown>;
const row = (id: string, kind: string, amount_cents: number | null, day: string, more: Json = {}) => ({
    ...{ id, kind, amount_cents, paid_on: `${day}T00:00:00Z`, region: 'north', is_test: false },
    ...more,
});
const ROWS = [
    row('p1', 'charge', 100_000, '2025-11-01'),
    row('p2', 'charge', 50_050, '2025-11-28', { region: 'south' }),
    // Newer, and none of them counted: a refund, a test order, and one after the dates asked about.
    row('p3', 'refund', 25_000, '2025-12-03'),
    row('p4', 'charge', 300, '2025-12-02', { is_test: true }),
    row('p5', 'charge', 900, '2026-02-01'),
];
const DECEMBER = { between: ['2025-12-01', '2025-12-31'] };

async function world(rows: Json[] = ROWS, extra: Json | ((sales: string) => Json) = {}) {
    const f = await metricsWorld(cleanup, rows);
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
        workspaceTimeZone: () => 'UTC',
    });
    await published(f, flowMetric(f.sales, 'gross_sales', typeof extra === 'function' ? extra(f.sales) : extra));
    await published(f, refundsMetric(f.ledger));
    await make(f, ratioMetric());
    await publishMetric(f, 'refund_rate', 1, 1);
    const run = async (metrics: string[], query: Json, who = 'alice'): Promise<BlockAnswer> => {
        const { dashboard } = await dashboards.create('alice', {
            definition: {
                ...{ schema: 1, title: 'Acme', sources: {}, layout: { rows: [{ blocks: ['b'] }] } },
                metrics: Object.fromEntries(metrics.map((name) => [name, { version: 1 }])),
                blocks: { b: { type: 'tiles', title: 'B', query, tiles: metrics.map((measure) => ({ measure })) } },
            },
        } as never);
        f.db.prepare("UPDATE dashboards SET status = 'published', spaceId = 's1' WHERE id = ?").run(dashboard.id);
        return (await dashboards.run(who, dashboard.id, {} as never)).blocks.b!;
    };
    return { ...f, run };
}
const newest = (answer: BlockAnswer) => (answer.status === 'ok' ? answer.result.newest : answer.status);

it('gives the newest row the figure would count, up to the end of its dates', async () => {
    const f = await world();
    const query = { metric: 'gross_sales', window: DECEMBER };
    const answer = await f.run(['gross_sales'], query);
    expect(answer).toMatchObject({
        status: 'ok',
        result: {
            totals: { gross_sales: null },
            totalsEmpty: { gross_sales: 'no_rows' },
            newest: { gross_sales: '2025-11-28' },
        },
    });
    // By what the block itself narrows to.
    const north = { ...query, filter: { field: 'region', op: 'is', value: 'north' } };
    expect(newest(await f.run(['gross_sales'], north))).toEqual({ gross_sales: '2025-11-01' });
    // None at all until then, which is said too.
    const early = { metric: 'gross_sales', window: { between: ['2025-10-01', '2025-10-31'] } };
    expect(newest(await f.run(['gross_sales'], early))).toEqual({ gross_sales: null });
    // Nothing of a figure that has rows, or that is of no dates.
    const november = { metric: 'gross_sales', window: { between: ['2025-11-01', '2025-11-30'] } };
    expect(newest(await f.run(['gross_sales'], november))).toBeUndefined();
});

it('takes a ratio’s newest row from either of its parts', async () => {
    const f = await world();
    const query = { metric: 'refund_rate', window: { between: ['2026-01-01', '2026-01-31'] } };
    const one = newest(await f.run(['refund_rate'], query)) as Record<string, string | null>;
    expect(Object.keys(one)).toEqual(['refund_rate']);
    expect(one.refund_rate).toBe('2025-12-03');
});

it('tells who can’t read the data nothing of it', async () => {
    const f = await world();
    const answer = await f.run(['refunds'], { metric: 'refunds', window: DECEMBER }, 'bob');
    expect(answer.status).toBe('no_access');
    expect(JSON.stringify(answer)).not.toMatch(/newest|2025|no_rows/);
});

it('keeps the block as it is when the newest row can’t be read', async () => {
    const f = await world();
    const live = f.specs.run;
    vi.spyOn(f.specs, 'run').mockImplementation((...asked) =>
        JSON.stringify(asked[1]).includes('newest_1') ? Promise.reject(new Error('busy')) : live(...asked),
    );
    const answer = await f.run(['gross_sales'], { metric: 'gross_sales', window: DECEMBER });
    expect(answer).toMatchObject({ status: 'ok', result: { totalsEmpty: { gross_sales: 'no_rows' } } });
    expect(newest(answer)).toBeUndefined();
});

it('looks only at the rows of the measures the figure is made of', async () => {
    const [charges] = flowMetric('any').measures;
    const [refunded] = refundsMetric('any').measures;
    const f = await world(ROWS, { measures: [charges, refunded] });
    // The refund of December 3 is in no figure of this one's.
    const january = { metric: 'gross_sales', window: { between: ['2026-01-01', '2026-01-31'] } };
    expect(newest(await f.run(['gross_sales'], january))).toEqual({ gross_sales: '2025-11-28' });
});

// The charge of November 28 is of the south, and the one of November 1 of the north.
const verified = { field: 'region', op: 'is', value: 'north' };
it.each([
    ['its table', (dataset: string) => ({ source: { dataset, table: 'payments', verified } })],
    ['its measure', () => ({ measures: [{ ...flowMetric('any').measures[0], verified }] })],
])('looks only at verified rows where %s says which those are', async (_, extra) => {
    const f = await world(ROWS, extra);
    expect(newest(await f.run(['gross_sales'], { metric: 'gross_sales', window: DECEMBER }))).toEqual({
        gross_sales: '2025-11-01',
    });
    // A ratio over it as well: its refunds have no row until then.
    const rate = { metric: 'refund_rate', window: { between: ['2025-11-29', '2025-11-30'] } };
    expect(newest(await f.run(['refund_rate'], rate))).toEqual({ refund_rate: '2025-11-01' });
    // Without a verified one there is none.
    const g = await world([ROWS[1]!], extra);
    expect(newest(await g.run(['gross_sales'], { metric: 'gross_sales', window: DECEMBER }))).toEqual({
        gross_sales: null,
    });
});

it('counts a row on the first of its dates that it has, and says no day when one isn’t a date', async () => {
    const time = { field: { coalesce: ['paid_on', 'made_on'] } };
    const query = { metric: 'gross_sales', window: DECEMBER };
    const paid = row('p1', 'charge', 1_000, '2025-11-01', { made_on: '2025-11-30T00:00:00Z' });
    const made = { ...row('p2', 'charge', 1_000, '2025-11-28'), paid_on: null, made_on: '2025-11-28T00:00:00Z' };
    const f = await world([paid, made], { time });
    expect(newest(await f.run(['gross_sales'], query))).toEqual({ gross_sales: '2025-11-28' });
    // The figure counts it on the day it was made: “no rows before” would be wrong.
    const g = await world([{ ...made, paid_on: 'soon' }], { time });
    const answer = await g.run(['gross_sales'], query);
    expect(answer).toMatchObject({ status: 'ok', result: { totalsEmpty: { gross_sales: 'no_rows' } } });
    expect(newest(answer)).toBeUndefined();
    const november = { metric: 'gross_sales', window: { between: ['2025-11-28', '2025-11-28'] } };
    expect(await g.run(['gross_sales'], november)).toMatchObject({ result: { totals: { gross_sales: 1_000 } } });
});

it('asks nothing of a level, which has no dates', () => {
    const read = { query: { source: 'sales', measures: [] }, rows: {}, value: 'open' } as unknown as MetricRead;
    expect(newestRowQuery(read, '2025-12-31')).toBeUndefined();
});
