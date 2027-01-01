import type { DashboardMetricInfo, DashboardMetricsInfo } from '@socio/shared/dashboards/api';
import { DASHBOARD_ROUTE_CODES, DASHBOARD_RUN_CODES } from '@socio/shared/dashboards/api';
import {
    columnOf,
    formatDays,
    formatExact,
    formatFigure,
    formatMoment,
    tileCell,
} from '@socio/shared/dashboards/blocks';
import type { ExplainedFigure, ExplainedRead, ExplainedWords } from '@socio/shared/dashboards/explain';
import { figureLines, type FigureLine, unitColumn } from '@socio/shared/dashboards/explain-lines';
import {
    changedText,
    filterText,
    isPlainRead,
    isSoFar,
    lackingTexts,
    noFigureText,
    recordedPartText,
    recordedTexts,
    recordedZoneTexts,
    sameFigure,
} from '@socio/shared/dashboards/explain-words';
import { comparedDays, tileRecorded } from '@socio/shared/dashboards/recorded-notes';
import { isRolling, todayIn } from '@socio/shared/dataset-query/dates';
import type { SpecCell, SpecResult } from '@socio/shared/dataset-query/result';

import { dashboards, dataspaceViews, type Line, webDashboards, type Words } from '../i18n/words';
import { type DashboardExplained, type DashboardReadState, isTooLongAgo, shownOf } from '../sync/dashboard-reader';
import type { DashboardSourceError } from '../sync/dashboard-source';

import { explainable, type ExplainRow, recordedWords, RUN_COPY, runCodeLine } from './dashboards';

// "How it's worked out" (the web's ExplainPanel) as the phone's sheet draws it, under Node: the
// figure, its dates, its meaning, its arithmetic, what it leaves out and who defined it. No rows,
// query or definition: those are the web's. The dashboard's own answer has the name, the meaning
// and the figure with its dates, so those show at once, offline too; the arithmetic comes from
// `DashboardReader.explain`. Someone who can't read the data gets the metric's words alone.

/** What the person tapped: a block, and the one of its metrics to start with. */
export interface ExplainAsked {
    readonly block: string;
    readonly metric: string;
    readonly row?: ExplainRow;
    /** The column that the figure tapped is compared with. */
    readonly comparison?: string;
}

export interface ExplainLine {
    readonly label: Line;
    readonly value: string;
}
export interface ExplainFact {
    readonly label: Words;
    readonly lines: readonly Line[];
}
/** The metric itself, or one of the two parts of a ratio, under its name. */
export interface ExplainSection {
    readonly title: Line | null;
    readonly meaning: string | null;
    readonly lines: readonly ExplainLine[];
    readonly total: (ExplainLine & { readonly formula: string | null }) | null;
    readonly notes: readonly Words[];
    readonly facts: readonly ExplainFact[];
}
export interface ExplainView {
    readonly name: string;
    readonly basis: Words | null;
    /** The block's metrics, when there are several to choose from. */
    readonly choices: readonly { readonly metric: string; readonly label: string; readonly chosen: boolean }[];
    readonly value: string | null;
    /** In place of the figure: why there is none. */
    readonly none: Words | null;
    /** Its dates, when it is not what the dashboard shows any more, and when a balance was recorded. */
    readonly under: readonly Line[];
    readonly meaning: string;
    /** The person can't read its data. */
    readonly noAccess: Words | null;
    /** Where the arithmetic goes until it is there. */
    readonly state: 'loading' | 'done' | ExplainFailed;
    readonly sections: readonly ExplainSection[];
}
export interface ExplainFailed {
    readonly failed: Words;
    /** Asking again may help: not for a row that is gone, nor for figures too old to say. */
    readonly again: boolean;
}

const explain = (key: string, values?: Words['values']) => webDashboards(`explain.${key}`, values);
const daysLine = (range: { from: string; to: string }, soFar: boolean): Line => {
    const days = formatDays(range.from, range.to);
    return soFar ? explain('so-far', { days }) : days;
};
const lineOf = ({ label, value, unit, rows }: FigureLine): ExplainLine => ({
    label: rows === undefined ? label : explain('line', { label, count: rows }),
    value: value === null ? '–' : formatExact(value, unitColumn(unit)),
});
const fact = (key: string, ...lines: Line[]): ExplainFact => ({ label: explain(key), lines });

