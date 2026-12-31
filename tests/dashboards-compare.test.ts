/**
 * `"compare"` in a query over a table: each figure beside that of the period
 * before or a year earlier, by the rules a metric is compared by.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { DataError } from '@socio/foundation/dataspace/data-error';
import type { UnsavedRunResponse } from '@socio/shared/dashboards/api';
import { checkDashboardDefinition } from '@socio/shared/dashboards/definition';
import type { SpecResult } from '@socio/shared/dataset-query/result';

import { flowMetric, published } from './helpers/metrics-world.js';
import { between, payment, RANGE, rangeWorld, resultOf, type Json } from './helpers/range-world.js';

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
    vi.useRealTimers();
    for (const fn of cleanup.splice(0).reverse()) {
        await fn();
    }
});

const PAYMENTS = [
    payment('a', '2025-01-10', 70, 'West'),
    payment('b', '2025-12-30', 5, 'East'),
    payment('c', '2026-01-05', 100, 'West'),
    payment('d', '2026-01-31', 40, 'East'),
    payment('e', '2026-02-05', 300, 'West'),
    payment('f', '2026-02-07', 20, 'North'),
];
const fixture = (rows = PAYMENTS, maxRows?: number) => rangeWorld(cleanup, rows, 'UTC', maxRows);
/** A table by region, over its own query. */
const byRegion = (query: Json) => ({
    ...{ type: 'table', title: 'T', query, label: { column: 'region', label: 'Region' } },
    columns: [
        { column: 'sum', label: 'Sum', ...(query.compare ? { show: 'change', comparison: 'sum:previous' } : {}) },
    ],
});
const cells = ({ rows }: SpecResult, ...names: string[]) =>
    rows.map(({ values }) => names.map((name) => values[name] ?? null));

