import { describe, expect, it } from 'vitest';

import type { AuthedFetch } from '../../src/net/authed-fetch';
import { AbortedError, NetworkError } from '../../src/net/errors';
import { createPluginSession, PluginLaunchError, pluginUrl, sessionCookie } from '../../src/net/factory/plugin-session';
import type { FetchFunction } from '../../src/net/fetch-function';

// The Factory plugin's session on the phone (socio-78 PR 6a-1), held natively: the launch through the workspace
// session, the sign-in link redeemed with its redirect handed back, the cookie kept in memory and sent to the plugin
// alone, a 401's new launch (reads only go again), the workspace scope's end, and each exchange's deadline. A fake
// workspace and plugin stand in for Socio's launch route and the apps proxy's `/__cb/auth` (its 303 and Set-Cookie).

const WORKSPACE = 'https://acme.example.test';
const PLUGIN = 'https://factory.apps.example.test';
const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function barrier() {
    let open!: () => void;
    const wait = new Promise<void>((resolve) => (open = resolve));
    return { wait, open };
}

/** Never answers: rejects once its signal aborts, as expo/fetch does. */
const hang = (signal: AbortSignal | null | undefined) =>
    new Promise<never>((_resolve, reject) => signal?.addEventListener('abort', () => reject(new Error('aborted'))));

