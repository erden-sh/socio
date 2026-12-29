import { EventType, type BaseEvent, type Message, type RunAgentInput } from '@ag-ui/client';
import type { Observable } from 'rxjs';
import { afterEach, expect, it, vi } from 'vitest';

import {
    callActorKey,
    resultActorKey,
    withPrivateResultsWithheld,
    withToolActors,
} from '@socio/foundation/context/room-context';
import { SENDER_METADATA, TOOL_ACTOR_METADATA } from '@socio/shared/types';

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
    await runAs(runner, f.company.id, roomId, 'run-ada', 'ada', new ToolAgent({ id: 'call-1', result: 'ADA-CANARY' }));
    await runAs(runner, f.company.id, roomId, 'run-mo', 'mo', new ToolAgent({ id: 'call-1', result: 'MO-CANARY' }));
    const actors = runner.toolActors(roomId);
    expect(actors.get(resultActorKey('r-run-ada'))).toBe('ada');
    expect(actors.get(resultActorKey('r-run-mo'))).toBe('mo');
    // By call id alone: no one, as its results are two turns'.
    expect(actors.get(callActorKey('call-1'))).toBe('');

    // Each person's screens: their own result, the other's withheld.
    for (const [reader, own, other] of [
        ['ada', 'ADA-CANARY', 'MO-CANARY'],
        ['mo', 'MO-CANARY', 'ADA-CANARY'],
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
        ['ada', 'MO-CANARY'],
        ['mo', 'ADA-CANARY'],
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
        ['mo', 'MO-CANARY', 'ADA-CANARY'],
        ['ada', 'ADA-CANARY', 'MO-CANARY'],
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
                { type: EventType.TOOL_CALL_RESULT, toolCallId: call, content: `${person}-CANARY`, role: 'tool' },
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
        { id: 'x1', role: 'tool', toolCallId: 'call-shared', content: 'ada-CANARY' },
        { id: 'a2', role: 'assistant', content: '', toolCalls: [call('call-shared')] },
        { id: 'x2', role: 'tool', toolCallId: 'call-shared', content: 'mo-CANARY' },
        { id: 'a3', role: 'assistant', content: '', toolCalls: [call('call-own')] },
        { id: 'x3', role: 'tool', toolCallId: 'call-own', content: 'ada-OWN-CANARY' },
    ] as Message[];
    const stamped = withToolActors(stored, actors);
    for (const reader of ['ada', 'mo']) {
        const seen = JSON.stringify(withPrivateResultsWithheld(stamped, reader));
        expect(seen, reader).not.toContain('ada-CANARY');
        expect(seen, reader).not.toContain('mo-CANARY');
    }
    expect(JSON.stringify(withPrivateResultsWithheld(stamped, 'ada'))).toContain('ada-OWN-CANARY');
    expect(JSON.stringify(withPrivateResultsWithheld(stamped, 'mo'))).not.toContain('ada-OWN-CANARY');
    // The turn's own messages, not stored yet, are never stamped from another's.
    const fresh = withToolActors([stored[5]!], actors, new Set(['x3']));
    expect(stampOf(fresh[0])).toBeUndefined();
});

it('leaves a person’s own chat as it was: every result theirs, the first one for a call id served', async () => {
    const f = await roomsFixture(cleanup);
    const { privateId } = await matrixChats(f);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const runner = f.platform.runner;
    await runAs(
        runner,
        f.company.id,
        privateId,
        'run-o1',
        'olive',
        new ToolAgent({ id: 'call-1', result: 'OLIVE-ONE' }),
    );
    await runAs(
        runner,
        f.company.id,
        privateId,
        'run-o2',
        'olive',
        new ToolAgent({ id: 'call-2', result: 'OLIVE-TWO' }),
    );
    const olive = f.as('olive');
    const history = JSON.stringify(await (await olive(`/conversations/${privateId}/history`)).json());
    expect(history).toContain('OLIVE-ONE');
    expect(history).toContain('OLIVE-TWO');
    expect(history).not.toContain('withheld');
    for (const [callId, result] of [
        ['call-1', 'OLIVE-ONE'],
        ['call-2', 'OLIVE-TWO'],
    ]) {
        const full = await olive(`/conversations/${privateId}/tool-results/${callId}`);
        expect(await full.json()).toEqual({ content: result });
    }
    const stored = await runner.messages(privateId);
    expect(withPrivateResultsWithheld(withToolActors(stored, runner.toolActors(privateId)), 'olive')).toEqual(
        withToolActors(stored, runner.toolActors(privateId)),
    );
});

const call = (id: string) => ({ id, type: 'function', function: { name: 'calendar_read', arguments: '{}' } });
