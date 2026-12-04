import {
    type RowLookup,
    sameJson,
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

import type { StoredViewPages, ViewPages, ViewPagesDrop, ViewPagesMark, ViewPlace } from './view-pages';
import { type TableRef, type ViewSource, ViewSourceError, viewUrls } from './view-source';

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
// - Servers at step 8 read rows of the table layout only (`LIVE_LAYOUTS`), and
//   of no analytical table: those open with their definition and say so,
//   rather than ask for rows the server refuses.
// No React Native: tests/sync runs it under Node.

/** The layouts whose rows a workspace serves (step 8: the table). The fixtures read every one. */
export const LIVE_LAYOUTS: readonly string[] = ['table'];

/** Why a view's rows aren't read on the phone: an analytical table, or a layout the server doesn't read yet. */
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
}

export interface ViewReaderOptions {
    readonly source: ViewSource;
    /** The stored pages, or none (the dev preview's fixtures keep nothing). */
    readonly pages?: ViewPages | null;
    readonly ref: TableRef;
    /**
     * The Space the table was opened in (null: the Private group, or a link that named none): where
     * a stored copy is looked for. What the reader stores goes under the Space the server's list
     * names for the dataset (`dataset.spaceId`), never this one.
     */
    readonly spaceId: string | null;
    /** The view to read; null opens the table's last-used one. */
    readonly viewId: string | null;
    /** The device's zone: a stored copy read in another is read again. */
    readonly timeZone: string;
    /** The first page's read for a definition (`firstRequest`, src/shell/dataset-view.ts). */
    readonly request: (view: ViewDefinition, layout: ViewLayout) => ViewRowsRequest;
    readonly now?: () => number;
    readonly onError?: (error: unknown) => void;
}

export interface ViewReader {
    state(): ViewReadState;
    subscribe(listener: () => void): () => void;
    /** The stored copy, then the server: reconciled when it can be, else the first page. */
    open(): Promise<void>;
    /** The list, the definition and the first page again, from the server (after a draft, a save). */
    reload(): Promise<void>;
    /** The next page, appended; a stale cursor reopens the view from the top. */
    more(): Promise<void>;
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
    close(): void;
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
};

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
const VIEW_GONE = 'dataspace.view_not_found';
/** The code of a stored copy dropped under an open reader (its Space or dataset lost). */
export const COPY_DROPPED = 'view_pages_dropped';

/**
 * A read that says the person lost the dataset: a 403, or a 404 the data routes coded for anything
 * but the view itself (`dataspace.dataset_not_found`, a table gone). Its stored views all go.
 */
