/**
 * The rows behind an explained figure as the lines a panel shows: what each
 * brings to it, and whether they add up to it. Web and phone draw the same ones.
 */
import type { SpecCell } from '../dataset-query/result.js';
import { cellDay, cellInstant } from '../dataset-views/format.js';
import { dateTimeFormat } from '../locale.js';
import { exprMeasures } from '../metrics/definition.js';
import { addAmounts, type RowBehind } from '../metrics/rows-behind.js';
import type { AmountUnit } from '../metrics/units.js';

import { formatExact, formatMoment } from './blocks.js';
import { measureLabel, negated, terms, unitColumn } from './explain-lines.js';
import type { ExplainedField, ExplainedRead, ExplainedRow, ExplainedRows } from './explain.js';

export interface RowAmount {
    /** Which of the figure's measures it goes to, when that isn't plain. */
    label?: string;
    /** Exact, in `unit`; what is taken away is negative. Null when the row holds none. */
    value: string | null;
    unit: AmountUnit;
}

/** The first of a figure's dates that a row has, as its query takes them: text that is no date doesn't date it. */
export const datedBy = <Field extends Pick<ExplainedField, 'field' | 'kind'>>(
    dates: readonly Field[],
    values: Readonly<Record<string, SpecCell>>,
): Field | undefined =>
    dates.find(({ field, kind }) => (kind === 'date' ? cellDay : cellInstant)(values[field]) !== undefined);

/**
 * The day a row counts on, as text; none for a level's. A time counts on its day in the
 * dashboard's zone, and a day without one in a column of times as midnight UTC, as the query has it.
 */
export function rowDay({ values }: Pick<ExplainedRow, 'values'>, { dates, timeZone }: ExplainedRows) {
    const by = datedBy(dates, values);
    if (!by) {
        return undefined;
    }
    const value = values[by.field];
    return by.kind === 'date'
        ? formatMoment(cellDay(value)!)
        : dateTimeFormat({ dateStyle: 'medium', timeZone }).format(cellInstant(value)!);
}

type Made = Pick<ExplainedRead, 'arithmetic' | 'measures'>;

/** The measures of a figure that only adds and takes away, when rows can be added up in all of them. */
function added({ arithmetic, measures }: Made) {
    const sums = terms(arithmetic)?.map(({ name, sign }) => ({ sign, of: measures.find((one) => one.name === name) }));
    return sums?.every(({ of }) => of?.op === 'sum' || of?.op === 'count') ? sums : undefined;
}

const signed = (sums: NonNullable<ReturnType<typeof added>>, { brings }: Pick<RowBehind, 'brings'>) =>
    sums.flatMap(({ sign, of }) => {
        const amount = brings[of!.name];
        return typeof amount === 'string' ? [sign === 1 ? amount : negated(amount)] : [];
    });

/**
 * What a row brings to the figure: one amount where they are added up, else
 * one for each measure that takes it. None where rows are only counted.
 * `apart`: never added up, to say which of them it holds no amount for.
 */
export function rowAmounts(read: Made, row: Pick<RowBehind, 'brings'>, apart = false): RowAmount[] {
    const used = [...new Set(exprMeasures(read.arithmetic).map(({ name }) => name))].flatMap(
        (name) => read.measures.find((one) => one.name === name) ?? [],
    );
    const sums = added(read);
    // Also one measure named twice, which the row brings twice.
    if (!apart && sums && sums.length > 1) {
        const amounts = signed(sums, row);
        return [{ value: amounts.length ? addAmounts(amounts) : null, unit: used[0]!.unit }];
    }
    const amounts = used.filter(({ op }) => op !== 'count' && op !== 'count_distinct');
    return amounts.flatMap(({ name, unit }) => {
        const value = row.brings[name];
        return value === undefined
            ? []
            : [{ ...(amounts.length > 1 ? { label: measureLabel(name) } : {}), value, unit }];
    });
}

/**
 * Whether the listed rows add up to the figure, as both are written: only when
 * they are all of them. Not so for one that divides, multiplies or counts
 * different values, whose rows don't add up to it.
 */
export function addsUp(
    read: Made & Pick<ExplainedRead, 'value' | 'unit'>,
    { rows, truncated }: Pick<ExplainedRows, 'rows' | 'truncated'>,
): boolean {
    const sums = added(read);
    if (truncated || !rows.length || read.value === null || !sums) {
        return false;
    }
    const written = formatExact(addAmounts(rows.flatMap((row) => signed(sums, row))), unitColumn(read.unit));
    return written !== '' && written === formatExact(read.value, unitColumn(read.unit));
}
