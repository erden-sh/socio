/**
 * How a figure is worked out: the same number as its block's, made of parts
 * that add up to it, with what is left out; and to someone who can't read its
 * data, its words and nothing that says something of that data.
 */
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';

import { afterEach, expect, it, vi } from 'vitest';

import { sqliteData } from '@socio/data/open';
import type { BlockAnswer } from '@socio/shared/dashboards/api';
import { tableRowKey } from '@socio/shared/dashboards/blocks';
import type { ExplainedFigure, ExplainedQuery, ExplainedRows } from '@socio/shared/dashboards/explain';
import { addsUp, rowAmounts } from '@socio/shared/dashboards/explain-rows';
import type { MetricPlan } from '@socio/shared/dashboards/metric-expand';

import { SqliteDashboards } from '../src/server/dashboards/infra/sqlite/dashboards.js';
import { RUN_MS } from '../src/server/dashboards/runs.js';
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
import { fixedDay } from './support/fixed-day.js';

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
    row('p2', 'charge', 50_050, '2025-11-02', { region: 'south' }),
    row('p3', 'refund', 25_000, '2025-11-03'),
    row('p4', 'charge', 300, '2025-11-02', { is_test: true }),
    row('p5', 'charge', 900, '2025-12-01'),
];
const NOVEMBER = { between: ['2025-11-01', '2025-11-30'] };

async function world(stored = ROWS) {
    const f = await metricsWorld(cleanup, stored);
    const flag = { on: true };
    const dashboards = new Dashboards({
        repo: new SqliteDashboards(sqliteData(f.db)),
        spaces: { spaces: () => [{ id: 's1' }], readsSpace: () => true, editsSpace: () => true } as never,
        specs: f.specs,
        views: {
            list: (...asked) => f.data.tableViews.list(...asked),
            get: (...asked) => f.data.tableViews.get(...asked),
            fileNames: (...asked) => f.data.tableViews.fileNames(...asked),
        },
        metrics: {
            on: () => flag.on,
            used: (...asked) => f.service.used(...asked),
            unrecorded: async () => [],
            newerParts: async () => ({}),
            kept: (...asked) => f.service.kept(...asked),
            publishWith: (...asked) => f.service.publishWith(...asked),
            publishProblems: (...asked) => f.service.publishProblems(...asked),
        },
        workspaceTimeZone: () => 'UTC',
    });
    /** A dashboard of Alice's that everyone sees. */
    const make = async (metrics: string[], query: Json, more: Json = {}) => {
        const { dashboard } = await dashboards.create('alice', {
            definition: {
                schema: 1,
                title: 'Acme',
                sources: {},
                metrics: Object.fromEntries(metrics.map((name) => [name, { version: 1 }])),
                layout: { rows: [{ blocks: ['b'] }] },
                blocks: { b: { type: 'tiles', title: 'B', query, tiles: metrics.map((measure) => ({ measure })) } },
                ...more,
            },
        } as never);
        f.db.prepare("UPDATE dashboards SET status = 'published', spaceId = 's1' WHERE id = ?").run(dashboard.id);
        return dashboard.id;
    };
    const explain = (id: string, metric: string, who = 'alice', params?: Json) =>
        dashboards.explain(who, id, { block: 'b', metric, ...(params ? { params } : {}) } as never);
    const rows = async (id: string, metric: string, more: Json = {}, who = 'alice') =>
        (await dashboards.explainRows(who, id, { block: 'b', metric, ...more } as never)).answer;
    /** Its figure, which is the one its block shows. */
    const figure = async (id: string, metric: string, params?: Json) => {
        const { answer } = await explain(id, metric, 'alice', params);
        expect(answer).toMatchObject({ status: 'ok' });
        const run = await dashboards.run('alice', id, { ...(params ? { params } : {}) } as never);
        const block = run.blocks.b as Extract<BlockAnswer, { status: 'ok' }>;
        expect((answer as ExplainedFigure).value).toBe(block.result.totals![metric]);
        return answer as ExplainedFigure;
    };
    const net = flowMetric(f.sales, 'net_sales', {
        label: 'Net sales',
        meaning: 'Payments minus refunds.',
        measures: [flowMetric(f.sales).measures[0], refundsMetric(f.sales).measures[0]],
        value: { sub: ['charges', 'refunded'] },
    });
    return { ...f, dashboards, flag, make, explain, rows, figure, net };
}

it('takes a figure apart: what it is made of, over which rows, and what it leaves out', async () => {
    const f = await world();
    await published(f, f.net);
    const id = await f.make(['net_sales'], { metric: 'net_sales', window: NOVEMBER });
    const cents = { unit: 'money', currency: 'USD', minorUnits: true };
    const found = await f.figure(id, 'net_sales');
    expect(found).toMatchObject({
        value: 125_050,
        range: { from: '2025-11-01', to: '2025-11-30' },
        timeZone: 'UTC',
        reads: [
            {
                ...{ metric: 'net_sales', label: 'Net sales', kind: 'flow', value: 125_050 },
                arithmetic: { sub: ['charges', 'refunded'] },
                measures: [
                    { name: 'charges', op: 'sum', value: 150_050, rows: 2, unit: cents },
                    { name: 'refunded', op: 'sum', value: 25_000, rows: 1, unit: cents },
                ],
                data: { dataset: f.sales, name: 'Acme sales', table: 'payments' },
                datedBy: ['paid_on'],
                leftOut: [{ label: 'Test orders', rows: 1, value: 300 }],
                definition: expect.objectContaining({ metric: 'net_sales', dimensions: ['region'] }),
            },
        ],
    });
    expect(found).not.toHaveProperty('filter');
    expect(found).not.toHaveProperty('definition');
    expect((await f.explain(id, 'net_sales')).metric).toEqual({
        ...{ metric: 'net_sales', version: 1, label: 'Net sales', meaning: 'Payments minus refunds.' },
        unit: { ...cents, basis: 'collected' },
        ownerUserId: 'alice',
    });
});

it('names a date as people call it on the data, as it is called now', async () => {
    const f = await world();
    await published(f, f.net);
    await published(f, flowMetric(f.sales, 'either', { time: { field: { coalesce: ['paid_on', 'made_on'] } } }));
    const id = await f.make(['net_sales'], { metric: 'net_sales', window: NOVEMBER });
    const either = await f.make(['either'], { metric: 'either', window: NOVEMBER });
    const [plain] = (await f.figure(id, 'net_sales')).reads;
    expect(plain).not.toHaveProperty('dateLabels');
    const call = async (label: string, baseVersion: number) => {
        const saved = { schema: 1, kind: 'datetime', label, settings: {}, baseVersion } as const;
        expect(await f.data.saveFieldSetting('alice', f.sales, 'payments', 'paid_on', saved)).toMatchObject({
            ok: true,
        });
    };
    await call('Paid', 0);
    const [read] = (await f.figure(id, 'net_sales')).reads;
    expect(read).toMatchObject({ datedBy: ['paid_on'], dateLabels: { paid_on: 'Paid' } });
    expect((await f.figure(either, 'either')).reads[0]).toMatchObject({
        datedBy: ['paid_on', 'made_on'],
        dateLabels: { paid_on: 'Paid' },
    });
    await call('Payment day', 1);
    expect((await f.figure(id, 'net_sales')).reads[0]!.dateLabels).toEqual({ paid_on: 'Payment day' });
});

it('gives the rows behind a block’s figure as the person asking, in one audited read', async () => {
    const f = await world();
    await published(f, f.net);
    const south = { field: 'region', op: 'is', value: 'south' };
    const all = await f.make(['net_sales'], { metric: 'net_sales', window: NOVEMBER, groupBy: ['region'] });
    const some = await f.make(['net_sales'], { metric: 'net_sales', window: NOVEMBER, filter: south });
    const behind = async (id: string, who = 'alice') => {
        const { def, metrics, values, ctx } = await f.dashboards['runnable']('alice', id, {});
        const { reads } = metrics!.get('b') as MetricPlan;
        return f.dashboards['runs'].rowsBehind(who, def, reads[0]!, values, ctx, { fresh: true, at: Date.now() });
    };
    const reads = () => Number(f.db.prepare("SELECT count(*) AS n FROM data_audit WHERE action = 'query'").get()!.n);
    const before = reads();
    expect(await behind(all)).toMatchObject({
        status: 'ok',
        result: {
            rows: [
                { values: { id: 'p3', region: 'north' }, brings: { refunded: '25000' }, counted: true },
                { values: { id: 'p2' }, brings: { charges: '50050' } },
                { values: { id: 'p1' }, brings: { charges: '100000' } },
            ],
            total: { rows: 3, counted: 3 },
            truncated: false,
        },
    });
    expect(reads() - before).toBe(1);
    expect(await behind(some)).toMatchObject({ result: { rows: [{ values: { id: 'p2' } }], total: { rows: 1 } } });
    // Alice's plan, read by Bob, who may not read that table.
    await published(f, flowMetric(f.ledger, 'secret_sales'));
    const secret = await f.make(['secret_sales'], { metric: 'secret_sales', window: NOVEMBER });
    expect(await behind(secret)).toMatchObject({ status: 'ok' });
    expect(await behind(secret, 'bob')).toEqual({ status: 'no_access', source: 'payments' });
});

it('lists the rows behind a figure, with their names, dates and amounts and nothing else of them', async () => {
    const f = await world();
    await published(f, f.net);
    const id = await f.make(['net_sales'], { metric: 'net_sales', window: NOVEMBER });
    const reads = () => Number(f.db.prepare("SELECT count(*) AS n FROM data_audit WHERE action = 'query'").get()!.n);
    const before = reads();
    const listed = (await f.rows(id, 'net_sales')) as ExplainedRows;
    expect(reads() - before).toBe(1);
    // Its first text is `kind`, which two of them share, and no other tells them apart: so `id`, its key, does.
    expect(listed).not.toHaveProperty('title');
    expect(listed).toMatchObject({
        also: { field: 'kind', kind: 'text' },
        key: [{ field: 'id' }],
        dates: [{ field: 'paid_on', kind: 'datetime' }],
        total: { rows: 3, counted: 3 },
        ...{ truncated: false, timeZone: 'UTC' },
    });
    expect(listed.rows).toEqual([
        ...[
            ['p3', 'refund', '2025-11-03T00:00:00Z', { refunded: '25000' }] as const,
            ['p2', 'charge', '2025-11-02T00:00:00Z', { charges: '50050' }] as const,
            ['p1', 'charge', '2025-11-01T00:00:00Z', { charges: '100000' }] as const,
        ].map(([id, kind, paid_on, brings]) => ({ values: { id, kind, paid_on }, brings, counted: true })),
    ]);
    const { reads: made } = await f.figure(id, 'net_sales');
    expect(listed.rows.map((row) => rowAmounts(made[0]!, row)[0]!.value)).toEqual(['-25000', '50050', '100000']);
    expect(addsUp(made[0]!, listed)).toBe(true);
});

