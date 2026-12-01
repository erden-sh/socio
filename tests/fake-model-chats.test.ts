import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';

import type { RunAgentInput } from '@ag-ui/core';
import { chat } from '@tanstack/ai';
import { lastValueFrom, toArray } from 'rxjs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { oneShotReply, postOneShot } from '@socio/foundation/inference/one-shot';
import type { WireApi } from '@socio/shared/inference';
import { parsePageReviewArgs } from '@socio/shared/pages/page-review';

import { spacePages } from '../src/server/composition/pages.js';
import { openAICompatibleModel, probeBackend } from '../src/server/inference/openai-compatible.js';
import { WorkspacePageTools } from '../src/server/pages/page-tools.js';
import { SpacePages } from '../src/server/spaces/contract.js';
import { spacesModule } from '../src/server/spaces/spaces-module.js';

import {
    SMOKE_20K_INTERVAL_MS,
    SMOKE_20K_SLICE,
    SMOKE_SLOW_INTERVAL_MS,
    smoke20kAnswer,
    SMOKE_PAGE_LINK_LABEL,
    smoke20kParts,
    smokePageLinkAnswer,
    smokePageLinkPage,
    smokeReviewAnswer,
    smokeReviewDraft,
    smokeSlowParts,
} from './fixtures/fake-model-chats.js';
import { DotAgent } from './helpers/dot-agent.js';
import { testModuleServices } from './helpers/module-services.js';
import { Store, WorkspaceStore } from './helpers/stores.js';
import { testDatabase } from './helpers/test-database.js';

// The fake model's chat scripts for the native app: the scripts
// themselves, then the served streams, on a fake model started from source
// and read by the server's own adapters, on each wire API: the Responses
// API (the default, which the mobile e2e servers use) and Chat Completions.

const fences = (markdown: string) => markdown.split('\n').filter((line) => line.startsWith('```')).length;

describe('the chat scripts', () => {
    it('smoke review asks for a draft the review tool accepts', () => {
        expect(parsePageReviewArgs(smokeReviewDraft).success).toBe(true);
    });

    it('smoke review answers each kind of result', () => {
        expect(
            smokeReviewAnswer(JSON.stringify({ approved: true, pageId: 'p', spaceId: 's', url: '/spaces/s/p' })),
        ).toBe('Saved the review as [Smoke review](/spaces/s/p).');
        expect(smokeReviewAnswer(JSON.stringify({ approved: false, message: 'declined' }))).toBe(
            'Not saved: you declined the draft.',
        );
        // Synthetic only: the real server orders a skipped result before the next user message, which the fake model never reads.
        expect(smokeReviewAnswer(JSON.stringify({ skipped: true }))).toMatch(/closed without an answer/);
        expect(smokeReviewAnswer('not json')).toBe('Not saved: you declined the draft.');
    });

    it('smoke page link answers with a link to the page it made, and nothing else', () => {
        const page = { id: 'p1', spaceId: 's1', title: 'Smoke page link', url: '/spaces/s1/pages/p1' };
        expect(smokePageLinkAnswer(JSON.stringify(page))).toBe(`[${SMOKE_PAGE_LINK_LABEL}](/spaces/s1/pages/p1)`);
        expect(smokePageLinkAnswer(JSON.stringify({ error: 'no' }))).toBe('No page was made.');
        expect(smokePageLinkAnswer('not json')).toBe('No page was made.');
    });

    it('smoke 20k has tables, lists, closed fences and an unclosed one, in fixed slices', () => {
        const answer = smoke20kAnswer();
        expect(answer.length).toBeGreaterThanOrEqual(20_000);
        expect(answer.length).toBeLessThan(22_000);
        expect(answer).toMatch(/^\| --- \| ---: \|/m);
        expect(answer).toMatch(/^ {2}- a nested point/m);
        expect(answer).toMatch(/^1\. Step one/m);
        // Closed fences in pairs, and one left open at the end.
        expect(fences(answer) % 2).toBe(1);
        expect(fences(answer)).toBeGreaterThan(10);
        expect(answer.slice(answer.lastIndexOf('```'))).toMatch(/^```sql\n[^`]+$/);
        const parts = smoke20kParts();
        expect(parts.join('')).toBe(answer);
        expect(parts.slice(0, -1).every((part) => part.length === SMOKE_20K_SLICE)).toBe(true);
        expect(parts.length * SMOKE_20K_INTERVAL_MS).toBeLessThan(6_000);
        // Some slices end inside a fence, as a stream cut mid-block does.
        expect(parts.some((_, index) => fences(parts.slice(0, index + 1).join('')) % 2 === 1)).toBe(true);
    });

    it('smoke slow-stream sends a line a second for 60 s', () => {
        const parts = smokeSlowParts();
        expect(parts).toHaveLength(60);
        expect(parts.length * SMOKE_SLOW_INTERVAL_MS).toBe(60_000);
        expect(parts[0]).toBe('Second 1. ');
        expect(parts[9]).toBe('Second 10.\n\n');
        expect(parts.at(-1)).toBe('Second 60. Done streaming slowly.');
    });
});

