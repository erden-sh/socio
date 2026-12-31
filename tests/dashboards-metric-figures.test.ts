// A dashboard's metrics expanded and run on real tables: every figure is the
// one its metric gives alone, and one that a table has no row for is 0 or
// empty by rule, on both engines.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { checkDashboardDefinition, readDashboardDefinition } from '@socio/shared/dashboards/definition';
import { expandMetricDashboard, planColumns, type MetricPlan } from '@socio/shared/dashboards/metric-expand';
import { mergeMetricResults } from '@socio/shared/dashboards/metric-merge';
import { checkMetricDashboard, metricUseProblems, type DashboardMetric } from '@socio/shared/dashboards/metric-refs';
import { defaultParams, resolveBlockQuery } from '@socio/shared/dashboards/resolve';
import type { SpecResult } from '@socio/shared/dataset-query/result';
import type { MetricUnit, ResolvedPart } from '@socio/shared/metrics/units';

import { netSales, openOrders, passing, refundRate, type Json } from './helpers/metric-fixtures.js';
import { specFixture, type SpecTable } from './helpers/spec-fixture.js';

const NOW = Date.UTC(2026, 10, 20, 15);
const table = (name: string, date: string, rows: unknown[][], settings: SpecTable['settings'] = []): SpecTable => ({
    name,
    columns: [
        { name: 'id', type: 'INTEGER', primaryKey: true },
        { name: date, type: 'TEXT', analyticalType: 'DATE' },
        { name: 'region', type: 'TEXT' },
        { name: 'amount', type: 'INTEGER' },
        { name: 'customer', type: 'TEXT' },
        { name: 'is_test', type: 'BOOLEAN' },
    ],
    settings: [
        { column: date, kind: 'date' },
        { column: 'amount', kind: 'currency', settings: { currency: 'USD', minorUnits: true } },
        ...settings,
    ],
    rows: rows.map(([day, region, amount, customer = null, is_test = false], i) => ({
        id: i + 1,
        [date]: day,
        region,
        amount,
        customer,
        is_test,
    })),
});
const TABLES = [
    table('payments', 'paid_on', [
        ['2026-11-02', 'West', 1000, 'c1'],
        ['2026-11-02', 'East', 500, 'c2'],
        ['2026-11-03', 'West', 600, 'c1'],
        ['2026-11-04', 'North', 300, 'c3'],
        ['2026-11-04', 'North', 9999, 'c9', true],
        ['2026-10-04', 'East', 70, 'c2'],
    ]),
    // North had no refunds. South had one and no sales, and one refund has no region.
    table('refunds', 'refunded_on', [
        ['2026-11-03', 'West', 200],
        ['2026-11-04', 'South', 50],
        ['2026-11-06', null, 10],
    ]),
    // A gift to the West whose amount nobody entered, and one from a customer who isn't verified.
    table('gifts', 'given_on', [
        ['2026-11-03', 'West', null, 'c1'],
        ['2026-11-04', 'North', 40, 'c3'],
        ['2026-11-04', 'North', 25, 'c9'],
    ]),
    table('stock', 'counted_on', [['2026-01-01', 'West', 4000]]),
];

const usd: MetricUnit = { unit: 'money', basis: 'collected', currency: 'USD', minorUnits: true };