describe('a query over a table that compares', () => {
    it('gives the figures, steps, words and dates a metric over the same rows gives', async () => {
        const f = await fixture([...PAYMENTS, payment('g', '2026-02-06', 50)]);
        await published(f, flowMetric(f.sales, 'gross_sales', { dimensions: ['region'] }));
        /** By sales, of the dates themselves or of the earlier ones; `gross_sales` is what a table calls `sum`. */
        const limited = (rows: number, others: boolean, dir = 'desc', by = '', more: Json = {}) => ({
            ...{ compare: 'previous', groupBy: ['region'], limit: { rows, others } },
            sort: [{ field: `gross_sales${by}`, dir }],
            ...more,
        });
        const pair = (more: { bucket?: string; compare: string; groupBy?: string[]; sort?: Json[]; limit?: Json }) => {
            const { bucket, compare, groupBy, sort, limit } = more;
            const { time, ...table } = f.plain(bucket ?? 'day');
            return [
                {
                    ...table,
                    compare,
                    totals: true,
                    time: { field: (time as { field: string }).field, ...(bucket ? { bucket } : {}) },
                    ...(groupBy ? { groupBy: groupBy.map((field) => ({ field })) } : {}),
                    ...(sort
                        ? { sort: sort.map((s) => ({ ...s, field: String(s.field).replace('gross_sales', 'sum') })) }
                        : {}),
                    ...(limit ? { limit } : {}),
                },
                { metric: 'gross_sales', window: RANGE, ...more },
            ] as const;
        };
        const total = (column: string) => ({ type: 'tiles', title: 'T', tiles: [{ measure: column, label: 'Sales' }] });
        const region = (column: string, compare: string) => ({
            type: 'table',
            title: 'T',
            label: { column: 'region', label: 'Region' },
            columns: [{ column, label: 'Sales', show: 'change', comparison: `${column}:${compare}` }],
        });
        const blocks: Json = {};
        const cases: Array<[string, SpecPair]> = [
            ['total', pair({ compare: 'previous' })],
            ['total_year', pair({ compare: 'previous_year' })],
            ['by_day', pair({ compare: 'previous', bucket: 'day' })],
            ['by_week', pair({ compare: 'previous_year', bucket: 'week' })],
            ['auto', pair({ compare: 'previous', bucket: 'auto' })],
            ['by_region', pair({ compare: 'previous', groupBy: ['region'] })],
            ...[1, 2, 3, 9].flatMap((rows) =>
                [true, false].flatMap((others): Array<[string, SpecPair]> => {
                    const name = `by_region_${rows}_${others}`;
                    return [
                        [name, pair(limited(rows, others))],
                        [`${name}_least`, pair(limited(rows, others, 'asc'))],
                        [`${name}_before`, pair(limited(rows, others, 'desc', ':previous'))],
                        [`${name}_year`, pair(limited(rows, others, 'desc', '', { compare: 'previous_year' }))],
                    ];
                }),
            ),
            ['chart_of_largest', pair(limited(1, true, 'desc', '', { bucket: 'week' }))],
        ];
        for (const [name, [table, metric]] of cases) {
            for (const [kind, query, column] of [
                ['table', table, 'sum'],
                ['metric', metric, 'gross_sales'],
            ] as const) {
                blocks[`${name}_${kind}`] = name.startsWith('total')
                    ? { ...total(column), query }
                    : name.startsWith('by_region')
                      ? { ...region(column, String(query.compare)), query }
                      : f.chart(query, { series: [{ column, label: 'Sales' }] });
            }
        }
        // More blocks than one dashboard may have.
        const names = Object.keys(blocks);
        const parts = [names.slice(0, 40), names.slice(40)].map((some) =>
            f.definition(Object.fromEntries(some.map((name) => [name, blocks[name]])), {
                metrics: { gross_sales: { version: 1 } },
            }),
        );
        // February so far, and a stretch of days.
        for (const dates of [between('2026-02-01', '2026-02-28'), between('2026-01-20', '2026-02-10')]) {
            const runs = await Promise.all(parts.map((part) => f.dashboards.preview('alice', part, dates)));
            const resultIn = (name: string) => resultOf(runs[names.indexOf(name) < 40 ? 0 : 1]!, name);
            for (const [name, [{ compare }]] of cases) {
                const [table, metric] = [resultIn(`${name}_table`), resultIn(`${name}_metric`)];
                /** What a client draws of it, whatever its figure and its date are called. */
                const drawn = (result: SpecResult, column: string) => {
                    const place = result.columns.filter(({ role }) => role !== 'measure').map((one) => one.name);
                    const names = [...place, column, `${column}:${compare}`];
                    return {
                        // A metric counts 0 beside a figure where a table has no row.
                        rows: cells(result, ...names).map((row) => row.map((cell) => cell || null)),
                        others: result.rows.map((row) => !!row.other),
                        limited: result.limited,
                        totals: names.slice(-2).map((one) => result.totals?.[one] || null),
                        windows: result.windows,
                        cuts: result.rows.filter((row) => row.cut).map((row) => row.cut),
                        labels: result.columns.map((one) => [one.role, one.window]),
                        step: result.step,
                    };
                };
                expect(drawn(table, 'sum'), name).toEqual(drawn(metric, 'gross_sales'));
            }
        }
    });

    it('keeps one step for both dates, where the earlier ones alone would get another', async () => {
        const f = await fixture([
            payment('a', '2024-01-05', 700),
            payment('b', '2024-01-20', 800),
            payment('c', '2025-01-05', 1000),
        ]);
        const by = (bucket: string) => f.chart({ ...f.plain(bucket), compare: 'previous_year' });
        const definition = f.definition({ auto: by('auto'), week: by('week') });
        // 189 days, by week; 190 the year before, with February 29.
        const run = await f.dashboards.preview('alice', definition, between('2025-01-01', '2025-07-08'));
        const [auto, week] = [resultOf(run, 'auto'), resultOf(run, 'week')];
        expect(auto.step).toBe('week');
        expect([auto.rows, auto.windows]).toEqual([week.rows, week.windows]);
        const earlier = cells(auto, 'sum:previous_year').flat();
        expect(earlier.filter(Boolean)).toEqual([700, 800]);
    });

    it('sets each day beside the same one of the period before, and says how much is cut', async () => {
        const f = await fixture();
        const query = { ...f.plain('month'), compare: 'previous_year', totals: true };
        const run = await f.dashboards.preview(
            'alice',
            f.definition({
                one: f.chart(query, { comparison: { column: 'sum:previous_year', label: 'Year before' } }),
            }),
            between('2026-01-05', '2026-02-28'),
        );
        const result = resultOf(run);
        expect(cells(result, 'paid_on', 'sum', 'sum:previous_year')).toEqual([
            ['2026-01-01', 140, 70],
            ['2026-02-01', 320, null],
        ]);
        expect(result.totals).toEqual({ sum: 460, 'sum:previous_year': 70 });
        expect(result.windows).toEqual([
            { label: 'previous_year', from: '2025-01-05', to: '2025-02-28', partial: false },
        ]);
        expect(result.rows[0]!.cut).toEqual([
            { days: 27, of: 31 },
            { window: 'previous_year', days: 27, of: 31 },
        ]);
    });

    it('keeps a group only the earlier dates have, and opens a row to its own dates', async () => {
        const f = await fixture();
        const table = {
            type: 'table',
            title: 'T',
            query: {
                ...f.plain('day'),
                time: { field: 'paid_on' },
                groupBy: [{ field: 'region' }],
                compare: 'previous',
            },
            label: { column: 'region', label: 'Region' },
            columns: [{ column: 'sum', label: 'Sum', show: 'change', comparison: 'sum:previous' }],
            detail: {
                query: {
                    ...f.plain('day'),
                    time: { field: 'paid_on' },
                    groupBy: [{ field: 'id' }],
                },
            },
        };
        const definition = f.definition({ one: table });
        const dates = between('2026-02-01', '2026-02-28');
        const run = await f.dashboards.preview('alice', definition, dates);
        expect(cells(resultOf(run), 'region', 'sum', 'sum:previous')).toEqual([
            ['East', null, 40],
            ['North', 20, null],
            ['West', 300, 100],
        ]);
        const opened = await f.dashboards.previewDetail('alice', definition, {
            block: 'one',
            row: JSON.stringify(['West']),
            params: dates,
        });
        expect(opened.answer).toMatchObject({ status: 'ok', result: { rows: [{ values: { id: 'e', sum: 300 } }] } });
    });

    it('opens a row of the dates it was drawn with once the day has changed, one only the earlier dates have too', async () => {
        vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-02-07T14:00:00Z') });
        const f = await fixture();
        const query = {
            ...{ ...f.plain('day'), window: { last_n: { count: 7, unit: 'day' } } },
            ...{ time: { field: 'paid_on' }, compare: 'previous', totals: true },
        };
        const { compare: _, ...inside } = query;
        const definition = f.definition({
            one: {
                ...{ type: 'table', title: 'T', query: { ...query, groupBy: [{ field: 'region' }] } },
                label: { column: 'region', label: 'Region' },
                columns: [{ column: 'sum', label: 'Sum', show: 'change', comparison: 'sum:previous' }],
                detail: { query: { ...inside, groupBy: [{ field: 'id' }] } },
            },
        });
        const run = await f.dashboards.preview('alice', definition);
        // February 1 to 7, beside January 25 to 31.
        expect(cells(resultOf(run), 'region', 'sum', 'sum:previous')).toEqual([
            ['East', null, 40],
            ['North', 20, null],
            ['West', 300, null],
        ]);
        vi.setSystemTime(Date.parse('2026-02-08T14:00:00Z'));
        const opened = async (region: string, at?: number) => {
            const body = { block: 'one', row: JSON.stringify([region]), ...(at === undefined ? {} : { at }) };
            const { answer } = await f.dashboards.previewDetail('alice', definition, body);
            const { window, totals } = (answer as { result: SpecResult }).result;
            return [window?.from, window?.to, totals?.sum ?? null];
        };
        expect(await opened('East', run.at)).toEqual(['2026-02-01', '2026-02-07', null]);
        expect(await opened('West', run.at)).toEqual(['2026-02-01', '2026-02-07', 300]);
        expect(await opened('West')).toEqual(['2026-02-02', '2026-02-08', 300]);
    });

    it('puts what only the earlier dates have in its place, by day, by group and by the query’s own order', async () => {
        const f = await fixture([
            payment('a', '2026-01-05', 40, 'East'),
            payment('b', '2026-02-01', 10, 'West'),
            payment('c', '2026-02-03', 30, 'North'),
        ]);
        const query = { ...f.plain('day'), window: { between: ['2026-02-01', '2026-02-28'] }, compare: 'previous' };
        const groups = { ...query, time: { field: 'paid_on' }, groupBy: [{ field: 'region' }] };
        const definition = f.definition({
            days: f.chart({ ...query, fill: false }),
            regions: byRegion(groups),
            back: byRegion({ ...groups, sort: [{ field: 'region', dir: 'desc' }] }),
            most: byRegion({ ...groups, sort: [{ field: 'sum', dir: 'desc' }] }),
        });
        const run = await f.dashboards.preview('alice', definition);
        const of = (name: string, column: string) => cells(resultOf(run, name), column, 'sum', 'sum:previous');
        expect(of('days', 'paid_on')).toEqual([
            ['2026-02-01', 10, null],
            ['2026-02-02', null, 40],
            ['2026-02-03', 30, null],
        ]);
        const [east, north, west] = [
            ['East', null, 40],
            ['North', 30, null],
            ['West', 10, null],
        ];
        expect(of('regions', 'region')).toEqual([east, north, west]);
        expect(of('back', 'region')).toEqual([west, north, east]);
        expect(of('most', 'region')).toEqual([north, west, east]);
    });

    it('keeps the order of a field’s choices and of a segment’s rules, whichever dates a group is of', async () => {
        const ORDER = ['West', 'East', 'North'];
        const f = await fixture([
            payment('a', '2026-01-05', 40, 'East'),
            payment('b', '2026-01-06', 5, 'Zed'),
            payment('c', '2026-02-05', 10, 'West'),
            payment('d', '2026-02-06', 30, 'North'),
        ]);
        const options = ORDER.map((id) => ({ id, label: id, color: 'gray' }));
        await f.declare(f.sales, 'region', { kind: 'select', settings: { options } });
        await published(f, flowMetric(f.sales, 'gross_sales', { dimensions: ['region', 'kind'] }));
        const dates = { window: { between: ['2026-02-01', '2026-02-28'] }, compare: 'previous' };
        const table = { ...f.plain('day'), time: { field: 'paid_on' }, ...dates, totals: true };
        const rules = ORDER.map((label) => ({ label, when: { field: 'region', op: 'is', value: label } }));
        const area = { segments: { name: 'area', rules, other: 'Elsewhere' }, groupBy: [{ segment: 'area' }] };
        const metric = { metric: 'gross_sales', ...dates };
        const of = (query: Json, split = 'region') => ({
            ...{ ...byRegion(query), label: { column: split, label: 'Region' } },
            columns: [{ column: query.metric ?? 'sum', label: 'Sum' }],
        });
        const back = (field: string) => ({ sort: [{ field, dir: 'desc' }] });
        const both = [{ field: 'region' }, { field: 'kind' }];
        const definition = f.definition(
            {
                table: of({ ...table, groupBy: [{ field: 'region' }] }),
                table_back: of({ ...table, groupBy: [{ field: 'region' }], ...back('region') }),
                table_both: of({ ...table, groupBy: both }),
                metric: of({ ...metric, groupBy: ['region'] }),
                metric_back: of({ ...metric, groupBy: ['region'], ...back('region') }),
                metric_both: of({ ...metric, groupBy: ['region', 'kind'] }),
                segment: of({ ...table, ...area }, 'area'),
                segment_back: of({ ...table, ...area, ...back('area') }, 'area'),
            },
            { metrics: { gross_sales: { version: 1 } } },
        );
        const run = await f.dashboards.preview('alice', definition);
        // A value that isn't a choice comes after those that are, and a segment's "other" after its rules.
        const order = [...ORDER, 'Zed'];
        for (const kind of ['table', 'metric']) {
            expect(cells(resultOf(run, kind), 'region').flat(), kind).toEqual(order);
            expect(cells(resultOf(run, `${kind}_back`), 'region').flat(), kind).toEqual([...order].reverse());
            const result = resultOf(run, `${kind}_both`);
            expect(result.subtotals!.region!.map(({ values }) => values.region)).toEqual(order);
        }
        expect(cells(resultOf(run, 'segment'), 'area').flat()).toEqual([...ORDER, 'Elsewhere']);
        expect(cells(resultOf(run, 'segment_back'), 'area').flat()).toEqual(['Elsewhere', 'North', 'East', 'West']);
    });

    it('says a step still to come has no dates to compare with, not that its rows were cut short', async () => {
        vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-02-07T14:00:00Z') });
        const f = await fixture(
            [
                ...['Ash', 'Birch', 'Cedar', 'Dogwood', 'Elm', 'Fir'].map((region) =>
                    payment(`then-${region}`, '2025-11-05', 5, region),
                ),
                payment('now', '2026-02-05', 10, 'Zed'),
                payment('ahead', '2026-03-05', 10, 'Ash'),
            ],
            4,
        );
        const query = {
            ...{ ...f.plain('month'), groupBy: [{ field: 'region' }], compare: 'previous', fill: false },
            window: { between: ['2026-02-01', '2026-04-30'] },
        };
        const { rows, truncated } = resultOf(
            await f.dashboards.preview('alice', f.definition({ one: f.chart(query) })),
        );
        expect(truncated).toBe(true);
        const why = ({ values, empty }: (typeof rows)[number]) => [
            ...[values.paid_on, values.region],
            empty?.['sum:previous'],
        ];
        expect(rows.filter(({ values }) => values.sum !== null).map(why)).toEqual([
            // One of those left out may be its.
            ['2026-02-01', 'Zed', 'cut_short'],
            ['2026-03-01', 'Ash', 'no_dates'],
        ]);
    });

    it('marks a comparison that counts unverified rows, on its own row or beside a verified figure', async () => {
        const f = await fixture([
            payment('a', '2026-01-05', 40, 'East'),
            payment('b', '2026-01-06', 7, 'West'),
            payment('c', '2026-02-05', 300, 'West'),
            payment('d', '2026-02-06', 80, 'North'),
        ]);
        const query = {
            ...{ ...f.plain('day'), time: { field: 'paid_on' }, window: { between: ['2026-02-01', '2026-02-28'] } },
            ...{ groupBy: [{ field: 'region' }], totals: true, compare: 'previous' },
        };
        const sources = {
            pay: {
                ...{ dataset: f.sales, table: 'payments' },
                verified: { field: 'amount_cents', op: 'gt', value: 50 },
            },
        };
        const definition = f.definition({ one: byRegion(query) }, { sources });
        const result = resultOf(await f.dashboards.preview('alice', definition));
        expect(result.rows.map(({ values, unverified }) => [values.region, !!unverified])).toEqual([
            ['East', true],
            ['North', false],
            ['West', true],
        ]);
        expect(result.excluded).toEqual({ rows: 2, value: { sum: null, 'sum:previous': 47 } });
    });

    it('has nothing beside figures of dates that are still to come', async () => {
        const f = await fixture();
        const definition = f.definition({ one: f.chart({ ...f.plain('month'), compare: 'previous' }) });
        const result = resultOf(await f.dashboards.preview('alice', definition, between('2999-01-01', '2999-02-28')));
        expect(result.columns.map(({ name }) => name)).toEqual(['paid_on', 'sum', 'sum:previous']);
        expect(cells(result, 'sum:previous')).toEqual([[null], [null]]);
        expect(result).not.toHaveProperty('windows');
    });
});

