import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { RunAgentInput } from '@ag-ui/core';
import { openaiCompatibleText } from '@tanstack/ai-openai/compatible';
import { lastValueFrom, toArray } from 'rxjs';
import { afterEach, expect, it, vi } from 'vitest';

import { runToolCallExtras } from '@socio/foundation/runs/tool-call-extras';
import { withNumberedToolCalls } from '@socio/foundation/turns/tool-call-args';
import {
    TOOL_CALL_EXTRA_MAX_BYTES,
    mergeExtra,
    withToolCallExtras,
    type ToolCallExtrasStore,
} from '@socio/foundation/turns/tool-call-extras';
import { pageReviewTool } from '@socio/shared/pages/page-review';

import { spacePages } from '../src/server/composition/pages.js';
import { WorkspacePageTools } from '../src/server/pages/page-tools.js';
import { SpacePages } from '../src/server/spaces/contract.js';
import { spacesModule } from '../src/server/spaces/spaces-module.js';
import type { TurnSignals } from '../src/server/turns/contract.js';

import { completion, completionStream } from './fixtures/model-stream.js';
import { DotAgent } from './helpers/dot-agent.js';
import { testModuleServices } from './helpers/module-services.js';
import { LocalAgentRunner } from './helpers/runners.js';
import { Store, WorkspaceStore } from './helpers/stores.js';
import { testDatabase, testDatabaseFile } from './helpers/test-database.js';

const BASE_URL = 'https://unused.invalid/v1';

/** What Gemini's OpenAI-compatible endpoint puts on each tool call. */
const SIGNATURE = { google: { thought_signature: 'c2lnbmF0dXJlLWJ5dGVz/+==' } };

const databases: Array<{ close(): void }> = [];
const cleanup: Array<() => void> = [];
afterEach(() => {
    vi.restoreAllMocks();
    databases.splice(0).forEach((db) => db.close());
    cleanup.splice(0).forEach((fn) => fn());
});

const spacesContext = (workspace: WorkspaceStore) =>
    ({
        services: testModuleServices({ workspace }, [[SpacePages, spacePages(new WorkspacePageTools(workspace))]]),
    }) as never;

function fixture(toolCallExtras?: (runId: string, threadId: string) => ToolCallExtrasStore) {
    const store = new Store(testDatabase());
    const workspace = new WorkspaceStore(testDatabase());
    databases.push(store, workspace);
    const dot = workspace.dots()[0];
    workspace.recordUser({ id: 'owner', name: 'Owner', role: 'member' });
    workspace.bindThread('thread', dot.id, 'Extras', 'owner');
    const agent = new DotAgent(
        store,
        workspace,
        { apiKey: 'fixture', model: 'custom-model', baseUrl: BASE_URL },
        dot.id,
        false,
        undefined,
        {
            extensions: {
                tools: (turn) => spacesModule.dotTools!(spacesContext(workspace), turn),
                pageContext: (turn) => spacesModule.dotPageContext!(spacesContext(workspace), turn),
                ...(toolCallExtras ? { toolCallExtras } : {}),
            },
        },
    );
    const input: RunAgentInput = {
        threadId: 'thread',
        runId: 'run',
        state: {},
        context: [],
        messages: [{ id: 'user', role: 'user', content: 'Create a page called Notes.' }],
        tools: [],
        forwardedProps: {},
    };
    return { workspace, dot, agent, input };
}

/** A streamed call of `create_space_page`: one delta per extra (the first with its id and name), then its arguments. */
function splitCall(extras: Array<Record<string, unknown> | undefined>) {
    return completionStream(
        [
            ...extras.map((extra, at) => ({
                ...(at === 0 ? { role: 'assistant' } : {}),
                tool_calls: [
                    {
                        index: 0,
                        ...(at === 0
                            ? { id: 'create-page', type: 'function', function: { name: 'create_space_page' } }
                            : {}),
                        ...(extra ? { extra_content: extra } : {}),
                    },
                ],
            })),
            {
                tool_calls: [
                    { index: 0, function: { arguments: JSON.stringify({ title: 'Notes', content: '# Notes' }) } },
                ],
            },
        ],
        'tool_calls',
    );
}

