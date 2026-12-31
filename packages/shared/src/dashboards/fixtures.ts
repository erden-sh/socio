import type { SpecColumn, SpecResult, SpecRow } from '../dataset-query/result.js';

/**
 * Made-up figures for the data blocks: the component gallery's blocks page,
 * the blocks' tests and native clients. A sales overview, a bookings
 * dashboard, and every state.
 */
import type { CheckResult } from './blocks.js';

const usd = { kind: 'currency', currency: 'USD', role: 'measure' } as const;

export function result(columns: SpecColumn[], rows: SpecRow[], extra: Partial<SpecResult> = {}): SpecResult {
    return {
        engine: 'sqlite',
        columns,
        rows,
        totals: null,
        truncated: false,
        timeZone: 'America/New_York',
        today: '2026-12-02',
        sourceRange: { from: '2025-01-01', to: '2026-12-02' },
        at: Date.UTC(2026, 11, 2, 15, 0),
        cached: false,
        ...extra,
    };
}

const months = ['01', '02', '03', '04', '05', '06', '07', '08', '09', '10', '11', '12'];
const online = [42_100, 39_800, 46_900, 47_800, 50_600, 48_200, 46_100, 50_900, 53_800, 58_900, 63_800, 2_900];
const store = [36_200, 34_100, 38_700, 38_600, 41_800, 41_600, 40_400, 42_300, 39_700, 39_900, 49_700, 1_800];
const wholesale = [17_400, 16_100, 20_200, 18_900, 21_100, 21_300, 18_200, 20_400, 23_000, 26_700, 29_100, 1_300];
const lastYear = [88_400, 83_900, 96_800, 98_300, 101_600, 101_000, 98_500, 101_200, 105_900, 110_200, 134_200, 4_400];
const sum = (values: number[]) => values.reduce((total, v) => total + v, 0);

/** Net sales by month, stacked by channel, against last year; December is partial. */
export const salesByMonth = result(
    [
        { name: 'month', kind: 'date', role: 'time' },
        { name: 'online', measure: 'online', ...usd },
        { name: 'in_store', measure: 'in_store', ...usd },
        { name: 'wholesale', measure: 'wholesale', ...usd },
        { name: 'net:previous_year', measure: 'net', window: 'previous_year', ...usd },
    ],
    months.map((m, i) => ({
        values: {
            month: `2026-${m}-01`,
            online: online[i]!,
            in_store: store[i]!,
            wholesale: wholesale[i]!,
            'net:previous_year': lastYear[i]!,
        },
        ...(i === 11 ? { partial: true as const, cut: [{ days: 2, of: 31 }] } : {}),
    })),
    {
        totals: {
            online: sum(online),
            in_store: sum(store),
            wholesale: sum(wholesale),
            'net:previous_year': sum(lastYear),
        },
    },
);

const net = online.map((v, i) => v + store[i]! + wholesale[i]!);

/** The tiles' answer: this period's totals and last year's, and the month's partial window. */
export const salesTiles = result(
    [
        { name: 'net', measure: 'net', ...usd },
        { name: 'net:previous_year', measure: 'net', window: 'previous_year', ...usd },
        { name: 'orders', measure: 'orders', kind: 'number', role: 'measure' },
        { name: 'orders:previous_year', measure: 'orders', window: 'previous_year', kind: 'number', role: 'measure' },
        { name: 'average', measure: 'average', ...usd },
        { name: 'average:previous_year', measure: 'average', window: 'previous_year', ...usd },
    ],
    [],
    {
        totals: {
            net: 1_418_240,
            'net:previous_year': 1_305_910,
            orders: 18_204,
            'orders:previous_year': 17_320,
            average: 77.91,
            'average:previous_year': 75.42,
        },
    },
);

export const salesThisMonth = result(
    [
        { name: 'net', measure: 'net', partial: true, ...usd },
        { name: 'net:previous_year', measure: 'net', window: 'previous_year', ...usd },
    ],
    [],
    {
        totals: { net: 8_140, 'net:previous_year': 7_600 },
        window: { label: 'this_month', from: '2026-12-01', to: '2026-12-02', partial: true },
    },
);

