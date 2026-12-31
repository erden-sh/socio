// A block over one metric, as people and agents add it: what it may show, and
// that whatever is chosen is a dashboard a save takes, metrics and all.
import { describe, expect, it } from 'vitest';

import {
    checkDashboardDefinition,
    DASHBOARD_LIMITS,
    notSavedYet,
    type DashboardDefinition,
} from '@socio/shared/dashboards/definition';
import {
    addMetricBlock,
    metricChoices,
    onlyBlock,
    versionOn,
    type MetricBlockWords,
    type MetricShow,
    type WrittenDashboard,
} from '@socio/shared/dashboards/metric-block';
import { expandMetricDashboard } from '@socio/shared/dashboards/metric-expand';
import {
    checkMetricDashboard,
    METRIC_REF_LIMITS,
    metricUseProblems,
    type DashboardMetric,
} from '@socio/shared/dashboards/metric-refs';
import type { FieldKind } from '@socio/shared/dataset-query/kinds';
import type { QueryWindow } from '@socio/shared/dataset-query/spec';
import type { MetricUnit, ResolvedPart } from '@socio/shared/metrics/units';

import { buyers, netSales, openOrders, passing, refundRate, type Json } from './helpers/metric-fixtures.js';

const usd: MetricUnit = { unit: 'money', basis: 'collected', currency: 'USD', minorUnits: true };
const part = (make: () => Json, unit: MetricUnit, edit?: (def: Json) => void): ResolvedPart => ({
    definition: passing(make, edit),
    unit,
    version: 3,
});
const net = part(netSales, usd);
const refunds = part(netSales, usd, (def) => {
    Object.assign(def, { metric: 'refunds', value: 'charges', dimensions: ['channel'] });
    def.measures.pop();
});
const open = part(openOrders, { ...usd, basis: 'booked' }, (def) => (def.dimensions = ['region']));
const ratio = (metric: string, numerator: ResolvedPart, denominator: ResolvedPart): DashboardMetric => ({
    ...part(refundRate, { unit: 'percent' }, (def) => {
        def.metric = metric;
        def.numerator = { metric: numerator.definition.metric, version: 3 };
        def.denominator = { metric: denominator.definition.metric, version: 3 };
    }),
    parts: { numerator, denominator },
});
const METRICS = new Map<string, DashboardMetric>(
    [
        net,
        refunds,
        open,
        part(buyers, { unit: 'count' }),
        ratio('refund_rate', refunds, net),
        ratio('turnover', net, open),
    ].map((metric) => [metric.definition.metric, metric]),
);
const FIELDS: Record<string, { kind: FieldKind; label?: string }> = {
    region: { kind: 'select', label: 'Region' },
    channel: { kind: 'text' },
};
const choices = (name: string, fields = FIELDS) => metricChoices(METRICS.get(name)!, (field) => fields[field]);

const words: MetricBlockWords = {
    range: 'Date range',
    time: 'Date',
    share: 'Share',
    overTime: (metric, step) => `${metric} by ${step}`,
    splitBy: (metric, field) => `${metric} by ${field}`,
};
const at = { timeZone: 'UTC', now: Date.parse('2026-12-30T12:00:00Z') };
const empty = (extra: Partial<WrittenDashboard> = {}): WrittenDashboard => ({
    schema: 1,
    title: 'Acme',
    sources: {},
    layout: { rows: [{ blocks: ['intro'] }] },
    blocks: { intro: { type: 'text', title: 'About', markdown: 'Sales.' } },
    ...extra,
});
const range = (value: QueryWindow) => ({
    parameters: [{ name: 'range', label: 'Dates', kind: 'window' as const, default: value, remember: 'url' as const }],
});
const add = (def: WrittenDashboard, name: string, show: MetricShow) => {
    const added = addMetricBlock(def, choices(name), show, words, at);
    if (!added.ok) {
        throw new Error(added.full);
    }
    return added;
};
const blockOf = (added: ReturnType<typeof add>) => added.definition.blocks[added.block] as Json;

