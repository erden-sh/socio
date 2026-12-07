import { randomBytes } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { FetchRequestInit } from 'expo/fetch';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DEACTIVATED_MESSAGE } from '@socio/shared/auth';

import {
    checkPerson,
    commitSignIn,
    type SignInFlowDeps,
    setCommitGuard,
    signInAndCommit,
    type Store,
    USER_DB,
    wipe,
    workspaceId,
    workspaceKeyName,
    workspaceLayout,
} from '../src/data';
import {
    LOGOUT_PATH,
    openCookieJar,
    SESSION_PATH,
    SIGN_IN_PATH,
    signInCopy,
    type SignInResult,
    signInWithPassword,
    type StagedSignIn,
} from '../src/net';

import { addWorkspace, launch, phone, type Phone, sha256 } from './helpers/store';
import { en } from './helpers/words';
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

// The sign-in, end to end under Node: src/net's sign-in against a fake workspace,
// the person check and the commit on the fake phone. A refused sign-in or a cancel leaves
// the phone as it was, each case of the person check leads where it should, and the password is
// in no stored byte and no log.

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
let consoleSpies: Array<ReturnType<typeof vi.spyOn>>;
beforeEach(() => {
    device = phone(mkdtempSync(join(tmpdir(), 'socio-sign-in-')));
    consoleSpies = (['log', 'info', 'warn', 'error', 'debug', 'trace'] as const).map((method) =>
        vi.spyOn(console, method).mockImplementation(() => undefined),
    );
});
afterEach(() => {
    vi.restoreAllMocks();
    rmSync(device.root, { recursive: true, force: true });
});

const signIn = (server: ReturnType<typeof workspace>, email: string, password: string) =>
    signInWithPassword({ origin: ORIGIN, email, password, fetch: server.fetch, userAgent: USER_AGENT, now: () => T0 });

function staged(result: SignInResult): StagedSignIn {
    if (!result.ok) {
        throw new Error(`Expected a sign-in, got ${result.problem.kind}.`);
    }
    return result.signIn;
}

const commit = (store: Store, signedIn: StagedSignIn) =>
    commitSignIn(store, { ...signedIn, name: signedIn.workspaceName }, { hash: sha256 });

/** Every file under the phone's document directory, with its bytes. */
function files(root: string): Array<{ path: string; bytes: Buffer }> {
    return readdirSync(root, { recursive: true, encoding: 'utf8' })
        .map((path) => join(root, path))
        .filter((path) => statSync(path).isFile())
        .map((path) => ({ path, bytes: readFileSync(path) }));
}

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
});
