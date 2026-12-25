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
import { createProbeHost, onOrigin, probeScript, readProbeMessage } from '../../src/net/factory/plugin-probe';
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

    it('a web view that can’t load the page is failed', async () => {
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

    it('hands the check the staged session, its origin and the web view', async () => {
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

describe('the plugin check’s web view', () => {
    const ids = () => {
        let n = 0;
        return () => `probe-${++n}`;
    };

    it('asks /api/status from inside the page, with its cookie, and reads only its own probe’s answer', () => {
        const script = probeScript('probe-1');
        expect(script).toContain('"/api/status"');
        expect(script).toContain("credentials: 'same-origin'");
        expect(
            readProbeMessage(JSON.stringify({ probe: 'probe-1', status: 200, body: '{"factory":true}' }), 'probe-1'),
        ).toEqual({ status: 200, body: { factory: true } });
        expect(readProbeMessage(JSON.stringify({ probe: 'probe-1', status: 403, body: 'nope' }), 'probe-1')).toEqual({
            status: 403,
            body: null,
        });
        expect(readProbeMessage(JSON.stringify({ probe: 'probe-2', status: 200, body: '{}' }), 'probe-1')).toBeNull();
        expect(readProbeMessage('not json', 'probe-1')).toBeNull();
        expect(readProbeMessage(JSON.stringify({ probe: 'probe-1', error: 'down' }), 'probe-1')).toEqual({
            error: 'down',
        });
    });

    const runScript = async (fetch: (url: string, init: unknown) => Promise<unknown>) => {
        const posted: unknown[] = [];
        const window = { ReactNativeWebView: { postMessage: (data: string) => posted.push(JSON.parse(data)) } };
        const calls: unknown[] = [];
        const stub = (url: string, init: unknown) => {
            calls.push({ url, init });
            return fetch(url, init);
        };
        // The script as the web view runs it, with the page's fetch and the bridge stubbed.
        // oxlint-disable-next-line typescript/no-implied-eval -- runs the generated page script under test
        new Function('window', 'fetch', probeScript('probe-1'))(window, stub);
        await new Promise((resolve) => setTimeout(resolve, 0));
        return { posted, calls };
    };

    it('runs in the page: asks /api/status with its cookie and posts the status and body', async () => {
        const { posted, calls } = await runScript(() =>
            Promise.resolve({ status: 403, text: () => Promise.resolve('{"error":"not_owner"}') }),
        );
        expect(calls).toEqual([
            {
                url: '/api/status',
                init: { credentials: 'same-origin', redirect: 'manual', headers: { accept: 'application/json' } },
            },
        ]);
        expect(posted).toEqual([{ probe: 'probe-1', status: 403, body: '{"error":"not_owner"}' }]);
        expect(readProbeMessage(JSON.stringify(posted[0]), 'probe-1')).toEqual({
            status: 403,
            body: { error: 'not_owner' },
        });
    });

    it('runs in the page: a request that fails posts its error', async () => {
        const { posted } = await runScript(() => Promise.reject(new Error('offline')));
        expect(posted).toEqual([{ probe: 'probe-1', error: 'offline' }]);
    });

    it('stays on the plugin’s origin', () => {
        expect(onOrigin(`${new URL(LAUNCH).origin}/api/status`, new URL(LAUNCH).origin)).toBe(true);
        expect(onOrigin('https://elsewhere.example/', new URL(LAUNCH).origin)).toBe(false);
        expect(onOrigin('nonsense', new URL(LAUNCH).origin)).toBe(false);
    });

    it('holds one probe until its answer, then shows none', async () => {
        const host = createProbeHost(ids());
        const heard: Array<string | null> = [];
        host.subscribe(() => heard.push(host.current()?.id ?? null));
        const answer = host.open(LAUNCH, new AbortController().signal);
        expect(host.current()).toEqual({ id: 'probe-1', url: LAUNCH, origin: 'https://app-factory.w.example' });
        host.message('probe-1', JSON.stringify({ probe: 'probe-1', status: 200, body: '{"api":1}' }));
        await expect(answer).resolves.toEqual({ status: 200, body: { api: 1 } });
        expect(host.current()).toBeNull();
        expect(heard).toEqual(['probe-1', null]);
    });

    it('a page that fails, a newer probe and the signal each end it', async () => {
        const host = createProbeHost(ids());
        const failed = host.open(LAUNCH, new AbortController().signal);
        host.fail('probe-1', 'The page didn’t load.');
        await expect(failed).rejects.toThrow('The page didn’t load.');

        const first = host.open(LAUNCH, new AbortController().signal);
        const second = host.open(LAUNCH, new AbortController().signal);
        await expect(first).rejects.toThrow('Another check started.');
        // A late answer to the first changes nothing.
        host.message('probe-2', JSON.stringify({ probe: 'probe-2', status: 200, body: '{}' }));
        host.message('probe-3', JSON.stringify({ probe: 'probe-3', status: 200, body: '{}' }));
        await expect(second).resolves.toEqual({ status: 200, body: {} });

        const back = new AbortController();
        const going = host.open(LAUNCH, back.signal);
        back.abort();
        await expect(going).rejects.toBeInstanceOf(AbortedError);
        expect(host.current()).toBeNull();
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
