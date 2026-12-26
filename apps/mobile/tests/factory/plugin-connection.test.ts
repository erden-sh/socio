import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { createElement as h } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

// The workspace's plugin connection (plugin-connection.tsx) takes this phone's sent replies with it as it closes
// (a switch, a sign-out, a wipe or a lock all close the scope), so another sign-in never sees them.

const scopes = {
    current: {
        fetch: vi.fn(),
        workspace: { id: 'w-acme', origin: 'https://acme.example.com' },
        signal: new AbortController().signal,
    },
};
vi.mock('../../src/live/scope-context', () => ({ useWorkspaceScope: () => scopes.current }));
const appFetch = vi.fn();
vi.mock('../../src/platform/fetch', () => ({ appFetch }));
vi.mock('../../src/platform/user-agent', () => ({ APP_USER_AGENT: 'Socio-test/1' }));
// The push manager's "subscription made" events, and what the provider does with them.
const subscribed = new Set<(workspaceId: string) => void>();
vi.mock('../../src/platform/push', () => ({
    onPushSubscribed: (listener: (workspaceId: string) => void) => {
        subscribed.add(listener);
        return () => subscribed.delete(listener);
    },
}));
const told: unknown[] = [];
vi.mock('../../src/net/factory/notify-ready', () => ({
    notifyReady: (connection: unknown) => {
        told.push(connection);
        return Promise.resolve();
    },
}));

const { PluginConnectionProvider } = await import('../../src/factory/plugin-connection');
const { dismissUndelivered, forgetReplies, keptCounts, rememberReply, replyLife } =
    await import('../../src/factory/reply-memory');
const { useConnection } = await import('../../src/factory/connection');
type Connection = ReturnType<typeof useConnection>;

const nextScope = (origin: string) => ({
    fetch: vi.fn(),
    workspace: { id: 'w-acme', origin },
    signal: new AbortController().signal,
});

afterEach(() => {
    forgetReplies();
});

describe('the plugin connection and a push subscription made', () => {
    it('tells the plugin the phone can get notices, for its own workspace only, while it is open', async () => {
        scopes.current = nextScope('https://acme.example.com');
        told.length = 0;
        const held: { connection: Connection } = { connection: null };
        const Grab = () => {
            held.connection = useConnection();
            return null;
        };
        let tree!: ReactTestRenderer;
        await act(() => {
            tree = create(h(PluginConnectionProvider, null, h(Grab)));
        });
        const hear = (id: string) => {
            for (const listener of [...subscribed]) {
                listener(id);
            }
        };
        hear('w-other');
        expect(told).toEqual([]);
        hear('w-acme');
        expect(told).toEqual([held.connection]);
        await act(() => tree.unmount());
        expect(subscribed.size).toBe(0);
        hear('w-acme');
        expect(told).toHaveLength(1);
    });
});

describe('the plugin connection and the replies this phone sent', () => {
    it('forgets them, and their dismissals, when the connection closes', async () => {
        let tree!: ReactTestRenderer;
        await act(() => {
            tree = create(h(PluginConnectionProvider, null, h('screens')));
        });
        rememberReply('s-3', 'My private reply', 0, Date.now());
        dismissUndelivered('s-3|1', Date.now());
        expect(keptCounts()).toEqual({ replies: 1, dismissed: 1 });
        await act(() => tree.unmount());
        expect(keptCounts()).toEqual({ replies: 0, dismissed: 0 });
    });

    it('forgets them when the workspace’s scope is replaced, as by a sign-in of another person', async () => {
        scopes.current = nextScope('https://acme.example.com');
        let tree!: ReactTestRenderer;
        await act(() => {
            tree = create(h(PluginConnectionProvider, null, h('screens')));
        });
        rememberReply('s-3', 'My private reply', 0, Date.now());
        scopes.current = nextScope('https://acme.example.com');
        await act(() => {
            tree.update(h(PluginConnectionProvider, null, h('screens')));
        });
        expect(keptCounts()).toEqual({ replies: 0, dismissed: 0 });
        await act(() => tree.unmount());
    });

    it('stops its requests once it closed, though the workspace’s scope lives on (an expired session’s lock)', async () => {
        scopes.current = nextScope('https://acme.example.com');
        const held: { connection: Connection } = { connection: null };
        const Grab = () => {
            held.connection = useConnection();
            return null;
        };
        let tree!: ReactTestRenderer;
        await act(() => {
            tree = create(h(PluginConnectionProvider, null, h(Grab)));
        });
        const connection = held.connection!;
        await act(() => tree.unmount());
        expect(scopes.current.signal.aborted).toBe(false);
        // A read would launch the plugin and ask it: closed, it rejects at once and nothing goes out.
        await expect(connection.fetch(`${connection.origin}/api/waiting`, { method: 'GET' })).rejects.toThrow();
        expect(scopes.current.fetch).not.toHaveBeenCalled();
        expect(appFetch).not.toHaveBeenCalled();
    });

    it('keeps nothing from a send still out when it closed, so the next sign-in never sees those words', async () => {
        scopes.current = nextScope('https://acme.example.com');
        let tree!: ReactTestRenderer;
        await act(() => {
            tree = create(h(PluginConnectionProvider, null, h('screens')));
        });
        // A send starts (its picture uploading), then the session expires and the lock replaces the screens.
        const startedIn = replyLife();
        await act(() => tree.unmount());
        // The upload's answer comes after: the composer keeps the reply with the lifetime it started in.
        rememberReply('s-3', 'Private words', 1, Date.now(), startedIn);
        expect(keptCounts()).toEqual({ replies: 0, dismissed: 0 });
        // The next sign-in's connection starts empty, and its own sends are kept.
        scopes.current = nextScope('https://acme.example.com');
        await act(() => {
            tree = create(h(PluginConnectionProvider, null, h('screens')));
        });
        expect(keptCounts()).toEqual({ replies: 0, dismissed: 0 });
        rememberReply('s-3', 'New words', 0, Date.now(), replyLife());
        expect(keptCounts()).toEqual({ replies: 1, dismissed: 0 });
        await act(() => tree.unmount());
    });

    it('has the composer keep a reply with the lifetime its send started in', () => {
        const composer = readFileSync(join(import.meta.dirname, '../../src/factory/session-reply.tsx'), 'utf8');
        const start = composer.indexOf('const life = replyLife();');
        const upload = composer.indexOf('await uploadDraft(');
        expect(start).toBeGreaterThan(-1);
        expect(start).toBeLessThan(upload);
        expect(composer).toContain('rememberReply(session.id, draft.trim(), ids.length, Date.now(), life);');
    });
});
