import { type BrokerConnection, call } from './waiting';

// The factory app's Sessions client: the owner's interactive Claude Code sessions (tmux and Remote
// Control), not broker tasks (`GET /api/sessions`, `GET /api/session?id=`, BROKER.md "The phone app").
// Node-only, like waiting.ts. The broker lists only the sessions of profiles that show `sessions`,
// needs-you first, and names the account by its alias, never a login or profile name.

export type SessionState = 'needs-you' | 'idle' | 'working' | 'unknown';

const STATES: ReadonlySet<string> = new Set<SessionState>(['needs-you', 'idle', 'working', 'unknown']);

export interface FactorySession {
    readonly id: string;
    /** The session's own name (its registry name), as the broker sends it. */
    readonly name: string;
    /** The profile's display label. */
    readonly label: string;
    /** The account's display name, or null when the broker has none. */
    readonly account: string | null;
    readonly state: SessionState;
    /** Since when it is in that state, in milliseconds since the epoch, or null. */
    readonly since: number | null;
    /** The last assistant message, clipped at 300 characters; `more` says there is more. */
    readonly text: string;
    readonly more: boolean;
    /** Whether the phone can reply into it. */
    readonly reply: boolean;
}

export interface SessionsList {
    readonly sessions: readonly FactorySession[];
    /** The broker's clock, in milliseconds since the epoch. */
    readonly now: number;
}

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

function readSession(raw: unknown): FactorySession {
    if (!isRecord(raw)) {
        throw new TypeError("A session isn't an object.");
    }
    // A state this app doesn't know yet reads as unknown rather than failing the whole list.
    const state = typeof raw.state === 'string' && STATES.has(raw.state) ? (raw.state as SessionState) : 'unknown';
    return {
        id: str(raw.id, 'session id'),
        name: str(raw.name, 'session name'),
        label: str(raw.label, 'label'),
        account: typeof raw.account === 'string' ? raw.account : null,
        state,
        since: numOrNull(raw.since),
        text: typeof raw.text === 'string' ? raw.text : '',
        more: raw.more === true,
        reply: raw.reply === true,
    };
}

export function readSessions(raw: unknown): SessionsList {
    if (!isRecord(raw) || !Array.isArray(raw.sessions)) {
        throw new TypeError("The broker's sessions aren't a list.");
    }
    const now = numOrNull(raw.now);
    if (now === null) {
        throw new TypeError("The broker's clock isn't a number.");
    }
    return { sessions: raw.sessions.map(readSession), now };
}

export async function loadSessions(connection: BrokerConnection, signal?: AbortSignal): Promise<SessionsList> {
    return readSessions(await call(connection, 'GET', '/api/sessions', undefined, signal));
}

/** One session's whole last message (the list clips it at 300 characters). */
export async function loadSessionText(
    connection: BrokerConnection,
    session: Pick<FactorySession, 'id'>,
    signal?: AbortSignal,
): Promise<string> {
    const answer = await call(
        connection,
        'GET',
        `/api/session?id=${encodeURIComponent(session.id)}`,
        undefined,
        signal,
    );
    return str(isRecord(answer) ? answer.text : undefined, 'session text');
}

/**
 * Replies into an interactive session (`POST /api/session-send`): through Claude Code's own
 * cross-session socket, which gives no receipt, so success means the broker handed it over, not that
 * the session has read it. The broker types into the tmux pane only when nothing could be written.
 */
export async function replyToSession(
    connection: BrokerConnection,
    session: Pick<FactorySession, 'id'>,
    text: string,
    attachments: readonly string[] = [],
): Promise<void> {
    await call(
        connection,
        'POST',
        '/api/session-send',
        attachments.length === 0
            ? { session: session.id, text }
            : { session: session.id, text, attachments: [...attachments] },
    );
}

/**
 * One picture for a later reply (`POST /api/session/upload`, socio-plugins#285): JPEG, PNG, GIF or WebP
 * as base64, at most 640 KiB, saved in the broker's own folder for that session and removed when the
 * session ends. Answers its attachment id; a refusal is the broker's (413 too large or the session's
 * quota).
 */
export async function uploadSessionImage(
    connection: BrokerConnection,
    session: Pick<FactorySession, 'id'>,
    image: { readonly mediaType: string; readonly data: string },
): Promise<string> {
    const answer = await call(connection, 'POST', '/api/session/upload', {
        session: session.id,
        media_type: image.mediaType,
        data: image.data,
    });
    return str(isRecord(answer) ? answer.attachment : undefined, 'attachment');
}
