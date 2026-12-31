/**
 * What "How it's worked out" says beside its arithmetic (`explain-lines.ts`): when a
 * balance's past figure was recorded, which rows lack an amount, and what the block narrows
 * it to. As keys of the web's words with their namespace and what fills them, so web and
 * phone say the same.
 */
import { addDays, todayIn } from '../dataset-query/dates.js';
import type { SpecCell } from '../dataset-query/result.js';
import type { FilterNode } from '../dataset-query/spec.js';
import { dateTimeFormat, listFormat } from '../locale.js';
import type { MetricUnit } from '../metrics/units.js';

import { exactFigure, figure, formatFigure, isRounded } from './blocks.js';
import { figureLines, measureLabel, unitColumn } from './explain-lines.js';
import type { ExplainedFigure, ExplainedRead, ExplainedRecorded } from './explain.js';
import { daysBetween, notSampledText, recordedDay, zoneNotes, type RecordedText } from './recorded-notes.js';

export interface ExplainText {
    /** `namespace:key`. */
    key: string;
    values?: Record<string, string | number | ExplainText | (string | ExplainText)[]>;
}
const say = (key: string, values?: ExplainText['values']): ExplainText => ({
    key: `dashboards:explain.${key}`,
    ...(values ? { values } : {}),
});

/** A block's note on its recorded figures, in the blocks' words. */
function blockText({ key, values }: RecordedText): ExplainText {
    const part = (value: string | RecordedText) => (typeof value === 'object' ? blockText(value) : value);
    return {
        key: `blocks:recorded.${key}`,
        values: Object.fromEntries(
            Object.entries(values).map(([name, value]) => [
                name,
                Array.isArray(value) ? value.map(part) : typeof value === 'object' ? blockText(value) : value,
            ]),
        ),
    };
}

/** The same where there is no figure at all: its reason starts with that. */
function aloneText(text: RecordedText): ExplainText {
    const { key, values } = text;
    switch (key) {
        case 'with-last':
            return {
                key: 'blocks:recorded.with-last',
                values: { day: values.day as string, reason: aloneText(values.reason as RecordedText) },
            };
        case 'end':
            return say('recorded.none-end', { period: values.period as string });
        case 'end-period':
            return say('recorded.none-end-period');
        default:
            return blockText(text);
    }
}

/**
 * Whether two figures are the same: they read the same, and whole amounts are equal, to their last
 * digit. Sums of fractions may differ in their last digits by the order they were added in, never in what
 * is shown; so may numbers past 2^53, which are rounded.
 */
export function sameFigure(a: SpecCell | undefined, b: SpecCell, unit: MetricUnit): boolean {
    const [x, y] = [exactFigure(a), exactFigure(b)];
    if (a === undefined || x === null || y === null) {
        return a !== undefined && x === y;
    }
    const isExact = (value: number | bigint) => typeof value === 'bigint' || Number.isInteger(value);
    if (isExact(x) && isExact(y) && !isRounded(x) && !isRounded(y)) {
        return BigInt(x) === BigInt(y);
    }
    const [m, n] = [Number(x), Number(y)];
    return (
        Math.abs(m - n) <= 1e-12 * Math.max(Math.abs(m), Math.abs(n)) &&
        formatFigure(figure(a), unitColumn(unit)) === formatFigure(figure(b), unitColumn(unit))
    );
}

/** Whether a part is one sum or count, which a ratio's own arithmetic says all of. */
export function isPlainRead(read: ExplainedRead): boolean {
    const { lines, adds, formula } = figureLines(read);
    return lines.length === 1 && !adds && !formula;
}

type Taken = Extract<ExplainedRecorded, { day: string }>;
/** Today where a figure's levels are recorded. */
const todayOf = ({ at, timeZone, recordedZone = timeZone }: ExplainedFigure) => todayIn(recordedZone, at);
const whenOf = ({ day, takenAt, timeZone }: Taken, today: string) => ({
    day: recordedDay(day, today),
    // Its day is one of that zone, whatever the workspace's is by now.
    time: dateTimeFormat({ timeStyle: 'short', timeZone }).format(takenAt),
});
/** `split`: what its block's one split is called. */
const whyOf = (
    { notSampled }: Extract<ExplainedRecorded, { notSampled: unknown }>,
    figure: ExplainedFigure,
    split: string | undefined,
) => {
    const { range } = figure;
    return notSampledText(notSampled, {
        today: todayOf(figure),
        ...(split === undefined ? {} : { split }),
        ...(range ? { range: { from: range.from.slice(0, 10), to: range.to.slice(0, 10) } } : {}),
    });
};

/**
 * Whether it is the figure by now. Not one with a level that was today's when an earlier answer was drawn,
 * in dates that still went on: that night's record says it, or nothing does.
 */
export const isOfNow = ({ range, reads, empty }: ExplainedFigure): boolean =>
    !range?.partial || (empty !== 'not_sampled' && !reads.some(({ recorded }) => recorded));

/** Why there is no figure. `shown`: the screen has one, from when it was drawn. */
export function noFigureText(figure: ExplainedFigure, split?: string, shown = false): ExplainText {
    if (shown && figure.empty === 'not_sampled' && !isOfNow(figure)) {
        return say('recorded.none-shown');
    }
    const missing = figure.reads.find(({ recorded }) => recorded && 'notSampled' in recorded)?.recorded;
    return figure.empty === 'not_sampled' && missing && 'notSampled' in missing
        ? aloneText(whyOf(missing, figure, split))
        : say(`empty.${figure.empty ?? 'unknown'}`);
}

