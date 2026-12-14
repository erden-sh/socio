import { compareText } from '@socio/shared/locale';
import { pageHierarchy } from '@socio/shared/pages/page-hierarchy';
import type { PageSummary } from '@socio/shared/pages/page-library';
import { foldText, type Freshness } from '@socio/shared/pages/page-search';
import type { Space } from '@socio/shared/types';

import { type Line, type Say, spaces as line, type Words } from '../i18n/words';
import { isFolder } from '../sync/page-manage';
import type { ServerSearchState } from '../sync/server-search';

// A Space's library, read-only:
// its pages by most recent change, as the web's library lists them
// (`SpaceLibrary.tsx`: newest first, then by title; the excerpt, else "An
// empty page, ready to write."; "Edited <date>" and the parent pages' trail),
// with each page's cover, and the same pages as a tree from shared's
// `pageHierarchy`, which the person expands and collapses; and its page search
// (`librarySearch`). A folder (CB-426) shows what it holds where a page shows
// its text, and nothing of its hidden body: no excerpt, no snippet, and its
// title alone matches a search. Every line is a key of `app.spaces` (words.ts), said by the screen;
// titles, excerpts and the parents' trail are data and stay as they are. No React Native, so
// tests/shell runs it under Node.

/** The web's line for a page with no text yet. */
export const EMPTY_PAGE = line('library.empty-page');
/**
 * The web's title for a page whose title is blank. A Space's rows, the page reader, the page menus and
 * the Unsent list say it, and a Space's tree sorts by it as said, in the person's language.
 */
export const UNTITLED_PAGE_LINE = line('library.untitled-page');

/** A folder's word (CB-426), said with its title. */
export const FOLDER = line('library.folder');

/** A folder's line where a page shows its text (the web's `FolderLine`): what it holds. */
export const folderLine = (inside: number): Words =>
    inside > 0 ? line('library.folder-line', { count: inside }) : line('library.folder-empty');

/** The two ways the library shows a Space's pages. */
export type LibraryView = 'recent' | 'tree';

export const LIBRARY_VIEWS: readonly {
    readonly id: LibraryView;
    readonly label: Words;
}[] = [
    { id: 'recent', label: line('library.views.recent') },
    { id: 'tree', label: line('library.views.tree') },
];

/** What a screen reader calls the Recent and All pages control. */
export const LIBRARY_VIEWS_LABEL = line('library.views.label');

/** The bar's buttons and the empty library's (the web's LibraryEmpty), over New page. */
export const NEW_PAGE_LINE = line('library.new-page');
export const NEW_FOLDER_LINE = line('library.new-folder');
export const NO_PAGES = line('library.empty');
export const NO_PAGES_LINE = line('library.empty-line');

/** A row's hint: a page opens in the reader, a folder (CB-426) as the list of what it holds. */
export const OPENS_PAGE = line('library.opens-page');
export const OPENS_FOLDER = line('library.opens-folder');

/** The tree's toggle, as a row's accessibility action. */
export const SHOW_SUBPAGES = line('library.show-subpages');
export const HIDE_SUBPAGES = line('library.hide-subpages');

/** The Space as its header names it: its name, and whether it is private. */
export interface SpaceHeading {
    readonly name: string;
    readonly description: string | null;
    readonly private: boolean;
    /** The line under the big title, its parts joined by " · ": "Private" and the description; null with neither. */
    readonly subtitle: readonly Line[] | null;
}

/** The Space's heading, or null while the workspace doesn't list it (not yet, or no longer). */
export function spaceHeading(spaces: readonly Space[], spaceId: string): SpaceHeading | null {
    const space = spaces.find((item) => item.id === spaceId);
    if (space === undefined) {
        return null;
    }
    const description =
        typeof space.description === 'string' && space.description.trim() !== '' ? space.description : null;
    const isPrivate = space.private === true;
    const parts = [isPrivate ? line('library.private') : null, description].filter((part) => part !== null);
    const subtitle = parts.length > 0 ? parts : null;
    return { name: space.name, description, private: isPrivate, subtitle };
}

