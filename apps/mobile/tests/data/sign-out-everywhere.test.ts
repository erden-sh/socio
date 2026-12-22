import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { type Store, workspaceKeyName } from '../../src/data';
import { createSignOutEverywhere, revokeEverywhere, revokeSessions } from '../../src/data/sign-out-everywhere';
import { createAuthedFetch } from '../../src/net/authed-fetch';
import { openCookieJar } from '../../src/net/cookie-jar';
import { NetworkError } from '../../src/net/errors';
import { addWorkspace, type AddedWorkspace, launch, phone, type Phone } from '../helpers/store';
import { answer, fakeFetch, ORIGIN, SESSION, sentHeaders, sessionSetCookie } from '../net/helpers';

// Sign out everywhere (src/data/sign-out-everywhere.ts): the revoke goes on the stored session's
// cookie alone, through a jar in memory with its own timeout, so the scope closing or a 401
// elsewhere can't drop its answer; on a 2xx alone this phone signs out, exactly once, after any
// sign-out already running; with no answer or a refusal nothing changes here.

const TOKEN = 'session-token-1';
const deps = (respond: Parameters<typeof fakeFetch>[0]) => {
    const wire = fakeFetch(respond);
    return { wire, deps: { fetch: wire, userAgent: 'Socio/0.1 (test)' } };
};

let device: Phone;
beforeEach(() => {
    device = phone(mkdtempSync(join(tmpdir(), 'socio-everywhere-')));
});
afterEach(() => {
    rmSync(device.root, { recursive: true, force: true });
});

async function signedIn(store: Store): Promise<AddedWorkspace> {
    const workspace = await addWorkspace(store, ORIGIN, 'seed-user-001');
    const jar = await openCookieJar({ origin: ORIGIN, store: store.keys.slot(workspaceKeyName(workspace.id, 'jar')) });
    await jar.apply(new URL('/api/auth/sign-in/email', ORIGIN), [sessionSetCookie(TOKEN)], null);
    await jar.close();
    await store.registry.setActive(workspace.id);
    return workspace;
}

describe('the revoke', () => {
    it('posts {} to revoke-sessions with the stored session cookie alone, and leaves the stored jar', async () => {
        const { store } = await launch(device);
        const workspace = await signedIn(store);
        const before = await store.keys.read(workspaceKeyName(workspace.id, 'jar'));
        const { wire, deps: revokeDeps } = deps(() => answer(200, { body: { status: true } }));
        expect(await revokeEverywhere(store, workspace.id, revokeDeps)).toBe('revoked');
        expect(wire.calls.map((call) => [call.url, call.init.method, call.init.body])).toEqual([
            [`${ORIGIN}/api/auth/revoke-sessions`, 'POST', '{}'],
        ]);
        expect(sentHeaders(wire.calls[0]).cookie).toBe(`${SESSION}=${TOKEN}`);
        expect(await store.keys.read(workspaceKeyName(workspace.id, 'jar'))).toBe(before);
    });

    it('takes its answer while the scope closes and a 401 session_ended arrives on the scope’s fetch', async () => {
        const { store } = await launch(device);
        const workspace = await signedIn(store);
        let release!: (response: Response) => void;
        const { deps: revokeDeps } = deps(
            () =>
                new Promise<Response>((resolve) => {
                    release = resolve;
                }),
        );
        const revoking = revokeEverywhere(store, workspace.id, revokeDeps);
        await vi.waitFor(() => expect(release).toBeTypeOf('function'));
        // The scope's own fetch, as the scope holds it: a 401 session_ended, then its dispose.
        const jar = await openCookieJar({
            origin: ORIGIN,
            store: store.keys.slot(workspaceKeyName(workspace.id, 'jar')),
        });
        const scopeStop = new AbortController();
        const ended = vi.fn();
        const scopeFetch = createAuthedFetch({
            origin: ORIGIN,
            jar,
            fetch: fakeFetch(() => answer(401, { body: { code: 'session_ended' } })),
            userAgent: 'Socio/0.1 (test)',
            signal: scopeStop.signal,
            onUnauthorized: ended,
        });
        const refused = await scopeFetch('/api/state');
        expect(refused.status).toBe(401);
        scopeStop.abort();
        await jar.close();
        release(answer(200, { body: { status: true } }));
        expect(await revoking).toBe('revoked');
    });

    it('is refused on any answer but a 2xx, a 401 included, and sends nothing without a session', async () => {
        const session = { origin: ORIGIN, cookie: { name: SESSION, value: TOKEN } };
        for (const status of [401, 403, 500]) {
            const { deps: revokeDeps } = deps(() => answer(status, { body: {} }));
            expect(await revokeSessions(session, revokeDeps), String(status)).toBe('refused');
        }
        const { store } = await launch(device);
        const workspace = await addWorkspace(store, ORIGIN, 'seed-user-001');
        const { wire, deps: revokeDeps } = deps(() => answer(200));
        expect(await revokeEverywhere(store, workspace.id, revokeDeps)).toBe('refused');
        expect(wire.calls).toEqual([]);
    });

    it('is unanswered with no answer, or none within its own timeout', async () => {
        const session = { origin: ORIGIN, cookie: { name: SESSION, value: TOKEN } };
        const offline = deps(() => Promise.reject(new NetworkError(`${ORIGIN}/api/auth/revoke-sessions`)));
        expect(await revokeSessions(session, offline.deps)).toBe('unanswered');
        const silent = deps(
            (_url, init) =>
                new Promise<Response>((_resolve, reject) => {
                    init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
                }),
        );
        expect(await revokeSessions(session, silent.deps, 20)).toBe('unanswered');
    });
});

