import type {
    ViewDefinitionResponse,
    ViewListResponse,
    ViewRowsPage,
    ViewRowsRequest,
} from '@socio/shared/dataset-views/contract';

import type { SqlConnection } from '../data';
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
// - Keyed by the dataset, the table and the view (`viewPagesKey`), never by
//   a Space, so every route to a dataset (its Space's tree, the Private
//   group, a link that names no Space) reads and writes the same copy.
// - Each dataset's Space is a record of its own (`view-places` rows in
//   cache.db: the Space id, null for the Private group, and when it was
//   learned), from every server answer that names it (the table's list of
//   views: `dataset.spaceId`). A move updates the record alone. A dataset
//   with no record keeps its pages in memory only: nothing reaches disk
//   that a Space's loss couldn't find.
// - A Space the person lost drops every dataset recorded in it (`dropSpace`,
//   with the pages store's Space drop and its sweep as it opens over
//   `heldSpaces`); a dataset the person no longer reads drops every view of
//   it (`dropDataset`). Readers `watch` their dataset and hear each drop; a
//   read that began before a drop of its dataset or Space checks
//   `droppedSince` its `mark`.
// - A copy over 4 MB never reaches disk (the bounded kind's item limit).
// No React Native: tests/sync runs it under Node.

export const VIEW_PAGES_KIND = 'view-pages';
/** The keys' layout: 3 keys by the dataset alone (a copy of 1 or 2, by the Space, is dropped as the store opens). */
export const VIEW_PAGES_FORMAT = 3;
/** cache.db's collection of each dataset's Space, as last learned. */
export const VIEW_PLACES = 'view-places';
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

/** A dataset's Space as the server last named it: null for the Private group. */
export interface ViewPlaceRecord {
    readonly spaceId: string | null;
    readonly learnedAt: number;
}

/** The prefix of every view and list of a dataset. */
export const viewPagesDataset = (datasetId: string) => `${part(datasetId)}/`;

/** A view's key: its dataset, table and id, each encoded and ended by `/`, so one key is never another's prefix. */
export const viewPagesKey = (ref: TableRef, viewId: string) =>
    `${viewPagesDataset(ref.datasetId)}${part(ref.table)}/${part(viewId)}/`;

/** A table's list's key: the table's prefix with no view (a view's key always has one). */
export const viewListKey = (ref: TableRef) => `${viewPagesDataset(ref.datasetId)}${part(ref.table)}/`;

