import { createHash } from 'node:crypto';

import type { FilterNode, MeasureExpr } from '@socio/shared/dataset-query/spec';
import { canonicalJson, type MetricDefinition } from '@socio/shared/metrics/definition';

const unordered = (items: readonly unknown[]) => [...new Set(items.map(canonicalJson))].sort();

/** A filter with nothing left of the order it was written in: its groups' members, and the values of a list. */
function conditions(node: FilterNode): unknown {
    if ('field' in node) {
        // "between" runs from its first value to its second.
        return Array.isArray(node.value) && node.op !== 'between' ? { ...node, value: unordered(node.value) } : node;
    }
    const [op, members] = 'all' in node ? (['all', node.all] as const) : (['any', node.any] as const);
    const each = unordered(members.map(conditions));
    return each.length === 1 ? (JSON.parse(each[0]!) as unknown) : { [op]: each };
}

/**
 * What a metric counts, as a key: two metrics with one key always show one
 * figure. Names, wording, order and the basis are left out: one figure
 * under two kinds of money is the mistake a shared definition prevents.
 */
export function formulaKey(def: MetricDefinition): string {
    const verified = def.source?.verified;
    const measures = new Map(
        (def.measures ?? []).map(({ name, ...counted }) => [
            name,
            {
                ...counted,
                where: counted.where && conditions(counted.where),
                verified: counted.verified && conditions(counted.verified),
            },
        ]),
    );
    /** The value with each measure in place of its name. */
    const inline = (expr: MeasureExpr): unknown => {
        if (typeof expr !== 'object') {
            return typeof expr === 'string' ? measures.get(expr) : expr;
        }
        const [op, args] = Object.entries(expr)[0] as [string, MeasureExpr[]];
        const parts = args.map((arg) => canonicalJson(inline(arg)));
        return { [op]: op === 'add' || op === 'mul' ? parts.sort() : parts };
    };
    const counted =
        def.kind === 'ratio'
            ? { numerator: def.numerator, denominator: def.denominator }
            : {
                  source: { ...def.source, verified: verified && conditions(verified) },
                  time: def.time,
                  value: inline(def.value ?? 0),
                  exclude: unordered((def.exclude ?? []).map((e) => conditions(e.when))),
              };
    return createHash('sha256')
        .update(canonicalJson({ kind: def.kind, ...counted }))
        .digest('base64url');
}
