/**
 * What a dashboard decides from its answers (CB-452), the same on the
 * server, the web and Socio Mobile: whether a check passes, whether a
 * block is unverified, whether a callout shows or a tile warns, and the
 * figures a text binds. Pure functions over the run's answers.
 */
import { addUnits, offsetAt, todayIn, wallInstant } from '../dataset-query/dates.js';
import type { SpecCell, SpecResult } from '../dataset-query/result.js';
import { numberFormat } from '../locale.js';

import {
    besideLimit,
    columnOf,
    formatFigure,
    formatLimit,
    formatMoment,
    formatShare,
    overLimit,
    tileCell,
    tileFigure,
    type CheckResult,
    type CheckStatus,
    type FigureColumn,
} from './blocks.js';
import {
    bindingRefs,
    CHECK_FIGURES,
    type BlockCondition,
    type DashboardBlock,
    type DashboardCheck,
    type UnsupportedBlock,
} from './definition.js';
import { recordedDay, sampledOn } from './recorded-notes.js';

/** A check's result as a run answers it: the block's `CheckResult`, with what formats its figures. */
export interface DashboardCheckResult extends CheckResult {
    severity?: 'info';
    /** The compared measure's column, to format `left`, `right` and `difference`. */
    format?: FigureColumn;
}

/** A check's figures, as its queries answered: `null` for a side that failed or the viewer can't read. */
export interface CheckFigures {
    left?: number | null;
    right?: number | null;
    rows?: number | null;
    unmatched?: number | null;
    /** A share of a field's sum: the sum, the part of it that matches, and the smallest and largest amounts. */
    whole?: number | null;
    part?: number | null;
    lowest?: number | null;
    highest?: number | null;
    /** A date field's newest value, as a day (`YYYY-MM-DD`) or an instant (ms), and the zone to read it in. */
    newest?: string | number | null;
    timeZone?: string;
}

/** The difference a comparison allows: the larger of `abs` and `rel` of the larger side. */
export function allowedDifference(tolerance: { abs?: number; rel?: number } | undefined, left: number, right: number) {
    return Math.max(tolerance?.abs ?? 0, (tolerance?.rel ?? 0) * Math.max(Math.abs(left), Math.abs(right)));
}

/**
 * A check's result. A side that failed or that the viewer can't read
 * makes it `unknown`, never `pass`; `reason` says why, in the reader's
 * words.
 */
export function evaluateCheck(
    check: DashboardCheck,
    figures: CheckFigures,
    at: number,
    extra: {
        reason?: string;
        reasonCode?: DashboardCheckResult['reasonCode'];
        reasonParams?: DashboardCheckResult['reasonParams'];
        format?: FigureColumn;
        /** The column of a share's `whole`. */
        whole?: FigureColumn;
    } = {},
): DashboardCheckResult {
    const base = {
        name: check.name,
        label: check.label,
        at,
        ...(check.severity ? { severity: check.severity } : {}),
        ...(extra.format ? { format: extra.format } : {}),
    };
    const unknown = (): DashboardCheckResult => ({
        ...base,
        status: 'unknown',
        ...(extra.reason ? { reason: extra.reason } : {}),
        ...(extra.reasonCode ? { reasonCode: extra.reasonCode } : {}),
        ...(extra.reasonParams ? { reasonParams: extra.reasonParams } : {}),
    });
    if ('compare' in check) {
        const { left, right } = figures;
        if (
            typeof left !== 'number' ||
            typeof right !== 'number' ||
            !Number.isFinite(left) ||
            !Number.isFinite(right)
        ) {
            return { ...unknown(), left: left ?? null, right: right ?? null };
        }
        const difference = left - right;
        const tolerance = allowedDifference(check.compare.tolerance, left, right);
        // Within a floating-point rounding error of the allowed difference (a few units in the
        // last place of the larger side) counts as within it: exact for whole numbers up to 2^52.
        const status: CheckStatus =
            Math.abs(difference) <= tolerance + 4 * Number.EPSILON * Math.max(Math.abs(left), Math.abs(right))
                ? 'pass'
                : 'fail';
        return { ...base, status, left, right, difference, tolerance };
    }
    if ('fresh' in check) {
        if (typeof figures.newest === 'string' || typeof figures.newest === 'number') {
            return { ...base, ...freshResult(check.fresh.within, figures.newest, figures.timeZone ?? 'UTC', at) };
        }
        // Its query failed, which the runner explains, or no row has a date.
        return extra.reasonCode
            ? unknown()
            : { ...unknown(), reasonCode: 'no_dates', reason: 'No row it checks has a date up to today.' };
    }
    const { rows, unmatched } = figures;
    if (typeof unmatched !== 'number' || !Number.isFinite(unmatched)) {
        return unknown();
    }
    if ('share' in check) {
        return { ...base, ...shareResult(check.share, figures, extra.whole) };
    }
    const expect = check.count.expect;
    const pass = expect === 'zero' ? unmatched === 0 : expect === 'nonzero' ? unmatched > 0 : unmatched <= expect.lte;
    return { ...base, status: pass ? 'pass' : 'fail', unmatched, ...(typeof rows === 'number' ? { rows } : {}) };
}

