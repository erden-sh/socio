import {
    type RowLookup,
    sameJson,
    VIEW_READ_CODES,
    VIEW_READ_LIMITS,
    type ViewDefinitionResponse,
    type ViewFile,
    type ViewIndexRequest,
    type ViewListResponse,
    type ViewRow,
    type ViewRowsPage,
    type ViewRowsRequest,
    type ViewUser,
} from '@socio/shared/dataset-views/contract';
import type { ViewDefinition, ViewLayout } from '@socio/shared/dataset-views/definition';
import { readViewDefinition } from '@socio/shared/dataset-views/fallback';
import { DATASET_VIEWS_SCHEMA } from '@socio/shared/dataset-views/schema';
import { lookupBatches, planReconcile } from '@socio/shared/dataset-views/sync';

import type { StoredViewPages, ViewPages, ViewPagesDrop, ViewPagesMark } from './view-pages';
import { type TableRef, type ViewSource, ViewSourceError, viewUrls } from './view-source';
import { stampRetryDelayMs, stampWaitOf } from './view-stamps';

// One dataset view as a screen reads it (CB-469 step 8): its table's list, its
// definition (with the person's draft) and its rows, page by page, through a
// `ViewSource`, kept in the stored pages (view-pages.ts) when it has them.
// - **Opening** shows the stored copy at once (offline too, with its time),
//   then reads the list and the definition (conditional: a 304 is the stored
//   copy) and, when the definition and the first read are the stored ones,
//   reconciles the stored rows by the view's index: a paged `{ key, stamp }`
//   list as deep as the copy holds, rows whose stamp moved and new keys
//   looked up 500 at a time, the rest kept as they are, keys no longer listed
//   dropped. Never a full resync. Anything else reads the first page.
// - **Paging** follows the signed keyset cursor (`next`) a page at a time,
//   appending; a cursor the view outlived (`409 cursor_stale`) reopens the
//   view and its rows together, from the top.
// - The phone draws the table, list, board, calendar and gallery layouts
//   (`LIVE_LAYOUTS`), and reads rows of no analytical table, nor of a layout
//   the server's list doesn't name in `layouts` (or one from a later release):
//   those open with their definition and "Open this view on the web", rather
//   than ask for rows the server refuses. A rows read the server answers `400
//   dataspace.view_layout_unsupported` opens the same way.
// - A calendar reads the days it shows (`range`, from the screen's mode and
//   day): its stored copy shows only for the same days, so a copy of another
//   week or month never shows under this one's heading, offline either.
// - A board is never reconciled by the index: the server's index reads one
//   column at a time (`group`), and the first page's columns carry counts the
//   index can't see, so a board's reopen reads its first page again.
// No React Native: tests/sync runs it under Node.

/**
 * The layouts the phone draws from a workspace's rows: the table (CB-469 wave A), the list and the
 * board (wave B), the calendar and the gallery (wave C). The fixtures read every one.
 */
export const LIVE_LAYOUTS: readonly string[] = ['table', 'list', 'board', 'calendar', 'gallery'];

/** What a server that sends no `layouts` (one before #164) reads rows of: the table alone. */
const SERVED_BEFORE_LAYOUTS: readonly string[] = ['table'];

/**
 * Whether the phone reads a layout's rows from a workspace: one it draws (`LIVE_LAYOUTS`) that the
 * server serves (`ViewListResponse.layouts`; a server before that list serves the table).
 */
export function readsLayout(layout: string, served: readonly string[] | undefined): boolean {
    return LIVE_LAYOUTS.includes(layout) && (served ?? SERVED_BEFORE_LAYOUTS).includes(layout);
}

/** Why a view's rows aren't read on the phone: an analytical table, or a layout it can't draw or the server can't read. */
export type ViewUnavailable = 'analytical' | 'layout';

export interface ViewReadState {
    /** The view it reads (the list's last-used one until it is known). */
    readonly viewId: string | null;
    readonly list: ViewListResponse | null;
    readonly definition: ViewDefinitionResponse | null;
    /** Every page read so far, merged: the first page's groups and totals, every row, the last `next`. */
    readonly page: ViewRowsPage | null;
    /** Where what shows came from: nothing yet, the stored copy, or the server. */
    readonly from: 'none' | 'stored' | 'live';
    /** When the stored copy shown was kept (the phone's clock). */
    readonly storedAt: number | null;
    /** The first read, or a reconcile, is in flight. */
    readonly opening: boolean;
    /** The next page: idle, being read, or refused (try again). */
    readonly more: 'idle' | 'loading' | 'failed';
    readonly unavailable: ViewUnavailable | null;
    /** The last read's failure: shown alone with no copy, over the copy with one. */
    readonly error: ViewSourceError | null;
    /** What the last reconcile did, for the screen's notes and the tests. */
    readonly reconciled: { readonly kept: number; readonly fetched: number; readonly dropped: number } | null;
    /**
     * A board column's own reads (`group`): a folded one's first page, or any column's next cards by
     * its cursor. Held in memory only, never stored, and gone whenever the view is read again.
     */
    readonly column: ViewColumn | null;
    /** A column's read in flight or refused (try again), by its group; null when none is. */
    readonly columnRead: { readonly key: string | null; readonly state: 'loading' | 'failed' } | null;
    /**
     * The stamp refusals (`preparing`, `no-space`) each kind of read holds now: the view's first page,
     * its later pages and each board column (by `columnSlot`). Each read sets or clears its own slot
     * only, so one read's answer never hides another's refusal; `shownStamps` picks the one to say.
     */
    readonly stamps: StampSlots;
}

/** The stamp refusals each kind of read holds: see `ViewReadState.stamps`. */
export interface StampSlots {
    readonly first: ViewSourceError | null;
    readonly more: ViewSourceError | null;
    readonly columns: Readonly<Record<string, ViewSourceError>>;
}

const NO_STAMPS: StampSlots = { first: null, more: null, columns: {} };

/** A board column's slot in `StampSlots.columns`: its group, as JSON (null apart from "null"). */
export const columnSlot = (group: string | null) => JSON.stringify(group);