export const lostDataset = (error: Pick<ViewSourceError, 'kind' | 'code'>) =>
    error.kind === 'refused' || (error.kind === 'gone' && error.code !== VIEW_GONE);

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
    list: Pick<ViewListResponse, 'table'>,
    view: Pick<ViewDefinition, 'layout'>,
): ViewUnavailable | null {
    if (!source.live) {
        return null;
    }
    if (list.table.analytical) {
        return 'analytical';
    }
    return LIVE_LAYOUTS.includes(view.layout) ? null : 'layout';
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
    /** Where the copy is: the route's Space until the server's list names the dataset's own. */
    let place: ViewPlace = { datasetId: ref.datasetId, table: ref.table, spaceId: options.spaceId };
    const pages = options.pages ?? null;
    /** The drops as the run began: what it read after its place's drop is never stored. */
    let mark: ViewPagesMark | null = pages?.mark() ?? null;
    const now = options.now ?? Date.now;
    const onError = options.onError ?? (() => {});
    let state: ViewReadState = { ...INITIAL, viewId: options.viewId };
    let request: ViewRowsRequest | null = null;
    let listTag: string | null = null;
    let definitionTag: string | null = null;
    /** When the page shown was read from the server: its time once a later read fails. */
    let liveAt: number | null = null;
    /** Each open and reload is a new run: an answer from an earlier one is dropped. */
    let run = 0;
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
     * Where a copy of `list`'s dataset is stored: the Space the server names for it, so losing
     * that Space drops it however the dataset was opened. Null stores nothing (no store, a list
     * that names no Space, or a drop of that place since the run began, which then ends the run).
     */
    function storeAt(list: ViewListResponse): ViewPlace | null {
        const spaceId = (list.dataset as { spaceId?: unknown } | undefined)?.spaceId;
        if (pages === null || closed || (spaceId !== null && typeof spaceId !== 'string')) {
            return null;
        }
        const at: ViewPlace = { datasetId: ref.datasetId, table: ref.table, spaceId };
        if (mark !== null && pages.droppedSince(mark, at)) {
            dropped({ why: 'dataset' });
            return null;
        }
        if (at.spaceId !== place.spaceId) {
            // Its drops are told to this reader from now on.
            unwatch();
            place = at;
            unwatch = pages.watch(place, dropped);
        }
        return at;
    }

    /** A new run: what an earlier one reads is dropped, and drops count from here. */
    function begin() {
        mark = pages?.mark() ?? null;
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
        const at = storeAt(list);
        if (at === null) {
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
        pages.put(at, viewId, stored).catch(onError);
    }

    function keepList(list: ViewListResponse) {
        const at = storeAt(list);
        if (pages !== null && at !== null) {
            pages.putList(at, { v: 1, kind: 'list', list, listTag, storedAt: now() }).catch(onError);
        }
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
        set({ viewId: head.viewId, list: head.list, definition: head.definition, ...change });
    }

    /** The first page, from the server, shown with its head. */
    async function readFirst(mine: number, head: Head, first: ViewRowsRequest) {
        const page = await source.rows(ref, head.viewId, first);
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
        const first = options.request(effective, readViewDefinition(effective, 'phone').layout);
        const reconcilable =
            stored !== null &&
            stored.page.rows.length > 0 &&
            sameJson(stored.request, first) &&
            sameDefinition(stored.definition, definition) &&
            // A grouped view sends a multi-value row once per group, which the index doesn't say.
            (effective.query.groupBy ?? []).length === 0;
        if (!reconcilable) {
            await readFirst(mine, head, first);
            return;
        }
        let result: Awaited<ReturnType<typeof reconcileRows>>;
        try {
            result = await reconcileRows(source, ref, viewId, first, stored.page.rows, definition.view.version);
        } catch (error) {
            const failed = asError(error);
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
                ...meta,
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
        if (lostDataset(failed)) {
            // The person no longer reads the dataset: every view of it goes, and nothing of it shows.
            pages?.dropDataset(ref.datasetId).catch(onError);
            set({ list: null, definition: null, page: null, from: 'none', storedAt: null, reconciled: null });
        } else if (failed.kind === 'gone' && state.viewId !== null) {
            // This view alone was deleted.
            pages?.drop(place, state.viewId).catch(onError);
            set({ page: null, from: 'none', storedAt: null });
        }
        if (failed.kind === 'analytical') {
            set({ opening: false, unavailable: 'analytical', page: null, error: null });
            return;
        }
        // A stored copy stays shown, with its time, whatever the read said (offline, the server away);
        // so does a live page a refresh couldn't replace, now as a copy of when it was read.
        if (state.from === 'live' && state.page !== null) {
            set({ from: 'stored', storedAt: liveAt ?? now() });
        }
        set({ opening: false, error: failed });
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
        set({ opening: true, more: 'idle', error: null });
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
        run++;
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
        set({ ...cleared, from: 'none', storedAt: null, opening: false, more: 'idle', error });
    }
    let unwatch = pages?.watch(place, dropped) ?? (() => {});

    const reader: ViewReader = {
        state: () => state,
        subscribe(listener) {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
        async open() {
            const mine = begin();
            set({ opening: true, more: 'idle', error: null });
            let stored: StoredViewPages | null = null;
            try {
                if (pages !== null) {
                    let viewId = state.viewId;
                    let storedList = null;
                    if (viewId === null) {
                        storedList = await pages.readList(place);
                        viewId = storedList?.list.lastUsedViewId ?? null;
                    }
                    const copy = viewId === null ? null : await pages.read(place, viewId);
                    if (mine !== run) {
                        return;
                    }
                    if (copy !== null && viewId !== null && copy.timeZone === timeZone) {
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
        },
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
                set({ page: appendPage(page, next), more: 'idle' });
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
                if (lostDataset(failed) || failed.kind === 'gone') {
                    // Access lost, or the view deleted, past the first page: the same as on it.
                    set({ more: 'idle' });
                    await failedRun(mine, failed);
                    return;
                }
                set({ more: 'failed', error: failed });
            }
        },
        patchRow(row, names = {}) {
            const { page } = state;
            if (page === null) {
                return;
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
        close() {
            closed = true;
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
 * Reads a table's list of views and keeps it, under the Space the list names for the dataset
 * (`ref.spaceId`, the route's, is only where a stored copy is looked for); when the server doesn't
 * answer, the stored copy (offline, with its time). A server without the routes shows none,
 * whatever is stored, and a dataset the person no longer reads drops every stored view of it. An
 * answer to a read that began before its dataset or Space was dropped is neither kept nor shown.
 */
export async function readViewList(
    source: ViewSource,
    pages: ViewPages | null,
    ref: ViewPlace,
    now: () => number = Date.now,
): Promise<ViewListRead> {
    const mark = pages?.mark() ?? null;
    try {
        const list = await source.list(ref);
        if (pages !== null && mark !== null) {
            const spaceId = (list.dataset as { spaceId?: unknown } | undefined)?.spaceId;
            const at: ViewPlace | null =
                spaceId === null || typeof spaceId === 'string'
                    ? { datasetId: ref.datasetId, table: ref.table, spaceId }
                    : null;
            if (pages.droppedSince(mark, ref) || (at !== null && pages.droppedSince(mark, at))) {
                const dropped = new ViewSourceError(
                    'gone',
                    'This dataset’s views were dropped while they were read: the person no longer reads them.',
                    404,
                    COPY_DROPPED,
                );
                return { list: null, from: 'none', storedAt: null, error: dropped };
            }
            if (at !== null) {
                const listTag = source.tags?.get(viewUrls(ref).list)?.etag ?? null;
                await pages.putList(at, { v: 1, kind: 'list', list, listTag, storedAt: now() });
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