it('lists only the rows without an amount: as many as the figure says it lacks, to who may read them', async () => {
    const f = await world([
        row('p1', 'charge', 100_000, '2025-11-01'),
        row('p2', 'charge', null as never, '2025-11-02'),
        row('p3', 'refund', null as never, '2025-11-03'),
        row('p4', 'charge', null as never, '2025-10-01'),
    ]);
    await published(f, f.net);
    const id = await f.make(['net_sales'], { metric: 'net_sales', window: NOVEMBER });
    const { missing } = await f.figure(id, 'net_sales');
    const list = async (...lacking: string[]) => (await f.rows(id, 'net_sales', { lacking })) as ExplainedRows;
    // Of one amount, exactly its own; of both, each once.
    expect(missing!.map(({ measure, rows }) => [measure, rows])).toEqual([
        ['charges', 1],
        ['refunded', 1],
    ]);
    const kinds = ({ rows }: ExplainedRows) => rows.map(({ values, counted }) => [values.kind, counted]);
    expect(kinds(await list('charges'))).toEqual([['charge', false]]);
    expect(kinds(await list('refunded'))).toEqual([['refund', false]]);
    const both = await list('charges', 'refunded');
    expect(kinds(both)).toEqual([...kinds(await list('refunded')), ...kinds(await list('charges'))]);
    expect(both.total).toEqual({ rows: 2, counted: 0 });
    expect((await list('nothing_of_it')).rows).toEqual([]);
    // Asked for before, all of them are another answer.
    expect(((await f.rows(id, 'net_sales')) as ExplainedRows).rows).toHaveLength(3);
    await published(f, flowMetric(f.ledger, 'secret_sales'));
    const secret = await f.make(['secret_sales'], { metric: 'secret_sales', window: NOVEMBER });
    expect(await f.rows(secret, 'secret_sales', { lacking: ['total'] }, 'bob')).toMatchObject({ status: 'no_access' });
});

/** Alice opens a view of the payments that is titled by region, which makes it the last one used. */
async function titledByRegion({ data, sales }: Awaited<ReturnType<typeof world>>) {
    const views = data.tableViews;
    const { view } = views.create('alice', sales, 'payments', {
        schema: 1,
        definition: {
            ...{ schema: 1, dataset: sales, table: 'payments', name: 'By region', layout: 'table' },
            ...{ visibility: 'personal', query: {}, fields: [{ field: 'kind' }], options: { titleField: 'region' } },
        },
    });
    await views.rows('alice', sales, 'payments', view.id, { schema: 1 }, 'UTC');
    await vi.waitFor(() =>
        expect(views.list('alice', sales, 'payments', 1)).toMatchObject({ lastUsedViewId: view.id }),
    );
}

it('names a row by the title of the view a person used last, and by its key when that is empty', async () => {
    const f = await world([...ROWS, row('p6', 'charge', 700, '2025-11-04', { region: ' ' })]);
    await published(f, f.net);
    const id = await f.make(['net_sales'], { metric: 'net_sales', window: NOVEMBER });
    await titledByRegion(f);
    const names = async () => {
        const listed = (await f.rows(id, 'net_sales', { fresh: true })) as ExplainedRows;
        const { title, also } = listed;
        const rows = listed.rows.map(({ values: { paid_on: _, ...rest } }) => rest);
        return { title: title?.field, also: also?.field, rows };
    };
    // Two are in the north: then the key tells them apart, and the region stands beside it.
    expect(await names()).toEqual({
        ...{ title: undefined, also: 'region' },
        rows: [
            { id: 'p6', region: ' ' },
            { id: 'p3', region: 'north' },
            { id: 'p2', region: 'south' },
            { id: 'p1', region: 'north' },
        ],
    });
    // Of a shared dataset the write would wait for approval.
    await f.share(f.sales, false);
    const west = [row('p1', 'charge', 100_000, '2025-11-01', { region: 'west' })];
    await f.data.write(f.socio, f.sales, { op: 'upsert', table: 'payments', rows: west, key: ['id'] });
    // Each in its own: its title is enough, and the one without one has its key.
    expect(await names()).toEqual({
        ...{ title: 'region', also: undefined },
        rows: [{ id: 'p6' }, { region: 'north' }, { region: 'south' }, { region: 'west' }],
    });
});

it('tells titles that are people or files apart by their names', async () => {
    const f = await world([
        row('p1', 'charge', 100, '2025-11-02', { region: 'alice' }),
        row('p2', 'charge', 100, '2025-11-01', { region: 'bob' }),
    ]);
    await published(f, flowMetric(f.sales));
    const id = await f.make(['gross_sales'], { metric: 'gross_sales', window: NOVEMBER });
    await titledByRegion(f);
    const listed = async () => (await f.rows(id, 'gross_sales', { fresh: true })) as ExplainedRows;
    await f.declare(f.sales, 'region', { kind: 'person', settings: {} });
    const people = await listed();
    expect(people).toMatchObject({ title: { field: 'region', kind: 'person' } });
    expect(people).not.toHaveProperty('also');
    await f.share(f.sales, false);
    const upload = async (fileName: string) =>
        (await f.data.uploadDatasetFile('alice', f.sales, { fileName, body: async () => Buffer.from('%PDF-1.4') }))
            .file;
    const [one, two] = [await upload('one.pdf'), await upload('two.pdf')];
    await f.declare(f.sales, 'region', { kind: 'file', settings: {} }, 1);
    const store = (second: string) =>
        f.data.write(f.socio, f.sales, {
            ...{ op: 'upsert', table: 'payments', key: ['id'] },
            rows: [
                row('p1', 'charge', 100, '2025-11-02', { region: one.id }),
                row('p2', 'charge', 100, '2025-11-01', { region: second }),
            ],
        });
    await store(two.id);
    const files = await listed();
    expect(files).toMatchObject({ title: { kind: 'file' }, files: { [two.id]: { name: 'two.pdf' } } });
    expect(files).not.toHaveProperty('also');
    // One file twice: then the key tells them apart.
    await store(one.id);
    const same = await listed();
    expect(same).not.toHaveProperty('title');
    // The one file they all have says nothing of any of them.
    expect(same).not.toHaveProperty('also');
});

it.each([
    ['a text', { name: 'order_ref', type: 'TEXT' }, (i: number) => `A-${i}`, 'text'],
    ['a number that is called one', { name: 'order_number', type: 'INTEGER' }, (i: number) => 1040 + i, 'number'],
    ['numbers alike as amounts', { name: 'order_number', type: 'REAL' }, (i: number) => 1042 + i / 10, 'number'],
])('names rows of one status by the column that tells them apart: %s', async (_, column, value, kind) => {
    const f = await world();
    await f.share(f.sales, false);
    await f.data.write(f.socio, f.sales, {
        op: 'create_table',
        input: {
            table: 'orders',
            columns: [
                { name: 'id', type: 'TEXT', primaryKey: true },
                { name: 'status', type: 'TEXT' },
                { name: 'weight', type: 'INTEGER' },
                column,
            ],
        },
    } as never);
    if (column.type === 'REAL') {
        const whole = { schema: 1, kind: 'number', settings: { decimals: 0 }, baseVersion: 0 } as const;
        expect((await f.data.saveFieldSetting('alice', f.sales, 'orders', column.name, whole)).ok).toBe(true);
    }
    const rows = [1, 2, 3].map((i) => ({ id: `row-${i}`, status: 'placed', weight: 70 + i, [column.name]: value(i) }));
    await f.data.write(f.socio, f.sales, { op: 'insert', table: 'orders', rows } as never);
    await published(f, {
        ...{ schema: 1, metric: 'open_orders', label: 'Open orders', meaning: 'Not sent yet.', kind: 'balance' },
        source: { dataset: f.sales, table: 'orders' },
        measures: [{ name: 'open', op: 'count', where: { field: 'status', op: 'is', value: 'placed' } }],
        value: 'open',
    } as never);
    const id = await f.make(['open_orders'], { metric: 'open_orders' });
    const listed = (await f.rows(id, 'open_orders')) as ExplainedRows;
    // Never the weights, though each has its own.
    expect(listed).toMatchObject({ title: { field: column.name, kind } });
    expect(listed.numbered).toBe(kind === 'number' ? true : undefined);
    // Nor the status, which all of them have.
    expect(listed).not.toHaveProperty('also');
    expect(listed.rows.map(({ values }) => values)).toEqual(
        expect.arrayContaining([1, 2, 3].map((i) => ({ [column.name]: value(i) }))),
    );
});

it('says when and about whom a level’s rows are, the oldest first by a date that all of them have', async () => {
    const f = await world();
    await f.share(f.sales, false);
    const names = ['id', 'status', 'sent_on', 'ordered_on', 'updated_on', 'customer', 'note'];
    await f.data.write(f.socio, f.sales, {
        op: 'create_table',
        input: { table: 'orders', columns: names.map((name) => ({ name, type: 'TEXT', primaryKey: name === 'id' })) },
    } as never);
    for (const name of ['sent_on', 'ordered_on', 'updated_on']) {
        const date = { schema: 1, kind: 'date', settings: {}, baseVersion: 0 } as const;
        expect((await f.data.saveFieldSetting('alice', f.sales, 'orders', name, date)).ok).toBe(true);
    }
    const put = (id: string, ordered_on: string | null, more: object = {}) =>
        f.data.write(f.socio, f.sales, {
            ...{ op: 'upsert', table: 'orders', key: ['id'] },
            rows: [{ id, status: 'open', ordered_on, updated_on: '2025-12-01', customer: 'Ada', ...more }],
        } as never);
    await put('o1', '2025-11-20', { note: 'Ada called' });
    await put('o2', '2025-11-05', { customer: 'Bob' });
    await put('o3', '2025-11-12', { customer: null, sent_on: '2025-11-13' });
    await put('o4', '2025-11-01', { status: 'sent' });
    await published(f, {
        ...{ schema: 1, metric: 'open_orders', label: 'Open orders', meaning: 'Not sent yet.', kind: 'balance' },
        source: { dataset: f.sales, table: 'orders' },
        measures: [{ name: 'open', op: 'count', where: { field: 'status', op: 'is', value: 'open' } }],
        value: 'open',
    } as never);
    const id = await f.make(['open_orders'], { metric: 'open_orders' });
    const listed = async () => (await f.rows(id, 'open_orders', { fresh: true })) as ExplainedRows;
    const first = await listed();
    // Not the day they were sent, which only one has, and nothing of the status they share or of a note.
    expect(first).toMatchObject({ about: { field: 'customer' }, dates: [{ field: 'ordered_on' }], oldestFirst: true });
    expect(first).not.toHaveProperty('also');
    expect(first.rows.map(({ values }) => values)).toEqual([
        { id: 'o2', customer: 'Bob', ordered_on: '2025-11-05' },
        { id: 'o3', customer: null, ordered_on: '2025-11-12' },
        { id: 'o1', customer: 'Ada', ordered_on: '2025-11-20' },
    ]);
    // Too long a list to decide that over all of it: the rows all the same, in no order it names.
    const rowsBehind = f.dashboards['runs'].rowsBehind.bind(f.dashboards['runs']);
    const slow = vi
        .spyOn(f.dashboards['runs'], 'rowsBehind')
        .mockImplementation(async (...asked) =>
            asked.at(-1) && 'oldest' in (asked.at(-1) as object)
                ? { status: 'error', code: 'dataspace.query_timeout' }
                : rowsBehind(...asked),
        );
    const plain = await listed();
    expect(slow).toHaveBeenCalledTimes(2);
    expect(plain.rows).toHaveLength(3);
    expect(plain.dates).toEqual([]);
    expect(plain).not.toHaveProperty('oldestFirst');
    // An analytical table's query may take as long as all of this has: deciding gets only a part of that.
    slow.mockClear();
    slow.mockImplementation((...asked) => {
        const [, , , , , how, of] = asked;
        return of && 'oldest' in of
            ? new Promise((resolve) => {
                  const { signal } = how as { signal: AbortSignal };
                  const stop = () => {
                      const { code } = signal.reason as { code: 'dataspace.query_timeout' };
                      resolve({ status: 'error', code });
                  };
                  signal.addEventListener('abort', stop, { once: true });
              })
            : rowsBehind(...asked);
    });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
        const late = listed();
        await vi.waitFor(() => expect(slow).toHaveBeenCalledTimes(1));
        await vi.advanceTimersByTimeAsync(10_000);
        expect((await late).rows).toHaveLength(3);
        expect(slow).toHaveBeenCalledTimes(2);
        // Nothing more is asked for someone who has left.
        const gone = new AbortController();
        const left = f.dashboards.explainRows(
            'alice',
            id,
            { block: 'b', metric: 'open_orders', fresh: true } as never,
            gone.signal,
        );
        await vi.waitFor(() => expect(slow).toHaveBeenCalledTimes(3));
        gone.abort();
        await left.catch(() => undefined);
        expect(slow).toHaveBeenCalledTimes(3);
    } finally {
        vi.useRealTimers();
    }
    slow.mockRestore();
    // One of them without that day: by the next that all of them have, which the panel names.
    await put('o1', null);
    expect(await listed()).toMatchObject({ dates: [{ field: 'updated_on' }], oldestFirst: true });
    // By none, and about nobody: as before.
    await put('o1', null, { updated_on: 'soon', customer: null });
    await put('o2', '2025-11-05', { customer: '' });
    const none = await listed();
    expect(none.dates).toEqual([]);
    expect(none).not.toHaveProperty('oldestFirst');
    expect(none).not.toHaveProperty('about');
});