/**
 * A share check's state and figures. `unknown`, never `pass`, when there is
 * nothing to divide (no rows, or a sum of 0), and when a field holds both
 * negative and positive amounts: those cancel out, so a small share could
 * hide a large part that matches.
 */
function shareResult(
    { of, max }: Extract<DashboardCheck, { share: unknown }>['share'],
    figures: CheckFigures,
    column: FigureColumn | undefined,
): Pick<DashboardCheckResult, 'status'> & Partial<DashboardCheckResult> {
    const rows = figures.rows ?? 0;
    const unmatched = figures.unmatched ?? 0;
    const sum = of.op === 'sum';
    if (sum && ![figures.whole, figures.part].every((n) => n == null || Number.isFinite(n))) {
        return { status: 'unknown', reasonCode: 'query_failed', reason: 'Its amounts are too large to add up.' };
    }
    if (sum && (figures.lowest ?? 0) < 0 && (figures.highest ?? 0) > 0) {
        return {
            status: 'unknown',
            reasonCode: 'mixed_signs',
            reason: 'Some amounts are negative and some positive, so a share of their sum can mislead. Add a filter that keeps one or the other.',
        };
    }
    const whole = sum ? (figures.whole ?? 0) : rows;
    if (!rows || !whole) {
        return {
            status: 'unknown',
            reasonCode: 'nothing_to_check',
            reason: 'There are no rows or amounts to check.',
        };
    }
    const part = sum ? (figures.part ?? 0) : unmatched;
    // A part too small for the division to show is still more than none.
    const share = part / whole || (part ? Number.MIN_VALUE : 0);
    return {
        status: overLimit(share, max) ? 'fail' : 'pass',
        share,
        max,
        rows,
        unmatched,
        ...(sum ? { whole: { value: whole, ...(column ? { column } : {}) } } : {}),
    };
}

/** The earliest instant shown: dates are read from the year 100 on (a day in, so every zone shows that year). */
const EARLIEST = Date.UTC(100, 0, 2);

/** An instant as the zone's clock shows it, with its offset: `2026-12-26T21:35:00-05:00`. */
function zonedTime(at: number, timeZone: string) {
    const offset = offsetAt(at, timeZone);
    const minutes = Math.round(Math.abs(offset) / 60_000);
    const two = (n: number) => String(n).padStart(2, '0');
    return `${new Date(at + offset).toISOString().slice(0, 19)}${offset < 0 ? '-' : '+'}${two(Math.floor(minutes / 60))}:${two(minutes % 60)}`;
}

/**
 * Whether the newest value is within the limit, in the dashboard's zone. A
 * day is compared by the calendar: within 1 day is today or yesterday. A
 * date and time is compared with the clock time now, that many units back,
 * from the start of that minute: people read both to the minute, so one that
 * fails always reads as earlier than the limit.
 */
function freshResult(
    { count, unit }: Extract<DashboardCheck, { fresh: unknown }>['fresh']['within'],
    newest: string | number,
    timeZone: string,
    at: number,
): Pick<DashboardCheckResult, 'status'> & Partial<DashboardCheckResult> {
    const day = addUnits(todayIn(timeZone, at), unit, -count);
    const oldest =
        typeof newest === 'number' ? wallInstant(`${day}T${zonedTime(at, timeZone).slice(11, 16)}`, timeZone)! : day;
    const pass = newest >= oldest;
    // A number stored as a date can be any year: one before the calendar's text begins reads as its first.
    const text = (value: string | number) =>
        typeof value === 'number' ? zonedTime(Math.max(value, EARLIEST), timeZone) : value;
    return {
        status: pass ? 'pass' : 'fail',
        newest: text(newest),
        limit: text(oldest),
        rows: 1,
        unmatched: pass ? 0 : 1,
    };
}

/** The answers a dashboard decides from: each block's result (absent when it has none or couldn't run), and the checks. */
export interface DashboardFigures {
    results: Readonly<
        Record<
            string,
            | (Pick<SpecResult, 'columns' | 'rows' | 'totals'> & Partial<Pick<SpecResult, 'totalsRecorded' | 'today'>>)
            | undefined
        >
    >;
    checks: readonly DashboardCheckResult[];
}

