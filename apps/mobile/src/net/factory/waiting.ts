import type { FetchFunction } from '../fetch-function';
import { readJson } from '../read-body';

import { readAsk, type SessionAsk } from './session-ask';

// The factory app's "Waiting on you" client (the Factory variant only; nothing in Socio's
// build imports it). The broker's HTTP API (socio-plugins factory/broker/docs/BROKER.md, "The phone
// app"): `GET /api/waiting` lists what waits on the person across every session and account, and
// three POSTs answer it. It runs under Node in tests, so it loads no React Native package.
//
// - How a request reaches a broker is the connection's own (plugin-transport.ts, through the workspace's
//   Factory plugin); this file never sees a token or a cookie.
// - The broker checks `Origin` on every POST, so each one sends the broker's own origin.
// - Names are the broker's display labels, never a profile or login name.

/** The broker says something changed: its event type, and the task it is about (null: all of them). */
export interface Change {
    readonly type: string;
    readonly task: string | null;
}

/** What the app calls itself to the broker, in `X-Factory-Client`. */
export const CLIENT_NAME = 'factory-mobile/1';

export interface BrokerConnection {
    /** The origin the clients address the broker at (the transport's `PLUGIN_ROUTE_ORIGIN`), no trailing slash. */
    readonly origin: string;
    readonly fetch: FetchFunction;
    /** The headers that authenticate a request; read at each call, since a sign-in may renew them. */
    readonly headers: () => Readonly<Record<string, string>>;
    /** Hears the broker's change signals (a screen then reads again); absent where there is no stream. */
    readonly changes?: (listener: (change: Change) => void) => () => void;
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

/**
 * A task's pending approval. The broker never lets one run out: it waits for a person, and says how
 * long it has waited and how many notices went out about it (BROKER.md, "Approvals").
 */
export interface WaitingApproval extends WaitingBase {
    readonly type: 'approval';
    readonly interactive: false;
    readonly id: number;
    /** Seconds it has waited, by the broker's clock when the list was read. */
    readonly waited: number;
    /** How many notices went out about it (the first included). */
    readonly notices: number;
    /** It went to the lead seat after the notices ran out. */
    readonly escalated: boolean;
}

/** An answer a task's question offers as a button: its short label, and the text a tap answers with. */
export interface QuestionChoice {
    readonly label: string;
    readonly text: string;
}

export interface WaitingQuestion extends WaitingBase {
    readonly type: 'question';
    readonly question: string;
    /** The answers the task offers (at most 6); none from a broker before factory-136. */
    readonly choices: readonly QuestionChoice[];
}

export interface WaitingResult extends WaitingBase {
    readonly type: 'result';
    readonly state: 'done' | 'failed';
    /** The result revision to acknowledge. */
    readonly rev: number;
}

export type WaitingItem = WaitingApproval | WaitingQuestion | WaitingResult;

/**
 * An account that needs a Claude sign-in (factory-316, broker.ts waiting()): the sign-in page to open,
 * and the code it shows, which goes back through `sendSigninCode`. No task: it's the account's.
 */
export interface WaitingSignin {
    readonly type: 'signin';
    /** `signin:<account>`. */
    readonly id: string;
    /** The account's label, which the code is sent for. */
    readonly account: string;
    readonly goal: string;
    readonly text: string;
    /** The sign-in page: an https address only, else null (nothing to open). */
    readonly url: string | null;
    readonly at: number;
    /**
     * When the sign-in runs out on the phone's steady clock (`steadyNow()`), counted from when the list
     * arrived, so a kept copy or a changed device clock never lengthens it; null when the broker didn't say.
     */
    readonly expiresAt: number | null;
}

/** The phone's steady clock in ms: it only moves forward, whatever the device's date is set to. */
export const steadyNow = (): number => performance.now();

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
    /** What it asks and where it can be answered (sessions.ts `SessionAsk`), or null when the broker doesn't say. */
    readonly ask?: SessionAsk | null;
    /** The machine it runs on, when the Factory plugin joins several machines' lists; absent from a broker reached directly. */
    readonly machine?: string;
}

