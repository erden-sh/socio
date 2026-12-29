import { PAGE_CONTENT_MAX, PAGE_TITLE_MAX } from '@socio/shared/pages/page-draft';
import type { PageCover, PageSummary } from '@socio/shared/pages/page-library';
import { isAdmin } from '@socio/shared/roles';
import type { Space, User } from '@socio/shared/types';

import { ACTIONS, effectiveOverlays, type LineAction, type NotSaved } from '../chat/long-press';
import { type Line, pageDialogs, pages as line, type Say, webPages, type Words } from '../i18n/words';
import { UNSENT_GONE, type UnsentWrite } from '../sync/outbox';
import type { OverlayItem } from '../sync/outbox-overlay';
import {
    isFolder,
    knowsFolders,
    PAGE_COVER_KIND,
    PAGE_DELETE_KIND,
    PAGE_FOLDER_KIND,
    PAGE_MANAGE_REFUSALS,
    PAGE_MOVE_KIND,
    PageWriteError,
} from '../sync/page-manage';
import { isLocalPage, PAGE_CREATE_KIND, PAGE_SAVE_REFUSALS } from '../sync/page-save';
import { PAGES } from '../sync/pages';

import { NEW_PAGE_LINE, pageTree, type TreeRow, UNTITLED_PAGE_LINE } from './space-library';
import { byOldest } from './spaces';

// A Space's New page and page menus: each page row's long-press menu, also its
// accessibility actions (Move, Set or Change cover, Remove cover, Delete), the
// web's rule for who may delete (`DeletePageDialog.tsx`'s `canDeletePage`, and
// the server's: only an admin deletes a subtree with others' pages) and its
// confirm's words, the move's Space and parent picker, the library's pages
// with this phone's pending writes laid over (the page writes' overlays), and
// the ones the server refused, said with Retry, Copy and Discard. Folders
// (CB-426): the web's "Turn into folder" and "Turn into page", for whoever opens
// the page (the web offers it to everyone; the server checks), only once the
// server sends the mark, and New folder. Every label is a key (words.ts): the phone's own of
// `app.pages`, the web's page view's and dialogs' (`pages`, `pages.dialogs`) where the phone says
// what the web says, and the shared Delete; a screen says them (`saidMenu`). A page's title is
// data. No React Native, so tests/shell runs it under Node.

export const MOVE: LineAction = { name: 'move', label: line('menu.move') };
export const SET_COVER: LineAction = { name: 'set-cover', label: line('menu.set-cover') };
/** The web's words for a page that has one (`PageCover.tsx`). */
export const CHANGE_COVER: LineAction = { name: 'set-cover', label: webPages('cover.change') };
export const REMOVE_COVER: LineAction = { name: 'remove-cover', label: line('menu.remove-cover') };
export const DELETE: LineAction = { name: 'delete', label: ACTIONS.delete, destructive: true };

/** The web's words for the toggle (PageDocument.tsx's menu). */
export const TURN_INTO_FOLDER: LineAction = { name: 'turn-into-folder', label: webPages('document.menu.to-folder') };
export const TURN_INTO_PAGE: LineAction = { name: 'turn-into-page', label: webPages('document.menu.to-page') };

/** New page's prompt: the library's New page, and its field. */
export const NEW_PAGE = NEW_PAGE_LINE;
export const NEW_PAGE_LABEL = line('new-page.label');
export const COVER_REMOVED = webPages('cover.removed');
/** The web's New folder dialog (NewFolderDialog.tsx). */
export const NEW_FOLDER = pageDialogs('folder.title');
export const NEW_FOLDER_LABEL = pageDialogs('folder.name');

/** A folder's + menu (CB-426): the web's New page and New folder in its contents. */
export const NEW_PAGE_ACTION: LineAction = { name: 'new-page', label: webPages('folder.new-page') };
export const NEW_FOLDER_ACTION: LineAction = { name: 'new-folder', label: webPages('folder.new-folder') };

/** The alert when a page write couldn't be queued on the phone. */
export const WRITE_FAILED = line('write.failed');

/**
 * Why a page write wasn't queued (`PageWriteError`'s reason, never its English message): a title or
 * text over the web's limits (the web's words), or a move to the Space the page is in.
 */
