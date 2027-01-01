/**
 * Dashboards that name metrics, run as people get them: the web's route, a
 * socio's tool and a connected agent's. The figures are worked out by hand
 * from the rows below, and are the ones `try` and `query_metric` give.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Context } from 'effect';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { DataError } from '@socio/foundation/dataspace/data-error';
import { RateLimits } from '@socio/foundation/http/rate-limits';
import type { DotTurn } from '@socio/foundation/turns/turn';
import type { DashboardDetailResponse, DashboardResponse, DashboardRunResponse } from '@socio/shared/dashboards/api';
import type { DashboardExplainResponse } from '@socio/shared/dashboards/explain';
import type { SpecResult } from '@socio/shared/dataset-query/result';
import type { MetricTry } from '@socio/shared/metrics/api';

import { agentMcpServer } from '../src/server/agents/mcp-tools.js';
import { DEFAULT_MOCK_USERS } from '../src/server/auth/config.js';
import { MockAuthProvider } from '../src/server/auth/mock.js';
import { LegacyModuleContext } from '../src/server/composition/base.js';
import { dashboardDataReads, dashboardsModule } from '../src/server/dashboards/module.js';
import { Dashboards } from '../src/server/dashboards/service.js';
import { SpecRunner } from '../src/server/dataspace/query-spec/run.js';
import { Flags } from '../src/server/flags/contract.js';
import { metricAgentTools } from '../src/server/metrics/module.js';

import { boardOf } from './helpers/board.js';
import { namesOnlyInTotals } from './helpers/missing-names.js';
import { makeTestRuntime } from './helpers/test-runtime.js';
import { hasFigure } from './support/figures.js';

type Json = Record<string, unknown>;
const SECRET = 'secret-0123456789abcdef-metric-runs';
const row = ([id, day, region, amount, customer = null, is_test = false]: unknown[]) => ({
    id,
    day: `${String(day)}T12:00:00Z`,
    region,
    amount,
    customer,
    is_test,
});
/** Cents. North has no refunds, South one and no sales, and one refund has no region. */
const PAYMENTS = [
    ['p1', '2025-11-02', 'West', 1000, 'c1'],
    ['p2', '2025-11-02', 'East', 500, 'c2'],
    ['p3', '2025-11-03', 'West', 600, 'c1'],
    ['p4', '2025-11-04', 'North', 300, 'c3'],
    ['p5', '2025-11-04', 'North', 9999, 'c9', true],
    ['p6', '2025-10-04', 'East', 70, 'c2'],
    ['a1', '2025-04-02', 'West', 100, 'c1'],
    ['a2', '2025-05-02', 'West', null, 'c1'],
    ['a3', '2025-06-02', 'West', 0, 'c1'],
    ['a4', '2025-07-02', 'West', 100, 'c1'],
    ['a5', '2025-08-02', 'West', 100, 'c1'],
    ['a6', '2025-12-02', 'West', null, 'c1'],
    ...[
        ['charge', 2, 100],
        ['refund', 2, 20],
        ['charge', 3, 100],
        ['refund', 4, 20],
        ['charge', 5, 100],
        ['refund', 5, null],
        ['charge', 6, null],
        ['refund', 6, 20],
        ['charge', 7, 100],
        ['refund', 7, 0],
        ['charge', 9, 100],
        ['refund', 9, 20],
        ['refund', 9, null],
    ].map(([kind, month, amount], i) => [`n${i}`, `2024-0${month}-02`, 'West', amount, kind]),
    // Text in a column of amounts, which a sum doesn't read.
    // Five places with long names, and no amount in any.
    ...['a', 'b', 'c', 'd', 'e'].map((name, i) => [`l${i}`, '2023-03-02', name.repeat(480), null]),
    ...[100, ' ', 'unknown'].map((amount, i) => [`t${i}`, '2024-12-02', 'West', amount]),
].map(row);
const REFUNDS = [
    ['r1', '2025-11-03', 'West', 200],
    ['r2', '2025-11-04', 'South', 50],
    ['r3', '2025-11-06', null, 10],
    ['b2', '2025-05-02', 'West', 50],
    ['b3', '2025-06-02', 'West', 50],
    ['b4', '2025-07-02', 'West', 0],
    ['b5', '2025-08-02', 'West', null],
].map(row);
const NOVEMBER = { between: ['2025-11-01', '2025-11-30'] };

async function makeWorld() {
    const dir = mkdtempSync(join(tmpdir(), 'metric-runs-'));
    const { app, workspace, platform, edge, dispose } = await makeTestRuntime({
        config: {
            sessionSecret: SECRET,
            data: { userDataDir: dir },
            deploymentKind: 'internal',
            featureFlags: { dashboards: true, metrics: true },
        },
        app: {
            config: { mode: 'live', baseUrl: '' },
            auth: { provider: new MockAuthProvider(DEFAULT_MOCK_USERS, SECRET), secureCookies: false },
        },
    });
    DEFAULT_MOCK_USERS.forEach((user) => workspace.recordUser(user));
    const { data } = platform;
    const dot = workspace.dots()[0]!;
    const asSocio = { kind: 'dot' as const, userId: 'alice', dotId: dot.id };
    const dataset = async (name: string, table: string, rows: Json[]) => {
        const { id } = data.createDataset('alice', { name });
        data.setGrant('alice', { dotId: dot.id, datasetId: id, access: 'write' });
        const columns = [
            { name: 'id', type: 'TEXT' as const, primaryKey: true },
            { name: 'day', type: 'DATETIME' as const },
            { name: 'region', type: 'TEXT' as const },
            { name: 'amount', type: 'INTEGER' as const },
            { name: 'customer', type: 'TEXT' as const },
            { name: 'is_test', type: 'BOOLEAN' as const },
        ];
        await data.write(asSocio, id, { op: 'create_table', input: { table, columns } });
        await data.write(asSocio, id, { op: 'insert', table, rows });
        const settings = { currency: 'USD', minorUnits: true };
        await data.saveFieldSetting('alice', id, table, 'amount', {
            schema: 1,
            kind: 'currency',
            settings,
            baseVersion: 0,
        });
        return id;
    };
    const payments = await dataset('Acme sales', 'payments', PAYMENTS);
    const refunds = await dataset('Acme refunds', 'refunds', REFUNDS);
    // Bob is in the Space the payments are shared with, and not with the refunds.
    await data.updateDataset('alice', payments, { sharedSpaceId: dot.spaceId! });

    const as = async (userId: string) => {
        const login = await app.request('/api/auth/mock/login', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ userId }),
        });
        const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
        return async <T>(path: string, body?: unknown, refused?: number): Promise<T> => {
            const answer = await app.request(`/api${path}`, {
                method: body === undefined ? 'GET' : 'POST',
                headers: { cookie, 'Content-Type': 'application/json' },
                ...(body === undefined ? {} : { body: JSON.stringify(body) }),
            });
            const text = await answer.text();
            expect(refused ?? answer.ok, `${answer.status} ${text.slice(0, 400)}`).toBe(refused ? answer.status : true);
            return JSON.parse(text) as T;
        };
    };
    const [alice, bob] = [await as('alice'), await as('bob')];

    const flow = (metric: string, source: Json, more: Json = {}) => ({
        schema: 1,
        metric,
        label: `The ${metric}`,
        meaning: 'For a test.',
        kind: 'flow',
        basis: 'collected',
        source,
        time: { field: 'day' },
        measures: [{ name: 'total', op: 'sum', field: 'amount' }],
        value: 'total',
        exclude: [{ label: 'Test orders', when: { field: 'is_test', op: 'is', value: true } }],
        dimensions: ['region'],
        ...more,
    });
    const paid = { dataset: payments, table: 'payments' };
    const definitions: Record<string, Json> = {
        sales: flow('sales', paid),
        refunds: flow('refunds', { dataset: refunds, table: 'refunds' }),
        buyers: flow('buyers', paid, {
            kind: 'distinct',
            basis: undefined,
            measures: [{ name: 'people', op: 'count_distinct', field: 'customer' }],
            value: 'people',
        }),
        // Its two parts are told apart by a column of the same table.
        net: flow('net', paid, {
            measures: ['charge', 'refund'].map((kind) => ({
                name: `${kind}s`,
                op: 'sum',
                field: 'amount',
                where: { field: 'customer', op: 'is', value: kind },
            })),
            value: { sub: ['charges', 'refunds'] },
        }),
        refund_rate: {
            schema: 1,
            metric: 'refund_rate',
            label: 'Refund rate',
            meaning: 'Refunds over sales.',
            kind: 'ratio',
            numerator: { metric: 'refunds', version: 1 },
            denominator: { metric: 'sales', version: 1 },
        },
    };
    for (const [name, definition] of Object.entries(definitions)) {
        await alice('/metrics', { definition });
        await alice(`/metrics/${name}/publish`, { version: 1, baseRevision: 1 });
    }
    /** A dashboard of Alice's; its blocks name metrics at version 1. */
    const make = async (blocks: Json, sources: Json = {}) => {
        const names = new Set<string>();
        const queries = (Object.values(blocks) as Array<{ query: Json; detail?: { query: Json } }>).flatMap(
            ({ query, detail }) => [query, ...(detail ? [detail.query] : [])],
        );
        for (const query of queries) {
            for (const name of (query.metrics as string[] | undefined) ?? [query.metric as string | undefined]) {
                if (name) {
                    names.add(name);
                }
            }
        }
        const definition = {
            schema: 1,
            title: 'Acme',
            sources,
            metrics: Object.fromEntries([...names].map((name) => [name, { version: 1 }])),
            layout: { rows: Object.keys(blocks).map((name) => ({ blocks: [name] })) },
            blocks,
        };
        return (await alice<DashboardResponse>('/dashboards', { definition })).dashboard.id;
    };

    const context = Context.get(edge.services, LegacyModuleContext);
    const turn = {
        dot,
        userId: 'alice',
        threadId: 't1',
        channel: false,
        purpose: 'chat',
        check: () => {},
        signal: new AbortController().signal,
        toolNames: () => [],
    } as unknown as DotTurn;
    // oxlint-disable-next-line typescript/no-explicit-any -- a tool's JSON answer, read field by field
    type Answer = Record<string, any>;
    const socio = async (name: string, input: Json) => {
        const tools = dashboardsModule.dotTools!(context, turn) as unknown as Array<{
            name: string;
            execute: (input: Json) => Promise<Answer>;
        }>;
        return tools.find((tool) => tool.name === name)!.execute(input);
    };
    const person = workspace.users().find((user) => user.id === 'alice')!;
    const server = agentMcpServer({
        workspace,
        board: boardOf(workspace),
        actor: {
            grantId: 'g1',
            clientId: 'https://agent.example/client.json',
            clientName: 'Agent',
            clientDomain: 'agent.example',
            label: 'Reader',
            userId: person.id,
            scopes: ['data:read'],
        },
        person,
        origin: 'https://brain.example',
        data: dashboardDataReads(context),
        metrics: metricAgentTools(context),
    });
    const [near, far] = InMemoryTransport.createLinkedPair();
    await server.connect(far);
    const client = new Client({ name: 'test', version: '1' });
    await client.connect(near);
    const agent = async (name: string, input: Json) =>
        (await client.callTool({ name, arguments: input })).structuredContent as Answer;
    const close = async () => {
        await client.close();
        await dispose();
        rmSync(dir, { recursive: true, force: true });
    };
    /** Published, then shared to the Space, as Alice. */
    const goLive = async (id: string) => {
        const { dashboard } = await alice<DashboardResponse>(`/dashboards/${id}/publish`, {});
        await alice(`/dashboards/${id}/share`, { baseVersion: dashboard.version, spaceId: dot.spaceId! });
    };
    const metricsOff = () => {
        const flags = context.services.get(Flags);
        const enabled = flags.enabled.bind(flags);
        vi.spyOn(flags, 'enabled').mockImplementation((flag, userId) => flag !== 'metrics' && enabled(flag, userId));
    };
    return {
        alice,
        bob,
        socio,
        agent,
        make,
        goLive,
        metricsOff,
        definitions,
        data,
        asSocio,
        refunds,
        db: workspace.db,
        payments,
        close,
    };
}
let f: Awaited<ReturnType<typeof makeWorld>>;
beforeAll(async () => {
    f = await makeWorld();
});
afterAll(() => f?.close());
// More is asked here in a minute than one person may: the limits have tests of their own.
beforeEach(() => void vi.spyOn(RateLimits.prototype, 'take').mockReturnValue(true));
afterEach(() => vi.restoreAllMocks());