/** One question of an interactive session's AskUserQuestion request, with the choices it offers. */
export interface AskedQuestion {
    /** The question's text; an answer is keyed by it. */
    readonly question: string;
    /** Its short heading, or empty. */
    readonly header: string;
    /** Several choices may be picked. */
    readonly multi: boolean;
    readonly options: readonly { readonly label: string; readonly description: string }[];
}

/** One field of an MCP form an interactive session asks the person to fill in (an Elicitation). */
export interface AskedField {
    readonly name: string;
    /** `string`, `number`, `integer`, `boolean`, `enum`, or `unsupported` (filled in at the terminal only). */
    readonly type: string;
    readonly title: string;
    readonly required: boolean;
    /** An `enum` field's choices; null otherwise. */
    readonly options: readonly string[] | null;
}

export interface AskedForm {
    readonly message: string;
    readonly fields: readonly AskedField[];
    /** The broker cut the list: the form can only be filled in at the terminal. */
    readonly more: boolean;
}

/**
 * A permission request or question from one of the owner's interactive Claude Code sessions (the
 * factory-agent `ask` hook), waiting in the broker's approval queue. It has no task: it names the
 * session. `questions` is set for an AskUserQuestion, `form` for an MCP elicitation; neither for a plain
 * permission. The session's hook stops waiting after a while, and then the item leaves the list.
 */
export interface SessionApproval {
    readonly type: 'approval';
    readonly interactive: true;
    readonly id: number;
    readonly session: string;
    /** The session's registered name, or the broker's "Interactive session". */
    readonly name: string;
    readonly account: string | null;
    readonly label: string;
    /** The tool and its input, clipped at 600 characters; `more` says there is more. */
    readonly text: string;
    readonly more: boolean;
    readonly at: number;
    readonly waited: number;
    readonly questions: readonly AskedQuestion[] | null;
    readonly form: AskedForm | null;
}

export interface WaitingList {
    /** What waits on a task: approvals, questions and results. */
    readonly items: readonly WaitingItem[];
    /** Interactive sessions waiting on the owner. */
    readonly sessions: readonly WaitingSession[];
    /** Interactive sessions' permission requests and questions, waiting on the owner. */
    readonly sessionApprovals: readonly SessionApproval[];
    /** Accounts that need a Claude sign-in. */
    readonly signins: readonly WaitingSignin[];
    /** Items this app could not read (a kind it doesn't know yet, or a malformed one): left out, counted. */
    readonly unreadable: number;
    /** The broker's clock, in milliseconds since the epoch. */
    readonly now: number;
}

/** The broker refused or failed: its own message, which says why in plain words. */
const temporaryStatus = (status: number) => status >= 500 || status === 408 || status === 429;

export class BrokerError extends Error {
    readonly status: number;
    /** It may pass by itself (a 5xx, 408 or 429), so a Retry; false for the app's own lasting words at any status. */
    readonly temporary: boolean;
    constructor(status: number, message: string, temporary: boolean = temporaryStatus(status)) {
        super(message);
        this.name = 'BrokerError';
        this.status = status;
        this.temporary = temporary;
    }
}

/** No answer at all: the request never reached the broker (no network, the host down). */
export class BrokerUnreachableError extends Error {
    constructor() {
        super('The factory could not be reached.');
        this.name = 'BrokerUnreachableError';
    }
}

/** A read that took longer than the app waits (resource.ts READ_TIMEOUT_MS): it may answer next time. */
export class ReadTimeoutError extends Error {
    constructor() {
        super(NOT_ANSWERED);
        this.name = 'ReadTimeoutError';
    }
}

