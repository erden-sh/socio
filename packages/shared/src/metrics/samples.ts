/**
 * Nightly samples: the value a level (a balance, such as open orders) had on a
 * day, kept because its table only says what it is now. A published version is
 * sampled whole, and by one split at a time.
 *
 * A day has a value, a reason why it has none, or nothing at all when no
 * sample was tried (the server was down). It is never filled in afterwards.
 */
import type { FieldKind } from '../dataset-query/kinds.js';
import type { SpecCell } from '../dataset-query/result.js';
import type { QueryMeasure } from '../dataset-query/spec.js';

import { exprValue } from './figure.js';

/** The bounds of a day's samples. */
export const METRIC_SAMPLE_LIMITS = {
    /** The most groups a split is kept with: one with more isn't kept that day. */
    groups: 50,
    /** The splits a version is sampled by: the first of its dimensions that can be. */
    splits: 5,
    /** After this many nights in a row in which a split's read ran out of time, it isn't tried again. */
    slowNights: 3,
} as const;

/**
 * How a sample went. Only `taken` has a figure; the others say why there is none:
 * - `too_many_groups`: a split with more than `METRIC_SAMPLE_LIMITS.groups` groups.
 * - `other_values`: a split with a value that isn't one of its field's choices, which may be a name or free text, of a figure that doesn't add up (`addedUp`).
 * - `unit_changed`: what its columns hold changed since the version was published.
 * - `owner_left`: it is read as its owner, who is no longer an active person.
 * - `owner_no_access`: its owner can't read its data any more.
 * - `timed_out`: its query ran out of time; it isn't tried again that night, nor are the splits of a whole figure that did.
 * - `too_slow`: a split that timed out `METRIC_SAMPLE_LIMITS.slowNights` nights in a row. It isn't read any more: only a new version is.
 * - `failed`: its query didn't run, or ended for another reason.
 */
export const METRIC_SAMPLE_STATES = [
    'taken',
    'too_many_groups',
    'other_values',
    'unit_changed',
    'owner_left',
    'owner_no_access',
    'timed_out',
    'too_slow',
    'failed',
] as const;
export type MetricSampleState = (typeof METRIC_SAMPLE_STATES)[number];

/**
 * Why a dimension isn't sampled on any day:
 * - `not_a_choice`: its field holds neither one of a set of choices nor a yes or no. A sample outlives its rows, so it never keeps what may be a name or free text.
 * - `too_many_splits`: `METRIC_SAMPLE_LIMITS.splits` others come before it.
 */
export type UnsampledSplit = 'not_a_choice' | 'too_many_splits';

/** Each of a metric's dimensions, with why it isn't sampled when it isn't. `kindOf`: what its table says a field holds. */
export function sampleSplits(
    dimensions: readonly string[],
    kindOf: (field: string) => FieldKind | undefined,
): Array<{ field: string; why?: UnsampledSplit }> {
    let sampled = 0;
    return dimensions.map((field) => {
        const kind = kindOf(field);
        if (kind !== 'select' && kind !== 'checkbox') {
            return { field, why: 'not_a_choice' };
        }
        sampled += 1;
        return sampled > METRIC_SAMPLE_LIMITS.splits ? { field, why: 'too_many_splits' } : { field };
    });
}

/**
 * Several groups' rows of a level's own query as the one row it would give for
 * them together: each sum and count added up, then what is worked out from those.
 * Undefined where that can't be told: a measure that is neither a sum nor a count,
 * amounts that come as text, or whole numbers too large to add up exactly.
 */
export function addedUp(
    rows: ReadonlyArray<Readonly<Record<string, SpecCell>>>,
    measures: readonly QueryMeasure[],
): Record<string, SpecCell> | undefined {
    const { MAX_SAFE_INTEGER } = Number;
    const all: Record<string, SpecCell> = {};
    const cellsOf = (name: string) => rows.map((row) => row[name] ?? null).filter((cell) => cell !== null);
    for (const m of measures) {
        if (!('op' in m)) {
            continue;
        }
        const cells = cellsOf(m.name);
        const numbers = cells.filter((cell) => typeof cell === 'number');
        // By their sizes, since on the way to a small sum there may be one too large.
        const size = numbers.reduce((sum, n) => sum + Math.abs(n), 0);
        if ((m.op !== 'sum' && m.op !== 'count') || numbers.length < cells.length || size > MAX_SAFE_INTEGER) {
            return undefined;
        }
        // Nothing to add up isn't 0, as in the query.
        all[m.name] = cells.length ? numbers.reduce((sum, n) => sum + n, 0) : null;
    }
    for (const m of measures) {
        if ('running' in m) {
            return undefined;
        }
        if ('expr' in m) {
            const value = exprValue(m.expr, (name) => Number(all[name] ?? 0));
            if (!Number.isFinite(value) || Math.abs(value) > MAX_SAFE_INTEGER) {
                return undefined;
            }
            all[m.name] = cellsOf(m.name).length ? value : null;
        }
    }
    return all;
}
