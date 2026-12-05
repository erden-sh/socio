import type { SpecColumn, SpecResult, SpecRow } from '../dataset-query/result.js';

/**
 * Made-up figures for the data blocks: the component gallery's blocks page,
 * the blocks' tests and native clients. A sales overview's and a
 * bookings dashboard's charts.
 */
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
        ...(i === 11 ? { partial: true as const } : {}),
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
        ...(i === spaceMonths.length - 1 ? { partial: true as const } : {}),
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
        ...(i === 5 ? { partial: true as const } : {}),
    })),
    { totals: { monthly: 251, annual: 122 } },
);