function metricsOver(dataset: string) {
    const part = (def: Json, unit: MetricUnit = usd): DashboardMetric => ({
        definition: passing(() => ({ dimensions: ['region'], ...def })),
        unit,
        version: 1,
    });
    const { exclude, ...flow } = netSales();
    const over = (metric: string, name: string, field: string, more: Json = {}) => ({
        ...flow,
        metric,
        label: `The ${metric}`,
        source: { dataset, table: name },
        time: { field },
        measures: [{ name: 'total', op: 'sum', field: 'amount' }],
        value: 'total',
        dimensions: ['region'],
        ...more,
    });
    const sales = part(over('sales', 'payments', 'paid_on', { exclude }));
    // A measure may have the name the merged answer gives its steps.
    const refunds = part(
        over('refunds', 'refunds', 'refunded_on', {
            measures: [{ name: 'time', op: 'sum', field: 'amount' }],
            value: 'time',
        }),
    );
    const gifts = part(over('gifts', 'gifts', 'given_on'));
    const verified = { field: 'customer', op: 'is_not', value: 'c9' };
    const checked = part(
        over('checked', 'gifts', 'given_on', {
            source: { dataset, table: 'gifts', verified },
            value: { mul: ['total', 2] },
        }),
    );
    const buyers = part(
        over('buyers', 'payments', 'paid_on', {
            kind: 'distinct',
            basis: undefined,
            exclude,
            measures: [{ name: 'people', op: 'count_distinct', field: 'customer' }],
            value: 'people',
        }),
        { unit: 'count' },
    );
    const stock = part({
        ...openOrders(),
        metric: 'stock',
        source: { dataset, table: 'stock' },
        measures: [{ name: 'held', op: 'sum', field: 'amount' }],
        value: 'held',
    });
    const ratio = (metric: string, numerator: ResolvedPart, denominator: ResolvedPart): DashboardMetric => {
        const pin = ({ definition, version }: ResolvedPart) => ({ metric: definition.metric, version });
        const def = { ...refundRate(), metric, numerator: pin(numerator), denominator: pin(denominator) };
        return {
            definition: passing(() => def),
            unit: { unit: 'percent' },
            version: 1,
            parts: { numerator, denominator },
        };
    };
    const all = [
        sales,
        refunds,
        gifts,
        checked,
        buyers,
        stock,
        ratio('refund_rate', refunds, sales),
        ratio('turnover', sales, stock),
    ];
    return new Map(all.map((metric) => [metric.definition.metric, metric]));
}

/** A tile of each metric `query` names. */
function dashboard(query: Json): Json {
    const names: string[] = query.metrics ?? [query.metric];
    return {
        schema: 1,
        title: 'Sales',
        sources: {},
        metrics: Object.fromEntries(names.map((name) => [name, { version: 1 }])),
        parameters: [{ name: 'when', label: 'When', kind: 'window', default: 'this_month' }],
        layout: { rows: [{ blocks: ['sales'] }] },
        blocks: {
            sales: { type: 'tiles', title: 'Sales', query, tiles: names.map((measure) => ({ measure })) },
        },
    };
}
const november = { window: 'this_month' };

