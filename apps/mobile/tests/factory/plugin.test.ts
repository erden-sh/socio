import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { createPluginState, pluginGuard, pluginState } from '../../src/factory/plugin-gate';
import { scannedLinkOpener } from '../../src/factory/scanned-link';
import type { AuthedFetch } from '../../src/net/authed-fetch';
import { AbortedError, NetworkError } from '../../src/net/errors';
import { checkFactoryPlugin, FACTORY_PLUGIN_ID, pluginsOf, WORKSPACE_VIEW_PATH } from '../../src/net/factory/plugin';
import type { StagedSignIn } from '../../src/net/sign-in';

const view = (plugins: unknown) => JSON.stringify({ user: { id: 'u' }, conversations: [], plugins });
const reply =
    (status: number, body = '{}'): AuthedFetch =>
    () =>
        Promise.resolve(new Response(body, { status }));
const stalled: AuthedFetch = (_path, init) =>
    new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new AbortedError('https://w.example', undefined)));
    });

describe('the Factory plugin check', () => {
    it('reads the person’s own workspace view, by GET', async () => {
        const seen: Array<{ path: string; method: string | undefined }> = [];
        const request: AuthedFetch = (path, init) => {
            seen.push({ path, method: init?.method });
            return Promise.resolve(new Response(view([{ id: 'factory' }]), { status: 200 }));
        };
        expect(await checkFactoryPlugin(request)).toBe('found');
        expect(seen).toEqual([{ path: WORKSPACE_VIEW_PATH, method: 'GET' }]);
        expect(WORKSPACE_VIEW_PATH).toBe('/api/workspace');
        expect(FACTORY_PLUGIN_ID).toBe('factory');
    });

    it('found when the list has Factory among others; missing when it has not, or lists none', async () => {
        expect(
            await checkFactoryPlugin(reply(200, view([{ id: 'calendar' }, { id: 'factory', mode: 'service' }]))),
        ).toBe('found');
        expect(await checkFactoryPlugin(reply(200, view([{ id: 'calendar' }])))).toBe('missing');
        expect(await checkFactoryPlugin(reply(200, view([])))).toBe('missing');
        // A plugin whose id merely contains the word is not it.
        expect(await checkFactoryPlugin(reply(200, view([{ id: 'factory-tools' }])))).toBe('missing');
    });

    it('an answer that is not a workspace view with a plugin list is failed, never missing', async () => {
        for (const body of ['not json', '{}', '[]', 'null', JSON.stringify({ plugins: 'factory' }), '']) {
            expect(await checkFactoryPlugin(reply(200, body))).toBe('failed');
        }
    });

    it('can’t-say answers are failed, never missing: any non-200 status, offline', async () => {
        for (const status of [401, 403, 404, 429, 500, 502, 503]) {
            expect(await checkFactoryPlugin(reply(status, view([{ id: 'factory' }])))).toBe('failed');
        }
        const offline: AuthedFetch = () => Promise.reject(new NetworkError('https://w.example', new Error('down')));
        expect(await checkFactoryPlugin(offline)).toBe('failed');
    });

    it('a stalled answer is failed after the timeout, not missing', async () => {
        expect(await checkFactoryPlugin(stalled, undefined, 20)).toBe('failed');
    });

    it('the person going back rejects with AbortedError', async () => {
        const back = new AbortController();
        const pending = checkFactoryPlugin(stalled, back.signal, 5000);
        back.abort();
        await expect(pending).rejects.toBeInstanceOf(AbortedError);
    });

    it('reads the plugin ids from the list, ignoring entries without one', () => {
        expect(pluginsOf({ plugins: [{ id: 'a' }, { name: 'x' }, null, 4, { id: 7 }, { id: 'b' }] })).toEqual([
            'a',
            'b',
        ]);
        expect(pluginsOf({ plugins: 'a' })).toBeNull();
        expect(pluginsOf(null)).toBeNull();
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

describe('the server’s workspace view, read as the app depends on it', () => {
    // A source check, not a run of the server: the view and the plugin service are the server's own, outside this app.
    const read = (path: string) => readFileSync(join(__dirname, '../../../../', path), 'utf8');

    it('lists, in the workspace view, the installed plugins this person may open', () => {
        expect(read('src/server/workspace/views.ts')).toContain('plugins: sources.plugins.launcher(user)');
        expect(read('src/server/composition/workspace.ts')).toContain(
            'plugins: { launcher: (person) => plugins().launcher(person) }',
        );
    });

    it('lists service plugins too, by audience, not only the bundled ones', () => {
        const service = read('src/server/plugins/service.ts');
        expect(service).toContain('launcher(person: User): PluginLauncherEntry[]');
        expect(service).toContain('.filter((row) => this.mayUse(row, person))');
        expect(service).toContain("row.mode === 'bundled' ? '' : this.origin(row.id)");
    });
});
