/**
 * The step a chart's or a table's time axis gets when its query says
 * `"bucket": "auto"`: the server chooses it by the length of the dates each
 * run covers, and names it in the answer (`SpecResult.step`). Only the query
 * says `auto`: the block's own `bucket`, which clients from before check, is left
 * out, so they draw the same points with their dates as labels.
 */
import type { ClosedRange } from '../dataset-query/dates.js';
import type { DateBucket } from '../dataset-query/spec.js';

export const AUTO_STEP = 'auto';

/** The most points a fixed step gives over a range the reader chose; past it, the block asks for a shorter one. */
export const MAX_POINTS = 400;

/** Each step with the most days it is used for: 31 days, 27 weeks, 3 years and 10 years. */
const STEPS: ReadonlyArray<readonly [step: DateBucket, days: number]> = [
    ['day', 31],
    ['week', 27 * 7],
    ['month', 3 * 365 + 1],
    ['quarter', 10 * 365 + 3],
];

/** The step for these dates: at most about 40 points for up to 40 years. */
export function autoStep({ from, to }: ClosedRange): DateBucket {
    const days = Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1;
    return STEPS.find(([, most]) => days <= most)?.[0] ?? 'year';
}

/** Whether a query leaves its step to the server. */
export const isAutoStep = (query: Readonly<Record<string, unknown>>): boolean =>
    (query.time as { bucket?: unknown } | null | undefined)?.bucket === AUTO_STEP;