it('names a row by its key when its title is an empty list, and by a file’s name', async () => {
    const stored = [
        row('p1', 'charge', 100, '2025-11-02', { region: '[]' }),
        row('p2', 'charge', 100, '2025-11-01', { region: '' }),
    ];
    const f = await world(stored);
    await published(f, flowMetric(f.sales));
    const id = await f.make(['gross_sales'], { metric: 'gross_sales', window: NOVEMBER });
    await titledByRegion(f);
    const names = async () => {
        const listed = (await f.rows(id, 'gross_sales', { fresh: true })) as ExplainedRows;
        return { names: listed.rows.map(({ values: { paid_on: _, ...rest } }) => rest), files: listed.files };
    };
    const options = [{ id: 'n', label: 'North', color: 'blue' }];
    await f.declare(f.sales, 'region', { kind: 'multi_select', settings: { options } });
    expect(await names()).toEqual({ names: [{ id: 'p1' }, { id: 'p2' }], files: undefined });
    await f.declare(f.sales, 'region', { kind: 'file', settings: {} }, 1);
    const body = async () => Buffer.from('%PDF-1.4');
    const { file } = await f.data.uploadDatasetFile('alice', f.sales, { fileName: 'invoice.pdf', body });
    const rows = [row('p3', 'charge', 100, '2025-11-03', { region: file.id })];
    // Of a shared dataset the write would wait for approval.
    await f.share(f.sales, false);
    await f.data.write(f.socio, f.sales, { op: 'insert', table: 'payments', rows });
    expect(await names()).toEqual({
        names: [{ region: file.id }, { id: 'p1' }, { id: 'p2' }],
        files: { [file.id]: { name: 'invoice.pdf' } },
    });
});

it('dates a row as its figure does: by the first of its columns that holds a date', async () => {
    const f = await world([
        row('p1', 'charge', 100, '2025-11-01', { paid_on: 'unknown', made_on: '2025-11-02T00:00:00Z' }),
    ]);
    await published(f, flowMetric(f.sales, 'gross_sales', { time: { field: { coalesce: ['paid_on', 'made_on'] } } }));
    const id = await f.make(['gross_sales'], { metric: 'gross_sales', window: NOVEMBER });
    expect(await f.rows(id, 'gross_sales')).toMatchObject({
        dates: [{ field: 'paid_on' }, { field: 'made_on' }],
        rows: [{ values: { kind: 'charge', made_on: '2025-11-02T00:00:00Z' } }],
    });
    expect(((await f.rows(id, 'gross_sales')) as ExplainedRows).rows[0]!.values).not.toHaveProperty('paid_on');
});

it('gives a ratio’s two lists, one at a time, and neither to who can’t read both', async () => {
    const f = await world();
    await published(f, flowMetric(f.ledger, 'gross_sales'));
    await published(f, refundsMetric(f.sales));
    await make(f, ratioMetric());
    await publishMetric(f, 'refund_rate', 1, 1);
    const id = await f.make(['refund_rate'], { metric: 'refund_rate', window: NOVEMBER });
    expect(await f.rows(id, 'refund_rate')).toMatchObject({ rows: [{ brings: { refunded: '25000' } }] });
    expect(await f.rows(id, 'refund_rate', { read: 1 })).toMatchObject({
        rows: [{ brings: { charges: '50050' } }, { brings: { charges: '100000' } }],
    });
    // Bob reads the refunds, not the sales they are divided by.
    for (const read of [0, 1]) {
        const told = await f.rows(id, 'refund_rate', { read }, 'bob');
        expect(told).toEqual({ status: 'no_access', source: 'Refund rate' });
    }
    const alone = await f.make(['refunds'], { metric: 'refunds', window: NOVEMBER });
    await expect(f.rows(alone, 'refunds', { read: 1 })).rejects.toMatchObject({ code: 'dashboards.no_metric' });
    await expect(f.rows(alone, 'gross_sales')).rejects.toMatchObject({ code: 'dashboards.no_metric' });
});

it('lists no rows when access ends, or the unit changes, while they are read', async () => {
    const f = await world();
    await published(f, flowMetric(f.sales));
    const id = await f.make(['gross_sales'], { metric: 'gross_sales', window: NOVEMBER });
    expect(await f.rows(id, 'gross_sales', {}, 'bob')).toMatchObject({ status: 'ok' });
    const run = f.specs.run.bind(f.specs);
    const meanwhile = (work: () => Promise<unknown>) =>
        vi.spyOn(f.specs, 'run').mockImplementationOnce(async (...asked) => {
            const result = await run(...asked);
            await work();
            return result;
        });
    meanwhile(async () => f.share(f.sales, false));
    expect(await f.rows(id, 'gross_sales', { fresh: true }, 'bob')).toEqual({
        status: 'no_access',
        source: 'Gross sales',
    });
    meanwhile(() => f.declare(f.sales, 'amount_cents', { kind: 'currency', settings: { currency: 'EUR' } }, 1));
    expect(await f.rows(id, 'gross_sales', { fresh: true })).toMatchObject({ code: 'dashboards.figure_changed' });
});

it('explains a chart over all it shows, as its parameters narrow it', async () => {
    const f = await world();
    await published(f, f.net);
    const parameters = [
        {
            ...{ name: 'where', label: 'Region', kind: 'choice', default: 'north' },
            choices: ['north', 'south'].map((value) => ({ value, label: value })),
        },
    ];
    const filter = { field: 'region', op: 'is', value: { $param: 'where' } };
    const query = { metric: 'net_sales', window: NOVEMBER, bucket: 'week', filter };
    const id = await f.make(['net_sales'], query, { parameters });
    const north = await f.figure(id, 'net_sales');
    expect(north).toMatchObject({ value: 75_000, filter: { field: 'region', op: 'is', value: 'north' } });
    expect(north.reads[0]!.leftOut).toEqual([{ label: 'Test orders', rows: 1, value: 300 }]);
    const south = await f.figure(id, 'net_sales', { where: 'south' });
    expect(south).toMatchObject({ value: 50_050, filter: { value: 'south' } });
    expect(south.reads[0]).toMatchObject({
        measures: [{ rows: 1 }, { rows: 0, value: null }],
        leftOut: [{ rows: 0, value: null }],
    });
});

it('takes a ratio apart into the two it divides, each with its own rows and definition', async () => {
    const f = await world();
    await published(f, flowMetric(f.sales));
    await published(f, refundsMetric(f.sales));
    await make(f, ratioMetric());
    await publishMetric(f, 'refund_rate', 1, 1);
    const id = await f.make(['refund_rate'], { metric: 'refund_rate', window: NOVEMBER });
    expect(await f.figure(id, 'refund_rate')).toMatchObject({
        value: 25_000 / 150_050,
        definition: { kind: 'ratio' },
        reads: [
            { metric: 'refunds', value: 25_000, measures: [{ rows: 1 }] },
            { metric: 'gross_sales', value: 150_050, measures: [{ rows: 2 }] },
        ],
    });
});

it('gives 0 where its block does, and says why a figure is empty', async () => {
    const f = await world();
    await published(f, flowMetric(f.sales));
    await published(f, refundsMetric(f.sales));
    const december = { window: { between: ['2025-12-01', '2025-12-31'] } };
    const both = await f.make(['gross_sales', 'refunds'], { metrics: ['gross_sales', 'refunds'], ...december });
    expect(await f.figure(both, 'refunds')).toMatchObject({ value: 0, reads: [{ value: null, empty: 'no_rows' }] });
    const alone = await f.make(['refunds'], { metric: 'refunds', ...december });
    expect(await f.figure(alone, 'refunds')).toMatchObject({ value: null, empty: 'no_rows' });
});

it('counts the rows of different customers, and gives a level its day', async () => {
    fixedDay();
    const f = await world();
    const people = { measures: [{ name: 'regions', op: 'count_distinct', field: 'region' }], value: 'regions' };
    await published(f, flowMetric(f.sales, 'regions_sold', { kind: 'distinct', basis: undefined, ...people }));
    const sold = await f.make(['regions_sold'], { metric: 'regions_sold', window: NOVEMBER });
    // Three payments and a refund that aren't tests, from two regions.
    expect((await f.figure(sold, 'regions_sold')).reads[0]!.measures).toEqual([
        { name: 'regions', op: 'count_distinct', value: 2, unit: { unit: 'number' }, rows: 3 },
    ]);
    const level = { kind: 'balance', time: undefined, measures: [{ name: 'open', op: 'count' }], value: 'open' };
    await published(f, flowMetric(f.sales, 'open_orders', { basis: undefined, ...level }));
    const open = await f.make(['open_orders'], { metric: 'open_orders' });
    expect(await f.figure(open, 'open_orders')).toMatchObject({
        ...{ value: 4, range: null, asOf: new Date().toISOString().slice(0, 10) },
        reads: [{ datedBy: [], measures: [{ rows: 4 }] }],
    });
});

