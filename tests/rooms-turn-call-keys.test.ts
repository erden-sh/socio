import type { DatabaseSync } from 'node:sqlite';

import { EventType, type BaseEvent, type Message, type RunAgentInput } from '@ag-ui/client';
import { concatMap, of, type Observable } from 'rxjs';
import { afterEach, expect, it, vi } from 'vitest';

import {
    callActorKey,
    noteActorKey,
    reasoningActorKey,
    resultActorKey,
    roomReaderView,
    withPrivateResultsWithheld,
    withToolActors,
} from '@socio/foundation/context/room-context';
import { approvalNoteMessagePrefix } from '@socio/shared/approvals';
import { SENDER_METADATA, TOOL_ACTOR_METADATA } from '@socio/shared/types';

import { recallTool } from '../src/server/context/recall.js';
import { InlineReplayer } from '../src/server/replay/pool.js';
import { replayMessages } from '../src/server/replay/replay.js';
import { readerFilter } from '../src/server/rooms/reader-events.js';
import { fullToolResult } from '../src/server/workspace/chat-history.js';

import { matrixChats, roomsFixture, runAs, ToolAgent, type Caller } from './fixtures/rooms.js';
import { LocalAgentRunner } from './helpers/runners.js';
import { testDatabase } from './helpers/test-database.js';

// In a room, a stored tool result is its own turn's person's (CB-210): the
// runner keys it by the result's own message, with the turn it came from.

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
    vi.restoreAllMocks();
    for (const fn of cleanup.splice(0).reverse()) {
        await fn();
    }
});

/** A tool turn that also keeps the messages it was run on. */
class SeeingAgent extends ToolAgent {
    seen: Message[] = [];
    override run(input: RunAgentInput): Observable<BaseEvent> {
        this.seen = input.messages;
        return super.run(input);
    }
}

const stampOf = (message: Message | undefined) =>
    (message as { metadata?: Record<string, unknown> } | undefined)?.metadata?.[TOOL_ACTOR_METADATA];

/** Every reader's view of the room's stored results, as `caller` gets them. */
async function screens(caller: Caller, roomId: string, call: string) {
    const out: Record<string, string> = {};
    for (const path of ['history', 'transcript', `tool-results/${call}`]) {
        out[path] = JSON.stringify(await (await caller(`/conversations/${roomId}/${path}`)).json());
    }
    return out;
}

it('keys a room’s stored tool results by turn and call for every reader', async () => {
    const f = await roomsFixture(cleanup);
    const { roomId } = await matrixChats(f);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const runner = f.platform.runner;
    // Ada's turn, then Mo's, each calling `call-1`.
    await runAs(runner, f.company.id, roomId, 'run-ada', 'ada', new ToolAgent({ id: 'call-1', result: 'ADA-RESULT' }));
    await runAs(runner, f.company.id, roomId, 'run-mo', 'mo', new ToolAgent({ id: 'call-1', result: 'MO-RESULT' }));
    const actors = runner.toolActors(roomId);
    expect(actors.get(resultActorKey('r-run-ada'))).toBe('ada');
    expect(actors.get(resultActorKey('r-run-mo'))).toBe('mo');
    // By call id alone: no one, as its results are two turns'.
    expect(actors.get(callActorKey('call-1'))).toBe('');

    // Each person's screens: their own result, the other's withheld.
    for (const [reader, own, other] of [
        ['ada', 'ADA-RESULT', 'MO-RESULT'],
        ['mo', 'MO-RESULT', 'ADA-RESULT'],
    ] as const) {
        const seen = await screens(f.as(reader), roomId, 'call-1');
        for (const [path, body] of Object.entries(seen)) {
            expect(body, `${reader} ${path}`).not.toContain(other);
        }
        expect(seen.history, reader).toContain(own);
        expect(seen['tool-results/call-1'], reader).toContain(own);
    }

    // Their live streams, from the stored runs on.
    for (const [reader, other] of [
        ['ada', 'MO-RESULT'],
        ['mo', 'ADA-RESULT'],
    ] as const) {
        const response = await f.as(reader)(`/conversations/${roomId}/stream?after=0`);
        expect(response.status).toBe(200);
        const body = response.body!.getReader();
        let text = '';
        while (!text.includes('t-run-mo')) {
            const { value, done } = await body.read();
            if (done) {
                break;
            }
            text += new TextDecoder().decode(value);
        }
        await body.cancel();
        expect(text, reader).toContain('r-run-mo');
        expect(text, reader).not.toContain(other);
    }

    // The socio's next turns: each result stamped with its own turn's
    // person, so a turn for one gets the other's withheld.
    for (const [person, own, other] of [
        ['mo', 'MO-RESULT', 'ADA-RESULT'],
        ['ada', 'ADA-RESULT', 'MO-RESULT'],
    ] as const) {
        const next = new SeeingAgent({ id: 'call-1', result: 'NEXT' });
        const runId = `run-next-${person}`;
        const messages: Message[] = [
            ...(await runner.messages(roomId)),
            {
                id: `u-${runId}`,
                role: 'user',
                content: 'And now?',
                metadata: { [SENDER_METADATA]: person },
            } as Message,
        ];
        next.agentId = f.company.id;
        next.threadId = roomId;
        next.setMessages(messages);
        await new Promise<void>((resolve) =>
            runner
                .run({
                    threadId: roomId,
                    agent: next,
                    input: { threadId: roomId, runId, messages, state: {}, tools: [], context: [], forwardedProps: {} },
                    signals: { trigger: { kind: 'person', id: person } },
                })
                .subscribe({ complete: resolve, error: () => resolve() }),
        );
        const byId = new Map(next.seen.map((message) => [message.id, message]));
        expect(stampOf(byId.get('r-run-ada')), person).toBe('ada');
        expect(stampOf(byId.get('r-run-mo')), person).toBe('mo');
        const context = JSON.stringify(withPrivateResultsWithheld(next.seen, person));
        expect(context, person).toContain(own);
        expect(context, person).not.toContain(other);
    }
});

