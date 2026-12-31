/**
 * The rows a person left open in a table, which are kept by their groups'
 * values (`tableRowKey`): they mean something only while the table has the
 * same rows.
 */
import type { DashboardDefinition } from '@socio/shared/dashboards/definition';
import { blockSource } from '@socio/shared/dashboards/resolve';
import { canonicalJson } from '@socio/shared/jcs';
import type { MetricDefinition } from '@socio/shared/metrics/definition';

/** By metric, the tables its version reads and their dates; its id for one that is gone. */
export type MetricReads = ReadonlyMap<string, string | ReadonlyArray<Pick<MetricDefinition, 'source' | 'time'>>>;

/** A dashboard as it is written, and what its metrics read. */
interface Written {
    definition: DashboardDefinition;
    reads: MetricReads;
}

/**
 * What a table's rows are of: the tables read, and by what they are grouped.
 * Other figures, dates, a time zone, an order, or another version of a metric
 * over the same table keep them: January 10 is still that row.
 */
function rowsOf({ definition: def, reads }: Written, name: string): string | undefined {
    const block = Object.hasOwn(def.blocks, name) ? def.blocks[name] : undefined;
    const query = blockSource(def, name)?.query as Record<string, unknown> | undefined;
    if (block?.type !== 'table' || !block.detail || !query) {
        return undefined;
    }
    const { source, metric, metrics, groupBy, bucket, time, segments } = query;
    const table = typeof source === 'string' && Object.hasOwn(def.sources, source) ? def.sources[source] : undefined;
    const named = [metric, metrics].flat().filter((one) => typeof one === 'string');
    const from = table
        ? [{ ...table, verified: null }]
        : named.flatMap((one): unknown[] => {
              const read = reads.get(one) ?? one;
              // Its dates make rows only in steps.
              return typeof read === 'string'
                  ? [read]
                  : read.map((is) => ({
                        source: { ...is.source, verified: null },
                        time: bucket ? (is.time ?? null) : null,
                    }));
          });
    const tables = [...new Set(from.map((one) => canonicalJson(one)))].sort();
    return canonicalJson([tables, ...[groupBy, bucket, time, segments].map((one) => one ?? null), block.label.column]);
}

/** The tables that don't have the rows they had, by what a dashboard was and is. */
export const otherRows = (was: Written, is: Written): string[] =>
    Object.keys(was.definition.blocks).filter((name) => {
        const before = rowsOf(was, name);
        return before !== undefined && before !== rowsOf(is, name);
    });
