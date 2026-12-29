import { EventType, type BaseEvent } from '@ag-ui/core';

import { upgradeMessageAttachments } from '@socio/shared/media/refs';

// Moved from `src/server/replay/replay.ts`, which re-exports it. The replay
// worker loads it, so it stays small: `@ag-ui/core`, the attachment parts,
// and nothing else.

type Fields = Record<string, unknown>;

/** `messages` with their attachment parts upgraded; the same array when none changed. */
function upgradeMessages(messages: unknown[]): unknown[] {
    const upgraded = messages.map((message) =>
        message && typeof message === 'object' ? upgradeMessageAttachments(message as Fields) : message,
    );
    return upgraded.every((message, index) => message === messages[index]) ? messages : upgraded;
}

/**
 * A stored event as AG-UI 1.0 takes it. The 1.0 client checks every event
 * (the browser's, and the server's replay of a thread's messages) and fails
 * the replay at one that doesn't parse, so what runs stored before it hold is
 * brought up to date here, never in the stored rows:
 * - a RUN_STARTED whose `input` lacks its thread or run id (runs stored
 *   before the runner wrote them) gets them, and messages if it has none;
 * - the pre-1.0 attachment references in its input's messages, and in a
 *   MESSAGES_SNAPSHOT, become the 1.0 media parts (`@socio/shared/media/refs`),
 *   which 1.0 would otherwise drop.
 * The pre-1.0 THINKING_* events become REASONING_* ones in `withStoredIds`.
 */
function upgradeEvent(threadId: string, runId: string, event: BaseEvent): BaseEvent {
    const fields = event as unknown as Fields;
    if (event.type === EventType.RUN_STARTED && fields.input && typeof fields.input === 'object') {
        const input = fields.input as Fields;
        const messages = Array.isArray(input.messages) ? upgradeMessages(input.messages) : [];
        if (typeof input.threadId === 'string' && typeof input.runId === 'string' && messages === input.messages) {
            return event;
        }
        return {
            ...event,
            input: {
                ...input,
                threadId: typeof input.threadId === 'string' ? input.threadId : threadId,
                runId: typeof input.runId === 'string' ? input.runId : runId,
                messages,
            },
        } as BaseEvent;
    }
    if (event.type === EventType.MESSAGES_SNAPSHOT && Array.isArray(fields.messages)) {
        const messages = upgradeMessages(fields.messages);
        return messages === fields.messages ? event : ({ ...event, messages } as BaseEvent);
    }
    return event;
}

/**
 * The id a replay gives a message a run stored without one (a tool result
 * or a reasoning message from before AG-UI 1.0): its run and its event's
 * place in the run, so every replay gives it the same one and the run that
 * made it is known (`LocalAgentRunner.toolActors`).
 */
export const storedMessageId = (runId: string, position: number) => `${runId}:${position}`;

const THINKING = {
    START: 'THINKING_START',
    END: 'THINKING_END',
    MESSAGE_START: 'THINKING_TEXT_MESSAGE_START',
    MESSAGE_CONTENT: 'THINKING_TEXT_MESSAGE_CONTENT',
    MESSAGE_END: 'THINKING_TEXT_MESSAGE_END',
} as const;

/**
 * A run's events with each message it stored without an id given its own
 * (`storedMessageId`): a tool result, which 1.0 refuses without one, and
 * the pre-1.0 THINKING_* events, as the REASONING_* ones the 1.0 client
 * would turn them into, but with those ids rather than new random ones.
 */
function withStoredIds(runId: string, events: BaseEvent[]): BaseEvent[] {
    let phase: string | undefined;
    let message: string | undefined;
    return events.map((event, position) => {
        const fields = event as unknown as Fields;
        const type = event.type as string;
        if (event.type === EventType.TOOL_CALL_RESULT && typeof fields.messageId !== 'string') {
            return { ...event, messageId: storedMessageId(runId, position) } as BaseEvent;
        }
        if (type === THINKING.START) {
            phase = storedMessageId(runId, position);
            const { title: _title, ...rest } = fields;
            return { ...rest, type: EventType.REASONING_START, messageId: phase } as unknown as BaseEvent;
        }
        if (type === THINKING.MESSAGE_START) {
            message = storedMessageId(runId, position);
            return {
                ...fields,
                type: EventType.REASONING_MESSAGE_START,
                messageId: message,
                role: 'reasoning',
            } as unknown as BaseEvent;
        }
        if (type === THINKING.MESSAGE_CONTENT) {
            return {
                ...fields,
                type: EventType.REASONING_MESSAGE_CONTENT,
                messageId: message ?? storedMessageId(runId, position),
            } as unknown as BaseEvent;
        }
        if (type === THINKING.MESSAGE_END) {
            return {
                ...fields,
                type: EventType.REASONING_MESSAGE_END,
                messageId: message ?? storedMessageId(runId, position),
            } as unknown as BaseEvent;
        }
        if (type === THINKING.END) {
            return {
                ...fields,
                type: EventType.REASONING_END,
                messageId: phase ?? storedMessageId(runId, position),
            } as unknown as BaseEvent;
        }
        return event;
    });
}

/**
 * A stored run's events as a replay takes them. A stopped run stored
 * before CB-108 ends in a RUN_FINISHED without ids. The browser rejects
 * that event and silently ends the replay there, so every later turn went
 * missing on connect: give it its own. Rows stored before a run could
 * only error once may continue past their RUN_ERROR, which a replay
 * rejects; the error ends the run. Each event is also brought up to AG-UI
 * 1.0 (`upgradeEvent`), and each message stored without an id gets its
 * own (`withStoredIds`).
 */
export function replayableEvents(threadId: string, row: { runId: string; events: string }): BaseEvent[] {
    const events = withStoredIds(row.runId, JSON.parse(row.events) as BaseEvent[]).map((event) =>
        upgradeEvent(
            threadId,
            row.runId,
            event.type === EventType.RUN_FINISHED && !(event as { runId?: unknown }).runId
                ? ({ ...event, threadId, runId: row.runId } as BaseEvent)
                : event,
        ),
    );
    const end = events.findIndex((event) => event.type === EventType.RUN_ERROR);
    return end === -1 ? events : events.slice(0, end + 1);
}
