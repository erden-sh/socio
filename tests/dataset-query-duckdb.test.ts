/**
 * The DuckDB compiler agrees with the SQLite one (CB-452, build step 6):
 * the same specs run over the same rows, once in a transactional table
 * (SQLite, `DataSpace.query`) and once in an analytical one (DuckDB, the
 * analytics process, `DataSpace.specAnalyticsQuery`), and must give the
 * same answer: windows and time zones, comparison windows with buckets,
 * running values, segments, totals, unverified rows, nulls, every filter
 * operator and sorts. Then what is DuckDB's alone: members' access through
 * the compiler only, its own per-viewer rate, and the timings hook.
 */
import { DuckDBInstance } from '@duckdb/node-api';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { FieldSetting } from '@socio/shared/dataset-query/kinds';
import type { SpecResult } from '@socio/shared/dataset-query/result';

import { DUCKDB } from '../src/server/dataspace/query-spec/duckdb.js';
import { SpecRunner, type SpecQueryTiming } from '../src/server/dataspace/query-spec/run.js';

import { PART_COLUMN, specFixture, type SpecTable } from './helpers/spec-fixture.js';

const NOW = Date.UTC(2026, 10, 20, 15); // Friday, November 20, 2026, 10:00 in New York
const NY = 'America/New_York';
const SYDNEY = 'Australia/Sydney';

const SETTINGS: FieldSetting[] = [
    { column: 'amount', kind: 'currency', settings: { currency: 'USD', minorUnits: true } },
    { column: 'event_on', kind: 'date' },
    { column: 'inferred_on', kind: 'date' },
    { column: 'held_on', kind: 'date' },
    {
        column: 'kind',
        kind: 'select',
        settings: {
            options: [
                { id: 'refund', label: 'Refund' },
                { id: 'charge', label: 'Charge' },
            ],
        },
    },
    { column: 'payer', kind: 'person' },
    {
        column: 'labels',
        kind: 'multi_select',
        settings: {
            options: [
                { id: 'vip', label: 'VIP' },
                { id: 'new', label: 'New' },
            ],
        },
    },
    {
        column: 'tags',
        kind: 'multi_select',
        settings: {
            options: [
                { id: 'vip', label: 'VIP' },
                { id: 'new', label: 'New' },
                { id: 'late', label: 'Late' },
            ],
        },
    },
];

const TABLE = (rows: Array<Record<string, unknown>>): SpecTable => ({
    name: 'payments',
    columns: [
        { name: 'id', type: 'INTEGER' },
        { name: 'paid_at', type: 'DATETIME' },
        { name: 'event_on', type: 'TEXT' },
        { name: 'inferred_on', type: 'TEXT' },
        { name: 'amount', type: 'INTEGER' },
        { name: 'kind', type: 'TEXT' },
        { name: 'description', type: 'TEXT' },
        { name: 'matched', type: 'BOOLEAN' },
        { name: 'payer', type: 'TEXT' },
        { name: 'seats', type: 'REAL' },
        { name: 'tags', type: 'JSON' },
        { name: 'fee', type: 'NUMERIC' },
        { name: 'labels', type: 'TEXT' },
        // A day: text in SQLite, a native DATE in the analytical copy.
        { name: 'held_on', type: 'TEXT', analyticalType: 'DATE' },
    ],
    rows: rows.map((r, i) => ({ id: i + 1, ...r })),
    settings: SETTINGS,
});

const ROWS: Array<Record<string, unknown>> = [
    {
        paid_at: '2025-12-10T12:00:00Z',
        amount: 100,
        kind: 'charge',
        description: 'Acme membership',
        matched: true,
        payer: 'ada',
        event_on: '2025-12-09',
        tags: ['vip'],
    },
    {
        paid_at: '2026-01-10T12:00:00Z',
        amount: 10,
        kind: 'charge',
        description: 'Event ticket',
        held_on: '0099-01-01',
        fee: 12.34,
        labels: 'vip',
        matched: false,
        payer: 'u_ben',
        inferred_on: '2026-01-09',
        tags: ['new', 'late'],
    },
    // November 1 at 03:00 UTC is still October 31 in New York, and November 1 in Sydney.
    {
        paid_at: '2026-11-01T03:00:00Z',
        amount: 5,
        kind: 'refund',
        description: 'Membership refund',
        matched: true,
        payer: 'ada',
        event_on: '2026-10-31',
        tags: [],
    },
    {
        paid_at: '2025-03-15T12:00:00Z',
        amount: 40,
        kind: 'charge',
        description: 'Membership, annual',
        matched: true,
        payer: 'u_cam',
        event_on: '2025-03-14',
        tags: ['vip', 'new'],
    },
    {
        paid_at: '2026-11-20T14:00:00Z',
        amount: 7,
        kind: 'charge',
        description: 'Workshop',
        held_on: '0100-01-01',
        fee: 20,
        labels: '["vip","new"]',
        matched: true,
        payer: 'ada',
        seats: 2,
    },
    // Around New York's clock change (November 1, 2026, 02:00 back to 01:00).
    {
        paid_at: '2026-11-01T05:30:00Z',
        amount: 3,
        kind: 'charge',
        description: 'ÉCOLE workshop',
        matched: false,
        payer: 'u_ben',
        seats: 1.5,
        tags: ['late'],
    },
    {
        paid_at: '2026-11-01T06:30:00Z',
        amount: -12,
        kind: 'refund',
        description: 'workshop refund',
        matched: true,
        payer: 'u_cam',
        seats: 0,
    },
    // Empties: no time, no amount, no kind, an empty description and payer.
    { amount: null, kind: null, description: '', payer: '', matched: null, labels: 'not json [' },
    { paid_at: '2026-06-30T23:30:00Z', amount: 0, kind: '', description: null, payer: null, seats: 3.25 },
    {
        paid_at: '2024-02-29T12:00:00Z',
        amount: 55,
        kind: 'charge',
        description: 'Leap day',
        held_on: '2024-02-29',
        fee: 0.5,
        labels: '',
        payer: 'ada',
        tags: ['vip'],
    },
];

