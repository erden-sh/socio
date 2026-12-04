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
// - Keyed by the dataset's Space as the server's list names it, whatever
//   route opened it (the Private group's is empty), the dataset, the table and the view (`viewPagesKey`): a Space the
//   person lost drops every view of its datasets (`dropSpace`, with the pages
//   store's Space drop and its sweep as it opens, `heldSpaces`), and a dataset
//   the person no longer reads drops every view of it, in any Space
//   (`dropDataset`). Readers `watch` their table and hear each drop; a read
//   that began before a drop of its place checks `droppedSince` its `mark`.
// - A copy over 4 MB never reaches disk (the bounded kind's item limit).
// No React Native: tests/sync runs it under Node.

export const VIEW_PAGES_KIND = 'view-pages';
/** The keys' layout: 2 keys by the Space first (a format-1 copy is dropped as the store opens). */
export const VIEW_PAGES_FORMAT = 2;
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

/** A table where the person opened it: in a Space, or the Private group (null). */
export interface ViewPlace extends TableRef {
    readonly spaceId: string | null;
}

/** The prefix of every view of the datasets in a Space (the Private group's: empty). */
export const viewPagesSpace = (spaceId: string | null) => `${spaceId === null ? '' : part(spaceId)}/`;

/** The prefix of every view of a dataset in a Space. */
export const viewPagesDataset = (spaceId: string | null, datasetId: string) =>
    `${viewPagesSpace(spaceId)}${part(datasetId)}/`;

/** A view's key: its Space, dataset, table and id, each encoded and ended by `/`, so one key is never another's prefix. */
export const viewPagesKey = (place: ViewPlace, viewId: string) =>
    `${viewPagesDataset(place.spaceId, place.datasetId)}${part(place.table)}/${part(viewId)}/`;

/** A table's list's key: the table's prefix with no view (a view's key always has one). */
export const viewListKey = (place: ViewPlace) =>
    `${viewPagesDataset(place.spaceId, place.datasetId)}${part(place.table)}/`;

/** The drops counted at a moment, by Space and by dataset (`ViewPages.mark`). */
export interface ViewPagesMark {
    readonly spaces: ReadonlyMap<string, number>;
    readonly datasets: ReadonlyMap<string, number>;
}

