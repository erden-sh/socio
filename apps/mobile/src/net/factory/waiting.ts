import type { FetchFunction } from '../fetch-function';
import { readJson } from '../read-body';

// The factory app's "Waiting on you" client (the Factory variant only; nothing in Socio's
// build imports it). The broker's HTTP API (socio-plugins factory/broker/docs/BROKER.md, "The phone
// app"): `GET /api/waiting` lists what waits on the person across every session and account, and
// three POSTs answer it. It runs under Node in tests, so it loads no React Native package.
//
// - How a request gets through Cloudflare Access and the broker's pairing is the connection's own
//   `headers` (src/net/factory/connection.ts); this file never sees a token or a cookie.
// - The broker checks `Origin` on every POST, so each one sends the broker's own origin.
// - Names are the broker's display labels, never a profile or login name.

/** What the app calls itself to the broker, in `X-Factory-Client`. */
export const CLIENT_NAME = 'factory-mobile/1';

export interface BrokerConnection {
    /** `https://factory.erden.sh`, no trailing slash. */
    readonly origin: string;
    readonly fetch: FetchFunction;
    /** The headers that authenticate a request; read at each call, since a sign-in may renew them. */
    readonly headers: () => Readonly<Record<string, string>>;
    /** Hears the broker's change signals (a screen then reads again); absent where there is no stream. */
    readonly changes?: (listener: (change: { type: string; task: string | null }) => void) => () => void;
}

interface WaitingBase {
    readonly task: string;
    /** The task's goal, clipped by the broker. */
    readonly goal: string;
    /** The account's display label, or null. */
    readonly account: string | null;
    /** The profile's display label. */
    readonly label: string;
    /** Whether the chat view is open for this task. */
    readonly chat: boolean;
    /** The text, clipped at 600 characters; `more` says there is more. */
    readonly text: string;
    readonly more: boolean;
    /** When it began waiting, in milliseconds since the epoch. */
    readonly at: number;
}

export interface WaitingApproval extends WaitingBase {
    readonly type: 'approval';
    readonly id: number;
    /** Seconds left to decide. */
    readonly expiresIn: number;
}

export interface WaitingQuestion extends WaitingBase {
    readonly type: 'question';
    readonly question: string;
}

export interface WaitingResult extends WaitingBase {
    readonly type: 'result';
    readonly state: 'done' | 'failed';
    /** The result revision to acknowledge. */
    readonly rev: number;
}

export type WaitingItem = WaitingApproval | WaitingQuestion | WaitingResult;

/**
 * One of the owner's interactive Claude Code sessions waiting on them (a profile that shows both
 * `sessions` and `waiting`): needs-you at once, idle after a while. It has no task; "Got it"
 * acknowledges it at its state (`rev`) until that state changes.
 */
export interface WaitingSession {
    readonly type: 'session';
    readonly session: string;
    /** The session's own name. */
    readonly name: string;
    readonly state: string;
    /** The state's time, which the acknowledgement names. */
    readonly rev: number;
    readonly account: string | null;
    readonly label: string;
    /** The last assistant message, clipped at 300 characters; `more` says there is more. */
    readonly text: string;
    readonly more: boolean;
    readonly at: number;
}

export interface WaitingList {
    /** What waits on a task: approvals, questions and results. */
    readonly items: readonly WaitingItem[];
    /** Interactive sessions waiting on the owner. */
    readonly sessions: readonly WaitingSession[];
    /** Items this app could not read (a kind it doesn't know yet, or a malformed one): left out, counted. */
    readonly unreadable: number;
    /** The broker's clock, in milliseconds since the epoch. */
    readonly now: number;
}

/** The broker refused or failed: its own message, which says why in plain words. */
export class BrokerError extends Error {
    readonly status: number;
    constructor(status: number, message: string) {
        super(message);
        this.name = 'BrokerError';
        this.status = status;
    }
}

/** No answer at all: the request never reached the broker (no network, the host down). */
export class BrokerUnreachableError extends Error {
    constructor() {
        super('The factory could not be reached.');
        this.name = 'BrokerUnreachableError';
    }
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
const num = (value: unknown, name: string): number => {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw new TypeError(`The broker's ${name} isn't a number.`);
    }
    return value;
};

function readItem(raw: unknown): WaitingItem {
    if (!isRecord(raw)) {
        throw new TypeError("A waiting item isn't an object.");
    }
    const base = {
        task: str(raw.task, 'task'),
        goal: str(raw.goal, 'goal'),
        account: typeof raw.account === 'string' ? raw.account : null,
        label: str(raw.label, 'label'),
        chat: raw.chat === true,
        text: str(raw.text, 'text'),
        more: raw.more === true,
        at: num(raw.at, 'time'),
    };
    switch (raw.type) {
        case 'approval':
            return {
                ...base,
                type: 'approval',
                id: num(raw.id, 'approval id'),
                expiresIn: num(raw.expires_in, 'expiry'),
            };
        case 'question':
            return { ...base, type: 'question', question: str(raw.question, 'question id') };
        case 'result': {
            const state = raw.state;
            if (state !== 'done' && state !== 'failed') {
                throw new TypeError("A result's state isn't done or failed.");
            }
            return { ...base, type: 'result', state, rev: num(raw.rev, 'revision') };
        }
        default:
            throw new TypeError('A waiting item has a kind this app does not know.');
    }
}

