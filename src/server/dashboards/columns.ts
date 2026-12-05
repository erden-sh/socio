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
import type { DashboardDefinition } from '@socio/shared/dashboards/definition';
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
    const need = (runs: QueryAnswer[] | undefined, column: string | undefined, path: Array<string | number>) => {
        if (!runs || column === undefined) {
            return;
        }
        for (const answer of runs) {
            if (!answer.columns.has(column)) {
                problems.push({
                    path: specPath(path),
                    message: `The query doesn't answer a column "${column}"${when(answer, runs.length)}.${has(answer.columns)}`,
                });
                return;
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
            default:
                break;
        }
    }
    return problems;
}
