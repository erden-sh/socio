/**
 * What a block says of its figures. Of its levels' past ones (`SpecRow.recorded`): the day one is
 * from when that isn't the last of its dates, or why there is none. Of any metric's: why it is
 * empty (`SpecRow.empty`), and that rows without an amount aren't in it (`SpecRow.missing`). As keys of the
 * client's words (`recorded.<key>`) and what fills them, so web and phone say the same.
 */
import { bucketEnd, bucketStart, isRolling, type ClosedRange } from '../dataset-query/dates.js';
import type { EmptyReason, RecordedFigures, SpecResult, SpecRow } from '../dataset-query/result.js';
import { dateTimeFormat, daysText, quarterText, listFormat } from '../locale.js';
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
const named = (names: readonly string[]) => atMost([...new Set(names)]);

const utc = (day: string) => Date.parse(`${day.slice(0, 10)}T00:00:00Z`);
/** A day as text, with its year when that isn't today's: "November 28". */
export const recordedDay = (day: string, today: string, month: 'long' | 'short' = 'long') =>
    dateTimeFormat({
        timeZone: 'UTC',
        month,
        day: 'numeric',
        ...(day.slice(0, 4) === today.slice(0, 4) ? {} : { year: 'numeric' }),
    }).format(utc(day));

/**
 * The days from the first to the last as text: "November 30", "November 29 and 30", "November 27 – 30".
 * Put together from each date's own parts, since Hermes, which runs the phone app, has no `formatRange`.
 */
export function daysBetween(
    { from, to }: ClosedRange,
    today: string,
    month: 'long' | 'short' = 'long',
): { days: string; count: number } {
    const count = Math.round((utc(to) - utc(from)) / 86_400_000) + 1;
    if (count < 2) {
        return { days: recordedDay(to, today, month), count: 1 };
    }
    const thisYear = [from, to].every((day) => day.slice(0, 4) === today.slice(0, 4));
    const format = dateTimeFormat({
        timeZone: 'UTC',
        month,
        day: 'numeric',
        ...(thisYear ? {} : { year: 'numeric' }),
    });
    const partsOf = (day: string) => format.formatToParts(utc(day)).map(({ value }) => value);
    const [first, last] = [partsOf(from), partsOf(to)];
    // What both begin or end with, such as their month, is said once: not the month of two years.
    let [before, after] = [0, 0];
    const oneYear = from.slice(0, 4) === to.slice(0, 4);
    while (oneYear && before < first.length && first[before] === last[before]) {
        before += 1;
    }
    while (after < first.length - before && first.at(-1 - after) === last.at(-1 - after)) {
        after += 1;
    }
    const own = [first, last].map((parts) => parts.slice(before, parts.length - after).join(''));
    const both = count === 2 ? listFormat({ type: 'conjunction' }).format(own) : own.join('\u2009–\u2009');
    const shared = (parts: readonly string[]) => parts.join('');
    return { days: `${shared(first.slice(0, before))}${both}${shared(first.slice(first.length - after))}`, count };
}

/** The day a column's figure is from, when that isn't the last of its dates. */
export function sampledOn(recorded: RecordedFigures | undefined, column: string): string | undefined {
    const note = recorded?.[column];
    return note && 'sampledOn' in note ? note.sampledOn : undefined;
}

/** Whether a column's figure only uses one of `sampledOn`'s day: a ratio's. */
export function usesDay(recorded: RecordedFigures | undefined, column: string): boolean {
    const note = recorded?.[column];
    return !!note && 'sampledOn' in note && !!note.ofPart;
}

type Sampled = Extract<SampleNote, { sampledOn: string }>;
/** The day a figure is from; a ratio only uses one of that day. */
const onText = ({ sampledOn: day, ofPart }: Sampled, today: string) =>
    text(ofPart ? 'uses' : 'on', { day: recordedDay(day, today) });

/** A zone's name in the reader's language, by the rules it has on `today`: "Eastern Time". */
export function zoneName(timeZone: string, today: string): string {
    // Intl has no words for it but an offset.
    if (/^(?:Etc\/)?(?:UTC|UCT|Zulu|Universal)$/.test(timeZone)) {
        return 'UTC';
    }
    // An engine that lacks a style refuses it or leaves the name out. "Eastern Standard Time" still names the zone, and so does its id.
    // iOS cuts the generic one to "Eastern", which names no zone in a sentence: a name of one word waits for the next.
    let short: string | undefined;
    for (const timeZoneName of ['longGeneric', 'long'] as const) {
        try {
            const parts = dateTimeFormat({ timeZone, timeZoneName }).formatToParts(utc(today));
            const name = parts.find(({ type }) => type === 'timeZoneName')?.value;
            if (name && /\s/.test(name)) {
                return name;
            }
            // In a language written without spaces, the last name is as whole as the first; an offset is no name.
            short = name && !/^(?:GMT|UTC)/.test(name) ? name : short;
        } catch {
            // The next.
        }
    }
    return short ?? timeZone;
}

