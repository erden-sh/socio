/**
 * A range of days as an agent writes it, in one word: `previous_month`,
 * `last_6_weeks` or `2026-10-01..2026-12-31`. It becomes the query spec's own
 * window, which works out the days, so that no agent counts them itself.
 */
import {
    NAMED_WINDOWS,
    queryWindow,
    RELATIVE_UNITS,
    type NamedWindow,
    type QueryWindow,
} from '../dataset-query/spec.js';

/** Other words for the named windows. */
const ALSO: Readonly<Record<string, NamedWindow>> = {
    last_month: 'previous_month',
    last_quarter: 'previous_quarter',
    last_year: 'previous_year',
    this_year: 'ytd',
};
const LAST_N = new RegExp(`^last_(\\d{1,9})_(${RELATIVE_UNITS.join('|')})s?$`);
const DAYS = /^(\d{4}-\d{2}-\d{2})\.\.(\d{4}-\d{2}-\d{2})$/;

/** Forms to show whoever wrote one that can't be read. */
export const RANGE_EXAMPLES = 'last_month, last_6_weeks or 2026-10-01..2026-12-31';

/** Whether the calendar has this day: there is no February 30. */
const exists = (day: string) => {
    const at = Date.parse(`${day}T00:00:00Z`);
    return !Number.isNaN(at) && new Date(at).toISOString().startsWith(day);
};

/** The window a range's text names; undefined when it can't be read, or its days don't exist or run backwards. */
export function rangeWindow(input: string): QueryWindow | undefined {
    const text = input.trim().toLowerCase();
    const named = Object.hasOwn(ALSO, text) ? ALSO[text] : NAMED_WINDOWS.find((name) => name === text);
    if (named) {
        return named;
    }
    const last = LAST_N.exec(text);
    if (last) {
        // The window's own limits decide how many.
        return queryWindow.safeParse({ last_n: { count: Number(last[1]), unit: last[2] } }).data;
    }
    const [, from, to] = DAYS.exec(text) ?? [];
    return from && to && exists(from) && exists(to) && from <= to ? { between: [from, to] } : undefined;
}
