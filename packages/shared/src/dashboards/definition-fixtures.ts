/**
 * Dashboard definitions and a run's answer for the contract tests the
 * server, the web client and Socio Mobile run (CB-452). Made-up names
 * and figures; the results are the blocks' fixtures (`./fixtures.ts`).
 */
import type { DashboardDetailResponse, DashboardRunResponse } from './api.js';
import { salesByMonth, salesByRegion, salesTiles, westByCategory } from './fixtures.js';

/** A sales overview of every block type, with a basis switch, a window parameter and two checks. */
export const salesDashboard = {
    schema: 1,
    title: 'Acme sales',
    description: 'Orders and payouts, by month and region.',
    timeZone: 'workspace',
    sources: {
        orders: {
            dataset: 'ds_orders',
            table: 'orders',
            verified: { field: 'status', op: 'is', value: 'settled' },
        },
        payouts: { dataset: 'ds_payouts', table: 'payouts' },
    },
    parameters: [
        {
            name: 'basis',
            label: 'Basis',
            kind: 'choice',
            choices: [
                { value: 'cash', label: 'Cash', help: 'Counts orders in the month they were paid.' },
                { value: 'accrual', label: 'Accrual', help: 'Counts orders in the month they were placed.' },
            ],
            default: 'cash',
        },
        {
            name: 'period',
            label: 'Period',
            kind: 'window',
            choices: ['trailing_12_months', 'ytd', 'previous_year'],
            default: 'trailing_12_months',
            remember: 'url',
        },
        {
            name: 'channel',
            label: 'Channel',
            kind: 'choice',
            choices: [
                { value: 'online', label: 'Online' },
                { value: 'in_store', label: 'In store' },
            ],
            default: 'online',
        },
    ],
    layout: {
        rows: [
            { blocks: ['kpis', 'health'], widths: [3, 1] },
            { blocks: ['by_month'] },
            { blocks: ['by_region', 'trend'], widths: [2, 1] },
            { blocks: ['checks', 'summary', 'gap_note'] },
            { blocks: ['notes'] },
        ],
    },
    blocks: {
        kpis: {
            type: 'tiles',
            title: 'This period',
            unverifiedWhen: ['payouts_match'],
            query: {
                source: 'orders',
                time: { field: { $switch: 'basis', cases: { cash: 'paid_on', accrual: 'placed_on' } } },
                window: { $param: 'period' },
                windows: ['previous_year'],
                measures: [
                    { name: 'net', op: 'sum', field: 'net' },
                    { name: 'orders', op: 'count' },
                    { name: 'average', expr: { div: ['net', 'orders'] } },
                ],
            },
            tiles: [
                {
                    measure: 'net',
                    label: 'Net sales',
                    comparison: 'net:previous_year',
                    highlight: true,
                    spark: { block: 'by_month', measure: 'net' },
                },
                {
                    measure: 'orders',
                    label: 'Orders',
                    comparison: 'orders:previous_year',
                    spark: { block: 'by_month', measure: 'orders' },
                },
                {
                    measure: 'average',
                    label: 'Average order',
                    comparison: 'average:previous_year',
                    warnWhen: { measure: 'kpis.average', lt: 50 },
                    spark: { block: 'by_month', measure: 'average' },
                },
            ],
        },
        health: { type: 'status', title: 'Data checks', checks: ['payouts_match', 'every_region'] },
        by_month: {
            type: 'bar',
            title: 'Net sales by month',
            stacked: true,
            table: 'by_region',
            query: {
                source: 'orders',
                time: {
                    field: { $switch: 'basis', cases: { cash: 'paid_on', accrual: 'placed_on' } },
                    bucket: 'month',
                },
                window: { $param: 'period' },
                measures: [
                    { name: 'online', op: 'sum', field: 'net', where: { field: 'channel', op: 'is', value: 'online' } },
                    {
                        name: 'in_store',
                        op: 'sum',
                        field: 'net',
                        where: { field: 'channel', op: 'is', value: 'in_store' },
                    },
                    // Not drawn here: the tiles' sparklines read them.
                    { name: 'net', op: 'sum', field: 'net' },
                    { name: 'orders', op: 'count' },
                    { name: 'average', expr: { div: ['net', 'orders'] } },
                ],
            },
            xLabel: 'Month',
            bucket: 'month',
            series: [
                { column: 'online', label: 'Online' },
                { column: 'in_store', label: 'In store' },
            ],
        },
        trend: {
            type: 'line',
            title: 'Online by month',
            query: { block: 'by_month' },
            xLabel: 'Month',
            bucket: 'month',
            series: [{ column: 'online', label: 'Online' }],
        },
        by_region: {
            type: 'table',
            title: 'By region',
            query: {
                source: 'orders',
                filter: { field: 'channel', op: 'is', value: { $param: 'channel' } },
                groupBy: [{ field: 'region' }],
                window: { $param: 'period' },
                windows: ['previous_year'],
                time: { field: 'paid_on' },
                measures: [
                    { name: 'orders', op: 'count' },
                    { name: 'net', op: 'sum', field: 'net' },
                ],
                totals: true,
            },
            label: { column: 'region', label: 'Region' },
            columns: [
                { column: 'orders', label: 'Orders' },
                { column: 'net', label: 'Net' },
                { column: 'net', label: 'Change', show: 'change', comparison: 'net:previous_year' },
            ],
            detail: {
                query: {
                    source: 'orders',
                    groupBy: [{ field: 'category' }],
                    window: { $param: 'period' },
                    time: { field: 'paid_on' },
                    measures: [{ name: 'net', op: 'sum', field: 'net' }],
                },
                label: { column: 'category', label: 'Category' },
            },
            showExcluded: true,
        },
        checks: {
            type: 'checks',
            title: 'Data confidence',
            checks: ['payouts_match', 'every_region'],
            gaps: ['no_region_date'],
        },
        summary: {
            type: 'text',
            title: 'Summary',
            markdown: 'Net sales were **{{ tile.kpis.net }}**; payouts differ by {{ check.payouts_match.difference }}.',
        },
        gap_note: {
            type: 'callout',
            title: 'Payouts',
            tone: 'warning',
            lead: "Payouts don't match orders yet.",
            visibleWhen: { check: 'payouts_match', is: 'fail' },
        },
        notes: {
            type: 'notes',
            title: 'How these numbers are built',
            markdown: 'Net is the order total less refunds.',
        },
    },
    checks: [
        {
            name: 'payouts_match',
            label: 'Payouts match orders',
            compare: {
                left: {
                    source: 'orders',
                    measure: { op: 'sum', field: 'net' },
                    time: { field: 'paid_on' },
                    window: 'previous_month',
                },
                right: {
                    source: 'payouts',
                    measure: { op: 'sum', field: 'amount' },
                    time: { field: 'paid_on' },
                    window: 'previous_month',
                },
                tolerance: { abs: 100, rel: 0.001 },
            },
        },
        {
            name: 'every_region',
            label: 'Every order has a region',
            count: { source: 'orders', where: { field: 'region', op: 'is_empty' }, expect: 'zero' },
        },
        {
            name: 'no_region_date',
            label: 'Orders without a paid date',
            severity: 'info',
            count: { source: 'orders', where: { field: 'paid_on', op: 'is_empty' }, expect: { lte: 1000 } },
        },
    ],
} as const;

