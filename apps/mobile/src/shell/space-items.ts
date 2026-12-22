import { compareText } from '@socio/shared/locale';
import type { PageSummary } from '@socio/shared/pages/page-library';
import type { SpaceDatasetItem } from '@socio/shared/spaces/space-items';
import type { Space } from '@socio/shared/types';

import { datasets, type Line, type Say, spaces as line, type Words } from '../i18n/words';
import type { ShellWorkspace } from '../sync/shell';
import type { DatasetPlaceFound, HeldItem } from '../sync/space-items';
import { DATASETS_IN_SPACES } from '../sync/space-items';

import { pageTree, type TreeRow } from './space-library';

// Datasets in Spaces (CB-469, CB-451), the view models: a Space's
// tree with its datasets among its pages (a dataset may sit under a page, never
// a page under a dataset), the Private group at the top of the Spaces, who sees
// the placing controls (the Space's editors: `Space.access`, as the web's
// library reads it; the server checks every placement again), the Move sheet's
// choices, and a dataset's own screen (its tables). All of it only with the
// workspace's `datasets-in-spaces` flag, read as the app reads its other flags
// (`workspace.flags.on`). The rows on the Spaces list and a Space, and the Move sheet, say keys of
// `app.spaces` (words.ts); a refused placement and the dataset's screen say `app.datasets`' (`move.refused.*`,
// `screen.*`), with a Space's lines where they are the same. No React Native, so tests/shell runs it
// under Node.

/** Whether the person has datasets in Spaces: the web's flag, as the server evaluated it for them. */
export const datasetsInSpaces = (workspace: Pick<ShellWorkspace, 'flags'> | null): boolean =>
    workspace?.flags?.on.includes(DATASETS_IN_SPACES) === true;

/** Whether the person may place datasets in the Space, or move them within it: its editors only. */
export const canPlaceIn = (space: Pick<Space, 'access'> | undefined): boolean => space?.access === 'editor';

/** The Private group on the Spaces list (and where a dataset's screen says it is): its title, and its row and line with nothing in it. */
export const PRIVATE_TITLE = line('private.title');
export const PRIVATE_EMPTY = line('private.empty');
export const PRIVATE_EMPTY_LINE = line('private.empty-line');
export const NOT_SUPPORTED = line('items.not-supported');
/** A dataset whose title is blank. */
export const UNTITLED_DATASET_LINE = line('items.untitled-dataset');
/** A dataset row's hint. */
export const OPENS_DATASET = line('items.opens');

const isDataset = (item: HeldItem): item is SpaceDatasetItem => item.kind === 'dataset';

const byPosition = (a: HeldItem, b: HeldItem) =>
    a.position < b.position ? -1 : a.position > b.position ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

/** "3 tables", or a one-table dataset's rows ("120 rows"), as a Space's rows and a dataset's screen say it. */
export function tablesWords(item: Pick<SpaceDatasetItem, 'tables'>): Words {
    const tables = item.tables ?? [];
    const rows = tables.length === 1 ? tables[0]?.rows : null;
    return rows === null || rows === undefined
        ? line('items.tables', { count: tables.length })
        : line('items.rows', { count: rows });
}

/** One item that isn't a page: a dataset, or a kind a later server added. */
export interface ItemRow {
    readonly id: string;
    readonly kind: 'dataset' | 'unknown';
    /** Its title, else "Untitled dataset" (or "Untitled" for a kind this version doesn't know). */
    readonly title: Line;
    /** "3 tables" for a dataset; "Not supported in this version" for an unknown kind. */
    readonly subtitle: Words;
    /** A socio's scratch dataset, or a plugin's: who it is ("Written by Events"). */
    readonly badge: Line | null;
    /** Only a dataset opens. */
    readonly opens: boolean;
    /** What a screen reader says for it, its parts joined by ", ". */
    readonly label: readonly Line[];
}

