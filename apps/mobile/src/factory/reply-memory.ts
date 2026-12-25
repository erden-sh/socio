import type { UndeliveredReply } from '../net/factory/sessions';

import { ago } from './waiting-view';

// The phone's own replies into sessions, for the ones the broker later says weren't delivered
// (socio-plugins#283). The broker lists each by when it took it and its state only ("the person knows
// what they wrote"), so this phone keeps what it sent, in memory for an hour, and matches each listed
// reply to its own by time. A reply sent from another phone, or before the app restarted, has no match:
// its row says when and why, with no preview and no Send again. Nothing is sent again by itself.

/** How long a sent reply is kept: the broker lists an hour's. */
export const KEEP_MS = 3_600_000;
/** How far apart this phone's send and the broker's record of it may be, after the clocks are lined up. */
export const MATCH_MS = 120_000;
/** At most this many replies kept per session. */
const KEEP_PER_SESSION = 20;

/** Why a reply wasn't delivered, by the broker's state. */
export const UNDELIVERED_REASON: Readonly<Record<string, string>> = {
    expired: 'It expired before the session took it.',
    refused: 'The session turned it away.',
    held: 'The session held it for an approval.',
    unconfirmed: 'It never showed up in the session.',
    error: "The send didn't go through.",
};
const UNKNOWN_REASON = "The session didn't take it.";

export const UNDELIVERED_TITLE = 'Not delivered';
export const SEND_AGAIN = 'Send again';
export const SEND_AGAIN_HINT = 'Puts this reply back in the box. Nothing is sent until you tap Send.';

interface SentReply {
    readonly at: number;
    readonly text: string;
    readonly pictures: number;
}

/** One undelivered reply as the session page shows it. */
export interface UndeliveredRow {
    readonly key: string;
    /** "Not delivered · 5 min ago". */
    readonly title: string;
    readonly reason: string;
    /** What this phone sent ('' for pictures only), or null when it has no match. */
    readonly text: string | null;
    /** "With 1 picture, which Send again doesn't put back.", or null. */
    readonly pictures: string | null;
}

const sent = new Map<string, SentReply[]>();
/** Dismissed entries, by key, with when this phone dismissed them. */
const dismissed = new Map<string, number>();
const listeners = new Set<() => void>();
let version = 0;
/** The memory's lifetime: one per plugin connection, ended by `forgetReplies`. */
let life = 0;

/** The memory's lifetime now: a send takes it as it starts, and its reply is kept only if it hasn't ended. */
export function replyLife(): number {
    return life;
}

function changed() {
    version += 1;
    for (const listener of listeners) {
        listener();
    }
}

/** For useSyncExternalStore: rows are worked out again when the memory changes. */
export const replyMemory = {
    subscribe(listener: () => void): () => void {
        listeners.add(listener);
        return () => listeners.delete(listener);
    },
    version: (): number => version,
};

/** Forgets every session's replies, and every dismissal, older than an hour. */
function sweep(now: number): void {
    for (const [session, replies] of sent) {
        const kept = replies.filter((reply) => now - reply.at < KEEP_MS);
        if (kept.length === 0) {
            sent.delete(session);
        } else if (kept.length < replies.length) {
            sent.set(session, kept);
        }
    }
    for (const [key, at] of dismissed) {
        if (now - at >= KEEP_MS) {
            dismissed.delete(key);
        }
    }
}

let timer: ReturnType<typeof setTimeout> | null = null;

/** Sweeps again when the oldest reply or dismissal turns an hour old, so nothing outlives it while idle. */
function schedule(): void {
    if (timer !== null) {
        clearTimeout(timer);
        timer = null;
    }
    let oldest = Infinity;
    for (const replies of sent.values()) {
        for (const reply of replies) {
            oldest = Math.min(oldest, reply.at);
        }
    }
    for (const at of dismissed.values()) {
        oldest = Math.min(oldest, at);
    }
    if (oldest === Infinity) {
        return;
    }
    timer = setTimeout(
        () => {
            timer = null;
            sweep(Date.now());
            changed();
            schedule();
        },
        Math.max(0, oldest + KEEP_MS - Date.now()),
    );
}

/**
 * Keeps a reply the broker took (any outcome that went through), with its pictures counted, unless the memory's
 * lifetime the send started in (`startedIn`, from `replyLife`) has ended: its connection closed while it was out.
 */
export function rememberReply(
    session: string,
    text: string,
    pictures: number,
    at: number,
    startedIn: number = life,
): void {
    if (startedIn !== life) {
        return;
    }
    sweep(at);
    sent.set(session, [...(sent.get(session) ?? []), { at, text, pictures }].slice(-KEEP_PER_SESSION));
    schedule();
    changed();
}

/** Hides an undelivered reply once Send again put its words back in the box. */
export function dismissUndelivered(key: string, at: number): void {
    sweep(at);
    dismissed.set(key, at);
    schedule();
    changed();
}

/** For tests: how many replies and dismissals are kept, across sessions. */
export function keptCounts(): { readonly replies: number; readonly dismissed: number } {
    let replies = 0;
    for (const list of sent.values()) {
        replies += list.length;
    }
    return { replies, dismissed: dismissed.size };
}

/**
 * Forgets every reply and dismissal: as the workspace's plugin connection closes (plugin-connection.tsx: a switch,
 * a sign-out, a wipe or a lock), so no reply outlives the sign-in it was sent with. Tests use it too.
 */
export function forgetReplies(): void {
    life += 1;
    sent.clear();
    dismissed.clear();
    schedule();
    changed();
}

/** The two clocks, read together: the broker's `now` in a list and this phone's when that list arrived. */
export interface ListClock {
    readonly brokerNow: number;
    readonly readAt: number;
}

/**
 * The session's undelivered replies, newest first, each matched to the reply this phone sent nearest
 * its time (one reply per entry; the clocks lined up by `clock`, read when the list arrived). Every
 * entry is matched before the dismissed ones are left out, so dismissing one never moves its words to
 * another. `localNow` is this phone's time now, for "5 min ago". `_version` is replyMemory's, so a
 * caller works them out again when the memory changes.
 */
export function undeliveredRows(
    session: string,
    entries: readonly UndeliveredReply[],
    clock: ListClock,
    localNow: number,
    _version: number,
): UndeliveredRow[] {
    const offset = clock.readAt - clock.brokerNow;
    const mine = (sent.get(session) ?? []).filter((reply) => localNow - reply.at < KEEP_MS);
    const used = new Set<SentReply>();
    const rows: UndeliveredRow[] = [];
    for (const entry of [...entries].sort((a, b) => b.at - a.at)) {
        const key = `${session}|${entry.at}`;
        const at = entry.at + offset;
        let match: SentReply | null = null;
        for (const reply of mine) {
            const gap = Math.abs(reply.at - at);
            if (!used.has(reply) && gap <= MATCH_MS && (match === null || gap < Math.abs(match.at - at))) {
                match = reply;
            }
        }
        if (match !== null) {
            used.add(match);
        }
        if (dismissed.has(key)) {
            continue;
        }
        const pictures = match?.pictures ?? 0;
        rows.push({
            key,
            title: `${UNDELIVERED_TITLE} · ${ago(at, localNow)}`,
            reason: UNDELIVERED_REASON[entry.state] ?? UNKNOWN_REASON,
            text: match === null ? null : match.text,
            pictures:
                pictures === 0
                    ? null
                    : `With ${pictures} ${pictures === 1 ? 'picture' : 'pictures'}, which Send again doesn't put back.`,
        });
    }
    return rows;
}
