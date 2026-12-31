import {
    DASHBOARD_ROUTE_CODES,
    type DashboardListItem,
    type DashboardListResponse,
    type DashboardResponse,
    type DashboardRunResponse,
} from '@socio/shared/dashboards/api';
import { readDashboardDefinition, type DashboardDefinition } from '@socio/shared/dashboards/definition';
import type { ShownRun } from '@socio/shared/dashboards/kept';
import { blockSource, type ParamValues } from '@socio/shared/dashboards/resolve';
import { standsForMetrics } from '@socio/shared/dashboards/stand-in';
import { canonicalJson } from '@socio/shared/jcs';

import type { SqlConnection } from '../data';
import type { AuthedFetch } from '../net/authed-fetch';

import { createBoundedStore } from './bounded-kind';
import {
    asking,
    type DashboardAnswer,
    type DashboardRemoval,
    decide,
    type Decision,
    type Known,
    NOTHING_KNOWN,
} from './dashboard-decisions';
import { DashboardSourceError } from './dashboard-source';

// What the phone holds of a workspace's dashboards (CB-452): what is known of
// them, in memory, and the copies on disk that open offline.
// - Every answer about a dashboard or the list goes through `hear`, with the
//   tick it was asked at (`ask`). dashboard-decisions.ts judges it, and what is
//   known, the screens (`onChange`) and what waits for the disk change in that
//   same call. Nothing after it, a finished write least of all, changes that.
// - The disk follows, one step at a time. Removals go first, and each takes
//   the writes waiting for what it removes with it, so no copy is written of a
//   dashboard already lost. An app killed with a removal still waiting has
//   the copy at its next start: it shows until the server answers, as any
//   stored copy does, and a refusal takes it away.
// - On disk they are one bounded kind (bounded-kind.ts), keyed by where each
//   lives: `p/<id>/` for a personal dashboard, `s/<space>/<id>/` for one in a
//   Space, `list` for the list. A copy holds the definition's answer with its
//   ETag, and the last run with the parameters it was asked with, drawn only
//   against the definition version it ran with (`pairedRun`).
// - A copy over 4 MB never reaches disk (the bounded kind's item limit).
// - Closed (signed out, another workspace), it hears nothing, tells no one and
//   writes nothing: only removals still waiting are carried out.
// No React Native: tests/sync runs it under Node.

export const DASHBOARD_COPIES_KIND = 'dashboard-copies';
export const DASHBOARD_COPIES_FORMAT = 1;
/** Dashboards kept on disk at most. */
export const DASHBOARD_COPIES_KEPT = 30;
/** About how many characters are kept on disk at most. */
export const DASHBOARD_COPIES_CHARS = 10_000_000;

/** The keys of tables' open rows, by table. */
export type OpenRows = Readonly<Record<string, readonly string[]>>;