it('counts each row under the first exclusion that leaves it out, so that they add up to what is missing', async () => {
    const f = await world([
        ...ROWS,
        // Both a test and from the south, and one whose region nobody wrote down.
        row('p6', 'charge', 7, '2025-11-04', { is_test: true, region: 'south' }),
        row('p7', 'charge', 11, '2025-11-05', { region: null }),
        row('p8', 'charge', 13, '2025-11-06', { is_test: null, region: 'south' }),
    ]);
    const is = (label: string, field: string, value: unknown) => ({ label, when: { field, op: 'is', value } });
    const [tests, south, north] = [
        is('Tests', 'is_test', true),
        is('South', 'region', 'south'),
        is('North', 'region', 'north'),
    ];
    const leftOutOf = async (metric: string, exclude: Json[], more: Json = {}) => {
        await published(f, flowMetric(f.sales, metric, { exclude, meaning: metric }));
        const id = await f.make([metric], { metric, window: NOVEMBER, ...more });
        const { value, reads } = await f.figure(id, metric);
        return { value, leftOut: reads[0]!.leftOut.map(({ label, rows, value: of }) => [label, rows, of]) };
    };
    // November's charges are 150,381. A refund brings nothing to them, so it isn't among the rows left out.
    expect(await leftOutOf('no_tests_first', [tests, south])).toEqual({
        value: 100_011,
        leftOut: [
            ['Tests', 2, 307],
            ['South', 2, 50_063],
        ],
    });
    // By the definition's order, whatever that is.
    expect(await leftOutOf('no_south_first', [south, tests, is('Nothing', 'id', 'none')])).toEqual({
        value: 100_011,
        leftOut: [
            ['South', 3, 50_070],
            ['Tests', 1, 300],
            ['Nothing', 0, null],
        ],
    });
    // Three of them, and one that nothing is left for.
    expect(await leftOutOf('no_named', [tests, south, north, { ...tests, label: 'Tests again' }])).toEqual({
        value: 11,
        leftOut: [
            ['Tests', 2, 307],
            ['South', 2, 50_063],
            ['North', 1, 100_000],
            ['Tests again', 0, null],
        ],
    });
    // Of what the block shows alone.
    const filter = { field: 'region', op: 'is', value: 'south' };
    expect((await leftOutOf('tests_in_south', [tests, north], { filter })).leftOut).toEqual([
        ['Tests', 1, 7],
        ['North', 0, null],
    ]);
});

it('counts as left out only rows the figure would have counted, whatever it is worked out from', async () => {
    const rows = [
        ...ROWS,
        // Tests, all in November: a refund, a charge without an amount, and a charge nobody says a region of.
        row('t1', 'refund', 40, '2025-11-04', { is_test: true, region: 'south' }),
        row('t2', 'charge', null, '2025-11-05', { is_test: true }),
        row('t3', 'charge', 60, '2025-11-06', { is_test: true, region: null }),
    ];
    const f = await world(rows);
    const kind = (value: string) => ({ field: 'kind', op: 'is', value });
    const sum = (name: string, value: string) => ({ name, op: 'sum', field: 'amount_cents', where: kind(value) });
    const leftOut = async (metric: string, more: Json, query: Json = { window: NOVEMBER }) => {
        await published(f, flowMetric(f.sales, metric, more as never));
        const id = await f.make([metric], { metric, ...query });
        return (await f.figure(id, metric)).reads[0]!.leftOut.map(({ rows, value }) => [rows, value]);
    };
    const count = { basis: undefined, value: 'n' };
    const cases: Array<[name: string, metric: Json, rows: number, value: unknown]> = [
        // p4 and t3; t2 has no amount, and t1 is a refund.
        ['a_sum', { measures: [sum('charged', 'charge')], value: 'charged' }, 2, 360],
        // A part the figure isn't worked out from takes no rows.
        ['a_part_unused', { measures: [sum('charged', 'charge'), sum('back', 'refund')], value: 'back' }, 1, 40],
        [
            'two_sums',
            { measures: [sum('charged', 'charge'), sum('back', 'refund')], value: { sub: ['charged', 'back'] } },
            ...[3, 320],
        ],
        // Two sums that both take a row count it once.
        [
            'twice',
            { measures: [sum('charged', 'charge'), sum('again', 'charge')], value: { add: ['charged', 'again'] } },
            ...[2, 720],
        ],
        ['a_smallest', { measures: [{ ...sum('least', 'charge'), op: 'min' }], value: 'least' }, 2, 60],
        ['a_count', { ...count, measures: [{ name: 'n', op: 'count', where: kind('charge') }] }, 3, 3],
        ['a_count_of_all', { ...count, measures: [{ name: 'n', op: 'count' }] }, 4, 4],
        ['a_count_of_amounts', { ...count, measures: [{ name: 'n', op: 'count', field: 'amount_cents' }] }, 3, 3],
        // t3 has no region, and p4 and t2 have the same one.
        [
            'different_ones',
            { ...count, kind: 'distinct', measures: [{ name: 'n', op: 'count_distinct', field: 'region' }] },
            ...[3, 2],
        ],
        // By different fields: a charge with an amount, or any row with a region.
        [
            'by_two_fields',
            {
                ...count,
                measures: [
                    { name: 'n', op: 'count', field: 'amount_cents', where: kind('charge') },
                    { name: 'regions', op: 'count_distinct', field: 'region' },
                ],
                value: { add: ['n', 'regions'] },
            },
            ...[4, 4],
        ],
        // A checkbox can't be asked whether it is empty: the figure is there, and these say they weren't counted.
        [
            'with_a_checkbox',
            {
                ...count,
                measures: [
                    { name: 'ticks', op: 'count_distinct', field: 'is_test' },
                    { name: 'regions', op: 'count_distinct', field: 'region' },
                ],
                value: { add: ['ticks', 'regions'] },
            },
            ...[null, null],
        ],
    ] as never;
    for (const [metric, more, rows, value] of cases) {
        expect([metric, await leftOut(metric, more)]).toEqual([metric, [[rows, value]]]);
    }
    // A level: of the refunds there are now, one is a test.
    const level = { kind: 'balance', time: undefined, ...count };
    const refunds = { ...level, measures: [{ name: 'n', op: 'count', where: kind('refund') }] };
    expect(await leftOut('a_level', refunds, {})).toEqual([[1, 1]]);
    const none = { ...level, measures: [{ name: 'n', op: 'count', where: kind('gift') }] };
    expect(await leftOut('an_empty_level', none, {})).toEqual([[0, 0]]);
    // Each side of a ratio says its own.
    const g = await world(rows);
    await published(g, flowMetric(g.sales));
    await published(g, refundsMetric(g.sales));
    await make(g, ratioMetric());
    await publishMetric(g, 'refund_rate', 1, 1);
    const id = await g.make(['refund_rate'], { metric: 'refund_rate', window: NOVEMBER });
    expect((await g.figure(id, 'refund_rate')).reads.map(({ metric, leftOut: of }) => [metric, of])).toEqual([
        ['refunds', [{ label: 'Test orders', rows: 1, value: 40 }]],
        ['gross_sales', [{ label: 'Test orders', rows: 2, value: 360 }]],
    ]);
});

it('takes no row for left out whose amount is no number, or that no measure takes for verified', async () => {
    const f = await world([
        ...ROWS,
        row('t1', 'charge', 60, '2025-11-06', { is_test: true, region: 'south', raw: 5 }),
        row('t2', 'charge', 0, '2025-11-06', { is_test: true, raw: -7 }),
    ]);
    await f.declare(f.sales, 'raw', { kind: 'number', settings: {} });
    // Typed in by hand once: SQLite keeps a text in a column of numbers.
    const db = new DatabaseSync(f.data.datasetPath({ id: f.sales, ownerUserId: 'alice' }));
    const columns = 'kind, region, is_test, paid_on';
    db.exec(`INSERT INTO payments (id, amount_cents, raw, ${columns})
        SELECT 't3', 'bad', 'bad', ${columns} FROM payments WHERE id = 'p4'`);
    db.close();
    const north = { verified: { field: 'region', op: 'is', value: 'north' } };
    const sum = (field: string, more: Json = {}) => ({ name: 'n', op: 'sum', field, ...more });
    const kinds = {
        name: 'kinds',
        op: 'count_distinct',
        field: 'kind',
        where: { field: 'id', op: 'is', value: 'none' },
    };
    const plain = { basis: undefined, value: 'n' };
    const mixed = { ...plain, value: { add: ['n', 'kinds'] } };
    const cases: Array<[name: string, metric: Json, rows: number, value: unknown]> = [
        // p4, t1 and t2, whose amount is 0; not t3.
        ['a_sum', { value: 'n', measures: [sum('amount_cents')] }, 3, 360],
        ['a_sum_verified', { value: 'n', measures: [sum('amount_cents', north)] }, 2, 300],
        // Counted as a count of the field itself does: whatever is written there.
        ['a_count', { ...plain, measures: [{ name: 'n', op: 'count', field: 'amount_cents' }] }, 4, 4],
        // The same beside a measure of another field, which takes none of them.
        ['by_two', { ...mixed, measures: [sum('raw'), kinds] }, 2, -2],
        ['by_two_verified', { ...mixed, measures: [sum('raw', north), kinds] }, 1, -7],
    ];
    for (const [metric, more, rows, value] of cases) {
        await published(f, flowMetric(f.sales, metric, more));
        const id = await f.make([metric], { metric, window: NOVEMBER });
        const { leftOut } = (await f.figure(id, metric)).reads[0]!;
        expect([metric, leftOut]).toEqual([metric, [{ label: 'Test orders', rows, value }]]);
    }
});

it('counts the first few exclusions, and says of the others that they weren’t counted', async () => {
    const f = await world();
    const exclude = ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => ({
        label: id,
        when: { field: 'id', op: 'is', value: id === 'a' ? 'p1' : id },
    }));
    await published(f, flowMetric(f.sales, 'gross_sales', { exclude }));
    const id = await f.make(['gross_sales'], { metric: 'gross_sales', window: NOVEMBER });
    const { leftOut } = (await f.figure(id, 'gross_sales')).reads[0]!;
    expect(leftOut[0]).toEqual({ label: 'a', rows: 1, value: 100_000 });
    expect(leftOut.map(({ rows }) => rows)).toEqual([1, 0, 0, 0, 0, null]);
});

it('tells who can’t read the data what it means and whom to ask, and nothing of the data', async () => {
    const f = await world();
    await published(f, flowMetric(f.ledger, 'gross_sales'));
    await published(f, refundsMetric(f.sales));
    await make(f, ratioMetric());
    await publishMetric(f, 'refund_rate', 1, 1);
    // One of its own, and a ratio of which Bob reads one part.
    for (const [metric, label] of [
        ['gross_sales', 'Gross sales'],
        ['refund_rate', 'Refund rate'],
    ] as const) {
        const id = await f.make([metric], { metric, window: NOVEMBER });
        const told = await f.explain(id, metric, 'bob');
        const run = await f.dashboards.run('bob', id, {});
        expect(told.answer).toEqual(run.blocks.b);
        expect(told.answer).toEqual({ status: 'no_access', source: label });
        expect(told.metric).toMatchObject({ metric, ownerUserId: 'alice', meaning: expect.any(String) });
        expect(Object.keys(told.metric!).sort()).toEqual(['label', 'meaning', 'metric', 'ownerUserId', 'version']);
        expect(JSON.stringify(told)).not.toMatch(/Acme ledger|Test orders|is_test|amount_cents|payments/);
        expect(JSON.stringify(told)).not.toContain(f.ledger);
    }
});