export function itemRow(item: HeldItem): ItemRow {
    const title: Line = item.title.trim() || (isDataset(item) ? UNTITLED_DATASET_LINE : line('items.untitled'));
    if (!isDataset(item)) {
        return {
            id: item.id,
            kind: 'unknown',
            title,
            subtitle: NOT_SUPPORTED,
            badge: null,
            opens: false,
            label: [title, NOT_SUPPORTED],
        };
    }
    const subtitle = tablesWords(item);
    const badge: Line | null =
        item.plugin !== undefined
            ? line('items.written-by', { name: item.plugin.name })
            : item.socio !== undefined
              ? (item.socio.name ?? line('items.socio'))
              : null;
    return {
        id: item.id,
        kind: 'dataset',
        title,
        subtitle,
        badge,
        opens: true,
        label: [line('items.dataset'), title, subtitle, badge].filter((part) => part !== null),
    };
}

/** A row of a Space's tree: a page (the library's own row), or an item beside the pages. */
export type LibraryTreeRow =
    | { readonly kind: 'page'; readonly row: TreeRow }
    | { readonly kind: 'item'; readonly depth: number; readonly item: ItemRow };

/**
 * The Space's tree with its items (CB-469): the pages as the library's tree draws them (by title),
 * each page's datasets after its subpages, in their stored order, and the root's after the root's
 * pages. A page with only datasets under it gets a toggle too. An item whose parent page the phone
 * doesn't hold sits at the root, so nothing is dropped.
 */
export function libraryTree(
    pages: readonly PageSummary[],
    items: readonly HeldItem[],
    spaceId: string,
    expanded: ReadonlySet<string>,
    say: Say,
    conflicted?: ReadonlySet<string>,
): LibraryTreeRow[] {
    const own = pages.filter((page) => page.spaceId === spaceId);
    const pageIds = new Set(own.map((page) => page.id));
    const under = new Map<string | null, HeldItem[]>();
    for (const item of items) {
        if (item.kind === 'page') {
            continue;
        }
        const parent = item.parentId !== null && pageIds.has(item.parentId) ? item.parentId : null;
        under.set(parent, [...(under.get(parent) ?? []), item]);
    }
    for (const list of under.values()) {
        list.sort(byPosition);
    }
    // A page whose only children are datasets expands like one with subpages.
    const rows = walk(pageTree(own, spaceId, expanded, say, conflicted), under, expanded);
    for (const item of under.get(null) ?? []) {
        rows.push({ kind: 'item', depth: 0, item: itemRow(item) });
    }
    return rows;
}

/** The page rows (in tree order) with each page's datasets after its subpages, its toggle counting both. */
function walk(
    rows: readonly TreeRow[],
    under: ReadonlyMap<string | null, HeldItem[]>,
    expanded: ReadonlySet<string>,
): LibraryTreeRow[] {
    const out: LibraryTreeRow[] = [];
    for (let index = 0; index < rows.length; index++) {
        const row = rows[index]!;
        const extra = under.get(row.id) ?? [];
        const children = row.children + extra.length;
        const open = children > 0 && expanded.has(row.id);
        const label =
            row.children === 0 && extra.length > 0
                ? [...row.label, line('library.items', { count: children })]
                : row.label;
        out.push({ kind: 'page', row: { ...row, children, expanded: open, label } });
        // Its subpages (with theirs) follow it in `rows`: walked here, then its own datasets.
        let end = index + 1;
        while (end < rows.length && rows[end]!.depth > row.depth) {
            end++;
        }
        if (open) {
            out.push(...walk(rows.slice(index + 1, end), under, expanded));
            out.push(
                ...extra.map((item): LibraryTreeRow => ({ kind: 'item', depth: row.depth + 1, item: itemRow(item) })),
            );
        }
        index = end - 1;
    }
    return out;
}

/** The Space's items beside its pages, in their stored order: the Recent view's "Datasets" section. */
export const spaceItemRows = (items: readonly HeldItem[]): ItemRow[] =>
    items
        .filter((item) => item.kind !== 'page')
        .sort(byPosition)
        .map(itemRow);

/** "2 datasets". */
export const datasetCount = (n: number): Words => line('library.datasets', { count: n });

/** The Private group's rows: the person's datasets in no Space, oldest first (the server's order). */
export const privateRows = (items: readonly HeldItem[]): ItemRow[] => spaceItemRows(items);