it('reads a result keyed by call id only as that call id’s one person’s, else as no one’s', () => {
    const db = testDatabase();
    const runner = new LocalAgentRunner(db);
    cleanup.push(() => runner.close());
    // Runs stored with results that name no message of their own.
    const insert = db.prepare(
        "INSERT INTO agent_runs (threadId, runId, status, events, startedAt, finishedAt, trace) VALUES ('room', ?, 'finished', ?, 1, 2, ?)",
    );
    const run = (runId: string, person: string, call: string) =>
        insert.run(
            runId,
            JSON.stringify([
                { type: EventType.RUN_STARTED, threadId: 'room', runId },
                { type: EventType.TOOL_CALL_RESULT, toolCallId: call, content: `${person}-RESULT`, role: 'tool' },
                { type: EventType.RUN_FINISHED, threadId: 'room', runId },
            ]),
            JSON.stringify({ trigger: { kind: 'person', id: person } }),
        );
    run('run-1', 'ada', 'call-shared');
    run('run-2', 'mo', 'call-shared');
    run('run-3', 'ada', 'call-own');
    const actors = runner.toolActors('room');
    expect(actors.get(callActorKey('call-shared'))).toBe('');
    expect(actors.get(callActorKey('call-own'))).toBe('ada');

    const stored: Message[] = [
        { id: 'a1', role: 'assistant', content: '', toolCalls: [call('call-shared')] },
        { id: 'x1', role: 'tool', toolCallId: 'call-shared', content: 'ada-RESULT' },
        { id: 'a2', role: 'assistant', content: '', toolCalls: [call('call-shared')] },
        { id: 'x2', role: 'tool', toolCallId: 'call-shared', content: 'mo-RESULT' },
        { id: 'a3', role: 'assistant', content: '', toolCalls: [call('call-own')] },
        { id: 'x3', role: 'tool', toolCallId: 'call-own', content: 'ada-OWN-RESULT' },
    ] as Message[];
    const stamped = withToolActors(stored, actors);
    for (const reader of ['ada', 'mo']) {
        const seen = JSON.stringify(withPrivateResultsWithheld(stamped, reader));
        expect(seen, reader).not.toContain('ada-RESULT');
        expect(seen, reader).not.toContain('mo-RESULT');
    }
    expect(JSON.stringify(withPrivateResultsWithheld(stamped, 'ada'))).toContain('ada-OWN-RESULT');
    expect(JSON.stringify(withPrivateResultsWithheld(stamped, 'mo'))).not.toContain('ada-OWN-RESULT');
    // The turn's own messages, not stored yet, are never stamped from another's.
    const fresh = withToolActors([stored[5]!], actors, new Set(['x3']));
    expect(stampOf(fresh[0])).toBeUndefined();
});