/**
 * Whose days a block's levels are recorded by, where that is to be said: the workspace's, where they aren't the
 * block's own, and those of a zone the workspace had before. The workspace's isn't named where no figure is of it.
 */
export function zoneNotes({
    timeZone,
    today,
    recordedZone,
    recordedIn = [],
}: Pick<SpecResult, 'timeZone' | 'today' | 'recordedZone' | 'recordedIn'>): RecordedText[] {
    const now = recordedZone ?? timeZone;
    const name = zoneName(now, today);
    // Two zones can have one name, such as New York's and Detroit's: that says nothing of a change.
    const names = [...new Set(recordedIn.map((zone) => zoneName(zone, today)))];
    const before = names.filter((one) => one !== name);
    const some = names.length > before.length;
    return [
        ...(now !== timeZone && (some || !before.length) ? [text('zone', { zone: name })] : []),
        ...(before.length
            ? [
                  some
                      ? text('zone-before-some', { zones: before, count: before.length })
                      : text('zone-before', { zones: before }),
              ]
            : []),
    ];
}

/**
 * When a block's groups were read, where their days had more than an hour to go (`SpecResult.recordedEarly`):
 * they are no day's last figures, and may not add up to a total that is.
 */
function earlyNotes({ recordedEarly = [], today }: Pick<SpecResult, 'recordedEarly' | 'today'>): RecordedText[] {
    return ['', '-uses'].flatMap((uses) => {
        const [first, ...more] = recordedEarly
            .filter(({ ofPart }) => !!ofPart === !!uses)
            .map(({ day, takenAt, timeZone }) => ({
                day: recordedDay(day, today),
                time: dateTimeFormat({ timeStyle: 'short', timeZone }).format(takenAt),
            }));
        return !first
            ? []
            : !more.length
              ? [text(`early${uses}`, first)]
              : [text(`early${uses}-list`, { parts: atMost([first, ...more].map((one) => text('early-part', one))) })];
    });
}

/** What is said under a block of when its levels were recorded: the time, then whose days. */
export const whenNotes = (
    result: Parameters<typeof zoneNotes>[0] & Pick<SpecResult, 'recordedEarly'>,
): RecordedText[] => [...earlyNotes(result), ...zoneNotes(result)];

/** A whole month, quarter or year by its name, a month with its year unless that is `today`'s; none for any other dates. */
function periodName({ from, to }: ClosedRange, today?: string): string | undefined {
    const is = (bucket: 'month' | 'quarter' | 'year') =>
        bucketStart(from, bucket) === from && bucketEnd(from, bucket) === to;
    if (is('quarter')) {
        return quarterText(from, true);
    }
    const month = is('month') ? ({ month: 'long' } as const) : {};
    const year = is('month') && from.slice(0, 4) === today?.slice(0, 4) ? {} : ({ year: 'numeric' } as const);
    return is('month') || is('year')
        ? dateTimeFormat({ timeZone: 'UTC', ...month, ...year }).format(utc(from))
        : undefined;
}

const rangeText = ({ from, to }: ClosedRange) => daysText(from, to);

/** What is known of the dates a figure is of, and what it is split by. */
export interface RecordedOf {
    today: string;
    range?: ClosedRange;
    /** The dates are those it is compared with, not the ones shown. */
    earlier?: boolean;
    /** The label of the field it is split by. */
    split?: string;
    /** Only its groups by `split` are missing: the whole is there. */
    groupsOnly?: boolean;
    /** Named where the note isn't of all that is shown: months or years; and columns, groups or other dates. */
    periods?: (string | RecordedText)[];
    others?: (string | RecordedText)[];
    /** The columns alone, where it isn't of all of them. */
    columns?: string[];
}

/** Why there is no figure. */
export function notSampledText({ never, why, since, last, untried }: NotSampled, of: RecordedOf): RecordedText {
    const { today, range, earlier, split, others = [] } = of;
    const by = !!of.groupsOnly && split !== undefined;
    const period = range && periodName(range, today);
    const periods = of.periods?.length ? of.periods : by && period ? [period] : [];
    /** `key`, in its form that names what it is of. */
    const naming = (key: string) =>
        text(`${key}${by ? '-by' : ''}${others.length ? '-for' : ''}${periods.length ? '-in' : ''}`, {
            ...(by ? { split, count: others.length } : {}),
            ...(periods.length ? { periods } : {}),
            ...(others.length ? { others } : {}),
        });
    const reason = (): RecordedText => {
        if (never) {
            return text(`never-${never.replaceAll('_', '-')}`, {
                split: split ?? text('this-field'),
                count: METRIC_SAMPLE_LIMITS.splits,
            });
        }
        if (why === 'too_slow' && split !== undefined) {
            return text('too-slow-by', { split });
        }
        if (why && why !== 'failed') {
            const cause = text(`because-${why.replaceAll('_', '-')}`, { count: METRIC_SAMPLE_LIMITS.groups });
            return text('because', { head: naming('head'), why: cause });
        }
        if (untried) {
            // Of all its dates alike: only which column it is of may need to be said.
            const key = `untried-${untried.replaceAll('_', '-')}`;
            return of.columns?.length ? text(`${key}-for`, { others: of.columns }) : text(key);
        }
        if (since) {
            return text('since', { day: recordedDay(since, today) });
        }
        if (by || periods.length || others.length) {
            return naming('end');
        }
        if (earlier && !range) {
            return text('end-earlier');
        }
        return range && range.from === range.to
            ? text('that-day')
            : period
              ? text('end', { period })
              : text('end-period');
    };
    return last ? text('with-last', { reason: reason(), day: recordedDay(last, today) }) : reason();
}

