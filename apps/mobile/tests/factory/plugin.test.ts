import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { createPluginState, pluginGuard, pluginState, stopCopy } from '../../src/factory/plugin-gate';
import type { AuthedFetch } from '../../src/net/authed-fetch';
import { AbortedError, NetworkError } from '../../src/net/errors';
import {
    checkFactoryPlugin,
    FACTORY_LAUNCH_PATH,
    FACTORY_STATUS_PATH,
    launchUrl,
    type OpenPluginSession,
    statusCheck,
} from '../../src/net/factory/plugin';
import { nativePluginOpener } from '../../src/net/factory/plugin-open';
import type { FetchFunction } from '../../src/net/fetch-function';
import type { StagedSignIn } from '../../src/net/sign-in';

const ORIGIN = 'https://w.example';
const LAUNCH = 'https://app-factory.w.example/__cb/auth?code=abc&next=%2Fapi%2Fstatus';
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const launched: AuthedFetch = () => Promise.resolve(json(200, { url: LAUNCH }));
const reply =
    (status: number, body = '{}'): AuthedFetch =>
    () =>
        Promise.resolve(new Response(body, { status }));
const stalled: AuthedFetch = (_path, init) =>
    new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new AbortedError(ORIGIN, undefined)));
    });
const status =
    (code: number, body: unknown): OpenPluginSession =>
    () =>
        Promise.resolve({ status: code, body });
const member = status(200, { factory: true, api: 1, version: '0.23.0', brokerLinked: false });
const check = (request: AuthedFetch, open: OpenPluginSession = member, signal?: AbortSignal, timeout?: number) =>
    checkFactoryPlugin({ request, origin: ORIGIN, open }, signal, timeout);

describe('the Factory plugin check', () => {
    it('launches the plugin with the session, then opens the launch URL for /api/status', async () => {
        const seen: unknown[] = [];
        const opened: string[] = [];
        const request: AuthedFetch = (path, init) => {
            seen.push({ path, method: init?.method, json: init?.json });
            return Promise.resolve(json(200, { url: LAUNCH }));
        };
        const open: OpenPluginSession = (url) => {
            opened.push(url);
            return Promise.resolve({ status: 200, body: { factory: true, api: 1 } });
        };
        expect(await check(request, open)).toBe('found');
        expect(seen).toEqual([{ path: FACTORY_LAUNCH_PATH, method: 'POST', json: { next: FACTORY_STATUS_PATH } }]);
        expect(opened).toEqual([LAUNCH]);
        expect(FACTORY_LAUNCH_PATH).toBe('/api/plugins/factory/launch');
        expect(FACTORY_STATUS_PATH).toBe('/api/status');
    });

    it('the launch handler’s own refusals say the workspace has no Factory for this person', async () => {
        for (const code of [404, 403, 400]) {
            expect(await check(reply(code))).toBe('missing');
        }
    });

    it('any other launch answer says nothing about the install: failed, never missing', async () => {
        for (const code of [401, 415, 429, 500, 502, 503]) {
            expect(await check(reply(code))).toBe('failed');
        }
        const offline: AuthedFetch = () => Promise.reject(new NetworkError(ORIGIN, new Error('down')));
        expect(await check(offline)).toBe('failed');
    });

    it('opens only a launch URL on the plugin’s sign-in handoff, over https', async () => {
        let opened = 0;
        const open: OpenPluginSession = () => {
            opened += 1;
            return Promise.resolve({ status: 200, body: { factory: true, api: 1 } });
        };
        for (const body of [
            {},
            { url: 4 },
            { url: 'not a url' },
            { url: 'http://app-factory.w.example/__cb/auth?code=a' },
            { url: 'https://app-factory.w.example/api/status' },
            { url: 'https://user:pw@app-factory.w.example/__cb/auth?code=a' },
            { url: 'javascript:alert(1)' },
        ]) {
            expect(await check(() => Promise.resolve(json(200, body)), open)).toBe('failed');
        }
        expect(opened).toBe(0);
        expect(launchUrl({ url: LAUNCH }, ORIGIN)).toBe(LAUNCH);
        // A developer's own workspace over plain http may launch a plugin over plain http.
        expect(launchUrl({ url: 'http://factory.localhost:4310/__cb/auth?code=a' }, 'http://127.0.0.1:4310')).toBe(
            'http://factory.localhost:4310/__cb/auth?code=a',
        );
    });

    it('reads /api/status as the plugin documents it', () => {
        expect(statusCheck({ status: 200, body: { factory: true, api: 1 } })).toBe('found');
        expect(statusCheck({ status: 200, body: { factory: true, api: 2 } })).toBe('found');
        expect(statusCheck({ status: 200, body: { factory: true, api: 0 } })).toBe('too-old');
        expect(statusCheck({ status: 200, body: { factory: 'yes', api: 1 } })).toBe('too-old');
        expect(statusCheck({ status: 200, body: null })).toBe('failed');
        // A plugin from before /api/status, after a launch that worked.
        expect(statusCheck({ status: 404, body: null })).toBe('too-old');
        expect(statusCheck({ status: 403, body: { error: 'not_owner' } })).toBe('not-member');
        expect(statusCheck({ status: 403, body: { error: 'no_owner' } })).toBe('not-set-up');
        expect(statusCheck({ status: 403, body: { error: 'other' } })).toBe('missing');
        for (const code of [401, 500, 502]) {
            expect(statusCheck({ status: code, body: null })).toBe('failed');
        }
    });

    it('a plugin that can’t be opened is failed', async () => {
        expect(await check(launched, () => Promise.reject(new Error('The page didn’t load.')))).toBe('failed');
    });

    it('a stalled answer is failed after the timeout, not missing', async () => {
        expect(await check(stalled, member, undefined, 20)).toBe('failed');
        const stalledPage: OpenPluginSession = (_url, signal) =>
            new Promise((_resolve, reject) => {
                signal.addEventListener('abort', () => reject(new AbortedError(LAUNCH, undefined)));
            });
        expect(await check(launched, stalledPage, undefined, 20)).toBe('failed');
    });

    it('the person going back rejects with AbortedError', async () => {
        const back = new AbortController();
        const pending = check(stalled, member, back.signal, 5000);
        back.abort();
        await expect(pending).rejects.toBeInstanceOf(AbortedError);
    });
});

