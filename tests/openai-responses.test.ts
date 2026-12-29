import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { RunAgentInput } from '@ag-ui/core';
import { chat, type AnyTextAdapter } from '@tanstack/ai';
import { openaiCompatibleText } from '@tanstack/ai-openai/compatible';
import { lastValueFrom, toArray } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { oneShotReply, postOneShot, responsesBody } from '@socio/foundation/inference/one-shot';
import { withLengthFinish } from '@socio/foundation/turns/output-limit';
import { withReasoningLifecycle } from '@socio/foundation/turns/reasoning-lifecycle';
import { withNumberedToolCalls } from '@socio/foundation/turns/tool-call-args';
import { withToolCallExtras, type ToolCallExtrasStore } from '@socio/foundation/turns/tool-call-extras';
import type { WireApi } from '@socio/shared/inference';
import { pageReviewTool } from '@socio/shared/pages/page-review';
import { withReasoningOutput } from '@socio/shared/reasoning-output';
import { roundTokens } from '@socio/shared/runs/token-usage';

import { suggestChatName } from '../src/server/chat-name-suggestions/naming.js';
import { workspaceProvider } from '../src/server/classify/workspace-provider.js';
import { modelSettingsFromEnv, wireApiFromEnv } from '../src/server/composition/config.js';
import { spacePages } from '../src/server/composition/pages.js';
import { isOverLength } from '../src/server/context/fit.js';
import {
    NO_RESPONSES_API,
    backendInput,
    openAICompatibleModel,
    probeBackend,
    settingsInference,
} from '../src/server/inference/openai-compatible.js';
import { InferenceService } from '../src/server/inference/service.js';
import { WorkspacePageTools } from '../src/server/pages/page-tools.js';
import { SpacePages } from '../src/server/spaces/contract.js';
import { spacesModule } from '../src/server/spaces/spaces-module.js';
import type { TurnSignals } from '../src/server/turns/contract.js';
import { busyReason } from '../src/server/turns/model-busy.js';

import { completion, completionStream } from './fixtures/model-stream.js';
import { USAGE, errorReply, oneShotResponse, sse, textTurn, toolCallTurn } from './fixtures/responses-stream.js';
import { DotAgent } from './helpers/dot-agent.js';
import { testModuleServices } from './helpers/module-services.js';
import { LocalAgentRunner } from './helpers/runners.js';
import { Store, WorkspaceStore } from './helpers/stores.js';
import { testDatabase, testDatabaseFile } from './helpers/test-database.js';

type Json = Record<string, unknown>;

const databases: Array<{ close(): void }> = [];
const cleanup: Array<() => void> = [];
afterEach(() => {
    vi.restoreAllMocks();
    databases.splice(0).forEach((db) => db.close());
    cleanup.splice(0).forEach((fn) => fn());
});

/** A base URL of its own per test: refused fields are remembered by URL and model. */
let urls = 0;
const freshUrl = () => `https://model-${++urls}.example.test/v1`;

/** What a fetch spy was called with: URL, headers and parsed body. */
interface Sent {
    url: string;
    headers: Headers;
    raw: string;
    body: Json;
}
function requests(network: { mock: { calls: unknown[][] } }): Sent[] {
    return network.mock.calls.map((call: unknown[]) => {
        const [url, init] = call as [string | URL | Request, RequestInit | undefined];
        return {
            url: String(url instanceof Request ? url.url : url),
            headers: new Headers(init?.headers),
            raw: String(init?.body),
            body: JSON.parse(String(init?.body)) as Json,
        };
    });
}

const spacesContext = (workspace: WorkspaceStore) =>
    ({
        services: testModuleServices({ workspace }, [[SpacePages, spacePages(new WorkspacePageTools(workspace))]]),
    }) as never;

