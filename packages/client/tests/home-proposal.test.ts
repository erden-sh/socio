import { expect, it, vi } from 'vitest';

import { keepProposal } from '../src/shell/home-now/HomeToolCard';
import { proposedOps } from '../src/shell/home-now/proposal';
import { saidIn } from '../src/shell/home-now/surface/blocks';
import { readRun, runReader } from '../src/shell/home-now/surface/run';
import { setOwner } from '../src/shell/owner';

// What a run's events say a socio proposed for Home (socio-196).
vi.mock('@copilotkit/react-core/v2', () => ({}));

const events = (...list: unknown[]) => list.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('');
const operations = [{ op: 'move', place: 'waiting', to: 'top' }];

it('reads the answer and the operations, and nothing from other tools', () => {
    const run = events(
        // Another tool's plan of the same shape is no proposal.
        { type: 'TOOL_CALL_START', toolCallId: 'other', toolCallName: 'some_plugin_plan' },
        { type: 'TOOL_CALL_RESULT', toolCallId: 'other', content: JSON.stringify({ operations }) },
        { type: 'TOOL_CALL_START', toolCallId: 'home', toolCallName: 'arrange_home' },
        { type: 'TOOL_CALL_RESULT', toolCallId: 'home', content: JSON.stringify({ operations, saved: false }) },
        { type: 'TEXT_MESSAGE_CONTENT', delta: 'Waiting is ' },
        { type: 'TEXT_MESSAGE_CONTENT', delta: 'first now.' },
    );
    expect(readRun(run)).toEqual({ answer: 'Waiting is first now.', operations });
});

it('takes a failed run as a failure', () => {
    expect(() => readRun(events({ type: 'RUN_ERROR', message: 'x' }))).toThrow();
});

it('refuses operations it does not know', () => {
    expect(proposedOps({ operations: [{ op: 'delete_everything' }] })).toBeUndefined();
});

it('says how much of a kept proposal still applied, and saves nothing when none did', async () => {
    const saved: unknown[] = [];
    vi.stubGlobal('fetch', async (_: string, init?: RequestInit) => {
        if (init?.method === 'PUT') {
            saved.push(init.body);
        }
        return new Response(JSON.stringify({ home: { layout: null } }), { status: 200 });
    });
    const gone = { op: 'remove', place: 'issue-chart' } as const;
    expect(await keepProposal([gone])).toBe('nothing');
    expect(saved).toEqual([]);
    expect(await keepProposal([gone, { op: 'move', place: 'upcoming', to: 'top' }])).toBe('partly');
    expect(saved).toHaveLength(1);
    vi.unstubAllGlobals();
});

it('doesn’t write a kept proposal once another person has signed in', async () => {
    let writes = 0;
    setOwner('ada');
    vi.stubGlobal('fetch', async (_: string, init?: RequestInit) => {
        writes += init?.method === 'PUT' ? 1 : 0;
        setOwner('bob');
        return new Response(JSON.stringify({ home: { layout: null } }), { status: 200 });
    });
    await expect(keepProposal([{ op: 'move', place: 'upcoming', to: 'top' }])).rejects.toThrow();
    expect(writes).toBe(0);
    vi.unstubAllGlobals();
});

it('quotes what people and socios said, not a turn’s inner steps', () => {
    const said = saidIn([
        { id: '1', role: 'user', content: [{ type: 'text', text: 'Look at this' }, { type: 'image' }] },
        { id: '2', role: 'reasoning', content: 'thinking' },
        { id: '3', role: 'tool', content: '{"ok":true}' },
        { id: '4', role: 'assistant', content: 'Looks right.' },
        { id: '5', role: 'user', content: 'Ship it', metadata: { author: { name: 'Bob', you: false } } } as never,
    ]);
    expect(said.map((one) => [one.text, one.mine, one.who])).toEqual([
        ['Look at this', true, undefined],
        ['Looks right.', false, undefined],
        ['Ship it', false, 'Bob'],
    ]);
});

it('keeps the thinking and the tool calls of a run that arrives in pieces', () => {
    const run = events(
        { type: 'REASONING_MESSAGE_CONTENT', messageId: 'r', delta: 'Approvals ', timestamp: 1 },
        { type: 'REASONING_MESSAGE_CONTENT', messageId: 'r', delta: 'first.', timestamp: 2 },
        { type: 'TOOL_CALL_START', toolCallId: 'c', toolCallName: 'arrange_home', timestamp: 3 },
        { type: 'TOOL_CALL_ARGS', toolCallId: 'c', delta: '{"operations":[]}', timestamp: 4 },
    );
    const reader = runReader();
    for (const part of run.match(/[\s\S]{1,7}/g)!) {
        reader.push(part);
    }
    expect(reader.steps()).toMatchObject([
        { kind: 'reasoning', text: 'Approvals first.', streaming: false },
        { kind: 'tool', call: { function: { name: 'arrange_home', arguments: '{"operations":[]}' } } },
    ]);
    expect(reader.steps()[1]).not.toHaveProperty('result');
});

it('times thinking from its start to its end, and leaves none "thinking" after a failure', () => {
    const reader = runReader();
    reader.push(
        events(
            { type: 'REASONING_MESSAGE_START', messageId: 'r', timestamp: 1_000 },
            { type: 'REASONING_MESSAGE_CONTENT', messageId: 'r', delta: 'Hm.', timestamp: 11_000 },
            { type: 'REASONING_MESSAGE_END', messageId: 'r', timestamp: 21_000 },
        ),
    );
    expect(reader.steps()).toMatchObject([{ streaming: false, span: { start: 1_000, end: 21_000 } }]);

    for (const end of [(it: ReturnType<typeof runReader>) => it.push(events({ type: 'RUN_ERROR' })), () => {}]) {
        const failed = runReader();
        failed.push(events({ type: 'REASONING_MESSAGE_CONTENT', messageId: 'r', delta: 'Hm' }));
        expect(failed.steps()).toMatchObject([{ streaming: true }]);
        // The error throws; a stream that breaks just stops. Either way the run is finished.
        try {
            end(failed);
        } catch {
            // Expected for RUN_ERROR.
        }
        failed.finish();
        expect(failed.steps()).toMatchObject([{ streaming: false }]);
    }
});
