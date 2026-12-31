/** What is to be said of a level's past figure, for an agent: the day it is from, or what is known of why there is none. */
import {
    METRIC_SAMPLE_LIMITS,
    type NeverSampled,
    type NotSampled,
    type SampleNote,
    type UntriedLevel,
} from './samples.js';

/** Why a night wasn't recorded. */
const NOT_SAMPLED: Record<NonNullable<NotSampled['why']>, string> = {
    too_many_groups: 'It had too many groups.',
    other_values: 'Some values aren’t on the field’s list.',
    unit_changed: 'Its unit changed and its owner hasn’t confirmed it.',
    owner_left: 'Its owner had left.',
    owner_no_access: 'Its owner could no longer read the data.',
    timed_out: 'Reading it took too long.',
    too_slow: 'Reading it takes too long.',
    failed: 'Reading it failed.',
};
/** Why no night ever has it. */
const NEVER: Record<NeverSampled, string> = {
    not_a_choice: 'A level is recorded only by fields with a list of choices, and this field has none.',
    too_many_splits: `A level is recorded by at most ${METRIC_SAMPLE_LIMITS.splits} fields, and not by this one.`,
    several_splits: 'A level is recorded by one field at a time, not by several together.',
    filtered: 'A level is recorded over all its rows, not over the ones a filter leaves.',
};
/** Why no night has it yet. */
const UNTRIED: Record<UntriedLevel, string> = {
    starts: 'It is recorded each night from now on. Earlier dates stay empty.',
    draft: 'A metric is recorded each night once it is published.',
    old_version: 'This version isn’t recorded: only a metric’s newest one is, and those on published dashboards.',
};

export function recordedWords(note: SampleNote) {
    if ('sampledOn' in note) {
        return { recordedOn: note.sampledOn };
    }
    const { why, last, since, never, untried } = note.notSampled;
    const words = never ? NEVER[never] : why ? NOT_SAMPLED[why] : untried && UNTRIED[untried];
    return {
        ...(words ? { whyNotRecorded: words } : {}),
        ...(last ? { lastRecordedOn: last } : {}),
        ...(since ? { recordedSince: since } : {}),
    };
}
