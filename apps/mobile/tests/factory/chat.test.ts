import { describe, expect, it } from 'vitest';

import { mergeItems, toolLine, turnEndLine } from '../../src/factory/chat-view';
import { type ChatItem, loadChat, readChat, sendMessage } from '../../src/net/factory/chat';
import type { BrokerConnection } from '../../src/net/factory/waiting';

const page = (over: Record<string, unknown> = {}) => ({
    task: 't-1',
    state: 'running',
    goal: 'Fix it',
    items: [
        { id: 1, ts: 1, kind: 'user', text: 'Hi' },
        { id: 2, ts: 2, kind: 'assistant', text: 'Hello' },
        { id: 3, ts: 3, kind: 'tool', name: 'Bash', input: 'ls' },
        { id: 4, ts: 4, kind: 'turn-end', ok: false },
        { id: 5, ts: 5, kind: 'note', text: 'Bash: allow (phone)' },
    ],
    approvals: [{ id: 9, text: 'Bash {}', more: false, waited: 60, notices: 1, escalated: false }],
    questions: [{ id: 'q-1', text: 'Which one?' }],
    last: 5,
    more: false,
    ...over,
});

const connection = (answers: unknown[]) => {
    const calls: { url: string; body: unknown }[] = [];
    const conn: BrokerConnection = {
        origin: 'https://factory.example',
        headers: () => ({}),
        fetch: (url, init) => {
            calls.push({ url, body: init.body });
            return Promise.resolve(new Response(JSON.stringify(answers[calls.length - 1] ?? { ok: true })));
        },
    };
    return { conn, calls };
};

describe('the chat', () => {
    it('reads every kind of item, the approvals and the questions', () => {
        const read = readChat(page());
        expect(read.items.map((item) => item.kind)).toEqual(['user', 'assistant', 'tool', 'turn-end', 'note']);
        expect(read.approvals[0]).toEqual({ id: 9, text: 'Bash {}', more: false, waited: 60, notices: 1 });
        // A broker before factory-136 sends no choices: none.
        expect(read.questions).toEqual([{ id: 'q-1', text: 'Which one?', choices: [] }]);
        const offered = readChat(
            page({
                questions: [
                    {
                        id: 'q-1',
                        text: 'Which one?',
                        choices: [
                            { label: 'A', text: 'Take A.' },
                            { label: '', text: 'No label' },
                            { label: 'B', text: 'Take B.' },
                        ],
                    },
                ],
            }),
        );
        expect(offered.questions[0]?.choices).toEqual([
            { label: 'A', text: 'Take A.' },
            { label: 'B', text: 'Take B.' },
        ]);
        expect(() => readChat(page({ items: [{ id: 1, ts: 1, kind: 'poll' }] }))).toThrow(TypeError);
        expect(() => readChat(page({ last: 'x' }))).toThrow(TypeError);
    });

    it('reads pages until the broker says there are no more', async () => {
        const first = page({ more: true, last: 5 });
        const second = page({ items: [{ id: 6, ts: 6, kind: 'assistant', text: 'More' }], last: 6 });
        const { conn, calls } = connection([first, second]);
        const chat = await loadChat(conn, 't-1');
        expect(chat.items.map((item) => item.id)).toEqual([1, 2, 3, 4, 5, 6]);
        expect(calls.map((call) => call.url.slice('https://factory.example'.length))).toEqual([
            '/api/chat?task=t-1&after=0',
            '/api/chat?task=t-1&after=5',
        ]);
    });

    it('sends a message to the task', async () => {
        const { conn, calls } = connection([{ ok: true }]);
        await sendMessage(conn, 't-1', 'Also do X');
        expect(calls[0]?.body).toBe(JSON.stringify({ to: 't-1', text: 'Also do X' }));
    });

    it('words tool cards and turn ends, and merges only new items', () => {
        const { items } = readChat(page());
        const tool = items[2] as Extract<ChatItem, { kind: 'tool' }>;
        expect(toolLine(tool)).toBe('Bash: ls');
        expect(toolLine({ ...tool, input: '' })).toBe('Bash');
        expect(turnEndLine(items[3] as Extract<ChatItem, { kind: 'turn-end' }>)).toBe('Turn failed');
        expect(mergeItems(items.slice(0, 3), items).map((item) => item.id)).toEqual([1, 2, 3, 4, 5]);
    });
});
