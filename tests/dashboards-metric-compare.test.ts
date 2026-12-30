// The dates a figure is compared with: as much of the earlier period as there
// is of this one, across leap days, short months, New Year and clock changes.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { comparedDates, comparedRange, comparedSteps } from '@socio/shared/dashboards/metric-compare';
import { addDays, todayIn, windowRange } from '@socio/shared/dataset-query/dates';
import { NAMED_WINDOWS, type QueryWindow } from '@socio/shared/dataset-query/spec';

import { specFixture } from './helpers/spec-fixture.js';

const last = (count: number, unit: 'day' | 'week' | 'month' | 'quarter' | 'year'): QueryWindow => ({
    last_n: { count, unit },
});
const between = (from: string, to: string): QueryWindow => ({ between: [from, to] });
/** "from..to" of what `window` is compared with on `today`. */
const previous = (window: QueryWindow, today: string) => {
    const { from, to } = comparedRange(window, 'previous', today)!;
    return `${from}..${to}`;
};
const lastYear = (window: QueryWindow, today: string) => {
    const { from, to } = comparedRange(window, 'previous_year', today)!;
    return `${from}..${to}`;
};

describe('the dates a window is compared with', () => {
    it('are as much of the earlier period as there is of one still running', () => {
        expect(previous('this_month', '2026-12-12')).toBe('2026-11-01..2026-11-12');
        expect(lastYear('this_month', '2026-12-12')).toBe('2025-12-01..2025-12-12');
        for (const compare of [previous, lastYear]) {
            expect(compare('ytd', '2026-12-12')).toBe('2025-01-01..2025-12-12');
            expect(compare('trailing_12_months', '2026-12-12')).toBe('2025-01-01..2025-12-12');
            expect(compare('previous_year', '2026-12-12')).toBe('2024-01-01..2024-12-31');
        }
        // A window whose dates were written out runs until its last day too.
        const december = between('2026-12-01', '2026-12-31');
        expect(previous(december, '2026-12-12')).toBe('2026-10-31..2026-11-11');
        expect(lastYear(december, '2026-12-12')).toBe('2025-12-01..2025-12-12');
        expect(previous(december, '2027-03-01')).toBe('2026-10-31..2026-11-30');
        expect(lastYear(december, '2026-12-01')).toBe('2025-12-01..2025-12-01');
        // One that hasn't started has nothing to hold against anything yet.
        for (const compare of ['previous', 'previous_year'] as const) {
            expect(comparedRange(december, compare, '2026-11-30')).toBeNull();
            const steps = comparedSteps(december, compare, 'day', '2026-11-30');
            expect(steps.size).toBe(31);
            expect(new Set(steps.values())).toEqual(new Set([null]));
        }
    });

    it('hold a quarter against a quarter: as much of it as there is, or all of it', () => {
        expect(previous('this_quarter', '2026-12-12')).toBe('2026-07-01..2026-09-12');
        expect(lastYear('this_quarter', '2026-12-12')).toBe('2025-10-01..2025-12-12');
        expect(previous('this_quarter', '2026-12-31')).toBe('2026-07-01..2026-09-30');
        expect(previous('previous_quarter', '2026-12-12')).toBe('2026-04-01..2026-06-30');
        expect(lastYear('previous_quarter', '2026-12-12')).toBe('2025-07-01..2025-09-30');
        expect(previous('previous_quarter', '2027-01-01')).toBe('2026-07-01..2026-09-30');
        expect(lastYear('previous_quarter', '2028-04-01')).toBe('2027-01-01..2027-03-31');
    });

    it('end with the month where it is shorter', () => {
        expect(previous('this_month', '2026-03-31')).toBe('2026-02-01..2026-02-28');
        expect(previous('this_month', '2028-03-31')).toBe('2028-02-01..2028-02-29');
        expect(previous('this_month', '2026-12-31')).toBe('2026-11-01..2026-11-30');
        // February is over on the 28th, and is still held against 28 days.
        expect(previous('this_month', '2026-02-28')).toBe('2026-01-01..2026-01-28');
        expect(previous(last(1, 'month'), '2026-03-31')).toBe('2026-02-01..2026-02-28');
        expect(previous('previous_month', '2026-04-10')).toBe('2026-02-01..2026-02-28');
    });

    it('hold a leap day against February 28', () => {
        expect(lastYear('this_month', '2028-02-29')).toBe('2027-02-01..2027-02-28');
        expect(previous('ytd', '2028-02-29')).toBe('2027-01-01..2027-02-28');
        expect(lastYear(between('2028-02-29', '2028-03-10'), '2028-06-01')).toBe('2027-02-28..2027-03-10');
        // The same dates, not one more; but all of a month is held against all of it.
        expect(lastYear(between('2029-02-01', '2029-02-28'), '2029-06-01')).toBe('2028-02-01..2028-02-28');
        expect(lastYear('previous_month', '2029-03-15')).toBe('2028-02-01..2028-02-29');
    });

    it('cross New Year', () => {
        expect(previous(last(1, 'week'), '2027-01-03')).toBe('2026-12-21..2026-12-27');
        expect(previous(last(1, 'week'), '2027-01-10')).toBe('2026-12-28..2027-01-03');
        expect(lastYear(last(1, 'week'), '2027-01-03')).toBe('2025-12-28..2026-01-03');
        expect(previous(last(1, 'quarter'), '2027-02-15')).toBe('2026-08-16..2026-11-15');
        expect(lastYear(last(1, 'quarter'), '2027-02-15')).toBe('2025-11-16..2026-02-15');
        expect(previous('this_month', '2027-01-15')).toBe('2026-12-01..2026-12-15');
        expect(previous('previous_month', '2027-01-15')).toBe('2026-11-01..2026-11-30');
        expect(previous(between('2026-12-30', '2027-01-02'), '2027-02-01')).toBe('2026-12-26..2026-12-29');
    });

    it('always end before the window starts, and right before it when the window is a stretch of days', () => {
        const days = [1, 7, 30, 90].map((count) => last(count, 'day'));
        const stretches = [...days, last(2, 'week'), last(1, 'month'), last(5, 'month'), last(1, 'quarter')];
        const periods = NAMED_WINDOWS;
        // Every day of a leap year and the years around it.
        for (let today = '2027-01-01'; today < '2030-01-01'; today = addDays(today, 1)) {
            for (const window of [...stretches, ...periods]) {
                const { from } = windowRange(window, today);
                const { from: start, to } = comparedRange(window, 'previous', today)!;
                expect(start <= to && to < from, `${JSON.stringify(window)} on ${today}`).toBe(true);
                if (typeof window === 'object') {
                    expect(addDays(to, 1), `${JSON.stringify(window)} on ${today}`).toBe(from);
                }
            }
        }
    });
});

