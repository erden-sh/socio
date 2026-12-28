/**
 * A metric as a query: its measures, date and filter in the query spec's
 * own terms, for the server to add to a block's query and compile. The
 * spec has no "not", so what a metric excludes is turned into the
 * conditions that are true of every other row.
 */
import type { FilterOp } from '../dataset-query/operators.js';
import {
    coded,
    ISO_DATE,
    ISO_DATETIME,
    QUERY_SPEC_LIMITS,
    specPath,
    type FilterCondition,
    type FilterNode,
    type QuerySpec,
    type SpecProblem,
} from '../dataset-query/spec.js';

import type { MetricDefinition, MetricKind } from './definition.js';

type Path = Array<string | number>;
/** Conditions of which one must hold. */
type Clause = FilterCondition[];

/** Pairs of which exactly one is true of any row, an empty field included. */
const OPPOSITES: ReadonlyArray<readonly [FilterOp, FilterOp]> = [
    ['is', 'is_not'],
    ['contains', 'not_contains'],
    ['eq', 'neq'],
    ['is_any_of', 'is_none_of'],
    ['has_any_of', 'has_none_of'],
    ['is_empty', 'is_not_empty'],
];
/** Pairs of which exactly one is true of a row with a value, and neither of one without. */
const SPLITS: ReadonlyArray<readonly [FilterOp, FilterOp]> = [
    ['lt', 'gte'],
    ['gt', 'lte'],
    ['before', 'on_or_after'],
    ['after', 'on_or_before'],
];
const other = (pairs: typeof OPPOSITES, op: FilterOp) =>
    pairs.flatMap(([a, b]) => (a === op ? [b] : b === op ? [a] : []))[0];

/**
 * The conditions of which one holds exactly when `c` doesn't, or none
 * when the spec can't say it. A stored value its field's kind can't read
 * (`"many"` in a number) is no value but isn't empty either, so a
 * comparison and its opposite both leave that row out.
 */
function opposite(c: FilterCondition): Clause | undefined {
    const { field, op, value } = c;
    const empty: FilterCondition = { field, op: 'is_empty' };
    if (op === 'is' && typeof value === 'boolean') {
        // A checkbox has only "is"; an empty one is unchecked.
        return [{ field, op, value: !value }];
    }
    const whole = other(OPPOSITES, op);
    if (whole) {
        return [{ ...c, op: whole }];
    }
    const rest = other(SPLITS, op);
    if (rest) {
        return [{ ...c, op: rest }, empty];
    }
    if (op === 'has_all_of' && Array.isArray(value) && value.length) {
        return value.map((v) => ({ field, op: 'has_none_of', value: [v] }));
    }
    if (op === 'between' && Array.isArray(value) && value.length === 2) {
        const [from, to] = value;
        if (typeof from === 'number' && typeof to === 'number') {
            return [{ field, op: 'lt', value: from }, { field, op: 'gt', value: to }, empty];
        }
        if (typeof from === 'string' && typeof to === 'string') {
            return [{ field, op: 'before', value: from }, { field, op: 'after', value: to }, empty];
        }
    }
    return undefined;
}

/**
 * "Not `node`" as clauses that must all hold, one level of "any" inside
 * one of "all" however `node` nests, so it fits the spec's two levels.
 * `null` after a problem.
 */
