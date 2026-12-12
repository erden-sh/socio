import { describe, expect, it } from 'vitest';

import {
    acknowledgeResult,
    acknowledgeSession,
    answerQuestion,
    BrokerError,
    BrokerUnreachableError,
    type BrokerConnection,
    decideApproval,
    loadApprovalDetail,
    loadWaiting,
    readWaiting,
    type WaitingApproval,
    type WaitingQuestion,
    type WaitingResult,
} from '../../src/net/factory/waiting';
import type { FetchFunction } from '../../src/net/fetch-function';

const base = {
    task: 't-4',
    goal: 'Fix the build',
    account: 'Work',
    label: 'Main',
    chat: true,
    text: 'Run tests',
    more: false,
    at: 5,
};
const approval = { ...base, type: 'approval', id: 9, expires_in: 120 };
const question = { ...base, type: 'question', question: 'q-1' };
const result = { ...base, type: 'result', state: 'done', rev: 3 };

const connection = (answer: (url: string, init: Parameters<FetchFunction>[1]) => Response) => {
    const calls: { url: string; init: Parameters<FetchFunction>[1] }[] = [];
    const conn: BrokerConnection = {
        origin: 'https://factory.example',
        headers: () => ({ cookie: 'k=v' }),
        fetch: (url, init) => {
            calls.push({ url, init });
            return Promise.resolve(answer(url, init));
        },
    };
    return { conn, calls };
};
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });

describe('the waiting list', () => {
    it('reads all three kinds of item', () => {
        const list = readWaiting({ items: [approval, question, result], now: 10 });
        expect(list.items.map((item) => item.type)).toEqual(['approval', 'question', 'result']);
        expect((list.items[0] as WaitingApproval).expiresIn).toBe(120);
        expect(list.now).toBe(10);
    });

    it('leaves out and counts an item it cannot read, and reads the rest (one item never empties the list)', () => {
        const read = readWaiting({
            items: [{ ...base, type: 'poll' }, { ...result, state: 'running' }, { ...approval, id: '9' }, result],
            now: 1,
        });
        expect(read.items).toHaveLength(1);
        expect(read.unreadable).toBe(3);
        expect(() => readWaiting({ now: 1 })).toThrow(TypeError);
    });

    it('reads a waiting interactive session as the broker sends it: no task, its name in goal (TestFlight 4743)', () => {
        // broker.mjs: { type: 'session', session, state, rev, at, goal: name, account, label, chat: false, text, more }.
        // Build 4743's Waiting failed whole on this item: "The broker's task isn't text."
        const session = {
            type: 'session',
            session: 'b1e2c3d4-0000-4000-8000-000000000001',
            state: 'needs-you',
            rev: 1_765_400_000_000,
            at: 1_765_400_000_000,
            goal: 'factory-app',
            account: 'Claude main',
            label: 'Ada · Web',
            chat: false,
            text: 'Merge now, or wait for the build?',
            more: false,
        };
        const read = readWaiting({ items: [session, question], now: 1 });
        expect(read.unreadable).toBe(0);
        expect(read.items).toEqual([expect.objectContaining({ type: 'question' })]);
        expect(read.sessions).toEqual([
            {
                type: 'session',
                session: session.session,
                name: 'factory-app',
                state: 'needs-you',
                rev: session.rev,
                account: 'Claude main',
                label: 'Ada · Web',
                text: 'Merge now, or wait for the build?',
                more: false,
                at: session.at,
            },
        ]);
    });

    it('loads with the connection headers and no Origin on a GET', async () => {
        const { conn, calls } = connection(() => json({ items: [], now: 1 }));
        await expect(loadWaiting(conn)).resolves.toEqual({ items: [], sessions: [], unreadable: 0, now: 1 });
        expect(calls[0]?.url).toBe('https://factory.example/api/waiting');
        expect(calls[0]?.init.headers).toMatchObject({ cookie: 'k=v' });
        expect(calls[0]?.init.headers).not.toHaveProperty('origin');
        expect(calls[0]?.init.headers).toMatchObject({ 'x-factory-client': 'factory-mobile/1' });
    });
});