const tiles = (query: Json) => ({
    type: 'tiles',
    title: 'Tiles',
    query,
    tiles: ((query.metrics as string[] | undefined) ?? [query.metric as string]).map((measure) => ({ measure })),
});
const ALL = ['sales', 'refunds', 'refund_rate', 'buyers'];
const byRegion = {
    type: 'table',
    title: 'By region',
    query: { metrics: ALL, window: NOVEMBER, groupBy: ['region'] },
    label: { column: 'region', label: 'Region' },
    columns: ALL.map((column) => ({ column })),
};
const run = (as: typeof f.alice, id: string) => as<DashboardRunResponse>(`/dashboards/${id}/run`, {});
const resultOf = ({ blocks }: DashboardRunResponse, name: string) => {
    expect(blocks[name]).toMatchObject({ status: 'ok' });
    return namesOnlyInTotals((blocks[name] as { result: SpecResult }).result);
};

/** By hand: sales and refunds in cents, refunds over sales, and different customers. */
const REGIONS = [
    { region: 'East', sales: 500, refunds: 0, refund_rate: 0, buyers: 1 },
    { region: 'North', sales: 300, refunds: 0, refund_rate: 0, buyers: 1 },
    { region: 'South', sales: 0, refunds: 50, refund_rate: null, buyers: 0 },
    { region: 'West', sales: 1600, refunds: 200, refund_rate: 0.125, buyers: 1 },
    { region: null, sales: 0, refunds: 10, refund_rate: null, buyers: 0 },
];
const NOVEMBER_TOTALS = { sales: 2400, refunds: 260, refund_rate: 260 / 2400, buyers: 3 };

it('gives a person, their socio and their connected agent the same figures', async () => {
    const id = await f.make({ regions: byRegion });
    const result = resultOf(await run(f.alice, id), 'regions');
    expect(result.rows.map(({ values }) => values)).toEqual(REGIONS);
    expect(result.totals).toEqual(NOVEMBER_TOTALS);
    const unit = { kind: 'currency', currency: 'USD', minorUnits: true };
    expect(result.columns).toMatchObject([
        { name: 'region' },
        { name: 'sales', ...unit },
        { name: 'refunds', ...unit },
        { name: 'refund_rate', kind: 'percent' },
        { name: 'buyers', kind: 'number' },
    ]);
    for (const call of [f.socio, f.agent]) {
        const { blocks } = await call('preview_dashboard', { id });
        expect(blocks).toMatchObject([
            {
                name: 'regions',
                status: 'ok',
                sample: REGIONS,
                totals: NOVEMBER_TOTALS,
                // South and no region: refunds with no sales to divide them by.
                emptyInRows: { 2: { refund_rate: 'no_divisor' }, 4: { refund_rate: 'no_divisor' } },
            },
        ]);
    }
});

