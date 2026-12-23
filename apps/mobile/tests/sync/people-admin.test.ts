import { describe, expect, it, vi } from 'vitest';

import type { AuthedFetch, AuthedRequestInit } from '../../src/net/authed-fetch';
import { createPeopleAdmin, notAdminNow, type PeopleAdminDeps } from '../../src/sync/people-admin';

// An admin's People store (src/sync/people-admin.ts) against a fake server whose answers the test
// holds and releases: the roster read, each write once, offline sending nothing, one write at a
// time, refusals reading again (and `not-admin` hiding everything), and late answers: a roster or
// devices read that began before a deactivation or a sign-out, or during it, never shows the old
// state.

const person = (id: string, over: Record<string, unknown> = {}) => ({
    id,
    userId: id.replace('acc-', ''),
    name: `${id.replace('acc-', '')} Example`,
    email: `${id.replace('acc-', '')}@example.com`,
    role: 'member',
    status: 'active',
    deactivated: false,
    owner: false,
    signInLinkVia: null,
    lastActiveAt: '2026-12-22T10:00:00.000Z',
    sessions: 2,
    invite: null,
    reach: null,
    ...over,
});

interface Pending {
    readonly path: string;
    readonly method: string;
    readonly json: unknown;
    answer(status: number, body: unknown): void;
    fail(): void;
}

/** A server whose every request waits until the test answers it. */
function heldServer() {
    const pending: Pending[] = [];
    const calls: { path: string; method: string; json: unknown }[] = [];
    const fetch: AuthedFetch = (path: string, init?: AuthedRequestInit) =>
        new Promise<Response>((resolve, reject) => {
            const method = init?.method ?? 'GET';
            calls.push({ path, method, json: init?.json });
            pending.push({
                path,
                method,
                json: init?.json,
                answer: (status, body) => resolve(new Response(JSON.stringify(body), { status })),
                fail: () => reject(new TypeError('Network request failed')),
            });
        });
    /** The oldest request waiting for `path` (and `method`). */
    const take = (path: string, method = 'GET') => {
        const index = pending.findIndex((entry) => entry.path === path && entry.method === method);
        if (index < 0) {
            throw new Error(
                `no ${method} ${path} waiting; waiting: ${pending.map((p) => `${p.method} ${p.path}`).join(', ')}`,
            );
        }
        return pending.splice(index, 1)[0]!;
    };
    return { fetch, calls, pending, take };
}

