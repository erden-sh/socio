import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Store } from '../../src/data';
import type { AuthedFetch } from '../../src/net/authed-fetch';
import { createPeopleAdmin, schedulerShellAnswers } from '../../src/sync/people-admin';
import { COALESCE_MS } from '../../src/sync/scheduler';
import { openWorkspaceScope, type WorkspaceScope } from '../../src/sync/scope';
import { WORKSPACE_KEY, WORKSPACE_SNAPSHOT } from '../../src/sync/shell';
import { launch, phone, type Phone } from '../helpers/store';
import { clocks, ORIGIN, T0 } from '../net/helpers';

import { fakeAppState, fakeNetwork, WIFI } from './fakes';
import { fakeWorkspaceServer } from './helpers';
import { signedIn, wire } from './wire';

// People's denial latch over a real scope (its snapshot cache, collections and scheduler) and a
// fake server: an admin denied once (their role taken away, then given back) whose shell answers
// unchanged keeps the same workspace row object, so only a shell pull begun after the denial, not
// the row's identity, can lift it.

let device: Phone;
const scopes: WorkspaceScope[] = [];
const stores: Store[] = [];

beforeEach(() => {
    device = phone(mkdtempSync(join(tmpdir(), 'socio-people-scope-')));
    vi.useFakeTimers({ now: T0, toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
});
afterEach(async () => {
    for (const scope of scopes.splice(0)) {
        await scope.dispose();
    }
    for (const store of stores.splice(0)) {
        await store.registry.close().catch(() => {});
    }
    vi.useRealTimers();
    rmSync(device.root, { recursive: true, force: true });
});

async function openScope() {
    const { store } = await launch(device);
    stores.push(store);
    const clock = clocks();
    const server = fakeWorkspaceServer(clock);
    const net = wire(new Map([[ORIGIN, server]]));
    const id = await signedIn(store, ORIGIN, server, clock);
    const scope = await openWorkspaceScope({
        store,
        workspaceId: id,
        fetch: net.fetch,
        userAgent: 'Socio/0.1.0 (Pixel 4; Android 13)',
        variant: 'production',
        appState: fakeAppState('active'),
        network: fakeNetwork(WIFI),
        onError: () => {},
        random: () => 0.5,
    });
    scopes.push(scope);
    return { scope, net };
}

const settle = async (scope: WorkspaceScope) => {
    await vi.advanceTimersByTimeAsync(COALESCE_MS);
    await scope.scheduler.idle();
};

/** People's requests: the roster refused once as not an admin, then answered. */
function peopleServer() {
    let refuse = true;
    const json = (status: number, body: unknown) =>
        new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    const calls: string[] = [];
    const fetch = (async (path: string) => {
        calls.push(path);
        if (refuse) {
            refuse = false;
            return json(403, { code: 'access.admin_only' });
        }
        return json(200, { people: [] });
    }) as unknown as AuthedFetch;
    return { fetch, calls };
}

describe('People’s denial over the real shell', () => {
    it('an unchanged shell answer to a pull begun after the denial lifts it', async () => {
        const { scope, net } = await openScope();
        scope.start();
        await settle(scope);
        const row = scope.collections.shell.get(WORKSPACE_KEY);
        expect(row).toBeDefined();

        const people = peopleServer();
        const store = createPeopleAdmin({
            fetch: people.fetch,
            online: async () => true,
            refreshShell: () => scope.scheduler.poke([WORKSPACE_SNAPSHOT.id]),
            shellAnswers: schedulerShellAnswers(scope.scheduler),
        });
        await store.load();
        expect(store.roster()).toEqual({ kind: 'not-admin' });
        expect(store.liftable()).toBe(false);

        // The denial pulled the shell; the server's answer is the same as before.
        net.calls.length = 0;
        await settle(scope);
        expect(net.calls.some((call) => call.url.endsWith('/api/workspace'))).toBe(true);
        // The row keeps its identity: a rule by the row's object would stay denied.
        expect(scope.collections.shell.get(WORKSPACE_KEY)).toBe(row);
        expect(store.liftable()).toBe(true);
        expect(store.authorize()).toBe(true);
        await store.load();
        expect(store.roster()).toEqual({ kind: 'ready', people: [] });
        store.dispose();
    });

    it('with no shell pull begun since the denial, nothing lifts it', async () => {
        const { scope } = await openScope();
        scope.start();
        await settle(scope);
        const people = peopleServer();
        const store = createPeopleAdmin({
            fetch: people.fetch,
            online: async () => true,
            // No pull asked: the shell's answers are all from before the denial.
            refreshShell: () => {},
            shellAnswers: schedulerShellAnswers(scope.scheduler),
        });
        await store.load();
        expect(store.roster()).toEqual({ kind: 'not-admin' });
        await settle(scope);
        expect(store.liftable()).toBe(false);
        expect(store.authorize()).toBe(false);
        expect(store.roster()).toEqual({ kind: 'not-admin' });
        store.dispose();
    });
});