/** Everything a save would refuse, but for the live tables. */
function problemsOf(def: WrittenDashboard) {
    const checked = checkMetricDashboard(def);
    if (!checked.ok) {
        return checked.problems;
    }
    const { definition } = expandMetricDashboard(checked.definition, METRICS);
    return [
        ...metricUseProblems(checked.definition, METRICS),
        ...checkDashboardDefinition(definition).problems,
        ...notSavedYet(definition as DashboardDefinition),
    ];
}

describe('how a metric may be shown', () => {
    it('is over time only where its dates are known', () => {
        expect(
            ['net_sales', 'buyers', 'refund_rate', 'open_orders', 'turnover'].map((name) => {
                const { dates, overTime } = choices(name);
                return [name, dates, overTime];
            }),
        ).toEqual([
            ['net_sales', 'any', true],
            ['buyers', 'any', true],
            ['refund_rate', 'any', true],
            ['open_orders', 'none', false],
            ['turnover', 'to_today', false],
        ]);
    });

    it('is split by its own dimensions, by the names people gave them', () => {
        expect(choices('net_sales').splits).toEqual([
            { field: 'region', label: 'Region' },
            { field: 'channel', label: 'channel' },
        ]);
        // A ratio only by what both its parts have.
        expect(choices('refund_rate').splits).toEqual([{ field: 'channel', label: 'channel' }]);
    });

    it('is not split by dates, amounts or ids, nor by a field that is gone', () => {
        for (const kind of ['date', 'datetime', 'number', 'currency', 'percent', 'id', 'json', 'long_text'] as const) {
            expect(choices('net_sales', { region: { kind } }).splits).toEqual([]);
        }
    });

    it('is not split by a field named as another of the block’s columns', () => {
        const named = part(netSales, usd, (def) => (def.dimensions = ['time', 'region']));
        expect(metricChoices(named, () => ({ kind: 'text' })).splits.map(({ field }) => field)).toEqual(['region']);
        // Its parts' fields aren't held to a ratio's name.
        const rate = metricChoices(ratio('channel', refunds, net), () => ({ kind: 'text' }));
        expect(rate.splits).toEqual([]);
    });
});