export function pageWriteLine(error: PageWriteError): Words {
    return error.reason === 'same-space'
        ? line('write.same-space')
        : webPages('document.save-errors.invalid', { title: PAGE_TITLE_MAX, content: PAGE_CONTENT_MAX });
}

/**
 * What the page reader's bar offers (CB-426): a page has Edit, Ask about this page and, once the
 * server knows folders, Turn into folder in its ⋯; a folder has no editor and nothing that reads its
 * hidden body (no Edit, no Ask), a + menu with New page and New folder, and Turn into page. Before
 * the page is read, a page's buttons, which the screen dims.
 */
export interface ReaderBar {
    readonly edit: boolean;
    readonly ask: boolean;
    readonly add: readonly LineAction[];
    readonly more: readonly LineAction[];
}

export function readerBar(view: { readonly folder: boolean; readonly foldersKnown: boolean } | null): ReaderBar {
    if (view === null) {
        return { edit: true, ask: true, add: [], more: [] };
    }
    if (view.folder) {
        return { edit: false, ask: false, add: [NEW_PAGE_ACTION, NEW_FOLDER_ACTION], more: [TURN_INTO_PAGE] };
    }
    return { edit: true, ask: true, add: [], more: view.foldersKnown ? [TURN_INTO_FOLDER] : [] };
}

/** The toggle a page offers (CB-426), or null while the server sends no mark (a server before folders). */
export function folderToggle(page: object): LineAction | null {
    if (!knowsFolders(page)) {
        return null;
    }
    return isFolder(page) ? TURN_INTO_PAGE : TURN_INTO_FOLDER;
}

/**
 * Whether New folder shows in a Space: once any page the server sent carries the mark, or
 * while the Space has none to tell (a server before folders then refuses it, and the
 * not-saved notice says so).
 */
export const offersFolders = (pages: readonly object[]): boolean => pages.length === 0 || pages.some(knowsFolders);

/**
 * Runs one write at a time: a call while the last one is still in flight is
 * dropped (returns undefined). New page's prompt sends on Save and on the
 * keyboard's Return, and each create gets its own id and idempotency key, so
 * a double tap would otherwise make the page twice.
 */
export function oneAtATime() {
    let busy = false;
    return <T>(run: () => Promise<T>): Promise<T> | undefined => {
        if (busy) {
            return undefined;
        }
        busy = true;
        try {
            return run().finally(() => {
                busy = false;
            });
        } catch (error) {
            busy = false;
            throw error;
        }
    };
}

const titleOf = (page: Pick<PageSummary, 'title'>): Line => page.title.trim() || UNTITLED_PAGE_LINE;

/** A page with this phone's writes laid over: whether one waits, and a cover being uploaded. */
export interface ShownPage extends PageSummary {
    /** A write of this phone waits for the server (a create, move, cover or title). */
    readonly waiting: boolean;
    /** The upload's local id while a new cover goes up, else null. */
    readonly coverUpload: string | null;
}

interface PagePatch {
    folder?: boolean;
    spaceId?: string;
    parentId?: string | null;
    title?: string;
    cover?: PageCover | null;
    coverUpload?: string;
    pendingDelete?: boolean;
}

/**
 * The pages with this phone's writes laid over (the page save's and page
 * writes' overlays, oldest first): a page made here is added, a move changes
 * its Space and parent, a delete takes it out, a cover change shows at once. A
 * refused write, and what waits behind it, lays nothing (`effectiveOverlays`):
 * the row shows what the server has, and `pagesNotSaved` says so.
 */
