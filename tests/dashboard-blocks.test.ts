import { describe, expect, it } from 'vitest';

import {
    chartX,
    bucketLabel,
    change,
    chartModel,
    formatFigure,
    type FigureColumn,
    partialDays,
    tileFigure,
    worstStatus,
} from '@socio/shared/dashboards/blocks';
import { revenueByWeek, salesByMonth, salesTiles } from '@socio/shared/dashboards/fixtures';
import { BLOCK_STEPS, PAGE_STEPS, niceTicks } from '@socio/shared/dashboards/scale';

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

    it('reads a change against which way is good', () => {
        expect(change(110, 100)).toEqual({ difference: 10, ratio: 0.1, direction: 'up', tone: 'good' });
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
    });

    it('says how far a partial bucket has run', () => {
        expect(partialDays('2026-12-01', '2026-12-02', 'month')).toEqual({ done: 2, total: 31 });
        expect(partialDays('2026-11-29', '2026-12-02', 'week')).toEqual({ done: 4, total: 7 });
        expect(partialDays('2026-10-01', '2026-12-02', 'quarter')).toEqual({ done: 63, total: 92 });
        expect(partialDays('2024-01-01', '2024-12-31', 'year')).toEqual({ done: 366, total: 366 });
        expect(partialDays('2026-12-02', '2026-12-02', 'day')).toBeNull();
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
});

it('sums up checks by their worst state', () => {
    expect(worstStatus([{ status: 'pass' }, { status: 'unknown' }])).toBe('unknown');
    expect(worstStatus([{ status: 'unknown' }, { status: 'fail' }])).toBe('fail');
    expect(worstStatus([])).toBeNull();
});
