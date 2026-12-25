import { describe, expect, it } from 'vitest';

import type { AuthedFetch } from '../../src/net/authed-fetch';
import { AbortedError, NetworkError } from '../../src/net/errors';
import { createPluginSession, PluginLaunchError, sessionCookie } from '../../src/net/factory/plugin-session';
import type { FetchFunction } from '../../src/net/fetch-function';

// The Factory plugin's session on the phone (socio-78 PR 6a-1), held natively: the launch through the workspace
// session, the sign-in link redeemed with its redirect handed back, the cookie kept in memory and sent to the plugin
// alone, one new launch on a 401, the workspace scope's end, and each exchange's deadline. A fake workspace and plugin
// stand in for Socio's launch route and the apps proxy's `/__cb/auth` (its 303 and Set-Cookie).

const WORKSPACE = 'https://acme.example.test';
const PLUGIN = 'https://factory.apps.example.test';
const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** A workspace and its Factory plugin: the launch, the handoff and one view, every request kept. */
function fakePlugin(timeoutMs?: number) {
    const requests: { url: URL; cookie: string | undefined }[] = [];
    const live = new Set<string>();
    const state = { launches: 0, launchStatus: 200, noCookie: false };
    let code = 0;
    let session = 0;
    const request: AuthedFetch = async (path, init) => {
        expect(path).toBe('/api/plugins/factory/launch');
        expect(init?.json).toEqual({ next: '/' });
        state.launches += 1;
        code += 1;
        return state.launchStatus === 200
            ? json({ url: `${PLUGIN}/__cb/auth?code=c${code}` })
            : json({ error: 'no' }, state.launchStatus);
    };
    const fetch: FetchFunction = async (url, init) => {
        const headers = (init.headers ?? {}) as Record<string, string>;
        const at = new URL(url);
        requests.push({ url: at, cookie: headers.cookie });
        expect(init.credentials).toBe('omit');
        expect(init.redirect).toBe('manual');
        expect(at.origin).toBe(PLUGIN);
        if (at.pathname === '/__cb/auth') {
            session += 1;
            live.add(`cb_app=s${session}`);
            const answer: Record<string, string> = { location: '/' };
            if (!state.noCookie) {
                answer['set-cookie'] = `cb_app=s${session}; Path=/; HttpOnly; Secure`;
            }
            return new Response(null, { status: 303, headers: answer });
        }
        if (headers.cookie === undefined || !live.has(headers.cookie)) {
            return json({ error: 'Open Factory from Socio' }, 401);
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

describe('the plugin session, held natively', () => {
    it('launches, redeems the code with the redirect handed back, and sends the cookie to the plugin only', async () => {
        const { plugin, requests, state } = fakePlugin();
        expect((await plugin.fetch('/api/app/work')).status).toBe(200);
        expect(plugin.origin()).toBe(PLUGIN);
        expect(state.launches).toBe(1);
        expect(requests.map((r) => [r.url.pathname, r.cookie])).toEqual([
            ['/__cb/auth', undefined],
            ['/api/app/work', 'cb_app=s1'],
        ]);
    });

    it('launches once for requests that come together, and again, once, when the plugin says 401', async () => {
        const { plugin, live, state } = fakePlugin();
        const [a, b] = await Promise.all([plugin.fetch('/api/app/work'), plugin.fetch('/api/app/work')]);
        expect([a.status, b.status]).toEqual([200, 200]);
        expect(state.launches).toBe(1);
        // Socio signed the plugin session out: the next request launches again and goes again.
        live.clear();
        expect((await plugin.fetch('/api/app/work')).status).toBe(200);
        expect(state.launches).toBe(2);
    });

    it('says why it can’t open: the launch’s refusal, or a handoff that sets no session', async () => {
        const refused = fakePlugin();
        refused.state.launchStatus = 404;
        await expect(refused.plugin.fetch('/api/app/waiting')).rejects.toMatchObject({ status: 404 });
        const noCookie = fakePlugin();
        noCookie.state.noCookie = true;
        const failed = noCookie.plugin.fetch('/api/app/waiting');
        await expect(failed).rejects.toBeInstanceOf(PluginLaunchError);
        await expect(failed).rejects.toMatchObject({ status: null });
        expect(noCookie.plugin.origin()).toBeNull();
    });

    it('takes the session cookie and nothing else from the handoff', () => {
        expect(sessionCookie(['cb_app=v1; Path=/; HttpOnly'])).toBe('cb_app=v1');
        expect(sessionCookie(['cb_app=; Max-Age=0', 'cb_app=v2; Path=/'])).toBe('cb_app=v2');
        expect(sessionCookie(['cb_app=v3; Max-Age=0'])).toBeNull();
        expect(sessionCookie(['bad name=v'])).toBeNull();
        expect(sessionCookie([])).toBeNull();
    });

    it('keeps nothing from a launch that a forget or the scope’s end overtook', async () => {
        const { plugin, scope, state } = fakePlugin();
        const first = plugin.fetch('/api/app/work');
        plugin.forget();
        await expect(first).rejects.toBeInstanceOf(AbortedError);
        expect(plugin.origin()).toBeNull();
        expect((await plugin.fetch('/api/app/work')).status).toBe(200);
        expect(state.launches).toBe(2);
        // The scope closes: the cookie goes, and nothing is asked again.
        const during = plugin.fetch('/api/app/work');
        scope.abort();
        await expect(during).rejects.toBeInstanceOf(AbortedError);
        expect(plugin.origin()).toBeNull();
        await expect(plugin.fetch('/api/app/work')).rejects.toBeInstanceOf(AbortedError);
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

    it('gives up on an exchange past its deadline, its body included', async () => {
        const stalled =
            (body: boolean): FetchFunction =>
            (_url, init) =>
                new Promise((resolve, reject) => {
                    init.signal?.addEventListener('abort', () => reject(new Error('aborted')));
                    if (body) {
                        resolve(new Response(new ReadableStream({ start: () => {} }), { status: 200 }));
                    }
                });
        for (const body of [false, true]) {
            const plugin = createPluginSession({
                request: async () => json({ url: `${PLUGIN}/__cb/auth?code=c1` }),
                workspaceOrigin: WORKSPACE,
                fetch: stalled(body),
                userAgent: 'Factory/0.0 (test)',
                signal: new AbortController().signal,
                timeoutMs: 20,
            });
            await expect(plugin.fetch('/api/app/work')).rejects.toBeInstanceOf(NetworkError);
        }
        // The workspace's launch has its own deadline too.
        const plugin = createPluginSession({
            request: (_path, init) =>
                new Promise((_resolve, reject) => {
                    init?.signal?.addEventListener('abort', () => reject(new AbortedError('', init.signal?.reason)));
                }),
            workspaceOrigin: WORKSPACE,
            fetch: stalled(false),
            userAgent: 'Factory/0.0 (test)',
            signal: new AbortController().signal,
            timeoutMs: 20,
        });
        await expect(plugin.fetch('/api/app/work')).rejects.toBeInstanceOf(NetworkError);
    });
});