/** A Dot turn on settings without a wire API: the Responses API. */
function dotFixture(baseUrl: string, toolCallExtras?: (runId: string, threadId: string) => ToolCallExtrasStore) {
    const store = new Store(testDatabase());
    const workspace = new WorkspaceStore(testDatabase());
    databases.push(store, workspace);
    const dot = workspace.dots()[0];
    workspace.recordUser({ id: 'owner', name: 'Owner', role: 'member' });
    workspace.bindThread('thread', dot.id, 'Responses', 'owner');
    const agent = new DotAgent(
        store,
        workspace,
        // No wire API (the helper's chat default undone): the Responses API.
        { apiKey: 'fixture-key', model: 'custom-model', baseUrl, wireApi: undefined },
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

const PAGE = { title: 'Notes', content: '# Notes' };

describe.each(['vllm', 'openai'] as const)('a Dot turn on the Responses API, %s-style', (style) => {
    it('calls a tool, sends its output back with the reasoning, and answers', async () => {
        const baseUrl = freshUrl();
        const f = dotFixture(baseUrl);
        const network = vi
            .spyOn(globalThis, 'fetch')
            .mockResolvedValueOnce(toolCallTurn(style, 'create_space_page', PAGE))
            .mockResolvedValueOnce(textTurn('Created Notes.'));
        const events = await lastValueFrom(f.agent.run(f.input).pipe(toArray()));
        expect(f.workspace.pages.list(f.dot.spaceId)).toEqual(
            expect.arrayContaining([expect.objectContaining({ title: 'Notes' })]),
        );
        const [first, second] = requests(network);
        expect(network).toHaveBeenCalledTimes(2);
        // The Responses endpoint, with an API key and nothing of ChatGPT's.
        expect(first.url).toBe(`${baseUrl}/responses`);
        expect(first.headers.get('authorization')).toBe('Bearer fixture-key');
        expect(first.headers.has('chatgpt-account-id')).toBe(false);
        expect(first.headers.has('originator')).toBe(false);
        // Stateless, with encrypted reasoning asked for, summaries on.
        expect(first.body).toMatchObject({
            model: 'custom-model',
            stream: true,
            store: false,
            include: ['reasoning.encrypted_content'],
            reasoning: { summary: 'auto' },
            max_output_tokens: 2200,
        });
        expect(first.body).not.toHaveProperty('max_completion_tokens');
        expect(first.body).not.toHaveProperty('messages');
        expect(first.body.instructions).toEqual(expect.any(String));
        expect((first.body.tools as Json[]).find((tool) => tool.name === 'create_space_page')).toMatchObject({
            type: 'function',
            name: 'create_space_page',
        });
        // The next round: the reasoning, the call and its output, in that order.
        const input = second.body.input as Json[];
        const reasoningAt = input.findIndex((item) => item.type === 'reasoning');
        const callAt = input.findIndex((item) => item.type === 'function_call');
        const outputAt = input.findIndex((item) => item.type === 'function_call_output');
        expect(reasoningAt).toBeGreaterThanOrEqual(0);
        expect(reasoningAt).toBeLessThan(callAt);
        expect(callAt).toBeLessThan(outputAt);
        expect(input[reasoningAt]).toMatchObject({ type: 'reasoning', id: `rs_${style}_0` });
        if (style === 'openai') {
            expect(input[reasoningAt].encrypted_content).toBe('ENCRYPTED-0-18');
        }
        expect(input[callAt]).toMatchObject({ call_id: 'call_1', name: 'create_space_page' });
        expect(JSON.parse(String(input[callAt].arguments))).toEqual(PAGE);
        expect(input[outputAt]).toMatchObject({ call_id: 'call_1' });
        expect(second.body.store).toBe(false);
        // The chat saw the reasoning and the answer.
        const text = (...types: string[]) =>
            events
                .filter((event) => types.includes(event.type))
                .map((event) => (event as { delta?: string }).delta ?? '')
                .join('');
        expect(text('REASONING_MESSAGE_CONTENT', 'REASONING_MESSAGE_CHUNK')).toContain('Planning the page.');
        expect(text('TEXT_MESSAGE_CONTENT', 'TEXT_MESSAGE_CHUNK')).toContain('Created Notes.');
    });

    /**
     * A page review asked in one run and answered in a later one, each run
     * started by `first` and `second`; the later run's request input.
     */
    async function continuedTurn(first: TurnSignals, second: TurnSignals) {
        const dir = mkdtempSync(join(tmpdir(), 'socio-responses-'));
        cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
        const runner = new LocalAgentRunner(testDatabaseFile(join(dir, 'runs.sqlite')));
        cleanup.unshift(() => runner.close());
        const baseUrl = freshUrl();
        const f = dotFixture(baseUrl, (runId, threadId) => runner.toolCallExtras(runId, threadId));
        const review = { title: 'Notes', content: '# Review me', spaceId: f.dot.spaceId };
        const network = vi
            .spyOn(globalThis, 'fetch')
            .mockResolvedValueOnce(toolCallTurn(style, pageReviewTool.name, review, { callId: 'call_review' }))
            .mockResolvedValueOnce(textTurn('Saved.'));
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
        // The review answered in a later run, whose messages carry the call
        // and its result but not the reasoning.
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
                            id: 'call_review',
                            type: 'function',
                            function: { name: pageReviewTool.name, arguments: JSON.stringify(review) },
                        },
                    ],
                },
                { id: 'result', role: 'tool', toolCallId: 'call_review', content: '{"approved":true}' },
            ],
        };
        f.agent.setMessages(answer.messages);
        await lastValueFrom(
            runner.run({ threadId: 'thread', agent: f.agent, input: answer, signals: second }).pipe(toArray()),
        );
        await expect.poll(() => runner.activeRunId('thread')).toBeUndefined();
        expect(network).toHaveBeenCalledTimes(2);
        return requests(network)[1].body.input as Json[];
    }

    const ADA: TurnSignals = { trigger: { kind: 'person', id: 'ada' } };
    const BOB: TurnSignals = { trigger: { kind: 'person', id: 'bob' } };

    it('sends the reasoning before a call back in a later run that continues the turn', async () => {
        const input = await continuedTurn(ADA, ADA);
        const reasoning = input.findIndex((item) => item.type === 'reasoning');
        expect(reasoning).toBeGreaterThanOrEqual(0);
        expect(input[reasoning]).toMatchObject({ id: `rs_${style}_0` });
        expect(input[reasoning + 1]).toMatchObject({ type: 'function_call', call_id: 'call_review' });
        if (style === 'openai') {
            expect(input[reasoning].encrypted_content).toBe('ENCRYPTED-0-18');
        } else {
            expect(input[reasoning].content).toEqual([{ type: 'reasoning_text', text: 'Planning the page.' }]);
        }
    });

    it('sends kept reasoning only in a later run started by the same person', async () => {
        const input = await continuedTurn(BOB, ADA);
        expect(input.some((item) => item.type === 'function_call' && item.call_id === 'call_review')).toBe(true);
        expect(input.some((item) => item.type === 'reasoning')).toBe(false);
        expect(JSON.stringify(input)).not.toContain('Planning the page.');
        expect(JSON.stringify(input)).not.toContain('ENCRYPTED-0-18');
    });

    it('sends no kept reasoning from a run that no known person started', async () => {
        const input = await continuedTurn({}, ADA);
        expect(input.some((item) => item.type === 'reasoning')).toBe(false);
    });

    it('sends no kept reasoning to a later run that no known person started', async () => {
        const input = await continuedTurn(ADA, {});
        expect(input.some((item) => item.type === 'reasoning')).toBe(false);
    });
});