describe('a row opened to its detail', () => {
    const NINETY = { between: ['2025-10-01', '2025-11-30'] };
    const FIGURES = ['sales', 'refunds', 'refund_rate'];
    const table = (query: Json, detail: Json, label = 'region') => ({
        type: 'table',
        title: 'Table',
        query,
        label: { column: label, label: 'Row' },
        columns: [
            query.source
                ? { column: 'total', label: 'Total' }
                : { column: (query.metrics as string[] | undefined)?.[0] ?? (query.metric as string) },
        ],
        detail: { query: detail },
    });
    const open = async (id: string, row: unknown[], as = f.alice) =>
        (await as<DashboardDetailResponse>(`/dashboards/${id}/detail`, { block: 'b', row: JSON.stringify(row) }))
            .answer;
    const rowsOf = (answer: DashboardDetailResponse['answer']) => {
        expect(answer).toMatchObject({ status: 'ok' });
        return (answer as { result: SpecResult }).result.rows.map(({ values }) => values);
    };

    it('shows the same metrics of that row alone, which add up to it', async () => {
        const id = await f.make({
            b: table(
                { metrics: FIGURES, window: NOVEMBER, groupBy: ['region'] },
                { metrics: FIGURES, window: NOVEMBER, bucket: 'day' },
            ),
        });
        const answer = await open(id, ['West']);
        const days = rowsOf(answer).filter(({ sales, refunds }) => sales || refunds);
        expect(days).toEqual([
            { time: '2025-11-02', sales: 1000, refunds: 0, refund_rate: 0 },
            { time: '2025-11-03', sales: 600, refunds: 200, refund_rate: 200 / 600 },
        ]);
        // The table's own row: 1600, 200 and an eighth.
        expect((answer as { result: SpecResult }).result.totals).toEqual({
            sales: 1600,
            refunds: 200,
            refund_rate: 0.125,
        });
        // A row without a region is one of its own, and one that isn't there is said to be gone.
        expect(rowsOf(await open(id, [null])).filter(({ refunds }) => refunds)).toMatchObject([{ refunds: 10 }]);
        const gone = f.alice(`/dashboards/${id}/detail`, { block: 'b', row: '["Nowhere"]' }, 404);
        expect(await gone).toMatchObject({ code: 'dashboards.row_not_found' });
    });

    it('opens a month by each metric’s own dates, and compares it with the month before', async () => {
        const id = await f.make({
            b: table(
                { metrics: ['sales', 'refunds'], window: NINETY, bucket: 'month' },
                { metrics: ['sales', 'refunds'], window: NINETY, groupBy: ['region'] },
                'time',
            ),
        });
        expect(rowsOf(await open(id, ['2025-10-01']))).toEqual([{ region: 'East', sales: 70, refunds: 0 }]);
        // Three months beside the three before: November stands beside August, wherever the detail is read.
        const [quarter, august] = [
            { between: ['2025-09-01', '2025-11-30'] },
            { between: ['2025-08-01', '2025-08-31'] },
        ];
        const compared = { metric: 'sales', groupBy: ['region'], compare: 'previous' };
        const beside = await f.make({
            b: table({ metric: 'sales', window: quarter, bucket: 'month' }, { ...compared, window: quarter }, 'time'),
            august: { ...table({ metric: 'sales', window: august, groupBy: ['region'] }, {}), detail: undefined },
        });
        const opened = rowsOf(await open(beside, ['2025-11-01']));
        expect(opened).toEqual([
            { region: 'East', sales: 500, 'sales:previous': null },
            { region: 'North', sales: 300, 'sales:previous': null },
            { region: 'West', sales: 1600, 'sales:previous': 100 },
        ]);
        expect(resultOf(await run(f.alice, beside), 'august').rows.map(({ values }) => values)).toEqual([
            { region: 'West', sales: 100 },
        ]);
        // A month alone: the same as the block that asks for that month.
        const alone = { ...compared, window: NOVEMBER };
        const id2 = await f.make({
            b: table({ metric: 'sales', window: NOVEMBER, bucket: 'month' }, alone, 'time'),
            same: { ...table(alone, {}), detail: undefined },
        });
        const same = resultOf(await run(f.alice, id2), 'same');
        expect(rowsOf(await open(id2, ['2025-11-01']))).toEqual(same.rows.map(({ values }) => values));
    });

    describe('compares the days of a row', () => {
        const sales = { metric: 'sales', compare: 'previous' };
        const read = async (query: Json, detail: Json, row: unknown[], label = 'time') => {
            const paid = f.definitions.sales!.source as Json;
            const answer = await open(await f.make({ b: table(query, detail, label) }, { paid }), row);
            expect(answer).toMatchObject({ status: 'ok' });
            return (answer as { result: SpecResult }).result;
        };
        /** Payments counted, by whatever `more` says. */
        const plain = (more: Json) => ({ source: 'paid', measures: [{ name: 'total', op: 'count' }], ...more });

        it('with as many days before them, whichever months those are in', async () => {
            const window = { between: ['2025-11-10', '2025-11-20'] };
            const byMonth = plain({ time: { field: 'day', bucket: 'month' }, window: NOVEMBER });
            const { totals, windows } = await read(byMonth, { ...sales, window }, ['2025-11-01'], 'day');
            expect(totals).toEqual({ sales: null, 'sales:previous': 2400 });
            expect(windows).toMatchObject([{ from: '2025-10-30', to: '2025-11-09' }]);
        });

        it('with those the row itself is compared with, when the table says', async () => {
            const window = { between: ['2025-11-10', '2025-11-20'] };
            // Beside November the table draws the end of October, and the detail adds up to that.
            const { totals } = await read({ ...sales, window, bucket: 'month' }, { ...sales, window }, ['2025-11-01']);
            expect(totals).toEqual({ sales: null, 'sales:previous': null });
        });

        it.each([
            ['by month', { field: 'day', bucket: 'month' }, '2025-11-01', 2400],
            ['by day', { field: 'day' }, '2025-11-02', 1500],
        ])('when a table groups its rows %s by the metric’s own date', async (_, group, row, now) => {
            const window = { between: ['2025-08-31', '2025-11-30'] };
            const { totals } = await read(plain({ groupBy: [group] }), { ...sales, window }, [row], 'day');
            expect(totals).toEqual({ sales: now, 'sales:previous': 100 });
        });

        it('with none, when only a rule says which days they are', async () => {
            const rules = [{ label: 'Late', when: { field: 'day', op: 'on_or_after', value: '2025-11-01' } }];
            const late = plain({ segments: { name: 'part', rules, other: 'Early' }, groupBy: [{ segment: 'part' }] });
            const { totals } = await read(late, { ...sales, window: NOVEMBER }, ['Late'], 'part');
            expect(totals).toEqual({ sales: 2400, 'sales:previous': null });
        });

        it('of one row in years of them', async () => {
            const byDay = { metric: 'sales', window: { between: ['2025-07-01', '2025-07-31'] }, bucket: 'day' };
            const years = {
                metric: 'sales',
                compare: 'previous_year',
                window: { between: ['2010-01-01', '2025-11-30'] },
            };
            const { totals } = await read(byDay, years, ['2025-07-02']);
            expect(totals).toEqual({ sales: 100, 'sales:previous_year': 100 });
        });
    });

    it('lists only the periods with a day in the row, over a table of data too', async () => {
        const paid = f.definitions.sales!.source as Json;
        const count = { source: 'paid', measures: [{ name: 'total', op: 'count' }], window: NINETY };
        const by = (bucket: string) => ({ ...count, time: { field: 'day', bucket } });
        const byField = { ...count, time: { field: 'day' }, groupBy: [{ field: 'day', bucket: 'month' }] };
        const sales = (bucket: string) => ({ metric: 'sales', window: NINETY, bucket });
        const opened = async (query: Json, detail: Json) =>
            rowsOf(await open(await f.make({ b: table(query, detail, 'day') }, { paid }), ['2025-11-01']));
        const periods = async (query: Json, detail: Json) =>
            (await opened(query, detail)).map(({ day, time }) => day ?? time);
        // The week November starts in begins in October.
        const weeks = ['2025-10-27', '2025-11-03', '2025-11-10', '2025-11-17', '2025-11-24'];
        for (const query of [by('month'), byField]) {
            for (const detail of [by, sales]) {
                expect(await periods(query, detail('month'))).toEqual(['2025-11-01']);
                expect(await periods(query, detail('week'))).toEqual(weeks);
            }
        }
        // Days without a payment are in the month too, and stay.
        const days = await opened(by('month'), by('day'));
        expect([days.length, days[0]]).toEqual([30, { day: '2025-11-01', total: 0 }]);
        // Beside other windows a row stands for a month of each: November stays, whichever of them has it.
        const { window: _, ...whole } = by('month');
        const [october, november] = [{ between: ['2025-10-01', '2025-10-31'] }, NOVEMBER];
        for (const windows of [
            { windows: [october, november] },
            { windows: [november, october] },
            { window: october, windows: [november] },
            { window: november, windows: [october] },
        ]) {
            const [row, ...others] = await opened(by('month'), { ...whole, ...windows });
            expect(others).toEqual([]);
            expect(Object.values(row!)).toEqual(expect.arrayContaining(['2025-11-01', 5]));
        }
    });

    it('gives none of it to who can’t read one of them', async () => {
        const id = await f.make({
            b: table(
                { metric: 'sales', window: NOVEMBER, groupBy: ['region'] },
                { metrics: ['sales', 'refunds'], window: NOVEMBER, bucket: 'day' },
            ),
        });
        await f.goLive(id);
        expect(await open(id, ['West'], f.bob)).toEqual({ status: 'no_access', source: 'refunds' });
    });
});

it('gives who can’t read one of the metrics the blocks without it, and says why for the others', async () => {
    const id = await f.make({
        regions: byRegion,
        sales: tiles({ metric: 'sales', window: NOVEMBER }),
        rate: tiles({ metric: 'refund_rate', window: NOVEMBER }),
    });
    await f.goLive(id);
    const { blocks } = await run(f.bob, id);
    // Nor do they learn what those would mean, but do of the one they read.
    const { notes } = (await f.bob<DashboardResponse>(`/dashboards/${id}`)).dashboard;
    expect(notes!.meanings).toEqual({
        sales: { sales: { meaning: expect.any(String) as string, basis: 'collected', owner: 'Alice' } },
    });
    const refused = (source: string) => ({ status: 'no_access', source });
    expect(blocks).toMatchObject({
        regions: refused('refunds'),
        rate: refused('refund_rate'),
        sales: { result: { totals: { sales: 2400 } } },
    });
    const alices = (await run(f.alice, id)).blocks;
    for (const figure of [260, 0.125]) {
        expect([figure, hasFigure(alices, figure)]).toEqual([figure, true]);
        expect([figure, hasFigure(blocks, figure)]).toEqual([figure, false]);
    }
});

