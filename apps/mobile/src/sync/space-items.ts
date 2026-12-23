import type { Collection } from '@tanstack/db';

import { type SpaceDatasetItem, type SpaceItem, spaceItemVersion } from '@socio/shared/spaces/space-items';

import type { AuthedFetch } from '../net/authed-fetch';
import { readJson } from '../net/read-body';

import { mirrorCollection } from './collections';
import { HttpError, httpError, SnapshotShapeError } from './errors';
import type { SyncScheduler } from './scheduler';
import type { PullResult, SnapshotCache, SnapshotDefinition } from './snapshot-cache';
import { keyed, list, object } from './snapshot-shape';
import { createSnapshotSource, type SyncSource } from './snapshot-source';

// Datasets in Spaces (CB-469; CB-451), behind the workspace's
// `datasets-in-spaces` flag, as the web's sidebar reads them:
// - `space-items`, a scoped snapshot kind: `GET /api/spaces/:id/items`, the
//   Space's pages and datasets with their `kind`, one cache scope per Space,
//   pulled as its screen shows and every 15 s while it does (the pages' rhythm).
// - `private-items`, a whole kind: `GET /api/data/private-items`, the person's
//   own datasets no Space holds (the "Private" group at the top of the Spaces).
// Both answer 304 on their ETag. Each item carries a `version` (#663: a page's
// revision, a dataset's `spaceItemVersion`, a hash of every field it lists), to
// be compared for equality only: it has no order. So the cache's merge, which
// takes only a newer version (merge.ts), never reads it: the rows are kept
// unversioned, each 200 diffed against them, and only an item whose fields
// changed is rewritten. Per-item work (a dataset's table views) is keyed on
// `version` (`itemChanged`). An item of a kind this version doesn't know is
// kept as it came: the screens show it by title, "Not supported in this version".
// - `placeDataset` places or moves one (`PATCH /api/data/datasets/:id` with
//   `sharedSpaceId` and `spaceParentId`); only a Space's editors may, and the
//   server checks: a refusal comes back with its status and the API's `code`
//   (`dataspace.space_place_refused`…), which shell/space-items.ts words.
// No React Native: tests/sync runs it under Node.

export const SPACE_ITEMS = 'space-items';
export const PRIVATE_ITEMS = 'private-items';
/** The web's flag: dataset items in Spaces and the Private group (packages/shared/src/flags.ts). */
export const DATASETS_IN_SPACES = 'datasets-in-spaces';
/** How often a Space in view asks for its items again: the pages' interval. */
export const SPACE_ITEMS_POLL_MS = 15_000;
/** How often the Spaces list asks for the Private group again while it shows. */
export const PRIVATE_ITEMS_POLL_MS = 30_000;

const SPACE_ITEMS_PATH = '/api/spaces/:id/items';
export const PRIVATE_ITEMS_PATH = '/api/data/private-items';

/** An item as kept: any `kind`, since a later server may add one (a dashboard). */
export type HeldItem = SpaceItem | (Omit<SpaceItem, 'kind'> & { readonly kind: string });

function items(path: string, body: unknown) {
    const fields = object(path, body, 'the body');
    const values = list(path, fields.items, 'items');
    for (const value of values) {
        const item = object(path, value, 'an item');
        if (typeof item.kind !== 'string' || typeof item.title !== 'string') {
            throw new SnapshotShapeError(path, 'an item without its kind or title.');
        }
        if (item.parentId !== null && typeof item.parentId !== 'string') {
            throw new SnapshotShapeError(path, 'an item whose parent is neither a page nor the root.');
        }
        if (typeof item.position !== 'string') {
            throw new SnapshotShapeError(path, 'an item without its position.');
        }
    }
    // Unversioned on purpose (the module comment): `version` is a hash, not an order.
    return [keyed(path, values, 'items', { key: 'id' })];
}

/** `GET /api/spaces/:id/items`: one Space's items by id, under the list's ETag. */
export const SPACE_ITEMS_SNAPSHOT: SnapshotDefinition = {
    id: SPACE_ITEMS,
    path: SPACE_ITEMS_PATH,
    scopedPath: (spaceId) => `/api/spaces/${encodeURIComponent(spaceId)}/items`,
    format: 1,
    feeds: [{ collection: SPACE_ITEMS }],
    split: (body) => items(SPACE_ITEMS_PATH, body),
};

/** `GET /api/data/private-items`: the person's datasets in no Space, under their own ETag. */
export const PRIVATE_ITEMS_SNAPSHOT: SnapshotDefinition = {
    id: PRIVATE_ITEMS,
    path: PRIVATE_ITEMS_PATH,
    format: 1,
    feeds: [{ collection: PRIVATE_ITEMS }],
    split: (body) => items(PRIVATE_ITEMS_PATH, body),
};