/**
 * A Space's first line, which the Spaces tile leads (`intro`): its heading's line ("Private" and the
 * description), else its pages counted, so the tile never sits alone.
 */
export const spaceIntro = (heading: SpaceHeading | null, pages: number): readonly Line[] =>
    heading?.subtitle ?? [pageCount(pages)];

/**
 * Whether the Space is gone for the person (deleted, or their access removed):
 * the workspace has answered (`listed`) and doesn't list it. Before that answer
 * the library waits; it never says "gone" for a Space not yet listed.
 */
export const spaceUnavailable = (spaces: readonly Space[], spaceId: string, listed: boolean): boolean =>
    listed && spaceHeading(spaces, spaceId) === null;

/** What the library and the page reader say of a Space the person lost. */
export const SPACE_GONE = line('library.unavailable');

/** A page's title as a Space's row shows it: its own, else "Untitled page". */
const titleLine = (page: Pick<PageSummary, 'title'>): Line => page.title.trim() || UNTITLED_PAGE_LINE;
/** A page's title in words, as `say` puts it: its own, else "Untitled page" in the person's language. */
const saidTitle = (page: Pick<PageSummary, 'title'>, say: Say): string => say(titleLine(page));

/** A page row's badge, said after its title, while a save of it waits as a conflict. */
export const CHANGED_ELSEWHERE = line('library.changed-elsewhere');
const NO_CONFLICTS: ReadonlySet<string> = new Set();

/** One page in the Recent view. */
export interface RecentPageRow {
    readonly id: string;
    /** Its title, else "Untitled page". */
    readonly title: Line;
    /** The excerpt, else the web's empty-page line; a folder's says what it holds (`folderLine`). */
    readonly excerpt: Line;
    /** A folder (CB-426): its icon, and it opens as the list of what it holds. */
    readonly folder: boolean;
    /** "Edited Nov 8". */
    readonly edited: Words;
    /** The parent pages, root first, joined by " › "; null for a top-level page. */
    readonly trail: string | null;
    /** The cover's media embed id, or null without one. */
    readonly coverId: string | null;
    /** A new cover's upload (its local id) while it goes up: the phone's copy shows. */
    readonly coverUpload: string | null;
    /** A write of this phone waits for the server (the page writes' overlays). */
    readonly waiting: boolean;
    /** A save of it waits as a conflict: the row's badge. */
    readonly conflict: boolean;
    /** What a screen reader says for it, its parts joined by ", ". */
    readonly label: readonly Line[];
}

/** A page as the library takes it: a summary, with this phone's pending writes said. */
export type LibraryPage = PageSummary & {
    readonly waiting?: boolean;
    readonly coverUpload?: string | null;
};

/** A row with a write of this phone waiting. */
export const WAITING = line('library.waiting');

/** The order of the web's "Recently edited": newest change first, then by title. */
const byRecent = (a: PageSummary, b: PageSummary) => b.updatedAt - a.updatedAt || compareText(a.title, b.title);

/**
 * The Space's pages by most recent change. `pages` may hold another Space's
 * rows: they are left out. `say` puts a blank parent's title in the trail into
 * words ("Untitled page"). `conflicted` holds the pages with a conflict.
 */
