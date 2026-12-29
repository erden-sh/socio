import type { DatabaseSync } from 'node:sqlite';

import { EventType, type BaseEvent, type Message, type RunAgentInput } from '@ag-ui/client';
import { concatMap, of, type Observable } from 'rxjs';
import { afterEach, expect, it, vi } from 'vitest';

import {
    messageActorKey,
    noteActorKey,
    resultActorKey,
    roomReaderView,
    withPrivateResultsWithheld,
    withToolActors,
} from '@socio/foundation/context/room-context';
import { replayableEvents } from '@socio/foundation/replay/replayable-events';
import { approvalNoteMessagePrefix } from '@socio/shared/approvals';
import { mergeHistory } from '@socio/shared/chat/history-chain';
import { SENDER_METADATA, TOOL_ACTOR_METADATA } from '@socio/shared/types';

import { recallTool } from '../src/server/context/recall.js';
import { InlineReplayer } from '../src/server/replay/pool.js';
import { replayMessages } from '../src/server/replay/replay.js';
import { readerFilter } from '../src/server/rooms/reader-events.js';
import { fullToolResult, historyRun } from '../src/server/workspace/chat-history.js';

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
    /** A finished run: its events, the messages the runner took as its own (`taken`), its input. */
    const store = (runId: string, person: string, events: object[], taken?: object[], input?: object[]) => {
        insert.run(
            runId,
            JSON.stringify([
                {
                    type: EventType.RUN_STARTED,
                    threadId: 'room',
                    runId,
                    timestamp: ++at,
                    ...(input ? { input: { threadId: 'room', runId, messages: input } } : {}),
                },
                ...events,
                { type: EventType.RUN_FINISHED, threadId: 'room', runId, timestamp: ++at },
            ]),
            JSON.stringify({ trigger: { kind: 'person', id: person }, ...(taken ? { messages: taken } : {}) }),
        );
    };
    const replay = { messages: replayMessages };
    const full = (call: string, reader: string, message?: string) =>
        fullToolResult(runner, replay, 'room', call, reader, message);
    const history = async (reader: string) =>
        JSON.stringify(roomReaderView(await runner.messages('room'), runner.toolActors('room'), reader));
    /** One stored run's page of history, as `reader` gets it. */
    const runHistory = async (runId: string, reader: string) => {
        const row = runner.historyRows('room', { limit: 100 }).find((stored) => stored.runId === runId)!;
        const actors = runner.toolActors('room');
        return historyRun(replay, 'room', row, null, undefined, (messages) => roomReaderView(messages, actors, reader));
    };
    return { runner, store, full, history, runHistory };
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

/** What `reader`'s stream sends of `events`, as one filter, runs' people as `people` names them, else as stored. */
function streamed(runner: LocalAgentRunner, reader: string, events: object[], people: Record<string, string> = {}) {
    const filter = readerFilter(reader, {
        runActor: (runId) => people[runId] ?? runner.runActor(runId),
        toolActors: () => runner.toolActors('room'),
        messageMakers: () => runner.messageMakers('room'),
    });
    return JSON.stringify(events.map((event) => filter(event as BaseEvent)));
}

/** Every stored run's events, oldest first, as they are stored (with what their requests carry). */
const allStored = (runner: LocalAgentRunner) =>
    (
        (runner as unknown as { db: DatabaseSync }).db
            .prepare("SELECT runId, events FROM agent_runs WHERE threadId='room' ORDER BY seq")
            .all() as { runId: string; events: string }[]
    ).flatMap((row) => replayableEvents('room', row));

/** A stored run's events as a stream replays them. */
const replayed = (runner: LocalAgentRunner, runId: string) => {
    const row = (runner as unknown as { db: DatabaseSync }).db
        .prepare("SELECT runId, events FROM agent_runs WHERE threadId='room' AND runId=?")
        .get(runId) as { runId: string; events: string };
    return replayableEvents('room', row);
};

