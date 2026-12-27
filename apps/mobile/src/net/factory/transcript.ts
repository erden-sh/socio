import { withDeadline } from './deadline';
import type { SessionState } from './sessions';
import { type BrokerConnection, BrokerUnreachableError, call, isTemporary } from './waiting';

// The factory app's transcript client: one interactive session's whole conversation, a page at a time
// (`GET /api/session/transcript?id=&after=|&before=&limit=`, socio-plugins factory/broker/docs/BROKER.md,
// "A session's transcript"). Node-only, like waiting.ts. No model runs on either side: the broker reads
// the session's transcript file from an opaque cursor each time.
//
// - Items come oldest first inside a page. `next` is the cursor for what came later (kept from the newest
//   page and from `after` reads only), `prev` for what came before (null at the start), `more` asks
//   again at once, and `reset` drops everything shown and reads the newest page again.
// - Tool inputs and results arrive redacted and clipped by the broker (`more` says a piece was cut).
// - An item of a kind this app doesn't know yet is left out and counted, never the whole page.

export type TranscriptItem =
    | {
          readonly id: string;
          /** When it was written, in milliseconds since the epoch; null when the record has no time. */
          readonly at: number | null;
          readonly kind: 'user' | 'assistant';
          readonly text: string;
          readonly more: boolean;
      }
    | {
          readonly id: string;
          readonly at: number | null;
          readonly kind: 'tool';
          readonly name: string;
          /** The call's input as JSON text, up to 4,000 characters. */
          readonly input: string;
          readonly more: boolean;
          readonly toolUseId: string | null;
      }
    | {
          readonly id: string;
          readonly at: number | null;
          readonly kind: 'tool-result';
          readonly toolUseId: string | null;
          /** Up to 16,000 characters; a picture is `[image]`. */
          readonly text: string;
          readonly more: boolean;
          /** The tool's own failure flag. */
          readonly error: boolean;
      }
    | {
          readonly id: string;
          readonly at: number | null;
          readonly kind: 'image';
          /** The person's own picture, or one in a tool's result (paired with its call by `toolUseId`). */
          readonly from: 'user' | 'tool';
          readonly toolUseId: string | null;
          /** The id `GET /api/session/image` takes; null for a picture the broker can't read (another source or type). */
          readonly image: string | null;
          readonly mediaType: string | null;
          /** From the picture's header; null when the broker read none. */
          readonly width: number | null;
          readonly height: number | null;
          readonly bytes: number | null;
          /** Over the broker's picture cap (640 KiB): never given, so never asked for. */
          readonly tooLarge: boolean;
      }
    | { readonly id: string; readonly at: number | null; readonly kind: 'note'; readonly text: string }
    | { readonly id: string; readonly at: number | null; readonly kind: 'turn-end'; readonly ok: boolean };

export interface TranscriptPage {
    readonly session: string;
    readonly name: string;
    readonly state: SessionState;
    /** Since when it is in that state, in milliseconds since the epoch, or null. */
    readonly since: number | null;
    readonly items: readonly TranscriptItem[];
    readonly next: string;
    readonly prev: string | null;
    readonly more: boolean;
    readonly reset: boolean;
    /** The broker's clock, in milliseconds since the epoch. */
    readonly now: number;
    /** Items this app could not read, left out. */
    readonly unreadable: number;
}

/** Where a page is read from: the newest page (no cursor), what came `after` a cursor, or `before` one. */
export type TranscriptCursor = { readonly after: string } | { readonly before: string } | null;

type Json = Readonly<Record<string, unknown>>;
const isRecord = (value: unknown): value is Json =>
    typeof value === 'object' && value !== null && !Array.isArray(value);
const str = (value: unknown, name: string): string => {
    if (typeof value !== 'string') {
        throw new TypeError(`The broker's ${name} isn't text.`);
    }
    return value;
};
const numOrNull = (value: unknown): number | null =>
    typeof value === 'number' && Number.isFinite(value) ? value : null;
const positive = (value: unknown): number | null =>
    typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
/** The picture types the broker gives (socio-plugins#284 IMAGE_TYPES) and the phone draws. */
export const IMAGE_TYPES: ReadonlySet<string> = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
const STATES: ReadonlySet<string> = new Set<SessionState>(['needs-you', 'idle', 'working', 'unknown']);

