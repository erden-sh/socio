/**
 * The dates a metric's figure is compared with (`compare` in a metric query,
 * `./metric-refs.ts`), worked out from its window: like with like, so a period
 * that isn't over yet is held against as much of the earlier one.
 *
 * | Window, on December 12 | `previous` | `previous_year` |
 * |---|---|---|
 * | `this_month` | November 1 to 12 | December 1 to 12, last year |
 * | `ytd` | January 1 to December 12, last year | the same |
 * | `trailing_12_months` | the same stretch a year earlier | the same |
 * | `previous_month` | all of October | all of November, last year |
 * | `previous_year` | all of the year before it | the same |
 * | `last_n` | as many days, weeks, months … just before it | the same dates, last year |
 * | `between` | as many days just before it | the same dates, last year |
 *
 * A date the earlier month or year doesn't have is that month's last day: on
 * March 31, March so far is held against all of February, and February 29
 * against February 28. A `between` that ends after today counts as far as
 * today, and one that starts after it is compared with nothing yet.
 *
 * Dates are calendar days, whatever a clock change makes of their hours. A
 * query's own comparison window named `previous_year` is something else: the
 * whole of last calendar year.
 */
import {
    addDays,
    addMonths,
    addUnits,
    bucketEnd,
    bucketsOf,
    bucketStart,
    windowRange,
    type ClosedRange,
} from '../dataset-query/dates.js';
import type { DateBucket, QueryWindow } from '../dataset-query/spec.js';

import type { MetricComparison } from './metric-refs.js';

interface Compared {
    range: ClosedRange;
    /** How many months back its dates are; none when they are a number of days back. */
    months?: number;
}

/** `range` as many months back, day for day. */
const monthsBack = ({ from, to }: ClosedRange, months: number): Compared => ({
    range: { from: addMonths(from, -months), to: addMonths(to, -months) },
    months,
});
/** All of the month or year that is `months` before the one `day` is in. */
const wholePeriod = (day: string, unit: 'month' | 'year', months: number): Compared => {
    const earlier = addMonths(bucketStart(day, unit), -months);
    return { range: { from: earlier, to: bucketEnd(earlier, unit) }, months };
};
/** The days from `from` to `to`, both counted. */
const daysIn = ({ from, to }: ClosedRange) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1;

function compared(window: QueryWindow, compare: MetricComparison, today: string): Compared | null {
    const range = windowRange(window, today);
    if (range.from > today) {
        return null;
    }
    if (window === 'previous_month') {
        return wholePeriod(range.from, 'month', compare === 'previous' ? 1 : 12);
    }
    if (window === 'previous_year') {
        return wholePeriod(range.from, 'year', 12);
    }
    // Nothing is known of the days after today, so their counterparts would be held against nothing.
    const soFar = today < range.to ? { ...range, to: today } : range;
    if (compare === 'previous_year' || window === 'ytd' || window === 'trailing_12_months') {
        return monthsBack(soFar, 12);
    }
    if (window === 'this_month') {
        return monthsBack(soFar, 1);
    }
    if ('between' in window) {
        const days = daysIn(range);
        return { range: { from: addDays(range.from, -days), to: addDays(soFar.to, -days) } };
    }
    const { count, unit } = window.last_n;
    // Both ends counted back from today, so the earlier stretch ends where this one starts, however long its months are.
    const back = (times: number) => addUnits(today, unit, -count * times);
    const months = { day: undefined, week: undefined, month: count, quarter: 3 * count, year: 12 * count }[unit];
    return { range: { from: addDays(back(2), 1), to: back(1) }, ...(months ? { months } : {}) };
}

/** The dates `window` is compared with, on `today` in the query's zone; null for one that hasn't started. */
export const comparedRange = (window: QueryWindow, compare: MetricComparison, today: string): ClosedRange | null =>
    compared(window, compare, today)?.range ?? null;

/**
 * For each step a chart of `window` draws, by its first day, the step it is
 * compared with. Days go by their date when the comparison does (March 5 with
 * March 5), so a leap day shifts nothing after it; anything else goes by its
 * place, the first week with the first week. Null for a step with no
 * counterpart: a February 29, the 31st beside a shorter month, a day or week still to come.
 *
 * The earlier dates may have a step no other is compared with, such as last
 * year's February 29. It counts in the total and is drawn beside nothing.
 */
export function comparedSteps(
    window: QueryWindow,
    compare: MetricComparison,
    bucket: DateBucket,
    today: string,
): Map<string, string | null> {
    const steps = bucketsOf(windowRange(window, today), bucket, today).map(({ start }) => start);
    const earlier = compared(window, compare, today);
    const starts = earlier ? bucketsOf(earlier.range, bucket, today).map(({ start }) => start) : [];
    const has = new Set(starts);
    const months = bucket === 'day' ? earlier?.months : undefined;
    const counterpart = (start: string, place: number) => {
        if (start > today) {
            return null;
        }
        if (months === undefined) {
            return starts[place] ?? null;
        }
        const same = addMonths(start, -months);
        return same.slice(8) === start.slice(8) && has.has(same) ? same : null;
    };
    return new Map(steps.map((start, place) => [start, counterpart(start, place)]));
}
