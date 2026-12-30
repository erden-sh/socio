/**
 * What a block says of its levels' past figures (`SpecRow.recorded`): the day one is
 * from when that isn't the last of its dates, or why there is none. As keys of the
 * client's words (`recorded.<key>`) and what fills them, so web and phone say the same.
 */
import { bucketEnd, bucketStart, type ClosedRange } from '../dataset-query/dates.js';
import type { RecordedFigures, SpecResult } from '../dataset-query/result.js';
import { dateTimeFormat } from '../locale.js';
import { METRIC_SAMPLE_LIMITS, type NotSampled, type SampleNote } from '../metrics/samples.js';

export interface RecordedText {
    key: string;
    values: Record<string, string | number | RecordedText | (string | RecordedText)[]>;
}
const text = (key: string, values: RecordedText['values'] = {}): RecordedText => ({ key, values });

const utc = (day: string) => Date.parse(`${day.slice(0, 10)}T00:00:00Z`);
/** A day as text, with its year when that isn't today's: "November 28". */
export const recordedDay = (day: string, today: string, month: 'long' | 'short' = 'long') =>
    dateTimeFormat({
        timeZone: 'UTC',
        month,
        day: 'numeric',
        ...(day.slice(0, 4) === today.slice(0, 4) ? {} : { year: 'numeric' }),
    }).format(utc(day));

/** The day a column's figure is from, when that isn't the last of its dates. */
export function sampledOn(recorded: RecordedFigures | undefined, column: string): string | undefined {
    const note = recorded?.[column];
    return note && 'sampledOn' in note ? note.sampledOn : undefined;
}

type Sampled = Extract<SampleNote, { sampledOn: string }>;
/** The day a figure is from; a ratio only uses one of that day. */
const onText = ({ sampledOn: day, ofPart }: Sampled, today: string) =>
    text(ofPart ? 'uses' : 'on', { day: recordedDay(day, today) });

/** A zone's name in the reader's language, by the rules it has on `today`: "Eastern Time". */
export function zoneName(timeZone: string, today: string): string {
    const name = dateTimeFormat({ timeZone, timeZoneName: 'longGeneric' })
        .formatToParts(utc(today))
        .find(({ type }) => type === 'timeZoneName')?.value;
    // Intl has no words for it but an offset.
    return !name || /^(?:Etc\/)?(?:UTC|UCT|Zulu|Universal)$/.test(timeZone) ? 'UTC' : name;
}

/** A whole month or year by its name, a month with its year unless that is `today`'s; none for any other dates. */
function periodName({ from, to }: ClosedRange, today?: string): string | undefined {
    const is = (bucket: 'month' | 'year') => bucketStart(from, bucket) === from && bucketEnd(from, bucket) === to;
    const month = is('month') ? ({ month: 'long' } as const) : {};
    const year = is('month') && from.slice(0, 4) === today?.slice(0, 4) ? {} : ({ year: 'numeric' } as const);
    return is('month') || is('year')
        ? dateTimeFormat({ timeZone: 'UTC', ...month, ...year }).format(utc(from))
        : undefined;
}

/** What is known of the dates a figure is of, and what it is split by. */
export interface RecordedOf {
    today: string;
    range?: ClosedRange;
    /** The label of the field it is split by. */
    split?: string;
    /** Named where the note isn't of all that is shown: months or years; and columns, groups or other dates. */
    periods?: (string | RecordedText)[];
    others?: (string | RecordedText)[];
}

/** Why there is no figure. */
export function notSampledText({ never, why, since, last }: NotSampled, of: RecordedOf): RecordedText {
    const { today, range, split = '', periods = [], others = [] } = of;
    /** `key`, in its form that names what it is of. */
    const naming = (key: string) =>
        text(`${key}${others.length ? '-for' : ''}${periods.length ? '-in' : ''}`, {
            ...(periods.length ? { periods } : {}),
            ...(others.length ? { others } : {}),
        });
    const reason = (): RecordedText => {
        if (never) {
            return text(`never-${never.replaceAll('_', '-')}`, { split, count: METRIC_SAMPLE_LIMITS.splits });
        }
        if (why === 'too_slow' && split) {
            return text('too-slow-by', { split });
        }
        if (why && why !== 'failed') {
            const cause = text(`because-${why.replaceAll('_', '-')}`, { count: METRIC_SAMPLE_LIMITS.groups });
            return text('because', { head: naming('head'), why: cause });
        }
        if (since) {
            return text('since', { day: recordedDay(since, today) });
        }
        if (periods.length || others.length) {
            return naming('end');
        }
        const period = range && periodName(range, today);
        return range && range.from === range.to
            ? text('that-day')
            : period
              ? text('end', { period })
              : text('end-period');
    };
    return last ? text('with-last', { reason: reason(), day: recordedDay(last, today) }) : reason();
}

/** A tile's own note and that of what it is compared with, over the dates its figure is of. */
export function tileRecorded(
    result: Pick<SpecResult, 'columns' | 'rows' | 'totals' | 'totalsRecorded' | 'window' | 'windows' | 'today'>,
    measure: string,
    comparison: string | undefined,
): { on?: RecordedText; none?: RecordedText; against?: RecordedText } {
    const noteOf = (column: string): SampleNote | undefined =>
        (result.totals && column in result.totals ? result.totalsRecorded : result.rows[0]?.recorded)?.[column];
    const { today, window, windows } = result;
    const own = noteOf(measure);
    const before = comparison === undefined ? undefined : noteOf(comparison);
    const label = result.columns.find(({ name }) => name === comparison)?.window;
    const earlier = windows?.find((one) => one.label === label);
    const reason = (note: NotSampled, of: ClosedRange | undefined) =>
        notSampledText(note, { today, ...(of ? { range: { from: of.from, to: of.to } } : {}) });
    const againstText = ({ sampledOn: day, ofPart }: Sampled) =>
        text(ofPart ? 'against-uses' : 'against', { day: recordedDay(day, today) });
    return {
        ...(own && 'sampledOn' in own ? { on: onText(own, today) } : {}),
        ...(own && 'notSampled' in own ? { none: reason(own.notSampled, window) } : {}),
        ...(before
            ? {
                  against:
                      'sampledOn' in before
                          ? againstText(before)
                          : text('against-none', { reason: reason(before.notSampled, earlier) }),
              }
            : {}),
    };
}
