import { EventType, type BaseEvent, type Message } from '@ag-ui/client';

import {
    OWN_CHATS_TOOLS,
    messageActorKey,
    provenanceOf,
    withPrivateResultsWithheld,
    withheldResult,
    type RunClaim,
} from '@socio/foundation/context/room-context';
import { isApprovalNote } from '@socio/shared/approvals';
import { LEGACY_THINKING_EVENT } from '@socio/shared/runs/event-types';
import { TIME_ZONE_MOVED_EVENT } from '@socio/shared/time-zone';
import { TOOL_ACTOR_METADATA } from '@socio/shared/types';

import type { ReaderEventSource, ReaderEventsShape } from './contract.js';

const metadataOf = (message: object) => {
    const metadata = (message as { metadata?: unknown }).metadata;
    return metadata && typeof metadata === 'object' && !Array.isArray(metadata)
        ? (metadata as Record<string, unknown>)
        : {};
};

/** A reasoning event with nothing but what places it: no text or title. */
const bare = (event: BaseEvent): BaseEvent => {
    const { type, timestamp } = event;
    const { messageId, role, subagentRunId } = event as {
        messageId?: unknown;
        role?: unknown;
        subagentRunId?: unknown;
    };
    return {
        type,
        ...(typeof messageId === 'string' ? { messageId } : {}),
        ...(role === 'reasoning' ? { role } : {}),
        ...(typeof subagentRunId === 'string' ? { subagentRunId } : {}),
        ...(timestamp === undefined ? {} : { timestamp }),
    } as BaseEvent;
};

/**
 * A room's AG-UI events as `reader` may see them, one at a time and in
 * order (a stream's replay of stored runs, then the run in progress). The
 * same rule as the room's history (CB-210 `withPrivateResultsWithheld`):
 * a tool's result in a turn that acted for anyone else, and an approval's
 * note quoting one, reach the reader as the withheld note, never what it
 * held (a screenshot of their computer is such a result, CB-209); a
 * result of `OWN_CHATS_TOOLS` is withheld from everyone; the acting
 * person's time zone moving (a profile fact) is theirs alone, and so is
 * the model's reasoning: anyone else gets only that it thought (`bare`
 * starts and ends, a reasoning message brought whole is emptied). Everything
 * else (people's messages, the socio's answers and its tool calls) is the
 * room's.
 *
 * Whose a message is comes from one rule, `provenanceOf`, over the stored
 * runs as they are when it is asked (`toolActors`, never kept) and what the
 * run in hand has named so far: every event that names a message (its
 * start, a part, an encrypted value, a tool call under it) is its run's
 * claim on it. A result or reasoning event goes out whole only when its
 * message is the reader's by that rule, and so does each message of a
 * run's input or a snapshot: an input never makes a message anyone's, and
 * its copy of one another run made is left out (`messageMakers`: what
 * shows under that id is the maker's alone, as in a replay), and a
 * snapshot in a run whose trigger differs from the maker's makes what it
 * carries no one's. A run nobody is known to have started counts as no
 * one's, so the filter fails closed.
 */
