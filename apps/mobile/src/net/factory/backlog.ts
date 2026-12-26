import { BrokerError, type BrokerConnection, call } from './waiting';

// The factory app's backlog client: the factory's projects (the backlog's streams) and their work items,
// as `factory work list` shows them, read through the Factory plugin (`GET /api/app/backlog`, socio-plugins
// factory/plugin, the read the lead's broker agent is adding; scope: /mnt/fast/tmp/factory-projects-backlog).
// The backlog lives in the plugin's own data, not on a machine, so it has no `machine`, and a broker behind
// Cloudflare Access has none: there it answers 404, read as `available: false`, never as an error, and the
// app shows no Projects (2026-12-25, the lead). Node-only, like waiting.ts.
//
// The answer is paged as the plugin's work list pages (`nextOffset`, null on the last page). An item this app
// can't read (no id or title) is left out and counted, never fails the rest. A state, category, kind or
// priority this app doesn't know is kept as the plugin wrote it.

export type BacklogCategory = 'not_started' | 'in_progress' | 'closed';
export type BacklogPriority = 'P0' | 'P1' | 'P2' | 'P3';

/** A project: one of the backlog's streams (Socio, Factory, Erden). */
export interface BacklogStream {
    readonly id: string;
    readonly name: string;
}

/** A work item: `socio-78`, `factory-333`. */
export interface BacklogItem {
    readonly id: string;
    /** Its project's stream id. */
    readonly stream: string;
    readonly title: string;
    /** What to do, as the item says it ('' when it says nothing). */
    readonly statement: string;
    /** `feature`, `bug`, `chore`, `decision`, or a newer one; null when absent. */
    readonly kind: string | null;
    /** `P0`–`P3`, or a newer one; null when absent. */
    readonly priority: BacklogPriority | (string & {}) | null;
    /** The workflow's own state (`inbox`, `doing`, `review`, …), as the plugin wrote it. */
    readonly state: string;
    /** What the state means: `not_started`, `in_progress`, `closed`, or a newer one. */
    readonly category: BacklogCategory | (string & {});
    /** The rank within its stream, lower first; null when absent. */
    readonly rank: number | null;
    /** Who holds it now (a session's name), or null when nobody does. */
    readonly holder: string | null;
    /** Its pull requests' addresses, in link order. */
    readonly pullRequests: readonly string[];
    /** Whether it waits on a person. */
    readonly needsOwner: boolean;
    /** When it last changed, in milliseconds since the epoch, or null. */
    readonly updatedAt: number | null;
}

export type BacklogAnswer =
    | {
          readonly available: true;
          readonly streams: readonly BacklogStream[];
          /** Every page's items, in the plugin's order (stream, then rank). */
          readonly items: readonly BacklogItem[];
          /** Items left out because this app couldn't read them. */
          readonly unreadable: number;
      }
    | { readonly available: false };

/** One page as the plugin answers it. */
export interface BacklogPage {
    readonly streams: readonly BacklogStream[];
    readonly items: readonly BacklogItem[];
    readonly unreadable: number;
    /** Where the next page starts, or null on the last. */
    readonly nextOffset: number | null;
}

/** The most pages read for one answer: a backlog past this many is cut, not read forever. */
export const MAX_PAGES = 20;

type Json = Readonly<Record<string, unknown>>;
const isRecord = (value: unknown): value is Json =>
    typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown): string | null => (typeof value === 'string' && value.trim() !== '' ? value : null);

/** An ISO time or milliseconds, as milliseconds; null for anything else. */
function time(value: unknown): number | null {
    if (typeof value === 'number' && Number.isFinite(value)) {
        return value;
    }
    if (typeof value === 'string') {
        const at = Date.parse(value);
        return Number.isFinite(at) ? at : null;
    }
    return null;
}

/** The pull request links: a list, or one per line as the plugin's `links` column keeps them; only http(s) ones. */
function pullRequests(value: unknown): string[] {
    const raw = Array.isArray(value) ? value : typeof value === 'string' ? value.split('\n') : [];
    return raw.flatMap((each: unknown) => {
        const url = typeof each === 'string' ? each.trim() : '';
        return /^https?:\/\/\S+$/.test(url) ? [url] : [];
    });
}

