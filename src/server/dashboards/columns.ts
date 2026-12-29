/**
 * A definition's column references checked against the answers its
 * queries give (CB-452): a chart's `x`, series and comparison, a
 * table's label and columns (and its detail's label), a tile's measure,
 * comparison and sparkline. Each must be in the answer for every value
 * the query's parameters can take, since a `$switch` on the time field
 * renames the time column. A chart without `x` reads its query's time
 * column, so its query must have a time bucket outside its comparison
 * windows.
 */
import {
    bindingRefs,
    parseBinding,
    type BlockCondition,
    type DashboardDefinition,
} from '@socio/shared/dashboards/definition';
import { metricQueries, queryMetrics, readsOf, type DashboardMetric } from '@socio/shared/dashboards/metric-refs';
import type { ParamValues } from '@socio/shared/dashboards/resolve';
import { specPath, type SpecProblem } from '@socio/shared/dataset-query/spec';
import { listFormat } from '@socio/shared/locale';

/** The server's messages are English (en-US's words; clients translate the codes). */
const english = listFormat({ type: 'conjunction' }, 'en-US');
const list = (items: string[]) => english.format(items);

/** One run of a block query: the parameter values, and the answer's columns. */
export interface QueryAnswer {
    values: ParamValues;
    columns: ReadonlySet<string>;
    /** The answer has a time column outside any comparison window: a chart's default x. */
    time: boolean;
}

/** Where a query's answers are kept: its place in the definition, dot-joined. */
const at = (...path: Array<string | number>) => path.join('.');

/** The parameter values a problem names, when the query has more than one run. */
function when(answer: QueryAnswer, runs: number) {
    const named = Object.entries(answer.values).filter(([, value]) => typeof value === 'string');
    return runs > 1 && named.length ? ` when ${list(named.map(([name, value]) => `${name} is "${value}"`))}` : '';
}

/** Up to eight of an answer's columns, for the message. */
function has(columns: ReadonlySet<string>) {
    const names = [...columns];
    return names.length
        ? ` It has ${list(names.slice(0, 8).map((n) => `"${n}"`))}${names.length > 8 ? ' and more' : ''}.`
        : '';
}

export function columnProblems(def: DashboardDefinition, answers: ReadonlyMap<string, QueryAnswer[]>): SpecProblem[] {
    const problems: SpecProblem[] = [];
    /** The answers a block's figures come from: its own query's, or the block it reads. */
    const answersOf = (name: string, seen = new Set<string>()): QueryAnswer[] | undefined => {
        const block = Object.hasOwn(def.blocks, name) ? def.blocks[name] : undefined;
        if (!block || !('query' in block) || seen.has(name)) {
            return undefined;
        }
        seen.add(name);
        return 'block' in block.query
            ? answersOf(block.query.block as string, seen)
            : answers.get(at('blocks', name, 'query'));
    };
    /** `lead` names the reference when the path alone doesn't (a binding in a Markdown, a condition's block). */
    const need = (
        runs: QueryAnswer[] | undefined,
        column: string | undefined,
        path: Array<string | number>,
        lead = '',
    ) => {
        if (!runs || column === undefined) {
            return;
        }
        for (const answer of runs) {
            if (!answer.columns.has(column)) {
                problems.push({
                    path: specPath(path),
                    message: `${lead}The query doesn't answer a column "${column}"${when(answer, runs.length)}.${has(answer.columns)}`,
                });
                return;
            }
        }
    };
    /** A condition's figures, `<block>.<column>`: each in that block's answer. */
    const condition = (path: Array<string | number>, cond: BlockCondition) => {
        const group = 'all' in cond ? 'all' : 'any' in cond ? 'any' : null;
        const leaves = 'all' in cond ? cond.all : 'any' in cond ? cond.any : [cond];
        leaves.forEach((leaf, i) => {
            if ('measure' in leaf) {
                const dot = leaf.measure.indexOf('.');
                const owner = leaf.measure.slice(0, dot);
                need(
                    answersOf(owner),
                    leaf.measure.slice(dot + 1),
                    [...path, ...(group ? [group, i] : []), 'measure'],
                    `"${owner}": `,
                );
            }
        });
    };
    /** A Markdown's `{{ tile.<block>.<column> }}`: each in that block's answer. */
    const bindings = (path: Array<string | number>, markdown: string | undefined) => {
        for (const ref of bindingRefs(markdown ?? '')) {
            const binding = parseBinding(ref);
            if (binding?.kind === 'tile') {
                need(answersOf(binding.block), binding.column, path, `"{{ ${ref} }}": `);
            }
        }
    };
    for (const [name, block] of Object.entries(def.blocks)) {
        const own = answersOf(name);
        const base = ['blocks', name];
        switch (block.type) {
            case 'bar':
            case 'line': {
                if (block.x === undefined) {
                    const untimed = own?.find((answer) => !answer.time);
                    if (untimed) {
                        problems.push({
                            path: specPath([...base, 'x']),
                            message: `Name the x column: the query has no time bucket outside its comparison windows${when(untimed, own!.length)}.`,
                        });
                    }
                } else {
                    need(own, block.x, [...base, 'x']);
                }
                block.series.forEach((s, i) => need(own, s.column, [...base, 'series', i, 'column']));
                need(own, block.comparison?.column, [...base, 'comparison', 'column']);
                break;
            }
            case 'table': {
                need(own, block.label.column, [...base, 'label', 'column']);
                block.columns.forEach((c, i) => {
                    need(own, c.column, [...base, 'columns', i, 'column']);
                    need(own, c.comparison, [...base, 'columns', i, 'comparison']);
                });
                if (block.detail?.label) {
                    need(answers.get(at('blocks', name, 'detail', 'query')), block.detail.label.column, [
                        ...base,
                        'detail',
                        'label',
                        'column',
                    ]);
                }
                break;
            }
            case 'tiles':
                block.tiles.forEach((tile, i) => {
                    need(own, tile.measure, [...base, 'tiles', i, 'measure']);
                    need(own, tile.comparison, [...base, 'tiles', i, 'comparison']);
                    if (tile.warnWhen) {
                        condition([...base, 'tiles', i, 'warnWhen'], tile.warnWhen);
                    }
                    if (tile.spark) {
                        need(answersOf(tile.spark.block), tile.spark.measure, [
                            ...base,
                            'tiles',
                            i,
                            'spark',
                            'measure',
                        ]);
                    }
                });
                break;
            case 'callout':
                if (block.visibleWhen) {
                    condition([...base, 'visibleWhen'], block.visibleWhen);
                }
                bindings([...base, 'markdown'], block.markdown);
                break;
            case 'text':
            case 'notes':
                bindings([...base, 'markdown'], block.markdown);
                break;
            default:
                break;
        }
    }
    return problems;
}

