import { BrokerError, type BrokerConnection, call } from './waiting';

// The factory app's backlog client: the factory's projects (the backlog's streams) and their work items, read
// through the Factory plugin's `GET /api/app/backlog` (socio-plugins#296, factory/plugin/src/server/api.ts). The
// backlog lives in the plugin's own data, not on a machine, so it has no `machine`. Node-only, like waiting.ts.
//
// The plugin answers `{ projects: [{ id, name }], projectsMore?, tasks: [...], remaining, nextOffset }`: every project
// (past 10,000 it says `projectsMore`), and a page of 100 tasks in the backlog's order (project, then rank), open ones
// only unless `closed=1`. A task's statement is cut at 300 characters in a list (`more: true`); `task=<id>` answers that
// one task whole. Admins read it; members only when an admin turns on BACKLOG_MEMBERS, else 403. An older plugin, or a
// broker reached directly, has no such read: 404. Both are `available: false` with the reason, never an error.
//
// A task this app can't read (no id, title or project) is left out and counted, never fails the rest. A state, category
// or priority this app doesn't know is kept as the plugin wrote it.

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
    /** What to do, as the item says it ('' when it says nothing); cut in a list when `statementMore`. */
    readonly statement: string;
    /** The list cut the statement: `loadBacklogItem` reads it whole. */
    readonly statementMore: boolean;
    /** `P0`–`P3`, or a newer one; null when absent. */
    readonly priority: BacklogPriority | (string & {}) | null;
    /** The workflow's own state (`inbox`, `doing`, `review`, …), as the plugin wrote it. */
    readonly state: string;
    /** What the state means: `not_started`, `in_progress`, `closed`, or a newer one. */
    readonly category: BacklogCategory | (string & {});
    /** Who holds it now (a session's name), or null when nobody does. */
    readonly holder: string | null;
    /** Its pull requests' addresses, in link order. */
    readonly pullRequests: readonly string[];
    /**
     * What GitHub says of those the plugin has read (plugin 0.26.3 `prs`, socio-plugins pr-info.ts): each one's number,
     * title, state and checks. One that is pending, unread or not readable by the plugin isn't here: its address shows.
     */
    readonly pullRequestsRead: readonly PullRequestInfo[];
    /** When it last changed, in milliseconds since the epoch, or null. */
    readonly updatedAt: number | null;
}

/** A pull request as GitHub has it now, read by the plugin (pr-info.ts `PrInfo`). */
export interface PullRequestInfo {
    readonly url: string;
    readonly number: number;
    readonly title: string;
    /** `draft`, `open`, `merged`, `closed`, or a newer one. */
    readonly state: 'draft' | 'open' | 'merged' | 'closed' | (string & {});
    /** Its head commit's checks summed up; null when GitHub gave none to read (the token may lack checks:read). */
    readonly checks: 'passing' | 'failing' | 'pending' | 'none' | null;
}

/** Why the backlog isn't shown: the plugin has no such read (`missing`), or keeps it to admins (`refused`). */
export type BacklogUnavailable = 'missing' | 'refused';

export type BacklogAnswer =
    | {
          readonly available: true;
          readonly streams: readonly BacklogStream[];
          /** Every page's items, in the plugin's order (project, then rank), closed ones too. */
          readonly items: readonly BacklogItem[];
          /** Items left out because this app couldn't read them. */
          readonly unreadable: number;
          /** The plugin named only its first 10,000 projects, or this app stopped after MAX_PAGES pages of items. */
          readonly cut: boolean;
      }
    | { readonly available: false; readonly why: BacklogUnavailable };

/** One page as the plugin answers it. */
export interface BacklogPage {
    readonly streams: readonly BacklogStream[];
    readonly items: readonly BacklogItem[];
    readonly unreadable: number;
    /** The plugin named only some of its projects. */
    readonly projectsMore: boolean;
    /** Where the next page starts, or null on the last. */
    readonly nextOffset: number | null;
}

/** The most pages read for one answer (100 items each): a backlog past this many is cut, not read forever. */
export const MAX_PAGES = 20;

type Json = Readonly<Record<string, unknown>>;
const isRecord = (value: unknown): value is Json =>
    typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown): string | null => (typeof value === 'string' && value.trim() !== '' ? value : null);

/** An ISO time as milliseconds; null for anything else. */
function time(value: unknown): number | null {
    if (typeof value !== 'string') {
        return null;
    }
    const at = Date.parse(value);
    return Number.isFinite(at) ? at : null;
}

/** The pull request links, as the plugin lists them; only http(s) ones. */
function pullRequests(value: unknown): string[] {
    return (Array.isArray(value) ? value : []).flatMap((each: unknown) => {
        const url = typeof each === 'string' ? each.trim() : '';
        return /^https?:\/\/\S+$/.test(url) ? [url] : [];
    });
}

const CHECKS: ReadonlySet<string> = new Set(['passing', 'failing', 'pending', 'none']);

/**
 * The read pull requests of a task's `prs`: a pending one (`{url, pending: true}`), one with no title or number, and
 * any that isn't a link of the task are left out, so the address shows for them. Unknown checks count as none read.
 */