let sqlite: Awaited<ReturnType<typeof specFixture>>;
let duck: Awaited<ReturnType<typeof specFixture>>;
const timings: SpecQueryTiming[] = [];
beforeAll(async () => {
    sqlite = await specFixture([TABLE(ROWS)], { now: () => NOW });
    duck = await specFixture(
        [TABLE(ROWS)],
        { now: () => NOW, onQuery: (t) => timings.push(t), analyticalPerMinute: 100_000 },
        {},
        { engine: 'duckdb' },
    );
}, 120_000);
afterAll(() => {
    sqlite?.close();
    duck?.close();
});

/** An answer without what differs by engine or run: the engine, its time and the cache flag. */
function comparable(r: SpecResult) {
    const { engine: _e, at: _a, cached: _c, ...rest } = r;
    return rest;
}

/** Runs a spec on both engines; the answers must be the same. */
async function both(spec: Record<string, unknown>) {
    const [a, b] = [await sqlite.run(spec), await duck.run(spec)];
    expect(a.engine).toBe('sqlite');
    expect(b.engine).toBe('duckdb');
    return { a, b };
}

const sum = { name: 'gross', op: 'sum', field: 'amount' } as const;
const count = { name: 'n', op: 'count' } as const;

/** Aggregates: the whole answer must match, columns, rows, totals and all. */
const AGGREGATES: Array<[string, Record<string, unknown>]> = [
    [
        'trailing 12 months by month in New York',
        {
            time: { field: 'paid_at', bucket: 'month' },
            window: 'trailing_12_months',
            measures: [sum, count],
            timeZone: NY,
        },
    ],
    [
        'the same in Sydney (decision 13: the spec’s zone decides the months)',
        {
            time: { field: 'paid_at', bucket: 'month' },
            window: 'trailing_12_months',
            measures: [sum, count],
            timeZone: SYDNEY,
        },
    ],
    [
        'days across New York’s clock change',
        {
            time: { field: 'paid_at', bucket: 'day' },
            window: { between: ['2026-10-30', '2026-11-02'] },
            measures: [sum, count],
            timeZone: NY,
        },
    ],
    [
        'weeks from Monday, quarters and years',
        {
            time: { field: 'paid_at', bucket: 'week' },
            window: { between: ['2026-10-01', '2026-11-30'] },
            measures: [sum],
            timeZone: NY,
        },
    ],
    [
        'quarters, all time, filled',
        { time: { field: 'paid_at', bucket: 'quarter' }, measures: [sum, count], timeZone: NY },
    ],
    [
        'years, not filled',
        { time: { field: 'paid_at', bucket: 'year' }, measures: [sum], fill: false, timeZone: SYDNEY },
    ],
    [
        'a running value reads the source range: 100 in December carries into January',
        {
            time: { field: 'paid_at', bucket: 'month' },
            window: { between: ['2026-01-01', '2026-03-31'] },
            measures: [sum, { name: 'balance', running: { of: 'gross' } }],
            timeZone: NY,
        },
    ],
    [
        'running values from the window and from a date inside a bucket',
        {
            time: { field: 'paid_at', bucket: 'month' },
            window: { between: ['2026-01-15', '2026-11-30'] },
            measures: [
                sum,
                { name: 'w', running: { of: 'gross', from: 'window' } },
                { name: 'd', running: { of: 'gross', from: '2025-12-15' } },
            ],
            timeZone: NY,
        },
    ],
    [
        'a running balance over two running sums',
        {
            time: { field: 'paid_at', bucket: 'month' },
            window: { between: ['2026-10-01', '2026-11-30'] },
            measures: [
                { name: 'in', op: 'sum', field: 'amount', where: { field: 'kind', op: 'is', value: 'charge' } },
                { name: 'out', op: 'sum', field: 'amount', where: { field: 'kind', op: 'is', value: 'refund' } },
                { name: 'running_in', running: { of: 'in' } },
                { name: 'running_out', running: { of: 'out' } },
                { name: 'balance', expr: { sub: ['running_in', 'running_out'] } },
            ],
            timeZone: NY,
        },
    ],
    [
        'a running value following a grouped select, in option order',
        { groupBy: [{ field: 'kind' }], measures: [sum, { name: 'cum', running: { of: 'gross', order: 'kind' } }] },
    ],
    [
        'this year vs last year, by month',
        {
            time: { field: 'paid_at', bucket: 'month' },
            windows: ['ytd', 'previous_year'],
            measures: [sum, count],
            timeZone: NY,
        },
    ],
    [
        'comparison windows with running values per window and totals',
        {
            time: { field: 'paid_at', bucket: 'month' },
            windows: ['ytd', 'previous_year'],
            measures: [sum, { name: 'cum', running: { of: 'gross', from: 'window' } }],
            totals: true,
            timeZone: SYDNEY,
        },
    ],
    [
        'comparison windows grouped, not filled, sorted by a measure',
        {
            time: { field: 'paid_at', bucket: 'quarter' },
            windows: ['ytd', 'previous_year'],
            groupBy: [{ field: 'kind' }],
            measures: [sum],
            totals: true,
            fill: false,
            sort: [{ field: 'gross', dir: 'desc' }],
            timeZone: NY,
        },
    ],
    [
        'comparison windows without a bucket (a tile)',
        { time: { field: 'paid_at' }, windows: ['ytd', 'previous_year', 'trailing_12_months'], measures: [sum, count] },
    ],
    [
        'segments: first rule wins, the rest go to other, ASCII case folding',
        {
            groupBy: [{ segment: 'category' }],
            segments: {
                name: 'category',
                field: 'description',
                rules: [
                    { label: 'Refunds', when: { field: 'description', op: 'contains', value: 'REFUND' } },
                    { label: 'Workshops', when: { field: 'description', op: 'starts_with', value: 'work' } },
                    { label: 'Schools', when: { field: 'description', op: 'contains', value: 'école' } },
                ],
                other: 'Other',
            },
            measures: [sum, count],
            totals: true,
        },
    ],
    [
        'selects in option order with empty last, numbers by step (negatives too), checkboxes',
        { groupBy: [{ field: 'amount', bucket: { step: 50 } }], measures: [count] },
    ],
    ['groups by a select', { groupBy: [{ field: 'kind' }], measures: [count, sum], totals: true }],
    ['groups by a checkbox', { groupBy: [{ field: 'matched' }], measures: [count] }],
    [
        'groups by a person',
        { groupBy: [{ field: 'payer' }], measures: [count, { name: 'p', op: 'count_distinct', field: 'payer' }] },
    ],
    [
        'derived measures: null on zero, null stays null, averages and extremes',
        {
            groupBy: [{ field: 'kind' }],
            measures: [
                { name: 'refunds', op: 'sum', field: 'amount', where: { field: 'kind', op: 'is', value: 'refund' } },
                sum,
                { name: 'share', expr: { div: ['refunds', 'gross'] } },
                { name: 'zero', expr: { div: ['gross', 0] } },
                { name: 'avg_seats', op: 'avg', field: 'seats' },
                { name: 'first', op: 'min', field: 'paid_at' },
                { name: 'last_event', op: 'max', field: 'event_on' },
                { name: 'most', op: 'max', field: 'amount' },
            ],
            totals: true,
        },
    ],
    [
        'unverified rows: marked per group, out of totals and derived measures, reported',
        {
            source: { verified: { field: 'matched', op: 'is', value: true } },
            groupBy: [{ field: 'kind' }],
            measures: [sum, { name: 'net', expr: { mul: ['gross', 1] } }],
            totals: true,
        },
    ],
    [
        'two groupings: subtotals by each',
        {
            time: { field: 'paid_at', bucket: 'year' },
            groupBy: [{ field: 'kind' }],
            measures: [sum],
            totals: true,
            fill: false,
            timeZone: NY,
        },
    ],
    [
        'a fallback date and its coverage',
        {
            time: { field: { coalesce: ['event_on', 'inferred_on'] }, bucket: 'year' },
            window: { between: ['2025-01-01', '2026-12-31'] },
            measures: [sum],
            fill: false,
        },
    ],
    [
        'a measure sort with empties first',
        {
            groupBy: [{ field: 'payer' }],
            measures: [{ name: 's', op: 'sum', field: 'seats' }],
            sort: [{ field: 's', dir: 'asc', empty: 'first' }],
        },
    ],
    [
        'a filtered aggregate with a relative window',
        {
            filter: { all: [{ field: 'paid_at', op: 'within', value: { relative: 'past', count: 30, unit: 'day' } }] },
            measures: [sum, count],
            timeZone: NY,
        },
    ],
    [
        'constants multiply as numbers, never overflowing an integer',
        {
            groupBy: [{ field: 'kind' }],
            measures: [
                sum,
                { name: 'big', expr: { mul: [50000, 50000] } },
                { name: 'scaled', expr: { mul: ['gross', 1e20] } },
            ],
        },
    ],
    [
        'native DATE days by year, years before 0100 left out',
        {
            time: { field: 'held_on', bucket: 'year' },
            measures: [count, { name: 'first', op: 'min', field: 'held_on' }],
            fill: false,
            totals: true,
        },
    ],
    ['groups by a native DATE', { groupBy: [{ field: 'held_on' }], measures: [count] }],
    [
        'decimals: sums, averages and groups by step',
        {
            groupBy: [{ field: 'fee', bucket: { step: 10 } }],
            measures: [
                { name: 'fees', op: 'sum', field: 'fee' },
                { name: 'avg_fee', op: 'avg', field: 'fee' },
            ],
            totals: true,
        },
    ],
    [
        'a list filter inside a measure',
        {
            measures: [
                { name: 'vip', op: 'sum', field: 'amount', where: { field: 'tags', op: 'has_any_of', value: ['vip'] } },
                { name: 'untagged', op: 'count', where: { field: 'tags', op: 'is_empty' } },
            ],
        },
    ],
];

