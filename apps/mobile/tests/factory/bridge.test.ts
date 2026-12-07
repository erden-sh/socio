import { afterEach, describe, expect, it, vi } from 'vitest';

import { onBrokerHost, pairingToken, stateAfterProbe } from '../../src/factory/session-view';
import { BridgeError, createBridge, PAGE_SCRIPT } from '../../src/net/factory/bridge';
import { afterRequest, guarded } from '../../src/net/factory/guard';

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
        // The helper travels with the request: no page has to have been set up before it.
        expect(scripts[0]).toContain('window.__factoryFetch = function');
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
        const call = /__factoryFetch\("r1", "[^"]+", ([\s\S]*)\); true;$/.exec(scripts[0] ?? '')?.[1] ?? '';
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

        // Already canceled: nothing is injected. Canceled later: the page's own request is aborted too.
        const before = sent();
        const early = new AbortController();
        early.abort();
        await expect(
            createBridge(before.run).fetch('https://factory.erden.sh/e', { signal: early.signal }),
        ).rejects.toThrow('canceled');
        expect(before.scripts).toEqual([]);
        const later = sent();
        const late = new AbortController();
        const inFlight = createBridge(later.run).fetch('https://factory.erden.sh/f', { signal: late.signal });
        late.abort();
        await expect(inFlight).rejects.toThrow('canceled');
        expect(later.scripts[1]).toContain('window.__factoryAbort("r1")');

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

describe('a guarded fetch', () => {
    const ended = () => {
        const heard: string[] = [];
        return { heard, ended: { access: () => heard.push('access'), pair: () => heard.push('pair') } };
    };

    it('hears of a 401 and of an Access redirect, and still answers as the request did', async () => {
        const first = ended();
        const unauthorized = guarded(() => Promise.resolve(new Response('{}', { status: 401 })), first.ended);
        expect((await unauthorized('https://factory.erden.sh/api/waiting', {})).status).toBe(401);
        expect(first.heard).toEqual(['pair']);

        const second = ended();
        const redirected = guarded(() => Promise.reject(new BridgeError('x', 'redirected')), second.ended);
        await expect(redirected('https://factory.erden.sh/api/waiting', {})).rejects.toBeInstanceOf(BridgeError);
        expect(second.heard).toEqual(['access']);
    });

    it('covers the pairing request too: an Access redirect there shows Access, a wrong token does not', async () => {
        const login = 'https://factory.erden.sh/api/login';
        const redirect = ended();
        const lost = guarded(() => Promise.reject(new BridgeError('x', 'redirected')), redirect.ended);
        await expect(lost(login, {})).rejects.toBeInstanceOf(BridgeError);
        expect(redirect.heard).toEqual(['access']);

        const wrong = ended();
        const refused = guarded(() => Promise.resolve(new Response('{}', { status: 401 })), wrong.ended);
        expect((await refused(login, {})).status).toBe(401);
        expect(wrong.heard).toEqual([]);
    });

    it('leaves other failures and answers alone', async () => {
        const quiet = ended();
        const fine = guarded(() => Promise.resolve(new Response('{}')), quiet.ended);
        await fine('https://factory.erden.sh/api/waiting', {});
        const broken = guarded(
            () => Promise.reject(new BridgeError('The factory did not answer in time.')),
            quiet.ended,
        );
        await expect(broken('https://factory.erden.sh/api/waiting', {})).rejects.toThrow('in time');
        expect(quiet.heard).toEqual([]);
    });
});

describe('the broker’s change signals', () => {
    it('reach each listener until it stops, and a malformed one is ignored', () => {
        const bridge = createBridge(() => true);
        const heard: string[] = [];
        const stop = bridge.subscribe((change) => heard.push(`${change.type}:${change.task}`));
        bridge.receive(JSON.stringify({ change: { type: 'question', task: 't-4' } }));
        bridge.receive(JSON.stringify({ change: { type: 'usage', task: null } }));
        bridge.receive(JSON.stringify({ change: { type: 5, task: null } }));
        bridge.receive(JSON.stringify({ change: { type: 'x' } }));
        stop();
        bridge.receive(JSON.stringify({ change: { type: 'late', task: null } }));
        expect(heard).toEqual(['question:t-4', 'usage:null']);
    });

    it('opens a new event source after the browser closes one for good, with a growing wait', () => {
        vi.useFakeTimers();
        const posted: unknown[] = [];
        const sources: Array<{ readyState: number; onopen?: () => void; onerror?: () => void }> = [];
        const page: Record<string, unknown> = {
            ReactNativeWebView: { postMessage: (text: string) => posted.push(JSON.parse(text)) },
        };
        function FakeSource(this: { readyState: number }) {
            this.readyState = 0;
            sources.push(this);
        }
        new Function('window', 'EventSource', 'setTimeout', PAGE_SCRIPT)(page, FakeSource, setTimeout);
        const listen = page.__factoryListen as () => void;
        listen();
        listen();
        expect(sources).toHaveLength(1);
        sources[0]?.onopen?.();
        expect(posted).toEqual([]);
        // A temporary error the browser retries by itself (readyState 0) changes nothing.
        sources[0]?.onerror?.();
        vi.advanceTimersByTime(120_000);
        expect(sources).toHaveLength(1);
        // The browser gives up (a 401 or 502 on a reconnect): the page opens a new one after 5 s.
        (sources[0] as { readyState: number }).readyState = 2;
        sources[0]?.onerror?.();
        vi.advanceTimersByTime(4_999);
        expect(sources).toHaveLength(1);
        vi.advanceTimersByTime(1);
        expect(sources).toHaveLength(2);
        // An ordinary request injects the helper again meanwhile: the retry wait is kept.
        new Function('window', 'EventSource', 'setTimeout', PAGE_SCRIPT)(page, FakeSource, setTimeout);
        // It closes again before it opens: the wait doubles.
        (sources[1] as { readyState: number }).readyState = 2;
        sources[1]?.onerror?.();
        vi.advanceTimersByTime(9_999);
        expect(sources).toHaveLength(2);
        vi.advanceTimersByTime(1);
        expect(sources).toHaveLength(3);
        // Its first open counts as a reconnect: signals may have been missed meanwhile.
        sources[2]?.onopen?.();
        expect(posted).toEqual([{ change: { type: 'reconnected', task: null } }]);
        vi.useRealTimers();
    });
});