/** The parts of an answer that say why figures are empty, and what those shown leave out. */
export type FigureReasons = Partial<Pick<SpecResult, 'totalsEmpty' | 'totalsMissing' | 'newest'>>;
type Reason = Exclude<EmptyReason, 'not_sampled'>;
/** Why a figure is empty, but for a level's past one, which its own note says (`notSampledText`). */
const reasonOf = (why: EmptyReason | undefined): Reason | undefined => (why === 'not_sampled' ? undefined : why);

/** Whether an answer says why any figure of these `columns` is missing; not what they are compared with. */
export const saysWhy = (
    {
        rows,
        totalsEmpty,
        totalsRecorded,
        ungrouped,
    }: Pick<SpecResult, 'rows'> & FigureReasons & Partial<Pick<SpecResult, 'totalsRecorded' | 'ungrouped'>>,
    columns: readonly string[],
): boolean =>
    columns.some(
        (column) =>
            !!totalsEmpty?.[column] ||
            rows.some(({ empty }) => !!empty?.[column]) ||
            [totalsRecorded, ungrouped, ...rows.map(({ recorded }) => recorded)].some((notes) => {
                const note = notes?.[column];
                return !!note && 'notSampled' in note;
            }),
    );

/** Why there is no figure; of one without rows in its dates, with the newest row of these `columns` until then. */
function emptyText(
    why: Reason,
    { newest, today, window }: Pick<SpecResult, 'newest' | 'today'> & Partial<Pick<SpecResult, 'window'>>,
    columns: readonly string[],
): RecordedText {
    if (why !== 'no_rows') {
        return text(`empty-${why.replaceAll('_', '-')}`);
    }
    const reason = text(window ? 'empty-no-rows' : 'empty-no-rows-ever');
    const days = columns.map((column) => newest?.[column]);
    if (!window || !days.length || days.includes(undefined)) {
        return reason;
    }
    const last = days
        .flatMap((day) => day ?? [])
        .sort()
        .at(-1);
    return text('with-newest', {
        reason,
        newest: last ? text('newest', { day: recordedDay(last, today, 'short') }) : text('newest-none'),
    });
}

/** One figure that leaves rows out for having no amount. */
export interface Lacking {
    column: string;
    label: string;
    /** The metric that lacks them: the column's own, or a part of it. */
    metric: string;
    /** By measure, how many rows have none. */
    rows: Map<string, number>;
    /** Which part of a ratio it is; 0 for a figure that is no ratio. */
    part: 0 | 1;
    /** Which rows they are, where the server says so (`MissingAmounts.question`): the same text is the same rows. */
    question?: string;
    /** Every one of its measures lacks its amount in the very same rows: how many there are is one number. */
    alike?: true;
    /** The table they are in, where the server says so and it is one. */
    table?: string;
}

/** The rows without an amount that some figures leave out, the same ones all of them, and the figures that is said of. */
export interface Lack {
    /** Their columns, with their labels: not of a ratio beside the figure it is a part of. */
    of: Map<string, string>;
    rows: Map<string, number>;
    table?: string;
}

/** The one table all of them are in; nothing where it isn't said of each, or there are several. */
export const inTable = (all: ReadonlyArray<{ table?: string }>): { table?: string } => {
    const [table, ...others] = new Set(all.map((one) => one.table));
    return table === undefined || others.length ? {} : { table };
};

/** What each figure of these `columns` lacks. Only of those that are `shown`: a figure that isn't there leaves nothing out. */
export function lackingIn(
    { totalsMissing }: Pick<SpecResult, 'totalsMissing'>,
    columns: ReadonlyMap<string, string>,
    isShown: (column: string) => boolean,
): Lacking[] {
    return [...columns].flatMap(([column, label]) => {
        const parts = new Map<string, NonNullable<typeof totalsMissing>[string]>();
        for (const one of (isShown(column) && totalsMissing?.[column]) || []) {
            const key = JSON.stringify([one.metric, one.part ?? 0]);
            parts.set(key, [...(parts.get(key) ?? []), one]);
        }
        return [...parts.values()].map((lacks): Lacking => {
            const { metric, part = 0 } = lacks[0]!;
            // Once each: two measures over one column are asked the same, as the highest and the lowest amount are.
            const questions = [...new Set(lacks.map(({ question }) => question))];
            return {
                ...{ column, label, metric, part },
                rows: new Map(lacks.map(({ measure, rows }) => [measure, rows])),
                ...inTable(lacks),
                ...(questions.includes(undefined)
                    ? {}
                    : {
                          question: JSON.stringify(questions.sort()),
                          ...(questions.length === 1 ? { alike: true } : {}),
                      }),
            };
        });
    });
}