describe('the Factory plugin guard', () => {
    const staged = { workspaceName: 'Ingenio', origin: ORIGIN, request: reply(200) } as unknown as StagedSignIn;
    const guard = (found: Awaited<ReturnType<typeof checkFactoryPlugin>>) =>
        pluginGuard(member, () => Promise.resolve(found));

    it('lets a workspace with the plugin go on, leaving the status idle', async () => {
        expect(await guard('found')(staged)).toBeNull();
        expect(pluginState.get().status).toEqual({ kind: 'idle' });
    });

    it('stops a workspace without it: nobody is signed in, and the stop names the workspace and why', async () => {
        for (const reason of ['missing', 'not-member', 'not-set-up', 'too-old'] as const) {
            expect(await guard(reason)(staged)).toEqual({ kind: 'not-signed-in', status: null, code: null });
            expect(pluginState.get().status).toEqual({ kind: 'stopped', workspace: 'Ingenio', reason });
        }
    });

    it('hands the check the staged session, its origin and the way to open the plugin', async () => {
        const seen: unknown[] = [];
        await pluginGuard(member, (deps) => {
            seen.push(deps);
            return Promise.resolve('found');
        })(staged);
        expect(seen).toEqual([{ request: staged.request, origin: ORIGIN, open: member }]);
    });

    it('a check a newer one replaced publishes nothing, and its sign-in goes no further', async () => {
        const answers: Array<(found: Awaited<ReturnType<typeof checkFactoryPlugin>>) => void> = [];
        const g = pluginGuard(member, () => new Promise((resolve) => answers.push(resolve)));
        const first = g(staged);
        const second = g({ ...staged, workspaceName: 'Acme' } as StagedSignIn);
        expect(pluginState.get().status).toEqual({ kind: 'checking', workspace: 'Acme' });
        answers[0]!('failed');
        expect(await first).toEqual({ kind: 'unreachable', status: null, code: null });
        // The newer check still shows.
        expect(pluginState.get().status).toEqual({ kind: 'checking', workspace: 'Acme' });
        answers[1]!('not-member');
        expect(await second).toEqual({ kind: 'not-signed-in', status: null, code: null });
        expect(pluginState.get().status).toEqual({ kind: 'stopped', workspace: 'Acme', reason: 'not-member' });
        pluginState.reset();
    });

    it('an answer that comes after the person went back publishes no stop', async () => {
        pluginState.reset();
        const back = new AbortController();
        // The real check: /api/status says not_owner, and the person goes back before it is read.
        const open: OpenPluginSession = () => {
            back.abort();
            return Promise.resolve({ status: 403, body: { error: 'not_owner' } });
        };
        await expect(
            pluginGuard(open)({ ...staged, request: launched } as StagedSignIn, back.signal),
        ).rejects.toBeInstanceOf(AbortedError);
        expect(pluginState.get().status).toEqual({ kind: 'idle' });
    });

    it('the person going back after the check answered, before the guard resumes, clears the check and stops', async () => {
        pluginState.reset();
        for (const reason of ['missing', 'not-member', 'not-set-up', 'too-old'] as const) {
            const back = new AbortController();
            // The abort runs in a continuation registered before the guard's own, so the signal is gone when it resumes.
            const answer = Promise.resolve(reason);
            void answer.then(() => back.abort());
            await expect(pluginGuard(member, () => answer)(staged, back.signal)).rejects.toBeInstanceOf(AbortedError);
            expect(pluginState.get().status).toEqual({ kind: 'idle' });
        }
    });

    it('the check itself throws AbortedError when the signal went while its answer came', async () => {
        const back = new AbortController();
        const open: OpenPluginSession = () => {
            back.abort();
            return Promise.resolve({ status: 200, body: { factory: true, api: 1 } });
        };
        await expect(check(launched, open, back.signal)).rejects.toBeInstanceOf(AbortedError);
    });

    it('words each stop for the workspace, never the server’s text', () => {
        expect(stopCopy('missing', 'Ingenio').title).toBe('Ingenio doesn’t have Factory');
        expect(stopCopy('not-member', 'Ingenio').title).toBe('You’re not in Ingenio’s Factory yet');
        expect(stopCopy('not-set-up', 'Ingenio').title).toBe('Factory isn’t set up in Ingenio yet');
        expect(stopCopy('too-old', 'Ingenio').title).toBe('Ingenio’s Factory needs an update');
    });

    it('a check that couldn’t answer refuses as unreachable, with no stop', async () => {
        expect(await guard('failed')(staged)).toEqual({ kind: 'unreachable', status: null, code: null });
        expect(pluginState.get().status).toEqual({ kind: 'idle' });
    });

    it('Switch workspace clears the stop and counts a reset, which starts the sign-in screens over', () => {
        const state = createPluginState();
        const heard: number[] = [];
        state.subscribe(() => heard.push(state.get().resets));
        state.set({ kind: 'stopped', workspace: 'Ingenio', reason: 'missing' });
        state.reset();
        expect(state.get()).toEqual({ status: { kind: 'idle' }, resets: 1 });
        expect(heard).toEqual([0, 1]);
    });
});

