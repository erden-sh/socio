import { afterEach, describe, expect, it, vi } from 'vitest';

import { admitWorkspace, pluginState } from '../../src/factory/plugin-gate';
import { retireAccess } from '../../src/factory/retire-access';
import type { AuthedFetch } from '../../src/net/authed-fetch';
import { AbortedError } from '../../src/net/errors';
import type { checkFactoryPlugin, PluginCheck } from '../../src/net/factory/plugin';

// The way up from the Cloudflare Access builds (socio-78 6b-2): what they left goes, and a workspace an earlier
// build kept is checked as its screens open. The root's part, each starting state a phone can be in, is
// tests/factory/app-root.test.ts.

const request = (() => Promise.reject(new Error('unused'))) as unknown as AuthedFetch;
const open = () => Promise.reject(new Error('unused'));
const KEPT = { request, origin: 'https://acme.example.com', open, workspace: 'Acme' };
const answering =
    (found: PluginCheck): typeof checkFactoryPlugin =>
    () =>
        Promise.resolve(found);

afterEach(() => {
    pluginState.reset();
});

describe('clearing what the Access sign-in left', () => {
    it('clears every web view store, and a failure only warns', async () => {
        const clear = vi.fn(() => Promise.resolve(true));
        await retireAccess(clear);
        expect(clear).toHaveBeenCalledTimes(1);
        const warn = vi.fn();
        await expect(retireAccess(() => Promise.reject(new Error('no context')), warn)).resolves.toBeUndefined();
        expect(warn).toHaveBeenCalledTimes(1);
    });
});

describe('checking a workspace already on the phone', () => {
    it('lets one with Factory go on, with no cover', async () => {
        await expect(admitWorkspace(KEPT, new AbortController().signal, answering('found'))).resolves.toBe('found');
        expect(pluginState.get().status).toEqual({ kind: 'idle' });
    });

    it('stops one whose Factory turns the person away, naming the workspace, with a way out', async () => {
        for (const reason of ['missing', 'not-member', 'not-set-up', 'too-old'] as const) {
            await admitWorkspace(KEPT, new AbortController().signal, answering(reason));
            expect(pluginState.get().status).toEqual({ kind: 'stopped', workspace: 'Acme', reason });
            pluginState.reset();
        }
    });

    it('says nothing when the plugin can’t be reached: the screens say so themselves', async () => {
        await expect(admitWorkspace(KEPT, new AbortController().signal, answering('failed'))).resolves.toBe('failed');
        expect(pluginState.get().status).toEqual({ kind: 'idle' });
    });

    it('publishes nothing once its screens closed, whenever the answer comes', async () => {
        const gone = new AbortController();
        let answer!: (found: PluginCheck) => void;
        const late: typeof checkFactoryPlugin = () => new Promise((resolve) => (answer = resolve));
        const asked = admitWorkspace(KEPT, gone.signal, late);
        gone.abort();
        answer('missing');
        await expect(asked).resolves.toBeNull();
        const back = new AbortController();
        back.abort();
        await expect(
            admitWorkspace(KEPT, back.signal, () => Promise.reject(new AbortedError(KEPT.origin, undefined))),
        ).resolves.toBeNull();
        expect(pluginState.get().status).toEqual({ kind: 'idle' });
    });
});