/** Those of the same rows together, in their order. `apart`: what else tells rows apart that the server says nothing of. */
export function sameRows<One extends Lacking>(all: readonly One[], apart: (one: One) => string = () => ''): One[][] {
    const groups = new Map<string, One[]>();
    for (const one of all) {
        const key = one.question ?? JSON.stringify([apart(one), one.metric, [...one.rows].sort()]);
        groups.set(key, [...(groups.get(key) ?? []), one]);
    }
    return [...groups.values()];
}

/** The figures among them that name the rows: a metric's own where it is shown, else each it is a part of. */
export const namedBy = <One extends Lacking>(same: readonly One[]): One[] =>
    same.filter(
        (one) => one.column === one.metric || !same.some((o) => o.column === o.metric && o.metric === one.metric),
    );

/** What is said of them together. */
export function lackOf(same: readonly Lacking[]): Lack {
    const of = new Map<string, string>();
    for (const { column, label } of namedBy(same)) {
        of.set(column, of.get(column) ?? label);
    }
    const [{ rows, alike }] = same as readonly [Lacking, ...Lacking[]];
    return { of, rows: alike ? new Map([...rows].slice(0, 1)) : rows, ...inTable(same) };
}

/** That the rows of one metric without an amount aren't counted; `named`: of which figures. */
export function lackText({ of, rows, table }: Lack, named: boolean): RecordedText {
    const [count = 0] = rows.values();
    // One row may lack the amounts of several measures, so their counts don't add up.
    const key = rows.size === 1 ? 'no-amount' : 'no-amount-some';
    const values: RecordedText['values'] = { ...(rows.size === 1 ? { count } : {}), ...(table ? { table } : {}) };
    const sentence = table ? `${key}-in` : key;
    return named ? text(`${sentence}-for`, { ...values, others: [...new Set(of.values())] }) : text(sentence, values);
}

/** The same of several metrics together, which it doesn't name. */
export const someLackText = ({ table }: { table?: string } = {}): RecordedText =>
    table ? text('no-amount-some-in', { table }) : text('no-amount-some');

/**
 * That rows without an amount aren't in the figures of these `columns`, each with its label. Beside other
 * metrics it says of which: a line each for two, one for them all from three on.
 */
export function missingAmounts(
    result: Pick<SpecResult, 'totalsMissing'>,
    columns: ReadonlyMap<string, string>,
    isShown: (column: string) => boolean,
): RecordedText[] {
    const lacks = sameRows(lackingIn(result, columns, isShown)).map(lackOf);
    return lacks.length > 2 ? [someLackText(inTable(lacks))] : lacks.map((lack) => lackText(lack, columns.size > 1));
}

/** Why the empty figures of these `columns` are, each reason once and with the figures it is of where it isn't all of them. */
function emptyReasons(
    result: Pick<SpecResult, 'rows' | 'today'> & FigureReasons & Partial<Pick<SpecResult, 'window'>>,
    columns: ReadonlyMap<string, string>,
    lineNames: readonly string[],
    /** The total has a row of its own. */
    totalled: boolean,
    bucket: Bucket | undefined,
): RecordedText[] {
    const { rows, totalsEmpty } = result;
    const all = [...columns.keys()];
    const lines = rows.length ? rows.map(({ empty }) => empty) : [totalsEmpty];
    /** By reason: the lines each column is empty in. */
    const reasons = new Map<Reason, Map<string, number[]>>();
    const look = (empty: SpecRow['empty'], line: number) => {
        for (const column of all) {
            const why = reasonOf(empty?.[column]);
            if (why) {
                const own = reasons.get(why) ?? new Map<string, number[]>();
                own.set(column, [...(own.get(column) ?? []), line]);
                reasons.set(why, own);
            }
        }
    };
    lines.forEach((empty, line) => look(empty, line));
    // A column is all empty with its total, where that has a row.
    const withTotal = rows.length > 0 && totalled;
    if (withTotal) {
        look(totalsEmpty, rows.length);
    }
    return [...reasons].map(([why, cells]) => {
        const has = (column: string, line: number) => !!cells.get(column)?.includes(line);
        const everyLine = (column: string) =>
            lines.every((_, line) => has(column, line)) && (!withTotal || has(column, rows.length));
        if (all.every(everyLine)) {
            return emptyText(why, result, all);
        }
        const parts = [
            ...all.flatMap((column) => (everyLine(column) ? [columns.get(column)!] : [])),
            ...lineNames.flatMap((name, line): (string | RecordedText)[] =>
                all.every((column) => has(column, line))
                    ? [name]
                    : all.flatMap((column) =>
                          has(column, line) && !everyLine(column)
                              ? [text('named', { first: columns.get(column)!, second: name })]
                              : [],
                      ),
            ),
        ];
        const others = atMost(parts);
        if (why === 'no_rows') {
            // A month without rows is no missing figure: beside another metric it is a 0.
            const long = bucket !== undefined && bucket !== 'day' && bucket !== 'week';
            const periods = long && parts.every((part) => typeof part === 'string' && lineNames.includes(part));
            return text(periods ? 'no-rows-in' : 'no-rows-for', { others });
        }
        return text('empty-for', { others, why: text(`why-${why.replaceAll('_', '-')}`) });
    });
}