it('never gives one model’s kept reasoning to another model behind the same URL', async () => {
    const baseUrl = freshUrl();
    const saved = new Map<string, Map<string, unknown>>();
    const store: ToolCallExtrasStore = {
        load: (source) => saved.get(source) ?? new Map(),
        save: (id, source, value) => saved.set(source, (saved.get(source) ?? new Map()).set(id, value)),
    };
    const history = [
        { role: 'user', content: 'Look it up.' },
        {
            role: 'assistant',
            content: null,
            toolCalls: [{ id: 'call_1', type: 'function', function: { name: 'lookup', arguments: '{}' } }],
        },
        { role: 'tool', toolCallId: 'call_1', content: '{"ok":true}' },
    ];
    const tools = [{ name: 'lookup', description: 'Looks up.', inputSchema: { type: 'object' } }];
    const network = vi
        .spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(toolCallTurn('openai', 'lookup', {}))
        .mockResolvedValueOnce(textTurn('Done.'))
        .mockResolvedValueOnce(textTurn('Done.'));
    const send = async (model: string, messages: unknown[]) => {
        const adapter = modelOf(baseUrl, undefined, { model }).adapter({ maxRetries: 0, toolCallExtras: store });
        for await (const _chunk of chat({
            adapter,
            messages,
            tools,
            threadId: 'thread',
            debug: false,
        } as never) as AsyncIterable<unknown>) {
            // drained
        }
    };
    // A round on model A that calls `lookup` (its reasoning kept with the run).
    await send('model-a', [{ role: 'user', content: 'Look it up.' }]);
    expect(saved.size).toBe(1);
    // A later run on model B, same URL, with the call and its result.
    await send('model-b', history);
    const later = requests(network).at(-1)!.body;
    expect(later.model).toBe('model-b');
    expect((later.input as Json[]).some((item) => item.type === 'reasoning')).toBe(false);
});

/** The model an OpenAI-compatible backend gives a turn. */
const modelOf = (
    baseUrl: string,
    wireApi?: WireApi,
    extra: Partial<Parameters<typeof openAICompatibleModel>[0]> = {},
) =>
    openAICompatibleModel({
        source: { type: 'shared', backendId: 'b1' },
        label: 'Backend',
        baseUrl,
        model: 'custom-model',
        apiKey: 'fixture-key',
        capabilities: { acceptsImages: false },
        wireApi,
        ...extra,
    });