const flush = async () => {
    for (let i = 0; i < 10; i++) {
        await Promise.resolve();
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
};

function setup(over: Partial<PeopleAdminDeps> = {}) {
    const server = heldServer();
    const refreshShell = vi.fn();
    const online = vi.fn(async (): Promise<boolean | null> => true);
    const store = createPeopleAdmin({ fetch: server.fetch, online, refreshShell, ...over });
    return { server, store, refreshShell, online };
}

const ROSTER = '/api/accounts/roster';
const status = (store: ReturnType<typeof setup>['store'], id: string) => {
    const roster = store.roster();
    return roster.kind === 'ready' ? roster.people.find((entry) => entry.id === id)?.status : roster.kind;
};

describe('the roster', () => {
    it('loads, and a 403 with no code or admin_only turns to not-admin and pulls the shell', async () => {
        const { server, store, refreshShell } = setup();
        expect(store.roster()).toEqual({ kind: 'loading' });
        const load = store.load();
        server.take(ROSTER).answer(200, { people: [person('acc-bob')] });
        await load;
        expect(status(store, 'acc-bob')).toBe('active');
        const again = store.load();
        server.take(ROSTER).answer(403, { error: 'Only an admin can change this.', code: 'access.admin_only' });
        await again;
        expect(store.roster()).toEqual({ kind: 'not-admin' });
        expect(refreshShell).toHaveBeenCalledTimes(1);
        expect(notAdminNow(403, null)).toBe(true);
        expect(notAdminNow(403, 'auth.owner_only')).toBe(false);
    });

    it('keeps the list it holds when a read again fails', async () => {
        const { server, store } = setup();
        const load = store.load();
        server.take(ROSTER).answer(200, { people: [person('acc-bob')] });
        await load;
        const again = store.load();
        server.take(ROSTER).fail();
        await again;
        expect(status(store, 'acc-bob')).toBe('active');
    });

    it('takes only the newest of two reads', async () => {
        const { server, store } = setup();
        const first = store.load();
        const second = store.load();
        server.take(ROSTER).answer(200, { people: [person('acc-bob')] });
        server.take(ROSTER).answer(200, { people: [person('acc-bob', { status: 'deactivated' })] });
        await Promise.all([first, second]);
        expect(status(store, 'acc-bob')).toBe('deactivated');
    });
});

describe('writes', () => {
    it('sends nothing offline', async () => {
        const { server, store } = setup({ online: async () => false });
        expect(await store.write({ kind: 'deactivate', id: 'acc-bob' })).toEqual({ outcome: 'offline' });
        expect(server.calls).toEqual([]);
        expect(store.busy()).toBeNull();
    });

    it('sends one at a time', async () => {
        const { server, store } = setup();
        const first = store.write({ kind: 'sign-out', id: 'acc-bob' });
        await flush();
        expect(store.busy()).toBe('acc-bob');
        expect(await store.write({ kind: 'deactivate', id: 'acc-bob' })).toEqual({ outcome: 'busy' });
        server.take('/api/accounts/acc-bob/sessions', 'DELETE').answer(200, { ok: true });
        expect(await first).toEqual({ outcome: 'done', body: { ok: true } });
        expect(server.calls.filter((call) => call.method !== 'GET')).toHaveLength(1);
    });

    it('a refusal that says not an admin hides everything and reads nothing more', async () => {
        const { server, store, refreshShell } = setup();
        const write = store.write({ kind: 'deactivate', id: 'acc-bob' });
        await flush();
        server.take('/api/accounts/acc-bob/deactivate', 'POST').answer(403, { code: 'access.admin_only' });
        expect(await write).toEqual({ outcome: 'refused', status: 403, code: 'access.admin_only' });
        expect(store.roster()).toEqual({ kind: 'not-admin' });
        expect(refreshShell).toHaveBeenCalled();
        await flush();
        expect(server.pending).toHaveLength(0);
    });

    it('any other refusal, and no answer, read the roster again', async () => {
        const { server, store } = setup();
        const write = store.write({ kind: 'deactivate', id: 'acc-bob' });
        await flush();
        server.take('/api/accounts/acc-bob/deactivate', 'POST').answer(400, { code: 'auth.keep_one_admin' });
        await write;
        await flush();
        server.take(ROSTER).answer(200, { people: [] });
        const lost = store.write({ kind: 'reactivate', id: 'acc-bob' });
        await flush();
        server.take('/api/accounts/acc-bob/reactivate', 'POST').fail();
        expect(await lost).toEqual({ outcome: 'no-answer' });
        await flush();
        expect(server.take(ROSTER)).toBeDefined();
    });
});

describe('late answers', () => {
    async function loaded() {
        const ctx = setup();
        const load = ctx.store.load();
        ctx.server.take(ROSTER).answer(200, { people: [person('acc-bob')] });
        await load;
        return ctx;
    }

    it('a roster read that began before a deactivation can’t bring the person back', async () => {
        const { server, store } = await loaded();
        // The screen's read, out when the admin deactivates.
        const stale = store.load();
        const write = store.write({ kind: 'deactivate', id: 'acc-bob' });
        await flush();
        server.take('/api/accounts/acc-bob/deactivate', 'POST').answer(200, person('acc-bob', { deactivated: true }));
        await write;
        expect(status(store, 'acc-bob')).toBe('deactivated');
        // The old read answers late, with Bob still active.
        server.take(ROSTER).answer(200, { people: [person('acc-bob')] });
        await stale;
        expect(status(store, 'acc-bob')).toBe('deactivated');
        // The read after the write is the one that counts.
        await flush();
        server.take(ROSTER).answer(200, { people: [person('acc-bob', { status: 'deactivated', deactivated: true })] });
        await flush();
        expect(status(store, 'acc-bob')).toBe('deactivated');
    });

    it('a roster read that began during the write is dropped too', async () => {
        const { server, store } = await loaded();
        const write = store.write({ kind: 'deactivate', id: 'acc-bob' });
        await flush();
        const during = store.load();
        server.take(ROSTER).answer(200, { people: [person('acc-bob')] });
        await during;
        server.take('/api/accounts/acc-bob/deactivate', 'POST').answer(200, {});
        await write;
        expect(status(store, 'acc-bob')).toBe('deactivated');
    });

    it('a late roster answer after a sign-out keeps no sessions', async () => {
        const { server, store } = await loaded();
        const stale = store.load();
        const write = store.write({ kind: 'sign-out', id: 'acc-bob' });
        await flush();
        server.take('/api/accounts/acc-bob/sessions', 'DELETE').answer(200, { ok: true });
        await write;
        server.take(ROSTER).answer(200, { people: [person('acc-bob', { sessions: 3 })] });
        await stale;
        const roster = store.roster();
        expect(roster.kind === 'ready' && roster.people[0]!.sessions).toBe(0);
    });

    it('a devices read that began before a sign-out can’t show them signed in', async () => {
        const { server, store } = await loaded();
        const devicesPath = '/api/accounts/acc-bob/devices';
        const first = store.loadDevices('acc-bob');
        server.take(devicesPath).answer(200, { devices: [] });
        await first;
        const stale = store.loadDevices('acc-bob');
        const write = store.write({ kind: 'sign-out', id: 'acc-bob' });
        await flush();
        server.take('/api/accounts/acc-bob/sessions', 'DELETE').answer(200, { ok: true });
        await write;
        const live = {
            id: 'dev-1',
            label: 'Bob’s phone',
            platform: 'ios',
            variant: 'production',
            state: 'active',
            signInMethod: 'password',
            createdAt: '2026-10-02T12:00:00.000Z',
            lastSeenAt: null,
            current: false,
        };
        server.take(devicesPath).answer(200, { devices: [live] });
        await stale;
        expect(store.devices('acc-bob')).toEqual({ kind: 'ready', devices: [] });
        // The write reads them again; that answer counts.
        await flush();
        server.take(devicesPath).answer(200, { devices: [{ ...live, state: 'revoked' }] });
        await flush();
        const shown = store.devices('acc-bob');
        expect(shown?.kind === 'ready' && shown.devices[0]!.state).toBe('revoked');
    });

    it('the impact read during a write is dropped', async () => {
        const { server, store } = await loaded();
        const write = store.write({ kind: 'sign-out', id: 'acc-bob' });
        await flush();
        const impact = store.impact('acc-bob');
        server.take('/api/accounts/acc-bob/deactivation-impact').answer(200, { sessions: 2 });
        server.take('/api/accounts/acc-bob/sessions', 'DELETE').answer(200, { ok: true });
        await write;
        expect(await impact).toBeNull();
    });

    it('nothing changes after dispose', async () => {
        const { server, store } = await loaded();
        const listener = vi.fn();
        store.subscribe(listener);
        const read = store.load();
        store.dispose();
        server.pending.splice(0).forEach((entry) => entry.answer(200, { people: [] }));
        await read;
        expect(status(store, 'acc-bob')).toBe('active');
        expect(listener).not.toHaveBeenCalled();
    });
});