/** The assistant message with tool calls in a request's body. */
function assistantCalls(body: string) {
    const request = JSON.parse(body) as { messages: Array<{ role: string; tool_calls?: unknown[] }> };
    return request.messages.find((message) => message.role === 'assistant' && message.tool_calls)?.tool_calls as
        | Array<Record<string, unknown>>
        | undefined;
}

async function turnRequests(first: Response) {
    const f = fixture();
    const network = vi
        .spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(first)
        .mockResolvedValueOnce(completion({ role: 'assistant', content: 'Created Notes.' }));
    await lastValueFrom(f.agent.run(f.input).pipe(toArray()));
    expect(network).toHaveBeenCalledTimes(2);
    expect(f.workspace.pages.list(f.dot.spaceId)).toEqual(
        expect.arrayContaining([expect.objectContaining({ title: 'Notes' })]),
    );
    return network.mock.calls.map((call) => String(call[1]?.body));
}

it('sends a streamed tool call back with its extra_content, unchanged', async () => {
    const [, continuation] = await turnRequests(splitCall([SIGNATURE]));
    const calls = assistantCalls(continuation);
    expect(calls).toHaveLength(1);
    expect(calls![0]).toEqual({
        id: 'create-page',
        type: 'function',
        function: { name: 'create_space_page', arguments: JSON.stringify({ title: 'Notes', content: '# Notes' }) },
        extra_content: SIGNATURE,
    });
});

it('merges extra_content that arrives over several deltas of a call', async () => {
    const [, continuation] = await turnRequests(
        splitCall([{ google: { thought_signature: 'first' } }, undefined, { google: { other: 1 }, more: [1, 2] }]),
    );
    expect(assistantCalls(continuation)![0].extra_content).toEqual({
        google: { thought_signature: 'first', other: 1 },
        more: [1, 2],
    });
});

it('sends a call without extra_content as before', async () => {
    const [, continuation] = await turnRequests(splitCall([undefined]));
    const calls = assistantCalls(continuation)!;
    expect(calls[0]).not.toHaveProperty('extra_content');
    expect(continuation).not.toContain('extra_content');
});

it('drops an extra_content over the limit, with a log line without it', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const huge = { google: { thought_signature: 'x'.repeat(TOOL_CALL_EXTRA_MAX_BYTES) } };
    const [, continuation] = await turnRequests(splitCall([huge]));
    expect(continuation).not.toContain('extra_content');
    const lines = errors.mock.calls.map((call) => call.map(String).join(' '));
    expect(lines.some((line) => line.includes('extra_content dropped'))).toBe(true);
    expect(lines.some((line) => line.includes('xxxxxxxx'))).toBe(false);
});

/** The Chat Completions adapter as Socio builds it, with or without extras. */
function adapter(extras: boolean, store?: ToolCallExtrasStore) {
    const base = openaiCompatibleText('custom-model', {
        apiKey: 'fixture',
        baseURL: BASE_URL,
        api: 'chat-completions',
        maxRetries: 0,
    });
    return withNumberedToolCalls(extras ? withToolCallExtras(base, BASE_URL, store) : base) as unknown as {
        mapOptionsToRequest(options: unknown): unknown;
    };
}

const history = [
    { role: 'user', content: 'Create a page.' },
    {
        role: 'assistant',
        content: null,
        toolCalls: [
            { id: 'call-1', type: 'function', function: { name: 'create_space_page', arguments: '{"title":"A"}' } },
            { id: 'call-2', type: 'function', function: { name: 'create_space_page', arguments: '{"title":"B"}' } },
        ],
    },
    { role: 'tool', toolCallId: 'call-1', content: '{"ok":true}' },
    { role: 'tool', toolCallId: 'call-2', content: '{"ok":true}' },
];
const requestOf = (target: ReturnType<typeof adapter>) =>
    JSON.stringify(
        target.mapOptionsToRequest({
            model: 'custom-model',
            messages: history,
            systemPrompts: ['You help.'],
            logger: {},
        }),
    );