/**
 * Whether a row of the other values together has no figure since theirs can't be added up, such as averages or
 * distinct counts: only where the server says so. One may be empty without a reason for others, such as amounts
 * too large to tell their sum.
 */
export const isNotAddedUp = ({ other, values, empty, recorded, cannotAdd }: SpecRow, column: string): boolean =>
    !!other &&
    values[column] === null &&
    !!cannotAdd?.includes(column) &&
    !empty?.[column] &&
    !(recorded?.[column] && 'notSampled' in recorded[column]);

/**
 * That the other values together have no figure in these `columns`, or none before the one they have now, told
 * for each column on its own: one may have figures from an earlier day than another. Nothing for a column that
 * lacks one after it had another, or where another of its rows is empty and nothing says why: that isn't this.
 */
function notAddedUp(
    result: Pick<SpecResult, 'columns' | 'rows'>,
    columns: ReadonlyMap<string, string>,
    lineNames: readonly string[],
): RecordedText[] {
    const time = result.columns.find(({ role }) => role === 'time')?.name;
    const step = ({ values }: SpecRow) => String((time === undefined ? null : values[time]) ?? '');
    /** The columns with the same to say, by what that is. */
    const said = new Map<string, { others: string[]; earlier: boolean; labels: string[] }>();
    for (const [column, label] of columns) {
        const empty = result.rows.flatMap((row, line) =>
            isNotAddedUp(row, column) ? [{ row, name: lineNames[line]! }] : [],
        );
        const known = result.rows.filter(({ other, values }) => other && (values[column] ?? null) !== null);
        const unsaid = result.rows.some(
            (row) => row.other && row.values[column] === null && !row.empty?.[column] && !isNotAddedUp(row, column),
        );
        if (!empty.length || unsaid || !empty.every(({ row }) => known.every((one) => step(row) < step(one)))) {
            continue;
        }
        const others = [...new Set(empty.map(({ name }) => name))];
        const earlier = known.length > 0;
        const key = JSON.stringify([earlier, others]);
        const same = said.get(key) ?? { others, earlier, labels: [] };
        same.labels.push(label);
        said.set(key, same);
    }
    return [...said.values()].map(({ others, earlier, labels }) => {
        const some = labels.length < columns.size;
        return text(`not-added-up${earlier ? '-earlier' : ''}${some ? '-under' : ''}`, {
            others: named(others),
            ...(some ? { parts: named(labels) } : {}),
        });
    });
}

/** Whether a tile's period goes on after today: a month or a year that isn't over, but not the last 90 days (`isRolling`). */
export function tilePartial({ columns, window }: Pick<SpecResult, 'columns' | 'window'>, measure: string): boolean {
    const column = columns.find(({ name }) => name === measure);
    const label = column?.window ?? window?.label;
    return !!(column?.partial ?? window?.partial) && !(label !== undefined && isRolling(label));
}

/** The measure that a comparison's column is of (`net:previous`); any other column's name as it is. */
const comparedOf = (name: string) => name.split(':', 1)[0]!;

type DatedFigures = Pick<SpecResult, 'columns' | 'window' | 'windows'> & { today?: string };

/**
 * The days up to today that a tile's figure is of, and whether more are to come (`tilePartial`). Nothing for a
 * period that is over, unless that is to be said too (`over`), or without its dates; nor for just the days that the
 * page says over it (`above`). With `over`, nothing of a figure of one day either: one whose
 * measure is (`ofDay`), since a comparison says so of a period's ratio to a level too.
 */
export function tileSoFar(
    { columns, window, windows, today }: DatedFigures,
    measure: string,
    above?: ClosedRange,
    over = false,
): RecordedText | undefined {
    const column = columns.find(({ name }) => name === measure);
    const own = [window, ...(windows ?? [])].find((one) => one && (!column?.window || one.label === column.window));
    if (!own || today === undefined) {
        return undefined;
    }
    const partial = column?.partial ?? own.partial;
    const figure = columns.find(({ name }) => name === comparedOf(measure)) ?? column;
    if (over && figure?.ofDay) {
        return undefined;
    }
    const from = own.from.slice(0, 10);
    const last = own.to.slice(0, 10);
    if (!partial && (!over || (from <= today && today <= last))) {
        return undefined;
    }
    const to = partial && last > today ? today : last;
    if (above?.from === from && above.to === to) {
        return undefined;
    }
    return text(!partial || isRolling(own.label) ? 'dates' : 'so-far', { days: daysBetween({ from, to }, today).days });
}