// ----- Move (who may place) -----

/** A place in the Move sheet's first list: a Space the person edits, or Private (out of every Space). */
export interface MoveSpaceChoice {
    /** '' is Private. */
    readonly id: string;
    /** A Space's name, as it is, or Private's line. */
    readonly label: Line;
}

/**
 * Where a dataset may go: the Spaces the person edits (the server refuses the others), by name,
 * and, for one in a Space, Private, which takes it out (its owner's right; the server checks).
 */
export function moveSpaceChoices(spaces: readonly Space[], from: string | null): MoveSpaceChoice[] {
    const editable = spaces
        .filter((space) => canPlaceIn(space))
        .sort((a, b) => compareText(a.name, b.name) || (a.id < b.id ? -1 : 1))
        .map((space) => ({ id: space.id, label: space.name }));
    return from === null ? editable : [...editable, { id: '', label: line('move.private') }];
}

/** The Move sheet's line over its lists. */
export const moveDatasetLine = (from: string | null): Words =>
    from === null ? line('move.line-private') : line('move.line-space');

/** The Move sheet's line when the person edits no Space. */
export const MOVE_NOWHERE = line('move.nowhere');
/** The row's menu item, the sheet's button, and the alert's title when the server refused. */
export const MOVE_DATASET = line('move.action');
export const MOVE_BUTTON = line('move.button');
export const MOVE_FAILED = line('move.failed');

/** The Move sheet's title: the dataset's title (said already), else "Untitled dataset". */
export const moveDatasetTitle = (title: string): Words =>
    line('move.title', { title: title.trim() || UNTITLED_DATASET_LINE });

/** The codes a placement's refusal carries (the server's `DataError`s), each with its words. */
const PLACE_REFUSALS: Readonly<Record<string, Words>> = {
    'dataspace.space_place_refused': datasets('move.refused.editors'),
    'dataspace.space_not_found': datasets('move.refused.space'),
    'dataspace.page_not_in_space': datasets('move.refused.page'),
    'dataspace.dataset_not_found': datasets('move.refused.dataset'),
};

/**
 * Why a placement was refused, under the alert's title: by its code, never the server's text. A 403
 * with no code is the editors' rule (an older server), any other 404 says it is gone, and no answer
 * says so; any other refusal has only the title.
 */
export function moveRefusalLine(refused: {
    readonly status: number | null;
    readonly code: string | null;
}): Words | null {
    if (refused.code !== null && Object.hasOwn(PLACE_REFUSALS, refused.code)) {
        return PLACE_REFUSALS[refused.code]!;
    }
    switch (refused.status) {
        case null:
            return datasets('move.refused.offline');
        case 403:
            return refused.code === null ? PLACE_REFUSALS['dataspace.space_place_refused']! : null;
        case 404:
            return datasets('move.refused.gone');
        default:
            return null;
    }
}

// ----- The dataset's screen -----

export interface DatasetTableRow {
    readonly name: string;
    /** Its title, else its name: data. */
    readonly title: string;
    /** "120 rows", "Analytical", or null when the count is unknown. */
    readonly line: Words | null;
    readonly analytical: boolean;
    /** What a screen reader says for it, its parts joined by ", ". */
    readonly accessibilityLabel: readonly Line[];
}

export interface DatasetScreenView {
    readonly title: Line;
    /** The first line under the bar: where it lives and who writes it. */
    readonly intro: Words;
    readonly tables: readonly DatasetTableRow[];
    /** "Written by Events: read-only to people while it writes it." */
    readonly note: Words | null;
}

export const DATASET_MISSING = datasets('screen.missing');
export const DATASET_MISSING_LINE = datasets('screen.missing-line');
/** A table's hint: it opens on its last view. */
export const OPENS_TABLE = datasets('screen.opens-table');
/** A view's hint. */
export const OPENS_VIEW = datasets('screen.opens-view');

