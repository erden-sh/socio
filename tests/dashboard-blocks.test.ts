import { describe, expect, it } from 'vitest';

import {
    chartX,
    axisLabels,
    besideLimit,
    chartCell,
    type Bucket,
    bucketLabel,
    stepIn,
    cellText,
    change,
    chartModel,
    chartNote,
    figure,
    formatExact,
    formatFigure,
    type FigureColumn,
    rowPartial,
    sumOf,
    tileFigure,
    worstStatus,
} from '@socio/shared/dashboards/blocks';
import { sameFigure } from '@socio/shared/dashboards/explain-words';
import { revenueByWeek, salesByMonth, salesTiles } from '@socio/shared/dashboards/fixtures';
import { BLOCK_STEPS, PAGE_STEPS, niceTicks } from '@socio/shared/dashboards/scale';
import { bucketCuts, bucketsOf } from '@socio/shared/dataset-query/dates';
import type { BucketCut, SpecCell, SpecColumn } from '@socio/shared/dataset-query/result';
import type { DateBucket } from '@socio/shared/dataset-query/spec';

// The headless half of dashboard blocks (CB-452): figures, changes, chart
// series and check states from a query's result, the same for every client.

describe('scale', () => {
    it('keeps the pages’ steps and gives blocks 2.5 as well', () => {
        expect(niceTicks(0, 160)).toEqual([0, 50, 100, 150, 200]);
        expect(niceTicks(0, 9, 4, BLOCK_STEPS)).toEqual([0, 2.5, 5, 7.5, 10]);
        expect(niceTicks(0, 142_600, 4, BLOCK_STEPS)).toEqual([0, 50_000, 100_000, 150_000]);
        expect(niceTicks(-5_000, 15_000, 4, BLOCK_STEPS)).toEqual([-5_000, 0, 5_000, 10_000, 15_000]);
    });

    it('terminates on every input with at least two distinct ticks covering the domain', () => {
        const cases: [number, number][] = [
            [0, Number.MAX_VALUE],
            [-Number.MAX_VALUE, Number.MAX_VALUE],
            [Number.MAX_VALUE, Number.MAX_VALUE],
            [-Number.MAX_VALUE, -Number.MAX_VALUE],
            [Number.MIN_VALUE, 2 * Number.MIN_VALUE],
            [0, 1e301],
            [-1e301, 0],
            [-1e308, 1e308],
            [-8e307, 8e307],
            [-1e308, 5e307],
            [1e301, 2e301],
            [-1e305, 3e305],
            [1e300, 1.5e308],
            [-Number.MAX_VALUE, -1e307],
            [-4.700000000000002e301, -4.700000000000001e301],
            [-8.9e22, -8.899999999999999e22],
            [8.899999999999999e22, 8.9e22],
            [1e17, 1e17 + 16],
            [10, -10],
            [0, 0],
            [5, 5],
            [-5, -5],
        ];
        for (const [min, max] of cases) {
            for (const steps of [PAGE_STEPS, BLOCK_STEPS]) {
                const ticks = niceTicks(min, max, 4, steps);
                expect(ticks.length).toBeGreaterThanOrEqual(2);
                expect(ticks.length).toBeLessThanOrEqual(101);
                expect(ticks.every(Number.isFinite)).toBe(true);
                if (Number.isFinite(max - min)) {
                    expect(Number.isFinite(ticks.at(-1)! - ticks[0]!)).toBe(true);
                }
                expect(ticks.every((tick, i) => i === 0 || tick > ticks[i - 1]!)).toBe(true);
                expect(ticks[0]).toBeLessThanOrEqual(Math.min(min, max));
                expect(ticks.at(-1)).toBeGreaterThanOrEqual(Math.max(min, max));
            }
        }
        for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
            expect(niceTicks(0, bad)).toEqual([0, 1]);
            expect(niceTicks(bad, 5, 4, BLOCK_STEPS)).toEqual([0, 1]);
        }
        expect(niceTicks(10, -10)).toEqual(niceTicks(-10, 10));
    });
});

