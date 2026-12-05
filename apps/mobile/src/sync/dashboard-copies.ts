import type { DashboardListResponse, DashboardResponse, DashboardRunResponse } from '@socio/shared/dashboards/api';
import type { ParamValues } from '@socio/shared/dashboards/resolve';

import type { SqlConnection } from '../data';
import type { AuthedFetch } from '../net/authed-fetch';

import { createBoundedStore } from './bounded-kind';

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
// - The list is one copy (`list`), dropped of a lost Space's rows as it is read.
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
    /** Keeps a dashboard's copy; a copy kept under another Space (it moved) goes. */
    put(spaceId: string | null, id: string, stored: StoredDashboard): Promise<void>;
    readList(): Promise<StoredDashboardList | null>;
    putList(stored: StoredDashboardList): Promise<void>;
    /** Drops one dashboard (gone, or no longer the person's to see). */
    drop(spaceId: string | null, id: string): Promise<void>;
    /** Drops every dashboard of a Space the person lost, and its rows in the stored list. */
    dropSpace(spaceId: string): Promise<void>;
    /** The Spaces the phone keeps dashboards of, on disk. */
    heldSpaces(): Promise<Set<string>>;
    flush(): Promise<void>;
    close(): Promise<void>;
}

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
    const value = async (key: string) => (await store.preload(key)).state.value;
    return {
        async read(spaceId, id) {
            return checkDashboard(await value(dashboardCopyKey(spaceId, id)));
        },
        async put(spaceId, id, stored) {
            const key = dashboardCopyKey(spaceId, id);
            const before = placed.get(id);
            placed.set(id, key);
            if (before !== undefined && before !== key) {
                await store.dropPrefix(before);
            }
            await store.put(key, stored);
        },
        async readList() {
            return checkList(await value(LIST_KEY));
        },
        putList: (stored) => store.put(LIST_KEY, stored),
        drop(spaceId, id) {
            placed.delete(id);
            return store.dropPrefix(dashboardCopyKey(spaceId, id));
        },
        async dropSpace(spaceId) {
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
            const rows = await db.all<{ key: string }>('SELECT DISTINCT key FROM rows WHERE collection = ?', [
                DASHBOARD_COPIES_KIND,
            ]);
            for (const { key } of rows) {
                const spaceId = spaceOfKey(key);
                if (spaceId !== null) {
                    held.add(spaceId);
                }
            }
            for (const key of store.held()) {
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
}