it('explains a metric that only a table’s rows open to, over all of them', async () => {
    const f = await world();
    await published(f, flowMetric(f.sales));
    await published(f, refundsMetric(f.ledger));
    await make(f, ratioMetric());
    await publishMetric(f, 'refund_rate', 1, 1);
    const window = NOVEMBER;
    for (const metric of ['refunds', 'refund_rate']) {
        const table = {
            ...{ type: 'table', title: 'B', label: { column: 'region', label: 'Region' } },
            query: { metric: 'gross_sales', window, groupBy: ['region'] },
            columns: [{ column: 'gross_sales' }],
            detail: { query: { metric, window, bucket: 'day' } },
        };
        const id = await f.make(['gross_sales', metric], {}, { blocks: { b: table } });
        const asked = { block: 'b', metric, detail: true as const };
        // The same as of a block that shows it by itself: the figure, its rows and its statement.
        const alone = await f.make([metric], { metric, window });
        const own = { block: 'b', metric };
        const told = await f.dashboards.explain('alice', id, asked);
        expect(told.answer).toMatchObject({ status: 'ok', value: expect.any(Number) });
        expect(told.metric).toMatchObject({ metric, meaning: expect.any(String) });
        const timeless = (answer: unknown) => JSON.parse(JSON.stringify(answer, (key, v) => (key === 'at' ? 0 : v)));
        for (const [one, other] of [
            [told, await f.dashboards.explain('alice', alone, own)],
            [await f.dashboards.explainRows('alice', id, asked), await f.dashboards.explainRows('alice', alone, own)],
            [await f.dashboards.explainQuery('alice', id, asked), await f.dashboards.explainQuery('alice', alone, own)],
        ]) {
            expect(one!.answer.status).toBe('ok');
            expect(timeless(one!.answer)).toEqual(timeless(other!.answer));
        }
        // Not as one of the table's own, nor the table's as one of these, nor of one row.
        const refused = (body: object, code: string) =>
            expect(f.dashboards.explain('alice', id, body as never)).rejects.toMatchObject({ code });
        await refused(own, 'dashboards.no_metric');
        await refused({ ...asked, metric: 'gross_sales' }, 'dashboards.no_metric');
        await refused({ ...asked, row: '["North"]' }, 'dashboards.row_not_found');
        // Someone who reads the table's data and not theirs is told what it means, and nothing of the data.
        const others = await f.dashboards.explain('bob', id, asked);
        expect(others.answer).toMatchObject({ status: 'no_access' });
        expect(JSON.stringify(others)).not.toContain(f.ledger);
    }
});

it('gives the block’s own words when there is no figure to explain', async () => {
    const f = await world();
    await published(f, flowMetric(f.sales));
    const id = await f.make(['gross_sales'], { metric: 'gross_sales', window: NOVEMBER });
    await expect(f.explain(id, 'refunds')).rejects.toMatchObject({ status: 400, code: 'dashboards.no_metric' });
    await expect(f.explain('none', 'gross_sales')).rejects.toMatchObject({ status: 404 });

    const { DataError } = await import('@socio/foundation/dataspace/data-error');
    const busy = vi.spyOn(f.specs, 'run').mockRejectedValue(new DataError('Slow down.', 429, 'dataspace.rate_limited'));
    const { answer } = await f.explain(id, 'gross_sales');
    expect(answer).toEqual((await f.dashboards.run('alice', id, {})).blocks.b);
    expect(answer).toMatchObject({ status: 'error' });
    busy.mockRestore();

    // The unit changes while it reads: no figure, as its block then has none.
    const run = f.specs.run.bind(f.specs);
    vi.spyOn(f.specs, 'run').mockImplementationOnce(async (...asked) => {
        const result = await run(...asked);
        await f.declare(f.sales, 'amount_cents', { kind: 'currency', settings: { currency: 'EUR' } }, 1);
        return result;
    });
    expect((await f.explain(id, 'gross_sales')).answer).toMatchObject({ code: 'dashboards.figure_changed' });
    f.db.prepare('DELETE FROM metric_versions').run();
    expect(await f.explain(id, 'gross_sales')).toMatchObject({
        ...{ metric: null, answer: { code: 'dashboards.figure_gone' } },
    });
});

it('still gives the figure of a metric with no room in its query for more counts', async () => {
    const f = await world();
    const among = (n: number) => ({
        any: Array.from({ length: n }, (_, i) => ({ field: 'region', op: 'is', value: i ? `r${i}` : 'north' })),
    });
    /** Ten measures of `each` conditions over a source verified by `verified`, of the 500 a query may have. */
    const full = (name: string, each: number, verified: number, more: Json = {}) => {
        const op = { op: 'count_distinct', field: 'kind', where: among(each) };
        const def = flowMetric(f.sales, name, {
            ...{ kind: 'distinct', basis: undefined, value: 'n0' },
            measures: Array.from({ length: 10 }, (_, i) => ({ name: `n${i}`, ...op })),
            ...more,
        });
        return { ...def, source: { ...def.source, ...(verified ? { verified: among(verified) } : {}) } };
    };
    const none = Array.from({ length: 10 }, () => null);
    const counts = async (metric: string, filter?: Json) => {
        const id = await f.make([metric], { metric, window: NOVEMBER, ...(filter ? { filter } : {}) });
        const { value, reads } = await f.figure(id, metric);
        return { value, rows: reads[0]!.measures.map(({ rows }) => rows), leftOut: reads[0]!.leftOut };
    };
    // Which rows count takes as many conditions again as the measure has.
    const tests = [{ label: 'Test orders', rows: null, value: null }];
    await published(f, full('kinds', 49, 0));
    expect(await counts('kinds')).toEqual({ value: 2, rows: none, leftOut: tests });
    // Only what the source is verified by takes it past.
    await published(f, full('verified_kinds', 44, 50));
    expect(await counts('verified_kinds')).toEqual({ value: 2, rows: none, leftOut: tests });
    // The rows it leaves out take more conditions to find than the ones it keeps: 24 beside 6.
    const pair = (id: string) => ({ all: ['id', 'raw'].map((field) => pick(field, id)) });
    const pick = (field: string, id: string) =>
        field === 'id' ? { field, op: 'is', value: id } : { field, op: 'is_empty' };
    const exclude = [{ label: 'Three', when: { any: ['x', 'y', 'z'].map(pair) } }];
    await published(f, full('paired_kinds', 44, 50, { exclude }));
    expect(await counts('paired_kinds', { field: 'region', op: 'is_not', value: 'none' })).toEqual({
        ...{ value: 2, rows: none },
        leftOut: [{ label: 'Three', rows: null, value: null }],
    });
});

it('reads within the time of one run, then says it is busy, and stops when nobody waits for it', async () => {
    const f = await world();
    await published(f, flowMetric(f.sales));
    await published(f, refundsMetric(f.sales));
    await make(f, ratioMetric());
    await publishMetric(f, 'refund_rate', 1, 1);
    const id = await f.make(['refund_rate'], { metric: 'refund_rate', window: NOVEMBER });
    const body = { block: 'b', metric: 'refund_rate' } as never;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    cleanup.push(() => vi.useRealTimers());
    // Each read takes 20 seconds, or until it is told to stop: one of them fits, a second doesn't.
    const reads = f.specs.run.bind(f.specs);
    const run = vi.spyOn(f.specs, 'run').mockImplementation(async (...asked) => {
        const signal = asked[6]!;
        await new Promise<void>((resolve, reject) => {
            setTimeout(resolve, 20_000);
            signal.addEventListener('abort', () => reject(signal.reason as Error));
        });
        return reads(...asked);
    });
    const late = f.dashboards.explain('alice', id, body);
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(2), { interval: 5 });
    await vi.advanceTimersByTimeAsync(20_000);
    // Both parts were read; what the first leaves out is being counted.
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(3), { interval: 5 });
    await vi.advanceTimersByTimeAsync(RUN_MS - 20_000);
    expect((await late).answer).toMatchObject({ status: 'error', code: 'dataspace.analytics_busy' });
    expect(run).toHaveBeenCalledTimes(3);

    run.mockClear();
    const closed = new AbortController();
    const left = f.dashboards.explain('alice', id, body, closed.signal);
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(2), { interval: 5 });
    closed.abort();
    expect((await left).answer.status).toBe('error');
    expect(run).toHaveBeenCalledTimes(2);
});

/** What each row of a dashboard's block shows of a metric, and that metric explained for that row alone. */
async function byRow(f: Awaited<ReturnType<typeof world>>, id: string, metric: string) {
    const run = await f.dashboards.run('alice', id, {});
    const { result } = run.blocks.b as Extract<BlockAnswer, { status: 'ok' }>;
    return Promise.all(
        result.rows.map(async (one) => {
            const key = tableRowKey(result, one, '');
            const asked = { block: 'b', metric, row: key };
            const { answer } = await f.dashboards.explain('alice', id, asked);
            expect(answer).toMatchObject({ status: 'ok', value: one.values[metric] });
            const listed = await f.rows(id, metric, { row: key });
            return { key, figure: answer as ExplainedFigure, listed: listed as ExplainedRows };
        }),
    );
}
const ids = ({ rows }: ExplainedRows) => rows.map(({ values }) => values.id);

it('explains one step or one group of a block: the figure it shows there, over its days and rows alone', async () => {
    const f = await world([
        ...ROWS,
        row('p6', 'refund', 100, '2025-12-02'),
        row('p7', 'charge', 700, '2025-12-03', { region: null }),
        row('p8', 'charge', 50, '2025-12-20'),
        row('p9', 'charge', 40, '2025-12-04', { is_test: true }),
    ]);
    // Rows named by their key, to tell them apart.
    vi.spyOn(f.data.tableViews, 'get').mockImplementation(
        () =>
            ({
                view: { fields: [], options: {} },
                fields: [{ field: 'id', label: 'id', kind: 'id', isKey: true }],
            }) as never,
    );
    await published(f, f.net);
    const window = { between: ['2025-11-02', '2025-12-15'] };
    const months = await f.make(['net_sales'], { metric: 'net_sales', window, bucket: 'month' });
    const [november, december] = await byRow(f, months, 'net_sales');
    // The days that count of each month, not the block's.
    expect(november!.figure).toMatchObject({ value: 25_050, range: { from: '2025-11-02', to: '2025-11-30' } });
    expect(december!.figure).toMatchObject({
        ...{ value: 1_500, range: { from: '2025-12-01', to: '2025-12-15' } },
        reads: [
            {
                measures: [
                    { value: 1_600, rows: 2 },
                    { value: 100, rows: 1 },
                ],
                leftOut: [{ rows: 1, value: 40 }],
            },
        ],
    });
    expect([ids(november!.listed), ids(december!.listed)]).toEqual([
        ['p3', 'p2'],
        ['p7', 'p6', 'p5'],
    ]);
    expect(addsUp(december!.figure.reads[0]!, december!.listed)).toBe(true);

    // Beside what it is compared with, a step is still its own.
    const query = { metric: 'net_sales', window, bucket: 'month', compare: 'previous_year' };
    const compared = await byRow(f, await f.make(['net_sales'], query), 'net_sales');
    expect(compared.map(({ figure }) => figure.value)).toEqual([25_050, 1_500]);

    const both = await f.make(['net_sales'], { metric: 'net_sales', window, bucket: 'month', groupBy: ['region'] });
    const found = Object.fromEntries((await byRow(f, both, 'net_sales')).map(({ key, listed }) => [key, ids(listed)]));
    expect(found).toEqual({
        '["south","2025-12-01"]': [],
        '[null,"2025-11-01"]': [],
        '["south","2025-11-01"]': ['p2'],
        '["north","2025-11-01"]': ['p3'],
        '["north","2025-12-01"]': ['p6', 'p5'],
        // Without a region, which isn't every region.
        '[null,"2025-12-01"]': ['p7'],
    });
});