// What a refusal says on the phone (owner, build 6023): a server's own words for a 5xx ("Check server logs and
// database access") are for its admins and never show; a read that may pass by itself (no answer, a 5xx, a
// timeout, 408 or 429) is temporary: a screen offers Retry, never a red error. A lasting refusal keeps the
// broker's own words, which it writes for people, or plain ones when it gave none.

/** A read the factory couldn't answer just now (a 5xx, a timeout). */
export const NOT_ANSWERED = "The factory didn't answer just now.";
/** An action the factory didn't answer: it may still have been done, so never "try again" blindly. */
export const NOT_ANSWERED_ACTION = "The factory didn't answer. Pull to refresh to see whether it went through.";
/**
 * Set on an answer this app wrote itself (plugin-transport.ts: a machine that didn't answer, Factory restarted):
 * its words are for people already, so they show as they are, whatever the status. `1`: temporary or not by its
 * status; `lasting`: an answer the app could not read, which trying again won't change (APP_WORDS_LASTING).
 */
export const APP_WORDS_HEADER = 'x-factory-app-words';
export const APP_WORDS_LASTING = 'lasting';
/** A read the workspace refused this person (403). */
export const NOT_ALLOWED = "You don't have access to this. A workspace admin can give it to you.";
/** A read the factory has no such route for (404 with no words): an older Factory plugin. */
export const NOT_THERE = "This workspace's Factory doesn't have this yet. Its plugin may need an update.";
/** A refusal with no words of its own. */
export const REFUSED = "The factory couldn't do that.";

/** A failure that may pass by itself (no answer, a 5xx, a timeout): worth a Retry, never an error. */
export function isTemporary(error: unknown): boolean {
    return (
        error instanceof BrokerUnreachableError ||
        error instanceof ReadTimeoutError ||
        (error instanceof BrokerError && error.temporary)
    );
}

/** The words a refusal shows: the app's own as they are; never a 5xx's own; a read's 403 and an empty 404 plainly. */
function refusalWords(method: 'GET' | 'POST', status: number, answer: unknown, appWords: boolean): string {
    const said =
        isRecord(answer) && typeof answer.error === 'string' && answer.error.trim() !== '' ? answer.error : null;
    if (appWords && said !== null) {
        return said;
    }
    if (temporaryStatus(status)) {
        return method === 'GET' ? NOT_ANSWERED : NOT_ANSWERED_ACTION;
    }
    if (method === 'GET' && status === 403) {
        return NOT_ALLOWED;
    }
    if (said !== null) {
        return said;
    }
    return method === 'GET' && status === 404 ? NOT_THERE : REFUSED;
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
                interactive: false,
                id: num(raw.id, 'approval id'),
                waited: num(raw.waited, 'wait'),
                notices: typeof raw.notices === 'number' ? raw.notices : 1,
                escalated: raw.escalated === true,
            };
        case 'question':
            return {
                ...base,
                type: 'question',
                question: str(raw.question, 'question id'),
                choices: readChoices(raw.choices),
            };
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

/**
 * A question's choices: none when the broker sends none (one before factory-136), and only those with
 * a label and a text (the broker refuses a list that breaks its rules, so none should be left out).
 */
export function readChoices(raw: unknown): readonly QuestionChoice[] {
    if (!Array.isArray(raw)) {
        return [];
    }
    return raw.flatMap((entry: unknown) =>
        isRecord(entry) &&
        typeof entry.label === 'string' &&
        entry.label !== '' &&
        typeof entry.text === 'string' &&
        entry.text !== ''
            ? [{ label: entry.label, text: entry.text }]
            : [],
    );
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
        ...(raw.ask === undefined ? {} : { ask: readAsk(raw.ask) }),
        ...(typeof raw.machine === 'string' && raw.machine !== '' ? { machine: raw.machine } : {}),
    };
}

const list = (value: unknown, name: string): readonly unknown[] => {
    if (!Array.isArray(value)) {
        throw new TypeError(`The broker's ${name} isn't a list.`);
    }
    return value;
};