const thought = (id: string, ...deltas: string[]) => [
    { type: EventType.REASONING_START, messageId: `${id}-phase` },
    { type: EventType.REASONING_MESSAGE_START, messageId: id, role: 'reasoning' },
    ...deltas.map((delta) => ({ type: EventType.REASONING_MESSAGE_CONTENT, messageId: id, delta })),
    { type: EventType.REASONING_MESSAGE_END, messageId: id },
    { type: EventType.REASONING_END, messageId: `${id}-phase` },
];
const started = (runId: string, messages?: object[]) => ({
    type: EventType.RUN_STARTED,
    threadId: 'room',
    runId,
    ...(messages ? { input: { threadId: 'room', runId, messages } } : {}),
});
const snapshot = (messages: object[]) => ({ type: EventType.MESSAGES_SNAPSHOT, messages });

it('gives a message stored with no id the same id on every replay, its run’s, and never another run’s for a copy', async () => {
    const { runner, store, full, history } = storedRuns();
    // A result and a thought stored before messages carried ids.
    store('run-ada', 'ada', [
        ...toolCall('run-ada', 'call-old', 'ADA-OLD-RESULT', null),
        { type: 'THINKING_START' },
        { type: 'THINKING_TEXT_MESSAGE_START' },
        { type: 'THINKING_TEXT_MESSAGE_CONTENT', delta: 'ADA-OLD-THOUGHT' },
        { type: 'THINKING_TEXT_MESSAGE_END' },
        { type: 'THINKING_END' },
    ]);
    const first = await runner.messages('room');
    const ids = first.map((message) => message.id);
    expect((await runner.messages('room')).map((message) => message.id)).toEqual(ids);
    const result = first.find((message) => message.role === 'tool')!;
    const reasoning = first.find((message) => message.role === 'reasoning')!;
    expect(result.id).toBe('socio:stored:run-ada:3');
    expect(reasoning.id).toBe('socio:stored:run-ada:5');
    const actors = runner.toolActors('room');
    expect(actors.get(messageActorKey(result.id))).toBe('ada');
    expect(actors.get(messageActorKey(reasoning.id))).toBe('ada');
    expect(await history('ada')).toContain('ADA-OLD-RESULT');
    expect(await history('ada')).toContain('ADA-OLD-THOUGHT');
    expect(await history('mo')).not.toContain('ADA-OLD');

    // Mo's turn carries them as another replay named them: never his.
    const carried = [
        { ...result, id: 'other-replay-result' },
        { ...reasoning, id: 'other-replay-thought' },
    ] as Message[];
    const next = new SeeingAgent({ id: 'call-next', result: 'MO-NEXT' });
    const messages = [
        ...first,
        ...carried,
        { id: 'u-mo', role: 'user', content: 'And mine?', metadata: { [SENDER_METADATA]: 'mo' } } as Message,
    ];
    next.threadId = 'room';
    next.setMessages(messages);
    await new Promise<void>((resolve) =>
        runner
            .run({
                threadId: 'room',
                agent: next,
                input: {
                    threadId: 'room',
                    runId: 'run-mo',
                    messages,
                    state: {},
                    tools: [],
                    context: [],
                    forwardedProps: {},
                },
                signals: { trigger: { kind: 'person', id: 'mo' } },
            })
            .subscribe({ complete: resolve, error: () => resolve() }),
    );
    expect(JSON.stringify(withPrivateResultsWithheld(next.seen, 'mo'))).not.toContain('ADA-OLD');
    const after = runner.toolActors('room');
    expect(after.get(messageActorKey('other-replay-result')) ?? '').toBe('');
    expect(after.get(messageActorKey('other-replay-thought')) ?? '').toBe('');
    expect(await history('mo')).not.toContain('ADA-OLD');
    expect(await full('call-old', 'mo', 'other-replay-result')).not.toContain('ADA-OLD');
    // Her stream, from the stored runs on, sends them to her alone.
    expect(streamed(runner, 'mo', replayed(runner, 'run-ada'))).not.toContain('ADA-OLD');
    expect(streamed(runner, 'ada', replayed(runner, 'run-ada'))).toContain('ADA-OLD-THOUGHT');
});