/** Why it couldn't be asked: never the server's words, and offline that it takes a connection. */
function failedState(error: DashboardSourceError, row?: ExplainRow): ExplainFailed {
    if (row && error.code === DASHBOARD_ROUTE_CODES.rowNotFound) {
        return { failed: explain('row-gone', { row: row.title }), again: false };
    }
    if (isTooLongAgo(error)) {
        return { failed: explain('too-long-ago'), again: false };
    }
    const failed =
        error.kind === 'offline'
            ? dashboards('explain.offline')
            : error.status === 429
              ? RUN_COPY[DASHBOARD_RUN_CODES.rateLimited]
              : explain('error');
    return { failed, again: true };
}

/** A figure as a number; a whole one too large for that comes as its digits. */
function figureOf(cell: SpecCell | undefined): number | null {
    const value = typeof cell === 'string' && /^-?\d+$/.test(cell) ? Number(cell) : cell;
    return typeof value === 'number' && Number.isFinite(value) ? value : null;
}
/** The figure as the dashboard writes it, one that comes as digits by those digits; null without any. */
function figureText(cell: SpecCell | undefined, column: Parameters<typeof formatFigure>[1]): string | null {
    const value = figureOf(cell);
    return value === null ? null : typeof cell === 'string' ? formatExact(cell, column) : formatFigure(value, column);
}

/**
 * The days that the figure of a tile is compared with, and the figure they had; not of a row, whose own days may be
 * fewer, nor of another metric chosen since.
 */
function comparedLine(
    result: SpecResult,
    { metric, row, comparison }: Pick<ExplainAsked, 'metric' | 'row' | 'comparison'>,
): Words[] {
    if (row !== undefined || comparison === undefined || comparison.split(':')[0] !== metric) {
        return [];
    }
    const range = comparedDays(result, metric, comparison)?.range;
    if (!range) {
        return [];
    }
    const days = formatDays(range.from, range.to);
    const figure = figureText(tileCell(result, comparison), columnOf(result, comparison));
    return [figure === null ? explain('compared-none', { days }) : explain('compared', { days, figure })];
}

/** The figure the dashboard shows, before the server says more. */
function shownFigure(state: DashboardReadState, { block, metric, row, comparison }: ExplainAsked, now: number) {
    const answer = state.run && Object.hasOwn(state.run.blocks, block) ? state.run.blocks[block] : undefined;
    if (answer?.status !== 'ok') {
        return undefined;
    }
    const result = shownOf(answer.result, row);
    if (result === undefined) {
        return undefined;
    }
    const cell = result.totals && metric in result.totals ? result.totals[metric] : result.rows[0]?.values[metric];
    const value = figureOf(cell);
    const { on, none } = tileRecorded(result, metric, undefined);
    const { window } = result;
    const against = comparedLine(result, { metric, row, comparison });
    // Still going on when it was read, which may be days ago, and over by now.
    const soFar =
        !!window?.partial &&
        !isRolling(window.label) &&
        window.to.slice(0, 10) >= todayIn(state.run?.timeZone ?? 'UTC', now);
    return {
        cell,
        value: figureText(cell, columnOf(result, metric)),
        none: value !== null ? null : none ? recordedWords(none) : dashboards('tile.empty'),
        against,
        under: [
            ...(window ? [daysLine(window, soFar)] : []),
            ...against,
            ...(on && value !== null ? [recordedWords(on)] : []),
        ],
    };
}

/** What one figure over a table is made of, where it reads and what it leaves out. */
function readSection(
    figure: ExplainedFigure,
    read: ExplainedRead,
    part: number | null,
    names: Readonly<Record<string, string>>,
    owner: string,
    rest: readonly ExplainFact[],
    split: string | undefined,
): ExplainSection {
    const { lines, adds, formula } = figureLines(read, figure.amountsUnchecked);
    const whole = adds || formula !== undefined;
    const drawn = read.value !== null && !read.recorded && (part === null || whole);
    const recorded = part === null ? undefined : recordedPartText(figure, read, split);
    const lacks =
        figureOf(figure.value) !== null && (part === null || !isPlainRead(read))
            ? lackingTexts(figure, [read], part !== null)
            : [];
    const { name, table } = read.data;
    return {
        title: part === null ? null : read.label,
        meaning: null,
        lines: drawn ? lines.map(lineOf) : [],
        total:
            drawn && whole
                ? {
                      label: read.label,
                      value: formatExact(read.value, unitColumn(read.unit)),
                      formula: formula ?? null,
                  }
                : null,
        notes: [...(recorded ? [recorded] : []), ...lacks],
        facts: [
            fact('data', explain('table', { dataset: name, table })),
            ...(read.datedBy.length > 0
                ? [
                      fact(
                          'dated-by',
                          read.datedBy.map((column) => read.dateLabels?.[column] ?? column).join(', '),
                          ...(read.datedBy.length > 1 ? [explain('dated-first')] : []),
                      ),
                  ]
                : []),
            ...(read.leftOut.length > 0
                ? [
                      fact(
                          'left-out',
                          ...read.leftOut.map(({ label, rows, value }) =>
                              rows === null
                                  ? explain('left-out-unknown', { label })
                                  : value === null || rows === 0
                                    ? explain('left-out-item', { label, count: rows })
                                    : explain('left-out-value', {
                                          label,
                                          count: rows,
                                          value: formatExact(value, unitColumn(read.unit)),
                                      }),
                          ),
                      ),
                  ]
                : []),
            ...(part === null
                ? rest
                : // Its own only when someone else defined it.
                  read.ownerUserId !== owner && names[read.ownerUserId]
                  ? [fact('owner', names[read.ownerUserId]!)]
                  : []),
        ],
    };
}