describe.each(['table', 'metric'])('the largest first, over a %s', (kind) => {
    const regions = ['Ash', 'Birch', 'Cedar', 'Dogwood', 'Elm', 'Fir'];
    /** Each has 10 more than the one before in February; in January the first had the most. */
    const rows = regions.flatMap((region, i) => [
        payment(`now${i}`, '2026-02-10', 100 + 10 * i, region),
        payment(`then${i}`, '2026-01-20', i ? 5 : 900, region),
    ]);
    const world = async (maxRows?: number) => {
        const f = await fixture(rows, maxRows);
        await published(f, flowMetric(f.sales, 'gross_sales', { dimensions: ['region'] }));
        const column = kind === 'table' ? 'sum' : 'gross_sales';
        const window = { between: ['2026-02-01', '2026-02-28'] };
        return async (sort: Json[] | undefined, compare: string | undefined = 'previous') => {
            const more = { window, ...(compare ? { compare } : {}), ...(sort ? { sort } : {}) };
            const query =
                kind === 'table'
                    ? { ...f.plain('day'), time: { field: 'paid_on' }, groupBy: [{ field: 'region' }], ...more }
                    : { metric: 'gross_sales', groupBy: ['region'], ...more };
            const block = { ...byRegion(query), columns: [{ column, label: 'Sales' }] };
            const definition = f.definition(
                { one: block },
                kind === 'metric' ? { metrics: { gross_sales: { version: 1 } } } : {},
            );
            const answer = (await f.dashboards.preview('alice', definition)).blocks.one!;
            return answer.status === 'ok'
                ? { cut: answer.result.truncated, first: answer.result.rows.map(({ values }) => values.region) }
                : answer;
        };
    };
    const name = kind === 'table' ? 'sum' : 'gross_sales';
    const largest = [{ field: name, dir: 'desc' }];

    it('has all of them in order while they are all read, by either date’s figure', async () => {
        const first = await world();
        expect(await first(largest)).toEqual({ cut: false, first: [...regions].reverse() });
        // The least of February was the largest of January.
        expect(await first([{ field: `${name}:previous`, dir: 'desc' }, ...largest])).toEqual({
            cut: false,
            first: ['Ash', 'Fir', 'Elm', 'Dogwood', 'Cedar', 'Birch'],
        });
    });

    it('is refused once some aren’t read, and nothing is where the first ones are the first read', async () => {
        const first = await world(4);
        const refused = { status: 'error', code: 'dashboards.too_many_to_sort' };
        for (const sort of [
            largest,
            [{ field: `${name}:previous`, dir: 'desc' }],
            [{ field: 'region', dir: 'desc' }],
        ]) {
            expect(await first(sort)).toMatchObject(refused);
        }
        // A metric's total is one of the rows read.
        const plain = { cut: true, first: regions.slice(0, kind === 'table' ? 4 : 3) };
        expect(await first([{ field: 'region' }, ...largest])).toEqual(plain);
        expect(await first(undefined)).toEqual(plain);
        // Without a comparison a table's rows are put in order before any are left out; a metric's aren't.
        const alone = await first(largest, '');
        if (kind === 'table') {
            expect(alone).toEqual({ cut: true, first: ['Fir', 'Elm', 'Dogwood', 'Cedar'] });
        } else {
            expect(alone).toMatchObject(refused);
        }
    });
});