it('names the days so far of dates that go on after today, unless a row it counts is dated later', async () => {
    // November 18, 2026.
    fixedDay();
    const stored = [
        row('p1', 'charge', 100, '2026-10-05'),
        row('p2', 'charge', 200, '2026-11-05'),
        row('p3', 'charge', 300, '2026-11-18'),
        // Neither is counted: a test, and a refund.
        row('p4', 'charge', 400, '2026-11-20', { is_test: true }),
        row('p5', 'refund', 50, '2026-11-25'),
    ];
    const november = { between: ['2026-11-01', '2026-11-30'] };
    const so = (from: string, to: string) => ({ from, to, partial: true });
    const f = await world(stored);
    await published(f, flowMetric(f.sales));
    await published(f, refundsMetric(f.sales));
    await make(f, ratioMetric());
    await publishMetric(f, 'refund_rate', 1, 1);
    const of = async (metric: string, window: unknown) =>
        (await f.figure(await f.make([metric], { metric, window }), metric)).range;
    expect(await of('gross_sales', november)).toEqual(so('2026-11-01', '2026-11-18'));
    expect(await of('gross_sales', 'this_month')).toEqual(so('2026-11-01', '2026-11-18'));
    expect(await of('gross_sales', { last_n: { count: 90, unit: 'day' } })).toMatchObject({ to: '2026-11-18' });
    // Over, or not begun: as they are.
    expect(await of('gross_sales', { between: ['2026-10-01', '2026-10-31'] })).toEqual({
        ...{ from: '2026-10-01', to: '2026-10-31' },
    });
    expect(await of('gross_sales', { between: ['2026-12-01', '2026-12-31'] })).toEqual({
        ...{ from: '2026-12-01', to: '2026-12-31' },
    });
    // The refund of November 25 is in its figure, and in the ratio's.
    expect(await of('refunds', november)).toEqual(so('2026-11-01', '2026-11-30'));
    expect(await of('refund_rate', november)).toEqual(so('2026-11-01', '2026-11-30'));

    const quarter = { window: { between: ['2026-10-01', '2026-12-31'] }, bucket: 'month' };
    const months = async (metric: string) =>
        (await byRow(f, await f.make([metric], { metric, ...quarter }), metric)).map(({ key, figure, listed }) => [
            ...[JSON.parse(key)[0], figure.range, listed.rows.length],
        ]);
    expect(await months('gross_sales')).toEqual([
        ['2026-10-01', { from: '2026-10-01', to: '2026-10-31' }, 1],
        ['2026-11-01', so('2026-11-01', '2026-11-18'), 2],
        ['2026-12-01', { from: '2026-12-01', to: '2026-12-31' }, 0],
    ]);
    expect((await months('refunds'))[1]).toEqual(['2026-11-01', so('2026-11-01', '2026-11-30'), 1]);
});

it('leaves out days to come whose rows a count skips, and not those that a sum says have no amount', async () => {
    fixedDay();
    const f = await world([
        row('p1', 'charge', 100, '2026-11-05'),
        row('p2', 'charge', null, '2026-11-25', { region: null }),
    ]);
    const counted = (metric: string, op: 'count' | 'count_distinct', field: string) =>
        flowMetric(f.sales, metric, {
            basis: undefined,
            measures: [{ name: 'n', op, field }] as never,
            value: 'n',
            ...(op === 'count_distinct' ? { kind: 'distinct' } : {}),
        });
    await published(f, counted('paid', 'count', 'amount_cents'));
    await published(f, counted('regions_sold', 'count_distinct', 'region'));
    await published(f, flowMetric(f.sales));
    const window = { between: ['2026-11-01', '2026-11-30'] };
    const of = async (metric: string) => {
        const { value, range, reads } = await f.figure(await f.make([metric], { metric, window }), metric);
        return [value, range!.to, reads[0]!.missing?.[0]?.rows];
    };
    expect(await of('paid')).toEqual([1, '2026-11-18', undefined]);
    expect(await of('regions_sold')).toEqual([1, '2026-11-18', undefined]);
    expect(await of('gross_sales')).toEqual([100, '2026-11-30', 1]);
});

it('explains a ratio in one step by both its parts, and 0 where only another metric has rows', async () => {
    const f = await world();
    await published(f, flowMetric(f.sales));
    await published(f, refundsMetric(f.sales));
    await make(f, ratioMetric());
    await publishMetric(f, 'refund_rate', 1, 1);
    const query = { window: { between: ['2025-11-01', '2025-12-31'] }, bucket: 'month' };
    const rate = await f.make(['refund_rate'], { metric: 'refund_rate', ...query });
    const [november, december] = await byRow(f, rate, 'refund_rate');
    expect(november!.figure.reads).toMatchObject([{ value: 25_000 }, { value: 150_050 }]);
    expect(december!.figure).toMatchObject({ value: 0, reads: [{ value: null }, { value: 900 }] });
    const sales = await f.rows(rate, 'refund_rate', { row: november!.key, read: 1 });
    expect(sales).toMatchObject({ total: { rows: 2 } });
    const two = await f.make(['gross_sales', 'refunds'], { metrics: ['gross_sales', 'refunds'], ...query });
    const refunds = await byRow(f, two, 'refunds');
    expect(refunds.map(({ figure }) => figure.value)).toEqual([25_000, 0]);
    expect(refunds[1]!.listed.rows).toEqual([]);
});

it('says that a row is gone only to who may read the figure', async () => {
    const f = await world();
    await published(f, flowMetric(f.sales));
    const query = { metric: 'gross_sales', window: NOVEMBER, bucket: 'month' };
    const id = await f.make(['gross_sales'], query);
    const ask = (who: string, row: string) =>
        Promise.allSettled([
            f.dashboards.explain(who, id, { block: 'b', metric: 'gross_sales', row }),
            f.rows(id, 'gross_sales', { row }, who),
        ]);
    const gone = { status: 'rejected', reason: { status: 404, code: 'dashboards.row_not_found' } };
    expect(await ask('alice', '["2025-10-01"]')).toMatchObject([gone, gone]);
    await f.share(f.sales, false);
    const refused = { status: 'no_access', source: 'Gross sales' };
    for (const key of ['["2025-10-01"]', '["2025-11-01"]']) {
        expect(await ask('bob', key)).toMatchObject([{ value: { answer: refused } }, { value: refused }]);
    }
});

it('says nothing of a group one of its reads has no rows of, as the block does, and never counts it as 0', async () => {
    const f = await world([
        row('n1', 'charge', 100, '2025-11-03'),
        row('s1', 'charge', 100, '2024-11-03', { region: 'south' }),
        row('w1', 'charge', 100, '2025-11-04', { region: 'west', is_test: true }),
    ]);
    const counted = (metric: string, op: 'count' | 'count_distinct', value: unknown, more: Json = {}) =>
        flowMetric(f.sales, metric, {
            basis: undefined,
            measures: [op === 'count' ? { name: 'n', op } : { name: 'n', op, field: 'id' }] as never,
            value: value as never,
            exclude: undefined,
            ...more,
        });
    const tests = [{ label: 'Test orders', when: { field: 'is_test', op: 'is', value: true } }];
    await published(f, counted('orders', 'count', 'n'));
    await published(f, counted('buyers', 'count_distinct', 'n'));
    const charges = [{ name: 'n', op: 'count' as const }];
    await published(f, counted('one_more', 'count', { add: ['n', 1] }, { measures: charges, exclude: tests }));
    const year = { window: NOVEMBER, groupBy: ['region'], compare: 'previous_year' };
    for (const metric of ['orders', 'buyers']) {
        const id = await f.make([metric], { metric, ...year });
        const south = (await byRow(f, id, metric)).find(({ key }) => key === '["south"]')!;
        expect(south.figure).toMatchObject({ value: null, empty: 'no_rows', reads: [{ value: null }] });
        expect(south.listed.rows).toEqual([]);
    }
    const both = await f.make(['one_more', 'orders'], {
        metrics: ['one_more', 'orders'],
        ...{ window: NOVEMBER, groupBy: ['region'] },
    });
    const west = (await byRow(f, both, 'one_more')).find(({ key }) => key === '["west"]')!;
    expect(west.figure).toMatchObject({ value: 0, reads: [{ leftOut: [{ rows: 1 }] }] });
});

/** The statements behind a figure, run as someone would who copied them: the figure is among what each gives. */
async function copied(f: Awaited<ReturnType<typeof world>>, id: string, metric: string, more: Json = {}) {
    const { answer } = await f.dashboards.explainQuery('alice', id, { block: 'b', metric, ...more } as never);
    expect(answer).toMatchObject({ status: 'ok', engine: 'sqlite' });
    const { steps } = answer as ExplainedQuery;
    const sql = steps.map((step) => step.sql).join('\n');
    const alice = { kind: 'user' as const, userId: 'alice' };
    const { rows: got } = await f.data.query(alice, f.sales, sql, []);
    // The same in a database of its own that holds the table and nothing of Socio's.
    const { columns, rows } = await f.data.query(alice, f.sales, 'SELECT * FROM payments', []);
    const plain = new DatabaseSync(':memory:');
    plain.exec(`CREATE TABLE payments (${columns.map((name) => `"${name}"`).join(', ')})`);
    const insert = plain.prepare(`INSERT INTO payments VALUES (${columns.map(() => '?').join(', ')})`);
    rows.forEach((cells) => insert.run(...(cells as SQLInputValue[])));
    expect(
        plain
            .prepare(sql)
            .all()
            .map((one) => Object.values(one)),
    ).toEqual(got);
    plain.close();
    return { steps, sql, values: got.flat() };
}

it('gives the statement that worked a figure out, which gives the same figure when it is run as copied', async () => {
    const f = await world([...ROWS, row('p6', 'charge', 700, '2025-11-05', { region: "Ada's '?1' \"b\"" })]);
    await published(f, f.net);
    const query = { metric: 'net_sales', window: NOVEMBER, bucket: 'month', groupBy: ['region'] };
    const id = await f.make(['net_sales'], query);
    const { steps, sql, values } = await copied(f, id, 'net_sales');
    expect(values).toContain((await f.figure(id, 'net_sales')).value);
    expect(steps.map(({ step }) => step)).toEqual(['read', 'convert', 'keep', 'group', 'add_up', 'measure', 'result']);
    // Its values are in it, and nothing stands for them.
    expect(sql).toContain("counted_on >= '2025-11-01'");
    expect(sql).not.toMatch(/\bc_(?:t|rows)\b/);
    expect(sql).not.toMatch(/\?\d|\$\d/);
    for (const { key, figure } of await byRow(f, id, 'net_sales')) {
        const own = await copied(f, id, 'net_sales', { row: key });
        expect(own.values, key).toContain(figure.value);
    }
    // One statement for each part of a ratio.
    await published(f, flowMetric(f.sales));
    await published(f, refundsMetric(f.sales));
    await make(f, ratioMetric());
    await publishMetric(f, 'refund_rate', 1, 1);
    const rate = await f.make(['refund_rate'], { metric: 'refund_rate', window: NOVEMBER });
    expect((await copied(f, rate, 'refund_rate')).values).toContain(25_000);
    expect((await copied(f, rate, 'refund_rate', { read: 1 })).values).toContain(150_750);
    const none = { block: 'b', metric: 'net_sales', read: 1 as const };
    await expect(f.dashboards.explainQuery('alice', id, none)).rejects.toMatchObject({ status: 400 });
});

