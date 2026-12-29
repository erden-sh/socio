/**
 * Nightly samples: the value a level (a balance, such as open orders) had on a
 * day, kept because its table only says what it is now. A published version is
 * sampled whole, and by one split at a time.
 *
 * A day has a value, a reason why it has none, or nothing at all when no
 * sample was tried (the server was down). It is never filled in afterwards.
 */

/** The bounds of a day's samples. */
export const METRIC_SAMPLE_LIMITS = {
    /** The most groups a split is kept with: one with more isn't kept that day. */
    groups: 50,
} as const;

/**
 * How a sample went. Only `taken` has a figure; the others say why there is none:
 * - `too_many_groups`: a split with more than `METRIC_SAMPLE_LIMITS.groups` groups.
 * - `unit_changed`: what its columns hold changed since the version was published.
 * - `owner_left`: it is read as its owner, who is no longer an active person.
 * - `owner_no_access`: its owner can't read its data any more.
 * - `timed_out`: its query ran out of time; it isn't tried again that night.
 * - `failed`: its query didn't run, or ended for another reason.
 */
export const METRIC_SAMPLE_STATES = [
    'taken',
    'too_many_groups',
    'unit_changed',
    'owner_left',
    'owner_no_access',
    'timed_out',
    'failed',
] as const;
export type MetricSampleState = (typeof METRIC_SAMPLE_STATES)[number];
