import { describe, expect, it } from 'vitest';

import {
    acknowledgeResult,
    answerQuestion,
    BrokerError,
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

    it('refuses a kind it does not know and a malformed item', () => {
        expect(() => readWaiting({ items: [{ ...base, type: 'poll' }], now: 1 })).toThrow(TypeError);
        expect(() => readWaiting({ items: [{ ...result, state: 'running' }], now: 1 })).toThrow(TypeError);
        expect(() => readWaiting({ items: [{ ...approval, id: '9' }], now: 1 })).toThrow(TypeError);
        expect(() => readWaiting({ now: 1 })).toThrow(TypeError);
    });

    it('loads with the connection headers and no Origin on a GET', async () => {
        const { conn, calls } = connection(() => json({ items: [], now: 1 }));
        await expect(loadWaiting(conn)).resolves.toEqual({ items: [], now: 1 });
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
        expect(calls.map((call) => [call.url.slice('https://factory.example'.length), call.init.body])).toEqual([
            ['/api/answer', JSON.stringify({ task: 't-4', question: 'q-1', text: 'Yes' })],
            ['/api/approve', JSON.stringify({ id: 9, decision: 'deny' })],
            ['/api/ack', JSON.stringify({ task: 't-4', rev: 3 })],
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