export function withPageWrites(pages: readonly PageSummary[], overlays: readonly OverlayItem[]): ShownPage[] {
    const shown = new Map<string, ShownPage>(
        pages.map((page) => [page.id, { ...page, waiting: false, coverUpload: null }]),
    );
    for (const item of overlays) {
        if (item.collection === PAGES && item.mode === 'insert' && item.state !== 'unsent' && !shown.has(item.key)) {
            shown.set(item.key, { ...(item.value as PageSummary), waiting: item.state !== 'sent', coverUpload: null });
        }
    }
    const deleted = new Set<string>();
    /** Pages a pending move takes to another Space: their subpages go with them. */
    const moved = new Map<string, string>();
    for (const item of effectiveOverlays(overlays, PAGES)) {
        const page = shown.get(item.key);
        if (page === undefined) {
            continue;
        }
        const patch = item.value as PagePatch;
        if (patch.pendingDelete === true) {
            deleted.add(item.key);
            continue;
        }
        if (patch.spaceId !== undefined && patch.spaceId !== page.spaceId) {
            moved.set(item.key, patch.spaceId);
        }
        const { pendingDelete: _, coverUpload, ...fields } = patch;
        shown.set(item.key, {
            ...page,
            ...fields,
            // A cover set from the server's image ends an upload's; a new upload replaces it.
            coverUpload: coverUpload ?? ('cover' in fields ? null : page.coverUpload),
            waiting: page.waiting || item.state !== 'sent',
        });
    }
    // The server moves or deletes a page's subpages with it: shown so at once, not as top-level rows
    // of the old Space until the answer (indefinitely offline).
    const all = [...shown.values()];
    for (const [id, spaceId] of moved) {
        for (const sub of subpagesOf(shown.get(id)!, all)) {
            shown.set(sub.id, { ...shown.get(sub.id)!, spaceId });
        }
    }
    for (const id of [...deleted]) {
        const page = shown.get(id);
        if (page !== undefined) {
            subpagesOf(page, all).forEach((sub) => deleted.add(sub.id));
        }
    }
    return [...shown.values()].filter((page) => !deleted.has(page.id));
}

/**
 * New page's `known` (the page create's check): every page of the Space the
 * server holds, as synced, a page with a pending move, cover or title
 * included. A page made on this phone is never one (its id is local).
 */
export function knownPages(synced: readonly Pick<PageSummary, 'id' | 'spaceId'>[], spaceId: string): string[] {
    return synced.filter((page) => page.spaceId === spaceId && !isLocalPage(page.id)).map((page) => page.id);
}

/** A page's subpages at any depth, in tree order (the web's `subpagesOf`), each once. */
export function subpagesOf<P extends Pick<PageSummary, 'id' | 'parentId'>>(page: P, pages: readonly P[]): P[] {
    const tree: P[] = [page];
    const seen = new Set([page.id]);
    for (let i = 0; i < tree.length; i++) {
        for (const item of pages) {
            if (item.parentId === tree[i]!.id && !seen.has(item.id)) {
                seen.add(item.id);
                tree.push(item);
            }
        }
    }
    return tree.slice(1);
}

/** Who may delete a page, and the subpages that go with it. */
export type DeleteRule =
    | { readonly allowed: true; readonly subpages: readonly ShownPage[] }
    | { readonly allowed: false; readonly subpages: readonly ShownPage[] };

/**
 * The web's rule (`canDeletePage`): an admin (or operator) any page, a member the
 * pages they created; and the server's for a subtree: only an admin deletes
 * one holding others' pages, so a member is offered Delete only when every
 * subpage is theirs too.
 */
export function deleteRule(
    /** The person: their app user id, and their role once the shell has it (else a member's rule). */
    user: { readonly id: string; readonly role?: User['role'] } | null,
    page: ShownPage,
    pages: readonly ShownPage[],
): DeleteRule {
    const own = pages.filter((item) => item.spaceId === page.spaceId);
    const subpages = subpagesOf(page, own);
    if (user === null) {
        return { allowed: false, subpages };
    }
    if (user.role !== undefined && isAdmin({ role: user.role })) {
        return { allowed: true, subpages };
    }
    const mine = (item: ShownPage) => item.createdBy === user.id;
    return { allowed: mine(page) && subpages.every(mine), subpages };
}

/** A page row's menu: Move, the cover's, the folder toggle once the server knows folders, and Delete where the rule allows. */
export function pageMenu(
    page: Pick<ShownPage, 'cover' | 'coverUpload'> & { readonly folder?: boolean },
    deletable: boolean,
): LineAction[] {
    const covered = page.cover !== null || page.coverUpload !== null;
    const toggle = folderToggle(page);
    return [
        MOVE,
        covered ? CHANGE_COVER : SET_COVER,
        ...(covered ? [REMOVE_COVER] : []),
        ...(toggle === null ? [] : [toggle]),
        ...(deletable ? [DELETE] : []),
    ];
}