export const salesSpark = result(
    [{ name: 'net', measure: 'net', ...usd }],
    net.slice(0, 11).map((value) => ({ values: { net: value } })),
);

const regionColumns: SpecColumn[] = [
    { name: 'region', kind: 'select', role: 'group' },
    { name: 'orders', measure: 'orders', kind: 'number', role: 'measure' },
    { name: 'net', measure: 'net', ...usd },
    { name: 'net:previous_year', measure: 'net', window: 'previous_year', ...usd },
];

/** Sales by region, with a total, opening to categories. */
export const salesByRegion = result(
    regionColumns,
    [
        ['Northeast', 5_412, 431_060, 387_640],
        ['Southeast', 3_980, 296_420, 279_640],
        ['Midwest', 3_215, 238_170, 244_020],
        ['West', 4_106, 335_880, 292_330],
        ['Online only', 1_491, 116_710, 112_540],
    ].map(([region, orders, value, previous]) => ({
        key: String(region),
        values: { region, orders, net: value, 'net:previous_year': previous },
    })),
    { totals: { orders: 18_204, net: 1_418_240, 'net:previous_year': 1_316_170 } },
);

export const westByCategory = result(
    [{ name: 'category', kind: 'select', role: 'group' }, ...regionColumns.slice(1)],
    [
        ['Furniture', 1_302, 171_240, 142_940],
        ['Lighting', 1_488, 98_310, 87_690],
        ['Textiles', 1_316, 66_330, 62_340],
    ].map(([category, orders, value, previous]) => ({
        values: { category, orders, net: value, 'net:previous_year': previous },
    })),
);

const minute = 60_000;
const checkedAt = Date.UTC(2026, 11, 2, 15, 0) - 12 * minute;

export const salesChecks: CheckResult[] = [
    {
        name: 'orders_match',
        label: 'Orders match payments',
        status: 'pass',
        left: 142_600,
        right: 142_588,
        difference: 12,
        tolerance: 100,
        at: checkedAt,
    },
    { name: 'region', label: 'Every order has a region', status: 'pass', rows: 18_204, unmatched: 0, at: checkedAt },
    { name: 'refunds', label: 'Refunds point to an order', status: 'pass', rows: 441, unmatched: 0, at: checkedAt },
];

export const bookingsChecks: CheckResult[] = [
    {
        name: 'payouts_match',
        label: 'Payouts match charges',
        status: 'fail',
        left: 71_420,
        right: 69_110,
        difference: 2_310,
        tolerance: 100,
        at: checkedAt + 8 * minute,
    },
    {
        name: 'space',
        label: 'Every booking has a space',
        status: 'pass',
        rows: 1_126,
        unmatched: 0,
        at: checkedAt + 8 * minute,
    },
    {
        name: 'ledger',
        label: 'Invoices match the ledger',
        status: 'unknown',
        reason: 'Ledger is no longer available, or you don’t have access to it, so this check can’t run for you.',
        at: checkedAt + 8 * minute,
    },
];

const weeks = ['10-04', '10-11', '10-18', '10-25', '11-01', '11-08', '11-15', '11-22', '11-29'];
const thisQuarter = [14_200, 15_900, 15_100, 17_400, 17_000, 18_800, 19_600, 19_100, 6_100];
const lastQuarter = [12_900, 13_400, 14_000, 13_800, 15_200, 14_600, 16_100, 17_000, 17_600];

/** Booked revenue by week, this quarter against the previous one; the last week is partial. */
export const revenueByWeek = result(
    [
        { name: 'week', kind: 'date', role: 'time' },
        { name: 'revenue:this_quarter', measure: 'revenue', window: 'this_quarter', ...usd },
        { name: 'revenue:previous_quarter', measure: 'revenue', window: 'previous_quarter', ...usd },
    ],
    weeks.map((w, i) => ({
        values: {
            week: `2026-${w}`,
            'revenue:this_quarter': thisQuarter[i]!,
            'revenue:previous_quarter': lastQuarter[i]!,
        },
        ...(i === weeks.length - 1 ? { partial: ['this_quarter'] } : {}),
    })),
);