it('names the table of rows without an amount to who may read it, and to nobody else', async () => {
    // A sale and a refund without an amount.
    const window = { between: ['2025-05-01', '2025-08-31'] };
    const id = await f.make({
        sales: tiles({ metric: 'sales', window }),
        rate: tiles({ metric: 'refund_rate', window }),
    });
    await f.goLive(id);
    const tables = (of: Awaited<ReturnType<typeof run>>, name: string) => {
        const answer = of.blocks[name]!;
        const missing = answer.status === 'ok' ? answer.result.totalsMissing : undefined;
        return Object.values(missing ?? {}).flatMap((lacks) => lacks.map(({ table }) => table));
    };
    const alices = await run(f.alice, id);
    expect([tables(alices, 'sales'), tables(alices, 'rate')]).toEqual([['payments'], ['refunds', 'payments']]);
    const bobs = await run(f.bob, id);
    expect(tables(bobs, 'sales')).toEqual(['payments']);
    expect(bobs.blocks.rate).toEqual({ status: 'no_access', source: 'refund_rate' });
});

/** Refunds over sales for a month whose rows are all on its second day, and why it is empty. */
it.each([
    ['days of every kind', 11, 260 / 2400, undefined],
    ['no rows in either part', 9, null, 'no_rows'],
    ['no refunds', 4, 0, undefined],
    ['a refund of a real 0', 7, 0, undefined],
    ['a refund without an amount', 8, null, 'no_amounts'],
    ['no refunds, and a sale without an amount', 12, null, 'no_amounts'],
    ['sales without an amount', 5, null, 'no_amounts'],
    ['sales of a real 0', 6, null, 'no_divisor'],
])('agrees with try and query_metric, whole and by day: %s', async (_name, month, rate, why) => {
    const first = `2025-${String(month).padStart(2, '0')}-01`;
    const last = new Date(Date.UTC(2025, month, 0)).toISOString().slice(0, 10);
    const [window, range] = [{ between: [first, last] }, `${first}..${last}`];
    const blocks = Object.fromEntries(
        ALL.flatMap((metric) => [
            [metric, tiles({ metric, window })],
            [
                `${metric}_days`,
                {
                    type: 'line',
                    title: 'By day',
                    xLabel: 'Day',
                    query: { metric, window, bucket: 'day' },
                    series: [{ column: metric }],
                },
            ],
        ]),
    );
    const answer = await run(f.alice, await f.make(blocks));
    const { totals, totalsEmpty } = resultOf(answer, 'refund_rate');
    expect([totals!.refund_rate, totalsEmpty?.refund_rate]).toEqual([rate, why]);
    if (month !== 11) {
        const { values, empty } = resultOf(answer, 'refund_rate_days').rows[1]!;
        expect([values.refund_rate, empty?.refund_rate]).toEqual([rate, why]);
    }
    for (const metric of ALL) {
        const whole = resultOf(answer, metric).totals![metric];
        const days = resultOf(answer, `${metric}_days`);
        const steps = days.rows.map(({ values }) => [values.time, values[metric]]);
        expect(days.totals![metric]).toEqual(whole);

        const definition = f.definitions[metric];
        const tried = await f.alice<MetricTry>('/metrics/try', { definition, range: window, bucket: 'day' });
        expect([metric, tried.value]).toEqual([metric, whole]);
        expect(tried.series!.map(({ from, value }) => [from, value])).toEqual(steps);

        // An agent is told dollars, and the days that have a figure or none as they are.
        const cents = metric === 'sales' || metric === 'refunds' ? 100 : 1;
        const main = (value: unknown) => (typeof value === 'number' ? value / cents : value);
        const asked = await f.agent('query_metric', { metric, range, by: 'day' });
        expect([metric, asked.value]).toEqual([metric, main(whole)]);
        expect(asked.steps).toEqual(steps.map(([day, value]) => [day, main(value)]));
    }
});

it('agrees with try under a filter', async () => {
    const west = { field: 'region', op: 'is', value: 'West' };
    const answer = await run(
        f.alice,
        await f.make(
            Object.fromEntries(ALL.map((metric) => [metric, tiles({ metric, window: NOVEMBER, filter: west })])),
        ),
    );
    expect(ALL.map((metric) => resultOf(answer, metric).totals![metric])).toEqual([1600, 200, 0.125, 1]);
    for (const metric of ['sales', 'refunds', 'buyers']) {
        // The same rows, kept by leaving the others out.
        const definition = { ...f.definitions[metric] } as { exclude: Json[] };
        const elsewhere = { label: 'Elsewhere', when: { field: 'region', op: 'is_not', value: 'West' } };
        definition.exclude = [...definition.exclude, elsewhere];
        const tried = await f.alice<MetricTry>('/metrics/try', { definition, range: NOVEMBER });
        expect([metric, tried.value]).toEqual([metric, resultOf(answer, metric).totals![metric]]);
    }
});

it('runs one query per table and period, however many blocks show them', async () => {
    const spy = vi.spyOn(f.data, 'query');
    const twenty = (query: (i: number) => Json) =>
        Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`b${i}`, tiles(query(i))]));
    const cost = async (blocks: Json) => {
        const id = await f.make(blocks);
        spy.mockClear();
        const { blocks: answers } = await run(f.alice, id);
        expect(Object.values(answers).map(({ status }) => status)).toEqual(Array(20).fill('ok'));
        return spy.mock.calls.length;
    };
    // Different days, so nothing is shared: a flow is one query, a ratio one for each part.
    const day = (month: number) => (i: number) => {
        const date = `2025-${String(month)}-${String(i + 1).padStart(2, '0')}`;
        return { between: [date, date] };
    };
    // Most of these days are empty: for those it also asks for the newest row before, eight times at most.
    const newest = 8;
    expect(await cost(twenty((i) => ({ metric: 'sales', window: day(10)(i) })))).toBe(20 + newest);
    expect(await cost(twenty((i) => ({ metric: 'refund_rate', window: day(11)(i) })))).toBe(40 + newest);
    // Beside the days before, each is asked again for those.
    const beside = (i: number) => ({ metric: 'refund_rate', window: day(12)(i), compare: 'previous_year' });
    expect(await cost(twenty(beside))).toBe(80 + newest);
    // The same period: one query each for sales, refunds and buyers.
    const same = { between: ['2025-10-01', '2025-12-24'] };
    expect(await cost(twenty((i) => ({ metric: ALL[i % 4]!, window: same })))).toBe(3);
});

it('keeps the other blocks’ answers when one table is slow, then fails', async () => {
    const window = { between: ['2025-11-01', '2025-11-29'] };
    const id = await f.make({
        regions: { ...byRegion, query: { ...byRegion.query, window } },
        rate: tiles({ metric: 'refund_rate', window }),
        sales: tiles({ metric: 'sales', window }),
        buyers: tiles({ metric: 'buyers', window }),
    });
    const real = SpecRunner.prototype.run;
    let fail = () => {};
    const slow = new Promise<never>((_, reject) => {
        fail = () => reject(new DataError('The query took too long.', 504, 'dataspace.query_timeout'));
    });
    const done: string[] = [];
    vi.spyOn(SpecRunner.prototype, 'run').mockImplementation(async function (this: SpecRunner, ...args) {
        const { table } = (args[1].spec as { source: { table: string } }).source;
        if (table === 'refunds') {
            return slow;
        }
        const answer = await real.apply(this, args);
        done.push(table);
        return answer;
    });
    const running = run(f.alice, id);
    // Everything else is read while the refunds are waited for.
    await vi.waitFor(() => expect(done).toHaveLength(5));
    fail();
    const { blocks } = await running;
    const late = { status: 'error', code: 'dataspace.query_timeout' };
    // Not even the sales of a block that shows refunds too: beside nothing they would read as no refunds.
    expect(blocks).toMatchObject({
        regions: late,
        rate: late,
        sales: { result: { totals: { sales: 2400 } } },
        buyers: { result: { totals: { buyers: 3 } } },
    });
});

