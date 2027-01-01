// What an interactive session that waits on the person asks, as the broker says it (socio-plugins
// factory/broker/src/session-ask.ts, socio-231). Its own module, so the sessions and waiting clients both read it
// without importing each other. Node-only, like the rest of src/net.

type Json = Readonly<Record<string, unknown>>;
const isRecord = (value: unknown): value is Json =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * What a waiting session asks, and where it can be answered. `phone`: the factory-agent ask hook still holds it, so the
 * waiting list has it as the session's request (`approval` its id). `computer`: Claude Code's own dialog is open, which
 * only its terminal can answer (or the Claude app, when `remote`: the session runs Remote Control); a reply from this
 * phone waits until the dialog is closed.
 */
export interface SessionAsk {
    readonly kind: 'question' | 'permission' | 'form';
    /** One line: a question's first question, or a permission's tool and what it touches. */
    readonly text: string;
    /** A question's short heading, or the tool's name; may be empty. */
    readonly header: string;
    readonly where: 'phone' | 'computer';
    readonly approval: number | null;
    readonly remote: boolean;
}

const ASK_KINDS: ReadonlySet<string> = new Set(['question', 'permission', 'form']);

/** A session's `ask`, leniently: anything it can't read is none, never a failed list. */
export function readAsk(raw: unknown): SessionAsk | null {
    if (!isRecord(raw) || typeof raw.text !== 'string' || raw.text.trim() === '') {
        return null;
    }
    if (raw.where !== 'phone' && raw.where !== 'computer') {
        return null;
    }
    return {
        kind: typeof raw.kind === 'string' && ASK_KINDS.has(raw.kind) ? (raw.kind as SessionAsk['kind']) : 'permission',
        text: raw.text.trim(),
        header: typeof raw.header === 'string' ? raw.header : '',
        where: raw.where,
        approval: typeof raw.approval === 'number' && Number.isInteger(raw.approval) ? raw.approval : null,
        remote: raw.remote === true,
    };
}