describe('the dashboard with the block', () => {
    it('saves, whatever is chosen, with and without a date range', () => {
        const defs = [
            empty(),
            empty(range('trailing_12_months')),
            empty(range('previous_month')),
            empty({ parameters: [{ ...range('ytd').parameters[0]!, remember: 'person' }] }),
        ];
        for (const def of defs) {
            for (const name of METRICS.keys()) {
                const { overTime, splits } = choices(name);
                const shows: MetricShow[] = [
                    'figure',
                    ...(overTime ? (['compared', 'time'] as const) : []),
                    ...splits.map(({ field }) => ({ split: field })),
                ];
                for (const show of shows) {
                    const added = add(def, name, show);
                    expect(problemsOf(added.definition), `${name} ${JSON.stringify(show)}`).toEqual([]);
                    expect(problemsOf(onlyBlock(added.definition, added.block, name))).toEqual([]);
                }
            }
        }
    });

    it('has the block in a new last row and everything else as it was', () => {
        const def = empty(range('ytd'));
        const before = structuredClone(def);
        const { definition, block } = add(def, 'net_sales', 'figure');
        expect(def).toEqual(before);
        expect(definition).toEqual({
            ...before,
            metrics: { net_sales: { version: 3 } },
            layout: { rows: [{ blocks: ['intro'] }, { blocks: ['net_sales'] }] },
            blocks: { ...before.blocks, net_sales: definition.blocks[block] },
        });
        const again = add(definition, 'net_sales', 'time');
        expect(again.block).toBe('net_sales_2');
        expect(add(again.definition, 'net_sales', 'time').block).toBe('net_sales_3');
    });

    it('writes a figure, a chart and a table', () => {
        const def = empty(range('trailing_12_months'));
        const query = { metric: 'net_sales', window: { $param: 'range' } };
        expect(blockOf(add(def, 'net_sales', 'figure'))).toEqual({
            type: 'tiles',
            title: 'Net sales',
            query,
            tiles: [{ measure: 'net_sales' }],
        });
        // Whether more is good stays the metric's to say.
        expect(blockOf(add(def, 'net_sales', 'compared'))).toEqual({
            type: 'tiles',
            title: 'Net sales',
            query: { ...query, compare: 'previous' },
            tiles: [{ measure: 'net_sales', comparison: 'net_sales:previous', showPrevious: true }],
        });
        expect(blockOf(add(def, 'net_sales', 'time'))).toEqual({
            type: 'bar',
            title: 'Net sales by month',
            query: { ...query, bucket: 'month' },
            xLabel: 'Date',
            bucket: 'month',
            series: [{ column: 'net_sales' }],
        });
        expect(blockOf(add(def, 'net_sales', { split: 'region' }))).toEqual({
            type: 'table',
            title: 'Net sales by Region',
            query: { ...query, groupBy: ['region'], sort: [{ field: 'net_sales', dir: 'desc' }] },
            label: { column: 'region', label: 'Region' },
            columns: [{ column: 'net_sales' }, { column: 'net_sales', label: 'Share', show: 'share' }],
        });
    });

    it('gives a level shares only when all it counts is added', () => {
        const columns = (edit: (def: Json) => void) => {
            const level = part(openOrders, { ...usd, basis: 'booked' }, (def) => {
                def.dimensions = ['region'];
                edit(def);
            });
            const chosen = metricChoices(level, (field) => FIELDS[field]);
            const added = addMetricBlock(empty(), chosen, { split: 'region' }, words, at);
            return added.ok && (added.definition.blocks[added.block] as Json).columns;
        };
        expect(columns(() => undefined)).toHaveLength(2);
        for (const op of ['avg', 'min', 'max', 'count_distinct']) {
            expect(
                columns((def) => (def.measures[0].op = op)),
                op,
            ).toEqual([{ column: 'open_orders' }]);
        }
    });

    it('draws a ratio as a line, and gives no share of what doesn’t add up', () => {
        expect(blockOf(add(empty(), 'refund_rate', 'time')).type).toBe('line');
        for (const [name, split] of [
            ['refund_rate', 'channel'],
            ['buyers', 'region'],
        ] as const) {
            expect(blockOf(add(empty(), name, { split })).columns).toEqual([{ column: name }]);
        }
    });

    it('takes the step from the dates it opens on', () => {
        const steps = [
            { last_n: { count: 7, unit: 'day' } },
            { last_n: { count: 90, unit: 'day' } },
            'trailing_12_months',
        ] as const;
        expect(steps.map((opens) => blockOf(add(empty(range(opens)), 'net_sales', 'time')).bucket)).toEqual([
            'day',
            'week',
            'month',
        ]);
    });
});

describe('its dates', () => {
    const last90 = { last_n: { count: 90, unit: 'day' } };

    it('gives a dashboard without a date range one, and says so', () => {
        const added = add(empty(), 'net_sales', 'figure');
        expect(added.newRange).toEqual(last90);
        expect(added.definition.parameters).toEqual([
            { name: 'range', label: 'Date range', kind: 'window', default: last90, remember: 'url' },
        ]);
        expect(add(added.definition, 'net_sales', 'figure').newRange).toBeUndefined();
    });

    it('keeps its own where the dashboard can’t get one', () => {
        const other = { ...range('ytd').parameters[0]!, choices: ['ytd' as const] };
        const many = Array.from({ length: DASHBOARD_LIMITS.parameters }, (_, i) => ({ ...other, name: `p${i}` }));
        for (const parameters of [[other], many]) {
            const added = add(empty({ parameters }), 'net_sales', 'figure');
            expect(added.newRange).toBeUndefined();
            expect(added.definition.parameters).toEqual(parameters);
            expect(blockOf(added).query.window).toEqual(last90);
        }
    });

    it('gives a level none, and what divides by one dates that end today', () => {
        const level = add(empty(), 'open_orders', 'figure');
        expect(blockOf(level).query).toEqual({ metric: 'open_orders' });
        expect(level.definition.parameters).toBeUndefined();
        const opens = (def: WrittenDashboard) => blockOf(add(def, 'turnover', 'figure')).query.window;
        expect(opens(empty())).toEqual(last90);
        expect(opens(empty(range('ytd')))).toBe('ytd');
        expect(opens(empty(range('previous_month')))).toEqual(last90);
    });
});