it('gives no figure in a unit its metric wasn’t saved with, wherever it is asked, also when it changes meanwhile', async () => {
    const window = { between: ['2025-11-01', '2025-11-28'] };
    const id = await f.make({
        refunds: tiles({ metric: 'refunds', window }),
        same: { ...tiles({ metric: 'refunds', window }), query: { block: 'refunds' } },
        rate: tiles({ metric: 'refund_rate', window }),
        sales: tiles({ metric: 'sales', window }),
        regions: {
            type: 'table',
            title: 'Regions',
            query: { metric: 'refunds', window, groupBy: ['region'] },
            label: { column: 'region', label: 'Region' },
            columns: [{ column: 'refunds' }],
            detail: { query: { metric: 'refunds', window, bucket: 'day' } },
        },
    });
    let said = 1;
    const settle = (currency: string) =>
        f.data.saveFieldSetting('alice', f.refunds, 'refunds', 'amount', {
            schema: 1,
            kind: 'currency',
            settings: { currency, minorUnits: true },
            baseVersion: said++,
        });
    /** What `ask` answers when the refunds turn into euros just after they are read. */
    const meanwhile = async (ask: () => Promise<unknown>) => {
        const real = SpecRunner.prototype.run;
        let turned: Promise<unknown> | undefined;
        const during = vi.spyOn(SpecRunner.prototype, 'run').mockImplementation(async function (
            this: SpecRunner,
            ...args
        ) {
            const answer = await real.apply(this, args);
            await (turned ??= settle('EUR'));
            return answer;
        });
        await ask();
        during.mockRestore();
        return async () => settle('USD');
    };
    const changed = { status: 'error', code: 'dashboards.figure_changed' };
    const shown = async () =>
        expect((await run(f.alice, id)).blocks).toMatchObject({
            refunds: changed,
            same: changed,
            rate: changed,
            sales: { result: { totals: { sales: 2400 } } },
        });
    const back = await meanwhile(shown);
    // And from then on.
    await shown();
    await back();
    // Not even whether a row is there.
    const gone = async () => {
        const opened = f.alice<DashboardDetailResponse>(`/dashboards/${id}/detail`, {
            block: 'regions',
            row: '["Nowhere"]',
        });
        expect((await opened).answer).toMatchObject(changed);
    };
    await (
        await meanwhile(gone)
    )();
    const previewed = async () => {
        const { definition } = (await f.alice<DashboardResponse>(`/dashboards/${id}?form=edit`)).dashboard;
        const { blocks } = await f.socio('preview_dashboard', { definition });
        expect(blocks).toContainEqual(
            expect.objectContaining({ name: 'refunds', status: 'error', code: changed.code }),
        );
    };
    await (
        await meanwhile(previewed)
    )();
    for (const metric of ['refunds', 'refund_rate']) {
        const range = '2025-11-01..2025-11-27';
        const asked = async () => {
            const { code, value } = await f.agent('query_metric', { metric, range });
            expect([code, value]).toEqual(['metrics.unit_changed', undefined]);
        };
        const undo = await meanwhile(asked);
        await asked();
        await undo();
        const tried = () => f.alice('/metrics/try', { definition: f.definitions[metric], range: window }, 409);
        await (
            await meanwhile(tried)
        )();
    }
    expect(resultOf(await run(f.alice, id), 'refunds').totals).toEqual({ refunds: 260 });
});

it('doesn’t count a part whose rows have no amounts as 0, wherever it is asked', async () => {
    /** Each month's rows on its second day, the charges less the refunds by hand, and why it is empty. */
    const months = [
        ['both parts', 2, 80, undefined],
        ['no refunds', 3, 100, undefined],
        ['no charges', 4, -20, undefined],
        ['a refund without an amount', 5, null, 'no_amounts'],
        ['a charge without an amount', 6, null, 'no_amounts'],
        ['a refund of a real 0', 7, 100, undefined],
        ['neither part', 8, null, 'no_rows'],
        // Only some of its rows lack an amount: the sum leaves those out, as it does everywhere today.
        ['one refund with an amount and one without', 9, 80, undefined],
    ] as const;
    const got: unknown[] = [];
    // The same sums written out on a plain dashboard: empty wherever one of them is, as ever.
    const { source, measures, value, time } = f.definitions.net as Record<string, Json>;
    const written = Object.fromEntries(
        months.map(([, month]) => {
            const window = { between: [`2024-0${month}-01`, `2024-0${month}-28`] };
            const query = {
                source: 'paid',
                measures: [...(measures as unknown as Json[]), { name: 'net', expr: value }],
                time,
                window,
            };
            return [`m${month}`, { type: 'tiles', title: 'Net', query, tiles: [{ measure: 'net', label: 'Net' }] }];
        }),
    );
    const layout = { rows: Object.keys(written).map((name) => ({ blocks: [name] })) };
    const definition = { schema: 1, title: 'Plain', sources: { paid: source }, layout, blocks: written };
    const { dashboard } = await f.alice<DashboardResponse>('/dashboards', { definition });
    const plain = await run(f.alice, dashboard.id);
    const asEver = months.map(([, month]) => resultOf(plain, `m${month}`).rows[0]!);
    expect(asEver.map(({ values }) => values.net)).toEqual([80, null, null, null, null, 100, null, 80]);
    expect(asEver.filter(({ empty }) => empty)).toEqual([]);
    for (const [name, month] of months) {
        const first = `2024-${String(month).padStart(2, '0')}-01`;
        const last = new Date(Date.UTC(2024, month, 0)).toISOString().slice(0, 10);
        const window = { between: [first, last] };
        const id = await f.make({ net: tiles({ metric: 'net', window }) });
        const { totals, totalsEmpty } = resultOf(await run(f.alice, id), 'net');
        const tried = await f.alice<MetricTry>('/metrics/try', {
            definition: f.definitions.net,
            range: window,
            bucket: 'day',
        });
        const asked = await f.agent('query_metric', { metric: 'net', range: `${first}..${last}`, by: 'day' });
        got.push([
            name,
            totals!.net,
            totalsEmpty?.net,
            tried.value,
            tried.series![1]!.value,
            asked.value,
            asked.steps[1][1],
        ]);
    }
    const cents = (value: number | null) => (value === null ? null : value / 100);
    expect(got).toEqual(
        months.map(([name, , value, why]) => [name, value, why, value, value, cents(value), cents(value)]),
    );
});

/** A table of `metrics` by `groupBy`, or by day, each beside its figure for the dates before. */
const compared = (metrics: string[], query: Json) => ({
    type: 'table',
    title: 'Compared',
    query: { metrics, compare: 'previous', ...query },
    label: query.bucket ? { column: 'time', label: 'Day', bucket: 'day' } : { column: 'region', label: 'Region' },
    columns: metrics.flatMap((column) => [{ column }, { column, show: 'change', comparison: `${column}:previous` }]),
});
const cells = ({ rows }: SpecResult, ...names: string[]) => rows.map(({ values }) => names.map((name) => values[name]));

it('shows each figure beside the one of the dates before, the same to a person, their socio and an agent', async () => {
    // Held against October 2 to 31, when only the East had a sale.
    const id = await f.make({ regions: compared(ALL, { window: NOVEMBER, groupBy: ['region'] }) });
    const result = resultOf(await run(f.alice, id), 'regions');
    const now = { sales: 0, refunds: 0, refund_rate: null, buyers: 0 };
    const rows = REGIONS.map(({ region, ...figures }) => {
        const then = region === 'East' ? { sales: 70, refunds: 0, refund_rate: 0, buyers: 1 } : undefined;
        const before = ALL.map((name) => [`${name}:previous`, then?.[name as keyof typeof then] ?? null]);
        return { region, ...now, ...figures, ...Object.fromEntries(before) };
    });
    expect(result.rows.map(({ values }) => values)).toEqual(rows);
    // No row in October may be no sale, or data that starts in November: it isn't called a 0.
    const west = result.rows.find(({ values }) => values.region === 'West')!;
    expect(west.empty).toEqual(Object.fromEntries(ALL.map((name) => [`${name}:previous`, 'no_rows'])));
    const totals = {
        ...NOVEMBER_TOTALS,
        'sales:previous': 70,
        'refunds:previous': 0,
        'refund_rate:previous': 0,
        'buyers:previous': 1,
    };
    expect(result.totals).toEqual(totals);
    const usd = { kind: 'currency', currency: 'USD', minorUnits: true };
    expect(result.columns).toMatchObject([
        { name: 'region' },
        { name: 'sales', ...usd },
        { name: 'sales:previous', ...usd, window: 'previous_period' },
        ...ALL.slice(1).flatMap((name) => [{ name }, { name: `${name}:previous` }]),
    ]);
    const windows = [{ label: 'previous_period', from: '2025-10-02', to: '2025-10-31', partial: false }];
    expect(result).toMatchObject({ window: { from: '2025-11-01', to: '2025-11-30' }, windows });
    for (const call of [f.socio, f.agent]) {
        const { blocks } = await call('preview_dashboard', { id });
        expect(blocks).toMatchObject([{ status: 'ok', sample: rows, totals, windows }]);
    }
});