// ---- Delete's confirm (the web's DeletePageDialog) -------------------------------

export const deleteTitle = (page: Pick<PageSummary, 'title'>): Words =>
    pageDialogs('delete.title', { title: titleOf(page) });

/** Delete's question: the web's description (after how many subpages go, if any), then each subpage's title. */
export interface DeleteMessage {
    readonly lead: Words;
    readonly subpages: readonly Line[];
}

/** The web's description, then each subpage that goes with it. */
export function deleteMessage(subpages: readonly Pick<PageSummary, 'title'>[]): DeleteMessage {
    const description = pageDialogs('delete.description');
    return {
        lead:
            subpages.length === 0
                ? description
                : line('delete.message', {
                      subpages: pageDialogs('delete.subpages', { count: subpages.length }),
                      description,
                  }),
        subpages: subpages.map(titleOf),
    };
}

/** Delete's question as the system's alert takes it: the lead, then a line per subpage. */
export function saidDeleteMessage(message: DeleteMessage, say: (line: Line) => string): string {
    const lead = say(message.lead);
    return message.subpages.length === 0
        ? lead
        : `${lead}\n\n${message.subpages.map((title) => `• ${say(title)}`).join('\n')}`;
}

/** The web's button: Delete page, or Delete pages with subpages (the page counts). */
export const deleteButton = (subpages: number): Words => pageDialogs('delete.action', { count: subpages + 1 });

// ---- Move's picker (the web's MovePageDialog, with a parent) ----------------------

export const moveTitle = (page: Pick<PageSummary, 'title'>): Words =>
    pageDialogs('move.title', { title: titleOf(page) });
export const MOVE_TO = pageDialogs('move.to');
export const MOVE_UNDER = line('move.under');
export const AT_TOP = line('move.top');
export const NO_OTHER_SPACE = pageDialogs('move.none');

/** The web's line, with the parent the picker adds. */
export const moveLine = (subpages: number): Words =>
    subpages === 0 ? line('move.line') : line('move.line-subpages', { count: subpages });

/** The web's button: Move page, or Move pages with subpages (the page counts). */
export const moveButton = (subpages: number): Words => pageDialogs('move.action', { count: subpages + 1 });

/** The Spaces a page may go to: every other one, oldest first as the server lists them. */
export const moveTargets = (spaces: readonly Space[], spaceId: string): Space[] =>
    spaces.filter((space) => space.id !== spaceId).sort(byOldest);

/** Where in the chosen Space: the top, then each of its pages as the tree shows them all. */
export function parentChoices(pages: readonly PageSummary[], spaceId: string, say: Say): TreeRow[] {
    const all = new Set(pages.filter((page) => page.spaceId === spaceId).map((page) => page.id));
    return pageTree(pages, spaceId, all, say);
}

// ---- What the server refused ------------------------------------------------------

const MANAGE_KINDS: ReadonlySet<string> = new Set([
    PAGE_CREATE_KIND,
    PAGE_MOVE_KIND,
    PAGE_DELETE_KIND,
    PAGE_COVER_KIND,
    PAGE_FOLDER_KIND,
]);

/** A refused page write: what it says, what Copy takes, and what Retry does. */
export interface PageNotSaved extends NotSaved {
    /** What the person wrote (a new page's title and text), or null: then there is no Copy. */
    readonly copy: string | null;
    /**
     * `confirm-delete` for a delete that met subpages its confirm didn't name:
     * Retry asks again, naming them. Else `retry` sends it as it was.
     */
    readonly again: 'retry' | 'confirm-delete';
    /** The page it was about (resolved where the create has). */
    readonly pageId: string;
    readonly spaceId: string;
}

/** What a refused write says, by its kind: the line takes the page's title and why. */
const NOT_SAVED_KEYS: Readonly<Record<string, string>> = {
    [PAGE_CREATE_KIND]: 'not-saved.create',
    [PAGE_MOVE_KIND]: 'not-saved.move',
    [PAGE_DELETE_KIND]: 'not-saved.delete',
    [PAGE_COVER_KIND]: 'not-saved.cover',
};