/** What a drop took from a watched table: one view of it, or all of it (its dataset, or its Space, lost). */
export type ViewPagesDrop = { readonly why: 'view'; readonly viewId: string } | { readonly why: 'dataset' };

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
    read(place: ViewPlace, viewId: string): Promise<StoredViewPages | null>;
    /** Keeps a view's pages (in memory, then on disk). */
    put(place: ViewPlace, viewId: string, stored: StoredViewPages): Promise<void>;
    /** The table's stored list of views, from disk alone. */
    readList(place: ViewPlace): Promise<StoredViewList | null>;
    putList(place: ViewPlace, stored: StoredViewList): Promise<void>;
    /** Drops one view's copy (it is gone). */
    drop(place: ViewPlace, viewId: string): Promise<void>;
    /** Drops every view and list of a dataset the person no longer reads, in every Space it was stored under. */
    dropDataset(datasetId: string): Promise<void>;
    /** Drops every view and list of the datasets in a Space the person lost. */
    dropSpace(spaceId: string): Promise<void>;
    /** The Spaces the phone holds views of (memory and disk). */
    heldSpaces(): Promise<Set<string>>;
    /** Where the drops stand now: a read started here and answered after a drop of its place is stale. */
    mark(): ViewPagesMark;
    /** Whether `place`'s Space or dataset was dropped since `mark`. */
    droppedSince(mark: ViewPagesMark, place: ViewPlace): boolean;
    /** Tells `listener` each drop of `place`'s views, at once, before disk has done it. */
    watch(place: ViewPlace, listener: (drop: ViewPagesDrop) => void): () => void;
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
            format: VIEW_PAGES_FORMAT,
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
    // Every Space and dataset drop, counted, so a read that began before one can tell.
    const spaceDrops = new Map<string, number>();
    const datasetDrops = new Map<string, number>();
    const count = (counts: Map<string, number>, key: string) => counts.set(key, (counts.get(key) ?? 0) + 1);
    const watchers = new Set<{ readonly place: ViewPlace; readonly listener: (drop: ViewPagesDrop) => void }>();
    const tell = (matches: (place: ViewPlace) => boolean, what: ViewPagesDrop) => {
        for (const watcher of [...watchers]) {
            if (matches(watcher.place)) {
                watcher.listener(what);
            }
        }
    };
    const scopePrefix = `${VIEW_PAGES_KIND}:${VIEW_PAGES_FORMAT}:`;
    /** Every key held, in memory or on disk, split into its encoded parts. */
    async function heldKeys(): Promise<string[][]> {
        await store.flush();
        // Memory's keys with a copy: a read of a key with none holds an empty item.
        const keys = new Set(store.held().filter((key) => store.peek(key)?.state.value != null));
        const rows = await options.db.all<{ scope: string }>('SELECT scope FROM scopes WHERE substr(scope, 1, ?) = ?', [
            scopePrefix.length,
            scopePrefix,
        ]);
        for (const { scope } of rows) {
            keys.add(scope.slice(scopePrefix.length));
        }
        return [...keys].map((key) => key.split('/'));
    }
    /** Drops still scanning disk: reads and `flush` wait for them, so nothing they drop is read. */
    const pending = new Set<Promise<void>>();
    const settled = () => Promise.all([...pending]).then(() => {});
    return {
        async read(place, viewId) {
            await settled();
            const item = await store.preload(viewPagesKey(place, viewId));
            const value = item.state.value;
            return value === null || isList(value) ? null : checkStored(value);
        },
        put: (place, viewId, stored) => store.put(viewPagesKey(place, viewId), stored),
        async readList(place) {
            await settled();
            const item = await store.preload(viewListKey(place));
            return checkList(item.state.value);
        },
        putList: (place, stored) => store.put(viewListKey(place), stored),
        // Each part is encoded and ended by `/`, so the key is no other key's prefix.
        drop(place, viewId) {
            tell(
                (watched) =>
                    watched.spaceId === place.spaceId &&
                    watched.datasetId === place.datasetId &&
                    watched.table === place.table,
                { why: 'view', viewId },
            );
            return drop(viewPagesKey(place, viewId));
        },
        dropDataset(datasetId) {
            count(datasetDrops, datasetId);
            tell((watched) => watched.datasetId === datasetId, { why: 'dataset' });
            const encoded = part(datasetId);
            const ofDataset = (keys: readonly string[][]) => {
                const prefixes = new Set<string>();
                for (const [space, dataset] of keys) {
                    if (dataset === encoded) {
                        prefixes.add(`${space}/${dataset}/`);
                    }
                }
                return prefixes;
            };
            // What memory holds goes at once; then every Space's copies on disk.
            const now = ofDataset(store.held().map((key) => key.split('/')));
            const dropping = [...now].map((prefix) => drop(prefix));
            const work = (async () => {
                for (const prefix of ofDataset(await heldKeys())) {
                    if (!now.has(prefix)) {
                        await drop(prefix);
                    }
                }
                await Promise.all(dropping);
            })();
            pending.add(work);
            const done = () => {
                pending.delete(work);
            };
            work.then(done, done);
            return work;
        },
        dropSpace(spaceId) {
            count(spaceDrops, spaceId);
            tell((watched) => watched.spaceId === spaceId, { why: 'dataset' });
            return drop(viewPagesSpace(spaceId));
        },
        async heldSpaces() {
            const held = new Set<string>();
            for (const [space] of await heldKeys()) {
                if (space !== undefined && space !== '') {
                    held.add(decodeURIComponent(space));
                }
            }
            return held;
        },
        mark: () => ({ spaces: new Map(spaceDrops), datasets: new Map(datasetDrops) }),
        droppedSince(mark, place) {
            const moved = (now: Map<string, number>, then: ReadonlyMap<string, number>, key: string) =>
                (now.get(key) ?? 0) !== (then.get(key) ?? 0);
            return (
                moved(datasetDrops, mark.datasets, place.datasetId) ||
                (place.spaceId !== null && moved(spaceDrops, mark.spaces, place.spaceId))
            );
        },
        watch(place, listener) {
            const watcher = { place, listener };
            watchers.add(watcher);
            return () => {
                watchers.delete(watcher);
            };
        },
        async flush() {
            await settled();
            await store.flush();
        },
        close() {
            watchers.clear();
            return store.close();
        },
    };
}
