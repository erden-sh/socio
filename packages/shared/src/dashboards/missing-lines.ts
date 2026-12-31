/**
 * Where a dashboard says that rows without an amount aren't counted. Blocks that leave out the same rows
 * of the same data say it once between them, after the first of them; any other block says its own.
 */
import type { SpecResult } from '../dataset-query/result.js';

import { tileFigure } from './blocks.js';
import type { DashboardBlock, ReadDefinition, UnsupportedBlock } from './definition.js';
import { rowsKey } from './range.js';
import { lackingIn, lackText, someLackText, type Lack, type RecordedText } from './recorded-notes.js';
import type { ParamValues } from './resolve.js';

/** What of an answer says it. */
type Answer = Pick<SpecResult, 'columns' | 'rows' | 'totals' | 'totalsMissing'>;

/** One line, and what opens the rows it is of: a block that leaves them out, and its columns that do. */
export interface MissingLine {
    text: RecordedText;
    block: string;
    columns: string[];
}

export interface MissingLines {
    /** By block: what it alone leaves out. */
    own: Record<string, MissingLine[]>;
    /** By the first block of several that leave out the same rows: said for them all. */
    shared: Record<string, MissingLine[]>;
}

/** What a block shows that rows may be missing from: its figures by column, but for those it compares with. */
function shownIn(block: DashboardBlock | UnsupportedBlock, result: Answer) {
    const compared = new Set(result.columns.flatMap(({ name, window }) => (window === undefined ? [] : [name])));
    const named = (all: ReadonlyArray<{ column: string; label: string }>) =>
        new Map(all.flatMap(({ column, label }) => (compared.has(column) ? [] : [[column, label] as const])));
    const inRows = (column: string) => result.rows.some(({ values }) => (values[column] ?? null) !== null);
    switch (block.type) {
        case 'tiles':
            return {
                columns: new Map(block.tiles.map(({ measure, label }) => [measure, label])),
                isShown: (column: string) => tileFigure(result, column) !== null,
            };
        case 'bar':
        case 'line':
            return { columns: named(block.series), isShown: inRows };
        case 'table':
            return {
                columns: named(block.columns),
                isShown: (column: string) => inRows(column) || (result.totals?.[column] ?? null) !== null,
            };
        default:
            return undefined;
    }
}

const linesOf = (lacks: readonly Lack[], block: string, named: boolean): MissingLine[] =>
    lacks.length > 2
        ? [{ text: someLackText(), block, columns: [...new Set(lacks.flatMap(({ of }) => [...of.keys()]))] }]
        : lacks.map((lack) => ({ text: lackText(lack, named), block, columns: [...lack.of.keys()] }));

/** `blocks`: those the page shows, in its order. */
export function missingLines(
    def: ReadDefinition,
    params: ParamValues,
    blocks: readonly string[],
    results: Readonly<Record<string, Answer | undefined>>,
): MissingLines {
    const found = blocks.flatMap((name) => {
        const block = def.blocks[name]!;
        const result = results[name];
        const shown = result && shownIn(block, result);
        if (!shown) {
            return [];
        }
        const same = rowsKey(def, name, params);
        return lackingIn(result, shown.columns, shown.isShown).map((lack) => ({
            name,
            lack,
            named: shown.columns.size > 1,
            key: JSON.stringify([lack.metric, [...lack.rows].sort(([a], [b]) => (a < b ? -1 : 1)), same ?? name]),
        }));
    });
    const groups = new Map<string, typeof found>();
    for (const one of found) {
        groups.set(one.key, [...(groups.get(one.key) ?? []), one]);
    }
    const lines: MissingLines = { own: {}, shared: {} };
    for (const name of blocks) {
        const mine = found.filter((one) => one.name === name);
        const alone = mine.filter(({ key }) => groups.get(key)!.length === 1);
        const first = mine.filter(({ key }) => groups.get(key)!.length > 1 && groups.get(key)![0]!.name === name);
        if (alone.length) {
            lines.own[name] = linesOf(
                alone.map(({ lack }) => lack),
                name,
                alone[0]!.named,
            );
        }
        if (first.length) {
            const together = first.map(({ key, lack }): Lack => {
                // Its own figure on any of them names it; else each figure it is a part of.
                const all = groups.get(key)!.map((one) => one.lack);
                const owns = all.filter(({ own }) => own);
                const of = new Map((owns.length ? owns.slice(0, 1) : all).flatMap((one) => [...one.of]));
                return { ...lack, of };
            });
            // The rows are opened from the first block, by what it shows.
            const at = new Map(first.map(({ lack }) => [lack.metric, [...lack.of.keys()]]));
            lines.shared[name] =
                together.length > 2
                    ? [{ text: someLackText(), block: name, columns: [...new Set([...at.values()].flat())] }]
                    : together.map((lack) => ({
                          text: lackText(lack, true),
                          block: name,
                          columns: at.get(lack.metric)!,
                      }));
        }
    }
    return lines;
}