it('leaves a person’s own chat as it was: every result theirs, the first one for a call id served', async () => {
    const f = await roomsFixture(cleanup);
    const { privateId } = await matrixChats(f);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const runner = f.platform.runner;
    for (const [runId, result] of [
        ['run-o1', 'OLIVE-ONE'],
        ['run-o2', 'OLIVE-TWO'],
    ]) {
        await runAs(runner, f.company.id, privateId, runId, 'olive', new ToolAgent({ id: 'call-1', result }));
    }
    const olive = f.as('olive');
    const history = JSON.stringify(await (await olive(`/conversations/${privateId}/history`)).json());
    expect(history).toContain('OLIVE-ONE');
    expect(history).toContain('OLIVE-TWO');
    expect(history).not.toContain('withheld');
    const full = (query = '') => olive(`/conversations/${privateId}/tool-results/call-1${query}`).then((r) => r.json());
    expect(await full()).toEqual({ content: 'OLIVE-ONE' });
    expect(await full('?message=r-run-o2')).toEqual({ content: 'OLIVE-TWO' });
    const stored = await runner.messages(privateId);
    expect(withPrivateResultsWithheld(withToolActors(stored, runner.toolActors(privateId)), 'olive')).toEqual(
        withToolActors(stored, runner.toolActors(privateId)),
    );
});

// ---- Stored runs as older servers and other agents left them -------------------

/** A runner on its own database, replaying inline, and a way to store a finished run as given. */
function storedRuns() {
    const db = testDatabase();
    const runner = new LocalAgentRunner(db, { replayer: new InlineReplayer() });
    cleanup.push(() => runner.close());
    const insert = db.prepare(
        "INSERT INTO agent_runs (threadId, runId, status, events, startedAt, finishedAt, trace) VALUES ('room', ?, 'finished', ?, 1, 2, ?)",
    );
    let at = 0;
    const store = (runId: string, person: string, events: object[]) => {
        insert.run(
            runId,
            JSON.stringify([
                { type: EventType.RUN_STARTED, threadId: 'room', runId, timestamp: ++at },
                ...events,
                { type: EventType.RUN_FINISHED, threadId: 'room', runId, timestamp: ++at },
            ]),
            JSON.stringify({ trigger: { kind: 'person', id: person } }),
        );
    };
    const replay = { messages: replayMessages };
    const full = (call: string, reader: string, message?: string) =>
        fullToolResult(runner, replay, 'room', call, reader, message);
    const history = async (reader: string) =>
        JSON.stringify(roomReaderView(await runner.messages('room'), runner.toolActors('room'), reader));
    return { runner, store, full, history };
}

/** A tool call's events, its result under `message` (none: a result event that names no message). */
const toolCall = (run: string, call: string, result: string, message: string | null = `r-${run}`) => [
    { type: EventType.TOOL_CALL_START, toolCallId: call, toolCallName: 'calendar_read', parentMessageId: `m-${run}` },
    { type: EventType.TOOL_CALL_END, toolCallId: call },
    {
        type: EventType.TOOL_CALL_RESULT,
        ...(message === null ? {} : { messageId: message }),
        toolCallId: call,
        content: result,
        role: 'tool',
    },
];
const assistant = (id: string, callId: string): Message =>
    ({ id, role: 'assistant', content: '', toolCalls: [call(callId)] }) as Message;
const tool = (id: string, callId: string, content: string): Message =>
    ({ id, role: 'tool', toolCallId: callId, content }) as Message;

it('names a result kept only in a run’s snapshot by that run, and its call id by every result with it', async () => {
    const { runner, store, full, history } = storedRuns();
    store('run-ada', 'ada', [
        {
            type: EventType.MESSAGES_SNAPSHOT,
            messages: [assistant('m-ada', 'call-c'), tool('a', 'call-c', 'ADA-SNAPSHOT-RESULT')],
        },
    ]);
    expect(runner.toolActors('room').get(resultActorKey('a'))).toBe('ada');
    expect(await history('mo')).not.toContain('ADA-SNAPSHOT-RESULT');
    expect(await history('ada')).toContain('ADA-SNAPSHOT-RESULT');
    // Mo's later result for the same call id names no one by it, and his
    // full result is his own.
    store('run-mo', 'mo', toolCall('run-mo', 'call-c', 'MO-RESULT'));
    expect(runner.toolActors('room').get(callActorKey('call-c'))).toBe('');
    expect(await history('mo')).not.toContain('ADA-SNAPSHOT-RESULT');
    expect(await full('call-c', 'mo')).toBe('MO-RESULT');
    expect(await full('call-c', 'ada')).toBe('ADA-SNAPSHOT-RESULT');
    expect(await full('call-c', 'mo', 'a')).not.toContain('ADA-SNAPSHOT-RESULT');
    // A stored message no run names is no one's, never the turn's own.
    const unnamed = withToolActors([tool('nobody', 'call-x', 'UNNAMED-RESULT')], runner.toolActors('room'));
    for (const reader of ['ada', 'mo']) {
        expect(JSON.stringify(withPrivateResultsWithheld(unnamed, reader)), reader).not.toContain('UNNAMED-RESULT');
    }
});

