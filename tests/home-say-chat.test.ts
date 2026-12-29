import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, expect, it, vi } from 'vitest';

import type { AskLookup, AskOpened } from '@socio/shared/ask';
import { defaultHomeLayout } from '@socio/shared/home/layout';
import type { User } from '@socio/shared/types';

import { MockAuthProvider } from '../src/server/auth/mock.js';

import { Runner } from './helpers/runners.js';
import { makeTestRuntime } from './helpers/test-runtime.js';

// Home's box that changes Home (socio-196): one conversation per person and
// socio, the "Ask a socio" panel's, so that a follow-up is understood.

const USERS: User[] = [{ id: 'alice', name: 'Alice', role: 'member' }];
const KEY = 'home-say-test-signing-value-0123456789';
const cleanup: Array<() => unknown> = [];
afterEach(async () => {
    for (const fn of cleanup.splice(0).reverse()) {
        await fn();
    }
    vi.restoreAllMocks();
});

/** A model that answers each turn with `answers` in order, and keeps what it was sent. */
function scripted(answers: string[]) {
    const sent: string[] = [];
    const realFetch = globalThis.fetch.bind(globalThis);
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        if (!String(input).startsWith('https://model.invalid/')) {
            return realFetch(input, init);
        }
        const body = String(init?.body);
        if (body.includes('Write a short title')) {
            return Response.json({ choices: [{ message: { content: 'Title' } }] });
        }
        sent.push(body);
        const chunk = (delta: object, finish: string | null) =>
            `data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', created: 1, model: 'm', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
        const said = chunk({ role: 'assistant', content: answers.shift() ?? 'Done.' }, null);
        return new Response(`${said}${chunk({}, 'stop')}data: [DONE]\n\n`, {
            headers: { 'Content-Type': 'text/event-stream' },
        });
    });
    return sent;
}

it('gives a follow-up the turns before it, in one conversation until a new one is started', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const sent = scripted(['Which one: approvals or invitations?', 'Approvals it is.']);
    const dir = mkdtempSync(join(tmpdir(), 'cb-home-say-'));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    let scheduler!: Runner;
    const { workspace, app, dispose } = await makeTestRuntime({
        config: {
            baseUrl: 'https://model.invalid/v1',
            apiKey: 'unused',
            model: 'qwen-test',
            sessionSecret: KEY,
            data: { userDataDir: dir },
        },
        beforeApp: ({ workspace }) => {
            for (const user of USERS) {
                workspace.recordUser(user);
            }
        },
        app: {
            runner: (store) => (scheduler = new Runner(store, { mode: 'live', baseUrl: '' })),
            config: { mode: 'live', baseUrl: '' },
            auth: { provider: new MockAuthProvider(USERS, KEY), secureCookies: false },
        },
    });
    cleanup.push(dispose, () => scheduler.stop());
    const login = await app.request('/api/auth/mock/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId: 'alice' }),
    });
    const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
    const call = (path: string, body?: unknown) =>
        app.request(`/api${path}`, {
            method: body ? 'POST' : 'GET',
            headers: { cookie, 'Content-Type': 'application/json' },
            ...(body ? { body: JSON.stringify(body) } : {}),
        });
    const dot = workspace.dots()[0]!;
    const open = async (fresh?: boolean) =>
        ((await (await call('/ask/conversation', { kind: 'home', id: '', dotId: dot.id, fresh })).json()) as AskOpened)
            .conversation;
    let turns = 0;
    /** As the box sends it: the new message alone. */
    const say = async (threadId: string, content: string) => {
        turns += 1;
        const response = await call(`/copilotkit/agent/${dot.id}/run`, {
            threadId,
            runId: `run-${turns}`,
            messages: [{ id: `user-${turns}`, role: 'user', content }],
            state: {},
            tools: [],
            context: [],
            forwardedProps: {},
        });
        expect(response.status).toBe(200);
        await response.text();
    };

    const thread = await open();
    expect(thread).toMatchObject({ title: 'Home', ownerId: 'alice', dotId: dot.id });
    await say(thread.id, 'Put the waiting one on top');
    // Another visit, or another device: the same conversation.
    expect((await open()).id).toBe(thread.id);
    await say(thread.id, 'no, the other one');
    const second = sent.at(-1)!;
    for (const earlier of ['Put the waiting one on top', 'Which one: approvals or invitations?']) {
        expect(second).toContain(earlier);
    }
    expect(second).toContain('were only proposals');
    expect(second).toContain('top to bottom: ask, shortcuts, waiting');
    // Only Home starts over: another item's conversation is never replaced.
    expect((await call('/ask/conversation', { kind: 'general', id: '', dotId: dot.id, fresh: true })).status).toBe(400);
    // On the canvas, the order told is where things are.
    const saved = defaultHomeLayout();
    workspace.saveHomeLayout('alice', 0, {
        ...saved,
        mode: 'canvas',
        canvas: [
            { id: 'ask', x: 0, y: 400, w: 400, h: 100 },
            { id: 'waiting', x: 0, y: 0, w: 400, h: 200 },
        ],
    });
    await say(thread.id, 'and now?');
    expect(sent.at(-1)).toContain('left to right: waiting, ask; not placed by hand: shortcuts');

    const fresh = await open(true);
    expect(fresh.id).not.toBe(thread.id);
    const found = (await (await call(`/ask/conversation?kind=home&id=&dotId=${dot.id}`)).json()) as AskLookup;
    expect(found.conversation?.id).toBe(fresh.id);
    await say(fresh.id, 'start over');
    expect(sent.at(-1)).not.toContain('Put the waiting one on top');
});
