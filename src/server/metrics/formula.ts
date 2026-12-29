import { createHash } from 'node:crypto';

import type { MeasureExpr } from '@socio/shared/dataset-query/spec';
import { canonicalJson, type MetricDefinition } from '@socio/shared/metrics/definition';

/**
 * What a metric counts, as a key: two metrics with one key always show one
 * figure. Names, wording, order and the basis are left out: one figure
 * under two kinds of money is the mistake a shared definition prevents.
 */
export function formulaKey(def: MetricDefinition): string {
    const measures = new Map((def.measures ?? []).map(({ name, ...counted }) => [name, counted]));
    const sorted = (items: unknown[]) => [...new Set(items.map(canonicalJson))].sort();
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
                  source: def.source,
                  time: def.time,
                  value: inline(def.value ?? 0),
                  exclude: sorted((def.exclude ?? []).map((e) => e.when)),
              };
    return createHash('sha256')
        .update(canonicalJson({ kind: def.kind, ...counted }))
        .digest('base64url');
}