function readItem(raw: unknown): TranscriptItem {
    if (!isRecord(raw)) {
        throw new TypeError("A transcript item isn't an object.");
    }
    // The broker counts an item's time in seconds (0 when the record has none); the app in milliseconds.
    const seconds = numOrNull(raw.ts);
    const at = { id: str(raw.id, 'item id'), at: seconds === null || seconds <= 0 ? null : seconds * 1000 };
    const more = raw.more === true;
    const toolUseId = typeof raw.tool_use_id === 'string' ? raw.tool_use_id : null;
    switch (raw.kind) {
        case 'user':
        case 'assistant':
            return { ...at, kind: raw.kind, text: str(raw.text, 'text'), more };
        case 'tool':
            return {
                ...at,
                kind: 'tool',
                name: str(raw.name, 'tool'),
                input: str(raw.input, 'tool input'),
                more,
                toolUseId,
            };
        case 'tool-result':
            return {
                ...at,
                kind: 'tool-result',
                toolUseId,
                text: str(raw.text, 'tool output'),
                more,
                error: raw.error === true,
            };
        case 'image': {
            const image = typeof raw.image === 'string' && raw.image !== '' ? raw.image : null;
            const mediaType =
                typeof raw.media_type === 'string' && IMAGE_TYPES.has(raw.media_type) ? raw.media_type : null;
            return {
                ...at,
                kind: 'image',
                from: raw.from === 'tool' ? 'tool' : 'user',
                toolUseId,
                // A type this app can't draw is a picture it can't show.
                image: mediaType === null ? null : image,
                mediaType,
                width: positive(raw.width),
                height: positive(raw.height),
                bytes: positive(raw.bytes),
                tooLarge: raw.too_large === true,
            };
        }
        case 'note':
            return { ...at, kind: 'note', text: str(raw.text, 'note') };
        case 'turn-end':
            return { ...at, kind: 'turn-end', ok: raw.ok === true };
        default:
            throw new TypeError('A transcript item has a kind this app does not know.');
    }
}

export function readTranscript(raw: unknown): TranscriptPage {
    if (!isRecord(raw) || !Array.isArray(raw.items)) {
        throw new TypeError("The broker's transcript isn't a list.");
    }
    const now = numOrNull(raw.now);
    if (now === null) {
        throw new TypeError("The broker's clock isn't a number.");
    }
    const items: TranscriptItem[] = [];
    let unreadable = 0;
    for (const entry of raw.items) {
        try {
            items.push(readItem(entry));
        } catch {
            unreadable += 1;
        }
    }
    const state = typeof raw.state === 'string' && STATES.has(raw.state) ? (raw.state as SessionState) : 'unknown';
    return {
        session: str(raw.session, 'session'),
        name: str(raw.name, 'session name'),
        state,
        since: numOrNull(raw.since),
        items,
        next: str(raw.next, 'cursor'),
        prev: raw.prev === null || raw.prev === undefined ? null : str(raw.prev, 'cursor'),
        more: raw.more === true,
        reset: raw.reset === true,
        now,
        unreadable,
    };
}

/**
 * One picture of a session's transcript (`GET /api/session/image?id=&image=`): its bytes as a data URI,
 * read from the transcript on each request (the broker sends it no-store). The broker answers 413
 * for one over its cap and 404 for an id that no longer fits (the transcript was rewritten).
 */
export async function loadTranscriptImage(
    connection: BrokerConnection,
    session: string,
    image: string,
    signal?: AbortSignal,
): Promise<string> {
    const path = `/api/session/image?id=${encodeURIComponent(session)}&image=${encodeURIComponent(image)}`;
    const answer = await call(connection, 'GET', path, undefined, signal);
    const type = isRecord(answer) ? answer.media_type : undefined;
    const data = isRecord(answer) ? answer.data : undefined;
    if (typeof type !== 'string' || !IMAGE_TYPES.has(type) || typeof data !== 'string' || !BASE64.test(data)) {
        throw new TypeError("The broker's picture isn't one this app can show.");
    }
    return `data:${type};base64,${data}`;
}

const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

export async function loadTranscriptPage(
    connection: BrokerConnection,
    session: string,
    cursor: TranscriptCursor = null,
    signal?: AbortSignal,
): Promise<TranscriptPage> {
    // Cursors are opaque and need no encoding, but encoding one that needs none changes nothing.
    const at =
        cursor === null
            ? ''
            : 'after' in cursor
              ? `&after=${encodeURIComponent(cursor.after)}`
              : `&before=${encodeURIComponent(cursor.before)}`;
    const path = `/api/session/transcript?id=${encodeURIComponent(session)}${at}`;
    return readTranscript(await call(connection, 'GET', path, undefined, signal));
}

/** New items after those shown, by id (a record's items keep their ids wherever it is read from). */
export function appendItems(
    shown: readonly TranscriptItem[],
    fresh: readonly TranscriptItem[],
): readonly TranscriptItem[] {
    const seen = new Set(shown.map((item) => item.id));
    const added = fresh.filter((item) => !seen.has(item.id));
    return added.length === 0 ? shown : [...shown, ...added];
}