function pullRequestsRead(value: unknown, links: readonly string[]): PullRequestInfo[] {
    return (Array.isArray(value) ? value : []).flatMap((raw: unknown): PullRequestInfo[] => {
        if (!isRecord(raw) || raw.pending === true) {
            return [];
        }
        const url = typeof raw.url === 'string' ? raw.url.trim() : '';
        const title = text(raw.title);
        const state = text(raw.state);
        const number = raw.number;
        if (!links.includes(url) || title === null || state === null) {
            return [];
        }
        if (typeof number !== 'number' || !Number.isInteger(number) || number < 1) {
            return [];
        }
        const checks = typeof raw.checks === 'string' && CHECKS.has(raw.checks) ? raw.checks : null;
        return [{ url, number, title, state, checks: checks as PullRequestInfo['checks'] }];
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
    const links = pullRequests(raw.links);
    return {
        id,
        stream,
        title,
        statement: typeof raw.statement === 'string' ? raw.statement : '',
        statementMore: raw.more === true,
        priority: text(raw.priority),
        state: text(raw.state) ?? 'unknown',
        category: text(raw.category) ?? 'not_started',
        holder: text(raw.holder),
        pullRequests: links,
        pullRequestsRead: pullRequestsRead(raw.prs, links),
        updatedAt: time(raw.updated_at),
    };
}

/** One page of the plugin's answer: its projects and a page of their tasks. */
export function readBacklogPage(raw: unknown): BacklogPage {
    if (!isRecord(raw)) {
        throw new TypeError("The backlog isn't an object.");
    }
    if (!Array.isArray(raw.tasks)) {
        throw new TypeError("The backlog's tasks aren't a list.");
    }
    const items = raw.tasks.map(readItem);
    const read = items.filter((item): item is BacklogItem => item !== null);
    const streams = (Array.isArray(raw.projects) ? raw.projects : [])
        .map(readStream)
        .filter((stream): stream is BacklogStream => stream !== null);
    const next = raw.nextOffset;
    return {
        streams,
        items: read,
        unreadable: items.length - read.length,
        projectsMore: raw.projectsMore === true,
        nextOffset: typeof next === 'number' && Number.isInteger(next) && next > 0 ? next : null,
    };
}

/** A refusal that means "not shown here" rather than a failure: 404 (no such read) or 403 (admins only). */
function unavailable(error: unknown): BacklogUnavailable | null {
    if (!(error instanceof BrokerError)) {
        return null;
    }
    return error.status === 404 ? 'missing' : error.status === 403 ? 'refused' : null;
}

/** The whole backlog, closed items too (P2's Done), page after page. */
export async function loadBacklog(connection: BrokerConnection, signal?: AbortSignal): Promise<BacklogAnswer> {
    const streams = new Map<string, BacklogStream>();
    const items: BacklogItem[] = [];
    let unreadable = 0;
    let projectsMore = false;
    let offset: number | null = 0;
    let page = 0;
    for (; offset !== null && page < MAX_PAGES; page += 1) {
        let answer: BacklogPage;
        try {
            const path = offset === 0 ? '/api/backlog?closed=1' : `/api/backlog?closed=1&offset=${offset}`;
            answer = readBacklogPage(await call(connection, 'GET', path, undefined, signal));
        } catch (error) {
            const why = page === 0 ? unavailable(error) : null;
            if (why !== null) {
                return { available: false, why };
            }
            throw error;
        }
        for (const stream of answer.streams) {
            streams.set(stream.id, stream);
        }
        items.push(...answer.items);
        unreadable += answer.unreadable;
        projectsMore ||= answer.projectsMore;
        // A page that doesn't move on ends the read rather than asking for it again.
        offset = answer.nextOffset !== null && answer.nextOffset > offset ? answer.nextOffset : null;
    }
    return { available: true, streams: [...streams.values()], items, unreadable, cut: projectsMore || offset !== null };
}

/** One item whole (`task=<id>`): its statement uncut. Null when the backlog has no such item now. */
export async function loadBacklogItem(
    connection: BrokerConnection,
    id: string,
    signal?: AbortSignal,
): Promise<BacklogItem | null> {
    let answer: BacklogPage;
    try {
        answer = readBacklogPage(
            await call(connection, 'GET', `/api/backlog?task=${encodeURIComponent(id)}`, undefined, signal),
        );
    } catch (error) {
        if (error instanceof BrokerError && error.status === 404) {
            return null;
        }
        throw error;
    }
    return answer.items.find((item) => item.id === id) ?? null;
}

/** The items of one project, grouped by what their state means, each in the backlog's order (P1's counts). */
export function itemsByCategory(
    items: readonly BacklogItem[],
    stream: string,
): {
    readonly inProgress: readonly BacklogItem[];
    readonly notStarted: readonly BacklogItem[];
    readonly closed: readonly BacklogItem[];
} {
    const mine = items.filter((item) => item.stream === stream);
    return {
        inProgress: mine.filter((item) => item.category === 'in_progress'),
        // A category this app doesn't know reads as not started: it's shown, never dropped.
        notStarted: mine.filter((item) => item.category !== 'in_progress' && item.category !== 'closed'),
        closed: mine.filter((item) => item.category === 'closed'),
    };
}