describe('the answers', () => {
    it('posts each with the broker origin and the right body', async () => {
        const { conn, calls } = connection(() => json({ ok: true }));
        await answerQuestion(conn, readWaiting({ items: [question], now: 1 }).items[0] as WaitingQuestion, 'Yes');
        await decideApproval(conn, readWaiting({ items: [approval], now: 1 }).items[0] as WaitingApproval, 'deny');
        await acknowledgeResult(conn, readWaiting({ items: [result], now: 1 }).items[0] as WaitingResult);
        await acknowledgeSession(conn, { session: 's-7', rev: 1_765_400_000_000 });
        expect(calls.map((call) => [call.url.slice('https://factory.example'.length), call.init.body])).toEqual([
            ['/api/answer', JSON.stringify({ task: 't-4', question: 'q-1', text: 'Yes' })],
            ['/api/approve', JSON.stringify({ id: 9, decision: 'deny' })],
            ['/api/ack', JSON.stringify({ task: 't-4', rev: 3 })],
            ['/api/session-ack', JSON.stringify({ session: 's-7', rev: 1_765_400_000_000 })],
        ]);
        for (const call of calls) {
            expect(call.init.method).toBe('POST');
            expect(call.init.headers).toMatchObject({
                origin: 'https://factory.example',
                'content-type': 'application/json',
                'x-factory-client': 'factory-mobile/1',
            });
        }
    });

    it("fails with the broker's own message", async () => {
        const { conn } = connection(() => json({ error: 'no pending approval 9' }, 400));
        const item = readWaiting({ items: [approval], now: 1 }).items[0] as WaitingApproval;
        const failure = await decideApproval(conn, item, 'allow').catch((error: unknown) => error);
        expect(failure).toBeInstanceOf(BrokerError);
        expect(failure).toMatchObject({ status: 400, message: 'no pending approval 9' });
    });

    it('refuses a success that is not the broker’s JSON, so a draft is not cleared for nothing', async () => {
        const html = () => new Response('<html>login</html>', { status: 200 });
        const { conn } = connection(html);
        const q = readWaiting({ items: [question], now: 1 }).items[0] as WaitingQuestion;
        const a = readWaiting({ items: [approval], now: 1 }).items[0] as WaitingApproval;
        const r = readWaiting({ items: [result], now: 1 }).items[0] as WaitingResult;
        await expect(answerQuestion(conn, q, 'Yes')).rejects.toBeInstanceOf(BrokerError);
        await expect(decideApproval(conn, a, 'allow')).rejects.toBeInstanceOf(BrokerError);
        await expect(acknowledgeResult(conn, r)).rejects.toBeInstanceOf(BrokerError);
        await expect(loadWaiting(conn)).rejects.toBeInstanceOf(BrokerError);
        const empty = connection(() => new Response('', { status: 200 }));
        await expect(answerQuestion(empty.conn, q, 'Yes')).rejects.toBeInstanceOf(BrokerError);
    });

    it('tells no answer at all apart from a refusal, so only that reads as offline (board X2)', async () => {
        const offline: BrokerConnection = {
            origin: 'https://factory.example',
            headers: () => ({}),
            fetch: () => Promise.reject(new TypeError('Network request failed')),
        };
        await expect(loadWaiting(offline)).rejects.toBeInstanceOf(BrokerUnreachableError);
        const refused = connection(() => json({ error: 'broker error' }, 500));
        const failure = await loadWaiting(refused.conn).catch((error: unknown) => error);
        expect(failure).toBeInstanceOf(BrokerError);
        expect(failure).not.toBeInstanceOf(BrokerUnreachableError);
        // A read the screen canceled stays a cancel.
        const controller = new AbortController();
        controller.abort();
        const abort = new DOMException('Aborted', 'AbortError');
        const canceled: BrokerConnection = { ...offline, fetch: () => Promise.reject(abort) };
        await expect(loadWaiting(canceled, controller.signal)).rejects.toBe(abort);
    });

    it('says the status when the answer is not the broker’s JSON (an Access page, say)', async () => {
        const { conn } = connection(() => new Response('<html>login</html>', { status: 403 }));
        await expect(loadWaiting(conn)).rejects.toMatchObject({ status: 403, message: 'The broker answered 403.' });
    });
});

describe('an approval’s whole request', () => {
    it('is read with its folder, and refused when it is not the broker’s', async () => {
        const detail = {
            id: 9,
            task: 't-4',
            tool: 'Bash',
            cwd: '/work/app',
            input: '{\n  "command": "rm -rf ./build"\n}',
        };
        const { conn, calls } = connection(() => json(detail));
        await expect(loadApprovalDetail(conn, 9)).resolves.toEqual(detail);
        expect(calls[0]?.url).toBe('https://factory.example/api/approval?id=9');
        const bad = connection(() => json({ id: 9, task: 't-4', tool: 'Bash', input: '{}' }));
        await expect(loadApprovalDetail(bad.conn, 9)).rejects.toThrow(TypeError);
    });
});