describe('the same answer from SQLite and DuckDB: aggregates', () => {
    it.each(AGGREGATES)('%s', async (_name, spec) => {
        const source = spec.source ? { source: { dataset: '', table: 'payments', ...(spec.source as object) } } : {};
        const withSource = (f: typeof sqlite) =>
            source.source ? { ...spec, source: { ...source.source, dataset: f.dataset.id } } : spec;
        const a = await sqlite.run(withSource(sqlite));
        const b = await duck.run(withSource(duck));
        expect(b.engine).toBe('duckdb');
        expect(comparable(b)).toEqual(comparable(a));
        expect(b.rows.length + (b.totals ? 1 : 0)).toBeGreaterThan(0);
    });
});

/** Every operator of every kind, as a view's filter: the same rows in the same order. */
const FILTERS: Array<Record<string, unknown>> = [
    { field: 'description', op: 'is', value: 'WORKSHOP' },
    { field: 'description', op: 'is_not', value: 'workshop' },
    { field: 'description', op: 'contains', value: 'Ship' },
    { field: 'description', op: 'not_contains', value: 'ship' },
    { field: 'description', op: 'starts_with', value: 'acme' },
    { field: 'description', op: 'ends_with', value: 'REFUND' },
    { field: 'description', op: 'contains', value: 'école' },
    { field: 'description', op: 'is_empty' },
    { field: 'description', op: 'is_not_empty' },
    { field: 'description', op: 'is', value: '' },
    { field: 'amount', op: 'eq', value: 10 },
    { field: 'amount', op: 'neq', value: 10 },
    { field: 'amount', op: 'lt', value: 5 },
    { field: 'amount', op: 'lte', value: 5 },
    { field: 'amount', op: 'gt', value: 7 },
    { field: 'amount', op: 'gte', value: 7 },
    { field: 'amount', op: 'between', value: [0, 40] },
    { field: 'amount', op: 'is_empty' },
    { field: 'seats', op: 'is_not_empty' },
    { field: 'seats', op: 'gt', value: 1.4 },
    { field: 'matched', op: 'is', value: true },
    { field: 'matched', op: 'is', value: false },
    { field: 'event_on', op: 'is', value: '2026-10-31' },
    { field: 'event_on', op: 'before', value: '2026-01-01' },
    { field: 'event_on', op: 'on_or_after', value: '2025-12-09' },
    { field: 'event_on', op: 'between', value: ['2025-01-01', '2025-12-31'] },
    { field: 'event_on', op: 'within', value: { period: 'this_year' } },
    { field: 'event_on', op: 'is_empty' },
    { field: 'paid_at', op: 'is', value: '2026-10-31' },
    { field: 'paid_at', op: 'is', value: 'today' },
    { field: 'paid_at', op: 'after', value: '2026-10-31' },
    { field: 'paid_at', op: 'on_or_before', value: '2026-11-01' },
    { field: 'paid_at', op: 'before', value: '2026-11-01T01:30' },
    { field: 'paid_at', op: 'between', value: ['2026-01-01', '2026-11-01'] },
    { field: 'paid_at', op: 'within', value: { relative: 'past', count: 3, unit: 'month' } },
    { field: 'paid_at', op: 'is_not_empty' },
    { field: 'kind', op: 'is', value: 'charge' },
    { field: 'kind', op: 'is_not', value: 'charge' },
    { field: 'kind', op: 'is_any_of', value: ['charge', 'refund'] },
    { field: 'kind', op: 'is_none_of', value: ['refund'] },
    { field: 'kind', op: 'is_empty' },
    { field: 'payer', op: 'is', value: { $me: true } },
    { field: 'payer', op: 'is_any_of', value: ['ada', 'u_cam'] },
    { field: 'payer', op: 'is_none_of', value: ['ada'] },
    { field: 'payer', op: 'is_not_empty' },
    { field: 'tags', op: 'has_any_of', value: ['vip', 'late'] },
    { field: 'tags', op: 'has_all_of', value: ['vip', 'new'] },
    { field: 'tags', op: 'has_none_of', value: ['vip'] },
    { field: 'tags', op: 'is_empty' },
    { field: 'tags', op: 'is_not_empty' },
    { field: 'labels', op: 'has_any_of', value: ['vip'] },
    { field: 'labels', op: 'has_all_of', value: ['vip', 'new'] },
    { field: 'labels', op: 'has_none_of', value: ['new'] },
    { field: 'labels', op: 'is_empty' },
    { field: 'fee', op: 'gte', value: 12.34 },
    { field: 'fee', op: 'is_empty' },
    // A native DATE before year 0100 is no day, as stored text isn't.
    { field: 'held_on', op: 'is_not_empty' },
    { field: 'held_on', op: 'before', value: '2000-01-01' },
    { field: 'held_on', op: 'between', value: ['0100-01-01', '2024-12-31'] },
    // Whole numbers past BIGINT bind as numbers, as in SQLite.
    { field: 'seats', op: 'lt', value: 1e20 },
    { field: 'amount', op: 'gt', value: -1e20 },
];