/**
 * The stamp refusal the screen says: the first page's, then the later pages', then a column's. The
 * first page's is also the reader's `error` (it decides what shows); the others never are.
 */
export function shownStamps(state: Pick<ViewReadState, 'stamps'>): ViewSourceError | null {
    const { first, more, columns } = state.stamps;
    return first ?? more ?? Object.values(columns)[0] ?? null;
}

/** A board column's cards read by its own cursor, with the names and files they mention. */
export interface ViewColumn {
    /** The group's value: the column they are of. */
    readonly key: string | null;
    readonly rows: readonly ViewRow[];
    /** The column's next cursor after them; null at its end. */
    readonly next: string | null;
    readonly users: Readonly<Record<string, ViewUser>>;
    readonly files: Readonly<Record<string, ViewFile>>;
    /** The last read stopped short with no cursor to go on (its `truncated`). */
    readonly truncated: boolean;
}

export interface ViewReaderOptions {
    readonly source: ViewSource;
    /** The stored pages, or none (the dev preview's fixtures keep nothing). */
    readonly pages?: ViewPages | null;
    /** The table; its stored copy is the dataset's, whichever route opened it. */
    readonly ref: TableRef;
    /** The view to read; null opens the table's last-used one. */
    readonly viewId: string | null;
    /** The device's zone: a stored copy read in another is read again. */
    readonly timeZone: string;
    /** The first page's read for a definition (`firstRequest`, src/shell/dataset-view.ts). */
    readonly request: (view: ViewDefinition, layout: ViewLayout) => ViewRowsRequest;
    readonly now?: () => number;
    readonly onError?: (error: unknown) => void;
    /** The timers the read again of a view whose stamps are being prepared waits on (the global ones by default). */
    readonly timers?: ReaderTimers;
}

/** `setTimeout` and `clearTimeout`, handed in so tests drive the waits. */
export interface ReaderTimers {
    set(run: () => void, ms: number): unknown;
    clear(handle: unknown): void;
}

/** The kinds of read a `preparing` refusal is read again for, each on its own. */
type StampRead = 'open' | 'more' | 'column';