/** A round's chunks through `chat()`, as a turn runs it. */
async function round(adapter: AnyTextAdapter, modelOptions: Json = {}) {
    const chunks: Array<Json & { type: string }> = [];
    for await (const chunk of chat({
        adapter,
        messages: [{ role: 'user', content: 'Hello' }],
        modelOptions,
        threadId: 'thread',
        debug: false,
    } as never) as AsyncIterable<Json & { type: string }>) {
        chunks.push(chunk);
    }
    return chunks;
}

it('is the default: settings and backends without a wire API use the Responses API', async () => {
    const baseUrl = freshUrl();
    const model = modelOf(baseUrl);
    expect(model.modelOptions).toEqual({ max_output_tokens: 2200 });
    expect(model.chatCompletions?.wireApi).toBe('responses');
    const resolved = await settingsInference({ baseUrl, apiKey: 'k', model: 'custom-model' }).resolve({
        purpose: 'chat',
    });
    expect(resolved.ok && resolved.model.chatCompletions?.wireApi).toBe('responses');
    const chatResolved = await settingsInference({
        baseUrl,
        apiKey: 'k',
        model: 'custom-model',
        wireApi: 'chat',
    }).resolve({
        purpose: 'chat',
    });
    expect(chatResolved.ok && chatResolved.model.chatCompletions?.wireApi).toBe('chat');
});

it('counts input, cached, output and reasoning tokens from the Responses usage', async () => {
    const network = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(textTurn('Hi.'));
    const model = modelOf(freshUrl());
    const chunks = await round(model.adapter({ maxRetries: 0 }), model.modelOptions);
    expect(network).toHaveBeenCalledTimes(1);
    const finished = chunks.find((chunk) => chunk.type === 'RUN_FINISHED');
    expect(roundTokens(finished?.usage)).toEqual({
        inputTokens: USAGE.input_tokens,
        outputTokens: USAGE.output_tokens,
        reasoningTokens: USAGE.output_tokens_details.reasoning_tokens,
        cachedTokens: USAGE.input_tokens_details.cached_tokens,
    });
});

it('starts each part of a reasoning summary on its own paragraph, as on ChatGPT plans', async () => {
    const part = (index: number, text: string) => [
        {
            type: 'response.reasoning_summary_part.added',
            item_id: 'rs_1',
            output_index: 0,
            summary_index: index,
            part: { type: 'summary_text', text: '' },
        },
        {
            type: 'response.reasoning_summary_text.delta',
            item_id: 'rs_1',
            output_index: 0,
            summary_index: index,
            delta: text,
        },
    ];
    const answer = await textTurn('Done.').text();
    const events = answer
        .split('\n\n')
        .filter(Boolean)
        .map((block) => JSON.parse(block.split('\n')[1].slice(6)) as Json);
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
        sse([
            ...events.slice(0, 2),
            {
                type: 'response.output_item.added',
                output_index: 0,
                item: { type: 'reasoning', id: 'rs_1', summary: [] },
            },
            ...part(0, '**Reading**'),
            ...part(1, '**Writing**'),
            ...events.slice(2),
        ]),
    );
    const chunks = await round(modelOf(freshUrl()).adapter({ maxRetries: 0 }));
    const reasoning = chunks
        .filter((chunk) => chunk.type === 'REASONING_MESSAGE_CONTENT')
        .map((chunk) => chunk.delta)
        .join('');
    expect(reasoning).toBe('**Reading**\n\n**Writing**');
});