describe('figures', () => {
    it('takes a tile’s figure from the totals, else the first row', () => {
        expect(tileFigure(salesTiles, 'net')).toBe(1_418_240);
        expect(tileFigure({ totals: null, rows: [{ values: { n: 3 } }] }, 'n')).toBe(3);
        expect(tileFigure({ totals: null, rows: [] }, 'n')).toBeNull();
    });

    it('reads a whole number past 2^53, which comes as its digits, as the nearest number', () => {
        expect(figure('9007199254740993')).toBe(9_007_199_254_740_992);
        expect(figure('-9007199254740993')).toBe(-9_007_199_254_740_992);
        expect(tileFigure({ totals: { n: '9007199254740993' }, rows: [] }, 'n')).toBe(9_007_199_254_740_992);
        // Any other text is no figure: a day, a code, a number a cell holds as text.
        for (const text of ['', '12', '2026-11-01', '09007199254740993', '1e20', '9007199254740993.5', 'West']) {
            expect(figure(text), text).toBeNull();
        }
        const columns = [
            { name: 'net', role: 'measure', kind: 'currency', currency: 'USD', minorUnits: true },
            { name: 'order', role: 'field', kind: 'number' },
        ] as SpecColumn[];
        const text = (name: string) => cellText({ columns }, '9007199254740993', name, { yes: 'yes', no: 'no' });
        expect(text('net')).toBe('$90.1T');
        // An order's number isn't an amount: it stays its digits.
        expect(text('order')).toBe('9007199254740993');
        const rows = [{ values: { order: 'a', net: '9007199254740993' } }];
        const { series } = chartModel({ columns, rows } as never, {
            x: 'order',
            series: [{ column: 'net', label: 'Net' }],
        });
        expect(series[0]!.values).toEqual([9_007_199_254_740_992]);
        expect(chartCell(series[0]!, 0)).toBe('9007199254740993');
    });

    it('never shows a rounded number as if it were exact', () => {
        const usd: FigureColumn = { kind: 'currency', currency: 'USD', minorUnits: true };
        // The last whole number of cents a number holds, and the next.
        expect(formatFigure(Number.MAX_SAFE_INTEGER, usd)).toBe('$90,071,992,547,410');
        expect(formatFigure(Number.MAX_SAFE_INTEGER + 1, usd)).toBe('$90.1T');
        expect(formatFigure(-Number.MAX_SAFE_INTEGER - 1, usd)).toBe('-$90.1T');
        // To the last cent only from the digits.
        expect(formatExact('9007199254740993', usd)).toBe('$90,071,992,547,409.93');
        expect(formatExact(9_007_199_254_740_992, usd)).toBe('$90.1T');
    });

    it('compares and subtracts whole numbers past 2^53 to their last digit', () => {
        // As numbers the first two are the same, and the last two differ by 2.
        expect(change('9007199254740993', '9007199254740992')).toMatchObject({ difference: 1, direction: 'up' });
        expect(change('9007199254740993', 9_007_199_254_740_990)).toMatchObject({ difference: 3, direction: 'up' });
        expect(change('9007199254740993', '9007199254740993')?.direction).toBe('flat');
        expect(change('9907199254740993', 0)?.ratio).toBeNull();
        expect(change('18014398509481986', '9007199254740993')?.ratio).toBeCloseTo(1, 10);
        expect(change('9007199254740993', 0.5)?.difference).toBeCloseTo(9_007_199_254_740_992, -1);
        const limit = Number.MAX_SAFE_INTEGER + 1;
        expect(['9007199254740991', '9007199254740992', '9007199254740993'].map((n) => besideLimit(n, limit))).toEqual([
            null,
            0,
            1,
        ]);
        expect([limit - 1, 'West', null].map((n) => besideLimit(n, limit))).toEqual([-1, null, null]);
    });

    it('leaves unknown what the rounding of a number past 2^53 could change', () => {
        const past = Number('9007199254740993');
        expect(besideLimit(past, 9_007_199_254_740_992)).toBeNull();
        expect(besideLimit(past, 9_000_000_000_000_000)).toBe(1);
        expect(besideLimit(-past, 0)).toBe(-1);
        expect(change('9007199254740993', past)).toBeNull();
        expect(change(past, past)).toBeNull();
        expect(change(past * 4, '9007199254740993')?.ratio).toBeCloseTo(3, 10);
        // A percent's points past it have rounded digits.
        expect(change('9007199254740993', 0)).toMatchObject({ points: null, direction: 'up' });
        expect(change(0.4, 0.3)?.points).toBeCloseTo(10, 10);
    });

    it('tells two such figures apart by their digits, and rounded ones by what they read', () => {
        const same = (a: SpecCell | undefined, b: SpecCell) => sameFigure(a, b, { unit: 'number' });
        expect(same('9007199254740993', '9007199254740992')).toBe(false);
        expect(same('9007199254740993', '9007199254740993')).toBe(true);
        expect(same(Number('9007199254740993'), '9007199254740993')).toBe(true);
        expect(same(5, 6)).toBe(false);
        expect(same(0.1 + 0.2, 0.3)).toBe(true);
        expect([same(null, null), same(undefined, null), same(5, null)]).toEqual([true, false, false]);
    });

    it('adds a chart’s figures up, but not where only their rounding would be left', () => {
        expect(sumOf([1, null, 2, undefined])).toBe(3);
        expect(sumOf([5, -5])).toBe(0);
        expect(sumOf([null, undefined])).toBeNull();
        // Whole numbers to the last digit, whatever they pass on the way.
        const max = Number.MAX_SAFE_INTEGER;
        expect(sumOf([9e15, 9e15])).toBe('18000000000000000');
        expect(sumOf([max, 2, -max])).toBe(2);
        expect(sumOf(['9007199254740993', '-9007199254740992'])).toBe(1);
        expect(sumOf(['9007199254740993', 0.5])).toBeCloseTo(9_007_199_254_740_992, -1);
        // One rounded already, at the edge too.
        expect(sumOf([max + 1, -1])).toBeNull();
        expect(sumOf([max, 0.5, -max])).toBeNull();
        expect(sumOf([Number.MAX_SAFE_INTEGER + 1, 9e15])).toBeCloseTo(18e15, -14);
        expect(sumOf([9_007_199_254_740_992, -9_007_199_254_740_990])).toBeNull();
        expect(sumOf([1e30, -1e30, 1e17])).toBeNull();
    });

    it('reads a change against which way is good', () => {
        expect(change(110, 100)).toEqual({ difference: 10, ratio: 0.1, points: 1000, direction: 'up', tone: 'good' });
        expect(change(110, 100, 'down')?.tone).toBe('bad');
        expect(change(90, 100, 'down')?.tone).toBe('good');
        expect(change(5, 0)?.ratio).toBeNull();
        expect(change(100, 100)?.tone).toBe('flat');
        expect(change(null, 100)).toBeNull();
    });

    it('keeps huge figures short and exact ones exact', () => {
        const usd = { kind: 'currency', currency: 'USD' } as const;
        const cases: [number, FigureColumn | undefined, string][] = [
            [999_999_999_999_999, undefined, '999,999,999,999,999'],
            [1e15, undefined, '1000T'],
            [1.7e308, undefined, '1.7E308'],
            [-1.7e308, undefined, '-1.7E308'],
            [1e20, usd, '$1E20'],
            [1e20, { kind: 'percent' }, '1E22%'],
        ];
        for (const [value, column, text] of cases) {
            const out = formatFigure(value, column);
            expect(out).toBe(text);
            expect(out.length).toBeLessThanOrEqual(20);
        }
    });

    it('formats by kind: whole currency over 1,000 and whole amounts, cents otherwise, minor units, short axes', () => {
        const usd = { kind: 'currency', currency: 'USD' } as const;
        expect(formatFigure(159_630.25, usd)).toBe('$159,630');
        expect(formatFigure(12, usd)).toBe('$12');
        expect(formatFigure(77.91, usd)).toBe('$77.91');
        expect(formatFigure(7_791, { ...usd, minorUnits: true })).toBe('$77.91');
        expect(formatFigure(50_000, usd, 'short')).toBe('$50K');
        expect(formatFigure(0.718, { kind: 'percent' })).toBe('71.8%');
        expect(formatFigure(18_204, { kind: 'number' })).toBe('18,204');
        expect(formatFigure(null, usd)).toBe('');
    });

    it('labels buckets short on the axis and in full in the tooltip', () => {
        expect(bucketLabel('2026-11-01', 'month', 'short')).toBe('Nov');
        expect(bucketLabel('2026-11-01', 'month', 'full')).toBe('Nov 2026');
        expect(bucketLabel('2026-11-15', 'week', 'full')).toBe('Nov 15, 2026');
        expect(bucketLabel('West', undefined, 'full')).toBe('West');
        // Named alone, a week's first day would read as that day.
        const alone = (value: string, bucket: Bucket) => bucketLabel(value, bucket, 'period').replaceAll(/\s/g, ' ');
        expect(alone('2026-12-07', 'week')).toBe('Dec 7 – 13, 2026');
        expect(alone('2026-11-30', 'week')).toBe('Nov 30 – Dec 6, 2026');
        expect(alone('2026-12-28', 'week')).toBe('Dec 28, 2026 – Jan 3, 2027');
        expect(alone('2026-10-01', 'quarter')).toBe('Oct – Dec 2026');
        expect(alone('2026-12-01', 'month')).toBe('Dec 2026');
        expect(alone('2026-12-07', 'day')).toBe('Dec 7, 2026');
    });

    it('names a quarter by its months, not by the first of them', () => {
        const said = (size: 'short' | 'full') => bucketLabel('2026-04-01', 'quarter', size).replaceAll(/\s/g, ' ');
        expect(said('short')).toBe('Apr – Jun');
        expect(said('full')).toBe('Apr – Jun 2026');
    });
});