export function readerFilter(reader: string, source: ReaderEventSource) {
    let run = '';
    let actor = '';
    const names = new Map<string, string>();
    // What the run in hand has made so far, by message id.
    let made: RunClaim[] = [];
    const theirs = () => actor !== '' && actor === reader;
    /** Whose each message is: the stored runs' rule, with what the run in hand made or replaced. */
    const owners = () => {
        const stored = source.toolActors();
        if (!made.length) {
            return stored;
        }
        const all = new Map(stored);
        for (const [key, owner] of provenanceOf(made.filter((claim) => claim.form === 'made'))) {
            const before = stored.get(key);
            // Made by a stored run too: still its maker's only when that is
            // this run itself, finished since (the same person), else no one's.
            all.set(key, before === undefined || before === owner ? owner : '');
        }
        for (const claim of made) {
            if (claim.form === 'replaced') {
                const key = messageActorKey(claim.message);
                const now = all.get(key);
                all.set(key, now !== undefined && now !== '' && now === claim.actor ? now : '');
            }
        }
        return all;
    };
    const ownerOf = (messageId: unknown) =>
        typeof messageId === 'string' ? (owners().get(messageActorKey(messageId)) ?? '') : '';
    const make = (messageId: unknown, form: RunClaim['form'] = 'made') => {
        if (typeof messageId === 'string' && messageId && run) {
            made.push({ run, actor, message: messageId, form });
        }
    };
    /** A run's input or a snapshot: each message by whose it is, the list never making one anyone's. */
    const messages = (list: readonly Message[]) => {
        for (const message of list) {
            if (message.role === 'assistant') {
                for (const call of message.toolCalls ?? []) {
                    names.set(call.id, call.function.name);
                }
            }
        }
        let known: ReadonlyMap<string, string> | undefined;
        const stamped = list.map((message) => {
            const note = message.role === 'user' && isApprovalNote(message);
            if (message.role !== 'tool' && message.role !== 'reasoning' && !note) {
                return message;
            }
            known ??= owners();
            return {
                ...message,
                metadata: {
                    ...metadataOf(message),
                    [TOOL_ACTOR_METADATA]: known.get(messageActorKey(message.id)) ?? '',
                },
            } as Message;
        });
        const seen = withPrivateResultsWithheld(stamped, reader);
        // Withheld or not, the stamp is the server's: it never goes out.
        return seen.map((message, at) => {
            if (message === list[at]) {
                return message;
            }
            const metadata = { ...metadataOf(message) };
            delete metadata[TOOL_ACTOR_METADATA];
            const next = { ...message, metadata } as Message & { metadata?: object };
            if (!Object.keys(metadata).length) {
                delete next.metadata;
            }
            return next as Message;
        });
    };
    // Each reasoning message's answer in the run in hand, asked once at its
    // first event, not again for every part.
    let thoughts = new Map<string, boolean>();
    /** Whether a reasoning event goes out whole: its message is the reader's, or, with no message, its run. */
    const ownThought = (event: BaseEvent) => {
        const { messageId } = event as { messageId?: unknown };
        if (typeof messageId !== 'string') {
            return theirs();
        }
        let own = thoughts.get(messageId);
        if (own === undefined) {
            own = reader !== '' && ownerOf(messageId) === reader;
            thoughts.set(messageId, own);
        }
        return own;
    };
    return (event: BaseEvent): BaseEvent | undefined => {
        if (event.type !== EventType.RUN_STARTED && event.type !== EventType.MESSAGES_SNAPSHOT) {
            // Each message it names is its run's: a part or an encrypted
            // value of one changes it as much as its start does.
            const { messageId, parentMessageId, subtype, entityId } = event as {
                messageId?: unknown;
                parentMessageId?: unknown;
                subtype?: unknown;
                entityId?: unknown;
            };
            make(messageId);
            make(parentMessageId);
            if (event.type === EventType.REASONING_ENCRYPTED_VALUE && subtype === 'message') {
                make(entityId);
            }
        }
        switch (event.type as string) {
            case EventType.RUN_STARTED: {
                const { runId, input } = event as {
                    runId?: unknown;
                    input?: { messages?: Message[] };
                };
                run = typeof runId === 'string' ? runId : '';
                actor = run ? source.runActor(run) : '';
                made = [];
                thoughts = new Map();
                if (!input?.messages?.length) {
                    return event;
                }
                const makers = source.messageMakers();
                const kept = input.messages.filter((message) => {
                    const maker = makers.get(messageActorKey(message.id));
                    return maker === undefined || maker === run;
                });
                return {
                    ...event,
                    input: { ...input, messages: messages(kept) },
                } as BaseEvent;
            }
            case EventType.MESSAGES_SNAPSHOT: {
                const list = (event as { messages?: Message[] }).messages;
                if (!list) {
                    return event;
                }
                // What it carries takes the place of what is held under those ids.
                for (const message of list) {
                    make(message.id, 'replaced');
                }
                return { ...event, messages: messages(list) } as BaseEvent;
            }
            case EventType.TOOL_CALL_START: {
                const { toolCallId, toolCallName } = event as {
                    toolCallId?: unknown;
                    toolCallName?: unknown;
                };
                if (typeof toolCallId === 'string' && typeof toolCallName === 'string') {
                    names.set(toolCallId, toolCallName);
                }
                return event;
            }
            case EventType.TOOL_CALL_RESULT: {
                const { messageId, toolCallId, content } = event as {
                    messageId?: unknown;
                    toolCallId?: unknown;
                    content?: unknown;
                };
                const name = typeof toolCallId === 'string' ? names.get(toolCallId) : undefined;
                // By its message, as the rule names it; one with none (only a
                // run in progress sends one: a replay gives each its id) by its run.
                const own = typeof messageId === 'string' ? ownerOf(messageId) === reader : theirs();
                if (own && reader !== '' && !OWN_CHATS_TOOLS.has(name ?? '')) {
                    return event;
                }
                return {
                    ...event,
                    content: withheldResult(name ?? 'tool', content),
                } as BaseEvent;
            }
            // The model's reasoning in a turn for someone else:
            // that it thinks, never what, which can retell their private
            // results. Its start and end go out bare (the reader's "thinking…");
            // its text, and any encrypted form, not at all.
            case EventType.REASONING_MESSAGE_START:
                return ownThought(event) ? event : bare(event);
            case EventType.REASONING_MESSAGE_END:
                return ownThought(event) ? event : bare(event);
            case EventType.REASONING_START:
            case EventType.REASONING_END:
            // The names runs in progress before AG-UI 1.0 may send.
            case LEGACY_THINKING_EVENT.THINKING_START:
            case LEGACY_THINKING_EVENT.THINKING_END:
            case LEGACY_THINKING_EVENT.THINKING_TEXT_MESSAGE_START:
            case LEGACY_THINKING_EVENT.THINKING_TEXT_MESSAGE_END:
                return theirs() ? event : bare(event);
            case EventType.REASONING_MESSAGE_CHUNK:
                return ownThought(event) ? event : undefined;
            case EventType.REASONING_MESSAGE_CONTENT:
                return ownThought(event) ? event : undefined;
            case EventType.REASONING_ENCRYPTED_VALUE: {
                const { subtype, entityId } = event as { subtype?: unknown; entityId?: unknown };
                const own = subtype === 'message' ? ownerOf(entityId) === reader : theirs();
                return own && reader !== '' ? event : undefined;
            }
            case LEGACY_THINKING_EVENT.THINKING_TEXT_MESSAGE_CONTENT:
                return theirs() ? event : undefined;
            case EventType.CUSTOM:
                return (event as { name?: unknown }).name === TIME_ZONE_MOVED_EVENT && !theirs() ? undefined : event;
            default:
                return event;
        }
    };
}

/** `readerFilter` behind the `ReaderEvents` tag (rooms/contract.ts). */
export const roomReaderEvents: ReaderEventsShape = { filter: readerFilter };