describe('errors map as on Chat Completions', () => {
    /** A failed round's RUN_ERROR on a wire API, for the same answer. */
    async function failure(wireApi: WireApi, answer: () => Response) {
        vi.spyOn(globalThis, 'fetch').mockImplementation(async () => answer());
        const chunks = await round(modelOf(freshUrl(), wireApi).adapter({ maxRetries: 0 }));
        vi.restoreAllMocks();
        const error = chunks.find((chunk) => chunk.type === 'RUN_ERROR');
        expect(error).toBeDefined();
        return error!;
    }
    it.each([
        [
            'a rate limit (429)',
            () => errorReply(429, 'Rate limit reached.', 'rate_limit_exceeded', { 'retry-after': '1' }),
            'rate_limited',
            false,
        ],
        ['an unavailable server (503)', () => errorReply(503, 'The server is overloaded.'), 'unavailable', false],
        ['a server error (500)', () => errorReply(500, 'Internal error.'), 'unavailable', false],
        [
            'a prompt over the context length (400)',
            () =>
                errorReply(
                    400,
                    "This model's maximum context length is 32768 tokens. However, your messages resulted in 40000 tokens.",
                    'context_length_exceeded',
                ),
            undefined,
            true,
        ],
        ['a refused request (400)', () => errorReply(400, 'Invalid value for tool name.'), undefined, false],
    ] as const)('%s', async (_name, answer, busy, overLength) => {
        const responses = await failure('responses', answer);
        const chatError = await failure('chat', answer);
        expect(busyReason(responses)).toBe(busy);
        expect(busyReason(chatError)).toBe(busy);
        expect(isOverLength(responses)).toBe(overLength);
        expect(isOverLength(chatError)).toBe(overLength);
    });

    it('maps a failed stream as a failure, a context overflow included', async () => {
        vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
            sse([
                {
                    type: 'response.created',
                    response: { id: 'r', model: 'custom-model', status: 'in_progress', output: [] },
                },
                {
                    type: 'response.failed',
                    response: {
                        id: 'r',
                        model: 'custom-model',
                        status: 'failed',
                        output: [],
                        error: { code: 'context_length_exceeded', message: 'Your input exceeds the context window.' },
                    },
                },
            ]),
        );
        const chunks = await round(modelOf(freshUrl()).adapter({ maxRetries: 0 }));
        const error = chunks.find((chunk) => chunk.type === 'RUN_ERROR');
        expect(isOverLength(error)).toBe(true);
    });
});

describe('fields a server refuses', () => {
    it('sends the request again without `include` when the server refuses it, and none after that', async () => {
        const baseUrl = freshUrl();
        const logs = vi.spyOn(console, 'log').mockImplementation(() => {});
        const network = vi
            .spyOn(globalThis, 'fetch')
            .mockResolvedValueOnce(errorReply(400, "Unknown parameter: 'include'."))
            .mockResolvedValueOnce(textTurn('Hi.'))
            .mockResolvedValueOnce(textTurn('Again.'));
        const model = modelOf(baseUrl);
        await round(model.adapter({ maxRetries: 0 }));
        await round(model.adapter({ maxRetries: 0 }));
        const sent = requests(network);
        expect(sent.map((request) => request.body.include ?? null)).toEqual([
            ['reasoning.encrypted_content'],
            null,
            null,
        ]);
        expect(sent.every((request) => request.body.store === false)).toBe(true);
        expect(logs.mock.calls.flat().join(' ')).toContain('refused `include`');
    });

    it('drops reasoning summaries for a model that refuses them', async () => {
        vi.spyOn(console, 'log').mockImplementation(() => {});
        const network = vi
            .spyOn(globalThis, 'fetch')
            .mockResolvedValueOnce(
                errorReply(400, "Unsupported parameter: 'reasoning.summary' is not supported with this model."),
            )
            .mockResolvedValueOnce(textTurn('Hi.'));
        await round(modelOf(freshUrl()).adapter({ maxRetries: 0 }));
        expect(requests(network).map((request) => request.body.reasoning ?? null)).toEqual([{ summary: 'auto' }, null]);
    });

    it('passes on any other 400 as it is', async () => {
        const network = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(errorReply(400, 'Invalid input.'));
        const chunks = await round(modelOf(freshUrl()).adapter({ maxRetries: 0 }));
        expect(network).toHaveBeenCalledTimes(1);
        expect(chunks.some((chunk) => chunk.type === 'RUN_ERROR')).toBe(true);
    });
});

it('maps Chat Completions option names for a turn, and keeps the operator’s reasoning', async () => {
    const network = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(textTurn('Hi.'));
    await round(modelOf(freshUrl()).adapter({ maxRetries: 0 }), {
        max_completion_tokens: 512,
        reasoning_effort: 'none',
        chat_template_kwargs: { enable_thinking: false },
    });
    const [sent] = requests(network);
    expect(sent.body).toMatchObject({
        max_output_tokens: 512,
        reasoning: { effort: 'none' },
        chat_template_kwargs: { enable_thinking: false },
    });
    expect(sent.body).not.toHaveProperty('max_completion_tokens');
    expect(sent.body).not.toHaveProperty('reasoning_effort');
});

