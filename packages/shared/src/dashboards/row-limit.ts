/**
 * `"limit"` in a block's query: only its first groups by the query's order
 * ("the largest 20"), with or without one row for all the others. The groups
 * are chosen over all the block's dates together, so a chart by step shows
 * the same ones in each.
 */
import { z } from 'zod';

import { coded, specPath, type QuerySort, type SpecProblem } from '../dataset-query/spec.js';

import type { MetricComparison } from './metric-compare.js';

export const ROW_LIMIT_MAX = 100;
/**
 * How many groups the server ranks for itself, where the database can't: by a ratio, whose two parts may be of two
 * tables, or beside other metrics. Reading the rows is what takes the time, so a lower number wouldn't be quicker.
 */
export const RANKED_GROUPS_MAX = 5_000;

export const rowLimit = z
    .object({
        /** How many groups. */
        rows: z.number().int().min(1).max(ROW_LIMIT_MAX),
        /** The rest as one more row, always the last (`SpecRow.other`). */
        others: z.boolean().optional(),
    })
    .strict();
export type RowLimit = z.infer<typeof rowLimit>;

/** What the first groups are chosen by: `sort` without the steps and by the figures' own names, over the earlier dates when it names theirs. */
export interface LimitOrder {
    sort: QuerySort[];
    earlier: boolean;
}

/** What a query with a limit is, whichever kind: `times`, what its steps are called, if it has any; `figures`, its measures or metrics. */
export interface LimitedQuery {
    limit: unknown;
    groups: number;
    sort: readonly QuerySort[];
    times: readonly string[];
    figures: readonly string[];
    compare?: MetricComparison | undefined;
}

/** The order the groups are chosen in, or why there is none; `path`: the query's place in the definition. */
export function limitOrder(
    { limit, groups, sort, times, figures, compare }: LimitedQuery,
    path: ReadonlyArray<string | number> = [],
): LimitOrder | SpecProblem {
    if (!rowLimit.safeParse(limit).success) {
        const message = `A limit is { "rows": 1 to ${ROW_LIMIT_MAX} }, with "others": true for one more row of all the rest.`;
        return coded(specPath([...path, 'limit']), 'limit_form', message);
    }
    const by = sort.filter(({ field }) => !times.includes(field));
    if (!groups || !by.length) {
        const message = 'A limit keeps the first groups: add "groupBy", and a "sort" that says which come first.';
        return coded(specPath([...path, 'limit']), 'limit_order', message);
    }
    const own = new Map(compare ? figures.map((name) => [`${name}:${compare}`, name]) : []);
    const [now, then] = [by.some(({ field }) => figures.includes(field)), by.some(({ field }) => own.has(field))];
    if (now && then) {
        const message = 'With a limit, sort by the figures of one of the two dates, not of both.';
        return coded(specPath([...path, 'sort']), 'limit_two_dates', message);
    }
    return { sort: by.map((one) => ({ ...one, field: own.get(one.field) ?? one.field })), earlier: then };
}