const spaceMonths = ['07', '08', '09', '10', '11', '12'];
const spaces = {
    studio_a: [115, 120, 122, 128, 131, 6],
    studio_b: [80, 88, 86, 95, 98, 5],
    rooftop: [60, 62, 60, 58, 20, 3],
    meeting_rooms: [100, 103, 101, 112, 128, 4],
};

export const bookingsBySpace = result(
    [
        { name: 'month', kind: 'date', role: 'time' },
        ...Object.keys(spaces).map((name) => ({
            name,
            measure: name,
            kind: 'number' as const,
            role: 'measure' as const,
        })),
    ],
    spaceMonths.map((m, i) => ({
        values: {
            month: `2026-${m}-01`,
            ...Object.fromEntries(Object.entries(spaces).map(([name, values]) => [name, values[i]!])),
        },
        ...(i === spaceMonths.length - 1 ? { partial: true as const, cut: [{ days: 2, of: 31 }] } : {}),
    })),
);

export const membersByMonth = result(
    [
        { name: 'month', kind: 'date', role: 'time' },
        { name: 'monthly', measure: 'monthly', kind: 'number', role: 'measure' },
        { name: 'annual', measure: 'annual', kind: 'number', role: 'measure' },
    ],
    [
        ['07', 42, 18],
        ['08', 47, 21],
        ['09', 51, 26],
        ['10', 49, 24],
        ['11', 58, 31],
        ['12', 4, 2],
    ].map(([m, monthly, annual], i) => ({
        values: { month: `2026-${m}-01`, monthly, annual },
        ...(i === 5 ? { partial: true as const, cut: [{ days: 2, of: 31 }] } : {}),
    })),
    { totals: { monthly: 251, annual: 122 } },
);

/** Payouts by week, with a partial week, a total, and unverified figures left out of it. */
export const payoutsByWeek = result(
    [
        { name: 'week', kind: 'date', role: 'time' },
        { name: 'charges', measure: 'charges', ...usd },
        { name: 'fees', measure: 'fees', ...usd },
        { name: 'refunds', measure: 'refunds', ...usd },
        { name: 'payout', measure: 'payout', ...usd },
    ],
    [
        ['2026-11-02', 16_240, -487, -320, 15_433],
        ['2026-11-09', 17_980, -539, 0, 17_441],
        ['2026-11-16', 18_310, -549, -150, 17_611],
        ['2026-11-23', 18_890, -567, -420, 17_903],
        ['2026-11-30', 3_120, -94, 0, 3_026],
    ].map(([week, charges, fees, refunds, payout], i) => ({
        values: { week, charges, fees, refunds, payout },
        ...(i === 4 ? { partial: true as const } : {}),
    })),
    {
        totals: { charges: 74_540, fees: -2_236, refunds: -890, payout: 71_414 },
        excluded: { rows: 3, value: { charges: null, fees: null, refunds: null, payout: 2_310 } },
    },
);

export const payoutsTile = result([{ name: 'payouts', measure: 'payouts', ...usd }], [], {
    totals: { payouts: 188_950 },
});

export const cashTile = result([{ name: 'cash', measure: 'cash', ...usd }], [], { totals: { cash: 18_400 } });

export const membersTile = result(
    [
        { name: 'members', measure: 'members', kind: 'number', role: 'measure' },
        {
            name: 'members:previous_month',
            measure: 'members',
            window: 'previous_month',
            kind: 'number',
            role: 'measure',
        },
    ],
    [],
    { totals: { members: 1_204, 'members:previous_month': 1_199 } },
);

export const occupancyTile = result(
    [
        { name: 'occupancy', measure: 'occupancy', kind: 'percent', role: 'measure' },
        {
            name: 'occupancy:previous_quarter',
            measure: 'occupancy',
            window: 'previous_quarter',
            kind: 'percent',
            role: 'measure',
        },
    ],
    [],
    { totals: { occupancy: 0.718, 'occupancy:previous_quarter': 0.739 } },
);

/** A cut-short answer: totals still count every row. */
export const truncatedTable = result(regionColumns.slice(0, 3), salesByRegion.rows.slice(0, 3), {
    totals: { orders: 18_204, net: 1_418_240 },
    truncated: true,
});