it('holds each step against its counterpart, with what only the earlier one has', async () => {
    const twoDays = { between: ['2025-11-03', '2025-11-04'] };
    const line = (query: Json) => ({
        type: 'line',
        title: 'By day',
        xLabel: 'Day',
        query: { bucket: 'day', ...query },
        series: [{ column: query.metric }],
        comparison: { column: `${query.metric as string}:${query.compare as string}`, label: 'Before' },
    });
    const id = await f.make({
        days: line({ metric: 'sales', window: twoDays, compare: 'previous' }),
        split: compared(['sales'], { window: twoDays, bucket: 'day', groupBy: ['region'] }),
        sorted: compared(['sales'], {
            window: { between: ['2025-11-03', '2025-11-03'] },
            groupBy: ['region'],
            sort: [{ field: 'sales:previous', dir: 'asc' }],
        }),
        none: compared(['sales'], {
            window: { between: ['2025-04-01', '2025-04-02'] },
            bucket: 'day',
            groupBy: ['region'],
        }),
        leap: line({ metric: 'net', window: { between: ['2024-02-28', '2024-03-02'] }, compare: 'previous_year' }),
        ahead: tiles({ metric: 'sales', window: { between: ['2999-01-01', '2999-01-02'] }, compare: 'previous' }),
    });
    const answer = await run(f.alice, id);
    // November 1 had no sales, November 2 had two.
    const days = resultOf(answer, 'days');
    expect(cells(days, 'time', 'sales', 'sales:previous')).toEqual([
        ['2025-11-03', 600, null],
        ['2025-11-04', 300, 1500],
    ]);
    expect(days.totals).toEqual({ sales: 900, 'sales:previous': 1500 });
    const split = resultOf(answer, 'split');
    expect(cells(split, 'time', 'region', 'sales', 'sales:previous')).toEqual([
        ['2025-11-03', 'East', null, null],
        ['2025-11-03', 'North', null, null],
        ['2025-11-03', 'West', 600, null],
        ['2025-11-04', 'East', null, 500],
        ['2025-11-04', 'North', 300, null],
        ['2025-11-04', 'West', null, 1000],
    ]);
    expect(split.subtotals!.region!.map(({ values }) => Object.values(values))).toEqual([
        ['East', null, 500],
        ['North', 300, null],
        ['West', 600, 1000],
    ]);
    expect(split.subtotals!.time!.map(({ values }) => Object.values(values))).toEqual([
        ['2025-11-03', 600, null],
        ['2025-11-04', 300, 1500],
    ]);
    expect(cells(resultOf(answer, 'sorted'), 'region', 'sales', 'sales:previous')).toEqual([
        ['East', null, 500],
        ['West', 600, 1000],
    ]);
    // Two days before without a row add none of their own.
    expect(cells(resultOf(answer, 'none'), 'time', 'region', 'sales', 'sales:previous')).toEqual([
        ['2025-04-01', 'West', null, null],
        ['2025-04-02', 'West', 100, null],
    ]);
    // 2023 had no February 29 to hold it against.
    expect(
        resultOf(answer, 'leap').rows.map(({ values, empty }) => [values.time, empty!['net:previous_year']]),
    ).toEqual([
        ['2024-02-28', 'no_rows'],
        ['2024-02-29', 'no_dates'],
        ['2024-03-01', 'no_rows'],
        ['2024-03-02', 'no_rows'],
    ]);
    const ahead = resultOf(answer, 'ahead');
    expect(ahead.totalsEmpty).toEqual({ sales: 'no_rows', 'sales:previous': 'no_dates' });
    expect(ahead).not.toHaveProperty('windows');
});

it('compares with what trying the metric out gives for the earlier dates', async () => {
    const spy = vi.spyOn(f.data, 'query');
    for (const [from, to, before, then] of [
        ['2025-11-04', '2025-11-06', '2025-11-01', '2025-11-03'],
        ['2025-06-02', '2025-07-02', '2025-05-02', '2025-06-01'],
        ['2025-08-01', '2025-08-30', '2025-07-02', '2025-07-31'],
    ] as const) {
        const query = { metrics: ALL, window: { between: [from, to] }, compare: 'previous' };
        const id = await f.make({ all: tiles(query) });
        spy.mockClear();
        const { totals } = resultOf(await run(f.alice, id), 'all');
        // Sales, refunds and buyers, for either dates.
        expect([from, spy.mock.calls.length]).toEqual([from, 6]);
        for (const metric of ALL) {
            const definition = f.definitions[metric];
            const { value } = await f.alice<MetricTry>('/metrics/try', {
                definition,
                range: { between: [before, then] },
            });
            // Beside another metric's figure, one with nothing counted is 0.
            const zero = value === null && metric === 'refunds' && totals!['sales:previous'] !== null;
            expect([from, metric, totals![`${metric}:previous`]]).toEqual([from, metric, zero ? 0 : value]);
        }
    }
});

it('holds a month still running against as many days of the one before', async () => {
    const id = await f.make({
        month: compared(['sales'], { window: 'this_month', bucket: 'day', groupBy: ['region'] }),
        year: { ...tiles({ metric: 'sales', window: 'ytd', compare: 'previous_year' }) },
    });
    vi.useFakeTimers({ toFake: ['Date'], now: Date.UTC(2025, 10, 4, 15) });
    try {
        const answer = await run(f.alice, id);
        const month = resultOf(answer, 'month');
        expect(month).toMatchObject({ windows: [{ from: '2025-10-01', to: '2025-10-04' }] });
        expect(month.totals).toEqual({ sales: 2400, 'sales:previous': 70 });
        // October 4 is held against today, which isn't over.
        const east = month.rows.find(({ values }) => values['sales:previous'] === 70)!;
        expect(east).toMatchObject({ values: { time: '2025-11-04', region: 'East', sales: null }, partial: true });
        expect(resultOf(answer, 'year')).toMatchObject({
            windows: [{ label: 'previous_year', from: '2024-01-01', to: '2024-11-04' }],
            totals: { 'sales:previous_year': 580 },
        });
    } finally {
        vi.useRealTimers();
    }
});

it('says how many days count of each step the dates cut, and of the one before it', async () => {
    // Monday, November 3 to Tuesday the 11th, against October 25 to November 2.
    const window = { between: ['2025-11-03', '2025-11-11'] };
    const id = await f.make({ weeks: compared(['sales'], { window, bucket: 'week' }) });
    const { rows } = resultOf(await run(f.alice, id), 'weeks');
    const before = (days: number) => ({ window: 'previous_period', days, of: 7 });
    expect(rows.map(({ values, cut }) => [values.time, cut])).toEqual([
        ['2025-11-03', [{ days: 7, of: 7 }, before(2)]],
        ['2025-11-10', [{ days: 2, of: 7 }, before(7)]],
    ]);
    for (const call of [f.socio, f.agent]) {
        const { blocks } = await call('preview_dashboard', { id });
        expect(blocks).toMatchObject([{ partialRows: [0, 1], partialDays: { 0: [{ days: 7 }, before(2)] } }]);
    }
});

it('takes months of other lengths for whole: November against October, February against a leap year’s', async () => {
    const id = await f.make({
        before: compared(['sales'], { window: 'previous_month', bucket: 'month' }),
        year: {
            ...compared(['sales'], { window: 'previous_month', bucket: 'month', compare: 'previous_year' }),
            columns: [{ column: 'sales' }, { column: 'sales:previous_year', label: 'Last year' }],
        },
    });
    for (const [today, block, from, to] of [
        ['2025-12-12', 'before', '2025-10-01', '2025-10-31'],
        ['2025-03-12', 'year', '2024-02-01', '2024-02-29'],
    ] as const) {
        vi.useFakeTimers({ toFake: ['Date'], now: Date.parse(`${today}T15:00:00Z`) });
        try {
            const { rows, windows } = resultOf(await run(f.alice, id), block);
            expect(windows).toMatchObject([{ from, to }]);
            expect(rows.length).toBeGreaterThan(0);
            expect(rows.filter(({ cut, partial }) => cut || partial)).toEqual([]);
        } finally {
            vi.useRealTimers();
        }
    }
});

/** On a day, what is compared, and by hand: sales, refunds and their rate, now and then, and why any is empty. */
it.each([
    {
        name: 'this month so far, against as much of the month before',
        now: '2025-11-04',
        query: { window: 'this_month', compare: 'previous' },
        dates: ['2025-10-01', '2025-10-04'],
        figures: [2400, 250, 250 / 2400],
        earlier: [70, 0, 0],
    },
    {
        name: 'the same, a year earlier, where there are no rows',
        now: '2025-11-04',
        query: { window: 'this_month', compare: 'previous_year' },
        dates: ['2024-11-01', '2024-11-04'],
        figures: [2400, 250, 250 / 2400],
        earlier: ['no_rows', 'no_rows', 'no_rows'],
    },
    {
        name: 'a month two days old, against two days with sales of a real 0',
        now: '2025-07-02',
        query: { window: 'this_month', compare: 'previous' },
        dates: ['2025-06-01', '2025-06-02'],
        figures: [100, 0, 0],
        earlier: [0, 50, 'no_divisor'],
    },
    {
        name: 'a whole month, against all of it a year earlier',
        now: '2025-05-15',
        query: { window: 'previous_month', compare: 'previous_year' },
        dates: ['2024-04-01', '2024-04-30'],
        figures: [100, 0, 0],
        earlier: [20, 0, 0],
    },
    {
        name: 'a whole month, against one whose sale has no amount',
        now: '2025-07-15',
        query: { window: 'previous_month', compare: 'previous' },
        dates: ['2025-05-01', '2025-05-31'],
        figures: [0, 50, 'no_divisor'],
        earlier: ['no_amounts', 50, 'no_amounts'],
    },
    {
        name: 'a month whose refund has no amount, against one with a refund of a real 0',
        now: '2025-09-10',
        query: { window: 'previous_month', compare: 'previous' },
        dates: ['2025-07-01', '2025-07-31'],
        figures: [100, 'no_amounts', 'no_amounts'],
        earlier: [100, 0, 0],
    },
])('compares $name', async ({ now, query, dates, figures, earlier }) => {
    const metrics = ALL.slice(0, 3);
    const id = await f.make({ all: tiles({ metrics, ...query }) });
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse(`${now}T15:00:00Z`) });
    try {
        const { totals, totalsEmpty, windows } = resultOf(await run(f.alice, id), 'all');
        const found = (suffix: string) => metrics.map((name) => totals![name + suffix] ?? totalsEmpty![name + suffix]);
        expect(windows).toMatchObject([{ from: dates[0], to: dates[1] }]);
        expect([found(''), found(`:${query.compare}`)]).toEqual([figures, earlier]);
    } finally {
        vi.useRealTimers();
    }
});

