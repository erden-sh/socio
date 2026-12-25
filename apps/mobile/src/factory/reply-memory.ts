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
const dismissed = new Set<string>();
const listeners = new Set<() => void>();
let version = 0;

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

/** Keeps a reply the broker took (any outcome that went through), with its pictures counted. */
export function rememberReply(session: string, text: string, pictures: number, at: number): void {
    const kept = (sent.get(session) ?? []).filter((reply) => at - reply.at < KEEP_MS);
    sent.set(session, [...kept, { at, text, pictures }].slice(-KEEP_PER_SESSION));
    changed();
}

/** Hides an undelivered reply once Send again put it back in the box. */
export function dismissUndelivered(key: string): void {
    dismissed.add(key);
    changed();
}

/** For tests: forgets everything. */
export function forgetReplies(): void {
    sent.clear();
    dismissed.clear();
    changed();
}

/**
 * The session's undelivered replies, newest first, each matched to the reply this phone sent nearest
 * its time (one reply per entry; the clocks lined up by the list's `brokerNow` against `localNow`).
 * `_version` is replyMemory's, so a caller works them out again when the memory changes.
 */
export function undeliveredRows(
    session: string,
    entries: readonly UndeliveredReply[],
    brokerNow: number,
    localNow: number,
    _version: number,
): UndeliveredRow[] {
    const offset = localNow - brokerNow;
    const mine = (sent.get(session) ?? []).filter((reply) => localNow - reply.at < KEEP_MS);
    const used = new Set<SentReply>();
    const rows: UndeliveredRow[] = [];
    for (const entry of [...entries].sort((a, b) => b.at - a.at)) {
        const key = `${session}|${entry.at}`;
        if (dismissed.has(key)) {
            continue;
        }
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