describe('some of a window’s days', () => {
    const beside = (
        window: QueryWindow,
        compare: 'previous' | 'previous_year',
        from: string,
        to: string,
        at: string,
    ) => {
        const dates = comparedDates(window, compare, { from, to }, at);
        return dates && `${dates.from}..${dates.to}`;
    };
    const later = '2029-12-31';

    it('are compared with the days as far back as the window’s are', () => {
        const quarter = between('2025-09-01', '2025-11-30');
        expect(beside(quarter, 'previous', '2025-11-01', '2025-11-30', later)).toBe('2025-08-02..2025-08-31');
        expect(beside(quarter, 'previous', '2025-09-01', '2025-09-30', later)).toBe('2025-06-02..2025-07-01');
        expect(beside(last(12, 'month'), 'previous', '2026-12-01', '2026-12-31', '2026-12-12')).toBe(
            '2025-12-01..2025-12-12',
        );
        // Only its days in the window count, and those that have come.
        expect(beside(between('2025-11-10', '2025-11-20'), 'previous', '2025-11-01', '2025-11-30', later)).toBe(
            '2025-10-30..2025-11-09',
        );
        expect(beside(quarter, 'previous', '2025-12-01', '2025-12-31', later)).toBeNull();
        expect(beside(quarter, 'previous', '2025-11-20', '2025-11-20', '2025-11-12')).toBeNull();
    });

    it('go with the same dates, and all of a month with all of the earlier one', () => {
        const years = between('2028-01-01', '2029-12-31');
        expect(beside(years, 'previous_year', '2029-02-01', '2029-02-28', later)).toBe('2028-02-01..2028-02-29');
        expect(beside(years, 'previous_year', '2029-02-28', '2029-02-28', later)).toBe('2028-02-28..2028-02-28');
        expect(beside(years, 'previous_year', '2028-02-29', '2028-02-29', later)).toBeNull();
        expect(beside(years, 'previous_year', '2028-02-29', '2028-03-06', later)).toBe('2027-03-01..2027-03-06');
    });

    it('are, day by day, the ones a chart of days draws beside them', () => {
        const windows = [last(10, 'day'), last(3, 'month'), 'ytd', 'this_month', 'trailing_12_months'] as const;
        for (const today of ['2028-02-29', '2028-03-31', '2029-03-01']) {
            for (const window of [...windows, 'previous_month', between('2028-02-20', '2028-04-05')] as const) {
                for (const compare of ['previous', 'previous_year'] as const) {
                    const steps = [...comparedSteps(window, compare, 'day', today)];
                    // A window of one day is held against all it is compared with.
                    for (const [day, then] of steps.length > 1 ? steps : []) {
                        const same = then && `${then}..${then}`;
                        expect(beside(window, compare, day, day, today), `${JSON.stringify(window)} ${day}`).toBe(same);
                    }
                }
            }
        }
    });
});