function readAskedQuestion(raw: unknown): AskedQuestion {
    if (!isRecord(raw)) {
        throw new TypeError("A question isn't an object.");
    }
    return {
        question: str(raw.question, 'question'),
        header: typeof raw.header === 'string' ? raw.header : '',
        multi: raw.multi === true,
        options: list(raw.options, 'choices').map((option) => {
            if (!isRecord(option)) {
                throw new TypeError("A choice isn't an object.");
            }
            return {
                label: str(option.label, 'choice'),
                description: typeof option.description === 'string' ? option.description : '',
            };
        }),
    };
}

function readAskedForm(raw: unknown): AskedForm {
    if (!isRecord(raw)) {
        throw new TypeError("The form isn't an object.");
    }
    return {
        message: typeof raw.message === 'string' ? raw.message : '',
        fields: list(raw.fields, 'form fields').map((field) => {
            if (!isRecord(field)) {
                throw new TypeError("A form field isn't an object.");
            }
            const options = Array.isArray(field.options)
                ? field.options.map((option) => str(option, 'field choice'))
                : null;
            return {
                name: str(field.name, 'field name'),
                type: str(field.type, 'field type'),
                title: typeof field.title === 'string' ? field.title : str(field.name, 'field name'),
                required: field.required === true,
                options,
            };
        }),
        more: raw.more === true,
    };
}

/** An interactive session's request (`interactive: true`): it names a session, never a task. */
function readSessionApproval(raw: Json): SessionApproval {
    return {
        type: 'approval',
        interactive: true,
        id: num(raw.id, 'approval id'),
        session: str(raw.session, 'session'),
        name: str(raw.goal, 'session name'),
        account: typeof raw.account === 'string' ? raw.account : null,
        label: str(raw.label, 'label'),
        text: str(raw.text, 'text'),
        more: raw.more === true,
        at: num(raw.at, 'time'),
        waited: num(raw.waited, 'wait'),
        questions:
            raw.questions === undefined || raw.questions === null
                ? null
                : list(raw.questions, 'questions').map(readAskedQuestion),
        form: raw.form === undefined || raw.form === null ? null : readAskedForm(raw.form),
    };
}

/**
 * The list `GET /api/waiting` answers with. One item this app can't read (a kind the broker added
 * since, or a malformed one) is left out and counted, never the whole list: an Inbox that shows
 * nothing because of one item hides everything else that waits.
 */
/** Reads `GET /api/waiting`; `readAt` is when it arrived, on the steady clock (sign-ins run out from it). */
export function readWaiting(raw: unknown, readAt: number = steadyNow()): WaitingList {
    if (!isRecord(raw) || !Array.isArray(raw.items)) {
        throw new TypeError("The broker's waiting list isn't a list.");
    }
    const items: WaitingItem[] = [];
    const sessions: WaitingSession[] = [];
    const sessionApprovals: SessionApproval[] = [];
    const signins: WaitingSignin[] = [];
    const now = num(raw.now, 'clock');
    let unreadable = 0;
    for (const entry of raw.items) {
        try {
            if (isRecord(entry) && entry.type === 'session') {
                sessions.push(readSessionItem(entry));
            } else if (isRecord(entry) && entry.type === 'approval' && entry.interactive === true) {
                sessionApprovals.push(readSessionApproval(entry));
            } else if (isRecord(entry) && entry.type === 'signin') {
                signins.push(readSignin(entry, readAt));
            } else {
                items.push(readItem(entry));
            }
        } catch {
            unreadable += 1;
        }
    }
    return { items, sessions, sessionApprovals, signins, unreadable, now };
}

/** Only an https page opens from a sign-in, as the broker's own page allows (http-views.test.ts). */
function signinUrl(value: unknown): string | null {
    if (typeof value !== 'string') {
        return null;
    }
    try {
        return new URL(value).protocol === 'https:' ? value : null;
    } catch {
        return null;
    }
}