it('builds a request without extras byte for byte as the adapter alone does', () => {
    expect(requestOf(adapter(true))).toBe(requestOf(adapter(false)));
    const empty: ToolCallExtrasStore = { load: () => new Map(), save: () => {} };
    expect(requestOf(adapter(true, empty))).toBe(requestOf(adapter(false)));
});

/** A finished run of `threadId`, started by `person` (none: no known person). */
function storedRun(db: ReturnType<typeof testDatabase>, threadId: string, runId: string, person?: string) {
    const trace = person === undefined ? null : JSON.stringify({ trigger: { kind: 'person', id: person } });
    db.prepare(
        "INSERT INTO agent_runs (threadId, runId, status, events, startedAt, trace) VALUES (?, ?, 'finished', '[]', 1, ?)",
    ).run(threadId, runId, trace);
}

it('keeps extras with the run and sends them in a later turn, to the same endpoint only', () => {
    const db = testDatabase();
    databases.push(db);
    storedRun(db, 'thread', 'run-1', 'ada');
    storedRun(db, 'other-thread', 'run-2', 'ada');
    const ada = () => 'ada';
    runToolCallExtras(db, 'run-1', 'thread', ada).save('call-1', BASE_URL, SIGNATURE);
    runToolCallExtras(db, 'run-1', 'thread', ada).save('__proto__', BASE_URL, { odd: true });
    runToolCallExtras(db, 'run-1', 'thread', ada).save('call-2', 'https://elsewhere.invalid/v1', { not: 'sent' });
    runToolCallExtras(db, 'run-2', 'other-thread', ada).save('call-2', BASE_URL, { other: 'thread' });

    const store = runToolCallExtras(db, 'run-3', 'thread', ada);
    expect([...store.load(BASE_URL)]).toEqual([
        ['call-1', SIGNATURE],
        ['__proto__', { odd: true }],
    ]);
    const request = JSON.parse(requestOf(adapter(true, store))) as {
        messages: Array<{ role: string; tool_calls?: Array<Record<string, unknown>> }>;
    };
    const calls = request.messages.find((message) => message.tool_calls)!.tool_calls!;
    expect(calls[0].extra_content).toEqual(SIGNATURE);
    expect(calls[1]).not.toHaveProperty('extra_content');
});

it('gives a run back its own extras and those of earlier runs for the same person only', () => {
    const db = testDatabase();
    databases.push(db);
    storedRun(db, 'thread', 'run-ada', 'ada');
    storedRun(db, 'thread', 'run-bob', 'bob');
    storedRun(db, 'thread', 'run-none');
    storedRun(db, 'thread', 'run-odd');
    db.prepare("UPDATE agent_runs SET trace='not json' WHERE runId='run-odd'").run();
    storedRun(db, 'thread', 'run-later', 'ada');
    runToolCallExtras(db, 'run-ada', 'thread', () => 'ada').save('call-ada', BASE_URL, { from: 'ada' });
    runToolCallExtras(db, 'run-bob', 'thread', () => 'bob').save('call-bob', BASE_URL, { from: 'bob' });
    runToolCallExtras(db, 'run-none', 'thread', () => '').save('call-none', BASE_URL, { from: 'none' });
    runToolCallExtras(db, 'run-odd', 'thread', () => '').save('call-odd', BASE_URL, { from: 'odd' });

    expect([...runToolCallExtras(db, 'run-later', 'thread', () => 'ada').load(BASE_URL)]).toEqual([
        ['call-ada', { from: 'ada' }],
    ]);
    expect([...runToolCallExtras(db, 'run-next', 'thread', () => 'bob').load(BASE_URL)]).toEqual([
        ['call-bob', { from: 'bob' }],
    ]);
    // No known person: only the run's own.
    expect([...runToolCallExtras(db, 'run-next', 'thread', () => '').load(BASE_URL)]).toEqual([]);
    expect([...runToolCallExtras(db, 'run-none', 'thread', () => '').load(BASE_URL)]).toEqual([
        ['call-none', { from: 'none' }],
    ]);
    // A failing lookup of the run's person: nothing at all.
    const failing = () => {
        throw new Error('closed');
    };
    expect([...runToolCallExtras(db, 'run-ada', 'thread', failing).load(BASE_URL)]).toEqual([]);
});