describe('the labels under a chart', () => {
    const months = (from: string, count: number) =>
        Array.from({ length: count }, (_, i) => {
            const start = new Date(`${from}-01T00:00:00Z`);
            start.setUTCMonth(start.getUTCMonth() + i);
            return start.toISOString().slice(0, 10);
        });
    const over = (starts: (string | null)[], bucket: 'day' | 'month' | 'year' = 'month') =>
        chartModel(
            {
                columns: [
                    { name: 'time', role: 'time', kind: 'date', label: 'Month' },
                    { name: 'net', role: 'measure', kind: 'number', label: 'Net' },
                ],
                rows: starts.map((time) => ({ values: { time, net: 1 } })),
            } as unknown as Parameters<typeof chartModel>[0],
            { x: 'time', bucket, series: [{ column: 'net', label: 'Net' }] },
        );
    const drawn = (model: ReturnType<typeof over>, every = 1, most = Infinity) =>
        axisLabels(model, every, (labels) => labels.length <= most).map(({ text }) => text);

    it('say the year once for each year, where there is more than one', () => {
        expect(drawn(over(months('2025-11', 4)))).toEqual(['Nov 2025', 'Dec', 'Jan 2026', 'Feb']);
        expect(drawn(over(['2025-12-31', '2026-01-01', '2026-01-02'], 'day'))).toEqual([
            'Dec 31, 2025',
            'Jan 1, 2026',
            'Jan 2',
        ]);
        expect(drawn(over(months('2026-01', 3)))).toEqual(['Jan', 'Feb', 'Mar']);
        expect(drawn(over(['2025-01-01', '2026-01-01'], 'year'))).toEqual(['2025', '2026']);
        expect(drawn(over([null, '2025-12-01', '2026-01-01']))).toEqual(['—', 'Dec 2025', 'Jan 2026']);
    });

    it('say it on the first one drawn, when January’s is left out for room', () => {
        expect(drawn(over(months('2025-02', 24)), 4)).toEqual(['Feb 2025', 'Jun', 'Oct', 'Feb 2026', 'Jun', 'Oct']);
    });

    it('are fewer when the ones with a year don’t fit', () => {
        expect(drawn(over(months('2025-01', 24)), 2, 4)).toEqual(['Jan 2025', 'Jul', 'Jan 2026', 'Jul']);
        expect(drawn(over(months('2025-01', 24)), 2, 0)).toEqual(['Jan 2025']);
    });
});