/** The same dashboard with a block of a type no client knows yet, which reads as `unsupported`. */
export const futureBlockDashboard = {
    ...salesDashboard,
    layout: { rows: [...salesDashboard.layout.rows, { blocks: ['map'] }] },
    blocks: { ...salesDashboard.blocks, map: { type: 'map', title: 'Orders on a map', query: { source: 'orders' } } },
} as const;

const checkedAt = Date.UTC(2026, 11, 2, 15, 0);

/** A run of `salesDashboard` for a viewer who can't read the payouts dataset. */
export const salesRun: DashboardRunResponse = {
    schema: 1,
    version: 3,
    params: { basis: 'cash', period: 'trailing_12_months', channel: 'online' },
    timeZone: 'America/New_York',
    blocks: {
        kpis: { status: 'ok', result: salesTiles },
        by_month: { status: 'ok', result: salesByMonth },
        trend: { status: 'ok', result: salesByMonth },
        by_region: { status: 'ok', result: salesByRegion },
    },
    checks: [
        { name: 'payouts_match', label: 'Payouts match orders', status: 'unknown', reason: 'payouts', at: checkedAt },
        {
            name: 'every_region',
            label: 'Every order has a region',
            status: 'pass',
            rows: 18_204,
            unmatched: 0,
            at: checkedAt,
        },
        {
            name: 'no_region_date',
            label: 'Orders without a paid date',
            status: 'pass',
            severity: 'info',
            rows: 18_204,
            unmatched: 12,
            at: checkedAt,
        },
    ],
    at: checkedAt,
};

/** A table row's folded detail. */
export const salesDetail: DashboardDetailResponse = {
    schema: 1,
    version: 3,
    answer: { status: 'ok', result: westByCategory },
};