describe('what is on the dashboard already', () => {
    it('keeps the version its other blocks use', () => {
        const def = empty({ metrics: { net_sales: { version: 2 } } });
        expect(versionOn(def, 'net_sales')).toBe(2);
        expect(versionOn(def, 'constructor')).toBeUndefined();
        expect(add(def, 'net_sales', 'figure').definition.metrics).toEqual({ net_sales: { version: 2 } });
    });

    it('says when it is full', () => {
        const names = (n: number) => Array.from({ length: n }, (_, i) => `b${i}`);
        const blocks = Object.fromEntries(names(DASHBOARD_LIMITS.blocks).map((name) => [name, {}]));
        const full = (def: WrittenDashboard) => addMetricBlock(def, choices('net_sales'), 'figure', words, at);
        expect(full(empty({ blocks }))).toEqual({ ok: false, full: 'blocks' });
        const metrics = Object.fromEntries(names(METRIC_REF_LIMITS.metrics).map((name) => [name, { version: 1 }]));
        expect(full(empty({ metrics }))).toEqual({ ok: false, full: 'metrics' });
        const { b0: _, ...others } = metrics;
        expect(full(empty({ metrics: { ...others, net_sales: { version: 1 } } })).ok).toBe(true);
    });

    /** A dashboard a save takes, of about so many bytes. */
    const filled = (bytes: number) => {
        const names = Array.from({ length: 30 }, (_, i) => `t${i}`);
        const def = (markdown: string) =>
            empty({
                layout: { rows: names.map((name) => ({ blocks: [name] })) },
                blocks: Object.fromEntries(names.map((name) => [name, { type: 'text', title: 'Note', markdown }])),
            });
        const written = def('x'.repeat(Math.floor((bytes - JSON.stringify(def('')).length) / names.length)));
        expect(checkDashboardDefinition(written).problems).toEqual([]);
        return written;
    };

    it('says when it would hold more text than a save takes', () => {
        const full = (bytes: number) => addMetricBlock(filled(bytes), choices('net_sales'), 'figure', words, at);
        expect(full(DASHBOARD_LIMITS.bytes - 100)).toEqual({ ok: false, full: 'size' });
        const fits = full(DASHBOARD_LIMITS.bytes - 2000);
        expect(fits.ok && problemsOf(fits.definition)).toEqual([]);
    });

    it('leaves to a save what only the server knows: the tables read, and the size with the metrics written out', () => {
        const codes = (def: WrittenDashboard) => problemsOf(def).map(({ code }) => code);
        const tables = Object.fromEntries(
            Array.from({ length: DASHBOARD_LIMITS.sources }, (_, i) => [`s${i}`, { dataset: 'd', table: `t${i}` }]),
        );
        expect(codes(add(empty({ sources: tables }), 'net_sales', 'figure').definition)).toContain('sources_max');
        const large = add(filled(DASHBOARD_LIMITS.bytes - 330), 'net_sales', 'figure').definition;
        expect(codes(large)).toContain('dashboard_too_large');
    });

    it('cuts a title that is too long', () => {
        const long = { ...choices('net_sales'), label: 'n'.repeat(DASHBOARD_LIMITS.title) };
        const added = addMetricBlock(empty(), long, { split: 'region' }, words, at);
        expect(added.ok && problemsOf(added.definition)).toEqual([]);
    });
});