/** What a pull of a list of items did. */
export type ItemsPull =
    | { readonly outcome: 'fresh'; readonly result: PullResult }
    | { readonly outcome: 'failed'; readonly error: unknown };

/** One list of items (a Space's, or the Private group): its rows and their sync. */
export interface ItemsList {
    /** The items by id, in no order: a screen orders them (`spaceItemTree`). */
    readonly collection: Collection<HeldItem, string>;
    /** Resolves once cache.db's copy is in memory (no network). */
    readonly loaded: Promise<void>;
    /** A screen shows it: pulled if its last answer is older than 5 s, polled while it shows. Returns the leave. */
    view(): () => void;
    /** Asks the server now, with its ETag. */
    pull(): Promise<ItemsPull>;
}

export interface SpaceItemsStore {
    /** Space `spaceId`'s items, made as first asked. */
    space(spaceId: string): ItemsList;
    /** The person's Private group. */
    private(): ItemsList;
    /** A dataset item the phone holds, in Space `spaceId` or (null) the Private group; null when it holds none. */
    dataset(datasetId: string, spaceId: string | null): HeldItem | null;
    /** Drops a Space the person lost: its items leave memory and disk. */
    dropSpace(spaceId: string): Promise<void>;
    close(): Promise<void>;
}

export interface SpaceItemsOptions {
    readonly scopeId: string;
    readonly cache: SnapshotCache;
    readonly fetch: AuthedFetch;
    readonly signal?: AbortSignal;
    readonly scheduler: () => Pick<SyncScheduler, 'add' | 'view'> | null;
    readonly onError?: (error: unknown) => void;
}

/** Whether an item changed since `held` (#663): its version compared for equality, never for order. */
export const itemChanged = (held: Pick<HeldItem, 'version'> | null | undefined, next: Pick<HeldItem, 'version'>) =>
    held === null || held === undefined || held.version !== next.version;

const toItem = (key: string, value: unknown): HeldItem =>
    (value as { id?: unknown } | null)?.id === key
        ? (value as HeldItem)
        : ({ ...(value as object), id: key } as HeldItem);

/** Opens the Spaces' items and the Private group on the scope's cache. */
export function createSpaceItems(options: SpaceItemsOptions): SpaceItemsStore {
    const { scopeId, cache, fetch, signal, scheduler, onError = () => {} } = options;
    let closed = false;

    class Entry implements ItemsList {
        readonly collection: Collection<HeldItem, string>;
        readonly loaded: Promise<void>;
        readonly source: SyncSource;
        private removeJob: (() => void) | null = null;
        disposed = false;

        constructor(
            readonly definition: SnapshotDefinition,
            readonly name: string,
            readonly scope: string,
            readonly pollMs: number,
        ) {
            this.source = createSnapshotSource({ definition, cache, fetch, signal });
            this.loaded = (scope === '' ? cache.load([definition]) : cache.load([definition], scope)).catch(onError);
            this.collection = mirrorCollection<HeldItem>({
                id: `${scopeId}/${name}${scope === '' ? '' : `/${scope}`}`,
                name,
                scope,
                cache,
                toItem,
                getKey: (item) => item.id,
                closed: () => closed || this.disposed,
            });
        }

        private job() {
            const jobs = scheduler();
            if (this.removeJob === null && jobs !== null && !this.disposed) {
                this.removeJob = jobs.add({
                    source: this.source,
                    ...(this.scope === '' ? {} : { scope: this.scope }),
                    collections: [this.name],
                    visiblePoll: this.pollMs,
                    inView: true,
                    deferred: true,
                });
            }
            return jobs;
        }

        view() {
            const jobs = this.job();
            return jobs === null || this.disposed
                ? () => {}
                : this.scope === ''
                  ? jobs.view([this.name])
                  : jobs.view([this.name], this.scope);
        }

        async pull(): Promise<ItemsPull> {
            this.job();
            try {
                await this.loaded;
                const result = await this.source.pull(this.scope, this.source.cursor(this.scope));
                return { outcome: 'fresh', result };
            } catch (error) {
                return { outcome: 'failed', error };
            }
        }

        dispose() {
            this.disposed = true;
            this.removeJob?.();
            this.removeJob = null;
            return this.collection.cleanup({ dependents: true });
        }
    }

    const spaces = new Map<string, Entry>();
    let privateEntry: Entry | null = null;
    const open = () => {
        if (closed) {
            throw new Error('The Space items are closed.');
        }
    };

    return {
        space(spaceId) {
            open();
            let entry = spaces.get(spaceId);
            if (entry === undefined) {
                entry = new Entry(SPACE_ITEMS_SNAPSHOT, SPACE_ITEMS, spaceId, SPACE_ITEMS_POLL_MS);
                spaces.set(spaceId, entry);
            }
            return entry;
        },
        private() {
            open();
            privateEntry ??= new Entry(PRIVATE_ITEMS_SNAPSHOT, PRIVATE_ITEMS, '', PRIVATE_ITEMS_POLL_MS);
            return privateEntry;
        },
        dataset(datasetId, spaceId) {
            const row =
                spaceId === null
                    ? cache.rows(PRIVATE_ITEMS).get(datasetId)
                    : cache.rows(SPACE_ITEMS, spaceId).get(datasetId);
            if (row === undefined) {
                return null;
            }
            const item = toItem(row.key, JSON.parse(row.json) as unknown);
            return item.kind === 'dataset' ? item : null;
        },
        async dropSpace(spaceId) {
            const entry = spaces.get(spaceId);
            spaces.delete(spaceId);
            await entry?.dispose().catch(onError);
            await cache.dropScope(SPACE_ITEMS_SNAPSHOT, spaceId).catch(onError);
        },
        async close() {
            closed = true;
            const entries = [...spaces.values(), ...(privateEntry === null ? [] : [privateEntry])];
            spaces.clear();
            privateEntry = null;
            await Promise.all(entries.map((entry) => entry.dispose().catch(onError)));
        },
    };
}