describe('on Chat Completions', () => {
    /** Today's adapter, built as `openAICompatibleModel` built it before Responses. */
    const previous = (baseUrl: string, store?: ToolCallExtrasStore) =>
        withReasoningOutput(
            withReasoningLifecycle(
                withLengthFinish(
                    withNumberedToolCalls(
                        withToolCallExtras(
                            openaiCompatibleText('custom-model', {
                                apiKey: 'fixture-key',
                                baseURL: baseUrl,
                                api: 'chat-completions',
                                maxRetries: 0,
                            }),
                            baseUrl,
                            store,
                        ),
                    ),
                ),
            ),
            'raw',
        );

    it('sends requests byte-identical to the adapter before Responses', async () => {
        const baseUrl = freshUrl();
        const history = {
            messages: [
                { role: 'user', content: 'Create a page.' },
                {
                    role: 'assistant',
                    content: null,
                    toolCalls: [
                        {
                            id: 'call-1',
                            type: 'function',
                            function: { name: 'create_space_page', arguments: '{"title":"A"}' },
                        },
                    ],
                },
                { role: 'tool', toolCallId: 'call-1', content: '{"ok":true}' },
            ],
            systemPrompts: ['You are a socio.'],
            tools: [
                {
                    name: 'create_space_page',
                    description: 'Creates a page.',
                    inputSchema: { type: 'object', properties: { title: { type: 'string' } } },
                },
            ],
        };
        const run = async (adapter: AnyTextAdapter, modelOptions: Json) => {
            const network = vi
                .spyOn(globalThis, 'fetch')
                .mockResolvedValueOnce(completion({ role: 'assistant', content: 'Done.' }));
            for await (const _chunk of chat({
                adapter,
                ...history,
                modelOptions,
                threadId: 'thread',
                debug: false,
            } as never) as AsyncIterable<unknown>) {
                // drained
            }
            const [sent] = requests(network);
            vi.restoreAllMocks();
            return { url: sent.url, raw: sent.raw, auth: sent.headers.get('authorization') };
        };
        const model = modelOf(baseUrl, 'chat');
        expect(model.modelOptions).toEqual({ max_completion_tokens: 2200 });
        const now = await run(model.adapter({ maxRetries: 0 }), model.modelOptions);
        const before = await run(previous(baseUrl) as AnyTextAdapter, { max_completion_tokens: 2200 });
        expect(now).toEqual(before);
        expect(now.url).toBe(`${baseUrl}/chat/completions`);
    });

    it('keeps sending tool calls’ extra_content (#113)', async () => {
        const baseUrl = freshUrl();
        const network = vi
            .spyOn(globalThis, 'fetch')
            .mockResolvedValueOnce(
                completionStream(
                    [
                        {
                            role: 'assistant',
                            tool_calls: [
                                {
                                    index: 0,
                                    id: 'call-x',
                                    type: 'function',
                                    function: { name: 'lookup', arguments: '{}' },
                                    extra_content: { google: { thought_signature: 'sig' } },
                                },
                            ],
                        },
                    ],
                    'tool_calls',
                ),
            )
            .mockResolvedValueOnce(completion({ role: 'assistant', content: 'Done.' }));
        const model = modelOf(baseUrl, 'chat');
        for await (const _chunk of chat({
            adapter: model.adapter({ maxRetries: 0 }),
            messages: [{ role: 'user', content: 'Look it up.' }],
            tools: [
                {
                    name: 'lookup',
                    description: 'Looks up.',
                    inputSchema: { type: 'object' },
                    execute: async () => ({ ok: true }),
                },
            ],
            modelOptions: model.modelOptions,
            threadId: 'thread',
            debug: false,
        } as never) as AsyncIterable<unknown>) {
            // drained
        }
        const second = requests(network)[1].body as { messages: Array<{ tool_calls?: Json[] }> };
        const call = second.messages.find((message) => message.tool_calls)?.tool_calls?.[0];
        expect(call?.extra_content).toEqual({ google: { thought_signature: 'sig' } });
    });
});

