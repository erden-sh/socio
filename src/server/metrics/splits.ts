/** Which fields a level is sampled by, and what their choices are, as a reader finds the table now. */
import type { SpecCell } from '@socio/shared/dataset-query/result';
import type { MetricDefinition } from '@socio/shared/metrics/definition';
import { sampleSplits } from '@socio/shared/metrics/samples';

import type { DataReader, DataSpecsShape } from '../dataspace/contract.js';

/** Where a definition that isn't a ratio reads. */
const tableOf = ({ source }: MetricDefinition) => source as { dataset: string; table: string };

/** Each of a level's dimensions, with what it holds, and why it isn't sampled when it isn't. */
export function splitsOf(specs: Pick<DataSpecsShape, 'fieldKinds'>, reader: DataReader, definition: MetricDefinition) {
    const { dataset, table } = tableOf(definition);
    const kinds = specs.fieldKinds(reader, dataset, table);
    return sampleSplits(definition.dimensions ?? [], (field) => kinds.get(field)).map((split) => ({
        ...split,
        kind: kinds.get(split.field) ?? ('text' as const),
    }));
}

/** What tells whether a value is one of the choices the split's field has now, a yes or no, or empty. A column may hold anything else. */
export function choicesOf(
    specs: Pick<DataSpecsShape, 'declaredFields'>,
    reader: DataReader,
    definition: MetricDefinition,
    split: string,
) {
    const { dataset, table } = tableOf(definition);
    const field = specs
        .declaredFields(reader, dataset, table)
        .find(({ column, kind }) => column === split && kind === 'select');
    const choices = new Set(field?.settings?.options?.map(({ id }) => id));
    return (value: SpecCell) => value === null || typeof value === 'boolean' || choices.has(String(value));
}