/** A worked-out figure's sections: a ratio's own arithmetic and its two parts, or the one it reads. */
function sectionsOf(
    figure: ExplainedFigure,
    words: ExplainedWords,
    names: Readonly<Record<string, string>>,
    say: (line: Words) => string,
    split: string | undefined,
): ExplainSection[] {
    const { value, filter } = figure;
    const owner = names[words.ownerUserId];
    const rest = [
        ...(filter
            ? [
                  fact(
                      'narrowed',
                      filterText(filter, (op) => say(dataspaceViews(`ops.${op}`))),
                  ),
              ]
            : []),
        ...(owner ? [fact('owner', owner)] : []),
    ];
    const ratio = figure.reads.length > 1;
    // Beside another metric that has rows, one without any is 0: the figure's own value says so.
    const reads = ratio ? figure.reads : figure.reads.map((read) => ({ ...read, value }));
    const parts = reads.map((read, i) =>
        readSection(figure, read, ratio ? i : null, names, words.ownerUserId, rest, split),
    );
    if (!ratio) {
        return parts;
    }
    const own: ExplainSection = {
        title: null,
        meaning: null,
        lines: reads.map((read, i) => {
            const { lines } = figureLines(read, figure.amountsUnchecked);
            const label = i ? say(explain('divided-by', { label: read.label })) : read.label;
            // Without rows a part counts as 0, as the figure counts it.
            const amount = read.value ?? (read.empty === 'no_rows' ? 0 : null);
            const { rows } = lines[0] ?? {};
            return lineOf({
                label,
                value: amount,
                unit: read.unit,
                ...(isPlainRead(read) && rows !== undefined ? { rows } : {}),
            });
        }),
        total: {
            label: words.label,
            value: formatExact(value, unitColumn(words.unit ?? { unit: 'number' })),
            formula: null,
        },
        notes: lackingTexts(figure, reads.filter(isPlainRead)),
        facts: [],
    };
    const shared: ExplainSection = { title: null, meaning: null, lines: [], total: null, notes: [], facts: rest };
    return [...(value === null ? [] : [own]), ...parts, ...(rest.length ? [shared] : [])];
}

/** What someone who can't read the data sees of its definition: the version, and a ratio's parts where the server names them. */
function outline(
    { version, parts = [] }: Pick<DashboardMetricInfo, 'version' | 'parts'>,
    names: Readonly<Record<string, string>>,
    ownerUserId: string,
): ExplainSection[] {
    const none = { lines: [], total: null, notes: [] };
    const facts = (owner: string, of: number) => [
        ...(names[owner] ? [fact('owner', names[owner]!)] : []),
        fact('version', String(of)),
    ];
    return [
        { ...none, title: null, meaning: null, facts: facts(ownerUserId, version) },
        ...parts.map((part, i) => ({
            ...none,
            title: i ? explain('divided-by', { label: part.label }) : part.label,
            meaning: part.meaning || null,
            facts: facts(part.ownerUserId, part.version),
        })),
    ];
}

/** Whose names the sheet says: the metric's owner and its parts'. */
export const explainPeople = (info: DashboardMetricsInfo | undefined, metric: string): string[] => {
    const is = info?.names[metric];
    return !is || 'gone' in is ? [] : [is.ownerUserId, ...(is.parts ?? []).map((part) => part.ownerUserId)];
};

/**
 * Whether the dashboard says that the person can't read the metric's data. A run can say so before the
 * metric's own words do; not where they name another of the block's metrics as the one that can't be read.
 */
