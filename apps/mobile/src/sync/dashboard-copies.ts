import {
    DASHBOARD_ROUTE_CODES,
    type DashboardListItem,
    type DashboardListResponse,
    type DashboardResponse,
    type DashboardRunResponse,
} from '@socio/shared/dashboards/api';
import type { ParamValues } from '@socio/shared/dashboards/resolve';

import type { SqlConnection } from '../data';
import type { AuthedFetch } from '../net/authed-fetch';

import { createBoundedStore } from './bounded-kind';
import { DashboardSourceError } from './dashboard-source';

// Dashboards as the phone last read them (CB-452), so a dashboard opens
// offline with its last run: one bounded kind (bounded-kind.ts) whose every
// key is local, so nothing reads the network by itself; the reader
// (dashboard-reader.ts) reads the routes and `put`s what it read.
// - A dashboard's copy holds the definition's answer with its ETag, and the
//   last run with the parameters it was asked with. The run carries the
//   definition's `version` it ran with, and is drawn only against that
//   version (`pairedRun`): a newer definition shows no run until it runs.
// - Keyed by where it lives: `p/<id>/` for a personal dashboard,
//   `s/<space>/<id>/` for one in a Space (each part encoded and ended by
//   `/`, so no key is another's prefix), so a Space the person lost drops
//   every dashboard of it in one step (`dropSpace`), and the store's open
//   sweeps the ones a kill left (`heldSpaces`).
// - A dashboard the server's list no longer names goes too (`keepListed`), so one
//   deleted, unshared or returned to draft doesn't stay readable offline.
// - The list is one copy (`list`), dropped of a lost Space's rows as it is read.
// - Drops are counted (`mark`, `droppedSince`): an answer to a read that began
//   before its Space was dropped is neither kept (`put`, `putList` with the
//   read's mark) nor shown (the reader checks), and open readers hear each
//   drop at once (`onDropSpace`).
// - An action on a dashboard (published, returned to draft, unshared) is
//   counted too (`replace`): its row in the stored list changes with its copy,
//   open screens hear it (`onReplace`), and nothing read before it is kept over
//   it (`put` and `putList` with the read's mark, `current`).
// - A copy over 4 MB never reaches disk (the bounded kind's item limit).
// No React Native: tests/sync runs it under Node.

export const DASHBOARD_COPIES_KIND = 'dashboard-copies';
export const DASHBOARD_COPIES_FORMAT = 1;
/** Dashboards kept on disk at most. */
export const DASHBOARD_COPIES_KEPT = 30;
/** About how many characters are kept on disk at most. */
export const DASHBOARD_COPIES_CHARS = 10_000_000;

/** One dashboard as the phone last read it. */
export interface StoredDashboard {
    readonly v: 1;
    readonly kind: 'dashboard';
    /** `GET /api/dashboards/:id`'s answer. */
    readonly dashboard: DashboardResponse;
    /** Its ETag, for If-None-Match. */
    readonly tag: string | null;
    /** The last run, at whatever definition version it ran (`run.version`). */
    readonly run: DashboardRunResponse | null;
    /** The parameters the phone asked that run with (the person's choices), to tell a run of other ones. */
    readonly asked: ParamValues | null;
    /** When the phone stored the run, by its own clock: the rate limit's "ran just now". */
    readonly ranAt: number | null;
    readonly storedAt: number;
}

/** The Dashboards list as the phone last read it. */
export interface StoredDashboardList {
    readonly v: 1;
    readonly kind: 'list';
    readonly list: DashboardListResponse;
    readonly storedAt: number;
}

type Stored = StoredDashboard | StoredDashboardList;

const part = (text: string) => encodeURIComponent(text);

/** A dashboard's key: by its Space (null: personal) and id. */
export const dashboardCopyKey = (spaceId: string | null, id: string) =>
    spaceId === null ? `p/${part(id)}/` : `s/${part(spaceId)}/${part(id)}/`;

/** The prefix of every dashboard of a Space. */
export const spaceCopyPrefix = (spaceId: string) => `s/${part(spaceId)}/`;

export const LIST_KEY = 'list';