/** Whether a level's past has a figure. A row may have none on a day that was recorded: nothing was kept for it then. */
export const hasRecorded = ({ recorded, value }: Pick<ExplainedRead, 'recorded' | 'value'>): boolean =>
    !!recorded && 'day' in recorded && value !== null;

/** Under a level's past figure: when it was recorded, and the days since that weren't. */
export function recordedTexts(figure: ExplainedFigure): ExplainText[] {
    const { reads, range, value } = figure;
    const today = todayOf(figure);
    const [read] = reads;
    const recorded = reads.length === 1 ? read!.recorded : undefined;
    const taken = recorded && 'day' in recorded ? recorded : undefined;
    const end = range?.to.slice(0, 10);
    return [
        ...(taken ? [say('recorded.on', { ...whenOf(taken, today), version: read!.version })] : []),
        ...(taken && value !== null && end !== undefined && taken.day < end
            ? [say('recorded.gap', { ...daysBetween({ from: addDays(taken.day, 1), to: end }, today) })]
            : []),
    ];
}

/** Whether its dates still go on, as those of the last 90 days don't (`rolling`). They did when an earlier answer was drawn (`partial`), and may be over by now. */
export const isSoFar = ({ range, timeZone }: ExplainedFigure, now: number): boolean =>
    !!range?.partial && !range.rolling && range.to.slice(0, 10) >= todayIn(timeZone, now);

/**
 * Under a figure that isn't the one on the screen, why. `shownToo`: the screen has it by now. Nothing where
 * there is no figure of that night: `noFigureText` says all.
 */
export function changedText(figure: ExplainedFigure, value: string, shownToo: boolean): ExplainText | undefined {
    const { reads, value: is } = figure;
    if (!isOfNow(figure)) {
        return is === null || !reads.some(hasRecorded)
            ? undefined
            : say(reads.length > 1 ? 'recorded.not-shown-ratio' : 'recorded.not-shown');
    }
    return is === null ? say('now-empty') : say(shownToo ? 'now-shown' : 'now', { value });
}

/** Whose days a figure's levels are recorded by, as under its block (`zoneNotes`). */
export function recordedZoneTexts(figure: ExplainedFigure): ExplainText[] {
    const { timeZone, recordedZone, reads } = figure;
    if (recordedZone === undefined) {
        return [];
    }
    const recordedIn = reads.flatMap(({ kind, recorded }) =>
        recorded ? ('day' in recorded ? [recorded.timeZone] : []) : kind === 'balance' ? [recordedZone] : [],
    );
    return zoneNotes({ timeZone, today: todayOf(figure), recordedZone, recordedIn }).map(blockText);
}

/** A ratio's part that is a recorded level, in place of its arithmetic; undefined for any other part. */
export function recordedPartText(
    figure: ExplainedFigure,
    { recorded, value, unit, empty }: ExplainedRead,
    split?: string,
): ExplainText | undefined {
    if (!recorded) {
        return undefined;
    }
    if ('notSampled' in recorded) {
        return blockText(whyOf(recorded, figure, split));
    }
    return value === null
        ? say(`empty.${empty ?? 'unknown'}`)
        : say('recorded.part', {
              ...whenOf(recorded, todayOf(figure)),
              value: formatFigure(Number(value), unitColumn(unit)),
          });
}

/**
 * The rows whose amounts are empty: under the arithmetic whose counts leave them out, or under the
 * reason there is no figure. `of`: those of these parts alone. `inside`: under the part's own heading.
 */
export function lackingTexts(
    { missing, reads, amountsUnchecked }: ExplainedFigure,
    of: readonly ExplainedRead[] = reads,
    inside = false,
): ExplainText[] {
    // By measure, since one row may lack the amounts of several.
    const lacks = new Map(
        (missing ?? []).flatMap(({ metric, measure, rows }) => {
            const read = of.find((one) => one.metric === metric);
            if (!read) {
                return [];
            }
            const own = measureLabel(measure);
            // As the ratio's arithmetic names it: a part of one line by the part's own name.
            const label = reads.length < 2 || inside ? own : isPlainRead(read) ? read.label : `${read.label}, ${own}`;
            return [[`${metric} ${measure}`, say('missing', { label, count: rows })] as const];
        }),
    );
    return [...lacks.values(), ...(amountsUnchecked && !inside ? [say('unchecked')] : [])];
}

/** The conditions a block adds, in the words the dataset views use for theirs. `opText`: an operator's. */
export function filterText(filter: FilterNode, opText: (op: string) => string): string {
    const valueText = (value: unknown): string =>
        Array.isArray(value)
            ? listFormat({ type: 'unit' }).format(value.map(valueText))
            : typeof value === 'object' && value !== null
              ? JSON.stringify(value)
              : String(value);
    const text = (node: FilterNode, inside = false): string => {
        if ('field' in node) {
            const op = opText(node.op);
            return node.value === undefined ? `${node.field} ${op}` : `${node.field} ${op} ${valueText(node.value)}`;
        }
        const members = ('all' in node ? node.all : node.any).map((member) => text(member, true));
        const joined = listFormat({ type: 'all' in node ? 'conjunction' : 'disjunction' }).format(members);
        return inside && members.length > 1 ? `(${joined})` : joined;
    };
    return text(filter);
}