it('makes a message two runs claim no one’s: a result, one a run’s input brings back otherwise, a note, reasoning', async () => {
    const { runner, store, full, history } = storedRuns();
    store('run-ada', 'ada', [
        ...toolCall('run-ada', 'call-d', 'ADA-CONFLICT-RESULT', 'same'),
        { type: EventType.REASONING_START, messageId: 'think' },
        { type: EventType.REASONING_MESSAGE_START, messageId: 'think', role: 'reasoning' },
        { type: EventType.REASONING_MESSAGE_CONTENT, messageId: 'think', delta: 'ADA-THOUGHT' },
        { type: EventType.REASONING_MESSAGE_END, messageId: 'think' },
        { type: EventType.REASONING_END, messageId: 'think' },
    ]);
    store('run-mo', 'mo', toolCall('run-mo', 'call-d', 'MO-RESULT', 'same'));
    const actors = runner.toolActors('room');
    expect(actors.get(resultActorKey('same'))).toBe('');
    expect(await full('call-d', 'mo')).not.toContain('ADA-CONFLICT-RESULT');
    expect(await history('mo')).not.toContain('ADA-CONFLICT-RESULT');
    // A later run that brings an earlier run's messages again in its input.
    const note = `${approvalNoteMessagePrefix}n1`;
    store('run-ada-2', 'ada', [
        {
            type: EventType.MESSAGES_SNAPSHOT,
            messages: [
                assistant('m-ada-2', 'call-e'),
                tool('kept', 'call-e', 'ADA-KEPT-RESULT'),
                { id: note, role: 'user', content: 'Approved: ADA-NOTE-RESULT' } as Message,
            ],
        },
    ]);
    const before = runner.toolActors('room');
    expect(before.get(resultActorKey('kept'))).toBe('ada');
    expect(before.get(noteActorKey(note))).toBe('ada');
    expect(before.get(reasoningActorKey('think'))).toBe('ada');
    const rows = (runner as unknown as { db: DatabaseSync }).db;
    const carrying = (runId: string, messages: object[]) =>
        rows
            .prepare(
                "INSERT INTO agent_runs (threadId, runId, status, events, startedAt, finishedAt, trace) VALUES ('room', ?, 'finished', ?, 1, 2, ?)",
            )
            .run(
                runId,
                JSON.stringify([
                    {
                        type: EventType.RUN_STARTED,
                        threadId: 'room',
                        runId,
                        input: { threadId: 'room', runId, messages },
                    },
                    { type: EventType.RUN_FINISHED, threadId: 'room', runId },
                ]),
                JSON.stringify({ trigger: { kind: 'person', id: 'mo' } }),
            );
    // Mo's run carrying them again as they read changes nothing.
    carrying('run-mo-same', [
        tool('kept', 'call-e', 'ADA-KEPT-RESULT'),
        { id: note, role: 'user', content: 'Approved: ADA-NOTE-RESULT' },
        { id: 'think', role: 'reasoning', content: 'ADA-THOUGHT' },
    ]);
    const same = runner.toolActors('room');
    for (const key of [resultActorKey('kept'), noteActorKey(note), reasoningActorKey('think')]) {
        expect(same.get(key), key).toBe('ada');
    }
    // Otherwise, no one's.
    carrying('run-mo-2', [
        tool('kept', 'call-e', 'MO-KEPT'),
        { id: note, role: 'user', content: 'Approved: MO-NOTE' },
        { id: 'think', role: 'reasoning', content: 'MO-THOUGHT' },
    ]);
    const after = runner.toolActors('room');
    for (const key of [resultActorKey('kept'), noteActorKey(note), reasoningActorKey('think')]) {
        expect(after.get(key), key).toBe('');
    }
    expect(await full('call-e', 'mo')).not.toContain('ADA-KEPT-RESULT');
});

