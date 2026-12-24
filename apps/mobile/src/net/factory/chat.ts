import { type BrokerConnection, call, type QuestionChoice, readChoices } from './waiting';

// The factory app's Chat client: one task's conversation from the broker's own records
// (`GET /api/chat?task=&after=`), and a message into the running turn (`POST /api/send`).
// Node-only, like waiting.ts. No model runs here; the broker records no tool results or diffs, so
// a tool shows as a card with its name and the first 300 characters of its input.

export type ChatItem =
    | { readonly id: number; readonly ts: number; readonly kind: 'user' | 'assistant' | 'note'; readonly text: string }
    | { readonly id: number; readonly ts: number; readonly kind: 'tool'; readonly name: string; readonly input: string }
    | { readonly id: number; readonly ts: number; readonly kind: 'turn-end'; readonly ok: boolean };

export interface ChatApproval {
    readonly id: number;
    /** Clipped at 1200 characters; the whole request comes from `loadApprovalDetail`. */
    readonly text: string;
    readonly more: boolean;
    /** Seconds it has waited; the broker never lets an approval run out. */
    readonly waited: number;
    /** How many notices went out about it (the first included). */
    readonly notices: number;
}

export interface ChatQuestion {
    readonly id: string;
    readonly text: string;
    /** The answers the task offers as buttons; none from a broker before factory-136. */
    readonly choices: readonly QuestionChoice[];
}

export interface ChatPage {
    readonly task: string;
    readonly state: string;
    readonly goal: string;
    readonly items: readonly ChatItem[];
    readonly approvals: readonly ChatApproval[];
    readonly questions: readonly ChatQuestion[];
    /** The last event the broker scanned; the next request asks for what comes `after` it. */
    readonly last: number;
    /** There are further pages. */
    readonly more: boolean;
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
const list = (value: unknown, name: string): readonly unknown[] => {
    if (!Array.isArray(value)) {
        throw new TypeError(`The broker's ${name} isn't a list.`);
    }
    return value;
};

function readItem(raw: unknown): ChatItem {
    if (!isRecord(raw)) {
        throw new TypeError("A chat item isn't an object.");
    }
    const at = { id: num(raw.id, 'event id'), ts: num(raw.ts, 'time') };
    switch (raw.kind) {
        case 'user':
        case 'assistant':
        case 'note':
            return { ...at, kind: raw.kind, text: str(raw.text, 'text') };
        case 'tool':
            return { ...at, kind: 'tool', name: str(raw.name, 'tool'), input: str(raw.input, 'tool input') };
        case 'turn-end':
            return { ...at, kind: 'turn-end', ok: raw.ok === true };
        default:
            throw new TypeError('A chat item has a kind this app does not know.');
    }
}

export function readChat(raw: unknown): ChatPage {
    if (!isRecord(raw)) {
        throw new TypeError("The broker's chat isn't an object.");
    }
    return {
        task: str(raw.task, 'task'),
        state: str(raw.state, 'state'),
        goal: str(raw.goal, 'goal'),
        items: list(raw.items, 'items').map(readItem),
        approvals: list(raw.approvals, 'approvals').map((entry) => {
            if (!isRecord(entry)) {
                throw new TypeError("An approval isn't an object.");
            }
            return {
                id: num(entry.id, 'approval id'),
                text: str(entry.text, 'approval text'),
                more: entry.more === true,
                waited: num(entry.waited, 'wait'),
                notices: typeof entry.notices === 'number' ? entry.notices : 1,
            };
        }),
        questions: list(raw.questions, 'questions').map((entry) => {
            if (!isRecord(entry)) {
                throw new TypeError("A question isn't an object.");
            }
            return {
                id: str(entry.id, 'question id'),
                text: str(entry.text, 'question'),
                choices: readChoices(entry.choices),
            };
        }),
        last: num(raw.last, 'last event'),
        more: raw.more === true,
    };
}

export async function loadChatPage(
    connection: BrokerConnection,
    task: string,
    after: number,
    signal?: AbortSignal,
): Promise<ChatPage> {
    const query = `task=${encodeURIComponent(task)}&after=${after}`;
    return readChat(await call(connection, 'GET', `/api/chat?${query}`, undefined, signal));
}

/** The whole conversation so far: pages are read until the broker says there are no more. */
export async function loadChat(
    connection: BrokerConnection,
    task: string,
    after = 0,
    signal?: AbortSignal,
): Promise<ChatPage> {
    let page = await loadChatPage(connection, task, after, signal);
    let items = page.items;
    while (page.more) {
        page = await loadChatPage(connection, task, page.last, signal);
        items = [...items, ...page.items];
    }
    return { ...page, items };
}

/** A message from the person, into the running turn or the next one; kept whole or refused. */
export async function sendMessage(connection: BrokerConnection, task: string, text: string): Promise<void> {
    await call(connection, 'POST', '/api/send', { to: task, text });
}