const ids = (r: SpecResult) => r.rows.map((row) => row.values.id);

describe('the same answer from SQLite and DuckDB: views', () => {
    it.each(FILTERS.map((f) => [`${String(f.field)} ${String(f.op)} ${JSON.stringify(f.value ?? '')}`, f]))(
        'filter: %s',
        async (_name, filter) => {
            const spec = { filter: { all: [filter] }, sort: [{ field: 'id', dir: 'asc' }], timeZone: NY };
            const { a, b } = await both(spec);
            expect(ids(b)).toEqual(ids(a));
        },
    );

    it.each([
        ['amount', 'asc'],
        ['amount', 'desc'],
        ['seats', 'desc'],
        ['paid_at', 'asc'],
        ['paid_at', 'desc'],
        ['event_on', 'asc'],
        ['kind', 'asc'],
        ['kind', 'desc'],
        ['payer', 'asc'],
        ['payer', 'desc'],
        ['description', 'asc'],
        ['description', 'desc'],
        ['matched', 'desc'],
    ] as const)('sorts by %s %s, empties last and first', async (field, dir) => {
        for (const empty of ['last', 'first'] as const) {
            const { a, b } = await both({
                sort: [
                    { field, dir, empty },
                    { field: 'id', dir: 'asc' },
                ],
            });
            expect(ids(b)).toEqual(ids(a));
        }
    });

    it('shows the same fields, groups, segments and totals', async () => {
        const spec = {
            groupBy: [{ field: 'paid_at', bucket: 'month' }],
            segments: {
                name: 'category',
                field: 'description',
                rules: [{ label: 'Refunds', when: { field: 'description', op: 'contains', value: 'refund' } }],
                other: 'Other',
            },
            window: { between: ['2025-01-01', '2026-12-31'] },
            time: { field: 'paid_at' },
            sort: [{ field: 'id', dir: 'asc' }],
            totals: true,
            timeZone: NY,
        };
        const { a, b } = await both(spec);
        expect(b.columns.filter((c) => c.name !== PART_COLUMN).map((c) => c.name)).toEqual(
            a.columns.map((c) => c.name),
        );
        const shown = (r: SpecResult) =>
            r.rows.map((row) => [
                row.values.id,
                row.values['paid_at:month'],
                row.values.category,
                row.values.amount,
                row.values.fee,
            ]);
        expect(shown(b)).toEqual(shown(a));
        expect(b.totals).toEqual(a.totals);
        expect(b.window).toEqual(a.window);
        // Decimals come back as numbers, as SQLite's do, not as exact text.
        expect(b.rows.map((row) => row.values.fee).filter((fee) => fee !== null)).toEqual([12.34, 20]);
        // Analytical rows have no key column: their place in the scan.
        expect(new Set(b.rows.map((row) => row.key)).size).toBe(b.rows.length);
    });
});