it('reads a room stream’s snapshots against the stored runs as they are, and the run’s own as its own', () => {
    const { runner, store } = storedRuns();
    // An older result event that names no message of its own.
    store('run-ada-old', 'ada', toolCall('run-ada-old', 'old', 'ADA-OLD-RESULT', null));
    const actorOf = (run: string) => (run.startsWith('run-ada') ? 'ada' : run.startsWith('run-mo') ? 'mo' : '');
    const filter = (reader: string) =>
        readerFilter(reader, { runActor: actorOf, toolActors: () => runner.toolActors('room') });
    const started = (runId: string) => ({ type: EventType.RUN_STARTED, threadId: 'room', runId }) as BaseEvent;
    const snapshot = (messages: Message[]) => ({ type: EventType.MESSAGES_SNAPSHOT, messages }) as BaseEvent;
    const text = (event: BaseEvent | undefined) => JSON.stringify(event);

    // Mo's run's snapshot holds that older result, under an id no run gives it.
    const mo = filter('mo');
    mo(started('run-mo-1'));
    expect(text(mo(snapshot([assistant('m-old', 'old'), tool('generated', 'old', 'ADA-OLD-RESULT')])))).not.toContain(
        'ADA-OLD-RESULT',
    );

    // A stream that stays open while Ada's run starts, makes a result and
    // finishes: Mo's next snapshot holding it never reads it as his.
    const open = filter('mo');
    open(started('run-mo-2'));
    open(snapshot([assistant('m-x', 'x'), tool('r-mo', 'x', 'MO-OWN')]));
    open(started('run-ada-live'));
    open({
        type: EventType.TOOL_CALL_RESULT,
        messageId: 'r-ada-live',
        toolCallId: 'live',
        content: 'ADA-LIVE-RESULT',
        role: 'tool',
    } as BaseEvent);
    store('run-ada-live', 'ada', toolCall('run-ada-live', 'live', 'ADA-LIVE-RESULT'));
    open(started('run-mo-3'));
    expect(
        text(open(snapshot([assistant('m-live', 'live'), tool('r-run-ada-live', 'live', 'ADA-LIVE-RESULT')]))),
    ).not.toContain('ADA-LIVE-RESULT');

    // The run in hand's own result, under a call id Ada's turn used, is its
    // person's alone.
    const ada = filter('ada');
    const own = filter('mo');
    for (const stream of [ada, own]) {
        stream(started('run-mo-4'));
        stream({
            type: EventType.TOOL_CALL_RESULT,
            messageId: 'mine',
            toolCallId: 'live',
            content: 'MO-MINE',
            role: 'tool',
        } as BaseEvent);
    }
    const mine = snapshot([assistant('m-mine', 'live'), tool('mine', 'live', 'MO-MINE')]);
    expect(text(own(mine))).toContain('MO-MINE');
    expect(text(ada(mine))).not.toContain('MO-MINE');
});

it('streams a room as runs finish while it is open, its snapshots read against the runs stored since', async () => {
    const f = await roomsFixture(cleanup);
    const { roomId } = await matrixChats(f);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const runner = f.platform.runner;
    const response = await f.as('mo')(`/conversations/${roomId}/stream?after=0`);
    expect(response.status).toBe(200);
    const body = response.body!.getReader();
    cleanup.push(() => body.cancel().catch(() => undefined));
    let seen = '';
    const until = async (part: string) => {
        while (!seen.includes(part)) {
            const { value, done } = await body.read();
            if (done) {
                break;
            }
            seen += new TextDecoder().decode(value);
        }
    };
    // Ada's turn while Mo's stream is open: a snapshot first, so the stream
    // reads ownership before her result is stored.
    await runAs(
        runner,
        f.company.id,
        roomId,
        'run-ada',
        'ada',
        new SnapshotAgent({ id: 'call-1', result: 'ADA-STREAM-RESULT' }, () => []),
    );
    await until('t-run-ada');
    const stored = await runner.messages(roomId);
    // Mo's turn: its snapshot carries the room's messages so far, Ada's result too.
    await runAs(
        runner,
        f.company.id,
        roomId,
        'run-mo',
        'mo',
        new SnapshotAgent({ id: 'call-1', result: 'MO-STREAM' }, () => stored),
    );
    await until('t-run-mo');
    expect(seen).toContain('MO-STREAM');
    expect(seen).not.toContain('ADA-STREAM-RESULT');
});