/**
 * The days that all of a block's figures in `columns` are of, in a tile's words. Nothing where they are of several;
 * those that a figure among them is compared with don't count.
 */
export function blockDays(result: DatedFigures, columns: readonly string[]): RecordedText | undefined {
    const beside = (name: string) => comparedOf(name) !== name && columns.includes(comparedOf(name));
    const [first, ...others] = columns
        .filter((name) => !beside(name))
        .map((name) => tileSoFar(result, name, undefined, true));
    return first && others.every((one) => one?.key === first.key && one.values.days === first.values.days)
        ? first
        : undefined;
}

type Dated = Pick<SpecResult, 'columns' | 'window' | 'windows'>;
/**
 * The days of the window a column is of; without one, of the answer's own. All of them, those after today too:
 * chosen dates count the rows dated then.
 */
function daysOf({ columns, window, windows }: Dated, name: string): ClosedRange | undefined {
    const label = columns.find((column) => column.name === name)?.window;
    const of = [window, ...(windows ?? [])].find((one) => one && (!label || one.label === label));
    return of && { from: of.from.slice(0, 10), to: of.to.slice(0, 10) };
}

/**
 * The days a tile's figure is compared with, and those as text: with their years only when the figure's own days end
 * in another one. Nothing where the answer doesn't say them, nor for a level, which is of one day (`ofDay`).
 */
export function comparedDays(
    result: Dated,
    measure: string,
    comparison: string,
): { range: ClosedRange; days: string } | undefined {
    const column = result.columns.find(({ name }) => name === comparison);
    const own = daysOf(result, measure);
    const range = column?.window && !column.ofDay ? daysOf(result, comparison) : undefined;
    return own && range && { range, days: daysBetween(range, own.to, 'short').days };
}

