/**
 * What a block says of its levels' past figures (`SpecRow.recorded`): the day one is
 * from when that isn't the last of its dates, or why there is none. As keys of the
 * client's words (`recorded.<key>`) and what fills them, so web and phone say the same.
 */
import { bucketEnd, bucketStart, type ClosedRange } from '../dataset-query/dates.js';
import type { RecordedFigures, SpecResult, SpecRow } from '../dataset-query/result.js';
import { dateTimeFormat, listFormat } from '../locale.js';
import { METRIC_SAMPLE_LIMITS, type NotSampled, type SampleNote } from '../metrics/samples.js';

import type { Bucket } from './blocks.js';

export interface RecordedText {
    key: string;
    values: Record<string, string | number | RecordedText | (string | RecordedText)[]>;
}
const text = (key: string, values: RecordedText['values'] = {}): RecordedText => ({ key, values });

/** The most periods or groups one note names; the rest are counted. */
const MOST_NAMED = 3;
const atMost = (names: readonly (string | RecordedText)[]) =>
    names.length > MOST_NAMED + 1
        ? [...names.slice(0, MOST_NAMED), text('more', { count: names.length - MOST_NAMED })]
        : [...names];

const utc = (day: string) => Date.parse(`${day.slice(0, 10)}T00:00:00Z`);
/** A day as text, with its year when that isn't today's: "November 28". */
export const recordedDay = (day: string, today: string, month: 'long' | 'short' = 'long') =>
    dateTimeFormat({
        timeZone: 'UTC',
        month,
        day: 'numeric',
        ...(day.slice(0, 4) === today.slice(0, 4) ? {} : { year: 'numeric' }),
    }).format(utc(day));

/** The days from `first` to `last` as text: "November 30", "November 29 and 30", "November 27 – 30". */
export function daysBetween({ from, to }: ClosedRange, today: string): { days: string; count: number } {
    const count = Math.round((utc(to) - utc(from)) / 86_400_000) + 1;
    if (count < 2) {
        return { days: recordedDay(to, today), count: 1 };
    }
    const parts = dateTimeFormat({
        timeZone: 'UTC',
        month: 'long',
        day: 'numeric',
        ...(from.slice(0, 4) === today.slice(0, 4) && to.slice(0, 4) === from.slice(0, 4) ? {} : { year: 'numeric' }),
    }).formatRangeToParts(utc(from), utc(to));
    if (count > 2) {
        return { days: parts.map(({ value }) => value).join(''), count };
    }
    // Two days are named, in the language's order: its range, joined by its "and" instead of the dash.
    const and = listFormat({ type: 'conjunction' })
        .formatToParts(['1', '2'])
        .find(({ type }) => type === 'literal')!.value;
    const dash = parts.findIndex(({ source, value }) => source === 'shared' && /[–—-]/.test(value));
    return { days: parts.map(({ value }, i) => (i === dash ? and : value)).join(''), count };
}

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

export interface RecordedColumn {
    column: string;
    label: string;
    /**
     * Its cells show the day beside the figure, where the days differ (true), or the
     * figure itself isn't shown, only what comes of it (false); by default a note lists the days.
     */
    dated?: boolean;
}
export interface RecordedNotes {
    notes: RecordedText[];
    /** Every figure is of one day, which a note says: its cells needn't. */
    oneDay: boolean;
}

