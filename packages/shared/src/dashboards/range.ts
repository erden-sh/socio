/**
 * A dashboard's date range: its window parameter named `range` that takes
 * any window and is kept in the link. Blocks and checks follow it with
 * `"window": { "$param": "range" }`, as they read any parameter; one with
 * dates of its own keeps them, and the page says so.
 */
import { todayIn, windowRange, type ClosedRange } from '../dataset-query/dates.js';
import type { QueryWindow } from '../dataset-query/spec.js';

import type { DashboardParam, ReadDefinition } from './definition.js';
import { encodeWindow } from './params.js';

export const RANGE_PARAM = 'range';
export type RangeParam = Extract<DashboardParam, { kind: 'window' }>;

/** The parameter that is the dashboard's date range, if it has one. */
export const rangeParam = (def: Pick<ReadDefinition, 'parameters'>): RangeParam | undefined =>
    (def.parameters ?? []).find(
        (param): param is RangeParam =>
            param.name === RANGE_PARAM && param.kind === 'window' && !param.choices && param.remember === 'url',
    );

/** Whether two sets of settings differ in the date range and nothing else. */
export function onlyRangeDiffers(a: Readonly<Record<string, unknown>>, b: Readonly<Record<string, unknown>>): boolean {
    const text = (values: Readonly<Record<string, unknown>>, ranges: boolean) =>
        JSON.stringify(
            Object.entries(values)
                .filter(([name]) => (name === RANGE_PARAM) === ranges)
                .sort(([x], [y]) => (x < y ? -1 : 1)),
        );
    return text(a, false) === text(b, false) && text(a, true) !== text(b, true);
}

/** Two windows that name the same days, however their keys are ordered. */
export const sameDates = (a: QueryWindow, b: QueryWindow) => encodeWindow(a) === encodeWindow(b);

/** A window's days, with today in `timeZone`: never the reader's own. */
export const rangeDays = (window: QueryWindow, timeZone: string, now: number = Date.now()): ClosedRange =>
    windowRange(window, todayIn(timeZone, now));