/** One row of `measure` without an amount. */
const lacks = (metric: string, measure = 'total') => ({ metric, measure, rows: 1 });

it.each([
    [
        'one of two refunds without an amount',
        'net',
        '2024-09-01',
        '2024-09-30',
        80,
        undefined,
        [lacks('net', 'refunds')],
    ],
    ['the only refund without one', 'net', '2024-05-01', '2024-05-31', null, 'no_amounts', [lacks('net', 'refunds')]],
    ['every amount there', 'net', '2024-02-01', '2024-02-29', 80, undefined, undefined],
    ['no rows', 'net', '2024-08-01', '2024-08-31', null, 'no_rows', undefined],
    // 100 of refunds over 200 of sales, each part with one more nobody entered the amount of.
    [
        'a ratio over both',
        'refund_rate',
        '2025-05-01',
        '2025-08-31',
        0.5,
        undefined,
        [lacks('refunds'), lacks('sales')],
    ],
    ['text that is no amount', 'sales', '2024-12-01', '2024-12-31', 100, undefined, [{ ...lacks('sales'), rows: 2 }]],
    ['a count of people', 'buyers', '2025-05-01', '2025-05-31', 1, undefined, undefined],
])('says how many rows a figure leaves out for want of an amount, wherever it is asked: %s', async (...row) => {
    const [, metric, from, to, value, why, missing] = row;
    const window = { between: [from, to] };
    const id = await f.make({ whole: tiles({ metric, window }) });
    const by = <T>(of: T | undefined) => of && { [metric]: of };
    const result = resultOf(await run(f.alice, id), 'whole');
    expect(result.totals).toEqual({ [metric]: value });
    const told = result.totalsMissing?.[metric]?.map(({ question: _, table: _table, part: _part, ...one }) => one);
    expect([result.totalsEmpty, by(told)]).toEqual([by(why), by(missing)]);
    // Each with the table those rows are in: a ratio's two may read different ones.
    const tables = result.totalsMissing?.[metric]?.map((one) => one.table);
    expect(tables).toEqual(missing?.map((one) => (one.metric === 'refunds' ? 'refunds' : 'payments')));
    expect(result).not.toHaveProperty('amountsUnchecked');
    for (const call of [f.socio, f.agent]) {
        const [block] = (await call('preview_dashboard', { id })).blocks;
        expect([block.totalsEmpty, block.totalsMissing]).toEqual([by(why), by(missing)]);
    }

    const definition = f.definitions[metric];
    const tried = await f.alice<MetricTry>('/metrics/try', { definition, range: window, bucket: 'month' });
    expect([tried.value, tried.empty, tried.missing, tried.amountsUnchecked]).toEqual([value, why, missing, undefined]);
    // Each step says it of its own rows, part by part.
    const steps = tried.series!.flatMap((step) => (step.missing ? [[step.from.slice(0, 10), step.missing]] : []));
    const inSteps =
        metric === 'refund_rate'
            ? [
                  ['2025-05-01', [lacks('sales')]],
                  ['2025-08-01', [lacks('refunds')]],
              ]
            : missing && [[from, missing]];
    expect(steps).toEqual(inSteps ?? []);

    const asked = await f.agent('query_metric', { metric, range: `${from}..${to}`, by: 'month' });
    expect(asked.rowsWithoutAmount).toEqual(missing);
    expect(asked.rowsNote).toEqual(missing && expect.stringContaining('Say so'));
    expect(asked.noValue).toEqual(
        why && expect.stringMatching(why === 'no_rows' ? /nothing to count.*not zero/ : /isn’t known.*not zero/),
    );
    expect(asked.rowsWithoutAmountInSteps).toEqual(inSteps && Object.fromEntries(inSteps));
});

it('tells a socio which metrics are still drafts, when it tries a dashboard and when it saves one', async () => {
    const metric = 'draft_sales';
    // Test orders counted too, so it is a number of its own.
    const draft = { ...f.definitions.sales, metric, exclude: undefined };
    await f.alice('/metrics', { definition: draft });
    const definition = (title: string, names: string[]) => ({
        schema: 1,
        title,
        sources: {},
        metrics: Object.fromEntries(names.map((name) => [name, { version: 1 }])),
        layout: { rows: [{ blocks: ['b'] }] },
        blocks: { b: tiles({ metrics: names, window: NOVEMBER }) },
    });
    const both = definition('Both', ['sales', metric]);
    const tried = await f.alice<MetricTry>('/metrics/try', {
        definition: draft,
        range: NOVEMBER,
    });
    const preview = await f.socio('preview_dashboard', { definition: both });
    expect(preview.blocks).toMatchObject([{ status: 'ok', totals: { sales: 2400, [metric]: tried.value } }]);
    expect(await f.agent('preview_dashboard', { definition: both })).toEqual(preview);
    const made = await f.socio('create_dashboard', { definition: both });
    const { id, version } = made.dashboard as { id: string; version: number };
    const changed = { id, baseVersion: version, definition: definition('Again', ['sales', metric]) };
    const saved = await f.socio('update_dashboard', changed);
    const note = 'Metrics that are still drafts, which only the person sees: draft_sales.';
    for (const answer of [preview, made, saved, await f.socio('preview_dashboard', { id })]) {
        expect(answer).toMatchObject({ draftMetrics: [metric], note: expect.stringContaining(note) });
    }
    const plain = { id, baseVersion: version + 1, definition: definition('Plain', ['sales']) };
    const without = await f.socio('update_dashboard', plain);
    expect(without).not.toHaveProperty('draftMetrics');
    expect(without.note).not.toContain('Metrics');
    // Who has no metrics isn't told of any.
    await f.socio('update_dashboard', { ...changed, baseVersion: version + 2 });
    f.metricsOff();
    expect(JSON.stringify(await f.alice(`/dashboards/${id}/run`, {}))).not.toContain('draftMetrics');
});

it('says of each row, and of the dates before, which amounts are missing', async () => {
    const query = { metric: 'refunds', window: { between: ['2025-08-01', '2025-08-31'] }, groupBy: ['region'] };
    const later = { ...query, window: { between: ['2025-09-01', '2025-10-01'] }, compare: 'previous' };
    const id = await f.make({
        now: { ...byRegion, query, columns: [{ column: 'refunds' }] },
        before: { ...byRegion, query: later, columns: [{ column: 'refunds:previous', label: 'Before' }] },
    });
    const answer = await run(f.alice, id);
    expect(resultOf(answer, 'now').rows).toMatchObject([
        { values: { region: 'West' }, missing: { refunds: [lacks('refunds')] } },
    ]);
    const before = resultOf(answer, 'before');
    const missing = { 'refunds:previous': [lacks('refunds')] };
    expect(before).toMatchObject({ totalsMissing: missing, rows: [{ values: { region: 'West' }, missing }] });
    const { blocks } = await f.agent('preview_dashboard', { id });
    expect(blocks[1]).toMatchObject({ missingInRows: { 0: missing } });
});