const datasetOfKey = (key: string) => decodeURIComponent(key.slice(0, key.indexOf('/')));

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
    /** The stored copy, from memory or disk; null when there is none. */
    read(ref: TableRef, viewId: string): Promise<StoredViewPages | null>;
    /** Keeps a view's pages: in memory, and on disk once the dataset's Space is recorded. */
    put(ref: TableRef, viewId: string, stored: StoredViewPages): Promise<void>;
    /** The table's stored list of views. */
    readList(ref: TableRef): Promise<StoredViewList | null>;
    putList(ref: TableRef, stored: StoredViewList): Promise<void>;
    /** Records the dataset's Space as a server answer named it (null: the Private group); a move updates it. */
    learn(datasetId: string, spaceId: string | null): Promise<void>;
    /** The dataset's recorded Space: undefined when none is recorded. */
    placeOf(datasetId: string): Promise<ViewPlaceRecord | undefined>;
    /** Drops one view's copy (it is gone). */
    drop(ref: TableRef, viewId: string): Promise<void>;
    /** Drops every view and list of a dataset the person no longer reads, and its record. */
    dropDataset(datasetId: string): Promise<void>;
    /** Drops every view, list and record of the datasets recorded in a Space the person lost. */
    dropSpace(spaceId: string): Promise<void>;
    /** The Spaces the phone records datasets in. */
    heldSpaces(): Promise<Set<string>>;
    /** Where the drops stand now: a read started here and answered after a drop of its dataset or Space is stale. */
    mark(): ViewPagesMark;
    /** Whether `datasetId`, or Space `spaceId` (when one), was dropped since `mark`. */
    droppedSince(mark: ViewPagesMark, datasetId: string, spaceId: string | null): boolean;
    /** Tells `listener` each drop of `ref`'s views, at once, before disk has done it. */
    watch(ref: TableRef, listener: (drop: ViewPagesDrop) => void): () => void;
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
    const { db } = options;
    const onError = options.onError ?? (() => {});
    const now = options.now ?? Date.now;
    /** Each dataset's Space, as recorded; disk's are read in as the store opens. */
    const places = new Map<string, ViewPlaceRecord>();
    /** Records changed before disk's were read in: they win over disk's. */
    const learned = new Set<string>();
    const loaded = db
        .all<{ key: string; json: string }>('SELECT key, json FROM rows WHERE collection = ? AND scope = ?', [
            VIEW_PLACES,
            '',
        ])
        .then((rows) => {
            for (const { key, json } of rows) {
                if (learned.has(key)) {
                    continue;
                }
                const record = JSON.parse(json) as Partial<ViewPlaceRecord> | null;
                if (record !== null && (record.spaceId === null || typeof record.spaceId === 'string')) {
                    places.set(key, { spaceId: record.spaceId, learnedAt: Number(record.learnedAt) || 0 });
                }
            }
        })
        .catch(onError);
    /** Disk's record writes, one after another. */
    let writes: Promise<void> = Promise.resolve();
    const write = (step: () => Promise<unknown>) => {
        const next = writes.then(async () => {
            await loaded;
            await step();
        });
        writes = next.catch(onError);
        return writes;
    };
    const forget = (datasetIds: readonly string[]) => {
        for (const datasetId of datasetIds) {
            places.delete(datasetId);
            learned.add(datasetId);
        }
        return write(() =>
            db.transaction(async (tx) => {
                for (const datasetId of datasetIds) {
                    await tx.run('DELETE FROM rows WHERE collection = ? AND scope = ? AND key = ?', [
                        VIEW_PLACES,
                        '',
                        datasetId,
                    ]);
                }
            }),
        );
    };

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
        db,
        fetch: options.fetch,
        signal: options.signal,
        // Every key is local: the bounded kind never reads one; the reader asks and puts.
        isLocal: () => true,
        // No recorded Space, no disk: a Space's loss finds every copy on disk.
        memoryOnly: (key) => !places.has(datasetOfKey(key)),
        onError,
        now: options.now,
    });
    // Every Space and dataset drop, counted, so a read that began before one can tell.
    const spaceDrops = new Map<string, number>();
    const datasetDrops = new Map<string, number>();
    const count = (counts: Map<string, number>, key: string) => counts.set(key, (counts.get(key) ?? 0) + 1);
    const watchers = new Set<{ readonly ref: TableRef; readonly listener: (drop: ViewPagesDrop) => void }>();
    const tell = (matches: (ref: TableRef) => boolean, what: ViewPagesDrop) => {
        for (const watcher of [...watchers]) {
            if (matches(watcher.ref)) {
                watcher.listener(what);
            }
        }
    };
    /** Drops datasets: readers told, memory at once, then disk's copies and records. */
    function dropDatasets(datasetIds: readonly string[]) {
        for (const datasetId of datasetIds) {
            count(datasetDrops, datasetId);
            tell((watched) => watched.datasetId === datasetId, { why: 'dataset' });
        }
        return Promise.all([
            ...datasetIds.map((datasetId) => store.dropPrefix(viewPagesDataset(datasetId))),
            forget(datasetIds),
        ]).then(() => {});
    }
    // Reads and puts wait for disk's records: a copy read or written before them would count as
    // one with no Space, and leave disk.
    return {
        async read(ref, viewId) {
            await loaded;
            const value = (await store.preload(viewPagesKey(ref, viewId))).state.value;
            return value === null || isList(value) ? null : checkStored(value);
        },
        async put(ref, viewId, stored) {
            await loaded;
            await store.put(viewPagesKey(ref, viewId), stored);
        },
        async readList(ref) {
            await loaded;
            return checkList((await store.preload(viewListKey(ref))).state.value);
        },
        async putList(ref, stored) {
            await loaded;
            await store.put(viewListKey(ref), stored);
        },
        learn(datasetId, spaceId) {
            const held = places.get(datasetId);
            if (held !== undefined && held.spaceId === spaceId) {
                return Promise.resolve();
            }
            const record: ViewPlaceRecord = { spaceId, learnedAt: now() };
            places.set(datasetId, record);
            learned.add(datasetId);
            return write(() =>
                db.run(
                    `INSERT INTO rows (collection, scope, key, json, version, seenAt) VALUES (?, ?, ?, ?, ?, ?)
                     ON CONFLICT (collection, scope, key) DO UPDATE SET json = excluded.json, seenAt = excluded.seenAt`,
                    [VIEW_PLACES, '', datasetId, JSON.stringify(record), null, record.learnedAt],
                ),
            );
        },
        async placeOf(datasetId) {
            await loaded;
            return places.get(datasetId);
        },
        // Each part is encoded and ended by `/`, so the key is no other key's prefix.
        drop(ref, viewId) {
            tell((watched) => watched.datasetId === ref.datasetId && watched.table === ref.table, {
                why: 'view',
                viewId,
            });
            return store.dropPrefix(viewPagesKey(ref, viewId));
        },
        dropDataset: (datasetId) => dropDatasets([datasetId]),
        async dropSpace(spaceId) {
            count(spaceDrops, spaceId);
            const inSpace = () =>
                [...places].filter(([, record]) => record.spaceId === spaceId).map(([datasetId]) => datasetId);
            // Those recorded now go at once; then any disk's records add.
            const first = inSpace();
            const dropping = dropDatasets(first);
            await loaded;
            const later = inSpace().filter((datasetId) => !first.includes(datasetId));
            await Promise.all([dropping, dropDatasets(later)]);
        },
        async heldSpaces() {
            await loaded;
            const held = new Set<string>();
            for (const record of places.values()) {
                if (record.spaceId !== null) {
                    held.add(record.spaceId);
                }
            }
            return held;
        },
        mark: () => ({ spaces: new Map(spaceDrops), datasets: new Map(datasetDrops) }),
        droppedSince(mark, datasetId, spaceId) {
            const moved = (counts: Map<string, number>, then: ReadonlyMap<string, number>, key: string) =>
                (counts.get(key) ?? 0) !== (then.get(key) ?? 0);
            return (
                moved(datasetDrops, mark.datasets, datasetId) ||
                (spaceId !== null && moved(spaceDrops, mark.spaces, spaceId))
            );
        },
        watch(ref, listener) {
            const watcher = { ref, listener };
            watchers.add(watcher);
            return () => {
                watchers.delete(watcher);
            };
        },
        async flush() {
            await loaded;
            await writes;
            await store.flush();
        },
        async close() {
            watchers.clear();
            await writes;
            await store.close();
        },
    };
}
