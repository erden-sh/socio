/**
 * Nightly samples: the value a level (a balance, such as open orders) had on a
 * day, kept because its table only says what it is now. A published version is
 * sampled whole, and by one split at a time.
 *
 * A day has a value, a reason why it has none, or nothing at all when no
 * sample was tried (the server was down). It is never filled in afterwards.
 */
import { addDays, type ClosedRange } from '../dataset-query/dates.js';
import type { FieldKind } from '../dataset-query/kinds.js';

/** The bounds of a day's samples. */
export const METRIC_SAMPLE_LIMITS = {
    /** The most groups a split is kept with: one with more isn't kept that day. */
    groups: 50,
    /** The splits a version is sampled by: the first of its dimensions that can be. */
    splits: 5,
    /** After this many nights in a row in which a split's read ran out of time, it isn't tried again. */
    slowNights: 3,
    /** A period's figure is its last sampled day's, if that is among this many days at its end: the 3rd never stands for a month. */
    endDays: 7,
} as const;

/**
 * How a sample went. Only `taken` has a figure; the others say why there is none:
 * - `too_many_groups`: a split with more than `METRIC_SAMPLE_LIMITS.groups` groups.
 * - `other_values`: a split with a value that isn't one of its field's choices, which may be a name or free text.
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

/** Why a level has no figure for a period. */
export interface NotSampled {
    /** How the last night of it that was tried went; absent when none was, at its end. */
    why?: Exclude<MetricSampleState, 'taken'>;
    /** The last day in it that was sampled: too long before its end to stand for it. */
    last?: string;
    /** For a period before it: the first day that was ever sampled. */
    since?: string;
}
/** The day a level's past figure is from, or why there is none. */
export type SampleNote = { sampledOn: string } | { notSampled: NotSampled };

/**
 * What stands for a level at the end of a period: its last sampled day, unless
 * that is more than `METRIC_SAMPLE_LIMITS.endDays` before the end. `samples`:
 * by day. `first`: the first day the level was ever sampled.
 */
export function sampleAtEnd<S extends { day: string; state: MetricSampleState }>(
    samples: readonly S[],
    { from, to }: ClosedRange,
    first: string | undefined,
): { sample?: S; note: SampleNote } {
    const inside = samples.filter(({ day }) => day >= from && day <= to);
    const near = addDays(to, 1 - METRIC_SAMPLE_LIMITS.endDays);
    const sample = inside.findLast(({ state }) => state === 'taken');
    if (sample && sample.day >= near) {
        return { sample, note: { sampledOn: sample.day } };
    }
    const tried = inside.findLast(({ day }) => day >= near)?.state;
    return {
        note: {
            notSampled: {
                ...(tried && tried !== 'taken' ? { why: tried } : {}),
                ...(sample ? { last: sample.day } : {}),
                ...(first !== undefined && first > to ? { since: first } : {}),
            },
        },
    };
}