it('gives no statement to who can’t read its data, before or by the time it is read', async () => {
    const f = await world();
    await published(f, f.net);
    const id = await f.make(['net_sales'], { metric: 'net_sales', window: NOVEMBER });
    const ask = async () => (await f.dashboards.explainQuery('bob', id, { block: 'b', metric: 'net_sales' })).answer;
    expect(await ask()).toMatchObject({ status: 'ok' });
    const run = f.specs.run;
    vi.spyOn(f.specs, 'run').mockImplementation(async (...asked) => {
        const answer = await run(...asked);
        await f.share(f.sales, false);
        return answer;
    });
    const refused = { status: 'no_access', source: 'Net sales' };
    expect(await ask()).toEqual(refused);
    vi.mocked(f.specs.run).mockClear();
    expect(await ask()).toEqual(refused);
    expect(f.specs.run).not.toHaveBeenCalled();
});

it('says the same of any row to who can’t read the figure’s data, there or not, and names nothing of it', async () => {
    const f = await world();
    await published(f, flowMetric(f.ledger, 'gross_sales'));
    const id = await f.make(['gross_sales'], { metric: 'gross_sales', window: NOVEMBER, groupBy: ['region'] });
    for (const row of ['["West"]', '["Nowhere"]', '[null]']) {
        const asked = { block: 'b', metric: 'gross_sales', row };
        const told = [
            await f.dashboards.explain('bob', id, asked),
            await f.dashboards.explainRows('bob', id, asked),
            await f.dashboards.explainQuery('bob', id, asked),
        ];
        for (const { answer } of told) {
            expect(answer).toEqual({ status: 'no_access', source: 'Gross sales' });
        }
        expect(JSON.stringify(told)).not.toMatch(/payments|region|West|Nowhere|USD|amount/);
    }
});

it('says since which day the dashboard uses a version, once it has used another', async () => {
    const f = await world();
    await published(f, flowMetric(f.sales, 'gross_sales'));
    await published(f, flowMetric(f.sales, 'all_sales', { exclude: undefined }));
    const { revision } = (await f.repo.get('gross_sales'))!;
    const south = { label: 'The south', when: { field: 'region', op: 'is', value: 'south' } };
    const next = flowMetric(f.sales, 'gross_sales', { exclude: [south] });
    await f.service.save('alice', 'gross_sales', { version: 1, baseRevision: revision, definition: next });
    await publishMetric(f, 'gross_sales', 2, (await f.repo.get('gross_sales'))!.revision);
    const id = await f.make(['gross_sales', 'all_sales'], { metrics: ['gross_sales', 'all_sales'], window: NOVEMBER });
    const since = async (who = 'alice', metric = 'gross_sales') =>
        (await f.dashboards.explain(who, id, { block: 'b', metric })).metric!.since;
    const savedOn = (version: number, day: string) =>
        f.db
            .prepare('UPDATE dashboard_versions SET savedAt = ? WHERE dashboardId = ? AND version = ?')
            .run(Date.parse(`${day}T23:30:00Z`), id, version);
    const save = async (version: number, day: string, metrics: Json, blocks?: Json) => {
        const { answer } = await f.dashboards.read('alice', id);
        const { definition } = answer.dashboard as { definition: Json };
        await f.dashboards.update('alice', id, {
            baseVersion: version - 1,
            definition: { ...definition, metrics, ...(blocks ? { blocks } : {}) },
        } as never);
        savedOn(version, day);
    };
    savedOn(1, '2025-12-01');
    // It never used another.
    expect(await since()).toBeUndefined();
    const [one, two] = [{ version: 1 }, { version: 2 }];
    await save(2, '2025-12-10', { gross_sales: two, all_sales: one });
    // A save that leaves the version as it is changes no day.
    await save(
        3,
        '2025-12-20',
        { gross_sales: two, all_sales: one },
        {
            b: {
                ...{
                    type: 'tiles',
                    title: 'Other',
                    query: { metrics: ['gross_sales', 'all_sales'], window: NOVEMBER },
                },
                tiles: [{ measure: 'gross_sales' }],
            },
        },
    );
    expect(await since()).toBe('2025-12-10');
    expect(await since('alice', 'all_sales')).toBeUndefined();
    // Moved away while it is worked out: still of the version it was asked of.
    const used = f.service.used.bind(f.service);
    let saves = 0;
    vi.spyOn(f.service, 'used').mockImplementation(async (...asked) => {
        const found = await used(...asked);
        if (!saves++) {
            const { answer } = await f.dashboards.read('alice', id);
            const { definition } = answer.dashboard as { definition: Json };
            const metrics = { gross_sales: one, all_sales: one };
            await f.dashboards.update('alice', id, { baseVersion: 3, definition: { ...definition, metrics } } as never);
        }
        return found;
    });
    const { version, metric } = await f.dashboards.explain('alice', id, { block: 'b', metric: 'gross_sales' });
    expect([version, metric!.version, metric!.since, saves > 0]).toEqual([3, 2, '2025-12-10', true]);
    vi.mocked(f.service.used).mockRestore();
    f.db
        .prepare(
            'UPDATE dashboards SET version = 3, definition = (SELECT definition FROM dashboard_versions WHERE dashboardId = ?1 AND version = 3) WHERE id = ?1',
        )
        .run(id);
    f.db.prepare('DELETE FROM dashboard_versions WHERE dashboardId = ? AND version = 4').run(id);
    // Back again, and by the days of the dashboard's own zone.
    await save(4, '2025-12-24', { gross_sales: one, all_sales: one });
    expect(await since()).toBe('2025-12-24');
    f.db
        .prepare("UPDATE dashboards SET definition = json_set(definition, '$.timeZone', 'Asia/Tokyo') WHERE id = ?")
        .run(id);
    expect(await since()).toBe('2025-12-25');
    // The version is no secret, so to who can't read the data either.
    await f.share(f.sales, false);
    expect(await since('bob')).toBe('2025-12-25');
});

/** A payment of some cents a few days ago: a metric by itself is over the last 90 days. */
const lately = (id: string, kind: string, amount: number, more: Json = {}) =>
    row(id, kind, amount, new Date(Date.now() - 3 * 86_400_000).toISOString().slice(0, 10), more);
async function alone() {
    const f = await world([
        lately('p1', 'charge', 100_000),
        lately('p2', 'charge', 50_000, { region: 'south' }),
        lately('p3', 'refund', 25_000),
        lately('p4', 'charge', 300, { is_test: true }),
        ...ROWS.map((one) => ({ ...one, id: `old ${one.id}` })),
    ]);
    const how = (metric: string, version: number, who = 'alice', more: Json = {}) =>
        f.dashboards.explain(who, { metric, version }, { block: 'figure', metric, ...more });
    const revisionOf = async (metric: string) => (await f.repo.get(metric))!.revision;
    return { ...f, how, revisionOf };
}
const ABSENT = { status: 404, code: 'metrics.not_found' };

it('explains a metric by itself: the figure on its own page, its rows and its query', async () => {
    const f = await alone();
    await published(f, f.net);
    const range = { last_n: { count: 90, unit: 'day' } } as const;
    const shown = await f.service.query('alice', 'net_sales', { version: 1, range });
    const { answer, metric, version } = await f.how('net_sales', 1, 'alice', { at: shown.at });
    expect(shown.value).toBe(125_000);
    expect(answer).toMatchObject({
        status: 'ok',
        value: shown.value,
        range: { ...shown.range, partial: true, rolling: true },
    });
    expect((answer as ExplainedFigure).reads[0]).toMatchObject({
        measures: [
            { name: 'charges', value: 150_000, rows: 2 },
            { name: 'refunded', value: 25_000, rows: 1 },
        ],
        leftOut: [{ label: 'Test orders', rows: 1, value: 300 }],
    });
    // Its owner is told which save it is of; nobody else, as drafts are counted in that.
    expect(version).toBe(await f.revisionOf('net_sales'));
    expect(metric).toMatchObject({ version: 1, label: 'Net sales' });
    const body = { block: 'figure', metric: 'net_sales' };
    const pin = { metric: 'net_sales', version: 1 };
    const listed = (await f.dashboards.explainRows('alice', pin, body)).answer as ExplainedRows;
    expect(listed.total).toEqual({ rows: 3, counted: 3 });
    const { answer: query } = await f.dashboards.explainQuery('alice', pin, body);
    expect((query as ExplainedQuery).steps.length).toBeGreaterThan(1);
    // Nothing of it is saved.
    expect(f.db.prepare('SELECT count(*) AS n FROM dashboards').get()).toEqual({ n: 0 });
});

it('explains a draft by itself to its owner alone, and as it was saved last', async () => {
    const f = await alone();
    await f.share(f.sales);
    await published(f, f.net);
    const save = async (exclude: unknown[]) => {
        const { versions, revision: baseRevision } = (await f.repo.get('net_sales'))!;
        const definition = { ...f.net, exclude };
        await f.service.save('alice', 'net_sales', { version: versions[0]!.version, baseRevision, definition });
        return f.revisionOf('net_sales');
    };
    const south = { label: 'The south', when: { field: 'region', op: 'is', value: 'south' } };
    const first = await save([]);
    expect(await f.how('net_sales', 2)).toMatchObject({ version: first, answer: { value: 125_300 } });
    const second = await save([south]);
    expect(second).toBeGreaterThan(first);
    expect(await f.how('net_sales', 2)).toMatchObject({ version: second, answer: { value: 75_300 } });
    // Bob reads the same data: the published version, without a sign of the draft.
    expect(await f.how('net_sales', 1, 'bob')).toMatchObject({ version: 1, answer: { value: 125_000 } });
    await expect(f.how('net_sales', 2, 'bob')).rejects.toMatchObject(ABSENT);
    await expect(f.how('net_sales', 3)).rejects.toMatchObject(ABSENT);
    // Nobody who doesn't read its data, nor who has no metrics.
    await f.share(f.sales, false);
    await expect(f.how('net_sales', 1, 'bob')).rejects.toMatchObject(ABSENT);
    f.flag.on = false;
    await expect(f.how('net_sales', 1)).rejects.toMatchObject(ABSENT);
});