it('merges objects key by key and replaces anything else', () => {
    expect(mergeExtra(undefined, { a: 1 })).toEqual({ a: 1 });
    expect(mergeExtra({ a: { b: 1 } }, { a: { c: 2 } })).toEqual({ a: { b: 1, c: 2 } });
    expect(mergeExtra({ a: [1] }, { a: [2] })).toEqual({ a: [2] });
    expect(mergeExtra('x', { a: 1 })).toEqual({ a: 1 });
});

/**
 * A page review asked in one run and answered in a later one, each run
 * started by `first` and `second`; the later request's assistant calls.
 */
async function continuedReview(first: TurnSignals, second: TurnSignals) {
    const dir = mkdtempSync(join(tmpdir(), 'socio-extras-'));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const runner = new LocalAgentRunner(testDatabaseFile(join(dir, 'runs.sqlite')));
    cleanup.unshift(() => runner.close());
    const f = fixture((runId, threadId) => runner.toolCallExtras(runId, threadId));
    const review = {
        title: 'Notes',
        content: '# Review me',
        spaceId: f.dot.spaceId,
    };
    const network = vi
        .spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(
            completion(
                {
                    role: 'assistant',
                    tool_calls: [
                        {
                            index: 0,
                            id: 'review-page',
                            type: 'function',
                            function: { name: pageReviewTool.name, arguments: JSON.stringify(review) },
                            extra_content: SIGNATURE,
                        },
                    ],
                },
                'tool_calls',
            ),
        )
        .mockResolvedValueOnce(completion({ role: 'assistant', content: 'Saved.' }));
    const tools = [{ name: pageReviewTool.name, description: '', parameters: {} }];
    f.agent.threadId = 'thread';
    f.agent.setMessages(f.input.messages);
    await lastValueFrom(
        runner
            .run({ threadId: 'thread', agent: f.agent, input: { ...f.input, tools }, signals: first })
            .pipe(toArray()),
    );
    await expect.poll(() => runner.activeRunId('thread')).toBeUndefined();
    expect(network).toHaveBeenCalledTimes(1);

    const answer: RunAgentInput = {
        ...f.input,
        runId: 'run-2',
        tools,
        messages: [
            ...f.input.messages,
            {
                id: 'assistant',
                role: 'assistant',
                toolCalls: [
                    {
                        id: 'review-page',
                        type: 'function',
                        function: { name: pageReviewTool.name, arguments: JSON.stringify(review) },
                    },
                ],
            },
            { id: 'result', role: 'tool', toolCallId: 'review-page', content: '{"approved":true}' },
        ],
    };
    f.agent.setMessages(answer.messages);
    await lastValueFrom(
        runner.run({ threadId: 'thread', agent: f.agent, input: answer, signals: second }).pipe(toArray()),
    );
    await expect.poll(() => runner.activeRunId('thread')).toBeUndefined();
    expect(network).toHaveBeenCalledTimes(2);
    return assistantCalls(String(network.mock.calls[1][1]?.body))!;
}

const ADA: TurnSignals = { trigger: { kind: 'person', id: 'ada' } };
const BOB: TurnSignals = { trigger: { kind: 'person', id: 'bob' } };

it('sends a page review call back with its extra_content when the review is answered in a later run', async () => {
    const calls = await continuedReview(ADA, ADA);
    expect(calls.find((call) => call.id === 'review-page')!.extra_content).toEqual(SIGNATURE);
});

it('sends kept extra_content only in a later run started by the same person', async () => {
    const calls = await continuedReview(BOB, ADA);
    expect(calls.find((call) => call.id === 'review-page')).not.toHaveProperty('extra_content');
});

it('sends no kept extra_content from a run that no known person started', async () => {
    const calls = await continuedReview({}, ADA);
    expect(calls.find((call) => call.id === 'review-page')).not.toHaveProperty('extra_content');
});

it('sends no kept extra_content to a later run that no known person started', async () => {
    const calls = await continuedReview(ADA, {});
    expect(calls.find((call) => call.id === 'review-page')).not.toHaveProperty('extra_content');
});
