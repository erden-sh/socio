/**
 * What a figure is when its rows give none. The one place for these rules: a
 * dashboard, a definition tried and a figure an agent asks for all use them, so
 * the same metric over the same dates is the same everywhere.
 *
 * - Over rows that hold no amount, what they add up to isn't known. It is no 0,
 *   on its own, as a part of a ratio, or as one of the sums a metric adds up:
 *   charges less a refund of an amount nobody entered aren't known either.
 * - Over no rows there is nothing to add up. As a part, that is 0: a day of sales
 *   without refunds has a refund rate of 0 (`ratioFigure`), and its net sales are
 *   its charges (`zeroFilledMeasures`).
 * - A level no row says isn't known either.
 *
 * Where only some rows hold no amount, a figure is what the others add up to,
 * and says how many it lacks (`missing`).
 */
import type { EmptyReason, MissingAmounts, SpecCell } from '../dataset-query/result.js';
import {
    QUERY_SPEC_LIMITS,
    type BaseMeasure,
    type FigureMeasures,
    type MeasureExpr,
    type QueryMeasure,
} from '../dataset-query/spec.js';

import { canonicalJson, exprMeasures, type MetricDefinition, type MetricKind } from './definition.js';
import { ratioFigure, zeroFilledMeasures } from './query.js';

/** A figure, or why it is empty; neither when that can't be told. */
export interface Figure {
    value: SpecCell;
    why?: EmptyReason;
    /** The amounts it lacks, by the measure that would add them up; none named where they weren't counted (`amountsUnchecked`). */
    missing?: MissingAmounts[];
    /** Empty since it is of several groups whose figures can't be added up, whatever they are (`SpecRow.cannotAdd`). */
    cannotAdd?: true;
}
type PartKind = Exclude<MetricKind, 'ratio'>;

/** How a metric's query says what its figure was worked out from. */
export interface CountedRows {
    /** For each measure the figure is worked out from by adding up amounts, the one that counts its rows (`rowCounts`). */
    rows: Readonly<Record<string, string>>;
    /** That one counts everything the query reads, not only what the measure adds up. */
    coarse?: true;
    /** For each of the same measures, the one that counts its rows with an amount; absent when the query has no room for them. */
    amounts?: Readonly<Record<string, string>>;
}

/** Whether a measure works with amounts, which a row may lack; one that counts takes a row without a value for nothing missing. */
export const takesAmounts = ({ op }: Pick<BaseMeasure, 'op'>) => op !== 'count' && op !== 'count_distinct';

/** What the runner is told of the measures of a metric's query. */
export const figureMeasures = (def: MetricDefinition, { rows, amounts }: CountedRows): FigureMeasures => ({
    zeroFilled: zeroFilledMeasures(def),
    rows,
    ...(amounts ? { amounts: Object.values(amounts) } : {}),
});

/** Whether a figure may lack amounts that nobody counted. */
export const amountsUnchecked = ({ rows, amounts }: CountedRows) => !amounts && Object.keys(rows).length > 0;

/** The figure in a row of a metric's own query; without the row, there was none to read, or it was among those cut. */
export function readFigure(
    metric: string,
    kind: PartKind,
    { rows, coarse, amounts }: CountedRows,
    row: Readonly<Record<string, SpecCell>> | undefined,
    truncated = false,
): Figure {
    if (!row && truncated) {
        return { value: null, why: 'cut_short' };
    }
    const count = (name: string | undefined) => Number((name === undefined ? null : row?.[name]) ?? 0);
    const lacks = Object.entries(amounts ?? {}).flatMap(([measure, name]) => {
        const without = count(rows[measure]) - count(name);
        return without > 0 ? [{ metric, measure, rows: without }] : [];
    });
    const missing = lacks.length ? { missing: lacks } : {};
    // The query's own arithmetic took such a sum for 0: it can't tell these rows from none.
    const unknown = Object.entries(rows).some(
        ([measure, name]) => (row?.[measure] ?? null) === null && count(name) > 0,
    );
    if (unknown) {
        return { value: null, ...(coarse ? {} : { why: 'no_amounts' }), ...missing };
    }
    const value = row?.[metric] ?? null;
    return value === null ? { value, why: kind === 'balance' ? 'no_level' : 'no_rows' } : { value, ...missing };
}