export function recentPages(
    pages: readonly LibraryPage[],
    spaceId: string,
    say: Say,
    conflicted: ReadonlySet<string> = NO_CONFLICTS,
): RecentPageRow[] {
    const own = pages.filter((page) => page.spaceId === spaceId);
    const hierarchy = pageHierarchy(own, spaceId);
    return own.sort(byRecent).map((page) => {
        const title = titleLine(page);
        // The parents' titles are data; a blank one is "Untitled page", said.
        const parents = hierarchy.ancestors(page).map((parent) => saidTitle(parent, say));
        const trail = parents.length > 0 ? parents.join(' › ') : null;
        const edited = line('library.edited', { date: page.updatedAt });
        const folder = isFolder(page);
        // A folder's body is hidden (CB-426): never its excerpt, even one an older copy kept.
        const excerpt = folder
            ? folderLine(hierarchy.children(page).length)
            : page.excerpt.trim() === ''
              ? EMPTY_PAGE
              : page.excerpt;
        const conflict = conflicted.has(page.id);
        return {
            id: page.id,
            title,
            excerpt,
            folder,
            edited,
            trail,
            coverId: page.cover?.id ?? null,
            coverUpload: page.coverUpload ?? null,
            waiting: page.waiting === true,
            conflict,
            label: [
                title,
                folder ? excerpt : null,
                conflict ? CHANGED_ELSEWHERE : null,
                trail === null ? null : line('library.in-trail', { trail }),
                edited,
                page.waiting === true ? WAITING : null,
            ].filter((part) => part !== null),
        };
    });
}

/** One visible row of the tree: a page at its depth, with whether it has subpages and shows them. */
export interface TreeRow {
    readonly id: string;
    /** Its title as a Space's tree shows it: its own, else `UNTITLED_PAGE_LINE`. */
    readonly titleLine: Line;
    /** 0 for a top-level page. */
    readonly depth: number;
    /** How many direct subpages it has. */
    readonly children: number;
    /** Its subpages show (only when it has some). */
    readonly expanded: boolean;
    /** A folder (CB-426): its icon. */
    readonly folder: boolean;
    /** A save of it waits as a conflict: the row's badge. */
    readonly conflict: boolean;
    /** What a screen reader says for it, its parts joined by ", ". */
    readonly label: readonly Line[];
}

/**
 * The Space's pages as a tree, flattened to the rows that show: top-level
 * pages by title, each expanded one followed by its subpages, by title. A page
 * whose parent the phone doesn't hold (not listed, another Space's) shows at
 * the top, and so does any page a broken trail (a cycle) would hide: every
 * page of the Space shows somewhere once its parents are expanded. The titles
 * sort as `say` puts them (a blank one as "Untitled page" in the person's
 * language), with the app's locale (`compareText`), then by id.
 */
export function pageTree(
    pages: readonly PageSummary[],
    spaceId: string,
    expanded: ReadonlySet<string>,
    say: Say,
    conflicted: ReadonlySet<string> = NO_CONFLICTS,
): TreeRow[] {
    const said = new Map(pages.map((page) => [page.id, saidTitle(page, say)]));
    const byTitle = (a: PageSummary, b: PageSummary) =>
        compareText(said.get(a.id)!, said.get(b.id)!) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    const own = pages.filter((page) => page.spaceId === spaceId).sort(byTitle);
    const hierarchy = pageHierarchy(own, spaceId);
    const ids = new Set(own.map((page) => page.id));
    const reached = new Set<string>();
    const reach = (page: PageSummary) => {
        if (reached.has(page.id)) {
            return;
        }
        reached.add(page.id);
        for (const child of hierarchy.children(page) as PageSummary[]) {
            reach(child);
        }
    };
    const roots = own.filter((page) => page.parentId === null || !ids.has(page.parentId));
    roots.forEach(reach);
    for (const page of own) {
        if (!reached.has(page.id)) {
            roots.push(page);
            reach(page);
        }
    }
    roots.sort(byTitle);

    const rows: TreeRow[] = [];
    const shown = new Set<string>();
    const add = (page: PageSummary, depth: number) => {
        if (shown.has(page.id)) {
            return;
        }
        shown.add(page.id);
        const children = (hierarchy.children(page) as PageSummary[]).filter((child) => !roots.includes(child));
        const open = children.length > 0 && expanded.has(page.id);
        const folder = isFolder(page);
        const count = folder ? folderLine(children.length) : line('library.subpages', { count: children.length });
        const conflict = conflicted.has(page.id);
        rows.push({
            id: page.id,
            titleLine: titleLine(page),
            depth,
            children: children.length,
            expanded: open,
            folder,
            conflict,
            label: [
                titleLine(page),
                conflict ? CHANGED_ELSEWHERE : null,
                folder || children.length > 0 ? count : null,
            ].filter((part) => part !== null),
        });
        if (open) {
            for (const child of children) {
                add(child, depth + 1);
            }
        }
    };
    for (const root of roots) {
        add(root, 0);
    }
    return rows;
}