/** Earlier items before those shown, by id. */
export function prependItems(
    shown: readonly TranscriptItem[],
    earlier: readonly TranscriptItem[],
): readonly TranscriptItem[] {
    const seen = new Set(shown.map((item) => item.id));
    const added = earlier.filter((item) => !seen.has(item.id));
    return added.length === 0 ? shown : [...added, ...shown];
}

/** What a screen shows of a transcript, as the reader holds it. */
export interface TranscriptView {
    readonly items: readonly TranscriptItem[];
    /** The newest answer's session fields, or null before one. */
    readonly head: Pick<TranscriptPage, 'name' | 'state' | 'since' | 'now'> | null;
    /** There is something before the first item shown. */
    readonly earlier: boolean;
    readonly loadingEarlier: boolean;
    /** Items left out because this app could not read them, over every page read. */
    readonly unreadable: number;
    /**
     * A read's failure: the broker's words, or `unreachable` when no answer came at all; `temporary`: it may pass by
     * itself (offline, a 5xx, a timeout), so a Retry. The earlier page's when it failed, else the catch-up's.
     */
    readonly problem: TranscriptProblem | null;
    /**
     * Each read's own failure (Sol r3 on #524), so a lasting refusal of one and a temporary failure of the other
     * both show: `since`, the catch-up (Retry: `refresh`); `earlier`, the page before (Retry: `loadEarlier`).
     */
    readonly problems: { readonly since: TranscriptProblem | null; readonly earlier: TranscriptProblem | null };
    /** When the items shown were last read, on this device's clock. */
    readonly readAt: number | null;
}

export interface TranscriptProblem {
    readonly message: string;
    readonly unreachable: boolean;
    readonly temporary: boolean;
}

export interface TranscriptReader {
    readonly get: () => TranscriptView;
    readonly subscribe: (listener: () => void) => () => void;
    /** Reads what came since (the newest page the first time); one read at a time, a second waits its turn. */
    readonly refresh: () => Promise<void>;
    /** Reads the page before the first item shown. */
    readonly loadEarlier: () => Promise<void>;
    /** Tries the read that failed again: the earlier page when that was the one, else what came since (a Retry). */
    readonly retry: () => Promise<void>;
}

/** How many pages one refresh or one earlier read asks for at most, `more` or not: the rest comes next time. */
export const MAX_ROUNDS = 8;

const EMPTY: TranscriptView = {
    items: [],
    head: null,
    earlier: false,
    loadingEarlier: false,
    unreadable: 0,
    problem: null,
    problems: { since: null, earlier: null },
    readAt: null,
};