it('keeps each person’s earlier results theirs while every run carries the whole conversation', async () => {
    const f = await roomsFixture(cleanup);
    const { roomId } = await matrixChats(f);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const runner = f.platform.runner;
    const turns = [
        ['run-ada-1', 'ada', 'call-a1', 'ADA-FIRST'],
        ['run-mo-1', 'mo', 'call-m1', 'MO-FIRST'],
        ['run-ada-2', 'ada', 'call-a2', 'ADA-SECOND'],
    ] as const;
    for (const [runId, person, callId, result] of turns) {
        await runAs(runner, f.company.id, roomId, runId, person, new WholeAgent({ id: callId, result }));
    }
    // The later runs hold the earlier results again, in their input and snapshot.
    const db = (runner as unknown as { db: DatabaseSync }).db;
    const last = db.prepare("SELECT events FROM agent_runs WHERE threadId=? AND runId='run-ada-2'").get(roomId) as {
        events: string;
    };
    const events = JSON.parse(last.events) as { type: string; input?: { messages: Message[] }; messages?: Message[] }[];
    const held = (type: string) =>
        events
            .filter((event) => event.type === type)
            .flatMap((event) => event.input?.messages ?? event.messages ?? [])
            .map((message) => message.id);
    expect(held(EventType.RUN_STARTED)).toEqual(expect.arrayContaining(['r-run-ada-1', 'r-run-mo-1']));
    expect(held(EventType.MESSAGES_SNAPSHOT)).toEqual(expect.arrayContaining(['r-run-ada-1', 'r-run-mo-1']));

    const actors = runner.toolActors(roomId);
    expect(actors.get(resultActorKey('r-run-ada-1'))).toBe('ada');
    expect(actors.get(resultActorKey('r-run-mo-1'))).toBe('mo');
    expect(actors.get(resultActorKey('r-run-ada-2'))).toBe('ada');
    const own = { ada: ['ADA-FIRST', 'ADA-SECOND'], mo: ['MO-FIRST'] } as const;
    const others = { ada: ['MO-FIRST'], mo: ['ADA-FIRST', 'ADA-SECOND'] } as const;
    for (const reader of ['ada', 'mo'] as const) {
        const as = f.as(reader);
        const history = JSON.stringify(await (await as(`/conversations/${roomId}/history`)).json());
        const transcript = JSON.stringify(await (await as(`/conversations/${roomId}/transcript`)).json());
        for (const result of own[reader]) {
            expect(history, `${reader} history`).toContain(result);
        }
        for (const result of others[reader]) {
            expect(history, `${reader} history`).not.toContain(result);
            expect(transcript, `${reader} transcript`).not.toContain(result);
        }
        for (const [, person, callId, result] of turns) {
            const full = JSON.stringify(await (await as(`/conversations/${roomId}/tool-results/${callId}`)).json());
            if (person === reader) {
                expect(full, `${reader} ${callId}`).toContain(result);
            } else {
                expect(full, `${reader} ${callId}`).not.toContain(result);
            }
        }
        // The stream, from the stored runs on.
        const response = await as(`/conversations/${roomId}/stream?after=0`);
        const body = response.body!.getReader();
        let text = '';
        while (!text.includes('t-run-ada-2')) {
            const { value, done } = await body.read();
            if (done) {
                break;
            }
            text += new TextDecoder().decode(value);
        }
        await body.cancel();
        for (const result of own[reader]) {
            expect(text, `${reader} stream`).toContain(result);
        }
        for (const result of others[reader]) {
            expect(text, `${reader} stream`).not.toContain(result);
        }
    }

    // The socio's next turn for each: their own results, never the other's.
    for (const person of ['mo', 'ada'] as const) {
        const next = new SeeingAgent({ id: 'call-next', result: 'NEXT' });
        await runAs(runner, f.company.id, roomId, `run-next-${person}`, person, next);
        const context = JSON.stringify(withPrivateResultsWithheld(next.seen, person));
        for (const result of own[person]) {
            expect(context, `${person} context`).toContain(result);
        }
        for (const result of others[person]) {
            expect(context, `${person} context`).not.toContain(result);
        }
    }
});

