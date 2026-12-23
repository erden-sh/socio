import { describe, expect, it, vi } from 'vitest';

import type { AuthedFetch, AuthedRequestInit } from '../../src/net/authed-fetch';
import { createPeopleAdmin, notAdminNow, type PeopleAdminDeps, patchedDevices } from '../../src/sync/people-admin';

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

/** Answers every request waiting for `path`, the ones they start included. */
function answerAll(server: ReturnType<typeof heldServer>, path: string, code: number, body: unknown) {
    for (const entry of server.pending.filter((waiting) => waiting.path === path)) {
        server.pending.splice(server.pending.indexOf(entry), 1);
        entry.answer(code, body);
    }
}

const flush = async () => {
    for (let i = 0; i < 10; i++) {
        await Promise.resolve();
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
};

/** The scheduler's shell pulls, by hand: `begin` a pull, then `answer` it by its number. */
function fakeShell() {
    let begun = 0;
    let answeredFrom = 0;
    const listeners = new Set<() => void>();
    return {
        begin: () => ++begun,
        answer(began: number) {
            answeredFrom = Math.max(answeredFrom, began);
            listeners.forEach((listener) => listener());
        },
        answers: {
            begun: () => begun,
            answeredFrom: () => answeredFrom,
            subscribe(listener: () => void) {
                listeners.add(listener);
                return () => listeners.delete(listener);
            },
        },
    };
}

function setup(over: Partial<PeopleAdminDeps> = {}) {
    const server = heldServer();
    const refreshShell = vi.fn();
    const online = vi.fn(async (): Promise<boolean | null> => true);
    const shell = fakeShell();
    const store = createPeopleAdmin({
        fetch: server.fetch,
        online,
        refreshShell,
        shellAnswers: shell.answers,
        ...over,
    });
    return { server, store, refreshShell, online, shell };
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
        expect(store.devices('acc-bob')).toEqual({ kind: 'ready', devices: [], stale: false });
        // The write reads them again (and the dropped read goes again); those answers count.
        await flush();
        answerAll(server, devicesPath, 200, { devices: [{ ...live, state: 'revoked' }] });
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

const DEVICES = '/api/accounts/acc-bob/devices';
const phone = (over: Record<string, unknown> = {}) => ({
    id: 'dev-1',
    label: 'Bob’s phone',
    platform: 'ios',
    variant: 'production',
    state: 'active',
    signInMethod: 'password',
    createdAt: '2026-10-02T12:00:00.000Z',
    lastSeenAt: null,
    current: false,
    ...over,
});

/** A store with Bob on the roster and his phone signed in. */
async function withPhone() {
    const ctx = setup();
    const load = ctx.store.load();
    ctx.server.take(ROSTER).answer(200, { people: [person('acc-bob')] });
    await load;
    const devices = ctx.store.loadDevices('acc-bob');
    ctx.server.take(DEVICES).answer(200, { devices: [phone()] });
    await devices;
    return ctx;
}

const shownPhone = (store: ReturnType<typeof setup>['store']) => {
    const state = store.devices('acc-bob');
    return state?.kind === 'ready' ? { ...state.devices[0]!, stale: state.stale } : state;
};

describe('a denial latches', () => {
    it('a late roster success after a devices denial keeps the controls hidden', async () => {
        const { server, store, refreshShell, shell } = await withPhone();
        // A shell pull out as the denial comes began before it.
        const before = shell.begin();
        const lateRoster = store.load();
        const devices = store.loadDevices('acc-bob');
        server.take(DEVICES).answer(403, { code: 'access.admin_only' });
        await devices;
        expect(store.roster()).toEqual({ kind: 'not-admin' });
        expect(refreshShell).toHaveBeenCalledTimes(1);
        server.take(ROSTER).answer(200, { people: [person('acc-bob')] });
        await lateRoster;
        expect(store.roster()).toEqual({ kind: 'not-admin' });
        // A read asked while denied sends nothing.
        await store.load();
        expect(server.pending).toHaveLength(0);
        // The answer to a pull begun before the denial doesn't lift it; one begun after does.
        shell.answer(before);
        expect(store.liftable()).toBe(false);
        expect(store.authorize()).toBe(false);
        expect(store.roster()).toEqual({ kind: 'not-admin' });
        const listener = vi.fn();
        store.subscribe(listener);
        shell.answer(shell.begin());
        expect(listener).toHaveBeenCalled();
        expect(store.liftable()).toBe(true);
        expect(store.authorize()).toBe(true);
        expect(store.liftable()).toBe(false);
        expect(store.roster()).toEqual({ kind: 'loading' });
        const again = store.load();
        server.take(ROSTER).answer(200, { people: [person('acc-bob')] });
        await again;
        expect(status(store, 'acc-bob')).toBe('active');
    });

    it('an impact denial latches too, and drops the devices read out', async () => {
        const { server, store } = await withPhone();
        const devices = store.loadDevices('acc-bob');
        const impact = store.impact('acc-bob');
        server.take('/api/accounts/acc-bob/deactivation-impact').answer(403, {});
        expect(await impact).toBeNull();
        server.take(DEVICES).answer(200, { devices: [] });
        await devices;
        expect(store.roster()).toEqual({ kind: 'not-admin' });
        expect(shownPhone(store)).toMatchObject({ state: 'active' });
        expect(await store.write({ kind: 'sign-out', id: 'acc-bob' })).toEqual({ outcome: 'busy' });
    });
});

describe('invalidation is per person', () => {
    it('a write on Ada pending doesn’t drop Bob’s first devices read', async () => {
        const { server, store } = setup();
        const write = store.write({ kind: 'sign-out', id: 'acc-ada' });
        await flush();
        const bob = store.loadDevices('acc-bob');
        expect(store.devices('acc-bob')).toEqual({ kind: 'loading' });
        server.take(DEVICES).answer(200, { devices: [phone()] });
        await bob;
        expect(shownPhone(store)).toMatchObject({ id: 'dev-1', state: 'active', stale: false });
        server.take('/api/accounts/acc-ada/sessions', 'DELETE').answer(200, { ok: true });
        await write;
    });

    it('a devices read a write on the same person dropped goes again once it settles', async () => {
        const { server, store } = setup();
        const write = store.write({ kind: 'deactivate', id: 'acc-bob' });
        await flush();
        const read = store.loadDevices('acc-bob');
        server.take(DEVICES).answer(200, { devices: [phone()] });
        await read;
        expect(store.devices('acc-bob')).toEqual({ kind: 'loading' });
        server.take('/api/accounts/acc-bob/deactivate', 'POST').answer(200, {});
        await write;
        await flush();
        answerAll(server, DEVICES, 200, { devices: [phone({ state: 'revoked_and_erase', signInMethod: null })] });
        await flush();
        expect(shownPhone(store)).toMatchObject({ state: 'revoked_and_erase', stale: false });
    });

    it('an invite drops no devices read', async () => {
        const { server, store } = setup();
        const invite = store.write({ kind: 'invite', name: 'Ada', email: 'ada@example.com', role: 'member' });
        await flush();
        const read = store.loadDevices('acc-bob');
        server.take(DEVICES).answer(200, { devices: [phone()] });
        await read;
        expect(shownPhone(store)).toMatchObject({ state: 'active' });
        server.take('/api/accounts', 'POST').answer(201, {});
        await invite;
    });
});

describe('a write’s effect on the devices shows at once', () => {
    it('an erase marks the phone erasing, and a failed read again keeps it, stale', async () => {
        const { server, store } = await withPhone();
        const write = store.write({ kind: 'end-device', id: 'acc-bob', deviceId: 'dev-1', erase: true });
        await flush();
        server.take('/api/accounts/acc-bob/devices/dev-1?erase=1', 'DELETE').answer(200, { ok: true });
        await write;
        expect(shownPhone(store)).toMatchObject({ state: 'revoked_and_erase', signInMethod: null, stale: false });
        await flush();
        server.take(DEVICES).fail();
        await flush();
        expect(shownPhone(store)).toMatchObject({ state: 'revoked_and_erase', stale: true });
    });

    it('a sign-out marks it revoked; an erase asked for is never taken back', async () => {
        const { server, store } = await withPhone();
        const write = store.write({ kind: 'end-device', id: 'acc-bob', deviceId: 'dev-1', erase: false });
        await flush();
        server.take('/api/accounts/acc-bob/devices/dev-1', 'DELETE').answer(200, { ok: true });
        await write;
        expect(shownPhone(store)).toMatchObject({ state: 'revoked', signInMethod: null });
        const erasing = phone({ state: 'revoked_and_erase', signInMethod: null }) as never;
        expect(
            patchedDevices([erasing], { kind: 'end-device', id: 'acc-bob', deviceId: 'dev-1', erase: false })![0]!
                .state,
        ).toBe('revoked_and_erase');
        expect(patchedDevices([erasing], { kind: 'reactivate', id: 'acc-bob' })).toBeNull();
    });

    it('Sign out everywhere leaves it active with no session', async () => {
        const { server, store } = await withPhone();
        const write = store.write({ kind: 'sign-out', id: 'acc-bob' });
        await flush();
        server.take('/api/accounts/acc-bob/sessions', 'DELETE').answer(200, { ok: true });
        await write;
        expect(shownPhone(store)).toMatchObject({ state: 'active', signInMethod: null });
    });

    it('a deactivation erases every device', async () => {
        const { server, store } = await withPhone();
        const write = store.write({ kind: 'deactivate', id: 'acc-bob' });
        await flush();
        server.take('/api/accounts/acc-bob/deactivate', 'POST').answer(200, {});
        await write;
        expect(shownPhone(store)).toMatchObject({ state: 'revoked_and_erase', signInMethod: null });
    });
});