function readSignin(raw: Json, readAt: number): WaitingSignin {
    const expiresIn = raw.expires_in;
    return {
        type: 'signin',
        id: str(raw.id, 'sign-in id'),
        account: str(raw.account, 'account'),
        goal: typeof raw.goal === 'string' ? raw.goal : '',
        text: typeof raw.text === 'string' ? raw.text : '',
        url: signinUrl(raw.url),
        at: num(raw.at, 'time'),
        expiresAt:
            typeof expiresIn === 'number' && Number.isFinite(expiresIn) ? readAt + Math.max(0, expiresIn) * 1000 : null,
    };
}

/** Sends the code the sign-in page showed (`POST /api/signin-code`); the broker words a refusal. */
export async function sendSigninCode(
    connection: BrokerConnection,
    item: Pick<WaitingSignin, 'account'>,
    code: string,
): Promise<void> {
    const text = code.trim();
    if (text === '') {
        throw new Error('Paste the code the sign-in page shows.');
    }
    await call(connection, 'POST', '/api/signin-code', { account: item.account, code: text });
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
        const marked = response.headers?.get(APP_WORDS_HEADER) ?? null;
        const lasting = marked === APP_WORDS_LASTING;
        throw new BrokerError(
            response.status,
            refusalWords(method, response.status, answer, marked === '1' || lasting),
            !lasting && temporaryStatus(response.status),
        );
    }
    // A success is the broker's own JSON object. Anything else (a sign-in page served with a 200
    // after the session expired, a proxy's page) reached no broker, so nothing the person did went through.
    if (!isRecord(answer)) {
        throw new BrokerError(
            response.status,
            "The factory's answer wasn't the broker's. Sign in again; nothing was sent.",
        );
    }
    return answer;
}

/**
 * The whole request behind a pending approval (`GET /api/approval?id=`): nothing clipped, with its folder.
 * A task's approval names its task; an interactive session's names the session instead (`task` null).
 */
export interface ApprovalDetail {
    readonly id: number;
    readonly task: string | null;
    /** The interactive session that asked, and its registered name; null for a task's approval. */
    readonly session: string | null;
    readonly name: string | null;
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
    const task = raw.task === null ? null : str(raw.task, 'task');
    const session = typeof raw.session === 'string' ? raw.session : null;
    if (task === null && session === null) {
        throw new TypeError("The broker's approval names neither a task nor a session.");
    }
    return {
        id: num(raw.id, 'approval id'),
        task,
        session,
        name: typeof raw.name === 'string' ? raw.name : null,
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

/** What an answer to an interactive session's question or form holds: each question's (or field's) value. */
export type ApprovalAnswers = Readonly<Record<string, string | number | boolean>>;

/** The reason the app records for an answer to a question or form, as the broker's own page does. */
export const ANSWERED_ON_PHONE = 'answered on the phone';

/**
 * Decides a pending approval (`POST /api/approve`). The broker keeps every decision with its reason and
 * refuses one without, so `reason` is required; an interactive session's question or form is allowed
 * with its `answers`, which the broker checks before it decides anything.
 */
export async function decideApproval(
    connection: BrokerConnection,
    item: Pick<WaitingApproval | SessionApproval, 'id'>,
    decision: 'allow' | 'deny',
    reason: string,
    answers?: ApprovalAnswers,
): Promise<void> {
    const why = reason.trim();
    if (why === '') {
        throw new Error('Say why first: the reason is kept on record.');
    }
    await call(connection, 'POST', '/api/approve', {
        id: item.id,
        decision,
        reason: why,
        ...(answers === undefined ? {} : { answers }),
    });
}

/** Dismisses a finished item; a stale `rev` is refused, so a result that changed since isn't lost. */
export async function acknowledgeResult(connection: BrokerConnection, item: WaitingResult): Promise<void> {
    await call(connection, 'POST', '/api/ack', { task: item.task, rev: item.rev });
}
