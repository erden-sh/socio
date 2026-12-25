import { randomBytes } from 'node:crypto';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { FetchRequestInit } from 'expo/fetch';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DEACTIVATED_MESSAGE } from '@socio/shared/auth';

import { type SignInFlowDeps, setCommitGuard, signInAndCommit, type Store } from '../src/data';
import { AbortedError, LOGOUT_PATH, SESSION_PATH, SIGN_IN_PATH } from '../src/net';

import { launch, phone, type Phone, sha256 } from './helpers/store';
import {
    answer,
    cookieValue,
    fakeFetch,
    httpDate,
    ORIGIN,
    SESSION,
    sentHeaders,
    sessionSetCookie,
    T0,
} from './net/helpers';

// The commit guard (data/sign-in-flow.ts): a build's own check of the workspace, run on the staged
// session before the person check and the commit. A refusal signs the session out and writes nothing;
// with none set, the sign-in is what it always was.

const USER_AGENT = 'Socio/0.1.0 (iPhone; iOS 26)';
const PASSWORDS = { ada: 'pw-ada-7f3a-horse', bob: 'pw-bob-91c2-staple' } as const;

interface Account {
    readonly email: string;
    readonly password: string;
    readonly appUserId: string;
    readonly name: string;
    banned: boolean;
}

/**
 * A workspace that signs people in as Better Auth does: the password checked
 * first, then the ban (403 BANNED_USER, no cookie); a session cookie per
 * sign-in; `GET /api/auth/session` naming the cookie's app user; logout
 * clearing the cookie.
 */
function workspace() {
    const accounts: Account[] = [
        { email: 'ada@example.test', password: PASSWORDS.ada, appUserId: 'u-ada', name: 'Ada', banned: false },
        { email: 'bob@example.test', password: PASSWORDS.bob, appUserId: 'u-bob', name: 'Bob', banned: false },
    ];
    const sessions = new Map<string, Account>();
    /** What `/.well-known/socio/workspace` serves; null: a 404, as today's servers. */
    const served: { manifest: unknown } = { manifest: null };
    const json = (status: number, body: unknown, setCookie: string[] = []) =>
        answer(status, { date: httpDate(T0), headers: { 'content-type': 'application/json' }, setCookie, body });
    const fetch = fakeFetch((url: string, init: FetchRequestInit) => {
        const path = new URL(url).pathname;
        const cookie = cookieValue(sentHeaders({ url, init }).cookie, SESSION);
        if (path === SIGN_IN_PATH) {
            const { email, password } = JSON.parse(String(init.body)) as { email: string; password: string };
            const account = accounts.find((entry) => entry.email === email.toLowerCase());
            if (account === undefined || account.password !== password) {
                return json(401, { error: 'Invalid email or password', code: 'INVALID_EMAIL_OR_PASSWORD' });
            }
            if (account.banned) {
                return json(403, { error: DEACTIVATED_MESSAGE, code: 'BANNED_USER' });
            }
            const token = `tok${sessions.size + 1}`;
            sessions.set(`${token}.c2ln`, account);
            return json(200, { redirect: false, token, user: { id: `ba-${account.appUserId}` } }, [
                sessionSetCookie(`${token}.c2ln`),
            ]);
        }
        if (path === SESSION_PATH) {
            const account = cookie === undefined ? undefined : sessions.get(cookie);
            return json(200, {
                provider: 'betterauth',
                branding: { name: 'Acme', logo: '/favicon.svg' },
                user: account === undefined ? null : { id: account.appUserId, name: account.name, role: 'member' },
            });
        }
        if (path === '/.well-known/socio/workspace' && served.manifest !== null) {
            return json(200, served.manifest);
        }
        if (path === LOGOUT_PATH) {
            if (cookie !== undefined) {
                sessions.delete(cookie);
            }
            return json(200, { ok: true }, [sessionSetCookie('', 0)]);
        }
        return json(404, { error: 'Not found.' });
    });
    return { fetch, accounts, sessions, served };
}

let device: Phone;
beforeEach(() => {
    device = phone(mkdtempSync(join(tmpdir(), 'socio-commit-guard-')));
});
afterEach(() => {
    rmSync(device.root, { recursive: true, force: true });
});

/** What the phone holds: the keychain and the file names. */
const phoneState = () => ({
    keychain: [...device.keychain.entries()].sort(([a], [b]) => (a < b ? -1 : 1)),
    files: readdirSync(device.root, { recursive: true, encoding: 'utf8' }).sort(),
});

