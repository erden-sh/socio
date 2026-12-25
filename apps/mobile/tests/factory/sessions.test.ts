import { describe, expect, it } from 'vitest';

import { loadSessions, loadSessionText, readSessions } from '../../src/net/factory/sessions';
import type { BrokerConnection } from '../../src/net/factory/waiting';

const session = {
    id: 'a1b2c3d4-0000',
    name: 'Socio Factory',
    label: 'Main',
    account: 'Work',
    state: 'needs-you',
    since: 100,
    text: 'Done. Shall I merge?',
    more: false,
    reply: true,
};

const connection = (body: unknown, status = 200) => {
    const urls: string[] = [];
    const conn: BrokerConnection = {
        origin: 'https://factory.example',
        headers: () => ({}),
        fetch: (url) => {
            urls.push(url);
            return Promise.resolve(new Response(JSON.stringify(body), { status }));
        },
    };
    return { conn, urls };
};

describe('the sessions list', () => {
    it('reads the broker answer', () => {
        expect(readSessions({ sessions: [session], now: 200 })).toEqual({
            sessions: [
                {
                    id: 'a1b2c3d4-0000',
                    name: 'Socio Factory',
                    label: 'Main',
                    account: 'Work',
                    state: 'needs-you',
                    since: 100,
                    text: 'Done. Shall I merge?',
                    more: false,
                    reply: true,
                    undelivered: [],
                },
            ],
            now: 200,
        });
    });

    it('takes a missing account as null and a state it does not know as unknown', () => {
        const [read] = readSessions({
            sessions: [{ ...session, account: null, state: 'thinking', since: null }],
            now: 1,
        }).sessions;
        expect(read?.account).toBeNull();
        expect(read?.state).toBe('unknown');
        expect(read?.since).toBeNull();
    });

    it('refuses an answer that is not the broker list', () => {
        expect(() => readSessions({ sessions: 'no', now: 1 })).toThrow(TypeError);
        expect(() => readSessions({ sessions: [], now: 'later' })).toThrow(TypeError);
        expect(() => readSessions({ sessions: [{ ...session, id: 7 }], now: 1 })).toThrow(TypeError);
    });

    it('reads /api/sessions, and one session whole by its id', async () => {
        const list = connection({ sessions: [session], now: 5 });
        expect((await loadSessions(list.conn)).sessions).toHaveLength(1);
        expect(list.urls).toEqual(['https://factory.example/api/sessions']);
        const one = connection({ text: 'the whole message' });
        expect(await loadSessionText(one.conn, { id: 'a b' })).toBe('the whole message');
        expect(one.urls).toEqual(['https://factory.example/api/session?id=a%20b']);
    });
});