it('explains an archived one, a ratio never published and a level by themselves too', async () => {
    const f = await alone();
    await published(f, flowMetric(f.sales));
    await make(f, refundsMetric(f.sales));
    await make(f, ratioMetric());
    expect((await f.how('refund_rate', 1)).answer).toMatchObject({
        ...{ status: 'ok', value: 25_000 / 150_000 },
        reads: [{ metric: 'refunds' }, { metric: 'gross_sales' }],
    });
    await f.service.archive('alice', 'gross_sales', { baseRevision: await f.revisionOf('gross_sales') });
    expect((await f.how('gross_sales', 1)).answer).toMatchObject({ status: 'ok', value: 150_000 });
    const { time: _, ...level } = flowMetric(f.sales, 'open_amount', { kind: 'balance' }) as Json;
    await make(f, level);
    const { answer } = await f.how('open_amount', 1);
    expect(answer).toMatchObject({ status: 'ok', range: null, asOf: expect.any(String) });
    // Its past dates aren't asked for: the whole table, as it is now.
    expect((answer as ExplainedFigure).value).toBe(150_000 + 100_000 + 50_050 + 900);
});

/** Alice's `net_sales` published, with a draft of version 2 that leaves nothing out. */
async function drafting() {
    const f = await alone();
    await published(f, f.net);
    const save = async (exclude: unknown[]) => {
        const { versions, revision: baseRevision } = (await f.repo.get('net_sales'))!;
        const definition = { ...f.net, exclude };
        await f.service.save('alice', 'net_sales', { version: versions[0]!.version, baseRevision, definition });
    };
    await save([]);
    return { ...f, save };
}

it('explains one save of a draft, whichever it is, when another comes while it is read', async () => {
    const f = await alone();
    const { time: _, ...level } = { ...f.net, kind: 'balance', exclude: [] } as Json;
    await make(f, level);
    const before = await f.revisionOf('net_sales');
    const used = f.service.used.bind(f.service);
    let saved = false;
    const spy = vi.spyOn(f.service, 'used').mockImplementation(async (...asked) => {
        const found = await used(...asked);
        if (!saved) {
            saved = true;
            // A level counts the whole table; a flow the last 90 days of it.
            await f.service.save('alice', 'net_sales', { version: 1, baseRevision: before, definition: f.net });
        }
        return found;
    });
    const first = await f.how('net_sales', 1);
    const now = await f.how('net_sales', 1);
    spy.mockRestore();
    // Looked at once more after its reads, it was another: so it is read again, all of it of that one.
    expect(first).toMatchObject({ version: await f.revisionOf('net_sales'), answer: { value: 125_000 } });
    expect(first.version).toBeGreaterThan(before);
    expect(now).toMatchObject({ version: first.version, answer: { value: 125_000 } });
});

it('explains a draft in the unit it would be published in, as its comparison shows it', async () => {
    const f = await drafting();
    await f.declare(f.sales, 'amount_cents', { kind: 'currency', settings: { currency: 'USD', minorUnits: false } }, 1);
    const { comparison } = await f.service.compareDraft('alice', 'net_sales');
    expect(comparison!.problems).toEqual([]);
    const { answer, metric } = await f.how('net_sales', 2);
    expect(answer).toMatchObject({ status: 'ok', value: 125_300 });
    expect(metric!.unit).toEqual(comparison!.draft.unit);
    expect(metric!.unit).toMatchObject({ currency: 'USD', minorUnits: false });
    // What is published was confirmed in the other one.
    expect((await f.how('net_sales', 1)).answer).toMatchObject({ status: 'error', code: 'dashboards.figure_changed' });
});

it('explains a draft ratio in its parts’ units: a draft part’s now, a published one’s only as confirmed', async () => {
    const f = await alone();
    await make(f, flowMetric(f.sales));
    await make(f, refundsMetric(f.sales));
    await make(f, ratioMetric());
    await f.declare(f.sales, 'amount_cents', { kind: 'currency', settings: { currency: 'USD', minorUnits: false } }, 1);
    const { comparison } = await f.service.compareDraft('alice', 'refund_rate');
    const { answer } = await f.how('refund_rate', 1);
    expect(answer).toMatchObject({ status: 'ok', value: (comparison!.draft.figure as { value: number }).value });
    expect((answer as ExplainedFigure).reads.map(({ unit }) => unit)).toEqual([
        expect.objectContaining({ minorUnits: false }),
        expect.objectContaining({ minorUnits: false }),
    ]);
});

it('says that there is no such metric to who loses its data while it is read', async () => {
    const f = await alone();
    await f.share(f.sales);
    await published(f, f.net);
    const query = f.dashboards['runs'].query.bind(f.dashboards['runs']);
    vi.spyOn(f.dashboards['runs'], 'query').mockImplementation(async (...asked) => {
        const answer = await query(...asked);
        await f.share(f.sales, false);
        return answer;
    });
    await expect(f.how('net_sales', 1, 'bob')).rejects.toMatchObject(ABSENT);
});

it('gives no rows or query of a draft whose parts are in other units by then', async () => {
    const f = await alone();
    await make(f, flowMetric(f.sales));
    await make(f, refundsMetric(f.sales));
    await make(f, ratioMetric());
    const { units } = await f.how('refund_rate', 1);
    let version = 1;
    const to = (currency: string) =>
        f.declare(f.sales, 'amount_cents', { kind: 'currency', settings: { currency, minorUnits: true } }, version++);
    const query = f.dashboards['runs'].query.bind(f.dashboards['runs']);
    const spy = vi.spyOn(f.dashboards['runs'], 'query').mockImplementation(async (...asked) => {
        const answer = await query(...asked);
        if (version === 1) {
            await to('EUR');
        }
        return answer;
    });
    const CHANGED = { status: 'error', code: 'dashboards.figure_changed' };
    // Still a percentage: only its parts say that it isn't what was read. So it is read once more.
    const during = await f.how('refund_rate', 1);
    expect(during.metric!.unit).toEqual({ unit: 'percent' });
    expect((during.answer as ExplainedFigure).reads[0]!.unit).toMatchObject({ currency: 'EUR' });
    spy.mockRestore();
    const pin = { metric: 'refund_rate', version: 1 };
    const body = { block: 'figure', metric: 'refund_rate', units };
    expect((await f.dashboards.explainRows('alice', pin, body)).answer).toEqual(CHANGED);
    expect((await f.dashboards.explainQuery('alice', pin, body)).answer).toEqual(CHANGED);
    // Asked about as it is by now, there are both.
    const now = await f.how('refund_rate', 1);
    expect((now.answer as ExplainedFigure).reads[0]!.unit).toMatchObject({ currency: 'EUR' });
    const again = { ...body, units: now.units };
    expect((await f.dashboards.explainRows('alice', pin, again)).answer.status).toBe('ok');
    expect((await f.dashboards.explainQuery('alice', pin, again)).answer.status).toBe('ok');
});

it('looks over each metric with its figure, both of one save, also when it or a part is saved meanwhile', async () => {
    const f = await alone();
    await make(f, flowMetric(f.sales));
    await make(f, refundsMetric(f.sales));
    await make(f, ratioMetric());
    const names = ['refund_rate', 'gross_sales'];
    const { dashboard } = await f.dashboards.create('alice', {
        definition: {
            ...{ schema: 1, title: 'Acme', sources: {}, layout: { rows: [{ blocks: names }] } },
            metrics: Object.fromEntries(names.map((name) => [name, { version: 1 }])),
            blocks: Object.fromEntries(
                names.map((name) => [
                    name,
                    {
                        ...{ type: 'tiles', title: name, tiles: [{ measure: name }] },
                        query: { metric: name, window: 'this_month' },
                    },
                ]),
            ),
        },
    } as never);
    const review = async () => {
        const { metrics } = await f.dashboards.review('alice', dashboard.id);
        return Object.fromEntries(metrics!.map((one) => [one.metric, one]));
    };
    // What its own page explains, whatever dates the block has.
    const first = await review();
    for (const name of names) {
        const { answer } = await f.how(name, 1);
        const { value, range } = answer as ExplainedFigure;
        expect(first[name]!.figure).toMatchObject({ value: Number(value), range });
    }
    const query = f.dashboards['runs'].query.bind(f.dashboards['runs']);
    for (const name of ['refunds', 'gross_sales']) {
        const { revision, version } = (await f.service.read('alice', name)).metric;
        const { definition } = (await f.repo.get(name))!.versions[0]!;
        let saved = false;
        const spy = vi.spyOn(f.dashboards['runs'], 'query').mockImplementation(async (...asked) => {
            const answer = await query(...asked);
            if (!saved) {
                saved = true;
                const south = [{ label: 'South', when: { field: 'region', op: 'is', value: 'south' } }];
                const now = { ...(definition as Json), meaning: `Without the south: ${name}.`, exclude: south };
                await f.service.save('alice', name, { version, baseRevision: revision!, definition: now });
            }
            return answer;
        });
        const during = await review();
        spy.mockRestore();
        // All of it is of the save that came meanwhile: the part's words, and the ratio's figure.
        const part = during.refund_rate!.parts!.find(({ metric }) => metric === name)!;
        expect(part.meaning).toContain('Without the south');
        const { answer } = await f.how('refund_rate', 1);
        expect(during.refund_rate!.figure).toMatchObject({ value: Number((answer as ExplainedFigure).value) });
    }
});

it('shows a figure only if the definition didn’t change while it was read: a metric’s own, and a dashboard’s', async () => {
    const f = await drafting();
    const { dashboard } = await f.dashboards.create('alice', {
        definition: {
            ...{ schema: 1, title: 'Acme', sources: {}, metrics: { net_sales: { version: 2 } } },
            layout: { rows: [{ blocks: ['b'] }] },
            blocks: {
                b: {
                    ...{ type: 'tiles', title: 'B', tiles: [{ measure: 'net_sales' }] },
                    query: { metric: 'net_sales', window: { last_n: { count: 90, unit: 'day' } } },
                },
            },
        },
    } as never);
    const south = (label: string) => [{ label, when: { field: 'region', op: 'is', value: 'south' } }];
    /** How many of the next reads the draft is saved again in. */
    let saves = 0;
    let n = 0;
    for (const name of ['query', 'rowsBehind'] as const) {
        const runs = f.dashboards['runs'];
        const read = runs[name].bind(runs) as (...asked: unknown[]) => Promise<unknown>;
        vi.spyOn(runs, name).mockImplementation((async (...asked: unknown[]) => {
            const answer = await read(...asked);
            if (saves > 0) {
                saves -= 1;
                await f.save(south(`South ${++n}`));
            }
            return answer;
        }) as never);
    }
    const FAILED = { status: 'error', code: 'dashboards.query_failed' };
    const pin = { metric: 'net_sales', version: 2 };
    for (const [on, block] of [[pin, 'figure'] as const, [dashboard.id, 'b'] as const]) {
        const body = { block, metric: 'net_sales' };
        await f.save([]);
        // Once: it is read again by itself, and the figure is of what it says.
        saves = 1;
        const once = await f.dashboards.explain('alice', on, body);
        expect(once.answer).toMatchObject({ status: 'ok', value: 75_300 });
        expect((once.answer as ExplainedFigure).reads[0]!.definition.exclude).toEqual(south(`South ${n}`));
        // Each time: no figure, no rows and no query.
        saves = Infinity;
        expect((await f.dashboards.explain('alice', on, body)).answer).toEqual(FAILED);
        expect((await f.dashboards.explainRows('alice', on, body)).answer).toEqual(FAILED);
        expect((await f.dashboards.explainQuery('alice', on, body)).answer).toEqual(FAILED);
        saves = 0;
    }
});