describe('the commit guard', { timeout: 20_000 }, () => {
    const deps = (store: Store, server: ReturnType<typeof workspace>): SignInFlowDeps => ({
        store,
        hash: sha256,
        fetch: server.fetch,
        userAgent: USER_AGENT,
        now: () => T0,
        randomBytes: (length) => new Uint8Array(randomBytes(length)),
    });
    const request = { origin: ORIGIN, email: 'ada@example.test', password: PASSWORDS.ada, logo: null };
    const logouts = (server: ReturnType<typeof workspace>) =>
        server.fetch.calls.filter((call) => new URL(call.url).pathname === LOGOUT_PATH).length;
    afterEach(() => setCommitGuard(null));

    it('with none set, the sign-in is unchanged', async () => {
        const server = workspace();
        const { store } = await launch(device, { now: () => T0 });
        expect(await signInAndCommit(request, deps(store, server))).toMatchObject({ kind: 'committed' });
        expect(logouts(server)).toBe(0);
    });

    it('a guard that lets it go changes nothing, and sees the staged session’s own request', async () => {
        const server = workspace();
        const { store } = await launch(device, { now: () => T0 });
        let seen = 0;
        setCommitGuard(async (staged) => {
            const answered = await staged.request('/api/auth/session');
            seen = answered.status;
            return null;
        });
        expect(await signInAndCommit(request, deps(store, server))).toMatchObject({ kind: 'committed' });
        expect(seen).toBe(200);
        expect(logouts(server)).toBe(0);
    });

    it('a refusal signs the session out and commits nothing: no row, no key, no file', async () => {
        const server = workspace();
        const { store } = await launch(device, { now: () => T0 });
        const before = phoneState();
        setCommitGuard(async () => ({ kind: 'not-signed-in', status: null, code: null }));
        const outcome = await signInAndCommit(request, deps(store, server));
        expect(outcome).toEqual({
            kind: 'problem',
            problem: { kind: 'not-signed-in', status: null, code: null },
            wiped: [],
        });
        expect(logouts(server)).toBe(1);
        expect(await store.registry.list()).toEqual([]);
        expect(await store.registry.active()).toBeNull();
        expect(phoneState()).toEqual(before);
    });

    it('a refusal comes before the person check: another person’s copy is not asked about', async () => {
        const server = workspace();
        const { store } = await launch(device, { now: () => T0 });
        await signInAndCommit(request, deps(store, server));
        setCommitGuard(async () => ({ kind: 'unreachable', status: null, code: null }));
        const outcome = await signInAndCommit(
            { ...request, email: 'bob@example.test', password: PASSWORDS.bob },
            deps(store, server),
        );
        expect(outcome).toMatchObject({ kind: 'problem', problem: { kind: 'unreachable' } });
        expect(await store.registry.list()).toHaveLength(1);
    });

    it('a guard that throws refuses as unreachable, and the session is signed out', async () => {
        const server = workspace();
        const { store } = await launch(device, { now: () => T0 });
        setCommitGuard(() => Promise.reject(new Error('boom')));
        const outcome = await signInAndCommit(request, deps(store, server));
        expect(outcome).toMatchObject({ kind: 'problem', problem: { kind: 'unreachable' } });
        expect(logouts(server)).toBe(1);
        expect(await store.registry.list()).toEqual([]);
    });

    it('a guard that stalls and is stopped by its own timeout refuses as unreachable, signing the session out', async () => {
        const server = workspace();
        const { store } = await launch(device, { now: () => T0 });
        setCommitGuard(() => Promise.reject(new AbortedError(ORIGIN, 'timeout')));
        const outcome = await signInAndCommit(request, deps(store, server));
        expect(outcome).toMatchObject({ kind: 'problem', problem: { kind: 'unreachable' } });
        expect(logouts(server)).toBe(1);
        expect(await store.registry.list()).toEqual([]);
    });

    it('the person going back while the guard asks: the guard sees the signal, the session is signed out, and the sign-in rejects', async () => {
        const server = workspace();
        const { store } = await launch(device, { now: () => T0 });
        const back = new AbortController();
        let seen: AbortSignal | undefined;
        setCommitGuard(
            (_staged, signal) =>
                new Promise((_resolve, reject) => {
                    seen = signal;
                    signal?.addEventListener('abort', () => reject(new AbortedError(ORIGIN, signal.reason)));
                    back.abort();
                }),
        );
        await expect(signInAndCommit({ ...request, signal: back.signal }, deps(store, server))).rejects.toBeInstanceOf(
            AbortedError,
        );
        expect(seen).toBe(back.signal);
        expect(logouts(server)).toBe(1);
        expect(await store.registry.list()).toEqual([]);
    });

    it('going back while the guard ran wins over a refusal it returns after catching the abort', async () => {
        const server = workspace();
        const { store } = await launch(device, { now: () => T0 });
        const back = new AbortController();
        setCommitGuard(async () => {
            back.abort();
            return { kind: 'unreachable', status: null, code: null };
        });
        await expect(signInAndCommit({ ...request, signal: back.signal }, deps(store, server))).rejects.toBeInstanceOf(
            AbortedError,
        );
        expect(await store.registry.list()).toEqual([]);
    });

    describe('the form around the guard (socio-188: iOS offers to save only a sign-in that goes through)', () => {
        /** A form that records its call in `steps`, beside the guard's own. */
        const recording = (steps: string[]) => ({
            passed: async () => {
                steps.push('passed');
            },
        });

        it('commits nothing until the field has the password back', async () => {
            const server = workspace();
            const { store } = await launch(device, { now: () => T0 });
            setCommitGuard(async () => null);
            let drawn!: () => void;
            let asked = false;
            const form = {
                passed: () =>
                    new Promise<void>((resolve) => {
                        asked = true;
                        drawn = resolve;
                    }),
            };
            const signing = signInAndCommit({ ...request, guardForm: form }, deps(store, server));
            await vi.waitFor(() => expect(asked).toBe(true));
            await new Promise((resolve) => setTimeout(resolve, 20));
            expect(await store.registry.list()).toEqual([]);
            drawn();
            expect(await signing).toMatchObject({ kind: 'committed' });
            expect(await store.registry.list()).toHaveLength(1);
        });

        it('gives the password back once the guard passes, before the commit', async () => {
            const server = workspace();
            const { store } = await launch(device, { now: () => T0 });
            const steps: string[] = [];
            setCommitGuard(async () => {
                steps.push('guard');
                expect(await store.registry.list()).toEqual([]);
                return null;
            });
            const outcome = await signInAndCommit({ ...request, guardForm: recording(steps) }, deps(store, server));
            expect(outcome).toMatchObject({ kind: 'committed' });
            expect(steps).toEqual(['guard', 'passed']);
        });

        it('leaves it out when the guard turns the sign-in away, or throws', async () => {
            const server = workspace();
            const { store } = await launch(device, { now: () => T0 });
            const steps: string[] = [];
            setCommitGuard(async () => {
                steps.push('guard');
                return { kind: 'not-signed-in', status: null, code: null };
            });
            await signInAndCommit({ ...request, guardForm: recording(steps) }, deps(store, server));
            expect(steps).toEqual(['guard']);
            steps.length = 0;
            setCommitGuard(() => {
                steps.push('guard');
                return Promise.reject(new Error('boom'));
            });
            const thrown = await signInAndCommit({ ...request, guardForm: recording(steps) }, deps(store, server));
            expect(thrown).toMatchObject({ kind: 'problem', problem: { kind: 'unreachable' } });
            expect(steps).toEqual(['guard']);
        });

        it('never calls it without a guard (Socio’s builds), so their password saving is unchanged', async () => {
            const server = workspace();
            const { store } = await launch(device, { now: () => T0 });
            const steps: string[] = [];
            const outcome = await signInAndCommit({ ...request, guardForm: recording(steps) }, deps(store, server));
            expect(outcome).toMatchObject({ kind: 'committed' });
            expect(steps).toEqual([]);
        });

        it('never calls it when the password is refused before the guard', async () => {
            const server = workspace();
            const { store } = await launch(device, { now: () => T0 });
            const steps: string[] = [];
            setCommitGuard(async () => {
                steps.push('guard');
                return null;
            });
            const outcome = await signInAndCommit(
                { ...request, password: 'wrong', guardForm: recording(steps) },
                deps(store, server),
            );
            expect(outcome).toMatchObject({ kind: 'problem', problem: { kind: 'wrong-credentials' } });
            expect(steps).toEqual([]);
        });
    });
});