describe('analytical tables through the compiler only (decision 5)', () => {
    it('answers anyone who may read the dataset, as them, and no one else', async () => {
        // Ana administers the workspace dataset; Ben reads no Space it is in.
        await expect(duck.run({ measures: [count] }, { as: 'u_ben' })).rejects.toMatchObject({ status: 404 });
        const spaceId = duck.space['options'].workspace.spaces()[0]?.id as string | undefined;
        expect(spaceId).toBeTruthy();
        duck.space['db']
            .prepare('UPDATE data_datasets SET sharedSpaceId = ? WHERE id = ?')
            .run(spaceId!, duck.dataset.id);
        const asBen = await duck.run(
            { measures: [count], filter: { all: [{ field: 'payer', op: 'is', value: { $me: true } }] } },
            { as: 'u_ben' },
        );
        expect(asBen.engine).toBe('duckdb');
        expect(asBen.totals).toBeNull();
        expect(asBen.rows[0]!.values.n).toBe(2);
        // The raw DuckDB route stays plugins' and admins' alone.
        await expect(
            duck.space.analyticsQuery(
                { kind: 'user', userId: 'u_ben' },
                duck.dataset.id,
                'SELECT count(*) FROM payments',
            ),
        ).rejects.toMatchObject({ status: 403 });
    });

    it('counts the rows that still use a removed option in an analytical table', async () => {
        const options = [
            { id: 'vip', label: 'VIP', color: 'blue' },
            { id: 'new', label: 'New', color: 'green' },
            { id: 'late', label: 'Late', color: 'red' },
        ];
        const save = (body: Record<string, unknown>) =>
            duck.space.saveFieldSetting('u_ana', duck.dataset.id, 'payments', 'tags', {
                schema: 1,
                kind: 'multi_select',
                ...body,
            });
        expect(await save({ settings: { options }, baseVersion: 0 })).toMatchObject({ ok: true });
        expect(await save({ settings: { options: options.slice(2) }, baseVersion: 1 })).toMatchObject({
            ok: false,
            status: 409,
            refusal: {
                code: 'options_in_use',
                inUse: [
                    { id: 'vip', rows: 3 },
                    { id: 'new', rows: 2 },
                ],
            },
        });
        // Text cells too: a select's plain values and a multi-select's lists, beside text that isn't JSON.
        const kinds = [
            { id: 'refund', label: 'Refund', color: 'blue' },
            { id: 'charge', label: 'Charge', color: 'green' },
        ];
        const saveText = (field: string, kind: string, body: Record<string, unknown>) =>
            duck.space.saveFieldSetting('u_ana', duck.dataset.id, 'payments', field, { schema: 1, kind, ...body });
        expect(await saveText('kind', 'select', { settings: { options: kinds }, baseVersion: 0 })).toMatchObject({
            ok: true,
        });
        expect(
            await saveText('kind', 'select', { settings: { options: kinds.slice(1) }, baseVersion: 1 }),
        ).toMatchObject({
            status: 409,
            refusal: { code: 'options_in_use', inUse: [{ id: 'refund', rows: 2 }] },
        });
        const labels = options.slice(0, 2);
        expect(
            await saveText('labels', 'multi_select', { settings: { options: labels }, baseVersion: 0 }),
        ).toMatchObject({
            ok: true,
        });
        expect(await saveText('labels', 'multi_select', { settings: { options: [] }, baseVersion: 1 })).toMatchObject({
            status: 409,
            refusal: {
                code: 'options_in_use',
                inUse: [
                    { id: 'vip', rows: 2 },
                    { id: 'new', rows: 1 },
                ],
            },
        });
        // Confirmed, the setting is saved and the rows keep their values.
        expect(
            await save({ settings: { options: options.slice(2) }, baseVersion: 1, confirmRemovedOptions: true }),
        ).toMatchObject({ ok: true });
    });

    it('limits runs on analytical tables per viewer, apart from SQLite’s rate', async () => {
        const g = await specFixture(
            [TABLE(ROWS.slice(0, 2))],
            { now: () => NOW, analyticalPerMinute: 2 },
            {},
            { engine: 'duckdb' },
        );
        try {
            await g.run({ measures: [count] });
            await g.run({ measures: [sum] });
            await expect(g.run({ measures: [count, sum] })).rejects.toMatchObject({
                status: 429,
                code: 'dataspace.query_rate_limited',
            });
        } finally {
            g.close();
        }
    }, 60_000);

    it('multiplies measures past BIGINT as SQLite does, never overflowing', async () => {
        const spec = {
            measures: [
                { name: 'largest', op: 'max', field: 'amount' },
                { name: 'squared', expr: { mul: ['largest', 'largest'] } },
                { name: 'sum', expr: { add: ['squared', 'squared'] } },
                { name: 'gap', expr: { sub: ['largest', 'squared'] } },
                { name: 'ratio', expr: { div: ['squared', 'largest'] } },
            ],
            totals: true,
        };
        const rows = [{ paid_at: '2026-01-10T12:00:00Z', amount: 5_000_000_000 }];
        const a = await specFixture([TABLE(rows)], { now: () => NOW });
        const b = await specFixture([TABLE(rows)], { now: () => NOW }, {}, { engine: 'duckdb' });
        // Integers stay exact where SQLite keeps them exact: 1e16 + 1 - 1e16 is 1, not 0.
        const exact = {
            measures: [
                { name: 'largest', op: 'max', field: 'amount' },
                { name: 'n', op: 'count' },
                { name: 'square', expr: { mul: ['largest', 'largest'] } },
                { name: 'one', expr: { sub: [{ add: ['square', 'n'] }, 'square'] } },
                { name: 'scaled', expr: { mul: ['largest', 2] } },
            ],
        };
        const small = [{ paid_at: '2026-01-10T12:00:00Z', amount: 100_000_000 }];
        const c = await specFixture([TABLE(small)], { now: () => NOW });
        const d = await specFixture([TABLE(small)], { now: () => NOW }, {}, { engine: 'duckdb' });
        try {
            const [x, y] = [await a.run(spec), await b.run(spec)];
            expect(y.rows[0]!.values.squared).toBe(25_000_000_000_000_000_000);
            expect(comparable(y)).toEqual(comparable(x));
            const [p, q] = [await c.run(exact), await d.run(exact)];
            expect(p.rows[0]!.values.one).toBe(1);
            expect(comparable(q)).toEqual(comparable(p));
        } finally {
            a.close();
            b.close();
            c.close();
            d.close();
        }
    }, 60_000);

    it('compares integers past 2^53 exactly, as SQLite does', async () => {
        // 2^53 + 1 is not a JS number: written as text, stored as an integer, compared with 2^53.
        const rows = [
            { id: 1, paid_at: '2026-01-10T12:00:00Z', amount: '9007199254740993' },
            { id: 2, paid_at: '2026-01-10T12:00:00Z', amount: 9_007_199_254_740_992 },
        ];
        const a = await specFixture([TABLE(rows)], { now: () => NOW });
        const b = await specFixture([TABLE(rows)], { now: () => NOW }, {}, { engine: 'duckdb' });
        try {
            for (const op of ['eq', 'neq', 'gt', 'lt', 'gte', 'lte']) {
                const spec = {
                    measures: [{ name: 'n', op: 'count' }],
                    filter: { all: [{ field: 'amount', op, value: 9_007_199_254_740_992 }] },
                };
                const [x, y] = [await a.run(spec), await b.run(spec)];
                expect(comparable(y), op).toEqual(comparable(x));
            }
            const eq = await b.run({
                measures: [{ name: 'n', op: 'count' }],
                filter: { all: [{ field: 'amount', op: 'eq', value: 9_007_199_254_740_992 }] },
            });
            expect(eq.rows[0]!.values.n).toBe(1);
        } finally {
            a.close();
            b.close();
        }
    }, 60_000);

    it('reads floating-point list items as SQLite spells them', async () => {
        const rows = [
            { id: 1, paid_at: '2026-01-10T12:00:00Z', labels: '[0.000001]' },
            { id: 2, paid_at: '2026-01-10T12:00:00Z', labels: '[0.1, 2.5]' },
            { id: 3, paid_at: '2026-01-10T12:00:00Z', labels: '[0.30000000000000004]' },
            { id: 4, paid_at: '2026-01-10T12:00:00Z', labels: '[1e20, 1234567890123456.5]' },
            { id: 5, paid_at: '2026-01-10T12:00:00Z', labels: '[0.3333333333333333, 7]' },
        ];
        const spellings = [
            ['1.0e-06'],
            ['1e-06', '0.000001'],
            ['0.1', '2.5'],
            ['0.30000000000000004', '0.3'],
            ['1.0e+20', '1e+20'],
            ['1234567890123456.5', '1.2345678901234565e+15'],
            ['0.33333333333333331', '0.33333333333333332', '0.3333333333333333'],
            ['7', '7.0'],
        ];
        // Every spelling an option, so a filter may ask for it.
        const table = {
            ...TABLE(rows),
            settings: SETTINGS.map((f) =>
                f.column === 'labels'
                    ? { ...f, settings: { options: spellings.flat().map((id) => ({ id, label: id })) } }
                    : f,
            ),
        };
        const a = await specFixture([table], { now: () => NOW });
        const b = await specFixture([table], { now: () => NOW }, {}, { engine: 'duckdb' });
        try {
            for (const op of ['has_any_of', 'has_all_of', 'has_none_of']) {
                for (const value of spellings) {
                    const spec = {
                        filter: { all: [{ field: 'labels', op, value }] },
                        sort: [{ field: 'id', dir: 'asc' }],
                    };
                    const [x, y] = [await a.run(spec), await b.run(spec)];
                    expect(ids(y), `${op} ${value.join(' ')}`).toEqual(ids(x));
                }
            }
            const exp = await b.run({ filter: { all: [{ field: 'labels', op: 'has_any_of', value: ['1.0e-06'] }] } });
            expect(ids(exp)).toEqual([1]);
        } finally {
            a.close();
            b.close();
        }
    }, 60_000);

    it('reads whole DECIMAL columns exactly, as SQLite reads integers', async () => {
        const table: SpecTable = {
            name: 'ledger',
            columns: [
                { name: 'id', type: 'INTEGER' },
                { name: 'units', type: 'NUMERIC', analyticalType: 'DECIMAL(18,0)' },
                { name: 'wide', type: 'NUMERIC', analyticalType: 'DECIMAL(30,0)' },
            ],
            rows: [
                { id: 1, units: '9007199254740993', wide: '9007199254740993' },
                { id: 2, units: '9007199254740992', wide: '9007199254740992' },
                { id: 3, units: '-5', wide: '7' },
            ],
        };
        const a = await specFixture([table], { now: () => NOW });
        const b = await specFixture([table], { now: () => NOW }, {}, { engine: 'duckdb' });
        try {
            for (const field of ['units', 'wide']) {
                for (const op of ['eq', 'neq', 'gt', 'lt']) {
                    const spec = {
                        filter: { all: [{ field, op, value: 9_007_199_254_740_992 }] },
                        sort: [{ field: 'id', dir: 'asc' }],
                    };
                    const [x, y] = [await a.run(spec), await b.run(spec)];
                    expect(ids(y), `${field} ${op}`).toEqual(ids(x));
                    const cells = (r: SpecResult) => r.rows.map((row) => [row.values.units, row.values.wide]);
                    expect(cells(y)).toEqual(cells(x));
                }
                const spec = {
                    measures: [
                        { name: 'low', op: 'min', field },
                        { name: 'high', op: 'max', field },
                        { name: 'total', op: 'sum', field },
                    ],
                };
                const [x, y] = [await a.run(spec), await b.run(spec)];
                expect(y.rows[0]!.values.high).toBe('9007199254740993');
                expect(comparable(y)).toEqual(comparable(x));
            }
            const eq = await b.run({ filter: { all: [{ field: 'units', op: 'eq', value: 9_007_199_254_740_992 }] } });
            expect(ids(eq)).toEqual([2]);
        } finally {
            a.close();
            b.close();
        }
    }, 60_000);

    it('reads a JSON cell that is no array as one item, its text', async () => {
        const rows = [
            { id: 1, paid_at: '2026-01-10T12:00:00Z', tags: '"vip"' },
            { id: 2, paid_at: '2026-01-10T12:00:00Z', tags: '{"x":1}' },
            { id: 3, paid_at: '2026-01-10T12:00:00Z', tags: '["vip"]' },
            { id: 4, paid_at: '2026-01-10T12:00:00Z', tags: '7' },
        ];
        const a = await specFixture([TABLE(rows)], { now: () => NOW });
        const b = await specFixture([TABLE(rows)], { now: () => NOW }, {}, { engine: 'duckdb' });
        try {
            for (const filter of [
                { field: 'tags', op: 'has_any_of', value: ['vip'] },
                { field: 'tags', op: 'has_all_of', value: ['vip'] },
                { field: 'tags', op: 'has_none_of', value: ['vip'] },
                { field: 'tags', op: 'is_empty' },
                { field: 'tags', op: 'is_not_empty' },
            ]) {
                const spec = { filter: { all: [filter] }, sort: [{ field: 'id', dir: 'asc' }] };
                const [x, y] = [await a.run(spec), await b.run(spec)];
                expect(ids(y), `${filter.op}`).toEqual(ids(x));
            }
            const any = await b.run({
                filter: { all: [{ field: 'tags', op: 'has_any_of', value: ['vip'] }] },
                sort: [{ field: 'id', dir: 'asc' }],
            });
            expect(ids(any)).toEqual([3]);
            const empty = await b.run({ filter: { all: [{ field: 'tags', op: 'is_empty' }] } });
            expect(ids(empty)).toEqual([]);
        } finally {
            a.close();
            b.close();
        }
        // A column of DuckDB's JSON type too (as a Parquet file may hold it): a
        // JSON string or object is its text, never parsed into the list.
        const instance = await DuckDBInstance.create(':memory:');
        const connection = await instance.connect();
        try {
            const sql = `SELECT ${DUCKDB.hasItems('has_any_of', 'c', 'JSON', ["'vip'"])} AS has, ${DUCKDB.noItems('c', 'JSON')} AS none FROM (SELECT CAST(x AS JSON) AS c, i FROM (VALUES (1, '"vip"'), (2, '{"x":1}'), (3, '["vip"]')) t(i, x)) ORDER BY i`;
            const read = await (await connection.run(sql)).getRowObjectsJson();
            expect(read).toEqual([
                { has: false, none: false },
                { has: false, none: false },
                { has: true, none: false },
            ]);
        } finally {
            connection.closeSync();
            instance.closeSync();
        }
    }, 60_000);

    it('compares integers at the 64-bit bounds exactly, as SQLite does', async () => {
        const rows = [
            { id: 1, paid_at: '2026-01-10T12:00:00Z', amount: '9223372036854775807' },
            { id: 2, paid_at: '2026-01-10T12:00:00Z', amount: '-9223372036854775808' },
        ];
        const a = await specFixture([TABLE(rows)], { now: () => NOW });
        const b = await specFixture([TABLE(rows)], { now: () => NOW }, {}, { engine: 'duckdb' });
        try {
            for (const value of [2 ** 63, -(2 ** 63), 2 ** 64, -(2 ** 64)]) {
                for (const op of ['eq', 'neq', 'gt', 'lt', 'gte', 'lte']) {
                    const spec = {
                        measures: [{ name: 'n', op: 'count' }],
                        filter: { all: [{ field: 'amount', op, value }] },
                    };
                    const [x, y] = [await a.run(spec), await b.run(spec)];
                    expect(comparable(y), `${op} ${value}`).toEqual(comparable(x));
                }
            }
            const lt = await b.run({
                measures: [{ name: 'n', op: 'count' }],
                filter: { all: [{ field: 'amount', op: 'lt', value: 2 ** 63 }] },
            });
            expect(lt.rows[0]!.values.n).toBe(2);
        } finally {
            a.close();
            b.close();
        }
    }, 60_000);

    it("sums and averages floating point with SQLite's compensation", async () => {
        // 1e16 + 1 - 1e16: 1 compensated, 0 by plain addition.
        const rows = [
            { id: 1, paid_at: '2026-01-10T12:00:00Z', seats: 1e16 },
            { id: 2, paid_at: '2026-02-10T12:00:00Z', seats: 1 },
            { id: 3, paid_at: '2026-03-10T12:00:00Z', seats: -1e16 },
        ];
        const spec = {
            measures: [
                { name: 'total', op: 'sum', field: 'seats' },
                { name: 'mean', op: 'avg', field: 'seats' },
                { name: 'large', expr: 10_000_000_000_000_000 },
            ],
            totals: true,
        };
        const running = {
            time: { field: 'paid_at', bucket: 'month' },
            window: { between: ['2026-01-01', '2026-03-31'] },
            measures: [
                { name: 'total', op: 'sum', field: 'seats' },
                { name: 'balance', running: { of: 'total' } },
            ],
            timeZone: NY,
        };
        const a = await specFixture([TABLE(rows)], { now: () => NOW });
        const b = await specFixture([TABLE(rows)], { now: () => NOW }, {}, { engine: 'duckdb' });
        try {
            const [x, y] = [await a.run(spec), await b.run(spec)];
            expect(x.rows[0]!.values.total).toBe(1);
            expect(y.rows[0]!.values.large).toBe(10_000_000_000_000_000);
            expect(comparable(y)).toEqual(comparable(x));
            const [p, q] = [await a.run(running), await b.run(running)];
            expect(p.rows.at(-1)!.values.balance).toBe(1);
            expect(comparable(q)).toEqual(comparable(p));
        } finally {
            a.close();
            b.close();
        }
    }, 60_000);

    it("promotes derived arithmetic to floating point in SQLite's order", async () => {
        // 1e16 + 3 stays an integer; adding 0.0 after it turns REAL; so 3, not 4.
        const spec = {
            measures: [
                { name: 'hi', op: 'max', field: 'amount' },
                { name: 'lo', op: 'min', field: 'amount' },
                { name: 'n', op: 'count' },
                { name: 'mixed', expr: { add: ['hi', 'n', 'lo', 0] } },
                { name: 'early', expr: { add: [0.5, 'hi', 'lo'] } },
                { name: 'product', expr: { mul: [50000, 50000] } },
                { name: 'scaled', expr: { mul: ['n', 1e20] } },
            ],
        };
        const rows = [
            { id: 1, paid_at: '2026-01-10T12:00:00Z', amount: 10_000_000_000_000_000 },
            { id: 2, paid_at: '2026-01-10T12:00:00Z', amount: -10_000_000_000_000_000 },
            { id: 3, paid_at: '2026-01-10T12:00:00Z', amount: 0 },
        ];
        const a = await specFixture([TABLE(rows)], { now: () => NOW });
        const b = await specFixture([TABLE(rows)], { now: () => NOW }, {}, { engine: 'duckdb' });
        try {
            const [x, y] = [await a.run(spec), await b.run(spec)];
            expect(x.rows[0]!.values.mixed).toBe(3);
            expect(y.rows[0]!.values.product).toBe(2_500_000_000);
            expect(comparable(y)).toEqual(comparable(x));
        } finally {
            a.close();
            b.close();
        }
    }, 60_000);

    it('runs under the analytical row limit, and keeps the totals first when cut short', async () => {
        const many = Array.from({ length: 40 }, (_, i) => ({
            paid_at: `2026-0${(i % 9) + 1}-10T12:00:00Z`,
            amount: i + 1,
            description: `Acme ${i}`,
        }));
        const g = await specFixture(
            [TABLE(many)],
            { now: () => NOW },
            { analyticsQueryMaxRows: 10 },
            { engine: 'duckdb' },
        );
        try {
            const r = await g.run({ groupBy: [{ field: 'description' }], measures: [sum], totals: true });
            expect(r.truncated).toBe(true);
            expect(r.totals).toEqual({ gross: 820 });
        } finally {
            g.close();
        }
    }, 60_000);

    it('reports DuckDB runs to the timings hook, without values or the viewer', () => {
        const ran = timings.filter((t) => !t.cached);
        expect(ran.length).toBeGreaterThan(0);
        expect(ran.every((t) => t.engine === 'duckdb' && t.sourceRef === `${duck.dataset.id}/payments`)).toBe(true);
        expect(ran.some((t) => t.outcome === 'ok' && t.readMs >= 0 && t.rows > 0)).toBe(true);
        expect(JSON.stringify(timings)).not.toMatch(/u_ben|u_ana|charge/);
    });
});

