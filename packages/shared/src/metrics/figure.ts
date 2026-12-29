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
 */
import type { EmptyReason, SpecCell } from '../dataset-query/result.js';
import { QUERY_SPEC_LIMITS, type BaseMeasure, type MeasureExpr, type QueryMeasure } from '../dataset-query/spec.js';

import { canonicalJson, exprMeasures, type MetricKind } from './definition.js';
import { ratioFigure } from './query.js';

/** A figure, or why it is empty; neither when that can't be told. */
export interface Figure {
    value: SpecCell;
    why?: EmptyReason;
}
type PartKind = Exclude<MetricKind, 'ratio'>;

/** How a metric's query says what its figure was worked out from. */
export interface CountedRows {
    /** For each measure the figure is worked out from by adding up amounts, the one that counts its rows (`rowCounts`). */
    rows: Readonly<Record<string, string>>;
    /** That one counts everything the query reads, not only what the measure adds up. */
    coarse?: true;
}

/** The figure in a row of a metric's own query; without the row, there was none to read, or it was among those cut. */
export function readFigure(
    metric: string,
    kind: PartKind,
    { rows, coarse }: CountedRows,
    row: Readonly<Record<string, SpecCell>> | undefined,
    truncated = false,
): Figure {
    if (!row && truncated) {
        return { value: null, why: 'cut_short' };
    }
    // The query's own arithmetic took such a sum for 0: it can't tell these rows from none.
    const unknown = Object.entries(rows).some(
        ([measure, count]) => (row?.[measure] ?? null) === null && Number(row?.[count] ?? 0) > 0,
    );
    if (unknown) {
        return { value: null, ...(coarse ? {} : { why: 'no_amounts' }) };
    }
    const value = row?.[metric] ?? null;
    return value === null ? { value, why: kind === 'balance' ? 'no_level' : 'no_rows' } : { value };
}

/** A ratio from its two parts; `kind`, the numerator's. */
export function dividedFigure(top: Figure, bottom: Figure, kind: PartKind): Figure {
    const unknown = [top, bottom].find(({ value, why }) => value === null && why !== 'no_rows');
    if (unknown) {
        return unknown;
    }
    // A whole number past 2^53 comes as its digits; a ratio needs no more than a double of it.
    const [over, under] = [top, bottom].map(({ value }) => (value === null ? null : Number(value)));
    const value = ratioFigure(over!, under!, kind);
    return value === null ? { value, why: over === null && under === null ? 'no_rows' : 'no_divisor' } : { value };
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

/**
 * Counts of the rows behind a figure's sums, since a sum over none is empty as
 * one over rows without amounts is. Where counting each sum's own rows would
 * take the query past its limits, one count of all it reads: with some, an
 * empty sum is then taken for unknown, never for 0. `rows`: the count of each.
 */
export function rowCounts(
    measures: readonly QueryMeasure[],
    value: MeasureExpr,
    taken: ReadonlySet<string>,
    filters: unknown,
): CountedRows & { counts: BaseMeasure[] } {
    const used = new Set(exprMeasures(value).map(({ name }) => name));
    const nameOf = (n: number) => {
        let name = `rows_${n}`;
        while (taken.has(name)) {
            name += '_';
        }
        return name;
    };
    const counts = new Map<string, BaseMeasure>();
    const rows: Record<string, string> = {};
    for (const m of measures) {
        if ('op' in m && used.has(m.name) && m.op !== 'count' && m.op !== 'count_distinct') {
            const of = { ...(m.where ? { where: m.where } : {}), ...(m.verified ? { verified: m.verified } : {}) };
            const key = canonicalJson(of);
            const count = counts.get(key) ?? { name: nameOf(counts.size + 1), op: 'count', ...of };
            counts.set(key, count);
            rows[m.name] = count.name;
        }
    }
    const each = [...counts.values()];
    const { conditions, values } = filterCost([measures, each, filters]);
    const fits =
        measures.length + each.length <= QUERY_SPEC_LIMITS.measures &&
        conditions <= QUERY_SPEC_LIMITS.specConditions &&
        values <= QUERY_SPEC_LIMITS.specValues;
    if (fits) {
        return { counts: each, rows };
    }
    const all = nameOf(1);
    return {
        counts: [{ name: all, op: 'count' }],
        rows: Object.fromEntries(Object.keys(rows).map((name) => [name, all])),
        coarse: true,
    };
}