// ----- Placing a dataset (who may place) -----

/** Where a dataset goes: a Space (its root, or under one of its pages), or out of every Space (null). */
export interface DatasetPlace {
    readonly spaceId: string | null;
    readonly parentId: string | null;
}

/** The PATCH body that puts a dataset at `place`: out of a Space takes its place with it. */
export function placeBody(place: DatasetPlace): { sharedSpaceId: string | null; spaceParentId?: string | null } {
    return place.spaceId === null
        ? { sharedSpaceId: null }
        : { sharedSpaceId: place.spaceId, spaceParentId: place.parentId };
}

export const datasetPath = (datasetId: string) => `/api/data/datasets/${encodeURIComponent(datasetId)}`;

/** What a placement did: placed, or refused with its status (null for no answer) and the API's code. */
export type PlaceResult =
    | { readonly outcome: 'placed' }
    | { readonly outcome: 'refused'; readonly status: number | null; readonly code: string | null };

/** A refused placement's status and code, never the server's text: the screen words the code. */
export function placeRefusal(error: unknown): { status: number | null; code: string | null } {
    return error instanceof HttpError
        ? { status: error.status, code: error.code ?? null }
        : { status: null, code: null };
}

/**
 * Places or moves dataset `datasetId` (online only: a placement changes who can read it, so it
 * never waits in the outbox). Refusals come back with their code.
 */
export async function placeDataset(input: {
    readonly fetch: AuthedFetch;
    readonly signal?: AbortSignal;
    readonly datasetId: string;
    readonly place: DatasetPlace;
}): Promise<PlaceResult> {
    try {
        const response = await input.fetch(datasetPath(input.datasetId), {
            method: 'PATCH',
            json: placeBody(input.place),
        });
        if (!response.ok) {
            throw await httpError(response, input.signal);
        }
        await readJson(response, input.signal);
        return { outcome: 'placed' };
    } catch (error) {
        return { outcome: 'refused', ...placeRefusal(error) };
    }
}

// ----- Finding a dataset a link names without its Space -----

/**
 * Where the phone opens a dataset: the Private group, a Space, or nowhere. `missing` is the
 * same answer for a dataset that isn't there and one the person may not read (the server's
 * 404 for both), so the screen never tells them which; `unknown` is no answer (offline, the
 * server away), with no held copy to go by. A place found from the server's dataset read
 * (`via: 'network'`) carries that dataset as an item (`detailItem`), which the person may read
 * even when the Space's item list refuses them (its owner, who lost the Space); one the phone
 * holds (`via: 'held'`) may be stale.
 */
export type DatasetPlaceFound =
    | {
          readonly where: 'private';
          readonly via: 'held' | 'network';
          readonly item: SpaceDatasetItem | null;
      }
    | {
          readonly where: 'space';
          readonly spaceId: string;
          readonly via: 'held' | 'network';
          readonly item: SpaceDatasetItem | null;
      }
    | { readonly where: 'missing' }
    | { readonly where: 'unknown' };

/** `GET /api/data/datasets/:id`'s body, as much of it as the phone reads. */
interface DetailBody {
    readonly dataset: {
        readonly id: string;
        readonly name: string;
        readonly sharedSpaceId: string | null;
        readonly spaceParentId?: string | null;
        readonly access?: unknown;
        readonly scratchForDotId?: string | null;
        readonly dotName?: string | null;
        readonly plugin?: { readonly id: string; readonly name: string };
    };
    readonly tables: ReadonlyArray<{ readonly name: string; readonly rowCount?: unknown; readonly kind?: unknown }>;
}