describe('charts', () => {
    it('reads x from the column it names, else from the answer’s own time column', () => {
        const renamed = {
            columns: [
                { name: 'period', kind: 'number' as const, role: 'period' as const },
                { name: 'paid_on', kind: 'date' as const, role: 'time' as const },
                {
                    name: 'paid_on:previous_year',
                    kind: 'date' as const,
                    role: 'time' as const,
                    window: 'previous_year',
                },
            ],
        };
        expect(chartX(salesByMonth, 'month')).toBe('month');
        expect(chartX(salesByMonth, undefined)).toBe('month');
        expect(chartX(renamed, undefined)).toBe('paid_on');
        expect(chartX({ columns: [] }, undefined)).toBeUndefined();
    });

    it('builds series, the comparison and the partial marks from a result', () => {
        const model = chartModel(salesByMonth, {
            x: 'month',
            bucket: 'month',
            series: [
                { column: 'online', label: 'Online' },
                { column: 'in_store', label: 'In store' },
            ],
            comparison: { column: 'net:previous_year', label: 'Last year' },
        });
        expect(model.labels.slice(0, 2)).toEqual(['Jan', 'Feb']);
        expect(model.series.map((s) => s.values[10])).toEqual([63_800, 49_700]);
        expect(model.comparison?.values[10]).toBe(134_200);
        expect(model.partial.lastIndexOf(true)).toBe(11);
        expect(model.partial.indexOf(true)).toBe(11);
        expect(model.column?.currency).toBe('USD');
    });

    it('marks the partial bucket of the series’ own window', () => {
        const model = chartModel(revenueByWeek, {
            x: 'week',
            series: [{ column: 'revenue:this_quarter', label: 'This quarter' }],
        });
        expect(model.partial.filter(Boolean)).toHaveLength(1);
        const other = chartModel(revenueByWeek, {
            x: 'week',
            series: [{ column: 'revenue:previous_quarter', label: 'Previous quarter' }],
        });
        expect(other.partial.some(Boolean)).toBe(false);
    });

    it('counts the days of a bucket that the range or today cuts, at either end', () => {
        const range = { from: '2026-09-30', to: '2026-12-28' };
        const cut = (start: string, bucket: DateBucket, at: typeof range | null = range) =>
            bucketCuts([{ start, range: at }], bucket, '2026-12-29')?.[0];
        // Its week has today in it, but the range stops the day before.
        expect(cut('2026-12-28', 'week')).toEqual({ days: 1, of: 7 });
        expect(cut('2026-09-28', 'week')).toEqual({ days: 5, of: 7 });
        expect(cut('2026-12-01', 'month')).toEqual({ days: 28, of: 31 });
        expect(cut('2026-07-01', 'quarter')).toEqual({ days: 1, of: 92 });
        expect(cut('2026-01-01', 'year')).toEqual({ days: 90, of: 365 });
        expect(cut('2026-10-05', 'week')).toBeUndefined();
        // Without a range only today cuts one, and it counts. Nothing cuts a day.
        expect(cut('2026-12-28', 'week', null)).toEqual({ days: 2, of: 7 });
        expect(cut('2026-12-29', 'day')).toBeUndefined();
        // Days still to come don't count, and a period that hasn't begun isn't cut.
        const ahead = { from: '2026-12-01', to: '2027-01-06' };
        expect(cut('2026-12-28', 'week', ahead)).toEqual({ days: 2, of: 7 });
        expect(cut('2027-01-04', 'week', ahead)).toBeUndefined();
        const year = { from: '2026-12-10', to: '2027-12-31' };
        const months = bucketsOf(year, 'month', '2026-12-29').map(({ start }) => cut(start, 'month', year));
        expect(months).toEqual([{ days: 20, of: 31 }, ...Array.from({ length: 12 }, () => undefined)]);
        // A range of whole periods that are over cuts nothing.
        const whole = { from: '2026-07-01', to: '2026-09-30' };
        for (const [start, bucket] of [
            ['2026-07-01', 'month'],
            ['2026-09-01', 'month'],
            ['2026-07-01', 'quarter'],
        ] as const) {
            expect(cut(start, bucket, whole)).toBeUndefined();
        }
    });

    it('takes whole months of other lengths for whole, and tells a whole one’s days only beside one that is cut', () => {
        const month = (from: string, to: string) => ({ start: `${from.slice(0, 8)}01`, range: { from, to } });
        const cuts = (own: ReturnType<typeof month>, then: ReturnType<typeof month>) =>
            bucketCuts([own, { ...then, window: 'before' }], 'month', '2026-12-29');
        expect(cuts(month('2026-02-01', '2026-02-28'), month('2024-02-01', '2024-02-29'))).toBeUndefined();
        expect(cuts(month('2026-11-01', '2026-11-30'), month('2026-10-01', '2026-10-31'))).toBeUndefined();
        expect(cuts(month('2026-12-01', '2026-12-29'), month('2025-12-01', '2025-12-31'))).toEqual([
            { days: 29, of: 31 },
            { window: 'before', days: 31, of: 31 },
        ]);
    });

    it('marks a table’s row whose own period is cut, or whose earlier one counts other days', () => {
        const days = (own: number, before: number, of = 7) =>
            rowPartial({
                values: {},
                cut: [
                    { days: own, of: 7 },
                    { window: 'before', days: before, of },
                ],
            });
        expect(days(2, 2)).toBe(true);
        expect(days(7, 2)).toBe(true);
        // As many days in both, though the earlier period has one more.
        expect(days(7, 7, 8)).toBe(false);
        expect(rowPartial({ values: {} })).toBe(false);
        expect(rowPartial({ values: {}, partial: true })).toBe(true);
    });

    it('notes each cut column, and the earlier period beside it only where its days differ', () => {
        const at = ['2026-09-28', '2026-10-05', '2026-12-28'];
        type Days = [days: number, of?: number];
        /** The note's words, in short: `rows` are each column's days, and those of the one before it. */
        const note = (rows: ([own: Days, then: Days] | null)[], starts = at, partial?: true) => {
            const result = {
                columns: [
                    { name: 'week', kind: 'date' as const, role: 'time' as const },
                    { name: 'net', kind: 'number' as const, role: 'measure' as const },
                    { name: 'before', kind: 'number' as const, role: 'measure' as const, window: 'previous_year' },
                ],
                rows: starts.map((week, i) => {
                    const [own, then] = rows[i] ?? [];
                    const cut: BucketCut[] | undefined = own &&
                        then && [
                            { days: own[0], of: own[1] ?? 7 },
                            { window: 'previous_year', days: then[0], of: then[1] ?? 7 },
                        ];
                    return {
                        values: { week, net: 1, before: 1 },
                        ...(cut ? { cut } : {}),
                        ...(i === 2 && partial ? { partial } : {}),
                    };
                }),
            };
            const input = {
                x: 'week',
                bucket: 'week' as const,
                series: [{ column: 'net', label: 'Net' }],
                comparison: { column: 'before', label: 'Last year' },
            };
            return chartNote(result, input, chartModel(result, input));
        };
        const part = (label: string, done: number) => ({ key: 'partial-part', values: { label, done, count: 7 } });
        const both = (partial: object, earlier: object) => ({ key: 'note-both', values: { partial, earlier } });
        const ends = { key: 'partial-list', values: { parts: [part('Sep 28', 5), part('Dec 28', 1)] } };
        const last = { key: 'partial-days', values: { label: 'Dec 28, 2026', done: 1, count: 7 } };
        const name = 'Last year';

        // Both cut alike: nothing of the earlier ones.
        expect(note([[[5], [5]], null, [[1], [1]]])).toEqual(ends);
        expect(note([null, null, [[1], [7]]])).toEqual(
            both(last, { key: 'earlier-whole', values: { name, count: 7 } }),
        );
        expect(note([null, null, [[1], [3]]])).toEqual(
            both(last, { key: 'earlier-days', values: { name, done: 3, count: 7 } }),
        );
        expect(note([[[5], [7]], null, [[1], [4]]])).toEqual(
            both(ends, { key: 'earlier-both', values: { name, days: ['7', '4'] } }),
        );
        // One of the two, or one that is whole itself, goes by its name.
        const whole = { key: 'whole-part', values: { label: 'Dec 28', count: 7 } };
        expect(note([[[5], [5]], null, [[1], [7]]])).toEqual(
            both(ends, { key: 'earlier-list', values: { name, parts: [whole] } }),
        );
        expect(note([[[7], [2]], null, null])).toEqual({
            key: 'earlier-list',
            values: { name, parts: [{ key: 'partial-part', values: { label: 'Sep 28, 2026', done: 2, count: 7 } }] },
        });
        // Too many to name in two lines.
        expect(
            note([
                [[5], [7]],
                [[7], [6]],
                [[1], [7]],
            ]),
        ).toEqual(both(ends, { key: 'earlier-more', values: { name, count: 3 } }));
        expect(note([])).toBeNull();
        // Two that share an axis label keep their years.
        expect(note([[[5], [5]], null, [[1], [1]]], ['2025-12-28', ...at.slice(1)])!.values.parts).toEqual([
            part('Dec 28, 2025', 5),
            part('Dec 28, 2026', 1),
        ]);
        // An answer from before the days were told.
        expect(note([], at, true)).toEqual({ key: 'partial', values: { label: 'Dec 28, 2026' } });
    });
});