/** The notes under a chart or a table: each reason once, with the columns and rows it is of where it isn't all of them. */
export function recordedNotes(
    result: Pick<SpecResult, 'columns' | 'rows' | 'totals' | 'totalsRecorded' | 'ungrouped' | 'window' | 'today'>,
    shown: {
        columns: readonly RecordedColumn[];
        rowName: (row: SpecRow, index: number) => string;
        bucket?: Bucket;
        split?: string;
        /** What the total row is called, where there is one. */
        total?: string;
    },
): RecordedNotes {
    const { today, window, totals } = result;
    const time = result.columns.find(({ role }) => role === 'time')?.name;
    const all: ClosedRange | undefined = window && { from: window.from, to: window.to };
    const rows = result.rows.map((row, i) => {
        const start = time === undefined ? null : row.values[time];
        const line = { name: shown.rowName(row, i), values: row.values, recorded: row.recorded, range: all };
        if (typeof start !== 'string' || !shown.bucket) {
            return line;
        }
        const step = { from: start.slice(0, 10), to: bucketEnd(start.slice(0, 10), shown.bucket) };
        const range = {
            from: window && step.from < window.from ? window.from : step.from,
            to: window && step.to > window.to ? window.to : step.to,
        };
        return { ...line, range, period: periodName(step) };
    });
    const lines: ((typeof rows)[number] & { period?: string | undefined })[] = [
        ...rows,
        ...(totals && shown.total !== undefined
            ? [{ name: shown.total, values: totals, recorded: result.totalsRecorded, range: all }]
            : []),
    ];
    const columns = [...new Map(shown.columns.map((one) => [one.column, one])).values()];
    const labels = new Set(columns.map(({ label }) => label));
    /** The figures of another day than their last that no cell says it of: recorded then, or using one that was. */
    const early: { key: 'on-list' | 'uses-list'; name: string; day: string; shown: boolean }[] = [];
    /** What is said of the day of each figure shown; nothing of one of its dates' last, or of no level. */
    const days = new Map<string, RecordedText | undefined>();
    const reasons = new Map<string, { note: NotSampled; columns: Set<string>; lines: Set<number> }>();
    const add = (note: NotSampled, column: string, line?: number) => {
        const { last: _, ...cause } = note;
        const key = JSON.stringify(cause);
        const one = reasons.get(key) ?? { note, columns: new Set(), lines: new Set() };
        one.columns.add(column);
        if (line !== undefined) {
            one.lines.add(line);
        }
        reasons.set(key, one);
    };
    for (const { column, label, dated } of columns) {
        const without = result.ungrouped?.[column];
        if (without && 'notSampled' in without) {
            add(without.notSampled, label);
        }
        for (const [i, { name, values, recorded }] of lines.entries()) {
            const note = recorded?.[column];
            if (note && 'notSampled' in note) {
                add(note.notSampled, label, i);
                continue;
            }
            if (note && !dated) {
                const day = recordedDay(note.sampledOn, today);
                early.push({ key: note.ofPart ? 'uses-list' : 'on-list', name, day, shown: dated === undefined });
            }
            if (dated !== false && typeof values[column] === 'number') {
                const said = note && onText(note, today);
                days.set(JSON.stringify(said ?? null), said);
            }
        }
    }
    const reasonText = ({
        note,
        columns: of,
        lines: at,
    }: {
        note: NotSampled;
        columns: Set<string>;
        lines: Set<number>;
    }) => {
        const inRows = [...at].filter((i) => i < rows.length);
        // The total is empty as the last of its rows is: named only when it is alone in that.
        const some = (inRows.length ? inRows : [...at]).map((i) => lines[i]!);
        const partly = inRows.length === rows.length ? [] : some;
        const { last, ...cause } = note;
        const range = some.length === 1 ? some[0]!.range : all;
        return notSampledText(last && some.length < 2 ? { ...cause, last } : cause, {
            today,
            ...(range ? { range } : {}),
            ...(shown.split === undefined ? {} : { split: shown.split }),
            periods: atMost(partly.flatMap(({ period }) => period ?? [])),
            others: atMost([
                ...(of.size < labels.size ? of : []),
                ...partly.flatMap(({ name, period }) => (period ? [] : [name])),
            ]),
        });
    };
    const dated = [...days.values()].flatMap((said) => said ?? []);
    const oneDay = days.size === 1 && dated.length === 1;
    const listed = (key: 'on-list' | 'uses-list') => {
        const some = early.filter((one) => one.key === key && !(oneDay && one.shown));
        const parts = new Map(some.map(({ name, day }) => [`${name} ${day}`, text('on-part', { name, day })]));
        return parts.size ? [text(key, { parts: atMost([...parts.values()]) })] : [];
    };
    return {
        oneDay,
        notes: [
            ...(oneDay ? dated : dated.length && columns.some((one) => one.dated) ? [text('small-date')] : []),
            ...listed('on-list'),
            ...listed('uses-list'),
            ...[...reasons.values()].map(reasonText),
        ],
    };
}
