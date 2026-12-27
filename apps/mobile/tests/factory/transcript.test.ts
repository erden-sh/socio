import { afterEach, describe, expect, it, vi } from 'vitest';

import { READ_TIMEOUT_MS } from '../../src/net/factory/deadline';
import {
    appendItems,
    createTranscriptReader,
    loadTranscriptPage,
    MAX_ROUNDS,
    prependItems,
    readTranscript,
    type TranscriptItem,
} from '../../src/net/factory/transcript';
import type { BrokerConnection } from '../../src/net/factory/waiting';

// The transcript client (GET /api/session/transcript, BROKER.md "A session's transcript"): what it reads
// from the broker's answer, the cursors it sends, and the reader's paging: `more`, `reset`, earlier pages.

const NOW = Date.UTC(2026, 11, 24, 12, 0);

const page = (over: Record<string, unknown> = {}) => ({
    session: 's-1',
    name: 'factory-app',
    state: 'working',
    since: NOW - 60_000,
    items: [],
    next: 'c-1',
    prev: null,
    more: false,
    reset: false,
    now: NOW,
    ...over,
});

const say = (id: string, text: string, kind = 'assistant') => ({ id, ts: 1_800_000_000, kind, text, more: false });

/** A connection answering `answers` in turn (a function answers by URL); records each URL. */
function connection(answers: readonly (unknown | ((url: string) => unknown))[]) {
    const urls: string[] = [];
    const conn: BrokerConnection = {
        origin: 'https://factory.example',
        headers: () => ({}),
        fetch: (url) => {
            urls.push(url);
            const answer = answers[urls.length - 1];
            if (answer instanceof Error) {
                return Promise.reject(answer);
            }
            const body = typeof answer === 'function' ? (answer as (u: string) => unknown)(url) : answer;
            const status = typeof body === 'object' && body !== null && 'error' in body ? 400 : 200;
            return Promise.resolve(new Response(JSON.stringify(body ?? page()), { status }));
        },
    };
    return { conn, urls };
}

afterEach(() => {
    vi.useRealTimers();
});

const texts = (items: readonly TranscriptItem[]) =>
    items.map((item) => ('text' in item ? item.text : item.kind === 'tool' ? item.name : item.kind));

describe("the broker's transcript", () => {
    it('reads every kind, in milliseconds, with the tool ids and the cut flags', () => {
        const read = readTranscript(
            page({
                items: [
                    { id: 'a:0', ts: 1_800_000_000, kind: 'user', text: 'Hi', more: false },
                    { id: 'a:1', ts: 0, kind: 'assistant', text: 'Hello', more: true },
                    {
                        id: 'b:0',
                        ts: 5,
                        kind: 'tool',
                        name: 'Bash',
                        input: '{"command":"ls"}',
                        more: false,
                        tool_use_id: 'tu1',
                    },
                    {
                        id: 'c:0',
                        ts: 6,
                        kind: 'tool-result',
                        tool_use_id: 'tu1',
                        text: 'a\nb',
                        more: true,
                        error: true,
                    },
                    { id: 'd:0', ts: 7, kind: 'note', text: 'Moved to another account' },
                    { id: 'e:0', ts: 8, kind: 'turn-end', ok: true },
                ],
                prev: 'p-1',
            }),
        );
        expect(read.items).toEqual([
            { id: 'a:0', at: 1_800_000_000_000, kind: 'user', text: 'Hi', more: false },
            { id: 'a:1', at: null, kind: 'assistant', text: 'Hello', more: true },
            {
                id: 'b:0',
                at: 5000,
                kind: 'tool',
                name: 'Bash',
                input: '{"command":"ls"}',
                more: false,
                toolUseId: 'tu1',
            },
            { id: 'c:0', at: 6000, kind: 'tool-result', toolUseId: 'tu1', text: 'a\nb', more: true, error: true },
            { id: 'd:0', at: 7000, kind: 'note', text: 'Moved to another account' },
            { id: 'e:0', at: 8000, kind: 'turn-end', ok: true },
        ]);
        expect(read).toMatchObject({ session: 's-1', name: 'factory-app', state: 'working', next: 'c-1', prev: 'p-1' });
        expect(read.unreadable).toBe(0);
    });

    it('leaves out and counts an item it cannot read, never the whole page; an unknown state reads as unknown', () => {
        const read = readTranscript(
            page({
                state: 'dreaming',
                items: [say('a:0', 'Hi'), { id: 'x', ts: 1, kind: 'thinking' }, { kind: 'user' }],
            }),
        );
        expect(texts(read.items)).toEqual(['Hi']);
        expect(read.unreadable).toBe(2);
        expect(read.state).toBe('unknown');
    });

    it('refuses an answer that is not a transcript', () => {
        expect(() => readTranscript({ items: 'no' })).toThrow();
        expect(() => readTranscript(page({ now: 'later' }))).toThrow();
        expect(() => readTranscript(page({ next: null }))).toThrow();
    });

    it('asks for the newest page, or after or before a cursor, with the session id encoded', async () => {
        const { conn, urls } = connection([page(), page(), page()]);
        await loadTranscriptPage(conn, 's 1');
        await loadTranscriptPage(conn, 's-1', { after: 'c-1' });
        await loadTranscriptPage(conn, 's-1', { before: 'p/1' });
        expect(urls).toEqual([
            'https://factory.example/api/session/transcript?id=s%201',
            'https://factory.example/api/session/transcript?id=s-1&after=c-1',
            'https://factory.example/api/session/transcript?id=s-1&before=p%2F1',
        ]);
    });

    it('adds only items it has not shown, by id', () => {
        const a = readTranscript(page({ items: [say('a', '1'), say('b', '2')] })).items;
        const b = readTranscript(page({ items: [say('b', '2'), say('c', '3')] })).items;
        expect(texts(appendItems(a, b))).toEqual(['1', '2', '3']);
        expect(texts(prependItems(b, a))).toEqual(['1', '2', '3']);
        expect(appendItems(a, a)).toBe(a);
    });
});