it('sums up checks by their worst state', () => {
    expect(worstStatus([{ status: 'pass' }, { status: 'unknown' }])).toBe('unknown');
    expect(worstStatus([{ status: 'unknown' }, { status: 'fail' }])).toBe('fail');
    expect(worstStatus([])).toBeNull();
});

it('gives each column of dates its own step, and none another’s', () => {
    const query = {
        time: { field: 'day', bucket: 'week' },
        groupBy: [{ field: 'shipped', bucket: 'month' }, { field: 'paid' }, { field: 'amount', bucket: { step: 10 } }],
    };
    const of = (name: string, role: SpecColumn['role'], asked: object = query) => stepIn(asked, { name, role });
    expect([of('time', 'time'), of('shipped', 'group'), of('paid', 'group')]).toEqual(['week', 'month', undefined]);
    expect([of('amount', 'group'), of('n', 'measure'), of('shipped', 'field')]).toEqual([
        undefined,
        undefined,
        undefined,
    ]);
    // A list of rows, by two steps of one field.
    const twice = { groupBy: ['year', 'month'].map((bucket) => ({ field: 'day', bucket })) };
    expect([of('day:year', 'group', twice), of('day:month', 'group', twice)]).toEqual(['year', 'month']);
    // Not said yet, as an "auto" step isn't, and nothing at all.
    expect([of('time', 'time', { time: { bucket: 'auto' } }), of('time', 'time', {})]).toEqual([undefined, undefined]);
});