function clausesOf(node: FilterNode, path: Path, problems: SpecProblem[]): Clause[] | null {
    if ('field' in node) {
        const { op, value } = node;
        // "is" fits a date and a text, "is_not" only the text, and which it is isn't known here.
        const day = op === 'is' && typeof value === 'string' && (ISO_DATE.test(value) || ISO_DATETIME.test(value));
        const clause = day ? undefined : opposite(node);
        if (!clause) {
            problems.push(
                day
                    ? coded(
                          specPath([...path, 'op']),
                          'exclude_day',
                          'To leave out one day, use "between" with that day as both dates.',
                      )
                    : coded(
                          specPath([...path, 'op']),
                          'exclude_op',
                          `An exclusion can’t use "${op}" here, because its opposite can’t be asked for.`,
                          { op },
                      ),
            );
            return null;
        }
        return [clause];
    }
    const key = 'all' in node ? 'all' : 'any';
    const members = ('all' in node ? node.all : node.any).map((m, i) => clausesOf(m, [...path, key, i], problems));
    if (members.some((m) => !m)) {
        return null;
    }
    // Not any of them: none holds. Not all of them: for every way to pick a clause of each, one picked holds.
    let clauses: Clause[] = key === 'any' ? (members as Clause[][]).flat() : [[]];
    for (const member of key === 'any' ? [] : (members as Clause[][])) {
        clauses = clauses.flatMap((picked) =>
            member.map((clause) => {
                const seen = new Set(picked.map((c) => JSON.stringify(c)));
                return [...picked, ...clause.filter((c) => !seen.has(JSON.stringify(c)))];
            }),
        );
        if (sizeOf(clauses) > QUERY_SPEC_LIMITS.filterConditions) {
            break;
        }
    }
    return clauses;
}
const sizeOf = (clauses: Clause[]) => clauses.reduce((n, c) => n + c.length, 0);

/** What a metric leaves out as the filter that keeps the rest, or why it can't be one. */
export function keptRows(exclude: MetricDefinition['exclude']): {
    filter?: { all: FilterNode[] };
    problems: SpecProblem[];
} {
    const problems: SpecProblem[] = [];
    const clauses = (exclude ?? []).flatMap((e, i) => clausesOf(e.when, ['exclude', i, 'when'], problems) ?? []);
    const max = QUERY_SPEC_LIMITS.filterConditions;
    if (sizeOf(clauses) > max) {
        problems.push(
            coded(
                '$.exclude',
                'exclude_too_long',
                `These exclusions need more than ${max} conditions: use fewer or simpler ones.`,
                {
                    max,
                },
            ),
        );
    }
    return {
        problems,
        ...(clauses.length && !problems.length
            ? { filter: { all: clauses.map((c) => (c.length === 1 ? c[0]! : { any: c })) } }
            : {}),
    };
}

/**
 * The query behind a flow, a distinct count or (without a date) a
 * balance's value now: the parts, and the figure under the metric's own
 * name. A block's own filter joins `filter.all`. The definition must have
 * passed `checkMetricDefinition`; a ratio has no query, its two parts do.
 */
export function metricQuery(def: MetricDefinition): Pick<QuerySpec, 'source' | 'time' | 'filter' | 'measures'> {
    const { source, time, measures, value } = def;
    const { filter, problems } = keptRows(def.exclude);
    if (!source || !measures || value === undefined || problems.length) {
        throw new Error(`The metric "${def.metric}" has no query: run checkMetricDefinition first.`);
    }
    return {
        source,
        ...(time ? { time } : {}),
        ...(filter ? { filter } : {}),
        measures: value === def.metric ? measures : [...measures, { name: def.metric, expr: value }],
    };
}

/**
 * The measures of `metricQuery(def)` whose arithmetic counts a sum or a
 * count over no rows as 0 (the compiler's `zeroFilled`): a day of sales
 * without refunds has net sales. A query over a metric is run with these;
 * without them such a day is blank, and the days don't add up to the total.
 */
export function zeroFilledMeasures(def: MetricDefinition): string[] {
    return def.value === undefined || def.value === def.metric ? [] : [def.metric];
}

/**
 * A ratio's figure from its two parts' figures, for one group or period:
 * empty when there is nothing to divide by. A flow or a distinct count
 * with no rows is 0, so a day of sales without refunds has a refund rate
 * of 0; a balance with no figure has no sample, so it stays unknown.
 */
export function ratioFigure(
    numerator: number | null,
    denominator: number | null,
    numeratorKind: Exclude<MetricKind, 'ratio'>,
): number | null {
    const top = numerator ?? (numeratorKind === 'balance' ? null : 0);
    return top === null || !denominator ? null : top / denominator;
}