it('makes a message no one’s when a later run holds another under its id, never when it holds the same', () => {
    const { runner, store } = storedRuns();
    store('run-ada', 'ada', toolCall('run-ada', 'call-f', 'ADA-RESULT', 'f'));
    // Mo's run carries Ada's result again, as it reads: still Ada's.
    store('run-mo', 'mo', [
        {
            type: EventType.MESSAGES_SNAPSHOT,
            messages: [assistant('m-run-ada', 'call-f'), tool('f', 'call-f', 'ADA-RESULT')],
        },
    ]);
    expect(runner.toolActors('room').get(resultActorKey('f'))).toBe('ada');
    expect(runner.toolActors('room').get(callActorKey('call-f'))).toBe('ada');
    // A copy under that id that reads otherwise: no one's.
    store('run-mo-2', 'mo', [
        {
            type: EventType.MESSAGES_SNAPSHOT,
            messages: [assistant('m-run-ada', 'call-f'), tool('f', 'call-f', 'MO-RESULT')],
        },
    ]);
    expect(runner.toolActors('room').get(resultActorKey('f'))).toBe('');
});

it('gives recall a ref per result, and reads a bare ref only when it names one result', async () => {
    const stored = [
        assistant('m-ada', 'recall-c'),
        tool('r-ada', 'recall-c', 'ADA-RECALL'),
        assistant('m-mo', 'recall-c'),
        tool('r-mo', 'recall-c', 'MO-RECALL'),
    ];
    const visible = roomReaderView(
        stored,
        new Map([
            [resultActorKey('r-ada'), 'ada'],
            [resultActorKey('r-mo'), 'mo'],
        ]),
        'mo',
    );
    const recall = recallTool({ threadId: 'recall-room', check: () => {} }, async () => visible) as unknown as {
        execute: (input: unknown) => Promise<Record<string, unknown>>;
    };
    const found = await recall.execute({ query: 'MO-RECALL' });
    expect(found.hits).toEqual([expect.objectContaining({ ref: 'recall-c#r-mo' })]);
    expect(await recall.execute({ ref: 'recall-c#r-mo' })).toMatchObject({ text: 'MO-RECALL' });
    expect(JSON.stringify(await recall.execute({ ref: 'recall-c#r-ada' }))).not.toContain('ADA-RECALL');
    const bare = await recall.execute({ ref: 'recall-c' });
    expect(bare.error).toBeDefined();
    expect(bare.refs).toEqual([
        { ref: 'recall-c#r-ada', from: 'calendar_read result' },
        { ref: 'recall-c#r-mo', from: 'calendar_read result' },
    ]);
});

/**
 * A tool turn that says the whole conversation it ran on, as AG-UI agents
 * may: in its RUN_STARTED's input, then in a snapshot with its own messages.
 */
class WholeAgent extends ToolAgent {
    constructor(private one: { id: string; result: string }) {
        super(one);
    }
    override run(input: RunAgentInput): Observable<BaseEvent> {
        const { runId } = input;
        return super.run(input).pipe(
            concatMap((event) =>
                event.type === EventType.RUN_STARTED
                    ? of({ ...event, input } as BaseEvent)
                    : event.type === EventType.TOOL_CALL_RESULT
                      ? of(event, {
                            type: EventType.MESSAGES_SNAPSHOT,
                            messages: [
                                ...input.messages,
                                assistant(`m-${runId}`, this.one.id),
                                tool(`r-${runId}`, this.one.id, this.one.result),
                            ],
                        } as BaseEvent)
                      : of(event),
            ),
        );
    }
}

/** A tool turn that also sends a snapshot of `messages()` and its own messages, as some agents do. */
class SnapshotAgent extends ToolAgent {
    constructor(
        private one: { id: string; result: string },
        private messagesBefore: () => Message[],
    ) {
        super(one);
    }
    override run(input: RunAgentInput): Observable<BaseEvent> {
        const { runId } = input;
        const before = this.messagesBefore();
        return super.run(input).pipe(
            concatMap((event) =>
                event.type === EventType.TOOL_CALL_RESULT
                    ? of(event, {
                          type: EventType.MESSAGES_SNAPSHOT,
                          messages: [
                              ...before,
                              ...input.messages,
                              assistant(`m-${runId}`, this.one.id),
                              tool(`r-${runId}`, this.one.id, this.one.result),
                          ],
                      } as BaseEvent)
                    : of(event),
            ),
        );
    }
}

const call = (id: string) => ({ id, type: 'function', function: { name: 'calendar_read', arguments: '{}' } });