describe.each(['sqlite', 'duckdb'] as const)('on %s', (engine) => {
    let f: Awaited<ReturnType<typeof specFixture>>;
    let metrics: Map<string, DashboardMetric>;
    beforeAll(async () => {
        f = await specFixture(TABLES, { now: () => NOW, analyticalPerMinute: 100_000 }, {}, { engine });
        metrics = metricsOver(f.dataset.id);
    });
    afterAll(() => f.close());

    /** Each read's answer, run as the server runs a block's query, and the plan. */
    async function read(query: Json): Promise<{ plan: MetricPlan; answers: SpecResult[] }> {
        const checked = checkMetricDashboard(dashboard(query));
        expect(checked.problems).toEqual([]);
        const def = (checked as Extract<typeof checked, { ok: true }>).definition;
        expect(metricUseProblems(def, metrics)).toEqual([]);
        const { definition, plans } = expandMetricDashboard(def, metrics);
        expect(checkDashboardDefinition(definition).problems).toEqual([]);
        const plan = plans.get('sales')!.query as MetricPlan;
        const answers: SpecResult[] = [];
        for (const one of plan.reads) {
            const resolved = resolveBlockQuery(definition, one.query, defaultParams(definition), {
                workspaceTimeZone: 'UTC',
            });
            expect(resolved.ok).toBe(true);
            const { spec } = resolved as Extract<typeof resolved, { ok: true }>;
            answers.push(await f.run(spec, { figure: one.figure }));
        }
        return { plan, answers };
    }
    const run = async (query: Json) => {
        const { plan, answers } = await read(query);
        const result = mergeMetricResults(plan, answers);
        // Every empty figure says why, and no other does; only one whose rows were counted together may not know.
        const figures = plan.figures.map(({ metric }) => metric);
        const unsure = plan.figures.flatMap((of) =>
            ('read' in of ? [of.read] : [of.numerator, of.denominator]).some((i) => plan.reads[i]!.coarse)
                ? [of.metric]
                : [],
        );
        for (const { values, empty = {} } of [
            ...result.rows,
            ...Object.values(result.subtotals ?? {}).flat(),
            { values: result.totals!, empty: result.totalsEmpty },
        ]) {
            const blank = figures.filter((metric) => values[metric] === null);
            const why = Object.keys(empty);
            expect(blank).toEqual(expect.arrayContaining(why));
            expect(blank.filter((metric) => !why.includes(metric) && !unsure.includes(metric))).toEqual([]);
        }
        expect(new Set(result.columns.map(({ name }) => name))).toEqual(new Set(planColumns(plan)));
        return result;
    };
    /** The rows as cells: the steps, the splits, then the figures. */
    const rowsOf = ({ rows }: SpecResult) =>
        rows.map(({ values: { time, ...values } }) => Object.values(time === undefined ? values : { time, ...values }));

    it('gives a region that one metric lacks a 0, and a rate over nothing no figure', async () => {
        const names = ['sales', 'refunds', 'refund_rate', 'buyers'];
        const together = await run({ metrics: names, ...november, groupBy: ['region'] });
        expect(rowsOf(together)).toEqual([
            ['East', 500, 0, 0, 1],
            ['North', 300, 0, 0, 1],
            ['South', 0, 50, null, 0],
            ['West', 1600, 200, 0.125, 1],
            [null, 0, 10, null, 0],
        ]);
        expect(together.rows.flatMap(({ empty }) => (empty ? [empty] : []))).toEqual([
            { refund_rate: 'no_divisor' },
            { refund_rate: 'no_divisor' },
        ]);
        expect(together.totals).toEqual({ sales: 2400, refunds: 260, refund_rate: 260 / 2400, buyers: 3 });
        // The same figure alone, row by row and in total.
        for (const metric of names) {
            const alone = await run({ metric, ...november, groupBy: ['region'] });
            expect(alone.totals).toEqual({ [metric]: together.totals![metric] });
            for (const { values } of alone.rows) {
                const same = together.rows.find((row) => row.values.region === values.region)!;
                expect(same.values[metric]).toBe(values[metric]);
            }
        }
    });

    it('adds up to the total by day and region, whichever date each metric is counted on', async () => {
        const result = await run({
            metrics: ['sales', 'refunds', 'refund_rate'],
            window: { between: ['2026-11-02', '2026-11-05'] },
            bucket: 'day',
            groupBy: ['region'],
        });
        expect(result.columns.map(({ name, role }) => [name, role])).toEqual([
            ['region', 'group'],
            ['time', 'time'],
            ['sales', 'measure'],
            ['refunds', 'measure'],
            ['refund_rate', 'measure'],
        ]);
        const sum = (rows: SpecResult['rows'], metric: string) =>
            rows.reduce((total, { values }) => total + Number(values[metric] ?? 0), 0);
        for (const metric of ['sales', 'refunds']) {
            expect(sum(result.rows, metric)).toBe(result.totals![metric]);
            expect(sum(result.subtotals!.time!, metric)).toBe(result.totals![metric]);
            expect(sum(result.subtotals!.region!, metric)).toBe(result.totals![metric]);
        }
        const on = (day: string) => rowsOf(result).filter(([time]) => time === day);
        expect(on('2026-11-03').find(([, region]) => region === 'West')).toEqual([
            '2026-11-03',
            'West',
            600,
            200,
            1 / 3,
        ]);
        // Nobody bought or returned anything on the 5th, so there is nothing to show, not a 0.
        expect(on('2026-11-05').map((row) => row.slice(2))).toEqual(on('2026-11-05').map(() => [null, null, null]));
        expect(result.subtotals!.region!.map(({ values }) => values.region)).toEqual([
            'East',
            'North',
            'South',
            'West',
        ]);
        expect(result.subtotals!.region![3]!.values.refund_rate).toBe(0.125);
    });

    it('says why each figure is empty', async () => {
        const why = async (query: Json) => (await run(query)).totalsEmpty;
        const october = { window: { between: ['2026-10-01', '2026-10-31'] } };
        const september = { window: { between: ['2026-09-01', '2026-09-30'] } };
        // Alone, no refunds at all may be true or may be data that stopped coming; beside sales, there were none.
        expect(await why({ metric: 'refunds', ...october })).toEqual({ refunds: 'no_rows' });
        const beside = await run({ metrics: ['refunds', 'sales', 'refund_rate'], ...october });
        expect(beside.totals).toEqual({ refunds: 0, sales: 70, refund_rate: 0 });
        expect(beside).not.toHaveProperty('totalsEmpty');
        expect(await why({ metric: 'refund_rate', ...september })).toEqual({ refund_rate: 'no_rows' });
        const sixth = { window: { between: ['2026-11-06', '2026-11-06'] } };
        expect(await why({ metric: 'refund_rate', ...sixth })).toEqual({ refund_rate: 'no_divisor' });
        const third = { window: { between: ['2026-11-03', '2026-11-03'] } };
        expect(await why({ metric: 'gifts', ...third })).toEqual({ gifts: 'no_amounts' });
        const north = { filter: { field: 'region', op: 'is', value: 'North' } };
        expect(await why({ metric: 'stock', ...north })).toEqual({ stock: 'no_level' });
        expect(await why({ metric: 'turnover', window: 'ytd', ...north })).toEqual({ turnover: 'no_level' });
    });

    it('keeps a figure unknown over rows without amounts, alone or not', async () => {
        const [alone, together] = [
            await run({ metric: 'gifts', ...november, groupBy: ['region'] }),
            await run({ metrics: ['sales', 'gifts'], ...november, groupBy: ['region'] }),
        ];
        expect(rowsOf(alone)).toEqual([
            ['North', 65],
            ['West', null],
        ]);
        expect(rowsOf(together)).toEqual([
            ['East', 500, 0],
            ['North', 300, 65],
            ['West', 1600, null],
        ]);
        const third = { window: { between: ['2026-11-03', '2026-11-03'] } };
        expect((await run({ metrics: ['sales', 'gifts'], ...third })).totals).toEqual({ sales: 600, gifts: null });
    });

    it('never takes an unknown figure for a 0 where a metric leaves no room to count each sum’s rows', async () => {
        const is = (field: string, value: string) => ({ field, op: 'is', value });
        const nobody = Array.from({ length: 44 }, (_, i) => is('customer', `x${i}`));
        const summed = (name: string, any: Json[]) => ({ name, op: 'sum', field: 'amount', where: { any } });
        const gifts = metrics.get('gifts')!;
        const names = (count: number) => Array.from({ length: count }, (_, i) => `m${i}`);
        // Ten sums, each over rows of its own; then six of 45 conditions each, which can't be asked twice.
        for (const measures of [
            names(10).map((name, i) => summed(name, [is('customer', i === 9 ? 'c1' : `x${i}`)])),
            names(6).map((name, i) => summed(name, [is('customer', i === 5 ? 'c1' : `y${i}`), ...nobody])),
        ]) {
            const value = { add: measures.map(({ name }) => name) };
            const definition = passing(() => ({ ...gifts.definition, measures, value }));
            const before = metrics;
            metrics = new Map([...before, ['gifts', { ...gifts, definition }]]);
            try {
                const { totals, rows } = await run({ metrics: ['sales', 'gifts'], ...november, groupBy: ['region'] });
                expect(totals).toEqual({ sales: 2400, gifts: null });
                // Whether its rows hold no amount or none is a gift counted can't be told, so it isn't claimed.
                expect(rows.map(({ empty }) => empty)).toEqual([undefined, undefined, undefined]);
                // The East has no gifts at all, so it still has none; the West has one of an amount nobody knows.
                expect(rows.map(({ values }) => [values.region, values.gifts])).toEqual([
                    ['East', 0],
                    ['North', null],
                    ['West', null],
                ]);
            } finally {
                metrics = before;
            }
        }
    });

    it('tells what was left out of a figure as unverified, through its arithmetic', async () => {
        const result = await run({ metrics: ['sales', 'checked'], ...november, groupBy: ['region'] });
        expect(result.excluded).toEqual({ rows: 1, value: { sales: null, checked: 50 } });
        expect(result.totals).toEqual({ sales: 2400, checked: 80 });
    });

    it.each([
        ['', {}],
        [' by day', { bucket: 'day' }],
    ])(
        'marks a row, and tells what was left out, where only one of two compared dates is unverified%s',
        async (_, by) => {
            const on = async (day: string) => {
                const query = {
                    metric: 'checked',
                    window: { between: [day, day] },
                    compare: 'previous',
                    groupBy: ['region'],
                };
                return read({ ...query, ...by });
            };
            // One gift on the 4th isn't verified; the only one on the 3rd is.
            const [third, fourth] = [await on('2026-11-03'), await on('2026-11-04')];
            const beside = (now: typeof third, day: string, then: typeof third, before: string) =>
                mergeMetricResults(now.plan, now.answers, {
                    range: { from: before, to: before },
                    steps: new Map([[day, before]]),
                    results: then.answers,
                });
            const marked = ({ rows, excluded }: SpecResult) => [
                rows.filter((row) => row.unverified).map(({ values }) => values.region),
                excluded,
            ];
            expect(marked(beside(third, '2026-11-03', fourth, '2026-11-04'))).toEqual([
                ['North'],
                { rows: 1, value: { checked: null, 'checked:previous': 50 } },
            ]);
            expect(marked(beside(fourth, '2026-11-04', third, '2026-11-03'))).toEqual([
                ['North'],
                { rows: 1, value: { checked: 50, 'checked:previous': null } },
            ]);
        },
    );

    it('filters by either of two groups beside what the metric leaves out', async () => {
        const both = (region: string, customer: string) => ({
            all: [
                { field: 'region', op: 'is', value: region },
                { field: 'region', op: 'is_not', value: customer },
            ],
        });
        const filter = { any: [both('West', 'x'), both('North', 'x')] };
        expect((await run({ metric: 'sales', ...november, filter })).totals).toEqual({ sales: 1900 });
    });

    it('leaves a level empty where no row says what it was', async () => {
        const result = await run({ metric: 'turnover', window: 'ytd', groupBy: ['region'] });
        expect(rowsOf(result)).toEqual([
            ['East', null],
            ['North', null],
            ['West', 0.4],
        ]);
        expect(result.totals).toEqual({ turnover: (2400 + 70) / 4000 });
    });

    it('never takes a row that was cut off for a 0', async () => {
        const { plan, answers } = await read({
            metrics: ['sales', 'refunds', 'refund_rate'],
            ...november,
            groupBy: ['region'],
        });
        const [sales, refunds] = answers as [SpecResult, SpecResult];
        const cut = { ...refunds, rows: refunds.rows.slice(1), truncated: true };
        const result = mergeMetricResults(plan, [sales, cut]);
        expect(result.truncated).toBe(true);
        expect(result.totals).toEqual({ sales: 2400, refunds: 260, refund_rate: 260 / 2400 });
        const kept = new Set(cut.rows.map(({ values }) => values.region));
        for (const { values, empty } of result.rows.filter((row) => !kept.has(row.values.region!))) {
            expect(values).toMatchObject({ refunds: null, refund_rate: null });
            expect(empty).toEqual({ refunds: 'cut_short', refund_rate: 'cut_short' });
        }
    });

    it('orders text by its code and large figures by every digit', async () => {
        const { plan, answers } = await read({
            metrics: ['sales', 'refunds'],
            ...november,
            groupBy: ['region'],
            sort: [{ field: 'sales' }],
        });
        const [sales, refunds] = answers as [SpecResult, SpecResult];
        const rows = (metric: string, values: Array<[string, string | number]>) =>
            values.map(([region, value]) => ({ values: { region, [metric]: value } }));
        const large = {
            ...sales,
            rows: rows('sales', [
                ['a', '9007199254740993'],
                ['b', '9007199254740992'],
            ]),
        };
        const order = (of: MetricPlan, first: SpecResult, second: SpecResult) =>
            mergeMetricResults(of, [first, second]).rows.map(({ values }) => values.region);
        expect(order(plan, large, { ...refunds, rows: [] })).toEqual(['b', 'a']);
        const [upper, lower] = [rows('sales', [['Z', 1]]), rows('refunds', [['a', 1]])];
        expect(order({ ...plan, sort: [] }, { ...sales, rows: upper }, { ...refunds, rows: lower })).toEqual([
            'Z',
            'a',
        ]);
    });

    it('sorts by any figure after the ratios are worked out, a parameter setting the dates', async () => {
        const by = async (sort: Json) => {
            const query = { metrics: ['refund_rate', 'sales'], window: { $param: 'when' }, groupBy: ['region'], sort };
            return rowsOf(await run(query)).map(([region]) => region);
        };
        expect(await by([{ field: 'refund_rate', dir: 'desc' }, { field: 'sales' }])).toEqual([
            'West',
            'North',
            'East',
            'South',
            null,
        ]);
        expect(await by([{ field: 'region', dir: 'desc', empty: 'first' }])).toEqual([
            null,
            'West',
            'South',
            'North',
            'East',
        ]);
    });
});