describe('only the first groups', () => {
    const FEBRUARY = { between: ['2026-02-01', '2026-02-28'] };
    const buyer = (id: string, day: string, cents: number | null, region?: string, order?: number) => ({
        ...payment(id, day, cents as number, region),
        ...(order ? { raw: order } : {}),
    });
    const ROWS = [
        buyer('a', '2026-02-02', 500, 'West', 1),
        buyer('b', '2026-02-03', 300, 'East', 1),
        buyer('c', '2026-02-04', 200, undefined, 2),
        buyer('d', '2026-02-05', 60, 'North', 3),
        buyer('e', '2026-02-06', 40, 'South', 3),
        buyer('f', '2026-02-07', null, 'Unknown', 4),
        buyer('g', '2026-01-07', 900, 'North', 3),
        buyer('h', '2026-01-08', 10, 'West', 1),
        buyer('i', '2026-01-09', 30, 'Past', 9),
    ];
    const MEASURES = [
        { name: 'sum', op: 'sum', field: 'amount_cents' },
        { name: 'orders', op: 'count_distinct', field: 'raw' },
        { name: 'each', expr: { div: ['sum', 'orders'] } },
    ];
    const query = (f: Awaited<ReturnType<typeof fixture>>, more: Json) => ({
        ...{ ...f.plain('day'), time: { field: 'paid_on' }, window: FEBRUARY, measures: MEASURES },
        ...{ groupBy: [{ field: 'region' }], totals: true, sort: [{ field: 'sum', dir: 'desc' }] },
        ...more,
    });
    const run = async (more: Json, rows: Json[] = ROWS) => {
        const f = await fixture(rows as typeof PAYMENTS);
        return resultOf(await f.dashboards.preview('alice', f.definition({ one: byRegion(query(f, more)) })));
    };
    const seen = (result: SpecResult, ...names: string[]) =>
        result.rows.map((row) => [
            row.other ? 'others' : (row.values.region ?? null),
            ...cells({ ...result, rows: [row] }, ...names)[0]!,
        ]);

    it('works the rest out from its own rows, and the total from all of them', async () => {
        const result = await run({ limit: { rows: 3, others: true } });
        expect(seen(result, 'sum', 'orders', 'each')).toEqual([
            ['West', 500, 1, 500],
            ['East', 300, 1, 300],
            [null, 200, 1, 200],
            // One order is in two of its regions.
            ['others', 100, 2, 50],
        ]);
        expect(result.totals).toEqual({ sum: 1100, orders: 4, each: 275 });
        expect(result.limited).toEqual({ groups: 3, of: 6 });
        const alone = await run({ limit: { rows: 3 } });
        expect([seen(alone, 'sum').length, alone.totals, alone.limited]).toEqual([3, result.totals, result.limited]);
        const roomy = await run({ limit: { rows: 6, others: true } });
        expect([roomy.rows.length, roomy.limited, roomy.rows.some(({ other }) => other)]).toEqual([
            6,
            undefined,
            false,
        ]);
    });

    it('goes by a figure worked out from others, and puts groups without one last either way', async () => {
        const by = async (field: string, dir: string, rows: number) =>
            seen(await run({ sort: [{ field, dir, empty: 'first' }], limit: { rows } })).flat();
        expect(await by('each', 'asc', 2)).toEqual(['South', 'North']);
        expect(await by('each', 'desc', 2)).toEqual(['West', 'East']);
        // Only the first five have one.
        expect((await by('sum', 'asc', 5)).includes('Unknown')).toBe(false);
        expect((await by('sum', 'desc', 5)).includes('Unknown')).toBe(false);
        expect((await by('sum', 'asc', 6)).includes('Unknown')).toBe(true);
    });

    it('puts a metric’s group last whose arithmetic makes a figure of an amount nobody entered', async () => {
        const f = await fixture([
            ...PAYMENTS,
            { ...payment('g', '2026-02-06', 0, 'Blank'), amount_cents: null as unknown as number },
            { ...payment('h', '2026-02-06', 50, 'Blank'), kind: 'refund' },
        ]);
        const sum = (name: string, value: string) => ({
            ...{ name, op: 'sum', field: 'amount_cents' },
            where: { field: 'kind', op: 'is', value },
        });
        const net = {
            ...{ measures: [sum('charges', 'charge'), sum('refunds', 'refund')], dimensions: ['region'] },
            value: { sub: ['charges', 'refunds'] },
        };
        await published(f, flowMetric(f.sales, 'net_sales', net));
        const query = {
            ...{ metric: 'net_sales', window: FEBRUARY, groupBy: ['region'], limit: { rows: 1, others: true } },
            sort: [{ field: 'net_sales' }],
        };
        const block = { ...byRegion(query), columns: [{ column: 'net_sales', label: 'Net' }] };
        const definition = f.definition({ one: block }, { metrics: { net_sales: { version: 1 } } });
        const result = resultOf(await f.dashboards.preview('alice', definition));
        expect(seen(result, 'net_sales')).toEqual([
            ['North', 20],
            // Named here for a client that doesn't say it can; "Blank" lacks an amount, which the row says.
            ['Other values', 250],
        ]);
    });

    it('takes the first days where the rows are days, whatever they come to', async () => {
        const days = { groupBy: [{ field: 'paid_on', bucket: 'day' }] };
        const sort = [{ field: 'paid_on' }, { field: 'sum', dir: 'desc' }];
        const f = await fixture(ROWS as typeof PAYMENTS);
        const block = (more: Json) => ({
            ...byRegion(query(f, { ...days, ...more })),
            label: { column: 'paid_on', label: 'Day' },
        });
        const definition = f.definition({
            first: block({ sort, limit: { rows: 2, others: true } }),
            last: block({ sort: [{ field: 'paid_on', dir: 'desc' }], limit: { rows: 1 } }),
        });
        const run = await f.dashboards.preview('alice', definition);
        expect(cells(resultOf(run, 'first'), 'paid_on', 'sum')).toEqual([
            ['2026-02-02', 500],
            ['2026-02-03', 300],
            [null, 300],
        ]);
        expect(cells(resultOf(run, 'last'), 'paid_on')).toEqual([['2026-02-07']]);
    });

    it('chooses once, by the dates it is sorted by, for both of them', async () => {
        const compared = { compare: 'previous', limit: { rows: 2, others: true } };
        const now = await run(compared);
        expect(seen(now, 'sum', 'sum:previous')).toEqual([
            ['West', 500, 10],
            ['East', 300, null],
            // North, the largest of January, is one of the others in both.
            ['others', 300, 930],
        ]);
        // "Past" has rows in January alone.
        expect(now.limited).toEqual({ groups: 2, of: 7 });
        const before = await run({ ...compared, sort: [{ field: 'sum:previous', dir: 'desc' }] });
        expect(seen(before, 'sum', 'sum:previous')).toEqual([
            ['North', 60, 900],
            ['Past', null, 30],
            ['others', 1040, 10],
        ]);
        expect(before.totals).toMatchObject({ sum: 1100, 'sum:previous': 940 });
    });

    it('keeps the marks of the rest, of either date', async () => {
        const f = await fixture(ROWS as typeof PAYMENTS);
        const sources = {
            pay: { dataset: f.sales, table: 'payments', verified: { field: 'amount_cents', op: 'neq', value: 900 } },
        };
        const block = byRegion(query(f, { compare: 'previous', limit: { rows: 1, others: true } }));
        const result = resultOf(await f.dashboards.preview('alice', f.definition({ one: block }, { sources })));
        expect(result.rows.map(({ other, unverified }) => [!!other, !!unverified])).toEqual([
            [false, false],
            [true, true],
        ]);
        expect(result.excluded).toMatchObject({ rows: 1, value: { 'sum:previous': 900 } });
    });

    it('reads again when the data changes between its dates, and shows nothing while it goes on changing', async () => {
        for (const [changes, status] of [
            [1, 'ok'],
            [9, 'error'],
        ] as const) {
            const f = await fixture(ROWS as typeof PAYMENTS);
            // A socio's write to a shared dataset would wait for approval.
            await f.share(f.sales, false);
            const { specs } = f;
            const real = specs.run.bind(specs);
            let left = changes as number;
            const spy = vi.spyOn(specs, 'run').mockImplementation(async (...asked) => {
                const answer = await real(...asked);
                if (left-- > 0) {
                    // Makes "East" the largest once the first date is read.
                    const rows = [buyer(`new${left}`, '2026-02-08', 9000, 'East')];
                    const wrote = await f.data.write(f.socio, f.sales, { op: 'insert', table: 'payments', rows });
                    expect(wrote).not.toHaveProperty('status', 'pending_approval');
                }
                return answer;
            });
            const block = byRegion(query(f, { compare: 'previous', limit: { rows: 1, others: true } }));
            const { one } = (await f.dashboards.preview('alice', f.definition({ one: block }))).blocks;
            expect(one!.status).toBe(status);
            if (one!.status === 'ok') {
                expect(seen(one!.result, 'sum', 'sum:previous')).toEqual([
                    ['East', 9300, null],
                    ['others', 800, 940],
                ]);
            } else {
                expect(one).toMatchObject({ code: 'dataspace.analytics_busy' });
            }
            spy.mockRestore();
        }
    });

    it.each(['table', 'metric'])('says a query over a %s took too long, whichever of its dates did', async (kind) => {
        const f = await fixture(ROWS as typeof PAYMENTS);
        await published(f, flowMetric(f.sales, 'gross_sales', { dimensions: ['region'] }));
        const more = { compare: 'previous', limit: { rows: 1, others: true } };
        const sort = [{ field: 'gross_sales', dir: 'desc' }];
        const metric = { ...{ metric: 'gross_sales', window: FEBRUARY, groupBy: ['region'], sort }, ...more };
        const block =
            kind === 'table'
                ? byRegion(query(f, more))
                : { ...byRegion(metric), columns: [{ column: 'gross_sales', label: 'Sales' }] };
        const metrics = kind === 'metric' ? { metrics: { gross_sales: { version: 1 } } } : {};
        const real = f.specs.run.bind(f.specs);
        for (const slow of [1, 2]) {
            let reads = 0;
            const spy = vi.spyOn(f.specs, 'run').mockImplementation(async (...asked) => {
                if (++reads === slow) {
                    throw new DataError('The query took longer than 5 seconds.', 504, 'dataspace.query_timeout');
                }
                return real(...asked);
            });
            const { blocks } = await f.dashboards.preview('alice', f.definition({ one: block }, metrics));
            expect(blocks.one).toMatchObject({ status: 'error', code: 'dataspace.query_timeout' });
            expect(blocks.one).not.toHaveProperty('result');
            // It isn't asked again: that would take as long once more.
            expect(reads).toBe(slow);
            spy.mockRestore();
        }
    });

    it('says what a limit needs, and isn’t saved yet', async () => {
        const f = await fixture();
        const codes = (more: Json, detail?: Json) =>
            (
                checkDashboardDefinition(
                    f.definition({ one: { ...byRegion(query(f, more)), ...(detail ? { detail } : {}) } }),
                ).problems as Array<{ path: string; code?: string }>
            ).map(({ path, code }) => `${path.replace('$.blocks.one.', '')} ${code}`);
        const limit = { rows: 2 };
        expect(codes({ limit })).toEqual([]);
        expect(codes({ limit: { rows: 0 } })).toEqual(['query.limit limit_form']);
        expect(codes({ limit: 5 })).toEqual(['query.limit limit_form']);
        expect(codes({ limit, sort: [] })).toEqual(['query.limit limit_order']);
        expect(codes({ limit, sort: [{ field: 'paid_on' }], time: { field: 'paid_on', bucket: 'day' } })).toEqual([
            'query.limit limit_order',
        ]);
        const both = [{ field: 'sum' }, { field: 'sum:previous' }];
        expect(codes({ limit, compare: 'previous', sort: both })).toEqual(['query.sort limit_two_dates']);
        const measures = [...MEASURES, { name: 'so_far', running: { of: 'sum', order: 'region' } }];
        expect(codes({ limit, measures })).toEqual(['query.limit limit_with']);
        expect(codes({ limit, groupBy: [{ field: 'region', each: true }] })).toEqual(['query.limit limit_each']);
        expect(codes({}, { query: query(f, { limit }) })).toEqual(['detail.query.limit limit_detail']);
        const saved = f.dashboards.create('alice', {
            definition: f.definition({ one: byRegion(query(f, { limit })) }),
        });
        await expect(saved).rejects.toMatchObject({
            extra: { problems: [{ path: '$.blocks.one.query.limit', code: 'limit_not_saved' }] },
        });
    });
});