export function createTranscriptReader(
    connection: BrokerConnection,
    session: string,
    clock: () => number = Date.now,
): TranscriptReader {
    let view = EMPTY;
    /** Where the next `after` read goes on; null reads the newest page. */
    let next: string | null = null;
    let prev: string | null = null;
    const listeners = new Set<() => void>();
    // Each read's failure on its own (Sol r2 on #524): a catch-up that goes through clears only its own, so an
    // earlier page that failed keeps its Retry, and a Retry asks again for each read that failed.
    type Problem = TranscriptProblem;
    let sinceFailed: Problem | null = null;
    let earlierFailed: Problem | null = null;
    const set = (changes: Partial<TranscriptView>) => {
        view = {
            ...view,
            ...changes,
            problem: earlierFailed ?? sinceFailed,
            problems: { since: sinceFailed, earlier: earlierFailed },
        };
        for (const listener of [...listeners]) {
            listener();
        }
    };
    const problemOf = (error: unknown): Problem => ({
        message: error instanceof Error ? error.message : 'The factory could not be reached.',
        unreachable: error instanceof BrokerUnreachableError,
        temporary: isTemporary(error) || !(error instanceof Error),
    });
    const headOf = (page: TranscriptPage) => ({ name: page.name, state: page.state, since: page.since, now: page.now });
    /** A read given up (its deadline passed) commits nothing it read after. */
    const live = (signal: AbortSignal) => {
        if (signal.aborted) {
            throw new DOMException('Aborted', 'AbortError');
        }
    };

    // A read works on its own copies of the cursors and commits them with the items and counts it read,
    // all at once when it ends: a page that fails half way leaves both as they were, so the next read
    // asks for the same pages again instead of skipping the ones it had read (Sol r1 on #452). One
    // deadline covers the whole read, every page of it (deadline.ts; Sol r2 on #524).
    const catchUp = async (signal: AbortSignal) => {
        let items = view.items;
        let unreadable = view.unreadable;
        let head = view.head;
        let after = next;
        let first = prev;
        let resets = 0;
        for (let round = 0; round < MAX_ROUNDS; round += 1) {
            const newest = after === null;
            const page = await loadTranscriptPage(connection, session, newest ? null : { after: after ?? '' }, signal);
            live(signal);
            head = headOf(page);
            if (page.reset) {
                // The cursor fits nothing in the transcript as it is now: what shows is stale.
                after = null;
                first = null;
                items = [];
                unreadable = 0;
                resets += 1;
                if (resets > 1) {
                    break;
                }
                continue;
            }
            items = newest ? page.items : appendItems(items, page.items);
            if (newest) {
                first = page.prev;
            }
            after = page.next;
            unreadable += page.unreadable;
            if (!page.more) {
                break;
            }
        }
        live(signal);
        next = after;
        prev = first;
        if (first === null) {
            // Nothing before what shows any more (a reset): no earlier page left to retry.
            earlierFailed = null;
        }
        sinceFailed = null;
        set({ items, head, unreadable, earlier: prev !== null, readAt: clock() });
    };

    /** The page before the first item shown; on a reset, a catch-up instead, whose failure is its own. */
    const before = async (signal: AbortSignal): Promise<'earlier' | 'since'> => {
        if (prev === null) {
            earlierFailed = null;
            set({ loadingEarlier: false });
            return 'earlier';
        }
        set({ loadingEarlier: true });
        let got: readonly TranscriptItem[] = [];
        let unreadable = view.unreadable;
        let cursor: string | null = prev;
        for (let round = 0; round < MAX_ROUNDS && cursor !== null; round += 1) {
            const at: string = cursor;
            const page: TranscriptPage = await loadTranscriptPage(connection, session, { before: at }, signal);
            live(signal);
            if (page.reset) {
                next = null;
                prev = null;
                earlierFailed = null;
                set({ items: [], unreadable: 0, earlier: false, loadingEarlier: false });
                return 'since';
            }
            // A `before` page's `next` names only its own last record: the reader's `next` stays.
            got = prependItems(got, page.items);
            cursor = page.prev;
            unreadable += page.unreadable;
            // An empty page with a cursor before it: keep asking.
            if (got.length > 0) {
                break;
            }
        }
        live(signal);
        prev = cursor;
        earlierFailed = null;
        set({
            items: prependItems(view.items, got),
            unreadable,
            earlier: prev !== null,
            loadingEarlier: false,
        });
        return 'earlier';
    };

    // One read at a time, in the order asked; a refresh asked while another waits joins that one.
    let chain: Promise<void> = Promise.resolve();
    let waiting: Promise<void> | null = null;
    const queue = (run: () => Promise<void>) => {
        const done = chain.then(run);
        chain = done;
        return done;
    };
    const runSince = async () => {
        try {
            await withDeadline(catchUp);
        } catch (error) {
            sinceFailed = problemOf(error);
            set({ loadingEarlier: false });
        }
    };
    const refresh = () => {
        if (waiting === null) {
            const mine = queue(async () => {
                waiting = null;
                await runSince();
            });
            waiting = mine;
        }
        return waiting;
    };
    const loadEarlier = () =>
        view.loadingEarlier || prev === null
            ? Promise.resolve()
            : queue(async () => {
                  // One deadline over the whole read, a reset's catch-up included (Sol r3 on #524); a failure of
                  // that catch-up is the catch-up's, which its Retry reads again.
                  let phase = 'earlier' as 'earlier' | 'since';
                  try {
                      await withDeadline(async (signal) => {
                          if ((await before(signal)) === 'since') {
                              // The transcript was rewritten: read it again from the newest page.
                              phase = 'since';
                              await catchUp(signal);
                          }
                      });
                  } catch (error) {
                      if (phase === 'since') {
                          sinceFailed = problemOf(error);
                      } else {
                          earlierFailed = problemOf(error);
                      }
                      set({ loadingEarlier: false });
                  }
              });
    return {
        get: () => view,
        subscribe: (listener) => {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
        refresh,
        loadEarlier,
        retry: () =>
            Promise.all([
                sinceFailed === null ? Promise.resolve() : refresh(),
                earlierFailed === null ? Promise.resolve() : loadEarlier(),
            ]).then(() => undefined),
    };
}

const readers = new WeakMap<BrokerConnection, Map<string, TranscriptReader>>();

/** The one reader of a session's transcript per connection: its screen and its tool details share it. */
export function transcriptReaderFor(connection: BrokerConnection, session: string): TranscriptReader {
    let bySession = readers.get(connection);
    if (bySession === undefined) {
        bySession = new Map();
        readers.set(connection, bySession);
    }
    let reader = bySession.get(session);
    if (reader === undefined) {
        reader = createTranscriptReader(connection, session);
        bySession.set(session, reader);
    }
    return reader;
}
