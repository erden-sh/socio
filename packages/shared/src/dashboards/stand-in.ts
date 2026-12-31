/**
 * The measures a query over metrics is sent with to those who draw it: what
 * each figure's column is called, and nothing of what it is counted from.
 */
import type { BaseMeasure } from '../dataset-query/spec.js';

/**
 * A figure's measure, by its metric's name. No table has a column of this name (`:`), so a client that
 * saved the expanded definition as its own is refused, never given a count under the metric's name.
 */
export const standIn = (name: string): BaseMeasure => ({ name, op: 'sum', field: `${name}:figure` });

/**
 * Whether a query as it is sent stands for one over metrics: the tables they
 * read, and the columns their dates are in, aren't in it, but for the first's.
 */
export function standsForMetrics(query: object): boolean {
    const { measures } = query as { measures?: unknown };
    return (
        Array.isArray(measures) &&
        measures.some((one: Partial<BaseMeasure> | null) => !!one?.name && one.field === standIn(one.name).field)
    );
}
