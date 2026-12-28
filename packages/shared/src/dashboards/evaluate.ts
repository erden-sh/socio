/**
 * What a dashboard decides from its answers (CB-452), the same on the
 * server, the web and Socio Mobile: whether a check passes, whether a
 * block is unverified, whether a callout shows or a tile warns, and the
 * figures a text binds. Pure functions over the run's answers.
 */
import type { SpecResult } from '../dataset-query/result.js';
import { numberFormat } from '../locale.js';

import {
    columnOf,
    formatFigure,
    formatLimit,
    formatShare,
    overLimit,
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
} from './definition.js';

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

/** The answers a dashboard decides from: each block's result (absent when it has none or couldn't run), and the checks. */
export interface DashboardFigures {
    results: Readonly<Record<string, Pick<SpecResult, 'columns' | 'rows' | 'totals'> | undefined>>;
    checks: readonly DashboardCheckResult[];
}

/** A figure by reference, `<block>.<column>` (`kpis.net`): the tile figure of that block's result. */
export function figureOf(answers: DashboardFigures, ref: string): { value: number | null; column?: FigureColumn } {
    const dot = ref.indexOf('.');
    const block = ref.slice(0, dot);
    const column = ref.slice(dot + 1);
    const result = dot > 0 && Object.hasOwn(answers.results, block) ? answers.results[block] : undefined;
    if (!result) {
        return { value: null };
    }
    return { value: tileFigure(result, column), column: columnOf(result, column) };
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
    const { value } = figureOf(answers, condition.measure);
    if (value === null) {
        return false;
    }
    const tests: Array<[number | undefined, (n: number) => boolean]> = [
        [condition.lt, (n) => value < n],
        [condition.lte, (n) => value <= n],
        [condition.gt, (n) => value > n],
        [condition.gte, (n) => value >= n],
        [condition.eq, (n) => value === n],
    ];
    return tests.every(([n, test]) => n === undefined || test(n));
}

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
            const { value, column } = figureOf(answers, rest.join('.'));
            if (value !== null) {
                out[ref] = formatFigure(value, column);
            }
        } else if (kind === 'check' && rest.length === 2) {
            const check = checkOf(answers, rest[0]!);
            const field = rest[1] as (typeof CHECK_FIGURES)[number];
            const value = check && (CHECK_FIGURES as readonly string[]).includes(field) ? check[field] : undefined;
            if (typeof value === 'number') {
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
