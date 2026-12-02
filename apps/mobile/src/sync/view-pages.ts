import type {
    ViewDefinitionResponse,
    ViewListResponse,
    ViewRowsPage,
    ViewRowsRequest,
} from '@socio/shared/dataset-views/contract';

import type { SqlConnection, SqlStatements } from '../data';
import type { AuthedFetch } from '../net/authed-fetch';

import { createBoundedStore } from './bounded-kind';
import type { TableRef } from './view-source';

// A dataset view's stored pages (CB-469 step 8), so a view opens offline as it
// was last read: the table's list and the view's definition with their ETags,
// the first page's request, and every page read so far merged into one
// (`page`: the first page's groups, totals and fields, every row in view
// order, the names and files of all of them, the last page's `next`).
// - One bounded kind (bounded-kind.ts) whose every key is local, so nothing
//   reads the network by itself: the reader (view-reader.ts) reads the routes
//   and `put`s what it read; a reopen reconciles the rows by the view's index.
// - Keyed by the dataset, the table and the view (`viewPagesKey`), so a
//   dataset the person no longer reads drops every view of it (`dropDataset`).
// - A copy over 4 MB never reaches disk (the bounded kind's item limit).
// No React Native: tests/sync runs it under Node.

export const VIEW_PAGES_KIND = 'view-pages';
/** Views kept on disk at most. */
export const VIEW_PAGES_KEPT = 60;
/** About how many characters of pages are kept on disk at most. */
export const VIEW_PAGES_CHARS = 20_000_000;

/** A view as the phone last read it. */
export interface StoredViewPages {
    readonly v: 1;
    /** The zone its rows were read in: a copy read in another is read again. */
    readonly timeZone: string;
    /** The first page's read, as sent (no cursor). */
    readonly request: ViewRowsRequest;
    readonly list: ViewListResponse;
    readonly listTag: string | null;
    readonly definition: ViewDefinitionResponse;
    readonly definitionTag: string | null;
    /** Every page read, merged: the first page's metadata, every row, the last `next`. */
    readonly page: ViewRowsPage;
    /** When the phone stored it, by its own clock. */
    readonly storedAt: number;
}

const part = (text: string) => encodeURIComponent(text);

/** A table's list of views as the phone last read it: what the dataset's screen shows offline. */
export interface StoredViewList {
    readonly v: 1;
    readonly kind: 'list';
    readonly list: ViewListResponse;
    readonly listTag: string | null;
    readonly storedAt: number;
}

/** The prefix of every view of a dataset. */
export const viewPagesDataset = (datasetId: string) => `${part(datasetId)}/`;

/** A view's key: its dataset, table and id, each encoded and ended by `/`, so one key is never another's prefix. */
export const viewPagesKey = (ref: TableRef, viewId: string) =>
    `${viewPagesDataset(ref.datasetId)}${part(ref.table)}/${part(viewId)}/`;

/** A table's list's key: the table's prefix with no view (a view's key always has one). */
export const viewListKey = (ref: TableRef) => `${viewPagesDataset(ref.datasetId)}${part(ref.table)}/`;

type Stored = StoredViewPages | StoredViewList;

const isList = (stored: Stored): stored is StoredViewList => 'kind' in stored && stored.kind === 'list';

function checkList(body: unknown): StoredViewList | null {
    const stored = body as Partial<StoredViewList> | null;
    return stored !== null &&
        typeof stored === 'object' &&
        stored.v === 1 &&
        stored.kind === 'list' &&
        typeof stored.list === 'object' &&
        stored.list !== null &&
        Array.isArray(stored.list.views)
        ? (stored as StoredViewList)
        : null;
}

function checkStored(body: unknown): StoredViewPages | null {
    const stored = body as Partial<StoredViewPages> | null;
    return stored !== null &&
        typeof stored === 'object' &&
        stored.v === 1 &&
        typeof stored.timeZone === 'string' &&
        typeof stored.page === 'object' &&
        stored.page !== null &&
        Array.isArray(stored.page.rows) &&
        typeof stored.definition === 'object' &&
        typeof stored.list === 'object'
        ? (stored as StoredViewPages)
        : null;
}

export interface ViewPages {
    /** The stored copy, from disk alone; null when there is none. */
    read(ref: TableRef, viewId: string): Promise<StoredViewPages | null>;
    /** Keeps a view's pages (in memory, then on disk). */
    put(ref: TableRef, viewId: string, stored: StoredViewPages): Promise<void>;
    /** The table's stored list of views, from disk alone. */
    readList(ref: TableRef): Promise<StoredViewList | null>;
    putList(ref: TableRef, stored: StoredViewList): Promise<void>;
    /** Drops one view's copy (it is gone). */
    drop(ref: TableRef, viewId: string): Promise<void>;
    /** Drops every view of a dataset the person no longer reads. */
    dropDataset(datasetId: string): Promise<void>;
    flush(): Promise<void>;
    close(): Promise<void>;
}

export interface ViewPagesOptions {
    readonly db: SqlConnection;
    readonly fetch: AuthedFetch;
    readonly signal?: AbortSignal;
    readonly onError?: (error: unknown) => void;
    readonly now?: () => number;
}

export function createViewPages(options: ViewPagesOptions): ViewPages {
    const store = createBoundedStore<Stored>({
        definition: {
            name: VIEW_PAGES_KIND,
            format: 1,
            bounds: { items: VIEW_PAGES_KEPT, chars: VIEW_PAGES_CHARS },
            path: (key) => `view-pages:${key}`,
            parse: (path, body) => {
                const stored = checkList(body) ?? checkStored(body);
                if (stored === null) {
                    throw new TypeError(`${path} holds no stored view.`);
                }
                return stored;
            },
            version: (stored) => stored.storedAt,
        },
        db: options.db,
        fetch: options.fetch,
        signal: options.signal,
        // Every key is local: the bounded kind never reads one; the reader asks and puts.
        isLocal: () => true,
        onError: options.onError,
        now: options.now,
    });
    const drop = (prefix: string, within?: (statements: (tx: SqlStatements) => Promise<void>) => Promise<void>) =>
        store.dropPrefix(prefix, within);
    return {
        async read(ref, viewId) {
            const item = await store.preload(viewPagesKey(ref, viewId));
            const value = item.state.value;
            return value === null || isList(value) ? null : checkStored(value);
        },
        put: (ref, viewId, stored) => store.put(viewPagesKey(ref, viewId), stored),
        async readList(ref) {
            const item = await store.preload(viewListKey(ref));
            return checkList(item.state.value);
        },
        putList: (ref, stored) => store.put(viewListKey(ref), stored),
        // Each part is encoded and ended by `/`, so the key is no other key's prefix.
        drop: (ref, viewId) => drop(viewPagesKey(ref, viewId)),
        dropDataset: (datasetId) => drop(viewPagesDataset(datasetId)),
        flush: () => store.flush(),
        close: () => store.close(),
    };
}