describe('one-shot requests (titles, names, triage, classification, Learning, research)', () => {
    const chatBody = {
        chat_template_kwargs: { enable_thinking: false },
        model: 'custom-model',
        max_completion_tokens: 1024,
        messages: [
            { role: 'system', content: 'Write a short title.' },
            { role: 'user', content: 'User: hi' },
        ],
    };

    it('sends the Chat Completions body exactly as built on chat', async () => {
        const network = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('{}'));
        await postOneShot({ baseUrl: 'https://model.example.test/v1/', apiKey: 'k', wireApi: 'chat' }, chatBody);
        const [sent] = requests(network);
        expect(sent.url).toBe('https://model.example.test/v1/chat/completions');
        expect(sent.raw).toBe(JSON.stringify(chatBody));
        expect(sent.headers.get('authorization')).toBe('Bearer k');
    });

    it('maps it to a stateless Responses body by default, thinking still off for vLLM', async () => {
        const network = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('{}'));
        await postOneShot({ baseUrl: 'https://model.example.test/v1', apiKey: 'k' }, chatBody);
        const [sent] = requests(network);
        expect(sent.url).toBe('https://model.example.test/v1/responses');
        expect(sent.body).toEqual({
            chat_template_kwargs: { enable_thinking: false },
            model: 'custom-model',
            max_output_tokens: 1024,
            instructions: 'Write a short title.',
            input: [{ role: 'user', content: 'User: hi' }],
            store: false,
        });
    });

    it('maps tools, tool choice, max_tokens and reasoning_effort', () => {
        expect(
            responsesBody({
                model: 'm',
                temperature: 0.3,
                max_tokens: 1800,
                reasoning_effort: 'low',
                tools: [
                    {
                        type: 'function',
                        function: { name: 'propose', description: 'd', parameters: { type: 'object' } },
                    },
                ],
                tool_choice: { type: 'function', function: { name: 'propose' } },
                messages: [{ role: 'user', content: 'x' }],
            }),
        ).toEqual({
            model: 'm',
            temperature: 0.3,
            max_output_tokens: 1800,
            reasoning: { effort: 'low' },
            input: [{ role: 'user', content: 'x' }],
            tools: [{ type: 'function', name: 'propose', description: 'd', parameters: { type: 'object' } }],
            tool_choice: { type: 'function', name: 'propose' },
            store: false,
        });
    });

    it('reads text, function calls and usage from either answer', async () => {
        const responses = oneShotReply(
            await oneShotResponse('A title', [
                { type: 'reasoning', id: 'rs', summary: [] },
                { type: 'function_call', call_id: 'c', name: 'propose', arguments: '{"a":1}' },
            ]).json(),
            'responses',
        );
        expect(responses).toEqual({
            text: 'A title',
            toolCalls: [{ name: 'propose', arguments: '{"a":1}' }],
            usage: { inputTokens: 120, outputTokens: 40, cost: undefined },
        });
        const chatReply = oneShotReply(
            {
                choices: [
                    {
                        message: {
                            content: 'A title',
                            tool_calls: [{ function: { name: 'propose', arguments: '{}' } }],
                        },
                    },
                ],
                usage: { prompt_tokens: 3, completion_tokens: 2, cost: 0.01 },
            },
            'chat',
        );
        expect(chatReply).toEqual({
            text: 'A title',
            toolCalls: [{ name: 'propose', arguments: '{}' }],
            usage: { inputTokens: 3, outputTokens: 2, cost: 0.01 },
        });
        expect(oneShotReply({ output: [] }, 'responses').text).toBeUndefined();
    });

    it.each(['responses', 'chat'] as const)('suggests a chat name on %s', async (wireApi) => {
        const fetchImpl = vi.fn(async () =>
            wireApi === 'chat'
                ? new Response(JSON.stringify({ choices: [{ message: { content: '"Trip planning"' } }] }))
                : oneShotResponse('"Trip planning"'),
        );
        const name = await suggestChatName(
            [{ id: 'u', role: 'user', content: 'Plan a trip' }],
            { baseUrl: 'https://model.example.test/v1', model: 'm', wireApi },
            fetchImpl as unknown as typeof fetch,
        );
        expect(name).toBe('Trip planning');
        expect(String((fetchImpl.mock.calls[0] as unknown[])[0])).toMatch(
            wireApi === 'chat' ? /\/chat\/completions$/ : /\/responses$/,
        );
    });

    it.each(['responses', 'chat'] as const)('classifies on %s, its tokens counted', async (wireApi) => {
        const fetchImpl = vi.fn(async () =>
            wireApi === 'chat'
                ? new Response(
                      JSON.stringify({
                          choices: [{ message: { content: '{"label":"ok"}' } }],
                          usage: { prompt_tokens: 120, completion_tokens: 40 },
                      }),
                  )
                : oneShotResponse('{"label":"ok"}'),
        );
        const provider = workspaceProvider(
            { baseUrl: 'https://model.example.test/v1', model: 'm', wireApi },
            fetchImpl as unknown as typeof fetch,
        );
        const reply = await provider.complete({ system: 's', user: 'u', maxTokens: 64 } as never);
        expect(reply).toEqual({ text: '{"label":"ok"}', inputTokens: 120, outputTokens: 40, costUsd: null });
    });
});

