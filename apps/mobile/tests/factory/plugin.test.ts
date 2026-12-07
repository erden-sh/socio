import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { createPluginState, pluginGuard, pluginState } from '../../src/factory/plugin-gate';
import { scannedLinkOpener } from '../../src/factory/scanned-link';
import type { AuthedFetch } from '../../src/net/authed-fetch';
import { AbortedError, NetworkError } from '../../src/net/errors';
import { checkFactoryPlugin, FACTORY_PLUGIN_STATUS_PATH } from '../../src/net/factory/plugin';
import type { StagedSignIn } from '../../src/net/sign-in';

const reply =
    (status: number): AuthedFetch =>
    () =>
        Promise.resolve(new Response('{}', { status }));

describe('the Factory plugin check', () => {
    it('asks the one status route, by GET', async () => {
        const seen: Array<{ path: string; method: string | undefined }> = [];
        const request: AuthedFetch = (path, init) => {
            seen.push({ path, method: init?.method });
            return Promise.resolve(new Response('{}', { status: 200 }));
        };
        expect(await checkFactoryPlugin(request)).toBe('found');
        expect(seen).toEqual([{ path: FACTORY_PLUGIN_STATUS_PATH, method: 'GET' }]);
        expect(FACTORY_PLUGIN_STATUS_PATH).toBe('/api/plugins/factory/data/status');
        // A plugin data route (src/server/plugins/routes.ts), never the admin-only rest of /api/plugins.
        expect(FACTORY_PLUGIN_STATUS_PATH).toMatch(/^\/api\/plugins\/[^/]+\/data\//);
    });

    it('says missing for a 404 and for a 403 (the server answers 403 for a plugin that is not installed too)', async () => {
        expect(await checkFactoryPlugin(reply(404))).toBe('missing');
        expect(await checkFactoryPlugin(reply(403))).toBe('missing');
    });

    it('can’t-say answers are failed, never missing: server errors, other statuses, offline', async () => {
        for (const status of [401, 429, 500, 502, 503]) {
            expect(await checkFactoryPlugin(reply(status))).toBe('failed');
        }
        const offline: AuthedFetch = () => Promise.reject(new NetworkError('https://w.example', new Error('down')));
        expect(await checkFactoryPlugin(offline)).toBe('failed');
    });

    it('a stalled answer is failed after the timeout, not missing', async () => {
        const stalled: AuthedFetch = (_path, init) =>
            new Promise((_resolve, reject) => {
                init?.signal?.addEventListener('abort', () => reject(new AbortedError('https://w.example', undefined)));
            });
        expect(await checkFactoryPlugin(stalled, undefined, 20)).toBe('failed');
    });

    it('the person going back rejects with AbortedError', async () => {
        const stalled: AuthedFetch = (_path, init) =>
            new Promise((_resolve, reject) => {
                init?.signal?.addEventListener('abort', () => reject(new AbortedError('https://w.example', undefined)));
            });
        const back = new AbortController();
        const pending = checkFactoryPlugin(stalled, back.signal, 5000);
        back.abort();
        await expect(pending).rejects.toBeInstanceOf(AbortedError);
    });
});

describe('the Factory plugin guard', () => {
    const staged = { workspaceName: 'Ingenio', request: reply(200) } as unknown as StagedSignIn;
    const guard = (found: Awaited<ReturnType<typeof checkFactoryPlugin>>) => pluginGuard(() => Promise.resolve(found));

    it('lets a workspace with the plugin go on, leaving the status idle', async () => {
        expect(await guard('found')(staged)).toBeNull();
        expect(pluginState.get().status).toEqual({ kind: 'idle' });
    });

    it('stops a workspace without it: nobody is signed in, and the stop names the workspace', async () => {
        expect(await guard('missing')(staged)).toEqual({ kind: 'not-signed-in', status: null, code: null });
        expect(pluginState.get().status).toEqual({ kind: 'stopped', workspace: 'Ingenio' });
    });

    it('a check that couldn’t answer refuses as unreachable, with no stop', async () => {
        expect(await guard('failed')(staged)).toEqual({ kind: 'unreachable', status: null, code: null });
        expect(pluginState.get().status).toEqual({ kind: 'idle' });
    });

    it('Switch workspace clears the stop and counts a reset, which starts the sign-in screens over', () => {
        const state = createPluginState();
        const heard: number[] = [];
        state.subscribe(() => heard.push(state.get().resets));
        state.set({ kind: 'stopped', workspace: 'Ingenio' });
        state.reset();
        expect(state.get()).toEqual({ status: { kind: 'idle' }, resets: 1 });
        expect(heard).toEqual([0, 1]);
    });
});

describe('the QR scanner’s hand-off', () => {
    it('holds a workspace link for the first screen and says nothing', () => {
        const noticed: string[] = [];
        const held: string[] = [];
        scannedLinkOpener({
            receive: (url) => {
                held.push(url);
                return true;
            },
            notice: (title) => noticed.push(title),
        })('https://link.example/w/ingenio.socio.app');
        expect(held).toEqual(['https://link.example/w/ingenio.socio.app']);
        expect(noticed).toEqual([]);
    });

    it('tells the person when the code is not a workspace link (an Add a device or invite code)', () => {
        const noticed: string[] = [];
        scannedLinkOpener({ receive: () => false, notice: (title) => noticed.push(title) })(
            'https://link.example/d/abc',
        );
        expect(noticed).toEqual(['That code isn’t for Factory']);
    });
});

describe('the server’s plugin routes, read as the app depends on them', () => {
    // A source check, not a run of the router: the router is the server's own, outside this app.
    const routes = readFileSync(join(__dirname, '../../../../src/server/plugins/routes.ts'), 'utf8');

    it('mounts a plugin’s data routes at /plugins/:id/data/*, answering 403 and 404 as the check reads them', () => {
        expect(routes).toContain("app.all('/plugins/:id/data/*'");
        expect(routes).toContain("code: 'plugins.use_forbidden' }, 403");
        expect(routes).toContain("code: 'plugins.no_data_routes' }, 404");
        expect(
            FACTORY_PLUGIN_STATUS_PATH.replace('/api', '').replace(
                /^\/plugins\/[^/]+\/data\/.*$/,
                '/plugins/:id/data/*',
            ),
        ).toBe('/plugins/:id/data/*');
    });

    it('keeps the rest of /plugins for admins, which a member’s check must never reach', () => {
        expect(routes).toContain("app.use('/plugins', requireAdmin);");
        expect(routes).toContain('Everything but launch, data and actor is the admin');
    });
});