it('reads a stream’s events and snapshots by the same rule, the run in hand’s events with the stored ones', () => {
    const { runner, store } = storedRuns();
    store('run-ada', 'ada', [
        ...toolCall('run-ada', 'call-r', 'ADA-PRIOR', 'repeat'),
        ...thought('repeat-thought', 'ADA-THOUGHT'),
    ]);
    // Mo's run in progress makes messages under Ada's ids, then snapshots them.
    const live = [
        started('run-mo'),
        ...toolCall('run-mo', 'call-r', 'MO-LIVE-RESULT', 'repeat'),
        ...thought('repeat-thought', 'MO-LIVE-THOUGHT'),
        snapshot([
            tool('repeat', 'call-r', 'MO-LIVE-RESULT'),
            { id: 'repeat-thought', role: 'reasoning', content: 'MO-LIVE-THOUGHT' },
        ]),
    ];
    const ada = streamed(runner, 'ada', live, { 'run-mo': 'mo' });
    expect(ada).not.toContain('MO-LIVE');
    // Once his run is stored, a replay of hers withholds them from her too:
    // their ids are no one's now.
    store('run-mo', 'mo', live.slice(1));
    expect(streamed(runner, 'ada', replayed(runner, 'run-ada'))).not.toContain('ADA-PRIOR');
    expect(streamed(runner, 'ada', replayed(runner, 'run-ada'))).not.toContain('ADA-THOUGHT');
    // A note: Mo's run makes a result under her note's id.
    const note = `${approvalNoteMessagePrefix}n2`;
    store('run-ada-note', 'ada', [], [{ id: note, author: { kind: 'person', id: 'ada' } }]);
    expect(runner.toolActors('room').get(noteActorKey(note))).toBe('ada');
    const noted = streamed(
        runner,
        'ada',
        [
            started('run-mo-note'),
            ...toolCall('run-mo-note', 'call-n', 'MO-NOTE-RESULT', note),
            snapshot([{ id: note, role: 'user', content: 'Approved: MO-NOTE-RESULT' }]),
        ],
        { 'run-mo-note': 'mo' },
    );
    expect(noted).not.toContain('MO-NOTE-RESULT');
});

it('takes a snapshot’s reasoning as replacing the stored one, encrypted or not', async () => {
    const { store, history } = storedRuns();
    const opaque = (encryptedValue: string) => ({ id: 'opaque', role: 'reasoning', content: '', encryptedValue });
    store('run-ada', 'ada', [snapshot([opaque('ADA-OPAQUE')])]);
    store('run-mo', 'mo', [snapshot([opaque('MO-OPAQUE')])]);
    expect(await history('ada')).not.toContain('MO-OPAQUE');
    // Reasoning Ada's run made, then a snapshot of Mo's run under its id.
    store('run-ada-2', 'ada', [...thought('made', 'ADA-MADE')]);
    store('run-mo-2', 'mo', [
        snapshot([{ id: 'made', role: 'reasoning', content: 'ADA-MADE', encryptedValue: 'MO-SEALED' }]),
    ]);
    expect(await history('ada')).not.toContain('MO-SEALED');
    expect(await history('mo')).not.toContain('MO-SEALED');
});

it('makes a message id no one’s once two runs made it, whatever the role', async () => {
    const { runner, store, history } = storedRuns();
    store('run-ada', 'ada', toolCall('run-ada', 'call-role', 'ADA-ROLE', 'role-id'));
    store('run-mo', 'mo', thought('role-id', 'MO-ROLE'));
    expect(runner.toolActors('room').get(messageActorKey('role-id'))).toBe('');
    expect(await history('ada')).not.toContain('MO-ROLE');
    expect(await history('mo')).not.toContain('ADA-ROLE');
    // An approval's note the runner took as Ada's run's, then Mo's run's result under its id.
    const note = `${approvalNoteMessagePrefix}n1`;
    store('run-ada-note', 'ada', [], [{ id: note, author: { kind: 'person', id: 'ada' } }]);
    expect(runner.toolActors('room').get(noteActorKey(note))).toBe('ada');
    store('run-mo-note', 'mo', toolCall('run-mo-note', 'call-note', 'MO-NOTE', note));
    expect(runner.toolActors('room').get(noteActorKey(note))).toBe('');
});