/** A dashboard the server's list leaves out, as opening it would answer. */
const NOT_LISTED = new DashboardSourceError('refused', 'Not in the list.', 404, DASHBOARD_ROUTE_CODES.notFound);

/** The dashboard id a copy's key names, or null for the list. */
export function idOfKey(key: string): string | null {
    const match = /^(?:p|s\/[^/]+)\/([^/]+)\//.exec(key);
    return match === null ? null : decodeURIComponent(match[1]!);
}

/** The Space a key names, or null for a personal one or the list. */
export function spaceOfKey(key: string): string | null {
    const match = /^s\/([^/]+)\//.exec(key);
    return match === null ? null : decodeURIComponent(match[1]!);
}

/** The stored run when it ran with `version` of the definition; else none, since its blocks may not be this one's. */
export function pairedRun(run: DashboardRunResponse | null, version: number): DashboardRunResponse | null {
    return run !== null && run.version === version ? run : null;
}

function checkDashboard(body: unknown): StoredDashboard | null {
    const stored = body as Partial<StoredDashboard> | null;
    return stored !== null &&
        typeof stored === 'object' &&
        stored.v === 1 &&
        stored.kind === 'dashboard' &&
        typeof stored.dashboard === 'object' &&
        stored.dashboard !== null &&
        typeof stored.dashboard.dashboard?.version === 'number'
        ? (stored as StoredDashboard)
        : null;
}

function checkList(body: unknown): StoredDashboardList | null {
    const stored = body as Partial<StoredDashboardList> | null;
    return stored !== null &&
        typeof stored === 'object' &&
        stored.v === 1 &&
        stored.kind === 'list' &&
        Array.isArray(stored.list?.dashboards)
        ? (stored as StoredDashboardList)
        : null;
}

export interface DashboardCopies {
    /** A dashboard's copy, from memory or disk; null with none. */
    read(spaceId: string | null, id: string): Promise<StoredDashboard | null>;
    /**
     * Keeps a dashboard's copy; a copy kept under another Space (it moved) goes. With `since` (the
     * read's `mark()`), a copy of a Space dropped after it is not kept: false. One an action replaced
     * after it stays as the action left it, unless this one is a newer version.
     */
    put(spaceId: string | null, id: string, stored: StoredDashboard, since?: number): Promise<boolean>;
    /**
     * Keeps a dashboard as an action left it, and its row in the stored list. Counted, so a copy or a
     * list read before it never lands over it. `by` is told back to the listeners. One older than the
     * version kept changes nothing.
     */
    replace(stored: StoredDashboard, by?: object): Promise<void>;
    /** Calls `listener` with each dashboard an action changed, and who changed it, as the change begins. */
    onReplace(listener: (stored: StoredDashboard, by: object | undefined) => void): () => void;
    /** A list read since `since` with every dashboard an action changed after it as that action left it. */
    current(list: DashboardListResponse, since: number): DashboardListResponse;
    /** The newest version of a dashboard kept since the app started; 0 for none. */
    newest(id: string): number;
    /** Whether an action replaced a dashboard after `since`. */
    replacedSince(id: string, since: number): boolean;
    /** The server answered for a dashboard: it was the person's to read. Counted as drops are. */
    hear(id: string): void;
    /** Whether the server answered for a dashboard after `since`. */
    heardSince(id: string, since: number): boolean;
    /**
     * Where a copy of the dashboard is kept, on disk or in memory, read from the keys alone: its Space,
     * null for a personal one; undefined with none. A link that names no Space finds its copy here.
     */
    locate(id: string): Promise<string | null | undefined>;
    readList(): Promise<StoredDashboardList | null>;
    /** Keeps the list; with `since`, without the rows of Spaces dropped after it. */
    putList(stored: StoredDashboardList, since?: number): Promise<void>;
    /** The drops, replacements and answers so far, counted: taken as a read begins. */
    mark(): number;
    /**
     * Whether `spaceId`'s dashboards were dropped after `mark` (never for a personal one), every
     * dashboard was, or (with `id`) that dashboard was lost (`lose`).
     */
    droppedSince(spaceId: string | null, mark: number, id?: string): boolean;
    /** Calls `listener` with each Space dropped, as the drop begins; null when every dashboard goes (`dropList(true)`). */
    onDropSpace(listener: (spaceId: string | null) => void): () => void;
    /**
     * Drops the stored list (refused: not the person's to see now); with `everything` (the
     * workspace's dashboards are off) every dashboard's copy too, counted as a drop of every Space and
     * every personal dashboard: readers hear it, and nothing read before it is kept.
     */
    dropList(everything?: boolean): Promise<void>;
    /** Drops one dashboard's copy (a move, or a copy written after its loss). */
    drop(spaceId: string | null, id: string): Promise<void>;
    /**
     * A dashboard is no longer the person's (`refused`): counted as a drop of it, so nothing read
     * before it is kept; every reader of it hears it; every copy of it goes, wherever it was kept
     * (found by its id in the keys, so one from before a restart too).
     */
    lose(spaceId: string | null | undefined, id: string, refused: DashboardSourceError): Promise<void>;
    /**
     * The server's whole list, asked for at `asked` by the phone's clock, names only `listed`: every
     * other dashboard kept before then is no longer the person's (deleted, returned to draft, unshared),
     * so each is lost (`lose`) though the person never opens it again. One it names in another place
     * (shared to a Space, or unshared) is still theirs: only the copy from where it was goes. It stops
     * once the list is `old` (a newer one was answered), asked again before each dashboard goes.
     */
    keepListed(listed: ReadonlyMap<string, string | null>, asked: number, old?: () => boolean): Promise<void>;
    /** Calls `listener` with each dashboard lost, as the loss begins. */
    onLose(listener: (id: string, refused: DashboardSourceError) => void): () => void;
    /** Drops every dashboard of a Space the person lost, and its rows in the stored list. */
    dropSpace(spaceId: string): Promise<void>;
    /** The Spaces the phone keeps dashboards of, on disk. */
    heldSpaces(): Promise<Set<string>>;
    flush(): Promise<void>;
    close(): Promise<void>;
}