/** A table's line: "120 rows", "120 rows · Analytical", "Analytical", or null. */
function tableLine(table: { readonly rows: number | null; readonly analytical: boolean }): Words | null {
    if (table.rows === null) {
        return table.analytical ? datasets('screen.analytical') : null;
    }
    const rows = line('items.rows', { count: table.rows });
    return table.analytical ? datasets('screen.analytical-rows', { rows }) : rows;
}

/** Where a dataset is when the phone doesn't list its Space (its owner, who no longer reads that Space). */
export const IN_HIDDEN_SPACE = datasets('screen.in-hidden-space');

/**
 * A dataset's screen (its tables, then each table's views), from the item the phone holds: in the
 * Private group (null), in Space `spaceName`, or in a Space the phone doesn't list (`hidden`).
 */
export function datasetScreen(item: SpaceDatasetItem, spaceName: string | null | { hidden: true }): DatasetScreenView {
    const title: Line = item.title.trim() || UNTITLED_DATASET_LINE;
    const where =
        spaceName === null
            ? PRIVATE_TITLE
            : typeof spaceName === 'string'
              ? datasets('screen.in-space', { space: spaceName })
              : IN_HIDDEN_SPACE;
    const owner =
        item.socio === undefined
            ? null
            : item.socio.name === null
              ? line('items.socio')
              : datasets('screen.owner', { name: item.socio.name });
    const tables = (item.tables ?? []).map((table): DatasetTableRow => {
        const said = tableLine(table);
        const label = table.title.trim() || table.name;
        return {
            name: table.name,
            title: label,
            line: said,
            analytical: table.analytical,
            accessibilityLabel: said === null ? [label] : [label, said],
        };
    });
    return {
        title,
        intro:
            owner === null
                ? datasets('screen.intro', { where, tables: tablesWords(item) })
                : datasets('screen.intro', { context: 'owner', where, owner, tables: tablesWords(item) }),
        tables,
        note: item.plugin === undefined ? null : datasets('screen.written-by', { name: item.plugin.name }),
    };
}

/**
 * What a dataset's screen draws (F8): nothing while its place is being found or its list's first
 * answer is pending (no "isn't here" flash); the chosen list's item, else the item the server's
 * dataset read gave (`via: 'network'`: its owner reads it even when its Space's list refuses
 * them); for a held place whose list no longer has it, `relocate` (ask the server once); for a
 * place found by link whose list then dropped it, or whose Space left the workspace (`gone`),
 * `revalidate`: nothing drawn, the server's dataset read asked again, so a deleted one says
 * "isn't here", a moved one moves, and the server's copy shows only once it answers again; else
 * "isn't here", the same for a dataset that is gone and one the person may not read.
 */
export type DatasetShown =
    | { readonly show: 'wait' }
    | { readonly show: 'item'; readonly item: SpaceDatasetItem; readonly from: 'list' | 'detail' }
    | { readonly show: 'relocate' }
    | { readonly show: 'revalidate' }
    | { readonly show: 'missing' };

export function datasetShown(input: {
    /** Where it is: null while it is being found; `route` for a Space the route names. */
    readonly place: DatasetPlaceFound | { readonly where: 'route' } | null;
    /** The chosen list's dataset item, if it lists it. */
    readonly listed: SpaceDatasetItem | undefined;
    /** Whether the chosen list's first pull has answered (or failed) since it was chosen. */
    readonly settled: boolean;
    /** Since `place` was found, the list dropped the dataset it held, or its Space left the workspace. */
    readonly gone?: boolean;
}): DatasetShown {
    const { place, listed, settled, gone = false } = input;
    if (place === null) {
        return { show: 'wait' };
    }
    if (place.where === 'missing' || place.where === 'unknown') {
        return { show: 'missing' };
    }
    if (gone && place.where !== 'route') {
        return { show: 'revalidate' };
    }
    if (listed !== undefined) {
        return { show: 'item', item: listed, from: 'list' };
    }
    if (place.where !== 'route' && place.item !== null) {
        return { show: 'item', item: place.item, from: 'detail' };
    }
    if (!settled) {
        return { show: 'wait' };
    }
    return place.where !== 'route' && place.via === 'held' ? { show: 'relocate' } : { show: 'missing' };
}