export function isDenied(state: DashboardReadState, { block, metric }: ExplainAsked): boolean {
    const info = state.dashboard?.dashboard.metrics;
    const reads = (name: string) => {
        const is = info?.names[name];
        return is === undefined || 'gone' in is || is.reads;
    };
    const answer = state.run && Object.hasOwn(state.run.blocks, block) ? state.run.blocks[block] : undefined;
    return !reads(metric) || (answer?.status === 'no_access' && explainable(info, block).every(reads));
}

/**
 * The sheet for what was asked; null once the dashboard doesn't show it any more (saved since, or lost).
 * `answer`: the server's, null until it came. `say`: for the words that go inside others. `now`: for
 * dates that went on when the figures were read, and may be over.
 */
export function explainView(
    state: DashboardReadState,
    asked: ExplainAsked,
    answer: DashboardExplained | null,
    names: Readonly<Record<string, string>>,
    say: (line: Words) => string,
    now = Date.now(),
): ExplainView | null {
    const info = state.dashboard?.dashboard.metrics;
    const metrics = explainable(info, asked.block);
    const known = info?.names[asked.metric];
    if (!metrics.includes(asked.metric) || known === undefined || 'gone' in known) {
        return null;
    }
    const response = answer?.status === 'ready' ? answer.response : undefined;
    const words: ExplainedWords = response?.metric ?? { ...known, metric: asked.metric };
    const { unit = { unit: 'number' as const }, ownerUserId } = words;
    const labelOf = (metric: string) => {
        const is = info?.names[metric];
        return is && !('gone' in is) ? is.label : metric;
    };
    const base = {
        name: asked.row ? say(explain('title-of', { label: words.label, row: asked.row.title })) : words.label,
        basis: unit.unit === 'money' && unit.basis ? explain(`basis.${unit.basis}`) : null,
        choices:
            metrics.length < 2
                ? []
                : metrics.map((metric) => ({ metric, label: labelOf(metric), chosen: metric === asked.metric })),
        meaning: words.meaning,
        noAccess: null,
    };
    const result = response?.answer;
    if (result?.status === 'no_access' || (response === undefined && isDenied(state, asked))) {
        const name = names[ownerUserId];
        // Parts only as the server gives them to someone without access, never those from before it was lost.
        const parts = known.reads ? [] : known.parts;
        return {
            ...base,
            // Not the row's name either: it is of the data.
            ...{ name: words.label, basis: null, value: null, none: null, under: [], state: 'done' },
            noAccess: name ? explain('no-data-owner', { name }) : explain('no-data'),
            sections: outline({ version: words.version, ...(parts ? { parts } : {}) }, names, ownerUserId),
        };
    }
    const shown = shownFigure(state, asked, now);
    if (result?.status !== 'ok') {
        const failed =
            answer?.status === 'failed'
                ? failedState(answer.error, asked.row)
                : result?.status === 'error'
                  ? { failed: runCodeLine(result.code), again: true }
                  : state.run === null && !state.reading && state.error !== null
                    ? failedState(state.error)
                    : null;
        const owner = names[ownerUserId];
        const facts = owner ? [fact('owner', owner)] : [];
        return {
            ...base,
            ...{ value: shown?.value ?? null, none: shown?.none ?? null, under: shown?.under ?? [] },
            state: failed ?? 'loading',
            sections: facts.length ? [{ title: null, meaning: null, lines: [], total: null, notes: [], facts }] : [],
        };
    }
    const value = figureOf(result.value);
    const text = figureText(result.value, unitColumn(unit));
    const { range, asOf } = result;
    const changed = answer?.status === 'ready' && answer.changed;
    const why = changed ? changedText(result, text ?? '', sameFigure(shown?.cell, result.value, unit)) : undefined;
    return {
        ...base,
        value: text,
        none: value === null ? noFigureText(result, asked.row?.split, changed) : null,
        under: [
            ...(range ? [daysLine(range, isSoFar(result, now))] : []),
            // Beside a period too: a ratio may divide what a period had by what there is on a day.
            ...(asOf ? [explain('as-of', { day: formatMoment(asOf) })] : []),
            ...(changed ? [] : (shown?.against ?? [])),
            ...(why ? [why] : []),
            ...recordedTexts(result),
            ...recordedZoneTexts(result),
            ...(value === null ? lackingTexts(result) : []),
        ],
        state: 'done',
        sections: sectionsOf(result, words, names, say, asked.row?.split),
    };
}