function detailOf(body: unknown, datasetId: string): DetailBody | null {
    const { dataset, tables } = (body ?? {}) as { dataset?: unknown; tables?: unknown };
    if (dataset === null || typeof dataset !== 'object' || !Array.isArray(tables)) {
        return null;
    }
    const { id, name, sharedSpaceId } = dataset as { id?: unknown; name?: unknown; sharedSpaceId?: unknown };
    if (id !== datasetId || typeof name !== 'string' || (typeof sharedSpaceId !== 'string' && sharedSpaceId !== null)) {
        return null;
    }
    return tables.every((table) => typeof (table as { name?: unknown } | null)?.name === 'string')
        ? (body as DetailBody)
        : null;
}

/**
 * The dataset's item from its detail, as the server lists it in a Space or Private
 * (`datasetItem` in src/server/dataspace/space.ts): its name, its tables by name with their
 * row counts, the socio whose scratch dataset it is, the plugin that writes it.
 */
export function detailItem(detail: DetailBody): SpaceDatasetItem {
    const { dataset } = detail;
    const item: Omit<SpaceDatasetItem, 'version'> = {
        kind: 'dataset',
        id: dataset.id,
        parentId: dataset.spaceParentId ?? null,
        title: dataset.name,
        position: '',
        owner: typeof dataset.scratchForDotId === 'string' ? 'socio' : 'person',
        tables: detail.tables.map((table) => ({
            name: table.name,
            title: table.name,
            rows: typeof table.rowCount === 'number' && Number.isFinite(table.rowCount) ? table.rowCount : null,
            analytical: table.kind === 'analytical',
        })),
        ...(typeof dataset.scratchForDotId === 'string'
            ? { socio: { id: dataset.scratchForDotId, name: dataset.dotName ?? null } }
            : {}),
        ...(dataset.plugin === undefined ? {} : { plugin: { id: dataset.plugin.id, name: dataset.plugin.name } }),
    };
    return { ...item, version: spaceItemVersion(item) };
}

/**
 * Finds where dataset `datasetId` is for a link that names no Space (the web's
 * `/data/datasets/:id`, F8): the Private group when the phone holds it there (no request),
 * unless `network` (a refresh, or a held place that no longer lists it); else one
 * `GET /api/data/datasets/:id`, the web's dataset page's read, which answers only a person who
 * may read it (its owner, a reader of its Space, a company socio's shared area) and names its
 * Space (`sharedSpaceId`). A dataset in no Space is the owner's Private one; anyone else's (a
 * socio's shared area, which the phone doesn't show) is `missing`. A 403 or 404 is `missing`.
 * With no answer it goes by the Spaces the phone holds (`heldSpaces`, the first holding it),
 * else the Private group if it holds it there, else `unknown`.
 */
export async function locateDataset(input: {
    readonly fetch: AuthedFetch;
    readonly signal?: AbortSignal;
    readonly datasetId: string;
    /** Whether the phone holds the dataset in Space `spaceId`, or (null) in the Private group. */
    readonly holds: (spaceId: string | null) => boolean;
    /** The Spaces the phone lists, to look in with no answer. */
    readonly heldSpaces: readonly string[];
    /** Ask the server even when the Private group holds it. */
    readonly network?: boolean;
}): Promise<DatasetPlaceFound> {
    const { fetch, signal, datasetId, holds, heldSpaces, network = false } = input;
    if (!network && holds(null)) {
        return { where: 'private', via: 'held', item: null };
    }
    const offline = (): DatasetPlaceFound => {
        if (holds(null)) {
            return { where: 'private', via: 'held', item: null };
        }
        const spaceId = heldSpaces.find((id) => holds(id));
        return spaceId === undefined ? { where: 'unknown' } : { where: 'space', spaceId, via: 'held', item: null };
    };
    let response: Response;
    try {
        response = await fetch(datasetPath(datasetId), signal === undefined ? {} : { signal });
    } catch {
        return offline();
    }
    if (response.status === 403 || response.status === 404) {
        return { where: 'missing' };
    }
    if (!response.ok) {
        return offline();
    }
    let detail: DetailBody | null;
    try {
        detail = detailOf(await readJson(response, signal), datasetId);
    } catch {
        return offline();
    }
    if (detail === null) {
        return offline();
    }
    const item = detailItem(detail);
    if (detail.dataset.sharedSpaceId !== null) {
        return { where: 'space', spaceId: detail.dataset.sharedSpaceId, via: 'network', item };
    }
    return detail.dataset.access === 'owner' ? { where: 'private', via: 'network', item } : { where: 'missing' };
}