function readStream(raw: unknown): BacklogStream | null {
    if (!isRecord(raw)) {
        return null;
    }
    const id = text(raw.id);
    return id === null ? null : { id, name: text(raw.name) ?? id };
}

function readItem(raw: unknown): BacklogItem | null {
    if (!isRecord(raw)) {
        return null;
    }
    const id = text(raw.id);
    const title = text(raw.title);
    const stream = text(raw.stream);
    if (id === null || title === null || stream === null) {
        return null;
    }
    return {
        id,
        stream,
        title,
        statement: typeof raw.statement === 'string' ? raw.statement : '',
        kind: text(raw.kind),
        priority: text(raw.priority),
        state: text(raw.state) ?? 'unknown',
        category: text(raw.category) ?? 'not_started',
        rank: typeof raw.rank === 'number' && Number.isFinite(raw.rank) ? raw.rank : null,
        holder: text(raw.holder),
        pullRequests: pullRequests(raw.pull_requests ?? raw.links),
        needsOwner: raw.needs_owner === true || raw.needs_owner === 1,
        updatedAt: time(raw.updated_at),
    };
}

/** One page of the plugin's answer: its streams and items (`tasks`, as the work list names them, or `items`). */
export function readBacklogPage(raw: unknown): BacklogPage {
    if (!isRecord(raw)) {
        throw new TypeError("The backlog isn't an object.");
    }
    const rawItems = raw.items ?? raw.tasks;
    if (!Array.isArray(rawItems)) {
        throw new TypeError("The backlog's items aren't a list.");
    }
    const items = rawItems.map(readItem);
    const read = items.filter((item): item is BacklogItem => item !== null);
    const streams = (Array.isArray(raw.streams) ? raw.streams : [])
        .map(readStream)
        .filter((stream): stream is BacklogStream => stream !== null);
    const next = raw.nextOffset ?? raw.next_offset;
    return {
        streams,
        items: read,
        unreadable: items.length - read.length,
        nextOffset: typeof next === 'number' && Number.isInteger(next) && next > 0 ? next : null,
    };
}

/** The whole backlog, page after page; 404 (no such read, as on the Access path) is `available: false`. */
export async function loadBacklog(connection: BrokerConnection, signal?: AbortSignal): Promise<BacklogAnswer> {
    const streams = new Map<string, BacklogStream>();
    const items: BacklogItem[] = [];
    let unreadable = 0;
    let offset: number | null = 0;
    for (let page = 0; offset !== null && page < MAX_PAGES; page += 1) {
        let answer: BacklogPage;
        try {
            const path = offset === 0 ? '/api/backlog' : `/api/backlog?offset=${offset}`;
            answer = readBacklogPage(await call(connection, 'GET', path, undefined, signal));
        } catch (error) {
            if (page === 0 && error instanceof BrokerError && error.status === 404) {
                return { available: false };
            }
            throw error;
        }
        for (const stream of answer.streams) {
            streams.set(stream.id, stream);
        }
        items.push(...answer.items);
        unreadable += answer.unreadable;
        // A page that doesn't move on ends the read rather than asking for it again.
        offset = answer.nextOffset !== null && answer.nextOffset > offset ? answer.nextOffset : null;
    }
    return { available: true, streams: [...streams.values()], items, unreadable };
}

/** The items of one project, grouped by what their state means, each group in rank order (P2's lists). */
export function itemsByCategory(
    items: readonly BacklogItem[],
    stream: string,
): {
    readonly inProgress: readonly BacklogItem[];
    readonly notStarted: readonly BacklogItem[];
    readonly closed: readonly BacklogItem[];
} {
    const mine = items
        .filter((item) => item.stream === stream)
        .sort((a, b) => (a.rank ?? Infinity) - (b.rank ?? Infinity) || a.id.localeCompare(b.id));
    return {
        inProgress: mine.filter((item) => item.category === 'in_progress'),
        // A category this app doesn't know reads as not started: it's shown, never dropped.
        notStarted: mine.filter((item) => item.category !== 'in_progress' && item.category !== 'closed'),
        closed: mine.filter((item) => item.category === 'closed'),
    };
}
