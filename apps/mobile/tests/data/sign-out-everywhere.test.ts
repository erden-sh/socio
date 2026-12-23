import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { type Store, workspaceKeyName } from '../../src/data';
import { signOutWorkspace } from '../../src/data/sign-out';
import { createSignOutEverywhere, revokeEverywhere, revokeSessions } from '../../src/data/sign-out-everywhere';
import { createSignOutQueue, type SignOutStatus } from '../../src/data/sign-out-queue';
import { createAuthedFetch } from '../../src/net/authed-fetch';
import { openCookieJar } from '../../src/net/cookie-jar';
import { NetworkError } from '../../src/net/errors';
import { addWorkspace, type AddedWorkspace, launch, nodeRandomBytes, phone, type Phone } from '../helpers/store';
import { answer, fakeFetch, ORIGIN, SESSION, sentHeaders, sessionSetCookie } from '../net/helpers';

// Sign out everywhere (src/data/sign-out-everywhere.ts): the revoke goes on the stored session's
// cookie alone, through a jar in memory with its own timeout, so the scope closing or a 401
// elsewhere can't drop its answer; on a 2xx alone this phone signs out, exactly once, queued after
// any sign-out running or waiting (src/data/sign-out-queue.ts); with no answer or a refusal nothing changes here.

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

describe('the run, on the real sign-out queue and store', () => {
    const OTHER = 'https://b.example.test';

    async function signedInAt(store: Store, origin: string, user: string): Promise<AddedWorkspace> {
        const workspace = await addWorkspace(store, origin, user);
        const jar = await openCookieJar({ origin, store: store.keys.slot(workspaceKeyName(workspace.id, 'jar')) });
        await jar.apply(new URL('/api/auth/sign-in/email', origin), [sessionSetCookie(TOKEN)], null);
        await jar.close();
        return workspace;
    }

    /** A latch: `wait()` resolves once `open()` is called. */
    function latch() {
        let open!: () => void;
        const opened = new Promise<void>((resolve) => {
            open = resolve;
        });
        return { wait: () => opened, open };
    }

    /**
     * The app's coordinator as src/platform/sign-out.ts binds it: the queue over the real
     * `signOutWorkspace`, and Sign out everywhere over the real revoke and that queue. `holds`
     * keeps a workspace's sign-out waiting at its start until opened.
     */
    async function app(revokeAnswer: (id: string) => Promise<void> = async () => undefined) {
        const { store } = await launch(device);
        const statuses: SignOutStatus[] = [];
        const ran: string[] = [];
        const holds = new Map<string, Promise<void>>();
        const queue = createSignOutQueue(
            async (id) => {
                ran.push(id);
                await holds.get(id);
                await signOutWorkspace(
                    {
                        store,
                        fetch: fakeFetch(() => answer(200)),
                        userAgent: 'Socio/0.1 (test)',
                        randomBytes: nodeRandomBytes,
                        stopScope: async () => {
                            for (const file of store.driver.openFiles().filter((open) => open.name !== 'registry.db')) {
                                await store.driver.closeFile(file);
                            }
                        },
                        clearImageMemory: async () => undefined,
                        clearWebViewData: async () => undefined,
                    },
                    id,
                );
            },
            (status) => statuses.push(status),
        );
        const everywhere = createSignOutEverywhere({
            revoke: async (id) => {
                await revokeAnswer(id);
                return revokeEverywhere(store, id, deps(() => answer(200, { body: { status: true } })).deps);
            },
            signOut: queue.signOut,
        });
        return { store, queue, everywhere, statuses, ran, holds };
    }

    it('signs both workspaces out when two everywhere-runs end together', async () => {
        const { store, everywhere, ran, statuses } = await app();
        const a = await signedInAt(store, ORIGIN, 'seed-user-001');
        const b = await signedInAt(store, OTHER, 'seed-user-002');
        expect(await Promise.all([everywhere(a.id), everywhere(b.id)])).toEqual(['signed-out', 'signed-out']);
        expect(ran).toEqual([a.id, b.id]);
        expect(await store.registry.get(a.id)).toBeNull();
        expect(await store.registry.get(b.id)).toBeNull();
        expect(statuses.at(-1)).toEqual({ kind: 'idle' });
    });

    it('signs its workspace out after an ordinary sign-out of another that was running', async () => {
        const { store, queue, everywhere, ran, holds } = await app();
        const a = await signedInAt(store, ORIGIN, 'seed-user-001');
        const b = await signedInAt(store, OTHER, 'seed-user-002');
        const gate = latch();
        holds.set(b.id, gate.wait());
        const ordinary = queue.signOut(b.id);
        await vi.waitFor(() => expect(ran).toEqual([b.id]));
        // B's sign-out is running when A's revoke answers: A waits its turn, it isn't skipped.
        const run = everywhere(a.id);
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(ran).toEqual([b.id]);
        expect((await store.registry.get(a.id))?.state).toBe('ready');
        gate.open();
        expect(await run).toBe('signed-out');
        await ordinary;
        expect(ran).toEqual([b.id, a.id]);
        expect(await store.registry.get(a.id)).toBeNull();
        expect(await store.registry.get(b.id)).toBeNull();
    });

    it('joins an ordinary sign-out of the same workspace: one run, both settle after the wipe', async () => {
        const { store, queue, everywhere, ran, holds } = await app();
        const a = await signedInAt(store, ORIGIN, 'seed-user-001');
        const gate = latch();
        holds.set(a.id, gate.wait());
        const ordinary = queue.signOut(a.id);
        await vi.waitFor(() => expect(ran).toEqual([a.id]));
        const run = everywhere(a.id);
        let settled = false;
        void run.then(() => {
            settled = true;
        });
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(settled).toBe(false);
        gate.open();
        expect(await run).toBe('signed-out');
        await ordinary;
        expect(ran).toEqual([a.id]);
        expect(await store.registry.get(a.id)).toBeNull();
    });

    it('is one run per workspace while it runs, and changes nothing on a refusal or no answer', async () => {
        const refused = createSignOutEverywhere({ revoke: async () => 'refused', signOut: vi.fn() });
        const unanswered = createSignOutEverywhere({
            revoke: () => Promise.reject(new Error('boom')),
            signOut: vi.fn(),
        });
        expect(await refused('ws-1')).toBe('refused');
        expect(await unanswered('ws-1')).toBe('unanswered');

        const gate = latch();
        const { store, everywhere, ran } = await app(() => gate.wait());
        const a = await signedInAt(store, ORIGIN, 'seed-user-001');
        const first = everywhere(a.id);
        expect(everywhere(a.id)).toBe(first);
        gate.open();
        expect(await first).toBe('signed-out');
        expect(ran).toEqual([a.id]);
    });
});