it('folds the letters A to Z alone, as SQLite does, in every character there is', async () => {
    const instance = await DuckDBInstance.create(':memory:');
    const connection = await instance.connect();
    try {
        // Each code point, NUL too, alone and between letters after a NUL (the surrogates are no characters):
        // ASCII and other texts in one column.
        for (const text of ['chr(i)', "'A' || chr(0) || chr(i) || 'Z'"]) {
            const alone = "translate(x, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'abcdefghijklmnopqrstuvwxyz')";
            const all = await connection.runAndReadAll(
                `SELECT count(*) AS n, count(*) FILTER (WHERE ${DUCKDB.lower('x', 'TEXT')} IS DISTINCT FROM ${alone}) AS differ
                 FROM (SELECT ${text} AS x FROM (SELECT CAST(range AS INTEGER) AS i FROM range(0, 1114112)) WHERE i NOT BETWEEN 55296 AND 57343)`,
            );
            expect(all.getRows()).toEqual([[1_112_064n, 0n]]);
        }
        const none = await connection.runAndReadAll(
            `SELECT ${DUCKDB.lower("''", 'TEXT')}, ${DUCKDB.lower('CAST(NULL AS VARCHAR)', 'TEXT')}, ${DUCKDB.lower('12', 'INTEGER')}`,
        );
        expect(none.getRows()).toEqual([['', null, '12']]);
    } finally {
        connection.closeSync();
        instance.closeSync();
    }
}, 60_000);