describe('the expanded definition', () => {
    const metrics = metricsOver('ds_acme');
    const expand = (def: Json, found = metrics) => {
        const checked = checkMetricDashboard(def);
        expect(checked.problems).toEqual([]);
        return expandMetricDashboard((checked as Extract<typeof checked, { ok: true }>).definition, found);
    };

    it('reads as any other to a client, with the metrics’ words and no word of metrics', () => {
        const def = dashboard({ metrics: ['refund_rate', 'sales'], ...november });
        def.sources.payments = { dataset: 'ds_acme', table: 'other' };
        def.blocks.sales.tiles[1].label = 'Ours';
        def.sources.ours = { table: 'payments', dataset: 'ds_acme' };
        const { definition } = expand(def);
        expect(JSON.stringify(definition)).not.toMatch(/metric/i);
        const { sales } = readDashboardDefinition(definition)!.blocks;
        expect(sales).toMatchObject({
            type: 'tiles',
            tiles: [{ measure: 'refund_rate', label: 'Refund rate', better: 'down' }, { label: 'Ours' }],
        });
        expect(Object.keys(definition.sources)).toEqual(['payments', 'ours', 'refunds']);
    });

    it('says a change is neither good nor bad where nobody said which way is good', () => {
        const def = dashboard({ metrics: ['sales', 'refund_rate'], ...november, compare: 'previous' });
        const tile = (measure: string, more: Json = {}) => ({ measure, comparison: `${measure}:previous`, ...more });
        def.blocks.sales.tiles = [
            ...[tile('sales'), tile('sales', { better: 'up' }), tile('refund_rate')],
            ...[tile('refund_rate', { better: 'none' }), { measure: 'sales' }],
        ];
        // A block of its own, without a metric, on the same dashboard: a rise stays good there.
        def.sources.ours = { table: 'payments', dataset: 'ds_acme' };
        const counted = { source: 'ours', measures: [{ name: 'n', op: 'count' }], time: { field: 'paid_on' } };
        const own = { label: 'Rows', measure: 'n:this_month', comparison: 'n:previous_month' };
        def.blocks.own = {
            ...{ type: 'tiles', title: 'Rows', tiles: [own] },
            query: { ...counted, windows: ['this_month', 'previous_month'] },
        };
        def.layout.rows[0].blocks.push('own');
        const { blocks } = expand(def).definition as unknown as { blocks: Json };
        const said = (name: string) => blocks[name].tiles.map(({ better }: Json) => better);
        // The metric doesn't say, the block does, the metric does, the block says otherwise, nothing is compared.
        expect(said('sales')).toEqual(['none', 'up', 'down', 'none', undefined]);
        expect(said('own')).toEqual([undefined]);
    });

    it('keeps the metric’s exclusions beside the block’s filter', () => {
        const filter = { all: [{ field: 'region', op: 'is', value: 'West' }] };
        const { plans } = expand(dashboard({ metric: 'sales', ...november, filter }));
        const { reads } = plans.get('sales')!.query as MetricPlan;
        expect(reads[0]!.query.filter).toEqual({ all: [{ field: 'is_test', op: 'is', value: false }, ...filter.all] });
    });

    it('draws the other blocks when a metric isn’t found', () => {
        const def = dashboard({ metric: 'sales', ...november });
        def.metrics.refunds = { version: 1 };
        def.blocks.gone = {
            ...def.blocks.sales,
            query: { metric: 'refunds', ...november },
            tiles: [{ measure: 'refunds' }],
        };
        def.layout.rows[0].blocks.push('gone');
        const { definition, plans } = expand(def, new Map([['sales', metrics.get('sales')!]]));
        expect(plans.get('gone')!.query).toEqual({ missing: ['refunds'] });
        expect(plans.get('sales')!.query).toHaveProperty('reads');
        expect(readDashboardDefinition(definition)!.blocks.gone).toMatchObject({ type: 'tiles', title: 'Sales' });
    });

    it('shows two versions of a metric over the same dates and filters', () => {
        const def = dashboard({ metric: 'sales', ...november, groupBy: ['region'] });
        const newer = { ...metrics.get('sales')!, version: 2 };
        const [one, two] = [metrics, new Map([['sales', newer]])].map(
            (found) => (expand(def, found).plans.get('sales')!.query as MetricPlan).reads[0]!,
        );
        expect(two).toEqual({ ...one, version: 2 });
    });

    it('points a problem at what the author wrote', () => {
        const filter = { field: 'region', op: 'is', value: 'West' };
        const { authorPath } = expand(dashboard({ metric: 'sales', ...november, filter, groupBy: ['region'] }));
        const at = '$.blocks.sales.query';
        for (const [path, author] of [
            [`${at}.measures[0].field`, `${at}.metric`],
            [`${at}.window`, `${at}.window`],
            [`${at}.groupBy[0].field`, `${at}.groupBy[0]`],
            [`${at}.filter.all[1].value`, `${at}.filter`],
            ['$.sources.payments.table', '$.metrics'],
            ['$.blocks.sales.title', '$.blocks.sales.title'],
        ]) {
            expect(authorPath(path!)).toBe(author);
        }
    });
});
