import { afterEach, describe, expect, it, vi } from 'vitest';

import { afterRequest, onBrokerHost, pairingToken, stateAfterProbe } from '../../src/factory/session-view';
import { BridgeError, createBridge } from '../../src/net/factory/bridge';

afterEach(() => {
    vi.useRealTimers();
});

const sent = () => {
    const scripts: string[] = [];
    return { scripts, run: (script: string) => (scripts.push(script), true) };
};
const idOf = (script: string) => /\("(r\d+)"/.exec(script)?.[1] ?? '';

describe('the web view bridge', () => {
    it('runs a request in the page and resolves with the page’s answer', async () => {
        const { scripts, run } = sent();
        const bridge = createBridge(run);
        const pending = bridge.fetch('https://factory.erden.sh/api/waiting', {
            method: 'GET',
            headers: { accept: 'application/json', origin: 'https://x', cookie: 'a=b' },
        });
        expect(scripts[0]).toContain('window.__factoryFetch(');
        expect(scripts[0]).toContain('"/api/waiting"'.replace('"/api', '"https://factory.erden.sh/api'));
        // The browser's own headers are not sent in.
        expect(scripts[0]).not.toContain('"origin"');
        expect(scripts[0]).not.toContain('"cookie"');
        bridge.receive(JSON.stringify({ id: idOf(scripts[0] ?? ''), status: 200, body: '{"items":[],"now":1}' }));
        const response = await pending;
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ items: [], now: 1 });
    });

    it('carries a POST body whole, however it is quoted', async () => {
        const { scripts, run } = sent();
        const bridge = createBridge(run);
        const body = JSON.stringify({ text: 'say "hi"\n  </script>' });
        void bridge.fetch('https://factory.erden.sh/api/send', { method: 'POST', headers: {}, body });
        const call = /__factoryFetch\("r1", "[^"]+", ([\s\S]*)\) : window/.exec(scripts[0] ?? '')?.[1] ?? '';
        expect(JSON.parse(call)).toEqual({ method: 'POST', headers: {}, body });
    });

    it('fails a request with the page’s error, a timeout, an abort, or no page', async () => {
        const { scripts, run } = sent();
        const bridge = createBridge(run, 1000);
        const failed = bridge.fetch('https://factory.erden.sh/a', {});
        bridge.receive(JSON.stringify({ id: idOf(scripts[0] ?? ''), error: 'not-ready' }));
        await expect(failed).rejects.toBeInstanceOf(BridgeError);

        vi.useFakeTimers();
        const slow = bridge.fetch('https://factory.erden.sh/b', {});
        const assertion = expect(slow).rejects.toThrow('did not answer in time');
        await vi.advanceTimersByTimeAsync(1001);
        await assertion;

        const abort = new AbortController();
        const canceled = bridge.fetch('https://factory.erden.sh/c', { signal: abort.signal });
        abort.abort();
        await expect(canceled).rejects.toThrow('canceled');

        const none = createBridge(() => false);
        await expect(none.fetch('https://factory.erden.sh/d', {})).rejects.toThrow('not ready');
    });

    it('rejects every waiting request when the page goes away, and ignores strays', async () => {
        const { run } = sent();
        const bridge = createBridge(run);
        const waiting = bridge.fetch('https://factory.erden.sh/a', {});
        bridge.receive('not json');
        bridge.receive(JSON.stringify({ id: 'r99', status: 200, body: '' }));
        bridge.rejectAll('The page changed.');
        await expect(waiting).rejects.toThrow('The page changed.');
    });

    it('answers a body-less status without a body', async () => {
        const { scripts, run } = sent();
        const bridge = createBridge(run);
        const pending = bridge.fetch('https://factory.erden.sh/a', { method: 'POST' });
        bridge.receive(JSON.stringify({ id: idOf(scripts[0] ?? ''), status: 204, body: '' }));
        expect((await pending).status).toBe(204);
    });
});

describe('the sign-in’s steps', () => {
    it('tells the broker’s page from Access’s', () => {
        expect(onBrokerHost('https://factory.erden.sh/')).toBe(true);
        expect(onBrokerHost('https://team.cloudflareaccess.com/cdn-cgi/access/login')).toBe(false);
        expect(onBrokerHost('factory.erden.sh')).toBe(false);
    });

    it('reads the probe: 200 ready, 401 pair, else a failure', () => {
        expect(stateAfterProbe(200)).toEqual({ kind: 'ready' });
        expect(stateAfterProbe(401)).toEqual({ kind: 'pair' });
        expect(stateAfterProbe(421)).toMatchObject({ kind: 'failed' });
    });

    it('takes the token bare or inside the pairing link', () => {
        expect(pairingToken('  abcdef123456  ')).toBe('abcdef123456');
        expect(pairingToken('https://factory.erden.sh/#token=abc%2Bdef12345')).toBe('abc+def12345');
        expect(pairingToken('short')).toBeNull();
        expect(pairingToken('two words here')).toBeNull();
        expect(pairingToken('')).toBeNull();
        // A malformed escape is a link it can't read, not a crash while rendering.
        expect(pairingToken('https://factory.example/#token=abcdefgh%2')).toBeNull();
        expect(pairingToken('https://factory.example/#token=%E0%A4%A')).toBeNull();
    });
});

describe('a session that ends while signed in', () => {
    it('sends the person back to the step that fixes it', () => {
        const waiting = 'https://factory.erden.sh/api/waiting';
        expect(afterRequest(waiting, { status: 401 })).toBe('pair');
        expect(afterRequest(waiting, { redirected: true })).toBe('access');
        expect(afterRequest(waiting, { status: 200 })).toBeNull();
        expect(afterRequest(waiting, { status: 400 })).toBeNull();
        expect(afterRequest(waiting, { failed: true })).toBeNull();
        // A wrong pairing token is the pairing screen's own to say.
        expect(afterRequest('https://factory.erden.sh/api/login', { status: 401 })).toBeNull();
    });

    it('marks a redirect on the bridge’s error', async () => {
        const scripts: string[] = [];
        const bridge = createBridge((script) => (scripts.push(script), true));
        const pending = bridge.fetch('https://factory.erden.sh/api/waiting', {});
        bridge.receive(JSON.stringify({ id: /\("(r\d+)"/.exec(scripts[0] ?? '')?.[1], error: 'redirected' }));
        await expect(pending).rejects.toMatchObject({ reason: 'redirected' });
    });
});