describe('the steps of a chart', () => {
    const steps = (...of: Parameters<typeof comparedSteps>) => comparedSteps(...of);

    it('go with the same date, so a leap day shifts none after it', () => {
        const leap = steps('ytd', 'previous_year', 'day', '2028-03-02');
        expect([...leap].slice(-4)).toEqual([
            ['2028-02-28', '2027-02-28'],
            ['2028-02-29', null],
            ['2028-03-01', '2027-03-01'],
            ['2028-03-02', '2027-03-02'],
        ]);
        const after = steps('ytd', 'previous_year', 'day', '2029-03-02');
        expect(after.get('2029-03-01')).toBe('2028-03-01');
        expect([...after.values()]).not.toContain('2028-02-29');
    });

    it('have no counterpart past a shorter month, or on a day still to come', () => {
        const march = steps('this_month', 'previous', 'day', '2026-03-31');
        expect([...march].slice(27, 29)).toEqual([
            ['2026-03-28', '2026-02-28'],
            ['2026-03-29', null],
        ]);
        const december = steps(between('2026-12-01', '2026-12-31'), 'previous_year', 'day', '2026-12-12');
        expect(december.size).toBe(31);
        expect(december.get('2026-12-12')).toBe('2025-12-12');
        expect(december.get('2026-12-13')).toBeNull();
        // The earlier dates may fall in one step more: it isn't lent to a step to come.
        for (const compare of ['previous', 'previous_year'] as const) {
            const weeks = steps(between('2025-12-01', '2025-12-31'), compare, 'week', '2025-12-07');
            expect([...weeks.values()].map((week) => week !== null)).toEqual([true, false, false, false, false]);
            const quarters = steps(between('2026-02-01', '2026-06-30'), compare, 'quarter', '2026-03-20');
            expect(quarters.get('2026-04-01')).toBeNull();
        }
    });

    it('go by their place otherwise: days in a stretch of days, weeks, months and quarters', () => {
        expect([...steps(last(3, 'day'), 'previous', 'day', '2027-01-02')]).toEqual([
            ['2026-12-31', '2026-12-28'],
            ['2027-01-01', '2026-12-29'],
            ['2027-01-02', '2026-12-30'],
        ]);
        expect([...steps(last(2, 'week'), 'previous', 'week', '2027-01-10')]).toEqual([
            ['2026-12-28', '2026-12-14'],
            ['2027-01-04', '2026-12-21'],
        ]);
        expect([...steps('ytd', 'previous_year', 'month', '2026-02-10')]).toEqual([
            ['2026-01-01', '2025-01-01'],
            ['2026-02-01', '2025-02-01'],
        ]);
        expect([...steps(last(2, 'quarter'), 'previous', 'quarter', '2026-12-31')]).toEqual([
            ['2026-07-01', '2026-01-01'],
            ['2026-10-01', '2026-04-01'],
        ]);
    });
});

describe('days of 23 and 25 hours', () => {
    // A row on every hour, on the hour, from March 6 to 10 and October 30 to November 3, 2026, in New York.
    const zone = 'America/New_York';
    const hours = (from: number, count: number) =>
        Array.from({ length: count }, (_, i) => new Date(from + i * 3_600_000).toISOString());
    let f: Awaited<ReturnType<typeof specFixture>>;
    beforeAll(async () => {
        const at = [...hours(Date.UTC(2026, 2, 6, 5), 5 * 24 - 1), ...hours(Date.UTC(2026, 9, 30, 4), 5 * 24 + 1)];
        f = await specFixture([
            {
                name: 'visits',
                columns: [
                    { name: 'id', type: 'INTEGER', primaryKey: true },
                    { name: 'seen_at', type: 'DATETIME' },
                ],
                settings: [{ column: 'seen_at', kind: 'datetime' }],
                rows: at.map((seen_at, id) => ({ id, seen_at })),
            },
        ]);
    });
    afterAll(() => f.close());

    const count = async ({ from, to }: { from: string; to: string }) => {
        const { rows } = await f.run({
            measures: [{ name: 'visits', op: 'count' }],
            time: { field: 'seen_at' },
            window: { between: [from, to] },
            timeZone: zone,
        });
        return rows[0]!.values.visits;
    };

    it('are whole days to a comparison, however long', async () => {
        for (const [today, long, before] of [
            ['2026-03-08', 23, '2026-03-07'],
            ['2026-11-01', 25, '2026-10-31'],
        ] as const) {
            const after = addDays(today, 1);
            const day = last(1, 'day');
            expect(comparedRange(day, 'previous', today)).toEqual({ from: before, to: before });
            expect(await count(comparedRange(day, 'previous', today)!)).toBe(24);
            expect(await count(comparedRange(day, 'previous', after)!)).toBe(long);
            // Two days up to the change, and the two before: neither loses or repeats an hour.
            expect(await count(windowRange(last(2, 'day'), today))).toBe(24 + long);
        }
    });

    it('start and end by the clock of the place', () => {
        // 11:30 p.m. on the day the clocks change, and half an hour later.
        expect(todayIn(zone, Date.UTC(2026, 2, 9, 3, 30))).toBe('2026-03-08');
        expect(todayIn(zone, Date.UTC(2026, 2, 9, 4))).toBe('2026-03-09');
        expect(todayIn(zone, Date.UTC(2026, 10, 2, 4, 30))).toBe('2026-11-01');
        expect(todayIn(zone, Date.UTC(2026, 10, 2, 5))).toBe('2026-11-02');
    });
});