/** `expanded` with `id` flipped. */
export function toggleExpanded(expanded: ReadonlySet<string>, id: string): ReadonlySet<string> {
    const next = new Set(expanded);
    if (!next.delete(id)) {
        next.add(id);
    }
    return next;
}

/** "3 pages". */
export const pageCount = (n: number): Words => line('library.pages', { count: n });

/** The web's path of a page: the reader's Edit opens it until the native page editor. */
export const pagePath = (spaceId: string, pageId: string) =>
    `/spaces/${encodeURIComponent(spaceId)}/pages/${encodeURIComponent(pageId)}`;

// ----- Page search (the web's SpaceLibrary search) -----

/** The library's search field: its label for screen readers and its placeholder, the web's words. */
export const PAGE_SEARCH_LABEL = line('search.label');

/** The web's LibraryEmpty for a search that found no page (SpaceLibrary.tsx). */
export const NO_MATCHING_PAGES = line('search.no-match');
export const NO_MATCHING_PAGES_LINE = line('search.no-match-line');
/** The section of the server's matches in the pages' text the phone's titles and excerpts missed. */
export const IN_PAGE_TEXT = line('search.in-text');
/** Search's lines while the server's half can't answer: offline, or not yet. */
export const SEARCH_OFFLINE = line('search.offline');
export const SEARCH_WAITING = line('search.searching');

const DAY = 86_400_000;

/**
 * A match's freshness, as shared's `freshnessLabel` words it ("Edited 3 days ago", "Used this
 * week"), through Intl.RelativeTimeFormat: edits say how long ago (today and yesterday in words, then
 * days, weeks, months, years), uses only roughly when (today, this week, this month, then months).
 */
export function freshWords({ basis, at }: Freshness, now = Date.now()): Words {
    const days = Math.max(0, Math.floor((now - at) / DAY));
    if (basis === 'used') {
        return days < 1
            ? line('fresh.used', { context: 'day', when: 0 })
            : days < 7
              ? line('fresh.used', { context: 'week', when: 0 })
              : days < 31
                ? line('fresh.used', { context: 'month', when: 0 })
                : line('fresh.used', { context: 'months', when: -Math.floor(days / 30) });
    }
    return days < 14
        ? line('fresh.edited', { context: 'day', when: -days })
        : days < 61
          ? line('fresh.edited', { context: 'week', when: -Math.floor(days / 7) })
          : days < 365
            ? line('fresh.edited', { context: 'month', when: -Math.floor(days / 30) })
            : line('fresh.edited', { context: 'year', when: -Math.floor(days / 365) });
}

/** A page the server found by its text (`/api/spaces/search` scoped to the Space). */
export interface PageTextRow {
    readonly id: string;
    readonly title: Line;
    /** The text around the match, plain. */
    readonly snippet: string;
    /** "Edited 3 days ago", or when it was last used (`freshWords`). */
    readonly fresh: Words;
    /** A folder (CB-426): matched by its title, with no snippet of its hidden body. */
    readonly folder: boolean;
    /** What a screen reader says for it, its parts joined by ", ". */
    readonly label: readonly Line[];
}

