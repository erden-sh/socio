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

const THINKING = {
    START: 'THINKING_START',
    END: 'THINKING_END',
    MESSAGE_START: 'THINKING_TEXT_MESSAGE_START',
    MESSAGE_CONTENT: 'THINKING_TEXT_MESSAGE_CONTENT',
    MESSAGE_END: 'THINKING_TEXT_MESSAGE_END',
} as const;

/** Where a run's generated ids start: no message of Socio's own has one like it. */
const STORED_ID_PREFIX = 'socio:stored:';

/** Every message id `events` name: their messages', parent messages', and their inputs' and snapshots' messages'. */
function namedMessageIds(events: readonly BaseEvent[]): Set<string> {
    const ids = new Set<string>();
    const add = (id: unknown) => {
        if (typeof id === 'string') {
            ids.add(id);
        }
    };
    for (const event of events) {
        const fields = event as unknown as Fields;
        add(fields.messageId);
        add(fields.parentMessageId);
        if (event.type === EventType.REASONING_ENCRYPTED_VALUE && fields.subtype === 'message') {
            add(fields.entityId);
        }
        const list =
            event.type === EventType.RUN_STARTED
                ? (fields.input as Fields | undefined)?.messages
                : event.type === EventType.MESSAGES_SNAPSHOT
                  ? fields.messages
                  : undefined;
        for (const message of Array.isArray(list) ? list : []) {
            add((message as Fields | null)?.id);
        }
    }
    return ids;
}

/**
 * The ids a replay gives the messages a run stored without one (a tool
 * result or a reasoning message from before AG-UI 1.0), by the position of
 * the event that starts each: its run and that position, so every replay
 * gives it the same one and the run that made it is known
 * (`LocalAgentRunner.toolActors`), and never an id the run names itself.
 * Each pre-1.0 THINKING_* event gets one too, for a part or an end with no
 * start before it.
 */
export function storedMessageIds(runId: string, events: readonly BaseEvent[]): Map<number, string> {
    const ids = new Map<number, string>();
    let named: Set<string> | undefined;
    for (const [position, event] of events.entries()) {
        const type = event.type as string;
        const idless =
            event.type === EventType.TOOL_CALL_RESULT &&
            typeof (event as { messageId?: unknown }).messageId !== 'string';
        if (!idless && !Object.values(THINKING).includes(type as never)) {
            continue;
        }
        named ??= namedMessageIds(events);
        let id = `${STORED_ID_PREFIX}${runId}:${position}`;
        while (named.has(id)) {
            id += '~';
        }
        named.add(id);
        ids.set(position, id);
    }
    return ids;
}

/**
 * A run's events with each message it stored without an id given its own
 * (`storedMessageIds`): a tool result, which 1.0 refuses without one, and
 * the pre-1.0 THINKING_* events, as the REASONING_* ones the 1.0 client
 * would turn them into, but with those ids rather than new random ones.
 */
function withStoredIds(runId: string, events: BaseEvent[]): BaseEvent[] {
    const ids = storedMessageIds(runId, events);
    let phase: string | undefined;
    let message: string | undefined;
    // An end or a part with no start before it has an id of its own.
    const lone = (position: number) => ids.get(position) ?? '';
    return events.map((event, position) => {
        const fields = event as unknown as Fields;
        const type = event.type as string;
        const id = ids.get(position);
        if (event.type === EventType.TOOL_CALL_RESULT && id !== undefined) {
            return { ...event, messageId: id } as BaseEvent;
        }
        if (type === THINKING.START) {
            phase = id;
            const { title: _title, ...rest } = fields;
            return { ...rest, type: EventType.REASONING_START, messageId: phase } as unknown as BaseEvent;
        }
        if (type === THINKING.MESSAGE_START) {
            message = id;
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
                messageId: message ?? lone(position),
            } as unknown as BaseEvent;
        }
        if (type === THINKING.MESSAGE_END) {
            return {
                ...fields,
                type: EventType.REASONING_MESSAGE_END,
                messageId: message ?? lone(position),
            } as unknown as BaseEvent;
        }
        if (type === THINKING.END) {
            return {
                ...fields,
                type: EventType.REASONING_END,
                messageId: phase ?? lone(position),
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
 * own (`withStoredIds`). `row.carried` names the messages its request
 * carries that only other runs made (`LocalAgentRunner.carriedCopies`): they
 * are left out of it, so what a replay shows under such an id is only ever
 * its maker's, whatever a copy holds.
 */
export function replayableEvents(
    threadId: string,
    row: { runId: string; events: string; carried?: readonly string[] },
): BaseEvent[] {
    const carried = row.carried?.length ? new Set(row.carried) : undefined;
    const events = withStoredIds(row.runId, JSON.parse(row.events) as BaseEvent[]).map((event) => {
        const upgraded = upgradeEvent(
            threadId,
            row.runId,
            event.type === EventType.RUN_FINISHED && !(event as { runId?: unknown }).runId
                ? ({ ...event, threadId, runId: row.runId } as BaseEvent)
                : event,
        );
        return carried ? withoutCarried(upgraded, carried) : upgraded;
    });
    const end = events.findIndex((event) => event.type === EventType.RUN_ERROR);
    return end === -1 ? events : events.slice(0, end + 1);
}

/** A RUN_STARTED with the messages of its input that `carried` names left out; any other event as it is. */
function withoutCarried(event: BaseEvent, carried: ReadonlySet<string>): BaseEvent {
    const input = (event as { input?: Fields }).input;
    if (event.type !== EventType.RUN_STARTED || !input || !Array.isArray(input.messages)) {
        return event;
    }
    const messages = (input.messages as unknown[]).filter(
        (message) => !carried.has((message as Fields | null)?.id as string),
    );
    return messages.length === input.messages.length
        ? event
        : ({ ...event, input: { ...input, messages } } as BaseEvent);
}