it('sorts by people’s names as SQLite does, looked up in one table however many there are', async () => {
    const people = [
        // Alike but for case, letters past ASCII, a quote, no name, and one half of a pair.
        ...['bea', 'Bea', 'Émile', 'emile', "O'Hara", '', '\ud800', '李'].map((name, i) => ({ id: `x_${i}`, name })),
        ...Array.from({ length: 1_990 }, (_, i) => ({ id: `u_${i}`, name: `Example ${(i * 7919) % 1_990}` })),
        // A second one with an id: the first counts.
        { id: 'u_1', name: 'Zed' },
    ];
    const payers = [
        'u_1',
        'u_2',
        'u_500',
        'x_0',
        'x_1',
        'x_2',
        'x_3',
        'x_4',
        'x_5',
        'x_7',
        'gone',
        'Gone',
        '',
        null,
        'u_1',
    ];
    const answers = [];
    for (const engine of ['sqlite', 'duckdb'] as const) {
        const f = await specFixture([TABLE(payers.map((payer) => ({ payer })))], { now: () => NOW }, {}, { engine });
        let statement = '';
        let bound = 0;
        const runner = new SpecRunner({
            ...f.sources,
            specPeople: () => people,
            specAnalyticsQuery: (who, id, sql, params) => {
                [statement, bound] = [sql, params.length];
                return f.space.specAnalyticsQuery(who, id, sql, params);
            },
        });
        try {
            const source = { dataset: f.dataset.id, table: 'payments' };
            const orders = [];
            for (const sort of [
                { field: 'payer', dir: 'asc' },
                { field: 'payer', dir: 'desc' },
                { field: 'payer', dir: 'asc', empty: 'first' },
            ]) {
                const { rows } = (await runner.run('u_ana', { spec: { source, sort: [sort] } })) as SpecResult;
                orders.push(rows.map(({ values }) => values.payer));
            }
            // Only the first rows, as those opened from a dashboard's figure are asked for.
            const first = (await runner.run(
                'u_ana',
                { spec: { source, sort: [{ field: 'payer', dir: 'asc' }] } },
                ...['dashboard' as const, 'person' as const, undefined, undefined, undefined, undefined, undefined],
                { listed: 4 },
            )) as SpecResult;
            expect(first.rows.map(({ values }) => values.payer)).toEqual(orders[0]!.slice(0, 4));
            expect(first).toMatchObject({ truncated: true, listedOf: payers.length });
            answers.push(orders);
            if (engine === 'duckdb') {
                expect(statement).not.toContain('WHEN $');
                expect(bound).toBeLessThan(20);
            }
        } finally {
            f.close();
        }
    }
    expect(answers[0]![0]!.slice(-2)).toEqual(expect.arrayContaining(['', null]));
    expect(answers[1]).toEqual(answers[0]);
}, 60_000);

