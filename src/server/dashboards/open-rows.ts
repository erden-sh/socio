/**
 * The rows a person left open in a table, which are kept by their groups'
 * values (`tableRowKey`): they mean something only while the table has the
 * same rows.
 */
import type { DashboardDefinition } from '@socio/shared/dashboards/definition';
import { blockSource } from '@socio/shared/dashboards/resolve';
import { canonicalJson } from '@socio/shared/jcs';

/** What a table's rows are of: what is read, and by what it is grouped. Other figures, dates or an order keep them. */
function rowsOf(def: DashboardDefinition, name: string): string | undefined {
    const block = Object.hasOwn(def.blocks, name) ? def.blocks[name] : undefined;
    const query = blockSource(def, name)?.query as Record<string, unknown> | undefined;
    if (block?.type !== 'table' || !block.detail || !query) {
        return undefined;
    }
    const { source, metric, metrics, groupBy, bucket, time, segments } = query;
    const table = typeof source === 'string' && Object.hasOwn(def.sources, source) ? def.sources[source] : undefined;
    const from = table ? { ...table, verified: null } : null;
    const asked = [metric, metrics, groupBy, bucket, time, segments].map((one) => one ?? null);
    return canonicalJson([from, ...asked, block.label.column]);
}

/** The tables that don't have the rows they had, by what a dashboard was and is, as they are written. */
export const otherRows = (was: DashboardDefinition, is: DashboardDefinition): string[] =>
    Object.keys(was.blocks).filter((name) => {
        const before = rowsOf(was, name);
        return before !== undefined && before !== rowsOf(is, name);
    });