it('says of which rows a figure lacks the amounts, the same for the same rows and never by their number', async () => {
    const PART = { window: { between: ['2025-05-01', '2025-08-31'] } };
    const west = { filter: { field: 'region', op: 'is', value: 'West' } };
    const ask = (metric: string, more: Json = {}) => tiles({ metric, ...PART, ...more });
    const id = await f.make({
        sales: ask('sales'),
        again: {
            ...byRegion,
            query: { metric: 'sales', ...PART, groupBy: ['region'] },
            columns: [{ column: 'sales' }],
        },
        rate: ask('refund_rate'),
        refunds: ask('refunds'),
        // The one row each lacks is the same, but not the question.
        longer: ask('sales', { window: { between: ['2025-04-01', '2025-08-31'] } }),
        west: ask('sales', west),
    });
    const of = async () => {
        const answer = await f.alice<DashboardRunResponse>(`/dashboards/${id}/run`, { fresh: true });
        return (block: string, column = block, at = 0) => resultOf(answer, block).totalsMissing![column]![at]!;
    };
    const first = await of();
    const { question } = first('sales');
    expect(question).toMatch(/^[0-9a-f]{32}$/);
    expect(first('again', 'sales').question).toBe(question);
    // A ratio's parts have one each, of the figures they are: whichever table it reads first.
    const [top, bottom] = [first('rate', 'refund_rate'), first('rate', 'refund_rate', 1)];
    expect([top.part, bottom.part, bottom.question]).toEqual([0, 1, question]);
    expect(top.question).toBe(first('refunds').question);
    const all = [question, top.question, first('longer', 'sales').question, first('west', 'sales').question];
    expect(new Set(all).size).toBe(4);
    // Only of the total: a row's are others.
    expect(JSON.stringify(resultOf(await run(f.alice, id), 'again').rows)).not.toContain('question');
    // For the page alone, not for who asks through a tool.
    expect(JSON.stringify(await f.agent('preview_dashboard', { id }))).not.toContain('question');
    // Another state of the data is another question, though the rows are as many; not of a table nobody wrote to.
    const same = await of();
    expect([same('sales').question, same('refunds').question]).toEqual([question, top.question]);
    const added = { id: 'z1', day: '2020-01-02T12:00:00Z', region: 'West', amount: 5, is_test: false };
    await f.data.write(f.asSocio, f.refunds, { op: 'insert', table: 'refunds', rows: [added] });
    const later = await of();
    expect(later('refunds')).toMatchObject({ rows: 1, question: later('rate', 'refund_rate').question });
    expect(later('refunds').question).not.toBe(top.question);
    expect(later('sales').question).toBe(question);
});

it('says when the rows without an amount couldn’t be counted', async () => {
    // Seven sums over rows of their own: a query has room for one count each, not for two.
    const measures = Array.from({ length: 7 }, (_, i) => ({
        name: `m${i}`,
        op: 'sum',
        field: 'amount',
        where: { field: 'customer', op: 'is', value: i ? `x${i}` : 'refund' },
    }));
    const metric = 'many_parts';
    const value = { add: measures.map(({ name }) => name) };
    const definition = { ...f.definitions.sales, metric, measures, value };
    const range = { between: ['2024-09-01', '2024-09-30'] };
    const tried = await f.alice<MetricTry>('/metrics/try', { definition, range });
    expect(tried).toMatchObject({ value: 20, amountsUnchecked: true });
    expect(tried).not.toHaveProperty('missing');
    await f.alice('/metrics', { definition });
    await f.alice(`/metrics/${metric}/publish`, { version: 1, baseRevision: 1 });
    const asked = await f.agent('query_metric', { metric, range: '2024-09-01..2024-09-30' });
    expect(asked).toMatchObject({ value: 0.2, amountsNotChecked: expect.stringContaining('may be some') });
    expect(asked).not.toHaveProperty('rowsWithoutAmount');
    const id = await f.make({ whole: tiles({ metrics: [metric, 'sales'], window: range }) });
    const result = resultOf(await run(f.alice, id), 'whole');
    expect(result).toMatchObject({ amountsUnchecked: [metric], totalsMissing: { sales: [lacks('sales')] } });
    expect((await f.socio('preview_dashboard', { id })).blocks).toMatchObject([{ amountsUnchecked: [metric] }]);
});

it('drops the counts of missing amounts with the rows they are of, from a preview too long to show those', async () => {
    const block = compared(['sales'], { window: { between: ['2023-03-01', '2023-03-31'] }, groupBy: ['region'] });
    const id = await f.make(Object.fromEntries(Array.from({ length: 14 }, (_, i) => [`b${i}`, block])));
    const { blocks } = await f.agent('preview_dashboard', { id });
    const cut = (blocks as Json[]).filter(({ sample }) => !(sample as unknown[]).length);
    expect(cut).not.toEqual([]);
    for (const one of blocks as Json[]) {
        expect('missingInRows' in one).toBe(!cut.includes(one));
        expect(one).toMatchObject({ rows: 5, totalsMissing: { sales: [{ ...lacks('sales'), rows: 5 }] } });
    }
});

it('explains a figure over HTTP to who has metrics, and isn’t there for anyone else', async () => {
    const id = await f.make({ net: tiles({ metric: 'sales', window: NOVEMBER }) });
    await f.goLive(id);
    const body = { block: 'net', metric: 'sales' };
    const path = `/dashboards/${id}/explain`;
    expect(await f.alice<DashboardExplainResponse>(path, body)).toMatchObject({
        answer: { status: 'ok', value: NOVEMBER_TOTALS.sales, reads: [{ data: { name: 'Acme sales' } }] },
    });
    // The request's own signal goes with it, so that closing the panel stops its reads.
    const explain = vi.spyOn(Dashboards.prototype, 'explain');
    await f.alice(path, body);
    expect(explain.mock.calls[0]![3]).toBeInstanceOf(AbortSignal);
    expect(await f.alice(path, { ...body, metric: 'refunds' }, 400)).toMatchObject({ code: 'dashboards.no_metric' });
    expect(await f.alice(path, { ...body, rows: 5 }, 400)).toMatchObject({ code: 'dashboards.bad_request' });
    const rows = vi.spyOn(Dashboards.prototype, 'explainRows');
    expect(await f.alice(`${path}/rows`, body)).toMatchObject({ answer: { status: 'ok', dates: [{ field: 'day' }] } });
    expect(rows.mock.calls[0]![3]).toBeInstanceOf(AbortSignal);
    expect(await f.alice(`${path}/rows`, { ...body, read: 2 }, 400)).toMatchObject({ code: 'dashboards.bad_request' });
    f.metricsOff();
    expect(await f.alice(path, body, 404)).toMatchObject({ code: 'flags.unavailable' });
    expect(await f.alice(`${path}/rows`, body, 404)).toMatchObject({ code: 'flags.unavailable' });
});

it('sends a level’s figure of an earlier day only to a client that asks for its day, and tells agents the day', async () => {
    const { time: _, exclude: _e, ...level } = f.definitions.sales as Json;
    await f.alice('/metrics', { definition: { ...level, metric: 'stock', kind: 'balance', basis: 'booked' } });
    await f.alice('/metrics/stock/publish', { version: 1, baseRevision: 1 });
    const id = await f.make({ stock: tiles({ metric: 'stock' }) });
    // A save refuses dates for a level still.
    f.db
        .prepare(
            "UPDATE dashboards SET definition = json_set(definition, '$.blocks.stock.query.window', json(?)) WHERE id = ?",
        )
        .run(JSON.stringify(NOVEMBER), id);
    f.db
        .prepare(
            `INSERT INTO metric_samples (versionId, day, split, datasetId, takenAt, timeZone, state, figure)
         SELECT id, '2025-11-28', '', ?, 1, 'UTC', 'taken', '{"value":4200}' FROM metric_versions WHERE metric = 'stock'`,
        )
        .run(f.payments);
    const ask = async (query: string) =>
        resultOf(await f.alice<DashboardRunResponse>(`/dashboards/${id}/run${query}`, {}), 'stock');
    const older = await ask('');
    const empty = { stock: 'not_sampled' };
    expect([older.rows, older.totals, older.totalsEmpty]).toEqual([
        [{ values: { stock: null }, empty }],
        { stock: null },
        empty,
    ]);
    expect(older).not.toHaveProperty('totalsRecorded');
    expect(await ask('?levels=dated')).toMatchObject({
        totals: { stock: 4200 },
        totalsRecorded: { stock: { sampledOn: '2025-11-28' } },
    });
    // The same of the rows a table opens to.
    const opens = await f.make({
        stock: {
            ...byRegion,
            query: { ...byRegion.query, metrics: ['sales'] },
            columns: [{ column: 'sales' }],
            detail: { query: { metric: 'stock' } },
        },
    });
    f.db
        .prepare(
            "UPDATE dashboards SET definition = json_set(definition, '$.blocks.stock.detail.query.window', json(?)) WHERE id = ?",
        )
        .run(JSON.stringify(NOVEMBER), opens);
    const row = { block: 'stock', row: '["West"]' };
    const detail = async (query: string) =>
        (await f.alice<{ answer: { result: SpecResult } }>(`/dashboards/${opens}/detail${query}`, row)).answer.result;
    expect(await detail('')).not.toHaveProperty('totalsRecorded');
    expect((await detail('?levels=dated')).totalsRecorded).toEqual({ stock: { notSampled: { never: 'filtered' } } });
    for (const call of [f.socio, f.agent]) {
        const { blocks } = await call('preview_dashboard', { id });
        expect(blocks).toMatchObject([
            { totals: { stock: 4200 }, totalsRecorded: { stock: { recordedOn: '2025-11-28' } } },
        ]);
    }
});
