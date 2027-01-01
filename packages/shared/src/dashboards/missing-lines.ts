/**
 * Where a dashboard says that rows without an amount aren't counted. Blocks that leave out the same rows
 * of the same data say it once between them, after the first of them; any other block says its own. Which rows
 * those are is the server's word (`MissingAmounts.question`): as many of them say nothing.
 */
import type { SpecResult } from '../dataset-query/result.js';

import { tileFigure } from './blocks.js';
import type { DashboardBlock, ReadDefinition, UnsupportedBlock } from './definition.js';
import {
    inTable,
    lackingIn,
    lackOf,
    lackText,
    namedBy,
    sameRows,
    someLackText,
    type Lacking,
    type RecordedText,
} from './recorded-notes.js';

/** What of an answer says it. */
type Answer = Pick<SpecResult, 'columns' | 'rows' | 'totals' | 'totalsMissing'>;

/** By column, the amounts each part of its figure lacks: a ratio's second is what it divides by. */
export type LackingParts = Record<string, Partial<Record<0 | 1, string[]>>>;

/** One line, and what opens the rows it is of: a block that leaves them out, and its figures that do; none where they can't be listed. */
export interface MissingLine {
    text: RecordedText;
    block: string;
    parts: LackingParts;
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

type Found = Lacking & { block: string };

/** What opens the rows of these groups from one of their blocks. */
function partsIn(groups: ReadonlyArray<readonly Found[]>, block: string): LackingParts {
    const parts: LackingParts = {};
    for (const { column, part, question, rows } of groups.flatMap((same) =>
        namedBy(same.filter((o) => o.block === block)),
    )) {
        if (question) {
            const known = (parts[column] ??= {});
            known[part] = [...new Set([...(known[part] ?? []), ...rows.keys()])];
        }
    }
    return parts;
}

/** `groups`: each the figures that leave out the same rows. From three on, one line for them all. */
const linesOf = (groups: Found[][], block: string, named: boolean): MissingLine[] =>
    groups.length > 2
        ? [{ text: someLackText(inTable(groups.map(lackOf))), block, parts: partsIn(groups, block) }]
        : groups.map((same) => ({ text: lackText(lackOf(same), named), block, parts: partsIn([same], block) }));

/** `blocks`: those the page shows, in its order. */
export function missingLines(
    def: ReadDefinition,
    blocks: readonly string[],
    results: Readonly<Record<string, Answer | undefined>>,
): MissingLines {
    /** The blocks that show several figures: a line of one of those says which. */
    const several = new Set<string>();
    const found = blocks.flatMap((block): Found[] => {
        const result = results[block];
        const shown = result && shownIn(def.blocks[block]!, result);
        if (!shown) {
            return [];
        }
        if (shown.columns.size > 1) {
            several.add(block);
        }
        return lackingIn(result, shown.columns, shown.isShown).map((one) => ({ ...one, block }));
    });
    const groups = sameRows(found, ({ block }) => block);
    const lines: MissingLines = { own: {}, shared: {} };
    for (const name of blocks) {
        const first = groups.filter(([one]) => one!.block === name);
        const isOwn = (same: Found[]) => same.every(({ block }) => block === name);
        const own = first.filter(isOwn);
        const shared = first.filter((same) => !isOwn(same));
        if (own.length) {
            lines.own[name] = linesOf(own, name, several.has(name));
        }
        if (shared.length) {
            lines.shared[name] = linesOf(shared, name, true);
        }
    }
    return lines;
}