let model: ChildProcess;
let base = '';

beforeAll(async () => {
    const probe = createServer().listen(0, '127.0.0.1');
    await once(probe, 'listening');
    const port = (probe.address() as { port: number }).port;
    await new Promise((resolve) => probe.close(resolve));
    model = spawn(process.execPath, ['--import', 'tsx', 'tests/fixtures/serve-fake-model.ts', String(port)], {
        stdio: ['ignore', 'pipe', 'inherit'],
    });
    await once(model.stdout!, 'data');
    base = `http://127.0.0.1:${port}/v1`;
}, 30_000);

afterAll(() => {
    model?.kill();
});

type Chunk = {
    type: string;
    delta?: string;
    toolCallId?: string;
    toolCallName?: string;
    input?: unknown;
    metadata?: { tanstack?: { finishReason?: string } };
};

/** The tools the scripts call, as a turn offers them (no `execute`: the round ends at the call). */
const tools = ['review_space_page', 'create_space_page', 'list_authorized_spaces'].map((name) => ({
    name,
    description: name,
    inputSchema: { type: 'object' },
}));

describe.each(['responses', 'chat'] as const)('the served streams, on %s', (wireApi: WireApi) => {
    /** A round through the backend's adapter and `chat()`, as a turn runs one: its chunks, each with its arrival time. */
    async function round(messages: unknown[], limit = Infinity) {
        const adapter = openAICompatibleModel({
            source: { type: 'shared', backendId: 'fake' },
            label: 'Fake',
            baseUrl: base,
            model: 'fake-model',
            apiKey: 'unused',
            capabilities: { acceptsImages: false },
            wireApi,
        }).adapter({ maxRetries: 0 });
        const abortController = new AbortController();
        const started = Date.now();
        const chunks: Array<Chunk & { at: number }> = [];
        try {
            for await (const chunk of chat({
                adapter,
                messages,
                tools,
                threadId: 'thread',
                abortController,
                debug: false,
            } as never) as AsyncIterable<Chunk>) {
                chunks.push({ ...chunk, at: Date.now() - started });
                if (chunks.filter((entry) => entry.type === 'TEXT_MESSAGE_CONTENT').length >= limit) {
                    break;
                }
            }
        } finally {
            abortController.abort();
        }
        const of = (type: string) => chunks.filter((chunk) => chunk.type === type);
        return {
            chunks,
            content: of('TEXT_MESSAGE_CONTENT'),
            text: of('TEXT_MESSAGE_CONTENT')
                .map((chunk) => chunk.delta)
                .join(''),
            // Each call's end, named by its start.
            calls: of('TOOL_CALL_END').map((end) => ({
                ...end,
                toolCallName: of('TOOL_CALL_START').find((start) => start.toolCallId === end.toolCallId)?.toolCallName,
            })),
            finish: of('RUN_FINISHED').at(-1)?.metadata?.tanstack?.finishReason,
        };
    }

    /** The conversation after a call and its result, as the next round sends it. */
    const answered = (prompt: string, call: Chunk, result: unknown) => [
        { role: 'user', content: prompt },
        {
            role: 'assistant',
            content: null,
            toolCalls: [
                {
                    id: call.toolCallId,
                    type: 'function',
                    function: { name: call.toolCallName, arguments: JSON.stringify(call.input) },
                },
            ],
        },
        { role: 'tool', toolCallId: call.toolCallId, content: JSON.stringify(result) },
    ];

    it('smoke review calls review_space_page, then answers its result', async () => {
        const first = await round([{ role: 'user', content: 'smoke review please' }]);
        expect(first.calls).toHaveLength(1);
        const call = first.calls[0]!;
        expect(call.toolCallName).toBe('review_space_page');
        expect(call.input).toEqual(smokeReviewDraft);
        expect(first.finish).toBe('tool_calls');

        const result = { approved: true, pageId: 'p1', spaceId: 's1', url: '/spaces/s1/p1' };
        const second = await round(answered('smoke review please', call, result));
        expect(second.text).toBe('Saved the review as [Smoke review](/spaces/s1/p1).');
        expect(second.finish).toBe('stop');
    });

    it('smoke page link calls create_space_page, then links the page', async () => {
        const first = await round([{ role: 'user', content: 'smoke page link please' }]);
        const call = first.calls[0]!;
        expect(call.toolCallName).toBe('create_space_page');
        expect(call.input).toEqual(smokePageLinkPage);
        expect(first.finish).toBe('tool_calls');

        const page = { id: 'p1', spaceId: 's1', title: 'Smoke page link', url: '/spaces/s1/pages/p1' };
        const second = await round(answered('smoke page link please', call, page));
        expect(second.text).toBe(smokePageLinkAnswer(JSON.stringify(page)));
        expect(second.finish).toBe('stop');
    });

    it('smoke page link makes the page in a Dot turn, and answers with its link', async () => {
        const store = new Store(testDatabase());
        const workspace = new WorkspaceStore(testDatabase());
        try {
            const dot = workspace.dots()[0]!;
            workspace.recordUser({ id: 'owner', name: 'Owner', role: 'member' });
            workspace.bindThread('thread', dot.id, 'Fake model', 'owner');
            const context = {
                services: testModuleServices({ workspace }, [
                    [SpacePages, spacePages(new WorkspacePageTools(workspace))],
                ]),
            } as never;
            const agent = new DotAgent(
                store,
                workspace,
                { apiKey: 'unused', model: 'fake-model', baseUrl: base, wireApi },
                dot.id,
                false,
                undefined,
                {
                    extensions: {
                        tools: (turn) => spacesModule.dotTools!(context, turn),
                        pageContext: (turn) => spacesModule.dotPageContext!(context, turn),
                    },
                },
            );
            const input: RunAgentInput = {
                threadId: 'thread',
                runId: 'run',
                state: {},
                context: [],
                messages: [{ id: 'user', role: 'user', content: 'smoke page link please' }],
                tools: [],
                forwardedProps: {},
            };
            const events = await lastValueFrom(agent.run(input).pipe(toArray()));
            const page = workspace.pages.list(dot.spaceId).find((entry) => entry.title === smokePageLinkPage.title);
            expect(page).toBeDefined();
            const text = events
                .filter((event) => event.type === 'TEXT_MESSAGE_CONTENT' || event.type === 'TEXT_MESSAGE_CHUNK')
                .map((event) => (event as { delta?: string }).delta ?? '')
                .join('');
            expect(text).toContain(`[${SMOKE_PAGE_LINK_LABEL}](`);
            expect(text).toContain(page!.id);
            expect(events.some((event) => event.type === 'RUN_ERROR')).toBe(false);
        } finally {
            store.close();
            workspace.close();
        }
    }, 30_000);

    it('smoke 20k streams its slices in order, at a fixed rate', async () => {
        const { content, text, finish } = await round([{ role: 'user', content: 'smoke 20k' }]);
        expect(text).toBe(smoke20kAnswer());
        expect(content.map((chunk) => chunk.delta)).toEqual(smoke20kParts());
        expect(finish).toBe('stop');
        // Paced, not sent at once: the last slice comes well after the first.
        expect(content.at(-1)!.at - content[0]!.at).toBeGreaterThan(SMOKE_20K_INTERVAL_MS * (content.length / 2));
    }, 30_000);

    it('smoke slow-stream sends a line a second', async () => {
        const { content } = await round([{ role: 'user', content: 'smoke slow-stream' }], 2);
        expect(content.map((chunk) => chunk.delta)).toEqual(smokeSlowParts().slice(0, 2));
        expect(content[1]!.at - content[0]!.at).toBeGreaterThanOrEqual(SMOKE_SLOW_INTERVAL_MS * 0.8);
    }, 30_000);

    it('streams reasoning before a call (smoke trace)', async () => {
        const { chunks, calls, finish } = await round([{ role: 'user', content: 'smoke trace' }]);
        const reasoning = chunks
            .filter((chunk) => chunk.type === 'REASONING_MESSAGE_CONTENT')
            .map((chunk) => chunk.delta)
            .join('');
        expect(reasoning).toBe('Working out the steps. ');
        expect(calls.map((call) => call.toolCallName)).toEqual(['list_authorized_spaces']);
        expect(finish).toBe('tool_calls');
    }, 30_000);

    it('leaves the other scripts as they were', async () => {
        const { content } = await round([{ role: 'user', content: 'smoke stream' }], 1);
        expect(content[0]!.delta).toBe('## A long answer\n\n');
        const plain = await round([{ role: 'user', content: 'Reply with exactly the word: pelican' }]);
        expect(plain.text).toBe('pelican, from the fake model.');
    }, 30_000);

    it('answers one-shot requests (titles) and the backend Test', async () => {
        const endpoint = { baseUrl: base, apiKey: 'unused', wireApi };
        const response = await postOneShot(endpoint, {
            model: 'fake-model',
            messages: [
                { role: 'system', content: 'Name the chat.' },
                { role: 'user', content: 'Reply with exactly the word: heron' },
            ],
        });
        expect(response.ok).toBe(true);
        expect(oneShotReply(await response.json(), wireApi).text).toBe('Smoke heron');
        const probe = await probeBackend({ baseUrl: base, model: 'fake-model', wireApi }, fetch);
        expect(probe.ok).toBe(true);
    });
});