function readSessionItem(raw: Json): WaitingSession {
    return {
        type: 'session',
        session: str(raw.session, 'session'),
        name: str(raw.goal, 'session name'),
        state: str(raw.state, 'session state'),
        rev: num(raw.rev, 'revision'),
        account: typeof raw.account === 'string' ? raw.account : null,
        label: str(raw.label, 'label'),
        text: typeof raw.text === 'string' ? raw.text : '',
        more: raw.more === true,
        at: num(raw.at, 'time'),
    };
}

/**
 * The list `GET /api/waiting` answers with. One item this app can't read (a kind the broker added
 * since, or a malformed one) is left out and counted, never the whole list: an Inbox that shows
 * nothing because of one item hides everything else that waits.
 */
export function readWaiting(raw: unknown): WaitingList {
    if (!isRecord(raw) || !Array.isArray(raw.items)) {
        throw new TypeError("The broker's waiting list isn't a list.");
    }
    const items: WaitingItem[] = [];
    const sessions: WaitingSession[] = [];
    let unreadable = 0;
    for (const entry of raw.items) {
        try {
            if (isRecord(entry) && entry.type === 'session') {
                sessions.push(readSessionItem(entry));
            } else {
                items.push(readItem(entry));
            }
        } catch {
            unreadable += 1;
        }
    }
    return { items, sessions, unreadable, now: num(raw.now, 'clock') };
}

/** "Got it" on a waiting session (`POST /api/session-ack`), at the state it was shown in. */
export async function acknowledgeSession(
    connection: BrokerConnection,
    item: Pick<WaitingSession, 'session' | 'rev'>,
): Promise<void> {
    await call(connection, 'POST', '/api/session-ack', { session: item.session, rev: item.rev });
}

export async function call(
    connection: BrokerConnection,
    method: 'GET' | 'POST',
    path: string,
    body: Json | undefined,
    signal?: AbortSignal,
): Promise<unknown> {
    // `x-factory-client` names the app to the broker, which has no browser to tell it by; the
    // connection's own headers (the sign-in) come last and win.
    const headers: Record<string, string> = {
        accept: 'application/json',
        'x-factory-client': CLIENT_NAME,
        ...connection.headers(),
    };
    if (body !== undefined) {
        headers['content-type'] = 'application/json';
        headers.origin = connection.origin;
    }
    // A fetch that throws got no answer: told apart from the broker's own refusals, so a screen can say
    // it's offline only when it is. A canceled read stays what it was.
    const response = await connection
        .fetch(`${connection.origin}${path}`, {
            method,
            headers,
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
            ...(signal === undefined ? {} : { signal }),
        })
        .catch((error: unknown) => {
            throw signal?.aborted === true ? error : new BrokerUnreachableError();
        });
    const answer = await readJson(response, signal).catch(() => null);
    if (!response.ok) {
        const message =
            isRecord(answer) && typeof answer.error === 'string'
                ? answer.error
                : `The broker answered ${response.status}.`;
        throw new BrokerError(response.status, message);
    }
    // A success is the broker's own JSON object. Anything else (an Access login page served with a 200
    // after the sign-in expired, a proxy's page) reached no broker, so nothing the person did went through.
    if (!isRecord(answer)) {
        throw new BrokerError(
            response.status,
            "The factory's answer wasn't the broker's. Sign in again; nothing was sent.",
        );
    }
    return answer;
}

/** The whole request behind a pending approval (`GET /api/approval?id=`): nothing clipped, with its folder. */
export interface ApprovalDetail {
    readonly id: number;
    readonly task: string;
    readonly tool: string;
    /** The folder the request acts in. */
    readonly cwd: string;
    /** The request's input as the broker prints it, whole. */
    readonly input: string;
}

export function readApprovalDetail(raw: unknown): ApprovalDetail {
    if (!isRecord(raw)) {
        throw new TypeError("The broker's approval isn't an object.");
    }
    return {
        id: num(raw.id, 'approval id'),
        task: str(raw.task, 'task'),
        tool: str(raw.tool, 'tool'),
        cwd: str(raw.cwd, 'folder'),
        input: str(raw.input, 'input'),
    };
}

export async function loadApprovalDetail(
    connection: BrokerConnection,
    id: number,
    signal?: AbortSignal,
): Promise<ApprovalDetail> {
    return readApprovalDetail(await call(connection, 'GET', `/api/approval?id=${id}`, undefined, signal));
}

export async function loadWaiting(connection: BrokerConnection, signal?: AbortSignal): Promise<WaitingList> {
    return readWaiting(await call(connection, 'GET', '/api/waiting', undefined, signal));
}

/** Answers an open question; the text is kept whole or refused by the broker. */
export async function answerQuestion(
    connection: BrokerConnection,
    item: Pick<WaitingQuestion, 'task' | 'question'>,
    text: string,
): Promise<void> {
    await call(connection, 'POST', '/api/answer', { task: item.task, question: item.question, text });
}

export async function decideApproval(
    connection: BrokerConnection,
    item: Pick<WaitingApproval, 'id'>,
    decision: 'allow' | 'deny',
): Promise<void> {
    await call(connection, 'POST', '/api/approve', { id: item.id, decision });
}

/** Dismisses a finished item; a stale `rev` is refused, so a result that changed since isn't lost. */
export async function acknowledgeResult(connection: BrokerConnection, item: WaitingResult): Promise<void> {
    await call(connection, 'POST', '/api/ack', { task: item.task, rev: item.rev });
}
