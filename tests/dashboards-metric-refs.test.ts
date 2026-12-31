// The form a dashboard is saved in when its blocks name metrics: its shape,
// the versions it pins, and what each metric lets a block ask of it.
import { describe, expect, it } from 'vitest';

import dashboardWords from '@socio/i18n/locales/en-US/dashboards.json' with { type: 'json' };
import {
    checkDashboardDefinition,
    dashboardDefinitionJsonSchema,
    readDashboardDefinition,
} from '@socio/shared/dashboards/definition';
import { salesDashboard } from '@socio/shared/dashboards/definition-fixtures';
import { expandMetricDashboard } from '@socio/shared/dashboards/metric-expand';
import {
    checkMetricDashboard,
    metricDashboardJsonSchema,
    metricUseProblems,
    sharedDimensions,
    usesMetrics,
    type DashboardMetric,
} from '@socio/shared/dashboards/metric-refs';
import type { MetricUnit, ResolvedPart } from '@socio/shared/metrics/units';

import { buyers, netSales, openOrders, passing, refundRate, type Json } from './helpers/metric-fixtures.js';

const usd = (basis: 'collected' | 'booked'): MetricUnit => ({
    unit: 'money',
    basis,
    currency: 'USD',
    minorUnits: true,
});
const part = (make: () => Json, unit: MetricUnit, edit?: (def: Json) => void, version = 1): ResolvedPart => ({
    definition: passing(make, edit),
    unit,
    version,
});
const net = part(netSales, usd('collected'), undefined, 3);
const refunds = part(netSales, usd('collected'), (def) => {
    Object.assign(def, { metric: 'refunds', value: 'charges', dimensions: ['channel', 'agent'] });
    def.measures.pop();
});
const open = part(openOrders, usd('booked'), (def) => (def.dimensions = ['region']));
const ratio = (metric: string, numerator: ResolvedPart, denominator: ResolvedPart): DashboardMetric => ({
    ...part(refundRate, { unit: 'percent' }, (def) => {
        def.metric = metric;
        def.numerator = { metric: numerator.definition.metric, version: numerator.version };
        def.denominator = { metric: denominator.definition.metric, version: denominator.version };
    }),
    parts: { numerator, denominator },
});
const METRICS = new Map<string, DashboardMetric>(
    [
        net,
        refunds,
        open,
        part(netSales, usd('booked'), (def) => Object.assign(def, { metric: 'booked', basis: 'booked' })),
        part(buyers, { unit: 'count' }),
        ratio('refund_rate', refunds, net),
        ratio('turnover', net, open),
    ].map((metric) => [metric.definition.metric, metric]),
);