describe('the plugin check’s native open', () => {
    const PLUGIN = new URL(LAUNCH).origin;
    type Sent = { url: string; method: string; headers: Record<string, string>; credentials: string; redirect: string };
    /** A fetch that answers the handoff with `handoff` and `/api/status` with `status`, keeping what was sent. */
    const plugin = (handoff: () => Response, status: () => Response = () => json(200, { factory: true, api: 1 })) => {
        const sent: Sent[] = [];
        const fetch = ((url: string, init: Sent & { signal: AbortSignal }) => {
            sent.push({
                url,
                method: init.method,
                headers: init.headers,
                credentials: init.credentials,
                redirect: init.redirect,
            });
            if (init.signal.aborted) {
                return Promise.reject(new Error('aborted'));
            }
            return Promise.resolve(url === LAUNCH ? handoff() : status());
        }) as unknown as FetchFunction;
        return { sent, fetch };
    };
    const taken = () =>
        new Response(null, {
            status: 303,
            headers: [
                ['location', '/api/status'],
                ['set-cookie', 'other=1; Path=/'],
                ['set-cookie', '__Host-cb_app=s3ss; Path=/; Secure; HttpOnly'],
            ],
        });
    const open = (fetch: FetchFunction, timeoutMs?: number) =>
        nativePluginOpener({ fetch, userAgent: 'Socio-test/1', ...(timeoutMs === undefined ? {} : { timeoutMs }) });

    it('redeems the launch URL with redirects off, then asks /api/status with the plugin’s own cookie alone', async () => {
        const { sent, fetch } = plugin(taken);
        await expect(open(fetch)(LAUNCH, new AbortController().signal)).resolves.toEqual({
            status: 200,
            body: { factory: true, api: 1 },
        });
        expect(sent.map(({ url, headers }) => [url, headers.cookie ?? null])).toEqual([
            [LAUNCH, null],
            [`${PLUGIN}/api/status`, '__Host-cb_app=s3ss'],
        ]);
        for (const each of sent) {
            expect(each).toMatchObject({ method: 'GET', credentials: 'omit', redirect: 'manual' });
            expect(each.headers['user-agent']).toBe('Socio-test/1');
        }
        // Nothing of one check is kept for the next: its handoff goes with no cookie again.
        await open(fetch)(LAUNCH, new AbortController().signal);
        expect(sent[2]!.headers.cookie).toBeUndefined();
    });

    it('gives /api/status’s refusals to the check as they are', async () => {
        const { fetch } = plugin(taken, () => json(403, { error: 'not_owner' }));
        const answer = await open(fetch)(LAUNCH, new AbortController().signal);
        expect(statusCheck(answer)).toBe('not-member');
        const { fetch: old } = plugin(taken, () => new Response('Not found', { status: 404 }));
        expect(statusCheck(await open(old)(LAUNCH, new AbortController().signal))).toBe('too-old');
    });

    it('asks nothing more when the handoff isn’t taken, and the check says failed', async () => {
        for (const handoff of [
            () => new Response('no', { status: 400 }),
            () => new Response(null, { status: 303, headers: { location: '/api/status' } }),
            () => new Response('', { status: 200, headers: { 'set-cookie': '__Host-cb_app=s3ss; Path=/' } }),
        ]) {
            const { sent, fetch } = plugin(handoff);
            await expect(open(fetch)(LAUNCH, new AbortController().signal)).rejects.toThrow();
            expect(sent).toHaveLength(1);
            expect(await check(launched, open(fetch))).toBe('failed');
        }
    });

    it('a stalled answer is no answer past the deadline; the person going back is AbortedError', async () => {
        const stalled = ((_url: string, init: { signal: AbortSignal }) =>
            new Promise((_resolve, reject) => {
                init.signal.addEventListener('abort', () => reject(new Error('aborted')));
            })) as unknown as FetchFunction;
        await expect(open(stalled, 5)(LAUNCH, new AbortController().signal)).rejects.toBeInstanceOf(NetworkError);
        const back = new AbortController();
        const going = open(stalled)(LAUNCH, back.signal);
        back.abort();
        await expect(going).rejects.toBeInstanceOf(AbortedError);
    });
});

describe('the server’s launch flow, present in its source', () => {
    // Source-presence checks only, not a run of the server: they show the routes the app calls are there, not how
    // they behave (the server's own tests hold the redirect, the code's single use and the cookie's attributes).
    const read = (path: string) => readFileSync(join(__dirname, '../../../../', path), 'utf8');

    it('has the launch route, open to people as well as admins', () => {
        const routes = read('src/server/plugins/routes.ts');
        expect(routes).toContain("app.post('/plugins/:id/launch'");
        expect(routes).toContain("rest[0] === 'launch'");
    });

    it('has the plugin origin’s /__cb/auth handoff, which sets the plugin session cookie', () => {
        const proxy = read('src/server/apps/proxy.ts');
        expect(proxy).toContain("url.pathname === '/__cb/auth' && c.req.method === 'GET'");
        expect(proxy).toContain("'set-cookie': pluginSessionCookie(settings, session.value, session.maxAgeSeconds)");
    });
});