/** One dashboard as the phone last read it. */
export interface StoredDashboard {
    /**
     * 2 on disk when its run has a balance's figure from another day than its period's last. An app from
     * before those were shown with their day takes only 1: put back on the phone, it finds no such copy,
     * so it can't show one as if it were the last day's, however long it is offline.
     */
    readonly v: 1 | 2;
    readonly kind: 'dashboard';
    /** `GET /api/dashboards/:id`'s answer. */
    readonly dashboard: DashboardResponse;
    /** Its ETag, for If-None-Match. */
    readonly tag: string | null;
    /** The last run, at whatever definition version it ran (`run.version`). */
    readonly run: ShownRun | null;
    /** The parameters the phone asked that run with (the person's choices), to tell a run of other ones. */
    readonly asked: ParamValues | null;
    /** When the phone stored the run, by its own clock: the rate limit's "ran just now". */
    readonly ranAt: number | null;
    /**
     * The open rows the server hasn't taken yet, by table: its answer doesn't rule them, and they are sent again.
     * Of this version of the dashboard: a newer one keeps those of the tables that are the same (`sameTable`).
     * Every reader's: only `toggled` and `saved` change them.
     */
    readonly unsaved?: OpenRows | undefined;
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

/** How a loss without a refusal of its own shows. */
const NOT_LISTED = new DashboardSourceError('refused', 'Not in the list.', 404, DASHBOARD_ROUTE_CODES.notFound);
const SPACE_LOST = new DashboardSourceError('refused', 'The Space was lost.', 403, DASHBOARD_ROUTE_CODES.forbidden);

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

/** Whether a run has a figure from another day than its period's last. */
const hasOtherDays = (run: DashboardRunResponse | null): boolean =>
    Object.values(run?.blocks ?? {}).some(
        (answer) =>
            answer.status === 'ok' &&
            [answer.result.totalsRecorded, ...answer.result.rows.map((row) => row.recorded)].some((notes) =>
                Object.values(notes ?? {}).some((note) => 'sampledOn' in note),
            ),
    );

function checkDashboard(body: unknown): StoredDashboard | null {
    const stored = body as Partial<StoredDashboard> | null;
    return stored !== null &&
        typeof stored === 'object' &&
        (stored.v === 1 || stored.v === 2) &&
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

/** What an answer changed. */
export interface DashboardChange {
    /** The dashboards lost by it, and how that shows. */
    readonly lost: readonly string[];
    readonly refused: DashboardSourceError;
    /** The dashboard the server gave, whole. */
    readonly copy: StoredDashboard | null;
    /** Who heard it. */
    readonly by: object | undefined;
}

export interface DashboardCopies {
    /** Resolves once the list kept on disk is known. */
    readonly ready: Promise<void>;
    /** What is known now. */
    known(): Known;
    /** The refusal of the list, while there is none for the person. */
    listRefusal(): DashboardSourceError | null;
    /** The tick something is asked at: taken as the request is sent. */
    ask(): number;
    /** Judges an answer to what was asked at `asked`, and changes all that follows from it, at once. */
    hear(
        answer: DashboardAnswer,
        asked: number,
        /** A dashboard's whole copy, a refusal's error, and who hears it. */
        more?: { readonly copy?: StoredDashboard; readonly refused?: DashboardSourceError; readonly by?: object },
    ): Decision;
    /** Hears a dashboard, whole. */
    hearDashboard(copy: StoredDashboard, asked: number, by?: object): Decision;
    /** A dashboard's copy in memory: the last one heard, kept or loaded. */
    held(id: string): StoredDashboard | null;
    /** The same, else the disk's; null with none, or once lost. */
    load(id: string): Promise<StoredDashboard | null>;
    /**
     * Keeps more with a dashboard's copy, while that is the version held: its open rows, and with `ran` the run
     * it was just answered. Nothing else changes the run kept: a reader has only the last one it saw itself.
     */
    keep(copy: StoredDashboard, ran?: 'ran'): void;
    /** The person left a table of this version with these rows open: unsaved until `saved`. */
    toggled(id: string, version: number, table: string, rows: readonly string[]): void;
    /**
     * The server took these open rows, sent as this version's, or refused them for good: they are saved, but for
     * a table changed since. What waits as another version's isn't what was sent, though it may read the same.
     */
    saved(id: string, version: number, sent: OpenRows): void;
    /** Calls `listener` with each change, as it happens. */
    onChange(listener: (change: DashboardChange) => void): () => void;
    /** The person is no longer in a Space: its dashboards go. */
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
export function rowOf({ definition, ...summary }: DashboardResponse['dashboard']): DashboardListItem {
    const description = (definition as { description?: unknown } | null)?.description;
    return typeof description === 'string' ? { ...summary, description } : summary;
}

/** The copy with the run the phone keeps for the dashboard, none when it keeps none. */
const withRunOf = (held: StoredDashboard | undefined, copy: StoredDashboard): StoredDashboard => ({
    ...copy,
    run: held?.run ?? null,
    asked: held?.asked ?? null,
    ranAt: held?.ranAt ?? null,
});

/** The copy with these open rows unsaved, which show whatever else it says of their tables. */
const withUnsaved = (copy: StoredDashboard, unsaved: OpenRows | undefined): StoredDashboard => {
    if (unsaved === undefined || Object.keys(unsaved).length === 0) {
        return { ...copy, unsaved: undefined };
    }
    const { state } = copy.dashboard;
    const open = Object.fromEntries(
        Object.entries({ ...state?.open, ...unsaved }).map(([table, rows]) => [table, [...rows]]),
    );
    return { ...copy, unsaved, dashboard: { ...copy.dashboard, state: { params: state?.params ?? {}, open } } };
};

/**
 * Whether a table is written the same in two versions of a dashboard, so that its rows are the same ones and
 * those left open still mean what they did. Never one over metrics: which tables they read isn't said here, and
 * another version of a metric may read another.
 */
export function sameTable(was: DashboardResponse, is: DashboardResponse, name: string): boolean {
    if (was.dashboard.version === is.dashboard.version) {
        return true;
    }
    const [before, after] = [was, is].map(({ dashboard }) => {
        const def = readDashboardDefinition(dashboard.definition);
        const block = def && Object.hasOwn(def.blocks, name) ? def.blocks[name] : undefined;
        const query = def && blockSource(def as DashboardDefinition, name)?.query;
        const source = typeof query?.source === 'string' ? def?.sources[query.source] : undefined;
        return block?.type === 'table' && query && !standsForMetrics(query)
            ? canonicalJson([query, source ?? null, block.label.column, !!block.detail])
            : undefined;
    });
    return before !== undefined && before === after;
}

/** The open rows of a copy that a newer one keeps waiting for the server. */
const carried = ({ dashboard, unsaved }: StoredDashboard, next: StoredDashboard) =>
    unsaved &&
    Object.fromEntries(Object.entries(unsaved).filter(([table]) => sameTable(dashboard, next.dashboard, table)));

const keyOf = ({ dashboard: { dashboard } }: StoredDashboard) => dashboardCopyKey(dashboard.spaceId, dashboard.id);

/** Whether a copy goes by a removal. */
function goes(removal: DashboardRemoval, id: string, spaceId: string | null) {
    switch (removal.kind) {
        case 'dashboard':
            return id === removal.id;
        case 'elsewhere':
            return id === removal.id && spaceId !== removal.spaceId;
        case 'space':
            return spaceId === removal.spaceId;
        case 'unlisted':
            return !removal.keep.has(id);
        case 'all':
            return true;
    }
}

export interface DashboardCopiesOptions {
    /** The workspace's cache.db; none keeps them in memory only (the dev preview). */
    readonly db?: SqlConnection;
    readonly fetch?: AuthedFetch;
    readonly signal?: AbortSignal;
    readonly onError?: (error: unknown) => void;
    readonly now?: () => number;
}

export function createDashboardCopies(options: DashboardCopiesOptions = {}): DashboardCopies {
    const { db } = options;
    const onError = options.onError ?? (() => {});
    const store =
        db === undefined
            ? null
            : createBoundedStore<Stored>({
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
                  fetch: options.fetch ?? (() => Promise.reject(new Error('Every key is local.'))),
                  signal: options.signal,
                  // Every key is local: the bounded kind never reads one.
                  isLocal: () => true,
                  onError,
                  now: options.now,
              });
    let known = NOTHING_KNOWN;
    let refusal: DashboardSourceError | null = null;
    let closed = false;
    const copies = new Map<string, StoredDashboard>();
    const listeners = new Set<(change: DashboardChange) => void>();

    /** What waits for the disk: whether each key goes, and the copies to write, by key. */
    let removals: ((key: string) => boolean)[] = [];
    const writes = new Map<string, Stored>();
    let working: Promise<void> | null = null;
    const work = () => {
        // From the next turn on, so what one answer decides goes together.
        working ??= Promise.resolve().then(async () => {
            while (store !== null && (removals.length > 0 || writes.size > 0)) {
                if (removals.length > 0) {
                    const now = removals;
                    removals = [];
                    await store.dropKeys((key) => now.some((gone) => gone(key))).catch(onError);
                    continue;
                }
                const [[key, copy]] = writes as unknown as [[string, Stored]];
                writes.delete(key);
                await store.put(key, copy).catch(onError);
            }
            working = null;
        });
        return working;
    };
    const remove = (gone: (key: string) => boolean) => {
        if (store === null) {
            return;
        }
        removals.push(gone);
        for (const key of [...writes.keys()]) {
            if (gone(key)) {
                writes.delete(key);
            }
        }
    };
    const write = (key: string, copy: Stored) => {
        if (store !== null) {
            writes.set(key, copy.kind === 'dashboard' ? { ...copy, v: hasOtherDays(copy.run) ? 2 : 1 } : copy);
        }
    };
    /** Resolves once nothing waits for the disk. */
    const settled = async () => {
        while (working !== null) {
            await working;
        }
    };
    const onDisk = async (key: string) => (await store?.preload(key))?.state.value ?? null;
    const keys = async () =>
        db === undefined
            ? []
            : (
                  await db.all<{ key: string }>('SELECT DISTINCT key FROM rows WHERE collection = ?', [
                      DASHBOARD_COPIES_KIND,
                  ])
              ).map(({ key }) => key);

    const put = (copy: StoredDashboard) => {
        copies.set(copy.dashboard.dashboard.id, copy);
        write(keyOf(copy), copy);
        void work();
    };

    const storedCopy = async (id: string) => {
        const key = (await keys()).find((kept) => idOfKey(kept) === id);
        return key === undefined ? null : checkDashboard(await onDisk(key));
    };

    const api: DashboardCopies = {
        ready: Promise.resolve(),
        known: () => known,
        listRefusal: () => (known.list !== null && known.list.rows === null ? refusal : null),
        ask() {
            known = asking(known);
            return known.now;
        },
        hear(answer, asked, more = {}) {
            if (closed) {
                return { known, stands: false, again: false, lost: [], remove: [], listChanged: false };
            }
            const decision = decide(known, answer, asked);
            known = decision.known;
            const given = decision.stands ? (more.copy ?? null) : null;
            const held = given === null ? undefined : copies.get(given.dashboard.dashboard.id);
            const copy =
                given === null || answer.kind === 'stored'
                    ? given
                    : withUnsaved(withRunOf(held, given), held && carried(held, given));
            const gone = (id: string, spaceId: string | null) =>
                decision.remove.some((removal) => goes(removal, id, spaceId));
            if (decision.remove.length > 0) {
                for (const [id, { dashboard }] of [...copies]) {
                    if (gone(id, dashboard.dashboard.spaceId)) {
                        copies.delete(id);
                    }
                }
                remove((key) => {
                    const id = idOfKey(key);
                    return id !== null && gone(id, spaceOfKey(key));
                });
            }
            if (copy !== null) {
                copies.set(copy.dashboard.dashboard.id, copy);
                if (answer.kind !== 'stored') {
                    write(keyOf(copy), copy);
                }
            }
            if (decision.listChanged && known.list !== null) {
                const { list } = known;
                if (list.rows === null) {
                    refusal = more.refused ?? null;
                    remove((key) => key === LIST_KEY);
                } else {
                    const dashboards = [...list.rows];
                    write(LIST_KEY, { v: 1, kind: 'list', list: { schema: 1, dashboards }, storedAt: list.readAt });
                }
            }
            if (removals.length > 0 || writes.size > 0) {
                void work();
            }
            const refused = more.refused ?? (answer.kind === 'space-lost' ? SPACE_LOST : NOT_LISTED);
            for (const listener of [...listeners]) {
                listener({ lost: decision.lost, refused, copy: answer.kind === 'stored' ? null : copy, by: more.by });
            }
            return decision;
        },
        hearDashboard: (copy, asked, by) =>
            api.hear({ kind: 'dashboard', row: rowOf(copy.dashboard.dashboard) }, asked, { copy, by }),
        held: (id) => copies.get(id) ?? null,
        async load(id) {
            const held = copies.get(id);
            if (held !== undefined || store === null) {
                return held ?? null;
            }
            // A copy that can't be read is none: the server still is.
            const copy = await storedCopy(id).catch((error: unknown) => {
                onError(error);
                return null;
            });
            if (copy !== null && !copies.has(id)) {
                api.hear({ kind: 'stored', row: rowOf(copy.dashboard.dashboard) }, 0, { copy });
            }
            return copies.get(id) ?? null;
        },
        keep(next, ran) {
            const { id, version } = next.dashboard.dashboard;
            const held = copies.get(id);
            if (held?.dashboard.dashboard.version === version) {
                put(withUnsaved(ran === undefined ? withRunOf(held, next) : next, held.unsaved));
            }
        },
        toggled(id, version, table, rows) {
            const held = copies.get(id);
            if (held?.dashboard.dashboard.version === version) {
                put(withUnsaved(held, { ...held.unsaved, [table]: rows }));
            }
        },
        saved(id, version, sent) {
            const held = copies.get(id);
            if (held?.unsaved !== undefined && held.dashboard.dashboard.version === version) {
                const left = Object.entries(held.unsaved).filter(
                    ([table, rows]) =>
                        !Object.hasOwn(sent, table) || JSON.stringify(sent[table]) !== JSON.stringify(rows),
                );
                put(withUnsaved(held, Object.fromEntries(left)));
            }
        },
        onChange(listener) {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
        dropSpace(spaceId) {
            api.hear({ kind: 'space-lost', spaceId }, api.ask());
            return settled();
        },
        async heldSpaces() {
            const held = new Set((await keys()).map(spaceOfKey));
            held.delete(null);
            return held as Set<string>;
        },
        async flush() {
            await api.ready;
            await settled();
            await store?.flush();
        },
        async close() {
            closed = true;
            copies.clear();
            writes.clear();
            await settled();
            await store?.close();
        },
    };
    if (store === null) {
        return api;
    }
    /** The list kept, as something asked before anything else: what is lost while it is read is left out. */
    const readKept = async () => {
        const kept = checkList(await onDisk(LIST_KEY));
        if (kept !== null) {
            api.hear({ kind: 'stored-list', rows: kept.list.dashboards, readAt: kept.storedAt }, 0);
        }
    };
    return Object.assign(api, { ready: readKept().catch(onError) });
}