export interface LibrarySearchView {
    /** Whether anything is typed: the library shows the matches in place of its views. */
    readonly searching: boolean;
    /** The pages the phone holds whose title or excerpt hold the query, in Recent's order. */
    readonly local: readonly RecentPageRow[];
    /** The server's matches the local ones don't show. */
    readonly text: readonly PageTextRow[];
    /** "Searching page text needs a connection", "Searching pages…", or null. */
    readonly line: Words | null;
    /**
     * The web's "No matching pages" (CB-552) once nothing matched and nothing more is coming: its
     * title and line, which the screen says into `searchEmpty`.
     */
    readonly empty: { readonly title: Words; readonly line: Words } | null;
    /** The count heading over the matches: "2 pages". */
    readonly count: Words;
}

/** What a search reads of a page the phone holds: a folder (CB-426) only by its title. */
export type SearchablePage = Pick<PageSummary, 'id' | 'title' | 'excerpt'> & { readonly folder?: boolean };

/**
 * The pages whose title or excerpt hold `query`, folded as the palette folds (case, accents,
 * spacing); a folder's by its title alone, since its body is hidden.
 */
export function pageMatches(pages: readonly SearchablePage[], query: string): Set<string> {
    const folded = foldText(query);
    return new Set(
        pages
            .filter((page) =>
                foldText(isFolder(page) ? page.title : `${page.title} ${page.excerpt ?? ''}`).includes(folded),
            )
            .map((page) => page.id),
    );
}

/**
 * What the library shows for a search: the phone's pages filtered by title and excerpt (`rows` is
 * Recent's, `pages` what they came from), then, from two characters online, the server's matches
 * in the Space's page text (`server`, server-search.ts with the Space's filter) that aren't among
 * them. Offline it filters what it holds and says the text search needs a connection.
 */
export function librarySearch(input: {
    readonly query: string;
    readonly spaceId: string;
    readonly rows: readonly RecentPageRow[];
    readonly pages: readonly SearchablePage[];
    readonly server: ServerSearchState;
    readonly now?: number;
}): LibrarySearchView {
    const folded = foldText(input.query);
    if (folded === '') {
        return { searching: false, local: [], text: [], line: null, empty: null, count: pageCount(input.rows.length) };
    }
    const ids = pageMatches(input.pages, input.query);
    const local = input.rows.filter((row) => ids.has(row.id));
    const { server } = input;
    const answer = server.status === 'done' && server.answer.query === folded ? server.answer.pages : null;
    const shown = new Set(local.map((row) => row.id));
    const titles = new Map(input.pages.map((page) => [page.id, page.title.trim()]));
    const folders = new Set(input.pages.filter(isFolder).map((page) => page.id));
    const text = (answer?.results ?? [])
        // The server's text search still finds a folder by its hidden body (CB-426): one only its
        // body matched never shows, so a search can't tell what the body says.
        .filter(
            (hit) =>
                hit.spaceId === input.spaceId &&
                !shown.has(hit.id) &&
                (!folders.has(hit.id) || foldText(titles.get(hit.id) ?? hit.title).includes(folded)),
        )
        .map((hit): PageTextRow => {
            const title = titles.get(hit.id) || hit.title.trim() || UNTITLED_PAGE_LINE;
            // A folder's body is hidden (CB-426): the server sends it no snippet, and none shows here either.
            const folder = folders.has(hit.id);
            const snippet = folder
                ? ''
                : hit.snippet
                      .map((part) => part.text)
                      .join('')
                      .replace(/\s+/g, ' ')
                      .trim();
            const fresh = freshWords(hit.freshness, input.now);
            return {
                id: hit.id,
                title,
                snippet,
                fresh,
                folder,
                label: [title, folder ? FOLDER : '', fresh, snippet].filter((part) => part !== ''),
            };
        });
    const waiting = server.status === 'waiting' && server.query === folded;
    const offline = server.status === 'offline' && server.query === folded;
    const said = offline ? SEARCH_OFFLINE : waiting ? SEARCH_WAITING : null;
    const total = local.length + text.length;
    return {
        searching: true,
        local,
        text,
        line: said,
        empty: total === 0 && !waiting ? { title: NO_MATCHING_PAGES, line: NO_MATCHING_PAGES_LINE } : null,
        count: pageCount(total),
    };
}