it('sorts by two people of a row, whatever its columns are called', async () => {
    const people = [
        { id: 'u_1', name: 'Ben' },
        { id: 'u_2', name: 'Ada' },
    ];
    const names = ['v', 'c_v', 'c_p0'];
    const table = {
        name: 'visits',
        columns: names.map((name) => ({ name, type: 'TEXT' as const })),
        rows: [
            { v: 'u_1', c_v: 'u_1', c_p0: 'a' },
            { v: 'u_2', c_v: 'u_1', c_p0: 'b' },
            { v: 'u_1', c_v: 'u_2', c_p0: 'c' },
        ],
        settings: ['v', 'c_v'].map((column) => ({ column, kind: 'person' as const })),
    };
    const f = await specFixture([table], { now: () => NOW }, {}, { engine: 'duckdb' });
    try {
        const runner = new SpecRunner({ ...f.sources, specPeople: () => people });
        const sort = ['v', 'c_v'].map((field) => ({ field, dir: 'asc' as const }));
        const spec = { source: { dataset: f.dataset.id, table: 'visits' }, sort };
        const { rows } = (await runner.run('u_ana', { spec })) as SpecResult;
        expect(rows.map(({ values }) => values.c_p0)).toEqual(['b', 'c', 'a']);
    } finally {
        f.close();
    }
});