/** A workspace and its Factory plugin: the launch, the handoff and one view, every request kept. */
function fakePlugin(timeoutMs?: number) {
    const requests: { url: URL; method: string; cookie: string | undefined }[] = [];
    const live = new Set<string>();
    const state = {
        launches: 0,
        launchStatus: 200,
        launchBody: null as string | null,
        noCookie: false,
        affinity: false,
        location: '/',
        /** The plugin itself answers 401 to a POST it took. */
        upstream401: false,
        holdLaunch: null as Promise<void> | null,
        holdHandoff: null as Promise<void> | null,
        /** The next view request's headers, or its body, never come. */
        stall: null as 'headers' | 'body' | null,
        /** A 401 this request saw comes only once this opens. */
        hold401: null as Promise<void> | null,
    };
    let code = 0;
    let session = 0;
    const request: AuthedFetch = async (path, init) => {
        expect(path).toBe('/api/plugins/factory/launch');
        expect(init?.json).toEqual({ next: '/' });
        state.launches += 1;
        code += 1;
        await state.holdLaunch;
        if (state.launchBody !== null) {
            return new Response(state.launchBody, { status: 200 });
        }
        return state.launchStatus === 200
            ? json({ url: `${PLUGIN}/__cb/auth?code=c${code}` })
            : json({ error: 'no' }, state.launchStatus);
    };
    const fetch: FetchFunction = async (url, init) => {
        const headers = (init.headers ?? {}) as Record<string, string>;
        const at = new URL(url);
        requests.push({ url: at, method: init.method ?? 'GET', cookie: headers.cookie });
        expect(init.credentials).toBe('omit');
        expect(init.redirect).toBe('manual');
        expect(at.origin).toBe(PLUGIN);
        if (at.pathname === '/__cb/auth') {
            await state.holdHandoff;
            session += 1;
            live.add(`__Host-cb_app=s${session}`);
            const answer = new Headers({ location: state.location });
            if (state.affinity) {
                answer.append('set-cookie', 'lb=one; Path=/');
            }
            if (!state.noCookie) {
                answer.append('set-cookie', `__Host-cb_app=s${session}; Path=/; HttpOnly; Secure`);
            }
            return new Response(null, { status: 303, headers: answer });
        }
        if (headers.cookie === undefined || !live.has(headers.cookie)) {
            const hold = state.hold401;
            state.hold401 = null;
            await hold;
            return json({ error: 'Open Factory from Socio' }, 401);
        }
        if (init.method === 'POST' && state.upstream401) {
            return json({ error: 'The plugin’s own refusal' }, 401);
        }
        if (state.stall === 'headers') {
            state.stall = null;
            return hang(init.signal);
        }
        if (state.stall === 'body') {
            state.stall = null;
            return new Response(new ReadableStream({ start: () => {} }), { status: 200 });
        }
        return json({ tasks: [] });
    };
    const scope = new AbortController();
    const plugin = createPluginSession({
        request,
        workspaceOrigin: WORKSPACE,
        fetch,
        userAgent: 'Factory/0.0 (test)',
        signal: scope.signal,
        ...(timeoutMs === undefined ? {} : { timeoutMs }),
    });
    return { plugin, requests, state, live, scope };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

describe('the plugin session, held natively', () => {
    it('launches, redeems the code with the redirect handed back, and sends the cookie to the plugin only', async () => {
        const { plugin, requests, state } = fakePlugin();
        expect((await plugin.fetch('/api/app/work')).status).toBe(200);
        expect(plugin.origin()).toBe(PLUGIN);
        expect(state.launches).toBe(1);
        expect(requests.map((r) => [r.url.pathname, r.cookie])).toEqual([
            ['/__cb/auth', undefined],
            ['/api/app/work', '__Host-cb_app=s1'],
        ]);
    });

    it('refuses a path that would leave the plugin origin before anything is sent', async () => {
        const { plugin, requests, state } = fakePlugin();
        for (const path of [
            'api/work',
            '//evil.example.test/x',
            '/\\evil.example.test/x',
            'https://evil.example.test/',
        ]) {
            await expect(plugin.fetch(path)).rejects.toBeInstanceOf(TypeError);
        }
        expect(state.launches).toBe(0);
        await plugin.fetch('/api/app/work');
        await expect(plugin.fetch('api/work')).rejects.toBeInstanceOf(TypeError);
        expect(requests.map((r) => r.url.host)).toEqual([new URL(PLUGIN).host, new URL(PLUGIN).host]);
        expect(pluginUrl(PLUGIN, '/api/app/changes?since=1')).toBe(`${PLUGIN}/api/app/changes?since=1`);
    });

    it('launches once for requests that come together, and again, once, when the plugin says 401', async () => {
        const { plugin, live, state } = fakePlugin();
        const [a, b] = await Promise.all([plugin.fetch('/api/app/work'), plugin.fetch('/api/app/work')]);
        expect([a.status, b.status]).toEqual([200, 200]);
        expect(state.launches).toBe(1);
        // Socio signed the plugin session out: the next read launches again and goes again.
        live.clear();
        expect((await plugin.fetch('/api/app/work')).status).toBe(200);
        expect(state.launches).toBe(2);
    });

    it('never sends a write twice: a 401 to one drops the session for the next request, and the write fails', async () => {
        const { plugin, requests, state, live } = fakePlugin();
        await plugin.fetch('/api/app/work');
        // The plugin took the write and refused it itself: Socio's proxy passes that 401 on unchanged.
        state.upstream401 = true;
        const write = { method: 'POST', body: '{}' } as const;
        expect((await plugin.fetch('/api/app/answer', write)).status).toBe(401);
        expect(requests.filter((r) => r.method === 'POST')).toHaveLength(1);
        // The next request launches again first.
        state.upstream401 = false;
        live.clear();
        expect((await plugin.fetch('/api/app/answer', write)).status).toBe(200);
        expect(state.launches).toBe(2);
        expect(requests.filter((r) => r.method === 'POST')).toHaveLength(2);
    });

    it('goes again on the session another request already replaced, with no launch of its own', async () => {
        const { plugin, state, live } = fakePlugin();
        await plugin.fetch('/api/app/work');
        live.clear();
        // B's 401 comes only after A's 401 has launched again.
        const late = barrier();
        state.hold401 = late.wait;
        const b = plugin.fetch('/api/app/work');
        await settle();
        expect((await plugin.fetch('/api/app/work')).status).toBe(200);
        late.open();
        expect((await b).status).toBe(200);
        expect(state.launches).toBe(2);
    });

    it('says why it can’t open: the launch’s refusal, a broken answer, or a handoff that sets no session', async () => {
        const refused = fakePlugin();
        refused.state.launchStatus = 404;
        await expect(refused.plugin.fetch('/api/app/waiting')).rejects.toMatchObject({ status: 404 });
        const broken = fakePlugin();
        broken.state.launchBody = 'not json';
        await expect(broken.plugin.fetch('/api/app/waiting')).rejects.toBeInstanceOf(PluginLaunchError);
        for (const change of [
            { noCookie: true },
            { noCookie: true, affinity: true },
            { location: 'https://x.test/' },
        ]) {
            const { plugin, state } = fakePlugin();
            Object.assign(state, change);
            const failed = plugin.fetch('/api/app/waiting');
            await expect(failed).rejects.toBeInstanceOf(PluginLaunchError);
            await expect(failed).rejects.toMatchObject({ status: null });
            expect(plugin.origin()).toBeNull();
        }
    });

    it('takes the proxy’s session cookie by name and nothing else from the handoff', async () => {
        expect(sessionCookie(['__Host-cb_app=v1; Path=/; HttpOnly'], PLUGIN)).toBe('__Host-cb_app=v1');
        expect(sessionCookie(['lb=one', '__Host-cb_app=v2; Path=/'], PLUGIN)).toBe('__Host-cb_app=v2');
        expect(sessionCookie(['__Host-cb_app=; Max-Age=0', '__Host-cb_app=v3'], PLUGIN)).toBe('__Host-cb_app=v3');
        expect(sessionCookie(['__Host-cb_app=v4; Max-Age=0'], PLUGIN)).toBeNull();
        expect(sessionCookie(['cb_app=v5'], PLUGIN)).toBeNull();
        expect(sessionCookie(['cb_app=v6'], 'http://factory.apps.localhost:4310')).toBe('cb_app=v6');
        expect(sessionCookie(['lb=one'], PLUGIN)).toBeNull();
        // An affinity cookie before the session's doesn't take its place.
        const { plugin, state, requests } = fakePlugin();
        state.affinity = true;
        await plugin.fetch('/api/app/work');
        expect(requests.at(-1)!.cookie).toBe('__Host-cb_app=s1');
    });

    it('keeps nothing from a launch that a forget or the scope’s end overtook, at the launch or the handoff', async () => {
        for (const hold of ['holdLaunch', 'holdHandoff'] as const) {
            const { plugin, scope, state } = fakePlugin();
            const first = barrier();
            state[hold] = first.wait;
            const overtaken = plugin.fetch('/api/app/work');
            await settle();
            plugin.forget();
            first.open();
            await expect(overtaken).rejects.toBeInstanceOf(AbortedError);
            expect(plugin.origin()).toBeNull();
            state[hold] = null;
            expect((await plugin.fetch('/api/app/work')).status).toBe(200);
            // The scope closes while a launch is out: nothing is kept, and nothing is asked again.
            plugin.forget();
            const second = barrier();
            state[hold] = second.wait;
            const during = plugin.fetch('/api/app/work');
            await settle();
            scope.abort();
            second.open();
            await expect(during).rejects.toBeInstanceOf(AbortedError);
            expect(plugin.origin()).toBeNull();
            await expect(plugin.fetch('/api/app/work')).rejects.toBeInstanceOf(AbortedError);
        }
    });

    it('lets one caller stop waiting on a shared launch without stopping the others', async () => {
        const { plugin } = fakePlugin();
        const leaving = new AbortController();
        const a = plugin.fetch('/api/app/work', { signal: leaving.signal });
        const b = plugin.fetch('/api/app/work');
        leaving.abort();
        await expect(a).rejects.toBeInstanceOf(AbortedError);
        expect((await b).status).toBe(200);
    });

    it('gives up on a signed-in request past its own deadline, headers or body', async () => {
        for (const stall of ['headers', 'body'] as const) {
            const { plugin, state } = fakePlugin();
            await plugin.fetch('/api/app/work');
            state.stall = stall;
            const began = Date.now();
            await expect(plugin.fetch('/api/app/work', { timeoutMs: 20 })).rejects.toBeInstanceOf(NetworkError);
            expect(Date.now() - began).toBeLessThan(PLUGIN_TIMEOUT_GUARD);
        }
    });

    it('gives up on the handoff and the launch past the deadline, and says no answer for a failed fetch', async () => {
        for (const body of [false, true]) {
            const plugin = createPluginSession({
                request: async () => json({ url: `${PLUGIN}/__cb/auth?code=c1` }),
                workspaceOrigin: WORKSPACE,
                fetch: (_url, init) =>
                    body
                        ? Promise.resolve(new Response(new ReadableStream({ start: () => {} }), { status: 200 }))
                        : hang(init.signal),
                userAgent: 'Factory/0.0 (test)',
                signal: new AbortController().signal,
                timeoutMs: 20,
            });
            await expect(plugin.fetch('/api/app/work')).rejects.toBeInstanceOf(NetworkError);
        }
        const launchStalls = createPluginSession({
            request: (_path, init) => hang(init?.signal),
            workspaceOrigin: WORKSPACE,
            fetch: (_url, init) => hang(init.signal),
            userAgent: 'Factory/0.0 (test)',
            signal: new AbortController().signal,
            timeoutMs: 20,
        });
        await expect(launchStalls.fetch('/api/app/work')).rejects.toBeInstanceOf(NetworkError);
        const offline = createPluginSession({
            request: async () => json({ url: `${PLUGIN}/__cb/auth?code=c1` }),
            workspaceOrigin: WORKSPACE,
            fetch: () => Promise.reject(new TypeError('Network request failed')),
            userAgent: 'Factory/0.0 (test)',
            signal: new AbortController().signal,
        });
        await expect(offline.fetch('/api/app/work')).rejects.toBeInstanceOf(NetworkError);
        // A launch body that breaks off is no answer too, not a broken launch.
        const cutOff = createPluginSession({
            request: async () =>
                new Response(new ReadableStream({ start: (controller) => controller.error(new NetworkError('cut')) }), {
                    status: 200,
                }),
            workspaceOrigin: WORKSPACE,
            fetch: () => Promise.reject(new Error('unused')),
            userAgent: 'Factory/0.0 (test)',
            signal: new AbortController().signal,
        });
        await expect(cutOff.fetch('/api/app/work')).rejects.toBeInstanceOf(NetworkError);
    });
});

/** A request past a 20 ms deadline ends well before the module's own 30 s one. */
const PLUGIN_TIMEOUT_GUARD = 5_000;