describe('the transcript reader', () => {
    it('reads the newest page, then only what came after its cursor, asking again at once on more', async () => {
        const { conn, urls } = connection([
            page({ items: [say('a', 'one')], next: 'c-1', prev: 'p-0' }),
            page({ items: [say('b', 'two')], next: 'c-2', more: true }),
            page({ items: [say('c', 'three')], next: 'c-3' }),
        ]);
        const reader = createTranscriptReader(conn, 's-1', () => 42);
        await reader.refresh();
        expect(texts(reader.get().items)).toEqual(['one']);
        expect(reader.get()).toMatchObject({ earlier: true, readAt: 42, problem: null });
        await reader.refresh();
        expect(texts(reader.get().items)).toEqual(['one', 'two', 'three']);
        expect(urls.map((url) => url.split('?')[1])).toEqual(['id=s-1', 'id=s-1&after=c-1', 'id=s-1&after=c-2']);
    });

    it('stops after MAX_ROUNDS pages in one refresh, and goes on from there the next time', async () => {
        const many = Array.from({ length: MAX_ROUNDS + 2 }, (_, n) =>
            page({ items: [say(`i${n}`, String(n))], next: `c-${n}`, more: true }),
        );
        const { conn, urls } = connection(many);
        const reader = createTranscriptReader(conn, 's-1');
        await reader.refresh();
        expect(urls).toHaveLength(MAX_ROUNDS);
        await reader.refresh();
        expect(urls[MAX_ROUNDS]).toContain(`after=c-${MAX_ROUNDS - 1}`);
    });

    it('drops what it shows on reset and reads the newest page again', async () => {
        const { conn, urls } = connection([
            page({ items: [say('a', 'old')], next: 'c-1' }),
            page({ items: [], reset: true, next: 'start' }),
            page({ items: [say('z', 'new')], next: 'c-9' }),
        ]);
        const reader = createTranscriptReader(conn, 's-1');
        await reader.refresh();
        await reader.refresh();
        expect(texts(reader.get().items)).toEqual(['new']);
        expect(urls[2]).toBe('https://factory.example/api/session/transcript?id=s-1');
    });

    it('reads earlier pages in front, past an empty one, and keeps its own next cursor', async () => {
        const { conn, urls } = connection([
            page({ items: [say('c', 'three')], next: 'c-3', prev: 'p-3' }),
            page({ items: [], next: 'x', prev: 'p-2' }),
            page({ items: [say('a', 'one'), say('b', 'two')], next: 'before-next', prev: null }),
            page({ items: [say('d', 'four')], next: 'c-4' }),
        ]);
        const reader = createTranscriptReader(conn, 's-1');
        await reader.refresh();
        await reader.loadEarlier();
        expect(texts(reader.get().items)).toEqual(['one', 'two', 'three']);
        expect(reader.get().earlier).toBe(false);
        await reader.loadEarlier(); // nothing before the start
        await reader.refresh();
        expect(texts(reader.get().items)).toEqual(['one', 'two', 'three', 'four']);
        expect(urls.map((url) => url.split('?')[1])).toEqual([
            'id=s-1',
            'id=s-1&before=p-3',
            'id=s-1&before=p-2',
            'id=s-1&after=c-3',
        ]);
    });

    it('tells no answer from a refusal, and keeps what it shows with when it was read', async () => {
        const { conn } = connection([
            page({ items: [say('a', 'one')] }),
            new TypeError('Network request failed'),
            { error: 'no session s-1' },
        ]);
        let clock = 1;
        const reader = createTranscriptReader(conn, 's-1', () => clock);
        await reader.refresh();
        clock = 2;
        await reader.refresh();
        expect(reader.get().problem).toEqual({
            message: 'The factory could not be reached.',
            unreachable: true,
            temporary: true,
        });
        expect(texts(reader.get().items)).toEqual(['one']);
        expect(reader.get().readAt).toBe(1);
        await reader.refresh();
        expect(reader.get().problem).toEqual({ message: 'no session s-1', unreachable: false, temporary: false });
    });

    it('keeps the pages it read and its cursor together when a later page fails, and reads them again', async () => {
        const { conn, urls } = connection([
            page({ items: [say('a', 'one')], next: 'c-1' }),
            page({ items: [say('b', 'two')], next: 'c-2', more: true }),
            new TypeError('Network request failed'),
            page({ items: [say('b', 'two')], next: 'c-2', more: true }),
            page({ items: [say('c', 'three')], next: 'c-3' }),
        ]);
        const reader = createTranscriptReader(conn, 's-1');
        await reader.refresh();
        await reader.refresh();
        expect(texts(reader.get().items)).toEqual(['one']);
        expect(reader.get().problem?.unreachable).toBe(true);
        await reader.refresh();
        expect(texts(reader.get().items)).toEqual(['one', 'two', 'three']);
        expect(reader.get().problem).toBe(null);
        expect(urls.map((url) => url.split('?')[1])).toEqual([
            'id=s-1',
            'id=s-1&after=c-1',
            'id=s-1&after=c-2',
            'id=s-1&after=c-1',
            'id=s-1&after=c-2',
        ]);
    });

    it('keeps its earlier cursor and unreadable count together when an earlier page fails', async () => {
        const { conn, urls } = connection([
            page({ items: [say('c', 'three')], next: 'c-3', prev: 'p-3' }),
            page({ items: [{ id: 'x', ts: 1, kind: 'mystery' }], prev: 'p-2' }),
            new TypeError('Network request failed'),
            page({ items: [{ id: 'x', ts: 1, kind: 'mystery' }], prev: 'p-2' }),
            page({ items: [say('a', 'one')], prev: null }),
        ]);
        const reader = createTranscriptReader(conn, 's-1');
        await reader.refresh();
        await reader.loadEarlier();
        expect(reader.get()).toMatchObject({ unreadable: 0, earlier: true, loadingEarlier: false });
        expect(texts(reader.get().items)).toEqual(['three']);
        await reader.loadEarlier();
        expect(texts(reader.get().items)).toEqual(['one', 'three']);
        expect(reader.get()).toMatchObject({ unreadable: 1, earlier: false, problem: null });
        expect(urls.map((url) => url.split('?')[1])).toEqual([
            'id=s-1',
            'id=s-1&before=p-3',
            'id=s-1&before=p-2',
            'id=s-1&before=p-3',
            'id=s-1&before=p-2',
        ]);
    });

    it('reads one page at a time: a refresh asked while another waits joins it', async () => {
        let inFlight = 0;
        let most = 0;
        const conn: BrokerConnection = {
            origin: 'https://factory.example',
            headers: () => ({}),
            fetch: async () => {
                inFlight += 1;
                most = Math.max(most, inFlight);
                await new Promise((resolve) => setTimeout(resolve, 5));
                inFlight -= 1;
                return new Response(JSON.stringify(page()));
            },
        };
        const reader = createTranscriptReader(conn, 's-1');
        const first = reader.refresh();
        const second = reader.refresh();
        const third = reader.refresh();
        expect(third).toBe(second);
        await Promise.all([first, second, third]);
        expect(most).toBe(1);
    });

    // Sol r1 on #524: a Retry asks again for the read that failed, the earlier page included.
    it('retries the earlier page when that was the read that failed', async () => {
        const { conn, urls } = connection([
            page({ items: [say('c', 'three')], next: 'c-3', prev: 'p-3' }),
            page(), // never read: the second request answers 503 below
            page({ items: [say('a', 'one')], prev: null }),
        ]);
        const failing = conn.fetch;
        let calls = 0;
        const conn503: BrokerConnection = {
            ...conn,
            fetch: (url, init) => {
                calls += 1;
                return calls === 2
                    ? (urls.push(url), Promise.resolve(new Response('{"error":"busy"}', { status: 503 })))
                    : failing(url, init);
            },
        };
        const reader = createTranscriptReader(conn503, 's-1');
        await reader.refresh();
        await reader.loadEarlier();
        expect(reader.get().problem).toMatchObject({ temporary: true });
        await reader.retry();
        expect(urls.map((url) => url.split('?')[1])).toEqual(['id=s-1', 'id=s-1&before=p-3', 'id=s-1&before=p-3']);
        expect(texts(reader.get().items)).toEqual(['one', 'three']);
        expect(reader.get().problem).toBeNull();
    });

    it('gives up a page that never answers after READ_TIMEOUT_MS, as temporary, and reads again after', async () => {
        vi.useFakeTimers();
        let hang = true;
        const conn: BrokerConnection = {
            origin: 'https://factory.example',
            headers: () => ({}),
            fetch: () =>
                hang
                    ? new Promise<Response>(() => {})
                    : Promise.resolve(new Response(JSON.stringify(page({ items: [say('a', 'one')] })))),
        };
        const reader = createTranscriptReader(conn, 's-1');
        const first = reader.refresh();
        await vi.advanceTimersByTimeAsync(READ_TIMEOUT_MS);
        await first;
        expect(reader.get().problem).toMatchObject({ temporary: true });
        hang = false;
        await reader.retry();
        expect(texts(reader.get().items)).toEqual(['one']);
        expect(reader.get().problem).toBeNull();
    });

    // Sol r2 on #524: one deadline for the whole read, not one per page.
    it('gives up a read of several pages once READ_TIMEOUT_MS passed over all of them', async () => {
        vi.useFakeTimers();
        let calls = 0;
        const conn: BrokerConnection = {
            origin: 'https://factory.example',
            headers: () => ({}),
            fetch: () => {
                calls += 1;
                return calls === 1
                    ? new Promise<Response>((resolve) =>
                          setTimeout(
                              () =>
                                  resolve(new Response(JSON.stringify(page({ items: [say('a', 'one')], more: true })))),
                              READ_TIMEOUT_MS - 1_000,
                          ),
                      )
                    : new Promise<Response>(() => {});
            },
        };
        const reader = createTranscriptReader(conn, 's-1');
        const read = reader.refresh();
        await vi.advanceTimersByTimeAsync(READ_TIMEOUT_MS);
        await read;
        expect(calls).toBe(2);
        expect(reader.get().problem).toMatchObject({ temporary: true });
        // Nothing it read before it was given up shows.
        expect(reader.get().items).toEqual([]);
    });

    it('keeps an earlier page’s Retry through a catch-up that went through, and asks for that page again', async () => {
        const urls: string[] = [];
        let earlierFails = true;
        const conn: BrokerConnection = {
            origin: 'https://factory.example',
            headers: () => ({}),
            fetch: (url) => {
                urls.push(url.split('?')[1]!);
                if (url.includes('before=')) {
                    return Promise.resolve(
                        earlierFails
                            ? new Response('{"error":"busy"}', { status: 503 })
                            : new Response(JSON.stringify(page({ items: [say('a', 'one')], prev: null }))),
                    );
                }
                return Promise.resolve(
                    new Response(
                        JSON.stringify(
                            url.includes('after=')
                                ? page({ next: 'c-3' })
                                : page({ items: [say('c', 'three')], next: 'c-3', prev: 'p-3' }),
                        ),
                    ),
                );
            },
        };
        const reader = createTranscriptReader(conn, 's-1');
        await reader.refresh();
        await reader.loadEarlier();
        expect(reader.get().problem).toMatchObject({ temporary: true });
        // The periodic catch-up goes through: the earlier page's failure stays.
        await reader.refresh();
        expect(reader.get().problem).toMatchObject({ temporary: true });
        earlierFails = false;
        await reader.retry();
        expect(urls).toEqual(['id=s-1', 'id=s-1&before=p-3', 'id=s-1&after=c-3', 'id=s-1&before=p-3']);
        expect(texts(reader.get().items)).toEqual(['one', 'three']);
        expect(reader.get().problem).toBeNull();
    });

    it('retries the catch-up, not the earlier page, when an earlier page’s reset was followed by a failure', async () => {
        const urls: string[] = [];
        let newestFails = false;
        const conn: BrokerConnection = {
            origin: 'https://factory.example',
            headers: () => ({}),
            fetch: (url) => {
                urls.push(url.split('?')[1]!);
                if (url.includes('before=')) {
                    return Promise.resolve(new Response(JSON.stringify(page({ reset: true }))));
                }
                if (newestFails) {
                    return Promise.resolve(new Response('{"error":"busy"}', { status: 503 }));
                }
                return Promise.resolve(
                    new Response(JSON.stringify(page({ items: [say('c', 'three')], next: 'c-3', prev: 'p-3' }))),
                );
            },
        };
        const reader = createTranscriptReader(conn, 's-1');
        await reader.refresh();
        newestFails = true;
        await reader.loadEarlier();
        expect(reader.get().problem).toMatchObject({ temporary: true });
        newestFails = false;
        await reader.retry();
        expect(urls).toEqual(['id=s-1', 'id=s-1&before=p-3', 'id=s-1', 'id=s-1']);
        expect(texts(reader.get().items)).toEqual(['three']);
        expect(reader.get().problem).toBeNull();
    });

    // Sol r3 on #524: an earlier page's reset and its catch-up are one read, under one deadline.
    it('gives up an earlier page whose reset’s catch-up stalls once READ_TIMEOUT_MS passed over both', async () => {
        vi.useFakeTimers();
        let stall = false;
        const conn: BrokerConnection = {
            origin: 'https://factory.example',
            headers: () => ({}),
            fetch: (url) => {
                if (url.includes('before=')) {
                    stall = true;
                    return new Promise<Response>((resolve) =>
                        setTimeout(
                            () => resolve(new Response(JSON.stringify(page({ reset: true })))),
                            READ_TIMEOUT_MS - 1_000,
                        ),
                    );
                }
                return stall
                    ? new Promise<Response>(() => {})
                    : Promise.resolve(
                          new Response(JSON.stringify(page({ items: [say('c', 'three')], next: 'c-3', prev: 'p-3' }))),
                      );
            },
        };
        const reader = createTranscriptReader(conn, 's-1');
        await reader.refresh();
        let settled = false;
        const read = reader.loadEarlier().then(() => {
            settled = true;
        });
        await vi.advanceTimersByTimeAsync(READ_TIMEOUT_MS);
        expect(settled).toBe(true);
        await read;
        // The stalled part was the catch-up: its failure is the catch-up's, which Retry reads again.
        expect(reader.get().problems).toMatchObject({ since: { temporary: true }, earlier: null });
    });

    it('keeps a lasting refusal of the earlier page beside a temporary failure of the catch-up', async () => {
        let newestFails = false;
        const conn: BrokerConnection = {
            origin: 'https://factory.example',
            headers: () => ({}),
            fetch: (url) => {
                if (url.includes('before=')) {
                    return Promise.resolve(new Response('{"error":"not found"}', { status: 404 }));
                }
                return Promise.resolve(
                    newestFails
                        ? new Response('{"error":"busy"}', { status: 503 })
                        : new Response(JSON.stringify(page({ items: [say('c', 'three')], next: 'c-3', prev: 'p-3' }))),
                );
            },
        };
        const reader = createTranscriptReader(conn, 's-1');
        await reader.refresh();
        await reader.loadEarlier();
        newestFails = true;
        await reader.refresh();
        expect(reader.get().problems).toMatchObject({
            earlier: { temporary: false },
            since: { temporary: true },
        });
    });

    it('keeps a lasting refusal of the catch-up beside a temporary failure of the earlier page', async () => {
        let newestRefused = false;
        const conn: BrokerConnection = {
            origin: 'https://factory.example',
            headers: () => ({}),
            fetch: (url) => {
                if (url.includes('before=')) {
                    return Promise.resolve(new Response('{"error":"busy"}', { status: 503 }));
                }
                return Promise.resolve(
                    newestRefused
                        ? new Response('{"error":"not allowed"}', { status: 403 })
                        : new Response(JSON.stringify(page({ items: [say('c', 'three')], next: 'c-3', prev: 'p-3' }))),
                );
            },
        };
        const reader = createTranscriptReader(conn, 's-1');
        await reader.refresh();
        await reader.loadEarlier();
        newestRefused = true;
        await reader.refresh();
        expect(reader.get().problems).toMatchObject({
            earlier: { temporary: true },
            since: { temporary: false },
        });
    });

    it('tells its listeners each change, and stops when they leave', async () => {
        const { conn } = connection([page({ items: [say('a', 'one')] }), page()]);
        const reader = createTranscriptReader(conn, 's-1');
        let heard = 0;
        const stop = reader.subscribe(() => {
            heard += 1;
        });
        await reader.refresh();
        stop();
        await reader.refresh();
        expect(heard).toBe(1);
    });
});