it('says what a comparison needs', async () => {
    const f = await fixture();
    const problems = (block: Json) =>
        (checkDashboardDefinition(f.definition({ one: block })).problems as Array<{ path: string; code?: string }>).map(
            ({ path, code }) => `${path.replace('$.blocks.one.', '')} ${code}`,
        );
    const codes = (query: Json) => problems(f.chart(query));
    const plain = f.plain('month');
    expect(codes({ ...plain, compare: 'previous' })).toEqual([]);
    expect(codes({ ...plain, compare: 'last_week' })).toEqual(['query.compare compare_with']);
    expect(codes({ ...plain, window: undefined, compare: 'previous' })).toEqual(['query.compare compare_window']);
    expect(codes({ ...plain, compare: 'previous', windows: ['ytd'] })).toEqual(['query.compare compare_windows']);
    expect(codes({ ...plain, compare: 'previous', measures: [] })).toEqual(['query.compare compare_measures']);
    const rows = {
        type: 'table',
        title: 'T',
        query: plain,
        label: { column: 'paid_on', label: 'When' },
        columns: [{ column: 'sum', label: 'Sum' }],
        detail: { query: { ...plain, compare: 'previous' } },
    };
    expect(problems(rows)).toEqual(['detail.query.compare compare_detail']);

    // A column that isn't one of its two is still a mistake.
    const wrong = f.definition({
        one: f.chart({ ...plain, compare: 'previous' }, { comparison: { column: 'sum:previous_year', label: 'B' } }),
    });
    await expect(f.dashboards.preview('alice', wrong)).rejects.toMatchObject({ code: 'dashboards.invalid' });
});