/** A tile's own note and that of what it is compared with, over the dates its figure is of; and why it has none. */
export function tileRecorded(
    result: Pick<SpecResult, 'columns' | 'rows' | 'totals' | 'totalsRecorded' | 'window' | 'windows' | 'today'> &
        Pick<FigureReasons, 'totalsEmpty' | 'newest'>,
    measure: string,
    comparison: string | undefined,
): { on?: RecordedText; none?: RecordedText; against?: RecordedText } {
    const noteOf = (column: string): SampleNote | undefined =>
        (result.totals && column in result.totals ? result.totalsRecorded : result.rows[0]?.recorded)?.[column];
    const { today, window, windows } = result;
    const own = noteOf(measure);
    const inTotals = !!result.totals && measure in result.totals;
    const why = reasonOf((inTotals ? result.totalsEmpty : result.rows[0]?.empty)?.[measure]);
    const before = comparison === undefined ? undefined : noteOf(comparison);
    const label = result.columns.find(({ name }) => name === comparison)?.window;
    const earlier = windows?.find((one) => one.label === label);
    const reason = (note: NotSampled, of: ClosedRange | undefined) =>
        notSampledText(note, { today, ...(of ? { range: { from: of.from, to: of.to } } : {}) });
    const againstText = ({ sampledOn: day, ofPart }: Sampled) =>
        text(ofPart ? 'against-uses' : 'against', { day: recordedDay(day, today) });
    return {
        ...(own && 'sampledOn' in own ? { on: onText(own, today) } : {}),
        ...(own && 'notSampled' in own
            ? { none: reason(own.notSampled, window) }
            : why
              ? { none: emptyText(why, result, [measure]) }
              : {}),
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
    /** Those of them that say why figures are missing: all there is to say where there are no rows. */
    reasons: RecordedText[];
    /** Every figure is of one day, which a note says: its cells needn't. */
    oneDay: boolean;
}

/** A place for a figure, with what is known of its dates. */
interface RecordedCell {
    column: string;
    /** Its column's label, and its line's number: the rows', then the total's. */
    label: string;
    line: number;
    /** The label of the earlier window it is of, in a column to compare with. */
    before: string | undefined;
    range?: ClosedRange | undefined;
    /** Its dates by name: a month, quarter or year; an earlier one's always, since nothing else on the block says them. */
    period?: string | undefined;
}
type Missing = RecordedCell & { note: NotSampled };

/** Whether the figures add up to the whole: whole numbers exactly, others but for what adding them rounds. */
function addUpTo(figures: readonly number[], whole: number): boolean {
    const sum = figures.reduce((all, one) => all + one, 0);
    if ([...figures, sum, whole].every(Number.isSafeInteger)) {
        return sum === whole;
    }
    return Math.abs(sum - whole) <= 1e-12 * figures.reduce((all, one) => all + Math.abs(one), Math.abs(whole));
}

/** The notes under a chart or a table: each reason once, with the columns and rows it is of where it isn't all of them. */
export function recordedNotes(
    result: Pick<SpecResult, 'columns' | 'rows' | 'totals' | 'today'> &
        FigureReasons &
        Partial<Pick<SpecResult, 'totalsRecorded' | 'ungrouped' | 'window' | 'windows' | 'truncated'>>,
    shown: {
        columns: readonly RecordedColumn[];
        rowName: (row: SpecRow, index: number) => string;
        bucket?: Bucket;
        split?: string;
        /** What the total row is called, where there is one. */
        total?: string;
    },
): RecordedNotes {
    const { today, rows, totals } = result;
    const { bucket, split, total } = shown;
    const time = bucket && result.columns.find(({ role }) => role === 'time')?.name;
    const columns = [...new Map(shown.columns.map((one) => [one.column, one])).values()];
    const labels = new Set(columns.map(({ label }) => label));
    const totalLine = rows.length;
    const lineNames = [...rows.map((row, i) => shown.rowName(row, i)), total ?? ''];

    const cellOf = ({ column, label }: RecordedColumn, line: number): RecordedCell => {
        const before = result.columns.find(({ name }) => name === column)?.window;
        const window = before === undefined ? result.window : result.windows?.find((one) => one.label === before);
        const all = window && { from: window.from, to: window.to };
        const named = (dates: ClosedRange) =>
            periodName(dates) ?? (before === undefined ? undefined : rangeText(dates));
        const row = rows[line];
        if (!row || !bucket || time === undefined) {
            return {
                column,
                label,
                line,
                before,
                range: all,
                period: before !== undefined && all ? named(all) : undefined,
            };
        }
        const start = before === undefined ? row.values[time] : row.earlierStep;
        if (typeof start !== 'string') {
            return { column, label, line, before };
        }
        const step = { from: start.slice(0, 10), to: bucketEnd(start.slice(0, 10), bucket) };
        const range = {
            from: all && step.from < all.from ? all.from : step.from,
            to: all && step.to > all.to ? all.to : step.to,
        };
        return { column, label, line, before, range, period: named(step) };
    };
    /** The line's name, unless the cell's own dates say more: a step's earlier one isn't of the step. */
    const lineOf = ({ line, before, period }: RecordedCell) =>
        before !== undefined && period !== undefined && time !== undefined && line !== totalLine
            ? []
            : [lineNames[line]!];

    const missing: Missing[] = [];
    /** Columns whose groups, all of them, are missing for a cause. */
    const whole = new Set<Missing>();
    /** The figures of another day than their last that no cell says it of: recorded then, or using one that was. */
    const early: { uses: boolean; part: RecordedText; shown: boolean }[] = [];
    /** What is said of the day of each figure shown; nothing of one of its dates' last, or of no level. */
    const days = new Map<string, RecordedText | undefined>();
    /** What the small dates in the cells are. */
    const small = new Set<'small-date' | 'small-date-uses'>();
    const look = (line: number, values: SpecRow['values'], recorded: RecordedFigures = {}) => {
        for (const one of columns) {
            const note = recorded[one.column];
            const cell = cellOf(one, line);
            if (note && 'notSampled' in note) {
                missing.push({ ...cell, note: note.notSampled });
                continue;
            }
            if (note && !one.dated) {
                const { before, period } = cell;
                const names = [
                    ...(labels.size > 1 ? [one.label] : []),
                    ...lineOf(cell),
                    ...(before !== undefined && period !== undefined ? [period] : []),
                ];
                const name = names.reduce<string | RecordedText>(
                    (first, second) => (first ? text('named', { first, second }) : second),
                    '',
                );
                const part = text('on-part', { name, day: recordedDay(note.sampledOn, today) });
                early.push({ uses: !!note.ofPart, part, shown: one.dated === undefined });
            }
            if (one.dated !== false && typeof values[one.column] === 'number') {
                const said = note && onText(note, today);
                days.set(JSON.stringify(said ?? null), said);
                if (note && one.dated) {
                    small.add(note.ofPart ? 'small-date-uses' : 'small-date');
                }
            }
        }
    };
    for (const one of columns) {
        const note = result.ungrouped?.[one.column];
        if (note && 'notSampled' in note) {
            const cell = { ...cellOf(one, totalLine), note: note.notSampled };
            missing.push(cell);
            whole.add(cell);
        }
    }
    rows.forEach(({ values, recorded }, line) => look(line, values, recorded));
    // Without rows its row isn't there either: it is only looked at when nothing else says why.
    if (total !== undefined && totals && (rows.length || !missing.length)) {
        look(totalLine, totals, result.totalsRecorded);
    }

    /** A cause's cells, by the columns that lack the same lines: so it never names a cell it isn't of. */
    const causes = new Map<string, { cells: Missing[]; lasts: Set<string | undefined>; groupsOnly: boolean }>();
    for (const one of columns) {
        const { before } = cellOf(one, totalLine);
        const own = new Map<string, Missing[]>();
        for (const cell of missing) {
            if (cell.label === one.label && cell.before === before) {
                const { last: _, ...cause } = cell.note;
                const key = JSON.stringify(cause);
                own.set(key, [...(own.get(key) ?? []), cell]);
            }
        }
        for (const [cause, cells] of own) {
            const all = cells.filter((cell) => whole.has(cell));
            const inRows = cells.filter(({ line }) => line !== totalLine);
            // The total is empty as the last of its rows is: named only when it is alone in that.
            const some = all.length ? all : inRows.length ? inRows : cells;
            const lines = all.length ? 'all' : some.map(({ line }) => line);
            // Every group is missing and the whole is there: a column that lacks both says so apart.
            const groupsOnly =
                time === undefined &&
                rows.length > 0 &&
                (all.length > 0 || new Set(inRows.map(({ line }) => line)).size === rows.length) &&
                some.every(({ column }) => typeof totals?.[column] === 'number');
            const key = JSON.stringify([cause, some[0]!.before ?? null, lines, groupsOnly]);
            const known = causes.get(key) ?? { cells: [], lasts: new Set() };
            if (!known.cells.some(({ label }) => label === one.label)) {
                // A total that isn't named is meant too: a last day has to be its own as well.
                const lasts = new Set([...known.lasts, ...cells.map(({ note }) => note.last)]);
                causes.set(key, { cells: [...known.cells, ...some], lasts, groupsOnly });
            }
        }
    }
    const reasons = [...causes.values()].map(({ cells, lasts, groupsOnly }) => {
        const { before, range, note } = cells[0]!;
        const lines = new Set(cells.map(({ line }) => line));
        const all = whole.has(cells[0]!) || !rows.length || (lines.size === rows.length && !lines.has(totalLine));
        const partly = all && (time === undefined || lines.size < 2) ? [] : cells;
        const { last, ...cause } = note;
        const of = new Set(cells.map(({ label }) => label));
        return notSampledText(last && lasts.size === 1 ? { ...cause, last } : cause, {
            today,
            ...(lines.size === 1 && range ? { range } : {}),
            ...(split === undefined ? {} : { split }),
            ...(before === undefined ? {} : { earlier: true }),
            ...(groupsOnly ? { groupsOnly } : {}),
            ...(of.size < labels.size ? { columns: [...of] } : {}),
            periods: named((before === undefined ? partly : cells).flatMap(({ period }) => period ?? [])),
            others: named([
                ...(of.size < labels.size ? of : []),
                ...partly.flatMap((cell) => (before === undefined && cell.period !== undefined ? [] : lineOf(cell))),
            ]),
        });
    });
    /** The figures themselves, without those they are compared with. */
    const own = new Map(
        columns.flatMap(({ column, label }) =>
            result.columns.some(({ name, window }) => name === column && window !== undefined) ? [] : [[column, label]],
        ),
    );
    reasons.push(
        ...emptyReasons(result, own, lineNames, total !== undefined && !!totals, bucket),
        // A row called by its month doesn't show that it is of the other values.
        ...(time === undefined ? notAddedUp(result, own, lineNames) : []),
    );
    /** The columns whose rows, of another day than their total, don't add up to it, where they otherwise would. */
    const apart = columns.filter(({ column, dated }) => {
        const whole = totals?.[column];
        const adds = result.columns.some((one) => one.name === column && one.adds);
        if (
            total === undefined ||
            dated === false ||
            time !== undefined ||
            result.truncated ||
            !adds ||
            typeof whole !== 'number'
        ) {
            return false;
        }
        const own = rows.flatMap(({ values, recorded }) => {
            const value = values[column];
            return typeof value === 'number' ? [{ value, day: sampledOn(recorded, column) }] : [];
        });
        return (
            // Of a row without a figure nobody knows what it would add.
            own.length === rows.length &&
            own.some(({ day }) => day !== sampledOn(result.totalsRecorded, column)) &&
            !addUpTo(
                own.map(({ value }) => value),
                whole,
            )
        );
    });
    const apartFrom = new Set(apart.map(({ label }) => label));
    const dated = [...days.values()].flatMap((said) => said ?? []);
    const oneDay = days.size === 1 && dated.length === 1;
    // A day's name says that already.
    const current = time !== undefined && bucket !== 'day' ? rows.findIndex(({ now }) => now) : -1;
    const listed = (key: 'on-list' | 'uses-list') => {
        const some = early.filter((one) => one.uses === (key === 'uses-list') && !(oneDay && one.shown));
        const parts = new Map(some.map(({ part }) => [JSON.stringify(part), part]));
        return parts.size ? [text(key, { parts: atMost([...parts.values()]) })] : [];
    };
    return {
        oneDay,
        reasons,
        notes: [
            ...(current < 0 ? [] : [text('now', { period: lineNames[current]! })]),
            ...(oneDay ? dated : [...small].map((key) => text(key))),
            ...listed('on-list'),
            ...listed('uses-list'),
            ...(!apartFrom.size
                ? []
                : apartFrom.size === labels.size
                  ? [text('total-day')]
                  : [text('total-day-for', { others: named([...apartFrom]) })]),
            ...reasons,
            ...missingAmounts(
                result,
                own,
                (column) =>
                    rows.some(({ values }) => (values[column] ?? null) !== null) ||
                    (total !== undefined && (totals?.[column] ?? null) !== null),
            ),
        ],
    };
}