/** A figure by reference, `<block>.<column>` (`kpis.net`): the tile figure of that block's result. */
export function figureOf(
    answers: DashboardFigures,
    ref: string,
): {
    value: number | null;
    /** The same as the result gives it: a whole number past 2^53 as its digits. */
    cell?: SpecCell | undefined;
    column?: FigureColumn;
    /** The day a level's past figure is from, when that isn't the last of its dates. */
    day?: string;
} {
    const dot = ref.indexOf('.');
    const block = ref.slice(0, dot);
    const column = ref.slice(dot + 1);
    const result = dot > 0 && Object.hasOwn(answers.results, block) ? answers.results[block] : undefined;
    if (!result) {
        return { value: null };
    }
    const day = sampledOn(
        result.totals && column in result.totals ? result.totalsRecorded : result.rows[0]?.recorded,
        column,
    );
    return {
        value: tileFigure(result, column),
        cell: tileCell(result, column),
        column: columnOf(result, column),
        ...(day ? { day: recordedDay(day, result.today ?? day, 'short') } : {}),
    };
}

const checkOf = (answers: DashboardFigures, name: string) => answers.checks.find((c) => c.name === name);

/**
 * Whether a condition holds. A figure that is missing makes its
 * comparison false, so a callout stays hidden and a tile doesn't warn
 * on a block that couldn't run (that block says so itself).
 */
export function conditionHolds(condition: BlockCondition, answers: DashboardFigures): boolean {
    if ('all' in condition) {
        return condition.all.every((c) => conditionHolds(c, answers));
    }
    if ('any' in condition) {
        return condition.any.some((c) => conditionHolds(c, answers));
    }
    if ('check' in condition) {
        // A check that hasn't run yet is unknown.
        return (checkOf(answers, condition.check)?.status ?? 'unknown') === condition.is;
    }
    const { value, cell } = figureOf(answers, condition.measure);
    if (value === null) {
        return false;
    }
    const tests: Array<[number | undefined, (side: number) => boolean]> = [
        [condition.lt, (side) => side < 0],
        [condition.lte, (side) => side <= 0],
        [condition.gt, (side) => side > 0],
        [condition.gte, (side) => side >= 0],
        [condition.eq, (side) => side === 0],
    ];
    return tests.every(([limit, test]) => {
        const side = limit === undefined ? undefined : besideLimit(cell, limit);
        // Beside a limit it can't be told from, a rounded figure doesn't hold.
        return side === undefined || (side !== null && test(side));
    });
}

/** Whether a block takes its place in a run's answers: a callout only while its condition holds. */
export const blockShown = (block: DashboardBlock | UnsupportedBlock, answers: DashboardFigures): boolean =>
    block.type !== 'callout' || !block.visibleWhen || conditionHolds(block.visibleWhen, answers);

/** Whether a block's figures are unverified: one of its `unverifiedWhen` checks isn't passing. */
export function blockUnverified(
    block: Pick<DashboardBlock, 'unverifiedWhen'>,
    answers: Pick<DashboardFigures, 'checks'>,
) {
    return (block.unverifiedWhen ?? []).some(
        (name) => (checkOf(answers as DashboardFigures, name)?.status ?? 'unknown') !== 'pass',
    );
}

/**
 * The figures a text block's `{{ … }}` names, formatted by their
 * column's kind: `tile.<block>.<column>` and
 * `check.<name>.<figure>` (`CHECK_FIGURES`). A
 * figure that is missing is left out, and the text shows a dash.
 */
export function bindingsFor(markdown: string, answers: DashboardFigures): Record<string, string> {
    const out: Record<string, string> = {};
    for (const ref of bindingRefs(markdown)) {
        const [kind, ...rest] = ref.split('.');
        if (kind === 'tile') {
            const { value, column, day } = figureOf(answers, rest.join('.'));
            if (value !== null) {
                out[ref] = `${formatFigure(value, column)}${day ? ` (${day})` : ''}`;
            }
        } else if (kind === 'check' && rest.length === 2) {
            const check = checkOf(answers, rest[0]!);
            const field = rest[1] as (typeof CHECK_FIGURES)[number];
            const value = check && (CHECK_FIGURES as readonly string[]).includes(field) ? check[field] : undefined;
            if (typeof value === 'string') {
                out[ref] = formatMoment(value);
            } else if (typeof value === 'number') {
                out[ref] =
                    field === 'rows' || field === 'unmatched'
                        ? numberFormat({ maximumFractionDigits: 0 }).format(value)
                        : field === 'share'
                          ? formatShare(value, check!.max ?? 0)
                          : field === 'max'
                            ? formatLimit(value)
                            : formatFigure(value, check!.format);
            }
        }
    }
    return out;
}
