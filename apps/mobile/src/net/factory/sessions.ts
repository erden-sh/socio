import { readAsk, type SessionAsk } from './session-ask';
import { type BrokerConnection, call } from './waiting';

export { readAsk, type SessionAsk } from './session-ask';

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
    /** The agent it runs (socio-plugins#294): `claude`, `codex`, or a newer one; null when the push doesn't say. */
    readonly harness: string | null;
    /** The repository its folder is in, as the push names it (factory-333), or null when it can't be told. */
    readonly project: SessionProject | null;
    readonly state: SessionState;
    /** Since when it is in that state, in milliseconds since the epoch, or null. */
    readonly since: number | null;
    /** The last assistant message, clipped at 300 characters; `more` says there is more. */
    readonly text: string;
    readonly more: boolean;
    /** Whether the phone can reply into it. */
    readonly reply: boolean;
    /**
     * The phone's replies of the last hour that ended not delivered (socio-plugins#283): when the broker
     * took each (its clock) and its state (`expired`, `refused`, `held`, `unconfirmed`, `error`, or a
     * newer one). Time and state only: the broker keeps no reply's text here.
     */
    readonly undelivered: readonly UndeliveredReply[];
    /**
     * The machine it runs on, when the Factory plugin joins several machines' sessions (its `machine`); absent
     * from a broker reached directly, whose sessions all run on its own machine (factory-393).
     */
    readonly machine?: string;
    /**
     * What it waits on you for, while it does (socio-plugins session-ask.ts, socio-231): null when it asks nothing or the
     * broker is older and doesn't say.
     */
    readonly ask?: SessionAsk | null;
}

/** A session's project badge (socio-plugins project-root.ts `projectBadge`): never a path. */
export interface SessionProject {
    /** A hash of the repository's path. */
    readonly id: string;
    /** The repository folder's name. */
    readonly name: string;
    /** Its avatar's letter, as the broker picked it. */
    readonly letter: string;
}

export interface UndeliveredReply {
    readonly at: number;
    readonly state: string;
}

/** The broker's undelivered list, leniently: an entry it can't read is skipped, not the whole session. */
function readUndelivered(raw: unknown): UndeliveredReply[] {
    if (!Array.isArray(raw)) {
        return [];
    }
    return raw.flatMap((entry: unknown) =>
        isRecord(entry) && typeof entry.at === 'number' && Number.isFinite(entry.at) && typeof entry.state === 'string'
            ? [{ at: entry.at, state: entry.state }]
            : [],
    );
}

export interface SessionsList {
    readonly sessions: readonly FactorySession[];
    /** The broker's clock, in milliseconds since the epoch. */
    readonly now: number;
    /**
     * This phone's clock when the list arrived (set by loadSessions, kept with the list through caching),
     * to line the broker's times up with this phone's. Absent for a list read some other way.
     */
    readonly readAt?: number;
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

const word = (value: unknown): string | null => (typeof value === 'string' && value.trim() !== '' ? value : null);

/** A project badge, or null when it is missing or not whole: one bad badge never fails the list. */
function readProject(raw: unknown): SessionProject | null {
    if (!isRecord(raw)) {
        return null;
    }
    const id = word(raw.id);
    const name = word(raw.name);
    const letter = word(raw.letter);
    return id === null || name === null || letter === null ? null : { id, name, letter };
}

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
        harness: word(raw.harness),
        project: readProject(raw.project),
        state,
        since: numOrNull(raw.since),
        text: typeof raw.text === 'string' ? raw.text : '',
        more: raw.more === true,
        reply: raw.reply === true,
        undelivered: readUndelivered(raw.undelivered),
        ...(typeof raw.machine === 'string' && raw.machine !== '' ? { machine: raw.machine } : {}),
        ...(raw.ask === undefined ? {} : { ask: readAsk(raw.ask) }),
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
    const list = readSessions(await call(connection, 'GET', '/api/sessions', undefined, signal));
    return { ...list, readAt: Date.now() };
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
 * What the broker said became of a reply (socio-plugins#283). A session that runs the factory-delivery
 * mod takes it through its inbox: `delivered` on the mod's receipt, `queued` once the mod took it and
 * waits for the busy session to be free, `waiting` while the mod hasn't taken it yet (it waits behind an
 * earlier message and expires if the mod doesn't take it within 10 minutes). Any other session gets it
 * through Claude Code's socket, which gives no receipt: `handed-over`, as does an answer this app
 * doesn't know.
 */
export type ReplyOutcome = 'delivered' | 'queued' | 'waiting' | 'handed-over';

/** The broker's answer to `POST /api/session-send`, read as its outcome. */
export function replyOutcome(answer: unknown): ReplyOutcome {
    if (!isRecord(answer) || answer.via !== 'inbox') {
        return 'handed-over';
    }
    if (answer.state === 'delivered') {
        return 'delivered';
    }
    if (answer.state === 'queued') {
        return answer.receipt === 'taken' ? 'queued' : 'waiting';
    }
    return 'handed-over';
}

/**
 * Replies into an interactive session (`POST /api/session-send`), and says what became of it
 * (`ReplyOutcome`). A reply the broker could not deliver is an error `not delivered: <detail>`
 * (delivery-words.ts words it).
 */
export async function replyToSession(
    connection: BrokerConnection,
    session: Pick<FactorySession, 'id'>,
    text: string,
    attachments: readonly string[] = [],
): Promise<ReplyOutcome> {
    const answer = await call(
        connection,
        'POST',
        '/api/session-send',
        attachments.length === 0
            ? { session: session.id, text }
            : { session: session.id, text, attachments: [...attachments] },
    );
    return replyOutcome(answer);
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