const GLOBAL_TIMERS: ReaderTimers = {
    set: (run, ms) => setTimeout(run, ms),
    clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export interface ViewReader {
    state(): ViewReadState;
    subscribe(listener: () => void): () => void;
    /** The stored copy, then the server: reconciled when it can be, else the first page. */
    open(): Promise<void>;
    /** The list, the definition and the first page again, from the server (after a draft, a save). */
    reload(): Promise<void>;
    /** The next page, appended; a stale cursor reopens the view from the top. */
    more(): Promise<void>;
    /**
     * A board column's cards (`group`): its first page with no cursor (a folded column), else the
     * cards after `cursor`, appended to the column held. Read under the first page's definition: an
     * answer of another version, or a stale cursor, reads the view again; a refusal that says the
     * view or the dataset is gone is the reader's, as on the first page.
     */
    column(group: string | null, cursor?: string): Promise<void>;
    /** A written row in place of the one held (a cell edit, Take theirs), with its names and files. */
    patchRow(row: ViewRow, names?: { users?: Record<string, ViewUser>; files?: Record<string, ViewFile> }): void;
    /**
     * A row the person wrote (a cell edit, Take theirs): shown at once in place of the one held,
     * then the view read again as a pull does, so whether it still matches the filter, where it
     * sorts and the totals are the server's. A read that fails leaves the copy, marked stale.
     */
    written(
        row: ViewRow,
        names?: { users?: Record<string, ViewUser>; files?: Record<string, ViewFile> },
    ): Promise<void>;
    /**
     * The screen out of view (another tab, a page pushed over it): a read again of a view whose
     * stamps are being prepared waits, and none starts, until `resume`.
     */
    pause(): void;
    /**
     * The screen in view again: each read again `pause` held goes now, or, with `drop`, none does
     * (the caller reads the view afresh, which replaces them). True when it started a read.
     */
    resume(options?: { readonly drop?: boolean }): boolean;
    close(): void;
}

/**
 * The view's screen in focus: the first time, only `resume` (the reader opens as it is made); on a
 * return (back from New row or the field settings, or from another tab) one read of the view, so it
 * is reconciled with what changed, in place of any read again `pause` held: never both.
 */
export function focusReader(reader: Pick<ViewReader, 'resume' | 'open'>, returning: boolean): void {
    if (!returning) {
        reader.resume();
        return;
    }
    reader.resume({ drop: true });
    void reader.open();
}

const INITIAL: ViewReadState = {
    viewId: null,
    list: null,
    definition: null,
    page: null,
    from: 'none',
    storedAt: null,
    opening: false,
    more: 'idle',
    unavailable: null,
    error: null,
    reconciled: null,
    column: null,
    columnRead: null,
    stamps: NO_STAMPS,
};

/** No column's cards held: the state's part every new read of the view starts from. */
const NO_COLUMN = { column: null, columnRead: null } as const;

const effectiveOf = (definition: ViewDefinitionResponse) => definition.draft?.definition ?? definition.view;

/** The same definition, draft and fields as stored: its rows may be reconciled rather than read again. */
const sameDefinition = (a: ViewDefinitionResponse, b: ViewDefinitionResponse) =>
    sameJson(a.view, b.view) && sameJson(a.draft ?? null, b.draft ?? null) && sameJson(a.fields, b.fields);

const asError = (error: unknown) =>
    error instanceof ViewSourceError
        ? error
        : new ViewSourceError('failed', error instanceof Error ? error.message : String(error));

/** The code of an answer read at another version of the view than the definition it goes with. */
export const VIEW_MOVED = 'view_version_moved';

/** The Space a table's list names for its dataset (null: the Private group); undefined when it names none. */
export function spaceOfList(list: ViewListResponse): string | null | undefined {
    const spaceId = (list.dataset as { spaceId?: unknown } | undefined)?.spaceId;
    return spaceId === null || typeof spaceId === 'string' ? spaceId : undefined;
}

/**
 * A read the view outlived: rows of another version than their definition (`sameVersion`), or the
 * server's 409 `cursor_stale` for a later page of a reconcile's index read.
 */
const isMoved = (error: unknown) =>
    error instanceof ViewSourceError && (error.code === VIEW_MOVED || error.kind === 'cursor-stale');

/**
 * Rows and index pages go with the definition they were asked for: an answer at another version
 * (someone saved the view between the two reads) is refused as a stale read, never shown under it.
 */
export function sameVersion(answer: { readonly viewVersion: number }, expected: number): void {
    if (answer.viewVersion !== expected) {
        throw new ViewSourceError(
            'cursor-stale',
            `The view moved from version ${expected} to ${answer.viewVersion} while it was read.`,
            409,
            VIEW_MOVED,
        );
    }
}

/** The view's own 404: the view was deleted, the dataset still reads. */
const VIEW_GONE = VIEW_READ_CODES.viewNotFound;
/** The code of a stored copy dropped under an open reader (its Space or dataset lost). */
export const COPY_DROPPED = 'view_pages_dropped';

/**
 * A read that says the person lost the dataset: a 403, or a 404 the data routes coded for anything
 * but the view itself (`dataspace.dataset_not_found`, a table gone). Its stored views all go.
 */
export const lostDataset = (error: Pick<ViewSourceError, 'kind' | 'code'>) =>
    error.kind === 'refused' || (error.kind === 'gone' && error.code !== VIEW_GONE);

/**
 * A reconciled page's `total` (the rows the filter matches, first page only): a fresh first page's
 * as it came; a stored one's only while the reconcile read to the end, where it is the rows held,
 * else left out (rows may have come or gone past the copy), so the screen says "more" rather than
 * an old count.
 */
export function withTotal(
    meta: ViewRowsPage,
    fresh: boolean,
    reconciled: { readonly rows: readonly ViewRow[]; readonly next: string | null },
): ViewRowsPage {
    if (fresh || meta.total === undefined) {
        return meta;
    }
    const { total: _stale, ...rest } = meta;
    return reconciled.next === null ? { ...rest, total: reconciled.rows.length } : rest;
}

/** Rows the same as keyed: one key per group (a multi-value row comes once per group). */
const rowId = (row: ViewRow) => `${row.group ?? ''}\u0000${row.key}`;

/** Appends a later page's rows and names to the pages read so far. */
export function appendPage(held: ViewRowsPage, next: ViewRowsPage): ViewRowsPage {
    const seen = new Set(held.rows.map(rowId));
    return {
        ...held,
        rows: [...held.rows, ...next.rows.filter((row) => !seen.has(rowId(row)))],
        users: { ...held.users, ...next.users },
        files: { ...held.files, ...next.files },
        next: next.next,
        truncated: held.truncated || next.truncated,
    };
}

/**
 * A board column's read: its group, with the first read's size, range and draft; its cursor for
 * the cards after those held.
 */
export function columnRequest(first: ViewRowsRequest, group: string | null, cursor?: string): ViewRowsRequest {
    return {
        schema: DATASET_VIEWS_SCHEMA,
        group,
        ...(cursor === undefined ? {} : { cursor }),
        ...(first.limit === undefined ? {} : { limit: first.limit }),
        ...(first.range === undefined ? {} : { range: first.range }),
        ...(first.useDraft === undefined ? {} : { useDraft: first.useDraft }),
    };
}

/** What a later page sends: its cursor, with the first read's size and range (never `around`). */
export function laterRequest(first: ViewRowsRequest, cursor: string): ViewRowsRequest {
    return {
        schema: DATASET_VIEWS_SCHEMA,
        cursor,
        ...(first.limit === undefined ? {} : { limit: first.limit }),
        ...(first.range === undefined ? {} : { range: first.range }),
        ...(first.group === undefined ? {} : { group: first.group }),
        ...(first.useDraft === undefined ? {} : { useDraft: first.useDraft }),
    };
}

/** Whether a view's rows are read here: an analytical table's aren't, nor a layout the server can't read. */
export function unavailableOf(
    source: Pick<ViewSource, 'live'>,
    list: Pick<ViewListResponse, 'table' | 'layouts'>,
    view: Pick<ViewDefinition, 'layout'>,
): ViewUnavailable | null {
    if (!source.live) {
        return null;
    }
    if (list.table.analytical) {
        return 'analytical';
    }
    return readsLayout(view.layout, list.layouts) ? null : 'layout';
}

/**
 * Reconciles stored rows with the view's index (steps 2 to 4 of shared's sync): the index as deep
 * as the copy holds, paged by its cursor; rows whose stamp moved and keys not held looked up in
 * batches of 500; every other row kept as stored. The index's `next` at that depth is the rows'
 * cursor there, so paging goes on from it.
 */
export async function reconcileRows(
    source: ViewSource,
    ref: TableRef,
    viewId: string,
    request: ViewRowsRequest,
    held: readonly ViewRow[],
    /** The version of the definition the rows show under: an index page at another is refused. */
    version: number,
): Promise<{
    rows: ViewRow[];
    next: string | null;
    datasetToken: string | null;
    looked: Pick<RowLookup, 'users' | 'files'>;
    kept: number;
    fetched: number;
    dropped: number;
}> {
    // As deep as the copy holds, however many index pages that takes: each asks 5,000 at most.
    const depth = held.length;
    const chunk = (left: number) => Math.min(left, VIEW_READ_LIMITS.indexEntries);
    const entries: Array<{ key: string; stamp: string }> = [];
    let next: string | null = null;
    let datasetToken: string | null = null;
    const { cursor: _cursor, limit: _limit, ...open } = request;
    let indexRequest: ViewIndexRequest = { ...open, schema: DATASET_VIEWS_SCHEMA, limit: chunk(depth) };
    for (;;) {
        const page = await source.index(ref, viewId, indexRequest);
        sameVersion(page, version);
        entries.push(...page.entries);
        datasetToken = page.datasetToken;
        next = page.next;
        if (next === null || entries.length >= depth) {
            break;
        }
        // Later index pages go by their cursor alone: `around` opens only the first.
        indexRequest = {
            schema: DATASET_VIEWS_SCHEMA,
            cursor: next,
            limit: chunk(depth - entries.length),
            ...(request.range === undefined ? {} : { range: request.range }),
            ...(request.useDraft === undefined ? {} : { useDraft: request.useDraft }),
        };
    }
    const plan = planReconcile(held, entries);
    const fetched = new Map<string, ViewRow>();
    const looked: { users: Record<string, ViewUser>; files: Record<string, ViewFile> } = { users: {}, files: {} };
    for (const keys of lookupBatches(plan.fetch)) {
        const answer = await source.lookup(ref, keys);
        for (const row of answer.rows) {
            fetched.set(row.key, row);
        }
        Object.assign(looked.users, answer.users);
        Object.assign(looked.files, answer.files);
    }
    const byKey = new Map(held.map((row) => [row.key, row]));
    const keep = new Set(plan.keep);
    const rows: ViewRow[] = [];
    const seen = new Set<string>();
    for (const key of plan.order) {
        if (seen.has(key)) {
            continue;
        }
        seen.add(key);
        const row = keep.has(key) ? byKey.get(key) : fetched.get(key);
        if (row !== undefined) {
            rows.push(row);
        }
    }
    return {
        rows,
        next,
        datasetToken,
        looked,
        kept: plan.keep.length,
        fetched: fetched.size,
        dropped: plan.drop.length,
    };
}

export function createViewReader(options: ViewReaderOptions): ViewReader {
    const { source, ref, timeZone } = options;
    const pages = options.pages ?? null;
    /** The drops as the run began: what it read after its dataset's or Space's drop is never stored. */
    let mark: ViewPagesMark | null = pages?.mark() ?? null;
    const now = options.now ?? Date.now;
    const onError = options.onError ?? (() => {});
    const timers = options.timers ?? GLOBAL_TIMERS;
    /**
     * The reads again `preparing` refusals wait for (the dataset's stamps being built after an
     * upgrade), one per kind of read: the view's (`open`), its next page (`more`) and a board
     * column's (`column`), each with how many came before it in a row: each waits longer, unless the
     * server said how long (`Retry-After`). A new read of that kind, a new run and `close` cancel it;
     * `pause` (the screen out of view) holds it until `resume`.
     */
    const stampRetries = new Map<StampRead, { handle: unknown; again: () => void }>();
    const stampAttempts = new Map<StampRead, number>();
    let paused = false;
    let state: ViewReadState = { ...INITIAL, viewId: options.viewId };
    let request: ViewRowsRequest | null = null;
    let listTag: string | null = null;
    let definitionTag: string | null = null;
    /** When the page shown was read from the server: its time once a later read fails. */
    let liveAt: number | null = null;
    /** Each open and reload is a new run: an answer from an earlier one is dropped. */
    let run = 0;
    /** Each column read: an answer to one a later read replaced is dropped. */
    let columnRun = 0;
    let closed = false;
    const listeners = new Set<() => void>();

    const set = (change: Partial<ViewReadState>) => {
        if (closed) {
            return;
        }
        state = { ...state, ...change };
        for (const listener of [...listeners]) {
            listener();
        }
    };

    const tagOf = (path: string) => source.tags?.get(path)?.etag ?? null;

    /**
     * Whether what the run read of `list`'s dataset may be stored: not when the dataset, or the
     * Space the list names for it, was dropped since the run began (that ends the run as a drop).
     */
    function storable(list: ViewListResponse) {
        if (pages === null || closed) {
            return false;
        }
        if (mark !== null && pages.droppedSince(mark, ref.datasetId, spaceOfList(list) ?? null)) {
            dropped({ why: 'dataset' });
            return false;
        }
        return true;
    }

    /** Cancels the read again of `which` kind, or every one; `fresh` also starts its waits over. */
    function cancelStampRetry(which?: StampRead, fresh = false) {
        for (const kind of which === undefined ? [...stampRetries.keys()] : [which]) {
            const pending = stampRetries.get(kind);
            if (pending !== undefined) {
                if (pending.handle !== null) {
                    timers.clear(pending.handle);
                }
                stampRetries.delete(kind);
            }
        }
        if (fresh) {
            for (const kind of which === undefined ? [...stampAttempts.keys()] : [which]) {
                stampAttempts.delete(kind);
            }
        }
    }

    /**
     * After a refused read of `which` kind: a `preparing` one is read again by itself (`again`),
     * after its wait, unless the reader is closed or out of view (then on `resume`); any other
     * outcome starts that kind's waits over. True when it was a stamp refusal.
     */
    function afterStamps(which: StampRead, failed: ViewSourceError | null, again: () => void): boolean {
        cancelStampRetry(which);
        const wait = stampWaitOf(failed);
        if (wait?.state !== 'preparing' || closed) {
            stampAttempts.delete(which);
            return wait !== null;
        }
        const attempt = stampAttempts.get(which) ?? 0;
        stampAttempts.set(which, attempt + 1);
        const entry = { handle: null as unknown, again };
        const fire = () => {
            // Out of view (`pause`), a wait that fires anyway reads nothing: `resume` reads it.
            if (paused || stampRetries.get(which) !== entry) {
                return;
            }
            stampRetries.delete(which);
            if (!closed) {
                again();
            }
        };
        entry.handle = paused ? null : timers.set(fire, stampRetryDelayMs(attempt, failed!.retryAfterSeconds));
        stampRetries.set(which, entry);
        return true;
    }

    /** The slots with `change`: each read touches its own only. */
    function slots(change: Partial<StampSlots>): { stamps: StampSlots } {
        return { stamps: { ...state.stamps, ...change } };
    }

    /** `columns` with this group's slot set to the refusal, or cleared (null). */
    function columnSlots(group: string | null, refusal: ViewSourceError | null): { stamps: StampSlots } {
        const { [columnSlot(group)]: _held, ...rest } = state.stamps.columns;
        return slots({ columns: refusal === null ? rest : { ...rest, [columnSlot(group)]: refusal } });
    }

    /** A new run: what an earlier one reads is dropped, and drops count from here. */
    function begin() {
        cancelStampRetry();
        mark = pages?.mark() ?? null;
        columnRun++;
        return ++run;
    }

    function keep() {
        const { list, definition, page, viewId } = state;
        if (pages === null || list === null || definition === null || page === null || viewId === null) {
            return;
        }
        if (request === null) {
            return;
        }
        if (!storable(list)) {
            return;
        }
        const stored: StoredViewPages = {
            v: 1,
            timeZone,
            request,
            list,
            listTag,
            definition,
            definitionTag,
            page,
            storedAt: now(),
        };
        pages.put(ref, viewId, stored).catch(onError);
    }

    /** Keeps the table's list, and records the dataset's Space it names: its pages may reach disk from then on. */
    function keepList(list: ViewListResponse) {
        if (pages === null || !storable(list)) {
            return;
        }
        const spaceId = spaceOfList(list);
        if (spaceId !== undefined) {
            pages.learn(ref.datasetId, spaceId).catch(onError);
        }
        pages.putList(ref, { v: 1, kind: 'list', list, listTag, storedAt: now() }).catch(onError);
    }

    /** Seeds the source's ETags with a stored copy's, so an unchanged list or definition is a 304. */
    function seed(stored: StoredViewPages, viewId: string) {
        const urls = viewUrls(ref);
        if (source.tags !== undefined) {
            if (stored.listTag !== null && source.tags.get(urls.list) === undefined) {
                source.tags.set(urls.list, stored.listTag, stored.list);
            }
            if (stored.definitionTag !== null && source.tags.get(urls.definition(viewId)) === undefined) {
                source.tags.set(urls.definition(viewId), stored.definitionTag, stored.definition);
            }
        }
    }

    /**
     * The list and the definition from the server, the view resolved; null when the run is over.
     * Nothing of it shows yet: `publish` puts it up with the rows read for it, so a definition
     * never shows over rows of another (a refresh whose rows fail keeps the whole old snapshot).
     */
    async function readHead(mine: number) {
        const urls = viewUrls(ref);
        const list = await source.list(ref);
        const listTagRead = tagOf(urls.list);
        if (mine !== run) {
            return null;
        }
        keepList(list);
        const viewId = state.viewId ?? list.lastUsedViewId;
        const definition = await source.definition(ref, viewId);
        const definitionTagRead = tagOf(urls.definition(viewId));
        return mine === run
            ? { list, viewId, definition, listTag: listTagRead, definitionTag: definitionTagRead }
            : null;
    }

    type Head = NonNullable<Awaited<ReturnType<typeof readHead>>>;

    /** The head and what it reads, shown together: the state change, its tags kept with it. */
    function publish(head: Head, change: Partial<ViewReadState>) {
        listTag = head.listTag;
        definitionTag = head.definitionTag;
        if (change.page !== undefined && change.page !== null) {
            liveAt = now();
        }
        set({
            viewId: head.viewId,
            list: head.list,
            definition: head.definition,
            ...change,
            ...slots({ first: null }),
        });
    }

    /**
     * A rows or index read the server refused for the view's layout (`400
     * dataspace.view_layout_unsupported`): the view opens with its head, on the web for its rows,
     * as one whose layout the list leaves out does. True when it was that refusal.
     */
    function layoutRefused(mine: number, head: Head, error: unknown): boolean {
        if (!(error instanceof ViewSourceError) || error.kind !== 'layout') {
            return false;
        }
        if (mine === run) {
            request = null;
            publish(head, { page: null, from: 'live', opening: false, unavailable: 'layout', error: null });
        }
        return true;
    }

    /** The first page, from the server, shown with its head. */
    async function readFirst(mine: number, head: Head, first: ViewRowsRequest) {
        let page: ViewRowsPage;
        try {
            page = await source.rows(ref, head.viewId, first);
        } catch (error) {
            if (layoutRefused(mine, head, error)) {
                return;
            }
            throw error;
        }
        sameVersion(page, head.definition.view.version);
        if (mine === run) {
            request = first;
            publish(head, {
                unavailable: null,
                page,
                from: 'live',
                storedAt: null,
                opening: false,
                more: 'idle',
                error: null,
                reconciled: null,
            });
            keep();
        }
    }

    /** The head read, then the rows: reconciled from `stored` when it can be, else the first page. */
    async function readLive(mine: number, stored: StoredViewPages | null) {
        const head = await readHead(mine);
        if (head === null) {
            return;
        }
        const { list, viewId, definition } = head;
        const effective = effectiveOf(definition);
        const unavailable = unavailableOf(source, list, effective);
        if (unavailable !== null) {
            request = null;
            publish(head, { page: null, from: 'live', opening: false, unavailable, error: null });
            return;
        }
        const layout = readViewDefinition(effective, 'phone').layout;
        const first = options.request(effective, layout);
        const reconcilable =
            stored !== null &&
            stored.page.rows.length > 0 &&
            sameJson(stored.request, first) &&
            sameDefinition(stored.definition, definition) &&
            // A grouped view sends a multi-value row once per group, which the index doesn't say.
            (effective.query.groupBy ?? []).length === 0 &&
            // A board's index reads one column at a time, and its columns' counts are the first page's.
            layout !== 'board';
        if (!reconcilable) {
            await readFirst(mine, head, first);
            return;
        }
        let result: Awaited<ReturnType<typeof reconcileRows>>;
        try {
            result = await reconcileRows(source, ref, viewId, first, stored.page.rows, definition.view.version);
        } catch (error) {
            const failed = asError(error);
            if (layoutRefused(mine, head, failed)) {
                return;
            }
            // An index the server can't give (no stamps, too long a key): read the view again.
            if (failed.kind === 'no-stamps' || failed.kind === 'too-large') {
                await readFirst(mine, head, first);
                return;
            }
            throw failed;
        }
        if (mine !== run) {
            return;
        }
        let meta: ViewRowsPage = stored.page;
        // Totals and groups count every matching row, rows past the stored ones too, which the index
        // as deep as the copy can't see: a view that has them reads its first page's again on every
        // reopen online, so a copy shown as live never carries an old total.
        const aggregates =
            stored.page.totals !== undefined ||
            stored.page.groups !== undefined ||
            Object.keys(effective.totals ?? {}).length > 0;
        const answered = new Set(Object.keys(result.looked.users));
        if (aggregates) {
            const fresh = await source.rows(ref, viewId, first);
            sameVersion(fresh, definition.view.version);
            if (mine !== run) {
                return;
            }
            for (const id of Object.keys(fresh.users)) {
                answered.add(id);
            }
            meta = {
                ...fresh,
                users: { ...stored.page.users, ...fresh.users },
                files: { ...stored.page.files, ...fresh.files },
            };
        }
        // People are the workspace's, not the rows': a rename or a deactivation moves no row's stamp,
        // so everyone the kept rows name is looked up again.
        const people = await readPeople(Object.keys(meta.users).filter((id) => !answered.has(id)));
        if (mine !== run) {
            return;
        }
        request = first;
        publish(head, {
            unavailable: null,
            page: {
                ...withTotal(meta, aggregates, result),
                rows: result.rows,
                next: result.next,
                datasetToken: result.datasetToken ?? meta.datasetToken,
                users: { ...meta.users, ...people, ...result.looked.users },
                files: { ...meta.files, ...result.looked.files },
            },
            from: 'live',
            storedAt: null,
            opening: false,
            more: 'idle',
            error: null,
            reconciled: { kept: result.kept, fetched: result.fetched, dropped: result.dropped },
        });
        keep();
    }

    /**
     * The people `ids` name now (deactivated ones too). No answer fails the run, so the copy stays
     * a copy; a server that refuses or lacks the lookup leaves the stored names.
     */
    async function readPeople(ids: readonly string[]): Promise<Record<string, ViewUser>> {
        if (ids.length === 0) {
            return {};
        }
        try {
            return (await source.lookupPeople(ids)).users;
        } catch (error) {
            const failed = asError(error);
            if (failed.kind === 'offline' || failed.kind === 'failed') {
                throw failed;
            }
            onError(failed);
            return {};
        }
    }

    async function failedRun(mine: number, error: unknown) {
        if (mine !== run) {
            return;
        }
        const failed = asError(error);
        // The first page's slot: this refusal when it is one of the stamps', else none.
        set(slots({ first: stampWaitOf(failed) === null ? null : failed }));
        if (lostDataset(failed)) {
            // The person no longer reads the dataset: every view of it goes, and nothing of it shows.
            pages?.dropDataset(ref.datasetId).catch(onError);
            set({
                list: null,
                definition: null,
                page: null,
                from: 'none',
                storedAt: null,
                reconciled: null,
                ...NO_COLUMN,
            });
        } else if (failed.kind === 'gone' && state.viewId !== null) {
            // This view alone was deleted.
            pages?.drop(ref, state.viewId).catch(onError);
            set({ page: null, from: 'none', storedAt: null, ...NO_COLUMN });
        }
        if (failed.kind === 'analytical' || failed.kind === 'layout') {
            // Not an error: the view opens with its definition, on the web for its rows.
            request = null;
            set({ opening: false, unavailable: failed.kind, page: null, error: null, ...NO_COLUMN });
            return;
        }
        // A stored copy stays shown, with its time, whatever the read said (offline, the server away);
        // so does a live page a refresh couldn't replace, now as a copy of when it was read.
        if (state.from === 'live' && state.page !== null) {
            set({ from: 'stored', storedAt: liveAt ?? now() });
        }
        set({ opening: false, error: failed });
        // The dataset's stamps are being prepared: read again by itself, as the web does, until it
        // answers otherwise. Lack of disk space (`no-space`) waits for the person's pull.
        afterStamps('open', failed, () => {
            if (mine === run) {
                void openRun(true);
            }
        });
    }

    /** The list, the definition and the first page, fresh from the server, shown together. */
    async function readFresh(mine: number) {
        const head = await readHead(mine);
        if (head === null) {
            return;
        }
        const effective = effectiveOf(head.definition);
        const unavailable = unavailableOf(source, head.list, effective);
        if (unavailable !== null) {
            request = null;
            publish(head, { page: null, from: 'live', opening: false, unavailable, error: null });
            return;
        }
        await readFirst(mine, head, options.request(effective, readViewDefinition(effective, 'phone').layout));
    }

    /**
     * A run's read, then its end: rows of another version than their definition (the view saved
     * between the two reads), or a reconcile's index cursor the server calls stale, read the
     * definition and the first page again, once; still apart, what shows stays, as a copy.
     */
    async function settle(mine: number, read: () => Promise<void>) {
        try {
            await read();
        } catch (error) {
            if (!isMoved(error) || mine !== run) {
                await failedRun(mine, error);
                return;
            }
            try {
                await readFresh(mine);
            } catch (again) {
                await failedRun(mine, again);
            }
        }
    }

    async function reload() {
        const mine = begin();
        cancelStampRetry(undefined, true);
        set({ opening: true, more: 'idle', error: null, ...NO_COLUMN, stamps: NO_STAMPS });
        await settle(mine, () => readFresh(mine));
    }

    /**
     * The stored copy dropped under the reader (its Space or dataset lost, by this reader or
     * another, or the workspace's list; or this view deleted): whatever it read stops, nothing of
     * it shows, and the screen says the loss as a refused read does.
     */
    function dropped(drop: ViewPagesDrop) {
        if (closed || (drop.why === 'view' && drop.viewId !== state.viewId)) {
            return;
        }
        cancelStampRetry();
        run++;
        columnRun++;
        request = null;
        const shown = state.error;
        const error =
            shown !== null && (lostDataset(shown) || shown.kind === 'gone')
                ? shown
                : new ViewSourceError(
                      'gone',
                      'This view’s copy was dropped: the person no longer reads it.',
                      404,
                      drop.why === 'view' ? VIEW_GONE : COPY_DROPPED,
                  );
        const cleared =
            drop.why === 'view'
                ? { page: null }
                : { list: null, definition: null, page: null, unavailable: null, reconciled: null };
        set({
            ...cleared,
            ...NO_COLUMN,
            from: 'none',
            storedAt: null,
            opening: false,
            more: 'idle',
            error,
            stamps: NO_STAMPS,
        });
    }
    const unwatch = pages?.watch(ref, dropped) ?? (() => {});

    /**
     * Whether a stored copy was read for the days this reader asks for: a calendar's copy of another
     * range (the person moved to another week, then closed the view) isn't shown under this one.
     * Every other layout reads no range, so its copy always matches.
     */
    function sameSpan(copy: StoredViewPages): boolean {
        const effective = effectiveOf(copy.definition);
        const wanted = options.request(effective, readViewDefinition(effective, 'phone').layout);
        return sameJson(copy.request.range ?? null, wanted.range ?? null);
    }

    /**
     * The stored copy, then the server. `retrying` is the read again of a view whose stamps are
     * being prepared: what shows stays up, its refusal with it, until the answer replaces it.
     */
    async function openRun(retrying: boolean) {
        const mine = begin();
        if (!retrying) {
            cancelStampRetry(undefined, true);
        }
        // The pages and columns read before go: so do their slots. A read again by itself keeps the
        // first page's refusal up until its answer replaces it.
        set({
            opening: true,
            more: 'idle',
            ...(retrying ? {} : { error: null }),
            ...NO_COLUMN,
            stamps: { ...NO_STAMPS, first: retrying ? state.stamps.first : null },
        });
        let stored: StoredViewPages | null = null;
        try {
            if (pages !== null) {
                let viewId = state.viewId;
                let storedList = null;
                if (viewId === null) {
                    storedList = await pages.readList(ref);
                    viewId = storedList?.list.lastUsedViewId ?? null;
                }
                const copy = viewId === null ? null : await pages.read(ref, viewId);
                if (mine !== run) {
                    return;
                }
                if (copy !== null && viewId !== null && copy.timeZone === timeZone && sameSpan(copy)) {
                    stored = copy;
                    seed(copy, viewId);
                    listTag = copy.listTag;
                    definitionTag = copy.definitionTag;
                    request = copy.request;
                    set({
                        viewId,
                        list: copy.list,
                        definition: copy.definition,
                        page: copy.page,
                        from: 'stored',
                        storedAt: copy.storedAt,
                    });
                } else if (storedList !== null) {
                    set({ list: storedList.list });
                }
            }
        } catch (error) {
            // A copy that can't be read is no copy: the server's answer comes next.
            onError(error);
        }
        await settle(mine, () => readLive(mine, stored));
    }

    const reader: ViewReader = {
        state: () => state,
        subscribe(listener) {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
        open: () => openRun(false),
        reload,
        async more() {
            const { page, viewId, more, opening } = state;
            // Nothing past the first page while the view opens again: that read replaces the pages.
            if (
                opening ||
                page === null ||
                page.next === null ||
                viewId === null ||
                request === null ||
                more === 'loading'
            ) {
                return;
            }
            const mine = run;
            cancelStampRetry('more');
            set({ more: 'loading' });
            try {
                const next = await source.rows(ref, viewId, laterRequest(request, page.next));
                if (state.definition !== null) {
                    // A later page of another version is a cursor the view outlived.
                    sameVersion(next, state.definition.view.version);
                }
                if (mine !== run || state.page !== page) {
                    return;
                }
                set({ page: appendPage(page, next), more: 'idle', ...slots({ more: null }) });
                stampAttempts.delete('more');
                keep();
            } catch (error) {
                const failed = asError(error);
                if (mine !== run) {
                    return;
                }
                if (failed.kind === 'cursor-stale') {
                    // The view changed since its first page: its definition and rows again, together.
                    set({ more: 'idle' });
                    await reload();
                    return;
                }
                if (
                    lostDataset(failed) ||
                    failed.kind === 'gone' ||
                    failed.kind === 'layout' ||
                    failed.kind === 'analytical'
                ) {
                    // Access lost, the view deleted, or its layout refused, past the first page: the
                    // same as on it (a refused layout opens on the web, with no rows).
                    set({ more: 'idle' });
                    await failedRun(mine, failed);
                    return;
                }
                // A stamp refusal goes in the later pages' slot alone; any other failure is the reader's
                // error, as before, and clears that slot.
                const stamps = stampWaitOf(failed) !== null;
                set({
                    more: 'failed',
                    ...(stamps ? {} : { error: failed }),
                    ...slots({ more: stamps ? failed : null }),
                });
                // A later page the stamps aren't ready for: read again by itself, as the first page.
                afterStamps('more', failed, () => {
                    if (mine === run) {
                        void reader.more();
                    }
                });
            }
        },
        async column(group, cursor) {
            const { page, viewId, definition, opening } = state;
            // Only under a first page read for its definition: while the view opens again, that read
            // replaces the columns too.
            if (opening || page === null || viewId === null || definition === null || request === null) {
                return;
            }
            const mine = run;
            const asked = ++columnRun;
            cancelStampRetry('column');
            // Only the column read now is shown: another column's slot goes with its read.
            const own = state.stamps.columns[columnSlot(group)];
            set({
                columnRead: { key: group, state: 'loading' },
                ...slots({ columns: own === undefined ? {} : { [columnSlot(group)]: own } }),
            });
            try {
                const answer = await source.rows(ref, viewId, columnRequest(request, group, cursor));
                // Cards of another version than the board shown are a view the column outlived.
                sameVersion(answer, definition.view.version);
                if (mine !== run || asked !== columnRun) {
                    return;
                }
                const held = cursor !== undefined && state.column?.key === group ? state.column : null;
                const seen = new Set(held?.rows.map(rowId));
                set({
                    column: {
                        key: group,
                        rows: [...(held?.rows ?? []), ...answer.rows.filter((row) => !seen.has(rowId(row)))],
                        next: answer.next,
                        users: { ...held?.users, ...answer.users },
                        files: { ...held?.files, ...answer.files },
                        truncated: answer.truncated,
                    },
                    columnRead: null,
                    ...columnSlots(group, null),
                });
                stampAttempts.delete('column');
            } catch (error) {
                const failed = asError(error);
                if (mine !== run || asked !== columnRun) {
                    return;
                }
                if (isMoved(failed)) {
                    // The view changed since its first page: its definition, rows and columns again.
                    set(NO_COLUMN);
                    await reload();
                    return;
                }
                if (
                    lostDataset(failed) ||
                    failed.kind === 'gone' ||
                    failed.kind === 'layout' ||
                    failed.kind === 'analytical'
                ) {
                    // Access lost, the view deleted, or its layout refused: as on the first page.
                    set(NO_COLUMN);
                    await failedRun(mine, failed);
                    return;
                }
                // The column's own slot: a stamp refusal, said over the board (the progress, or the disk
                // short of space), else none, since any other failure replaces what its earlier read
                // said. A `preparing` one is read again by itself.
                set({
                    columnRead: { key: group, state: 'failed' },
                    ...columnSlots(group, stampWaitOf(failed) === null ? null : failed),
                });
                afterStamps('column', failed, () => {
                    if (mine === run && asked === columnRun) {
                        void reader.column(group, cursor);
                    }
                });
            }
        },
        patchRow(row, names = {}) {
            const { page, column } = state;
            if (page === null) {
                return;
            }
            const patched = (rows: readonly ViewRow[]) =>
                rows.map((r) =>
                    r.key === row.key ? { ...row, ...(r.group === undefined ? {} : { group: r.group }) } : r,
                );
            if (column !== null && column.rows.some((r) => r.key === row.key)) {
                // A card the column's own read holds: the written row in its place there too.
                set({
                    column: {
                        ...column,
                        rows: patched(column.rows),
                        users: { ...column.users, ...names.users },
                        files: { ...column.files, ...names.files },
                    },
                });
            }
            set({
                page: {
                    ...page,
                    rows: page.rows.map((r) =>
                        r.key === row.key ? { ...row, ...(r.group === undefined ? {} : { group: r.group }) } : r,
                    ),
                    users: { ...page.users, ...names.users },
                    files: { ...page.files, ...names.files },
                },
            });
            keep();
        },
        async written(row, names) {
            reader.patchRow(row, names);
            await reader.open();
        },
        pause() {
            paused = true;
            for (const pending of stampRetries.values()) {
                if (pending.handle !== null) {
                    timers.clear(pending.handle);
                    pending.handle = null;
                }
            }
        },
        resume(options) {
            if (!paused || closed) {
                return false;
            }
            paused = false;
            const held = [...stampRetries.values()];
            stampRetries.clear();
            if (options?.drop === true) {
                return false;
            }
            for (const pending of held) {
                pending.again();
            }
            return held.length > 0;
        },
        close() {
            closed = true;
            cancelStampRetry();
            run++;
            unwatch();
            listeners.clear();
        },
    };
    return reader;
}

/** A table's views as the dataset's screen lists them: the server's, else the stored copy. */
export interface ViewListRead {
    readonly list: ViewListResponse | null;
    readonly from: 'live' | 'stored' | 'none';
    readonly storedAt: number | null;
    readonly error: ViewSourceError | null;
}

/**
 * Reads a table's list of views and keeps it, with the dataset's Space it names (`learn`); when
 * the server doesn't answer, the stored copy (offline, with its time). A server without the
 * routes shows none, whatever is stored, and a dataset the person no longer reads drops every
 * stored view of it. An answer to a read that began before its dataset or Space was dropped is
 * neither kept nor shown.
 */
export async function readViewList(
    source: ViewSource,
    pages: ViewPages | null,
    ref: TableRef,
    now: () => number = Date.now,
): Promise<ViewListRead> {
    const mark = pages?.mark() ?? null;
    try {
        const list = await source.list(ref);
        if (pages !== null && mark !== null) {
            const spaceId = spaceOfList(list);
            const droppedRead = (): ViewListRead => ({
                list: null,
                from: 'none',
                storedAt: null,
                error: new ViewSourceError(
                    'gone',
                    'This dataset’s views were dropped while they were read: the person no longer reads them.',
                    404,
                    COPY_DROPPED,
                ),
            });
            const dropped = () => pages.droppedSince(mark, ref.datasetId, spaceId ?? null);
            if (dropped()) {
                return droppedRead();
            }
            // A drop can land while the record or the list is being written: what this read
            // stored for the dataset is taken back, and the loss shows.
            if (spaceId !== undefined) {
                await pages.learn(ref.datasetId, spaceId);
                if (dropped()) {
                    await pages.dropDataset(ref.datasetId);
                    return droppedRead();
                }
            }
            const listTag = source.tags?.get(viewUrls(ref).list)?.etag ?? null;
            await pages.putList(ref, { v: 1, kind: 'list', list, listTag, storedAt: now() });
            if (dropped()) {
                await pages.dropDataset(ref.datasetId);
                return droppedRead();
            }
        }
        return { list, from: 'live', storedAt: null, error: null };
    } catch (error) {
        const failed = asError(error);
        if (pages === null || failed.kind === 'not-served') {
            return { list: null, from: 'none', storedAt: null, error: failed };
        }
        if (lostDataset(failed)) {
            await pages.dropDataset(ref.datasetId);
            return { list: null, from: 'none', storedAt: null, error: failed };
        }
        const stored = await pages.readList(ref);
        return stored === null
            ? { list: null, from: 'none', storedAt: null, error: failed }
            : { list: stored.list, from: 'stored', storedAt: stored.storedAt, error: failed };
    }
}
