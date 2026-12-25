import { createElement as h } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

// The workspace's plugin connection (plugin-connection.tsx) takes this phone's sent replies with it as it closes
// (a switch, a sign-out, a wipe or a lock all close the scope), so another sign-in never sees them.

const scopes = {
    current: {
        fetch: vi.fn(),
        workspace: { origin: 'https://acme.example.com' },
        signal: new AbortController().signal,
    },
};
vi.mock('../../src/live/scope-context', () => ({ useWorkspaceScope: () => scopes.current }));
vi.mock('../../src/platform/fetch', () => ({ appFetch: vi.fn() }));
vi.mock('../../src/platform/user-agent', () => ({ APP_USER_AGENT: 'Socio-test/1' }));

const { PluginConnectionProvider } = await import('../../src/factory/plugin-connection');
const { dismissUndelivered, forgetReplies, keptCounts, rememberReply } = await import('../../src/factory/reply-memory');

const nextScope = (origin: string) => ({
    fetch: vi.fn(),
    workspace: { origin },
    signal: new AbortController().signal,
});

afterEach(() => {
    forgetReplies();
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
});