/** One block, `sales`, over the metrics its query names. */
function dashboard(query: Json, block: Json = {}): Json {
    const names: string[] = query.metrics ?? [query.metric];
    return {
        schema: 1,
        title: 'Sales',
        sources: {},
        metrics: Object.fromEntries(names.map((name) => [name, { version: 1 }])),
        layout: { rows: [{ blocks: ['sales'] }] },
        blocks: {
            sales: {
                type: 'tiles',
                title: 'Sales',
                query,
                tiles: names.map((name) => ({ measure: name })),
                ...block,
            },
        },
    };
}
const chart = (query: Json, type = 'line', more: Json = {}) => {
    const def = dashboard(query);
    const names: string[] = query.metrics ?? [query.metric];
    const series = names.map((column) => ({ column }));
    def.blocks.sales = { type, title: 'Sales', xLabel: 'Day', query, series, ...more };
    return def;
};
const WORDS: Record<string, string> = dashboardWords.problems;
/** Each problem's place and code; every one of them has words in the app, with all they name. */
const brief = (problems: ReadonlyArray<{ path: string; code?: string; params?: Record<string, unknown> }>) =>
    problems.map(({ path, code, params }) => {
        const words = WORDS[code!];
        expect(words, code).toBeDefined();
        for (const [, name] of words!.matchAll(/\{\{(\w+)/g)) {
            expect(params, code).toHaveProperty(name!);
        }
        return [path, code];
    });
const formProblems = (def: Json) => brief(checkMetricDashboard(def).problems);
function problemsOf(def: Json, metrics = METRICS) {
    const checked = checkMetricDashboard(def);
    expect(checked.problems).toEqual([]);
    return checked.ok ? metricUseProblems(checked.definition, metrics) : [];
}
const Q = '$.blocks.sales.query';
const month = { window: 'this_month' };

it('names a metric in a problem as people know it, not as it is written in code', () => {
    const said = (query: Json) => {
        const [{ code, params } = {} as never] = problemsOf(dashboard(query));
        return WORDS[code!]!.replace('{{label}}', String(params!.label));
    };
    const [orders, turnover] = ['open_orders', 'turnover'].map((name) => METRICS.get(name)!.definition.label);
    expect(said({ metric: 'open_orders', ...month })).toBe(
        `${orders} can only be shown as it is now, not over dates. Change its block first.`,
    );
    // A ratio over one keeps its dates: only the steps have to go.
    expect(said({ metric: 'turnover', window: 'ytd', bucket: 'month' })).toBe(
        `${turnover} uses how much there is now, so it can’t be shown day by day or month by month, or beside earlier dates. Show one figure instead.`,
    );
});

describe('a dashboard that names metrics', () => {
    const full = () =>
        dashboard(
            {
                metric: 'net_sales',
                window: 'this_month',
                compare: 'previous',
                bucket: 'day',
                groupBy: ['region'],
                filter: { any: [{ field: 'channel', op: 'is', value: 'web' }] },
                sort: [{ field: 'net_sales:previous', dir: 'desc' }],
            },
            { tiles: [{ measure: 'net_sales', comparison: 'net_sales:previous' }] },
        );

    it('is accepted with only what a block may choose', () => {
        const checked = checkMetricDashboard(full());
        expect(checked).toMatchObject({ ok: true, definition: full() });
        expect(problemsOf(full())).toEqual([]);
    });

    it('is no definition at all to what reads one without metrics', () => {
        expect(usesMetrics(full())).toBe(true);
        expect(usesMetrics(salesDashboard)).toBe(false);
        expect(usesMetrics({ ...salesDashboard, metrics: {} })).toBe(true);
        for (const input of [null, 7, [], {}, { blocks: 7 }, { blocks: { a: null, b: { query: 'metric' } } }]) {
            expect(usesMetrics(input)).toBe(false);
        }
        // Refused, and in the words any field there isn't gets.
        const as = (key: string) => {
            const { problems } = checkDashboardDefinition({ ...salesDashboard, [key]: { net_sales: { version: 3 } } });
            return JSON.stringify(problems).replaceAll(key, 'KEY');
        };
        expect(as('metrics')).toBe(as('nonsense'));
        expect(checkDashboardDefinition(full()).ok).toBe(false);
        expect(readDashboardDefinition(full())!.blocks.sales).toEqual({
            type: 'unsupported',
            was: 'tiles',
            title: 'Sales',
        });
        const [without, withMetrics] = [dashboardDefinitionJsonSchema(), metricDashboardJsonSchema()].map((schema) =>
            JSON.stringify(schema),
        );
        expect(without).not.toMatch(/metric/i);
        // Which way is good without "better" isn't the same with metrics, and each says its own, for a tile, a column and one that a row opens to.
        const up = 'Which direction of change is good. Without it, up.';
        const metrics =
            'Without it, what the metric says, and neither if it doesn’t say; for a figure without a metric, up.';
        const times = (text: string, said: string) => text.split(said).length - 1;
        expect([times(without!, up), times(without!, metrics)]).toEqual([3, 0]);
        expect([times(withMetrics!, up), times(withMetrics!, metrics)]).toEqual([0, 3]);
    });

    it('pins a version of every metric it names, and of no other', () => {
        const def = full();
        def.metrics = { refunds: { version: 1 } };
        expect(formProblems(def)).toEqual([
            [`${Q}.metric`, 'metric_version_needed'],
            ['$.metrics.refunds', 'metric_unused'],
        ]);
        for (const pin of [{}, { version: 0 }, { version: 'latest' }, { version: 1, id: 'x' }]) {
            expect(checkMetricDashboard({ ...full(), metrics: { net_sales: pin } }).ok).toBe(false);
        }
        const { metrics: _, ...without } = full();
        expect(formProblems(without)).toEqual([['$.metrics', 'invalid_type']]);
    });

    it('leaves the source, the date and the formula to the metric', () => {
        const query = {
            metric: 'net_sales',
            ...month,
            source: 'payments',
            measures: [],
            nonsense: 1,
            bucket: 'fortnight',
        };
        expect(formProblems(dashboard(query))).toEqual([
            [`${Q}.source`, 'metric_decides'],
            [`${Q}.measures`, 'metric_decides'],
            [`${Q}.bucket`, 'invalid_value'],
            [Q, 'unrecognized_keys'],
        ]);
    });

    it('says what is wrong with how metrics are named and compared', () => {
        const both = dashboard({ metric: 'net_sales', metrics: ['refunds', 'refunds'], compare: 'previous' });
        both.metrics.net_sales = { version: 1 };
        expect(formProblems(both)).toEqual([
            [`${Q}.metrics`, 'metric_or_metrics'],
            [`${Q}.metric`, 'metric_twice'],
            [`${Q}.compare`, 'compare_window'],
        ]);
    });

    it('refuses a query that names nothing, in a block and in a table’s detail', () => {
        for (const query of [{}, month]) {
            const named = [{ measure: 'net_sales', label: 'Net sales' }];
            expect(checkMetricDashboard({ ...dashboard({ metrics: [] }, { query, tiles: named }) }).ok).toBe(false);
            const def = full();
            def.blocks.rows = {
                type: 'table',
                title: 'Rows',
                query: { block: 'sales' },
                label: { column: 'region', label: 'Region' },
                columns: [{ column: 'net_sales' }],
            };
            expect(checkMetricDashboard(def).ok).toBe(true);
            def.blocks.rows.detail = { query };
            expect(formProblems(def)[0]![0]).toContain('$.blocks.rows.detail.query');
        }
    });

    it('needs a label only where no metric gives one', () => {
        const def = full();
        def.blocks.sales.tiles.push({ measure: 'orders' });
        def.blocks.same = {
            type: 'tiles',
            title: 'Same',
            query: { block: 'sales' },
            tiles: [{ measure: 'net_sales' }],
        };
        def.blocks.plain = { type: 'tiles', title: 'P', query: { source: 's' }, tiles: [{ measure: 'net_sales' }] };
        expect(formProblems(def)).toEqual([
            ['$.blocks.sales.tiles[1].label', 'label_needed'],
            ['$.blocks.plain.tiles[0].label', 'label_needed'],
        ]);
    });

    it('takes a table’s detail over metrics too', () => {
        const table = (detail: Json) =>
            dashboard(
                { metric: 'net_sales', ...month, groupBy: ['region'] },
                {
                    tiles: undefined,
                    type: 'table',
                    label: { column: 'region', label: 'Region' },
                    columns: [{ column: 'net_sales' }],
                    detail: { query: { metric: 'net_sales', ...month, ...detail } },
                },
            );
        const plain = (detail: Json) => JSON.parse(JSON.stringify(table(detail)));
        expect(problemsOf(plain({ groupBy: ['channel'] }))).toEqual([]);
        expect(brief(problemsOf(plain({ groupBy: ['city'] })))).toEqual([
            ['$.blocks.sales.detail.query.groupBy[0]', 'split_unknown'],
        ]);
    });
});

describe('what the metrics allow', () => {
    it('asks for dates, and says what to add', () => {
        const [problem] = problemsOf(dashboard({ metric: 'net_sales' }));
        expect(problem).toMatchObject({ path: `${Q}.window`, code: 'window_needed' });
        expect(problem!.message).toContain('add "window", such as "this_month"');
    });

    it('shows a level only as it is now', () => {
        expect(problemsOf(dashboard({ metric: 'open_orders', groupBy: ['region'] }))).toEqual([]);
        const dated = { metric: 'open_orders', window: 'ytd', bucket: 'month', compare: 'previous' };
        expect(brief(problemsOf(dashboard(dated)))).toEqual([
            [`${Q}.window`, 'level_now'],
            [`${Q}.bucket`, 'level_now'],
            [`${Q}.compare`, 'level_now'],
        ]);
        expect(brief(problemsOf(dashboard({ metrics: ['net_sales', 'open_orders'], ...month })))).toEqual([
            [`${Q}.metrics`, 'level_alone'],
        ]);
    });

    it('divides by a level only for dates that end today', () => {
        const over = (window: Json, parameters: Json = []) =>
            brief(problemsOf({ ...dashboard({ metric: 'turnover', window }), parameters }));
        const param = (choices?: string[]) => [
            { name: 'when', label: 'When', kind: 'window', default: 'ytd', ...(choices ? { choices } : {}) },
        ];
        expect(over({ last_n: { count: 30, unit: 'day' } })).toEqual([]);
        expect(over({ $param: 'when' }, param(['ytd', 'this_month']))).toEqual([]);
        const refused = [[`${Q}.window`, 'level_window']];
        expect(over('previous_month')).toEqual(refused);
        expect(over({ between: ['2026-01-01', '2026-01-31'] })).toEqual(refused);
        expect(over({ $param: 'when' }, param())).toEqual(refused);
        expect(over({ $param: 'when' }, param(['ytd', 'previous_year']))).toEqual(refused);
        const stepped = { metric: 'turnover', window: 'ytd', bucket: 'month', compare: 'previous' };
        expect(brief(problemsOf(dashboard(stepped)))).toEqual([
            [`${Q}.bucket`, 'level_steps'],
            [`${Q}.compare`, 'level_steps'],
        ]);
    });

    it('splits, filters and sorts only by dimensions every table behind it has', () => {
        expect(sharedDimensions([METRICS.get('refund_rate')!])).toEqual(['channel']);
        const query = {
            metric: 'refund_rate',
            ...month,
            groupBy: ['region', 'channel', 'channel'],
            filter: { all: [{ any: [{ field: 'agent', op: 'is', value: 'a' }] }] },
            sort: [{ field: 'channel' }, { field: 'refunds' }],
        };
        const problems = problemsOf(dashboard(query));
        expect(brief(problems)).toEqual([
            [`${Q}.groupBy[0]`, 'split_unknown'],
            [`${Q}.groupBy[2]`, 'split_twice'],
            [`${Q}.filter.all[0].any[0].field`, 'filter_unknown'],
            [`${Q}.sort[1].field`, 'sort_unknown'],
        ]);
        expect(problems[0]!.message).toBe('"refund_rate" can be split by channel, not by "region".');
    });

    it('orders a limit by a dimension called "time", which only steps take the name of', () => {
        const timed = part(netSales, usd('collected'), (def) => (def.dimensions = ['time']));
        const metrics = new Map<string, DashboardMetric>([['net_sales', timed]]);
        const sort = [{ field: 'time' }, { field: 'net_sales', dir: 'desc' }];
        const limited = (more: Json = {}) =>
            dashboard({ metric: 'net_sales', ...month, groupBy: ['time'], sort, limit: { rows: 2 }, ...more });
        expect(problemsOf(limited(), metrics)).toEqual([]);
        expect(problemsOf(limited({ sort: sort.slice(0, 1) }), metrics)).toEqual([]);
        const checked = checkMetricDashboard(limited());
        const plan = checked.ok && expandMetricDashboard(checked.definition, metrics).plans.get('sales')?.query;
        expect(plan).toMatchObject({ limit: { rows: 2, by: { sort: [{ field: 'time' }, { field: 'net_sales' }] } } });
    });

    it('refuses a limit in what a row opens to', () => {
        const query = { metric: 'net_sales', ...month, groupBy: ['region'], sort: [{ field: 'net_sales' }] };
        const table = {
            ...{ type: 'table', title: 'Sales', query, label: { column: 'region', label: 'Region' } },
            columns: [{ column: 'net_sales' }],
        };
        const opens = (limit?: Json) => {
            const def = dashboard(query);
            const inside = { ...query, groupBy: ['channel'], ...(limit ? { limit } : {}) };
            def.blocks.sales = { ...table, detail: { query: inside } };
            return brief(problemsOf(def));
        };
        expect(opens()).toEqual([]);
        expect(opens({ rows: 2 })).toEqual([['$.blocks.sales.detail.query.limit', 'limit_detail']]);
    });

    it('refuses a filter that takes too many conditions beside what the metric leaves out', () => {
        const either = { any: ['a', 'b', 'c', 'd', 'e'].map((value) => ({ field: 'region', op: 'is', value })) };
        const query = { metric: 'net_sales', ...month, filter: { any: [either, { all: [either, either, either] }] } };
        expect(problemsOf(dashboard(query))).toEqual([]);
        const all = { all: either.any };
        const filter = { any: [all, all, all] };
        expect(brief(problemsOf(dashboard({ ...query, filter })))).toEqual([[`${Q}.filter`, 'metric_filter_long']]);
    });

    it('never gives two columns one name', () => {
        const timed = part(netSales, usd('collected'), (def) => (def.dimensions = ['time']));
        const def = dashboard({ metric: 'net_sales', ...month, bucket: 'day', groupBy: ['time'] });
        expect(brief(problemsOf(def, new Map([['net_sales', timed]])))).toEqual([[Q, 'column_twice']]);
    });

    it('draws together only what shares an axis and a kind of money', () => {
        const mixed = { metrics: ['net_sales', 'booked'], ...month };
        expect(brief(problemsOf(chart(mixed)))).toEqual([['$.blocks.sales.series', 'chart_bases']]);
        expect(problemsOf(chart(mixed, 'line', { comparedBecause: 'Shows how much is still to come.' }))).toEqual([]);
        expect(problemsOf(dashboard(mixed))).toEqual([]);
        expect(brief(problemsOf(chart({ metrics: ['net_sales', 'buyers'], ...month })))).toEqual([
            ['$.blocks.sales.series', 'chart_units'],
        ]);
    });

    it('stacks and shares out only what adds up', () => {
        // Bars stack unless told not to; two shares, or two distinct counts, never may.
        for (const metric of ['refund_rate', 'buyers']) {
            const series = [{ column: metric }, { column: `${metric}:previous`, label: 'Before' }];
            const bars = (stacked: Json) => problemsOf(chart({ metric, ...month }, 'bar', { series, ...stacked }));
            for (const stacked of [{}, { stacked: true }]) {
                expect(brief(bars(stacked))).toEqual([['$.blocks.sales.stacked', 'stack_not_additive']]);
            }
            expect(bars({ stacked: false })).toEqual([]);
        }
        const both = { metrics: ['refund_rate', 'net_sales'], ...month };
        const table = dashboard({ ...both, groupBy: ['channel'] });
        table.blocks.sales = {
            type: 'table',
            title: 'Sales',
            query: table.blocks.sales.query,
            label: { column: 'channel', label: 'Channel' },
            columns: [
                { column: 'net_sales', show: 'share' },
                { column: 'refund_rate', show: 'share' },
            ],
        };
        expect(brief(problemsOf(table))).toEqual([['$.blocks.sales.columns[1].show', 'share_not_additive']]);
    });

    it('stacks and shares out a level only when what it counts is added', () => {
        const share = (column: string) => ({
            type: 'table',
            title: 'Orders',
            label: { column: 'region', label: 'Region' },
            columns: [{ column, show: 'share' }],
        });
        const levels = (op: string, more: Json[] = []) => {
            const level = part(openOrders, usd('booked'), (def) => {
                def.measures = [{ name: 'open', op, ...(op === 'count' ? {} : { field: 'amount_cents' }) }, ...more];
                def.dimensions = ['region'];
            });
            const metrics = new Map([...METRICS, ['open_orders', level]]);
            const table = dashboard({ metric: 'open_orders', groupBy: ['region'] }, share('open_orders'));
            delete table.blocks.sales.tiles;
            const series = [{ column: 'open_orders' }, { column: 'second' }];
            const second = { ...level, definition: { ...level.definition, metric: 'second' } };
            const bars = chart({ metrics: ['open_orders', 'second'], groupBy: ['region'] }, 'bar', { series });
            return [problemsOf(table, metrics), problemsOf(bars, new Map([...metrics, ['second', second]]))];
        };
        for (const op of ['avg', 'min', 'max', 'count_distinct']) {
            expect(levels(op).map(brief), op).toEqual([
                [['$.blocks.sales.columns[0].show', 'share_not_additive']],
                [['$.blocks.sales.stacked', 'stack_not_additive']],
            ]);
        }
        expect(levels('avg')[0]![0]!.message).toBe(
            '"open_orders" doesn’t add up across rows, so a row has no share of it. Show its value instead.',
        );
        for (const op of ['sum', 'count']) {
            expect(levels(op), op).toEqual([[], []]);
        }
        // One it doesn't use says nothing of it.
        expect(levels('sum', [{ name: 'highest', op: 'max', field: 'amount_cents' }])).toEqual([[], []]);

        // A block over a table, beside one over a metric, is held to nothing new.
        const beside = dashboard({ metric: 'net_sales', ...month });
        const averages = [
            { name: 'mean', op: 'avg', field: 'amount' },
            { name: 'highest', op: 'max', field: 'amount' },
        ];
        const query = { source: 'orders', measures: averages, groupBy: [{ field: 'region' }], totals: true };
        Object.assign(beside, {
            sources: { orders: { dataset: 'ds_acme', table: 'orders' } },
            layout: { rows: [{ blocks: ['sales', 'shares', 'bars'] }] },
        });
        const series = averages.map(({ name }) => ({ column: name, label: name }));
        beside.blocks.shares = { ...share('mean'), columns: [{ column: 'mean', label: 'Mean', show: 'share' }], query };
        beside.blocks.bars = { type: 'bar', title: 'Orders', xLabel: 'Region', query, series, stacked: true };
        expect(problemsOf(beside)).toEqual([]);
    });

    it('leaves a metric the server didn’t find to the server', () => {
        const def = chart({ metrics: ['net_sales', 'buyers'], groupBy: ['nowhere'] });
        expect(problemsOf(def, new Map([['net_sales', net]]))).toEqual([]);
    });
});