/** A ratio from its two parts; `kind`, the numerator's. */
export function dividedFigure(top: Figure, bottom: Figure, kind: PartKind): Figure {
    const lacks = [...(top.missing ?? []), ...(bottom.missing ?? [])];
    const missing = lacks.length ? { missing: lacks } : {};
    const none = bottom.value === null ? bottom.why === 'no_rows' : Number(bottom.value) === 0;
    if (top.cannotAdd && none) {
        // Whatever it is, there is nothing to divide it by.
        return { value: null, why: 'no_divisor', ...missing };
    }
    const unknowns = [top, bottom].filter(({ value, why }) => value === null && why !== 'no_rows');
    // One that lacks amounts or a record has no figure either way: that comes before one that can't be added up.
    const unknown = unknowns.find(({ why }) => why) ?? unknowns[0];
    if (unknown) {
        return { ...unknown, ...missing };
    }
    // A whole number past 2^53 comes as its digits; a ratio needs no more than a double of it.
    const [over, under] = [top, bottom].map(({ value }) => (value === null ? null : Number(value)));
    const value = ratioFigure(over!, under!, kind);
    const why = over === null && under === null ? 'no_rows' : 'no_divisor';
    return { value, ...(value === null ? { why } : {}), ...missing };
}

/** The conditions and values of every filter in `parts`, as a query's limits count them. */
function filterCost(parts: unknown): { conditions: number; values: number } {
    let [conditions, values] = [0, 0];
    const walk = (node: unknown) => {
        if (!node || typeof node !== 'object') {
            return;
        }
        if ('field' in node && 'op' in node && !('name' in node)) {
            const value = 'value' in node ? node.value : undefined;
            conditions += 1;
            // A parameter holds two dates at most.
            values += Array.isArray(value) ? 2 * value.length : 2;
        } else {
            Object.values(node).forEach(walk);
        }
    };
    walk(parts);
    return { conditions, values };
}

/** Whether a query with these measures and filters stays within its limits. */
export function fitsQuery(measures: readonly QueryMeasure[], filters: unknown): boolean {
    const { conditions, values } = filterCost([measures, filters]);
    return (
        measures.length <= QUERY_SPEC_LIMITS.measures &&
        conditions <= QUERY_SPEC_LIMITS.specConditions &&
        values <= QUERY_SPEC_LIMITS.specValues
    );
}

/**
 * Counts of the rows behind a figure's sums, since a sum over none is empty as
 * one over rows without amounts is. Where counting each sum's own rows would
 * take the query past its limits, one count of all it reads: with some, an
 * empty sum is then taken for unknown, never for 0. `rows`: the count of each.
 * `amounts`: a second count each, of the rows a sum reads an amount in (`FigureMeasures.amounts`), if there is room for those too.
 */
export function rowCounts(
    measures: readonly QueryMeasure[],
    value: MeasureExpr,
    taken: ReadonlySet<string>,
    filters: unknown,
): CountedRows & { counts: BaseMeasure[] } {
    const used = new Set(exprMeasures(value).map(({ name }) => name));
    const nameOf = (n: number, of = 'rows') => {
        let name = `${of}_${n}`;
        while (taken.has(name)) {
            name += '_';
        }
        return name;
    };
    const counts = new Map<string, BaseMeasure>();
    const rows: Record<string, string> = {};
    const filled = new Map<string, BaseMeasure>();
    const amounts: Record<string, string> = {};
    for (const m of measures) {
        if ('op' in m && used.has(m.name) && takesAmounts(m)) {
            const of = { ...(m.where ? { where: m.where } : {}), ...(m.verified ? { verified: m.verified } : {}) };
            const key = canonicalJson(of);
            const count = counts.get(key) ?? { name: nameOf(counts.size + 1), op: 'count', ...of };
            counts.set(key, count);
            rows[m.name] = count.name;
            const held = { ...of, field: m.field! };
            const amount = filled.get(canonicalJson(held)) ?? {
                name: nameOf(filled.size + 1, 'amounts'),
                op: 'count',
                ...held,
            };
            filled.set(canonicalJson(held), amount);
            amounts[m.name] = amount.name;
        }
    }
    const fits = (more: readonly BaseMeasure[]) => fitsQuery([...measures, ...more], filters);
    const each = [...counts.values()];
    const both = [...each, ...filled.values()];
    if (fits(both)) {
        return { counts: both, rows, amounts };
    }
    if (fits(each)) {
        return { counts: each, rows };
    }
    const all = nameOf(1);
    return {
        counts: [{ name: all, op: 'count' }],
        rows: Object.fromEntries(Object.keys(rows).map((name) => [name, all])),
        coarse: true,
    };
}