/** Each object in a value, itself included. */
function* objectsIn(value: unknown): Generator<Record<string, unknown>> {
    if (typeof value === 'object' && value !== null) {
        if (!Array.isArray(value)) {
            yield value as Record<string, unknown>;
        }
        for (const one of Object.values(value)) {
            yield* objectsIn(one);
        }
    }
}

/** The texts of a `field`: a name, several to try in turn, or one for each value of a switch. */
const fieldNames = (field: unknown): string[] =>
    typeof field === 'string'
        ? [field]
        : typeof field === 'object' && field !== null
          ? Object.entries(field).flatMap(([key, one]) => (key === '$switch' ? [] : fieldNames(one)))
          : [];

/** Whether what is written reads the column: as a `field`, and not as a sort's, which may name a measure. */
const reads = (written: unknown, column: string): boolean => {
    const { sort: _sort, ...rest } = (written ?? {}) as Record<string, unknown>;
    for (const { field } of objectsIn(rest)) {
        if (fieldNames(field).some((name) => name.toLowerCase() === column)) {
            return true;
        }
    }
    return false;
};

/** Whether a query answers its table's rows as they are, each column under its own name (the compiler's `aggregate`, not). */
const isRows = ({ measures, windows, time }: Record<string, unknown>) =>
    [measures, windows].every((list) => list === undefined || (Array.isArray(list) && !list.length)) &&
    !(time as { bucket?: unknown } | undefined)?.bucket;

/** Whether a block shows the column out of the rows of one of `tables`: `columnProblems` knows each place that names one. */
function showsColumn(
    def: DashboardDefinition,
    tables: ReadonlyMap<string, unknown>,
    column: string,
    first: string | undefined,
): boolean {
    let shown = false;
    const has = (name: string) => {
        shown ||= name.toLowerCase() === column;
        return true;
    };
    const rows: QueryAnswer[] = [{ values: {}, columns: { has } as ReadonlySet<string>, time: true }];
    const overRows = (query: unknown) => {
        const { source } = query as { source?: unknown };
        return typeof source === 'string' && tables.has(source) && isRows(query as Record<string, unknown>);
    };
    const answers = new Map<string, QueryAnswer[]>();
    for (const [name, block] of Object.entries(def.blocks)) {
        if ('query' in block && overRows(block.query)) {
            answers.set(at('blocks', name, 'query'), rows);
        }
        if (block.type === 'table' && block.detail && overRows(block.detail.query)) {
            answers.set(at('blocks', name, 'detail', 'query'), rows);
            // Its rows show in the table's own columns, and without a label of its own under their first one.
            if (!block.detail.label && first !== undefined) {
                has(first);
            }
            for (const { column: figure, comparison } of block.columns) {
                has(figure);
                if (comparison) {
                    has(comparison);
                }
            }
        }
    }
    if (answers.size) {
        columnProblems(def, answers);
    }
    return shown;
}

/**
 * Whether a stored definition reads a table's column: in a block's query or
 * its detail's (or the rows either shows), a check's, a source's own filter, or one of `metrics`, the
 * ones it names. `first`: the first column its rows answer.
 */
export function usesColumn(
    definition: unknown,
    metrics: readonly DashboardMetric[],
    { dataset, table, column, first }: { dataset: string; table: string; column: string; first?: string | undefined },
): boolean {
    const name = column.toLowerCase();
    const isTable = (source: unknown) => {
        const { dataset: from, table: of } = (source ?? {}) as { dataset?: unknown; table?: unknown };
        return from === dataset && of === table;
    };
    const { sources = {}, blocks, checks } = definition as Partial<Record<'sources' | 'blocks' | 'checks', object>>;
    const tables = new Map(Object.entries(sources).filter(([, source]) => isTable(source)));
    if ([...tables.values()].some((source) => reads(source, name))) {
        return true;
    }
    for (const query of objectsIn([blocks, checks])) {
        if (typeof query.source === 'string' && tables.has(query.source) && reads(query, name)) {
            return true;
        }
    }
    if (blocks && tables.size && showsColumn(definition as DashboardDefinition, tables, name, first)) {
        return true;
    }
    const over = metrics.filter((metric) => readsOf(metric).some((def) => isTable(def.source)));
    if (over.some((metric) => readsOf(metric).some((def) => isTable(def.source) && reads(def, name)))) {
        return true;
    }
    // Split or filtered by it.
    const named = new Set(over.map((metric) => metric.definition.metric));
    return metricQueries(blocks).some(
        ({ query }) =>
            queryMetrics(query).some((metric) => named.has(metric)) &&
            (query.groupBy?.some((field) => field.toLowerCase() === name) || reads(query, name)),
    );
}
