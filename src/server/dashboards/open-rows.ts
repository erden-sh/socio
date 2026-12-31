/**
 * The rows a person left open in a table, which are kept by their groups'
 * values (`tableRowKey`): they mean something only while the table has the
 * same rows.
 */
import type { DashboardDefinition } from '@socio/shared/dashboards/definition';
import { blockSource } from '@socio/shared/dashboards/resolve';
import { canonicalJson } from '@socio/shared/jcs';
import type { MetricDefinition } from '@socio/shared/metrics/definition';

/** A table that is read, and the column of its dates. */
type Read = Pick<MetricDefinition, 'source' | 'time'>;

/** By metric, the tables its version reads and their dates; its id for one that is gone. */
export type MetricReads = ReadonlyMap<string, string | readonly Read[]>;

/** A dashboard as it is written, and what its metrics read. */
interface Written {
    definition: DashboardDefinition;
    reads: MetricReads;
}

/**
 * What a table's rows are of: the tables read, and by what they are grouped.
 * Other figures, dates, a time zone, an order, or another version of a metric
 * over the same table keep them: January 10 is still that row. A query of a
 * table and one of metrics are told apart only by where that is written.
 */
function rowsOf({ definition: def, reads }: Written, name: string): string | undefined {
    const block = Object.hasOwn(def.blocks, name) ? def.blocks[name] : undefined;
    const query = blockSource(def, name)?.query as Record<string, unknown> | undefined;
    if (block?.type !== 'table' || !block.detail || !query) {
        return undefined;
    }
    const { source, groupBy, segments } = query;
    // A switch between dates is one of its own.
    const time = query.time as { field?: unknown; bucket?: unknown } | undefined;
    const switched = time && !Object.hasOwn(time, 'field') ? time : undefined;
    const steps = query.bucket ?? time?.bucket ?? switched;
    const plain = typeof source === 'string' && Object.hasOwn(def.sources, source) ? def.sources[source] : undefined;
    const tables = (
        plain
            ? [{ source: plain, time }]
            : [query.metric, query.metrics].flat().flatMap((metric): Array<string | Read> => {
                  const read = typeof metric === 'string' ? (reads.get(metric) ?? metric) : [];
                  return typeof read === 'string' ? [read] : [...read];
              })
    ).map((read) =>
        typeof read === 'string'
            ? read
            : canonicalJson({
                  // Which rows are verified changes figures, and so do its dates, but in steps, which are rows.
                  source: { ...read.source, verified: null },
                  dates: (steps !== undefined && (read.time as { field?: unknown } | undefined)?.field) || null,
              }),
    );
    // A metric is split by a field's name.
    const groups = Array.isArray(groupBy)
        ? groupBy.map((group: unknown) => (typeof group === 'string' ? { field: group } : group))
        : (groupBy ?? null);
    return canonicalJson([[...new Set(tables)].sort(), groups, steps ?? null, segments ?? null, block.label.column]);
}

/** The tables that don't have the rows they had, by what a dashboard was and is. */
export const otherRows = (was: Written, is: Written): string[] =>
    Object.keys(was.definition.blocks).filter((name) => {
        const before = rowsOf(was, name);
        return before !== undefined && before !== rowsOf(is, name);
    });