/**
 * Why a page write was refused, by the outbox's reason code (the Unsent list's words for the codes a
 * page write gets), never the server's text; any other code says it wasn't sent.
 */
const WHY: Readonly<Record<string, string>> = {
    [UNSENT_GONE]: 'gone',
    'too-large': 'too-large',
    'http-413': 'too-large',
    content: 'invalid',
    'http-400': 'invalid',
    refused: 'refused',
    'http-403': 'refused',
    conflict: 'conflict',
    [PAGE_SAVE_REFUSALS.deleted]: 'page-deleted',
    [PAGE_SAVE_REFUSALS.refused]: 'page-refused',
    [PAGE_SAVE_REFUSALS.invalid]: 'page-invalid',
    [PAGE_SAVE_REFUSALS.noPage]: 'no-page',
    [PAGE_SAVE_REFUSALS.folder]: 'page-is-folder',
    [PAGE_MANAGE_REFUSALS.noParent]: 'no-parent',
    [PAGE_MANAGE_REFUSALS.parentDeleted]: 'parent-deleted',
    [PAGE_MANAGE_REFUSALS.moveTarget]: 'move-target',
    [PAGE_MANAGE_REFUSALS.newSubpages]: 'new-subpages',
    [PAGE_MANAGE_REFUSALS.hasSubpages]: 'has-subpages',
    [PAGE_MANAGE_REFUSALS.deleteRefused]: 'delete-refused',
    [PAGE_MANAGE_REFUSALS.coverTooLarge]: 'cover-too-large',
    [PAGE_MANAGE_REFUSALS.coverType]: 'cover-type',
    [PAGE_MANAGE_REFUSALS.coverGone]: 'cover-gone',
    'upload-failed': 'upload-failed',
    'upload-missing': 'upload-missing',
};

/** A refused page write's reason, as a line. */
export const pageWhy = (reason: string): Words => line(`not-saved.why.${WHY[reason] ?? 'other'}`);

const stringOf = (value: unknown): string | null => (typeof value === 'string' ? value : null);

/**
 * The page writes of Space `spaceId` the server refused (their four kinds),
 * oldest first: "Couldn’t delete “Roadmap”." and why in the outbox's words. A
 * page edit's refusal is the editor's (the conflict banner), not the library's.
 */
export function pagesNotSaved(
    unsent: readonly UnsentWrite[],
    pages: readonly PageSummary[],
    spaceId: string,
    resolve: (localId: string) => string | null,
): PageNotSaved[] {
    return [...unsent]
        .sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1))
        .flatMap((write) => {
            if (!MANAGE_KINDS.has(write.kind)) {
                return [];
            }
            let payload: Record<string, unknown>;
            try {
                payload = JSON.parse(write.payload) as Record<string, unknown>;
            } catch {
                return [];
            }
            if (payload.spaceId !== spaceId) {
                return [];
            }
            const named = stringOf(payload.pageId) ?? write.id;
            const pageId = resolve(named) ?? named;
            const page = pages.find((item) => item.id === pageId);
            const written = stringOf(payload.title);
            const title =
                page !== undefined
                    ? titleOf(page)
                    : written !== null
                      ? titleOf({ title: written })
                      : UNTITLED_PAGE_LINE;
            const content = stringOf(payload.content)?.trim() ?? '';
            const copy =
                write.kind === PAGE_CREATE_KIND && written !== null
                    ? content === ''
                        ? written
                        : `${written}\n\n${content}`
                    : null;
            const key =
                write.kind === PAGE_FOLDER_KIND
                    ? payload.folder === true
                        ? 'not-saved.to-folder'
                        : 'not-saved.to-page'
                    : write.kind === PAGE_CREATE_KIND && payload.folder === true
                      ? 'not-saved.create-folder'
                      : NOT_SAVED_KEYS[write.kind]!;
            return [
                {
                    id: write.id,
                    text: line(key, { title, why: pageWhy(write.reason) }),
                    copy,
                    again:
                        write.kind === PAGE_DELETE_KIND && write.reason === PAGE_MANAGE_REFUSALS.newSubpages
                            ? ('confirm-delete' as const)
                            : ('retry' as const),
                    pageId,
                    spaceId,
                },
            ];
        });
}