describe('the run', () => {
    function runner(revoke: () => Promise<'revoked' | 'refused' | 'unanswered'>) {
        const signOut = vi.fn(async (_id: string) => undefined);
        const present = vi.fn(async (_id: string) => true);
        let free: () => void = () => undefined;
        let busy = false;
        const whenFree = vi.fn(
            () =>
                new Promise<void>((resolve) => {
                    if (!busy) {
                        resolve();
                        return;
                    }
                    free = resolve;
                }),
        );
        const run = createSignOutEverywhere({ revoke, whenFree, present, signOut });
        return {
            run,
            signOut,
            present,
            whenFree,
            hold: () => {
                busy = true;
            },
            release: () => {
                busy = false;
                free();
            },
        };
    }

    it('signs this phone out once after a 2xx', async () => {
        const r = runner(async () => 'revoked');
        expect(await r.run('ws-1')).toBe('signed-out');
        expect(r.signOut.mock.calls).toEqual([['ws-1']]);
    });

    it('changes nothing on a refusal, no answer, or a revoke that throws', async () => {
        for (const outcome of ['refused', 'unanswered'] as const) {
            const r = runner(async () => outcome);
            expect(await r.run('ws-1')).toBe(outcome);
            expect(r.signOut).not.toHaveBeenCalled();
        }
        const r = runner(() => Promise.reject(new Error('boom')));
        expect(await r.run('ws-1')).toBe('unanswered');
        expect(r.signOut).not.toHaveBeenCalled();
    });

    it('is one run per workspace: asked again while it runs, it signs out once', async () => {
        let release!: () => void;
        const r = runner(
            () =>
                new Promise((resolve) => {
                    release = () => resolve('revoked');
                }),
        );
        const first = r.run('ws-1');
        const second = r.run('ws-1');
        expect(second).toBe(first);
        await vi.waitFor(() => expect(release).toBeTypeOf('function'));
        release();
        expect(await first).toBe('signed-out');
        expect(r.signOut).toHaveBeenCalledTimes(1);
    });

    it('waits for a sign-out already running, then signs out, unless that one removed the copy', async () => {
        const r = runner(async () => 'revoked');
        r.hold();
        const running = r.run('ws-1');
        await vi.waitFor(() => expect(r.whenFree).toHaveBeenCalled());
        expect(r.present).not.toHaveBeenCalled();
        expect(r.signOut).not.toHaveBeenCalled();
        r.release();
        expect(await running).toBe('signed-out');
        expect(r.signOut).toHaveBeenCalledTimes(1);

        const gone = runner(async () => 'revoked');
        gone.present.mockResolvedValue(false);
        expect(await gone.run('ws-1')).toBe('signed-out');
        expect(gone.signOut).not.toHaveBeenCalled();
    });
});