describe('the setting', () => {
    it('reads OPENAI_WIRE_API: unset, empty or responses is Responses, chat opts out, anything else stops', () => {
        expect(wireApiFromEnv(undefined)).toBeUndefined();
        expect(wireApiFromEnv('')).toBeUndefined();
        expect(wireApiFromEnv(' responses ')).toBeUndefined();
        expect(wireApiFromEnv('chat')).toBe('chat');
        expect(wireApiFromEnv('CHAT')).toBe('chat');
        expect(() => wireApiFromEnv('completions')).toThrow('OPENAI_WIRE_API must be responses or chat');
        expect(modelSettingsFromEnv({ OPENAI_WIRE_API: 'chat' }).wireApi).toBe('chat');
        expect(modelSettingsFromEnv({})).not.toHaveProperty('wireApi');
    });

    function registry(workspace?: WorkspaceStore) {
        const db = workspace ?? new WorkspaceStore(testDatabase());
        if (!workspace) {
            databases.push(db);
        }
        const inference = new InferenceService(db.db, { secret: 'responses-test-secret-0123456789', log: () => {} });
        return Object.assign(inference, { workspace: db });
    }
    const settings = { baseUrl: 'https://model.example.test/v1', model: 'custom-model', apiKey: 'k' };

    it('gives a seeded backend no choice of its own: Responses, or chat when OPENAI_WIRE_API says so', async () => {
        const inference = registry();
        await inference.seed(settings);
        const [backend] = (await inference.operatorState()).backends;
        expect(backend.config).not.toHaveProperty('wireApi');
        expect(backend.wireApi).toBe('responses');
        expect((await inference.shared())?.chatCompletions?.wireApi).toBe('responses');
        // A later start with OPENAI_WIRE_API=chat: it applies to the stored backend.
        const later = registry(inference.workspace);
        later.seedOnFirstUse({ ...settings, wireApi: 'chat' });
        expect((await later.shared())?.chatCompletions?.wireApi).toBe('chat');
        expect((await later.operatorState()).backends[0].wireApi).toBe('chat');
    });

    it('takes a backend’s own choice from Models over the default', async () => {
        const inference = registry();
        inference.seedOnFirstUse({ ...settings, wireApi: 'chat' });
        const created = await inference.createBackend(
            backendInput.parse({
                label: 'OpenAI',
                baseUrl: 'https://api.example.test/v1',
                model: 'gpt-test',
                wireApi: 'responses',
            }),
        );
        expect(created).toMatchObject({ config: { wireApi: 'responses' }, wireApi: 'responses' });
        const updated = await inference.updateBackend(
            created!.id,
            backendInput.parse({
                label: 'OpenAI',
                baseUrl: 'https://api.example.test/v1',
                model: 'gpt-test',
                wireApi: null,
            }),
        );
        expect(updated?.config).not.toHaveProperty('wireApi');
        expect(updated?.wireApi).toBe('chat');
        expect(() =>
            backendInput.parse({ label: 'x', baseUrl: 'https://a.example.test', model: 'm', wireApi: 'soap' }),
        ).toThrow();
    });
});

describe('the Test button', () => {
    const endpoint = { baseUrl: 'https://model.example.test/v1', model: 'custom-model', apiKey: 'k' };
    const models = () => new Response(JSON.stringify({ data: [{ id: 'custom-model' }] }));

    it('probes /responses with a tiny request on Responses', async () => {
        const fetchImpl = vi.fn(async (url: string) => (url.endsWith('/models') ? models() : oneShotResponse('OK')));
        const result = await probeBackend(endpoint, fetchImpl as unknown as typeof fetch);
        expect(result).toEqual({ ok: true, detail: 'Reachable; custom-model is listed. The Responses API answers.' });
        const [url, init] = fetchImpl.mock.calls[1] as unknown as [string, RequestInit];
        expect(url).toBe('https://model.example.test/v1/responses');
        expect(JSON.parse(String(init.body))).toEqual({
            model: 'custom-model',
            input: 'Reply with OK.',
            max_output_tokens: 16,
            store: false,
        });
    });

    it.each([404, 405, 501])('says the provider lacks the Responses API on HTTP %s', async (status) => {
        const fetchImpl = vi.fn(async (url: string) =>
            url.endsWith('/models') ? models() : new Response('', { status }),
        );
        expect(await probeBackend(endpoint, fetchImpl as unknown as typeof fetch)).toEqual({
            ok: false,
            detail: NO_RESPONSES_API,
        });
        expect(NO_RESPONSES_API).toBe("This provider doesn't support the Responses API; set API to Chat completions.");
    });

    it('only lists models on Chat completions', async () => {
        const fetchImpl = vi.fn(async () => models());
        expect(await probeBackend({ ...endpoint, wireApi: 'chat' }, fetchImpl as unknown as typeof fetch)).toEqual({
            ok: true,
            detail: 'Reachable; custom-model is listed.',
        });
        expect(fetchImpl).toHaveBeenCalledTimes(1);
    });
});