it('keeps a message its maker’s when a later run’s input carries it, however it reads', async () => {
    const { runner, store, history } = storedRuns();
    // Reasoning streamed as halves of one character.
    store('run-ada', 'ada', [
        ...thought('split', '\ud83d', '\ude00'),
        ...toolCall('run-ada', 'call-k', 'ADA-KEPT', 'kept'),
    ]);
    store('run-mo', 'mo', [], undefined, [
        { id: 'split', role: 'reasoning', content: '\ud83d\ude00' },
        tool('kept', 'call-k', 'MO-COPY'),
    ]);
    const actors = runner.toolActors('room');
    expect(actors.get(messageActorKey('split'))).toBe('ada');
    expect(actors.get(messageActorKey('kept'))).toBe('ada');
    // A replay adds an input's message only when no one holds it: hers reads as she left it.
    expect(await history('ada')).toContain('\ud83d\ude00');
    expect(await history('ada')).toContain('ADA-KEPT');
    expect(await history('ada')).not.toContain('MO-COPY');
    expect(await history('mo')).not.toContain('ADA-KEPT');
});

it('withholds a result only a snapshot holds from everyone, its own run’s person too, live and stored', async () => {
    const { runner, store, history } = storedRuns();
    const events = [snapshot([assistant('m-only', 'call-only'), tool('only', 'call-only', 'ADA-SNAPSHOT-ONLY')])];
    for (const reader of ['ada', 'mo']) {
        expect(streamed(runner, reader, [started('run-ada'), ...events], { 'run-ada': 'ada' }), reader).not.toContain(
            'ADA-SNAPSHOT-ONLY',
        );
    }
    store('run-ada', 'ada', events);
    expect(runner.toolActors('room').get(messageActorKey('only'))).toBe('');
    for (const reader of ['ada', 'mo']) {
        expect(await history(reader), reader).not.toContain('ADA-SNAPSHOT-ONLY');
        expect(streamed(runner, reader, replayed(runner, 'run-ada')), reader).not.toContain('ADA-SNAPSHOT-ONLY');
    }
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
    // The later runs hold the earlier results again, in their input.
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

/** A tool turn that says the whole conversation it ran on in its RUN_STARTED's input, as AG-UI agents may. */
class WholeAgent extends ToolAgent {
    override run(input: RunAgentInput): Observable<BaseEvent> {
        return super
            .run(input)
            .pipe(
                concatMap((event) =>
                    event.type === EventType.RUN_STARTED ? of({ ...event, input } as BaseEvent) : of(event),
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

it('shows a message only as the run that made it left it, whatever a later run’s request carries under its id', async () => {
    for (const role of ['tool', 'reasoning', 'note'] as const) {
        const { runner, store, full, history, runHistory } = storedRuns();
        const id = role === 'note' ? `${approvalNoteMessagePrefix}copied` : `${role}-copied`;
        const original =
            role === 'tool'
                ? tool(id, 'call-c', 'ADA-OWN')
                : role === 'reasoning'
                  ? { id, role, content: 'ADA-OWN' }
                  : { id, role: 'user', content: 'ADA-OWN' };
        if (role === 'note') {
            store('run-ada', 'ada', [], [{ id, author: { kind: 'person', id: 'ada' } }], [original]);
        } else {
            store(
                'run-ada',
                'ada',
                role === 'tool' ? toolCall('run-ada', 'call-c', 'ADA-OWN', id) : thought(id, 'ADA-OWN'),
            );
        }
        const changed = {
            ...original,
            content: `MO-CHANGED-${role}`,
            ...(role === 'reasoning' ? { encryptedValue: 'MO-CHANGED-SEALED' } : {}),
        };
        store('run-mo', 'mo', [], undefined, [changed]);
        expect(runner.toolActors('room').get(messageActorKey(id)), role).toBe('ada');
        for (const view of [
            JSON.stringify(await runHistory('run-mo', 'ada')),
            JSON.stringify(await runHistory('run-mo', 'mo')),
            await history('ada'),
            streamed(runner, 'ada', allStored(runner)),
            streamed(runner, 'ada', [started('run-mo-2', [changed])], { 'run-mo-2': 'mo' }),
        ]) {
            expect(view, role).not.toContain('MO-CHANGED');
        }
        expect(JSON.stringify(await runHistory('run-ada', 'ada')), role).toContain('ADA-OWN');
        if (role === 'tool') {
            expect(await full('call-c', 'ada', id)).toBe('ADA-OWN');
        }
    }
});

it('takes a later run’s encrypted value or part for a stored message as its claim on it', async () => {
    const { runner, store, history, runHistory } = storedRuns();
    store('run-ada', 'ada', thought('opaque', 'ADA-THOUGHT'));
    const sealed = {
        type: EventType.REASONING_ENCRYPTED_VALUE,
        subtype: 'message',
        entityId: 'opaque',
        encryptedValue: 'MO-UPDATE',
    };
    // His run in progress: an encrypted value or a part for her message.
    for (const update of [
        sealed,
        { type: EventType.REASONING_MESSAGE_CONTENT, messageId: 'opaque', delta: 'MO-UPDATE' },
    ]) {
        expect(streamed(runner, 'ada', [started('run-mo'), update], { 'run-mo': 'mo' }), update.type).not.toContain(
            'MO-UPDATE',
        );
    }
    // Then stored.
    store('run-mo', 'mo', [sealed]);
    expect(runner.toolActors('room').get(messageActorKey('opaque'))).toBe('');
    for (const reader of ['ada', 'mo']) {
        expect(await history(reader), reader).not.toContain('MO-UPDATE');
        expect(JSON.stringify(await runHistory('run-mo', reader)), reader).not.toContain('MO-UPDATE');
        expect(streamed(runner, reader, allStored(runner)), reader).not.toContain('MO-UPDATE');
    }
});

it('opens a stored-without-id result’s full text by the id its replay gives it', async () => {
    const { runner, store, full } = storedRuns();
    store('run-ada', 'ada', toolCall('run-ada', 'call-old', 'ADA-LONG-RESULT', null));
    const result = (await runner.messages('room')).find((message) => message.role === 'tool')!;
    expect(await full('call-old', 'ada', result.id)).toBe('ADA-LONG-RESULT');
    expect(await full('call-old', 'mo', result.id)).not.toContain('ADA-LONG-RESULT');
});

it('never gives a message stored without an id one the run names itself', async () => {
    for (const parent of ['run-n:3', 'socio:stored:run-n:3']) {
        const { runner, store, history, runHistory } = storedRuns();
        store('run-n', 'ada', [
            {
                type: EventType.TOOL_CALL_START,
                toolCallId: 'call-n',
                toolCallName: 'calendar_read',
                parentMessageId: parent,
            },
            { type: EventType.TOOL_CALL_END, toolCallId: 'call-n' },
            { type: EventType.TOOL_CALL_RESULT, toolCallId: 'call-n', content: 'ADA-NUMBERED', role: 'tool' },
        ]);
        const messages = await runner.messages('room');
        const result = messages.find((message) => message.role === 'tool')!;
        expect(
            messages.map((message) => message.id),
            parent,
        ).toEqual([parent, result.id]);
        expect(result.id, parent).not.toBe(parent);
        expect(runner.toolActors('room').get(messageActorKey(result.id)), parent).toBe('ada');
        expect(await history('ada'), parent).toContain('ADA-NUMBERED');
        const merged = mergeHistory([await runHistory('run-n', 'ada')], []).messages;
        expect(JSON.stringify(merged), parent).toContain('ADA-NUMBERED');
    }
});
