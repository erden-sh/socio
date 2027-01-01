/**
 * An answer over metrics for who doesn't have them: the figures, and what explains them on the page.
 * What a metric is made of isn't in it: its fields and measures, and what a ratio divides.
 */
import type { BlockAnswer } from '@socio/shared/dashboards/api';
import { METRIC_TIME_COLUMN } from '@socio/shared/dashboards/metric-refs';
import type { MissingFigures, SpecResult, SpecRow } from '@socio/shared/dataset-query/result';

export function withoutWorkings(answer: BlockAnswer): BlockAnswer {
    if (answer.status === 'error') {
        // What went wrong may name a field, or list what a metric can be split by. The code says enough.
        const { message: _, ...told } = answer;
        return told;
    }
    return answer.status === 'ok' ? { ...answer, result: figuresOf(answer.result) } : answer;
}

function figuresOf(result: SpecResult): SpecResult {
    const shown = new Set(
        result.columns.flatMap(({ role, measure }) => (role === 'measure' && measure ? [measure] : [])),
    );
    const names = new Map<string, string>();
    /** Another name for one that isn't told: the same each time, since what lacks amounts is counted by it. */
    const other = (kind: string, name: string) => {
        const key = JSON.stringify([kind, name]);
        names.set(key, names.get(key) ?? `${kind}_${names.size + 1}`);
        return names.get(key)!;
    };
    const quiet = (missing: MissingFigures): MissingFigures =>
        Object.fromEntries(
            Object.entries(missing).map(([column, lacks]) => [
                column,
                lacks.map(({ metric, measure, rows, question, table, part }) => ({
                    metric: shown.has(metric) ? metric : other('part', metric),
                    measure: other('amount', JSON.stringify([metric, measure])),
                    rows,
                    ...(question ? { question } : {}),
                    // Not what a metric is made of, but whose rows these are: a table they may read.
                    ...(table === undefined ? {} : { table }),
                    // Only where the name doesn't tell a ratio's two apart, as with two versions of one metric:
                    // else one's count would stand for both.
                    ...(part !== undefined && lacks.some((one) => one.metric === metric && one.part !== part)
                        ? { part }
                        : {}),
                })),
            ]),
        );
    const row = (one: SpecRow): SpecRow => (one.missing ? { ...one, missing: quiet(one.missing) } : one);
    const { totalsMissing, subtotals } = result;
    return {
        ...result,
        // The date it is counted by, called as in the definition clients draw.
        columns: result.columns.map((column) =>
            column.role === 'time' && column.field ? { ...column, field: METRIC_TIME_COLUMN } : column,
        ),
        rows: result.rows.map(row),
        ...(totalsMissing ? { totalsMissing: quiet(totalsMissing) } : {}),
        ...(subtotals
            ? { subtotals: Object.fromEntries(Object.entries(subtotals).map(([by, rows]) => [by, rows.map(row)])) }
            : {}),
    };
}