/**
 * A dashboard's row in the list, from the dashboard itself. The outline and datasets, which only the
 * server's list has and the app doesn't show, wait for the next one.
 */
function rowOf({ definition, ...summary }: DashboardResponse['dashboard']): DashboardListItem {
    const description = (definition as { description?: unknown } | null)?.description;
    return typeof description === 'string' ? { ...summary, description } : summary;
}

/** The list with a dashboard's row as an action left it, unless the list has a newer version of it. */
const withRow = (list: DashboardListResponse, changed: DashboardListItem): DashboardListResponse => ({
    ...list,
    dashboards: list.dashboards.map((row) => (row.id === changed.id && row.version <= changed.version ? changed : row)),
});

export const withReplaced = (list: DashboardListResponse, dashboard: DashboardResponse['dashboard']) =>
    withRow(list, rowOf(dashboard));

export interface DashboardCopiesOptions {
    readonly db: SqlConnection;
    readonly fetch: AuthedFetch;
    readonly signal?: AbortSignal;
    readonly onError?: (error: unknown) => void;
    readonly now?: () => number;
}

export function createDashboardCopies(options: DashboardCopiesOptions): DashboardCopies {
    const { db } = options;
    const onError = options.onError ?? (() => {});
    const store = createBoundedStore<Stored>({
        definition: {
            name: DASHBOARD_COPIES_KIND,
            format: DASHBOARD_COPIES_FORMAT,
            bounds: { items: DASHBOARD_COPIES_KEPT, chars: DASHBOARD_COPIES_CHARS },
            path: (key) => `dashboard-copies:${key}`,
            parse: (path, body) => {
                const stored = checkList(body) ?? checkDashboard(body);
                if (stored === null) {
                    throw new TypeError(`${path} holds no stored dashboard.`);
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
        onError,
        now: options.now,
    });
    /** Where each dashboard was last kept, so a move drops the old copy. */
    const placed = new Map<string, string>();
    /** Drops counted, and the count at each Space's last drop. */
    let drops = 0;
    const droppedAt = new Map<string, number>();
    /** The count at the last drop of every dashboard (the flag off). */
    let droppedAllAt = 0;
    /** The count at each dashboard's last loss. */
    const lostAt = new Map<string, number>();
    /** The rows of the dashboards actions changed, each as the last one left it, with the count then. */
    const replaced = new Map<string, { at: number; row: DashboardListItem }>();
    /** The count at each dashboard's last answer (`hear`). */
    const heardAt = new Map<string, number>();
    /** The newest version kept of each dashboard. */
    const versions = new Map<string, number>();
    const replaceListeners = new Set<(stored: StoredDashboard, by: object | undefined) => void>();
    const dropListeners = new Set<(spaceId: string | null) => void>();
    const loseListeners = new Set<(id: string, refused: DashboardSourceError) => void>();
    const droppedSince = (spaceId: string | null, mark: number, id?: string) =>
        droppedAllAt > mark ||
        (spaceId !== null && (droppedAt.get(spaceId) ?? 0) > mark) ||
        (id !== undefined && (lostAt.get(id) ?? 0) > mark);
    const value = async (key: string) => (await store.preload(key)).state.value;
    /** Every key held, on disk and in memory. */
    const keys = async () => {
        const rows = await db.all<{ key: string }>('SELECT DISTINCT key FROM rows WHERE collection = ?', [
            DASHBOARD_COPIES_KIND,
        ]);
        return new Set([...rows.map((row) => row.key), ...store.held()]);
    };
    /** The prefix of each copy kept of a dashboard. */
    const copiesOf = async (id: string) => {
        const found = new Set<string>();
        for (const key of await keys()) {
            if (idOfKey(key) === id) {
                found.add(dashboardCopyKey(spaceOfKey(key), id));
            }
        }
        return found;
    };
    const copies: DashboardCopies = {
        async read(spaceId, id) {
            return checkDashboard(await value(dashboardCopyKey(spaceId, id)));
        },
        async put(spaceId, id, stored, since) {
            // Checked before anything waits: a drop that begins later deletes what this writes.
            if (since !== undefined && droppedSince(spaceId, since, id)) {
                return false;
            }
            if (
                since !== undefined &&
                copies.replacedSince(id, since) &&
                stored.dashboard.dashboard.version <= (versions.get(id) ?? 0)
            ) {
                return true;
            }
            const key = dashboardCopyKey(spaceId, id);
            const before = placed.get(id);
            placed.set(id, key);
            versions.set(id, Math.max(versions.get(id) ?? 0, stored.dashboard.dashboard.version));
            try {
                await store.put(key, stored);
            } finally {
                if (before !== key) {
                    // It moved, or this store hasn't kept it yet: a copy from where it was, before a restart
                    // too, goes, even when this one couldn't be written (a full disk).
                    for (const other of await copiesOf(id)) {
                        if (placed.has(id) && other !== placed.get(id)) {
                            await store.dropPrefix(other);
                        }
                    }
                }
            }
            return true;
        },
        async replace(stored, by) {
            const { dashboard } = stored.dashboard;
            if ((versions.get(dashboard.id) ?? 0) > dashboard.version) {
                return;
            }
            drops += 1;
            replaced.set(dashboard.id, { at: drops, row: rowOf(dashboard) });
            for (const listener of [...replaceListeners]) {
                listener(stored, by);
            }
            await copies.put(dashboard.spaceId, dashboard.id, stored, drops);
            const list = checkList(store.peek(LIST_KEY)?.state.value ?? (await value(LIST_KEY)));
            if (list !== null) {
                await store.put(LIST_KEY, { ...list, list: withReplaced(list.list, dashboard) });
            }
        },
        onReplace(listener) {
            replaceListeners.add(listener);
            return () => {
                replaceListeners.delete(listener);
            };
        },
        current: (list, since) =>
            [...replaced.values()]
                .filter((change) => change.at > since)
                .reduce((shown, change) => withRow(shown, change.row), list),
        newest: (id) => versions.get(id) ?? 0,
        replacedSince: (id, since) => (replaced.get(id)?.at ?? 0) > since,
        hear(id) {
            drops += 1;
            heardAt.set(id, drops);
        },
        heardSince: (id, since) => (heardAt.get(id) ?? 0) > since,
        async locate(id) {
            const at = placed.get(id);
            if (at !== undefined) {
                return spaceOfKey(at);
            }
            const [first] = await copiesOf(id);
            return first === undefined ? undefined : spaceOfKey(first);
        },
        async readList() {
            return checkList(await value(LIST_KEY));
        },
        putList(stored, since) {
            if (since !== undefined && droppedAllAt > since) {
                return Promise.resolve();
            }
            const kept =
                since === undefined
                    ? stored
                    : {
                          ...stored,
                          list: {
                              ...stored.list,
                              dashboards: copies
                                  .current(stored.list, since)
                                  .dashboards.filter((row) => !droppedSince(row.spaceId, since)),
                          },
                      };
            return store.put(LIST_KEY, kept);
        },
        mark: () => drops,
        droppedSince,
        onDropSpace(listener) {
            dropListeners.add(listener);
            return () => {
                dropListeners.delete(listener);
            };
        },
        async dropList(everything) {
            if (everything === true) {
                drops += 1;
                droppedAllAt = drops;
                for (const listener of [...dropListeners]) {
                    listener(null);
                }
                placed.clear();
                replaced.clear();
                versions.clear();
                await store.dropPrefix('');
                return;
            }
            await store.dropPrefix(LIST_KEY);
        },
        drop(spaceId, id) {
            placed.delete(id);
            return store.dropPrefix(dashboardCopyKey(spaceId, id));
        },
        async lose(spaceId, id, refused) {
            drops += 1;
            lostAt.set(id, drops);
            for (const listener of [...loseListeners]) {
                listener(id, refused);
            }
            // Forgotten before anything waits: what is kept from here on was read since the loss, and stays.
            const at = placed.get(id);
            placed.delete(id);
            replaced.delete(id);
            versions.delete(id);
            const gone = new Set(at === undefined ? [] : [at]);
            if (spaceId !== undefined) {
                gone.add(dashboardCopyKey(spaceId, id));
            }
            for (const key of await copiesOf(id)) {
                gone.add(key);
            }
            for (const key of gone) {
                if (placed.get(id) !== key) {
                    await store.dropPrefix(key);
                }
            }
        },
        async keepListed(listed, asked, old = () => false) {
            for (const key of await keys()) {
                const id = idOfKey(key);
                if (id === null || (listed.has(id) && listed.get(id) === spaceOfKey(key))) {
                    continue;
                }
                const since = drops;
                const stored = checkDashboard(await value(key));
                if (old()) {
                    return;
                }
                // Changed or answered for while its copy was read: it is the person's, and that copy is old.
                if (copies.replacedSince(id, since) || copies.heardSince(id, since)) {
                    continue;
                }
                // Kept since the list was asked for: made or shared meanwhile, so the list may not know it.
                if (stored === null || stored.storedAt >= asked) {
                    continue;
                }
                if (listed.has(id)) {
                    if (placed.get(id) === key) {
                        placed.delete(id);
                    }
                    await store.dropPrefix(key);
                } else {
                    await copies.lose(spaceOfKey(key), id, NOT_LISTED);
                }
            }
        },
        onLose(listener) {
            loseListeners.add(listener);
            return () => {
                loseListeners.delete(listener);
            };
        },
        async dropSpace(spaceId) {
            drops += 1;
            droppedAt.set(spaceId, drops);
            for (const listener of [...dropListeners]) {
                listener(spaceId);
            }
            await store.dropPrefix(spaceCopyPrefix(spaceId));
            const list = checkList(store.peek(LIST_KEY)?.state.value ?? (await value(LIST_KEY)));
            if (list !== null && list.list.dashboards.some((row) => row.spaceId === spaceId)) {
                await store.put(LIST_KEY, {
                    ...list,
                    list: { ...list.list, dashboards: list.list.dashboards.filter((row) => row.spaceId !== spaceId) },
                });
            }
        },
        async heldSpaces() {
            const held = new Set<string>();
            for (const key of await keys()) {
                const spaceId = spaceOfKey(key);
                if (spaceId !== null) {
                    held.add(spaceId);
                }
            }
            return held;
        },
        flush: () => store.flush(),
        close: () => store.close(),
    };
    return copies;
}
