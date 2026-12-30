/**
 * A metric against its live table, as a reader: the columns exist, the
 * operators fit them, the amounts are declared and in one currency. The
 * query goes through the data space's own check, the one dashboards use;
 * each problem comes back with its place in the metric and a code by that
 * place, since the query check's own problems have none.
 */
import { DataError } from '@socio/foundation/dataspace/data-error';
import { coded, QUERY_SPEC_LIMITS, specPath, type QuerySpec, type SpecProblem } from '@socio/shared/dataset-query/spec';
import type { MetricDefinition } from '@socio/shared/metrics/definition';
import { metricQuery } from '@socio/shared/metrics/query';
import { checkMetricUnits, type MetricUnit } from '@socio/shared/metrics/units';

import type { DataReader, DataSpecsShape } from '../dataspace/contract.js';

/** The code of a live problem, by the metric's field it is in. */
const CODES: Record<string, string> = {
    source: 'source_unfit',
    time: 'time_unfit',
    measures: 'measure_unfit',
    value: 'value_unfit',
    exclude: 'exclude_unfit',
    dimensions: 'dimension_unfit',
};
const fieldOf = (path: string) => /^\$\.([a-z]+)/.exec(path)?.[1] ?? '';
/** The measure, exclusion or column at `path`, by the name its author gave it. */
function namedAt({ measures, exclude, dimensions }: MetricDefinition, path: string): string | undefined {
    const [, field, i] = /^\$\.(\w+)\[(\d+)\]/.exec(path) ?? [];
    return field === 'measures'
        ? measures?.[Number(i)]?.name
        : field === 'exclude'
          ? exclude?.[Number(i)]?.label
          : field === 'dimensions'
            ? dimensions?.[Number(i)]
            : undefined;
}
const placed = (def: MetricDefinition, problem: SpecProblem, path: string): SpecProblem => {
    const name = namedAt(def, path);
    return {
        ...problem,
        path,
        ...(problem.code
            ? {}
            : { code: CODES[fieldOf(path)] ?? 'query_unfit', ...(name === undefined ? {} : { params: { name } }) }),
    };
};

/** A flow's, balance's or distinct count's problems, and its unit when it has none. `def` passed `checkMetricDefinition`. */
export function liveProblems(
    specs: Pick<DataSpecsShape, 'validate' | 'declaredFields'>,
    reader: DataReader,
    def: MetricDefinition,
): { problems: SpecProblem[]; unit?: MetricUnit } {
    const query = metricQuery(def);
    const { source } = query;
    const found = (spec: QuerySpec) => specs.validate(reader, { spec }).problems;
    try {
        const problems: SpecProblem[] = [];
        let filter = false;
        for (const problem of found(query)) {
            const at = problem.path;
            // The figure is the measure `metricQuery` adds after the metric's own; its filter is what `exclude` leaves.
            const measure = Number(/^\$\.measures\[(\d+)\]/.exec(at)?.[1] ?? -1);
            if (measure >= (def.measures?.length ?? 0)) {
                problems.push(placed(def, problem, '$.value'));
            } else if (at.startsWith('$.filter')) {
                filter = true;
            } else {
                problems.push(placed(def, problem, at));
            }
        }
        // Each exclusion as it was written: turned around, a mistake moves, reads as another, or is gone.
        const excluded = (def.exclude ?? []).flatMap(({ when }, i) =>
            found({ source, filter: when })
                .filter((p) => p.path.startsWith('$.filter'))
                .map((p) => placed(def, p, specPath(['exclude', i, 'when']) + p.path.slice('$.filter'.length))),
        );
        problems.push(...excluded);
        if (filter && !excluded.length) {
            problems.push(coded('$.exclude', 'exclusions_unfit', 'These exclusions don’t fit the table together.'));
        }
        const dimensions = def.dimensions ?? [];
        let rows = 'metric_rows';
        while (dimensions.includes(rows)) {
            rows += '_';
        }
        const most = QUERY_SPEC_LIMITS.aggregateGroups;
        for (let from = 0; from < dimensions.length; from += most) {
            const groupBy = dimensions.slice(from, from + most).map((field) => ({ field }));
            for (const p of found({ source, groupBy, measures: [{ name: rows, op: 'count' }] })) {
                const group = /^\$\.groupBy\[(\d+)\]/.exec(p.path)?.[1];
                // Anything else is the source's, reported with the query.
                if (group !== undefined) {
                    problems.push(placed(def, p, specPath(['dimensions', from + Number(group)])));
                }
            }
        }
        const settings =
            source && 'dataset' in source ? specs.declaredFields(reader, source.dataset, source.table) : [];
        const units = checkMetricUnits(def, settings);
        // A field that isn't there has no unit to ask for, and the measure in another currency is named, not their sum.
        const wrong = new Set(problems.map((p) => p.path));
        const added = units.problems.filter((p) => !wrong.has(p.path) && !wrong.has('$.source.table'));
        const mixed = added.some((p) => p.code === 'currencies_mixed');
        const all = [...problems.filter((p) => !(mixed && p.path === '$.value')), ...added];
        return { problems: all, ...(units.ok && !all.length ? { unit: units.unit } : {}) };
    } catch (error) {
        if (error instanceof DataError && error.status === 404) {
            return {
                problems: [
                    coded(
                        '$.source',
                        'source_unreadable',
                        'You can’t read this dataset, so the metric can’t be checked.',
                    ),
                ],
            };
        }
        throw error;
    }
}