it('is saved, published and edited, and runs from there as it does unsaved', async () => {
    const f = await fixture();
    const { time, ...rest } = f.plain('month');
    const whole = { ...rest, time: { field: (time as { field: string }).field }, compare: 'previous' };
    const tile = { measure: 'sum', label: 'Sales', comparison: 'sum:previous', showPrevious: true };
    const written = f.definition({
        total: { type: 'tiles', title: 'Sales', query: whole, tiles: [tile] },
        regions: byRegion({ ...whole, groupBy: [{ field: 'region' }], totals: true }),
        months: f.chart({ ...whole, time }, { comparison: { column: 'sum:previous', label: 'Before' } }),
    });
    const { dashboard } = await f.dashboards.create('alice', { definition: written });
    const { id } = dashboard;
    /** Its three answers, but for when each was read. */
    const answers = (run: Pick<UnsavedRunResponse, 'blocks'>) =>
        ['total', 'regions', 'months'].map((name) => ({ ...resultOf(run as UnsavedRunResponse, name), at: 0 }));
    const unsaved = answers(await f.dashboards.preview('alice', written));
    const saved = async () => answers(await f.dashboards.run('alice', id, { fresh: true } as never));
    expect(await saved()).toEqual(unsaved);
    const { version } = (await f.dashboards.publish('alice', id)).dashboard;
    const edited = { ...written, title: 'Sales, compared' };
    await f.dashboards.update('alice', id, { baseVersion: version, definition: edited } as never);
    expect(await saved()).toEqual(unsaved);
});

type SpecPair = readonly [Json & { compare: string }, Json];
