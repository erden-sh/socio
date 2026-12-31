// Google and Apple on the website, through Socio's sign-in page
// (memos/proposals/cloud/AUTH-WEB-SOCIAL.md). The server starts the flow
// with a nonce bound to this browser by a cookie, the cloud (a fake issuer
// in memory, through the real cloud connection) makes the page and later
// redeems the browser's result for a signed statement. A sign-in finds its
// account by an existing link, or links one by a verified email the provider
// is the authority for (the automatic link, at the end), and makes a web
// session; any other link is made only for the session that started it.
import { randomBytes, randomInt } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { migrateDatabase } from '@socio/data/migrate';
import { SecretBox } from '@socio/foundation/keys/secret-box';
import { INSTALL_HEADER, workspaceManifestSchema } from '@socio/shared/device-sign-in';

import type { BetterAuthProvider } from '../src/server/auth/better-auth.js';
import type { Mailer } from '../src/server/auth/mailer.js';
import { WEB_SOCIAL_PENDING_MAX, safeNext } from '../src/server/auth/web-social-sign-in.js';
import { cloudService, socialVerification } from '../src/server/cloud/layer.js';
import { cloudFromEnv } from '../src/server/cloud/settings.js';
import { authFromEnv } from '../src/server/composition/auth.js';
import { schemas } from '../src/server/modules/index.js';

import { AUTH_PAGE, fakeIssuer, ISSUER, statementClaims, type FakeIssuer } from './fixtures/fake-cloud-issuer.js';
import { expectSessionNamed } from './helpers/session-cookies.js';
import { Store } from './helpers/stores.js';
import { testDatabaseFile } from './helpers/test-database.js';
import { makeTestRuntime } from './helpers/test-runtime.js';

const SECRET = 'test-session-secret-0123456789';
const ORIGIN = 'https://brain.example.test';
const PASSWORD = 'correct-horse-battery';
const START = '/api/auth/web/social/start';
const CALLBACK = '/api/auth/web/social/callback';
const COMPLETE = '/api/auth/web/social/complete';
const unescapeHtml = (text: string) =>
    text.replace(/&#(\d+);/g, (_, code: string) => String.fromCharCode(Number(code)));
/** Where the landing page's meta refresh goes, as the browser reads it (same origin). */
const refreshTarget = (html: string) => {
    const content = /<meta http-equiv="refresh" content="([^"]+)">/.exec(html)?.[1];
    const url = /^0;url=(.+)$/.exec(unescapeHtml(content ?? ''))?.[1];
    expect(url).toBeTruthy();
    const to = new URL(url!, ORIGIN);
    expect(to.origin).toBe(ORIGIN);
    return to;
};
const BINDING = '__Host-socio-social';
const SESSION = '__Host-cb.session_token';
const WEB_CONFIG = { google: { serverClientId: 'test-web-client.apps.example.test', web: true }, apple: { web: true } };

/**
 * A browser's cookies, with its SameSite rules: a cross-site request (the
 * return from Socio's sign-in page, a top-level GET) carries Lax and None
 * cookies, never Strict ones, so no test can pass by sending everything.
 */
class Jar {
    cookies = new Map<string, string>();
    /** Each cookie's SameSite, as set (Lax when it says none, as browsers default). */
    sameSite = new Map<string, 'strict' | 'lax' | 'none'>();
    store(response: Response) {
        expectSessionNamed(response);
        for (const header of response.headers.getSetCookie()) {
            const [pair] = header.split(';');
            const index = pair.indexOf('=');
            const name = pair.slice(0, index).trim();
            const value = pair.slice(index + 1);
            if (!value || /max-age=0/i.test(header)) {
                this.cookies.delete(name);
                this.sameSite.delete(name);
            } else {
                this.cookies.set(name, value);
                const mode = /;\s*samesite=(strict|lax|none)/i.exec(header)?.[1]?.toLowerCase();
                this.sameSite.set(name, (mode as 'strict' | 'lax' | 'none' | undefined) ?? 'lax');
            }
        }
        return response;
    }
    /** The Cookie header for a request from this origin, or a top-level GET from another site. */
    headerFor(site: 'same-origin' | 'cross-site') {
        return [...this.cookies]
            .filter(([name]) => site === 'same-origin' || this.sameSite.get(name) !== 'strict')
            .map(([k, v]) => `${k}=${v}`)
            .join('; ');
    }
    get header() {
        return this.headerFor('same-origin');
    }
}

const fastHasher = {
    hash: async (password: string) => `test:${password}`,
    verify: async ({ hash, password }: { hash: string; password: string }) => hash === `test:${password}`,
};

const cleanups: (() => void | Promise<void>)[] = [];
let logs: string[] = [];
beforeEach(() => {
    logs = [];
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation((line: unknown) => void logs.push(String(line)));
});
afterEach(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) {
        await cleanup();
    }
    vi.restoreAllMocks();
});

/** The cloud connection, enrolled with the fake issuer, as the composition makes it. */
async function cloudSocial(issuer: FakeIssuer, dir: string, enroll: boolean) {
    const store = new Store(testDatabaseFile(join(dir, 'workspace.db')));
    cleanups.push(() => store.close());
    const { token } = issuer.provision();
    const config = {
        cloud: cloudFromEnv({ SOCIO_CLOUD_ISSUER: ISSUER, ...(enroll ? { SOCIO_CLOUD_ENROLLMENT_TOKEN: token } : {}) }),
    };
    const cloud = cloudService({
        config,
        settings: store,
        secrets: store,
        releases: { data: () => ({ version: '0.55.0', commit: 'abc', releases: [] }) },
        host: {
            box: new SecretBox({ current: new Uint8Array(32).fill(7), legacy: SECRET }, 'settings-secrets'),
            origin: ORIGIN,
            notifyAdmins: async () => {},
        },
        transport: issuer.fetch,
    });
    await cloud.work();
    return socialVerification({ config, cloud, transport: issuer.fetch });
}

async function brain(
    options: { config?: Record<string, unknown>; enroll?: boolean; scopes?: string; mailer?: Mailer } = {},
) {
    const dir = mkdtempSync(join(tmpdir(), 'cb-web-social-'));
    const path = join(dir, 'brain.sqlite');
    migrateDatabase(path, schemas, { backupDirectory: join(dir, 'backups') });
    const auth = authFromEnv(
        { AUTH_PROVIDER: 'betterauth', APP_ORIGIN: ORIGIN, SESSION_SECRET: SECRET, AUTH_TRUST_PROXY: 'true' },
        '127.0.0.1',
        { database: path, hasher: fastHasher, ...(options.mailer ? { mailer: options.mailer } : {}) },
    );
    const provider = auth.provider as BetterAuthProvider;
    const { app, dispose } = await makeTestRuntime({
        database: path,
        config: { baseUrl: 'https://model.invalid' },
        app: { config: { mode: 'live' as const, baseUrl: 'https://model.invalid' }, origin: [ORIGIN], auth },
    });
    const issuer = fakeIssuer();
    issuer.scopes = options.scopes ?? 'reports:write social:verify';
    issuer.socialConfig = options.config ?? WEB_CONFIG;
    provider.useSocialVerifier(await cloudSocial(issuer, dir, options.enroll ?? true));
    const db = new DatabaseSync(path);
    cleanups.push(async () => {
        db.close();
        provider.close();
        await dispose();
        rmSync(dir, { recursive: true, force: true });
    });
    const call = async (
        jar: Jar,
        path: string,
        init: {
            body?: unknown;
            headers?: Record<string, string>;
            ip?: string;
            /** Where the request comes from, as a browser says and decides its cookies by. */
            site?: 'same-origin' | 'cross-site';
        } = {},
    ) => {
        const site = init.site ?? 'same-origin';
        const cookie = jar.headerFor(site);
        return jar.store(
            await app.request(path, {
                method: init.body === undefined ? 'GET' : 'POST',
                headers: {
                    'x-forwarded-for': init.ip ?? `10.${randomInt(256)}.${randomInt(256)}.${randomInt(256)}`,
                    'sec-fetch-site': site,
                    ...(init.body === undefined ? {} : { origin: ORIGIN, 'content-type': 'application/json' }),
                    ...(cookie ? { cookie } : {}),
                    ...init.headers,
                },
                body: init.body === undefined ? undefined : JSON.stringify(init.body),
            }),
        );
    };
    const account = async (email: string, name: string) => {
        await provider.createAccount({ email, name, role: 'member', password: PASSWORD });
        return db.prepare('SELECT id FROM auth_user WHERE email = ?').get(email) as { id: string };
    };
    const signIn = async (email: string) => {
        const jar = new Jar();
        const response = await call(jar, '/api/auth/sign-in/email', { body: { email, password: PASSWORD } });
        expect(response.status).toBe(200);
        return jar;
    };
    /** A link as the app makes one, straight in the database. */
    const linkRow = (accountId: string, provider: 'google' | 'apple', sub: string) =>
        db
            .prepare(
                'INSERT INTO auth_account(id, accountId, providerId, userId, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?)',
            )
            .run(
                randomBytes(8).toString('hex'),
                sub,
                `${provider}-native`,
                accountId,
                new Date().toISOString(),
                new Date().toISOString(),
            );
    const start = async (
        jar: Jar,
        provider: 'google' | 'apple',
        purpose: 'signin' | 'link' = 'signin',
        next?: string,
        ip?: string,
    ) => {
        const response = await call(jar, START, {
            body: { provider, purpose, ...(next === undefined ? {} : { next }) },
            ip,
        });
        return { response, body: (await response.json()) as { url?: string; code?: string; error?: string } };
    };
    /** The browser's return from Socio's sign-in page: a top-level navigation from another site. */
    const landing = (jar: Jar, query: string) =>
        call(jar, `${CALLBACK}?${query}`, { site: 'cross-site', headers: { 'sec-fetch-mode': 'navigate' } });
    /**
     * The browser's return: the cross-site GET (Strict cookies withheld)
     * answers a page of this origin, whose meta refresh the browser follows,
     * from this origin, with every cookie. The page's last answer.
     */
    const back = async (jar: Jar, query: string, ip?: string) => {
        const page = await landing(jar, query);
        expect(page.status).toBe(200);
        const to = refreshTarget(await page.text());
        expect(to.pathname).toBe(COMPLETE);
        return call(jar, `${to.pathname}${to.search}`, { headers: { 'sec-fetch-mode': 'navigate' }, ip });
    };
    /** Start, sign in at the provider as `sub`, and come back. */
    const flow = async (
        jar: Jar,
        provider: 'google' | 'apple',
        sub: string,
        options: { purpose?: 'signin' | 'link'; next?: string; claims?: Record<string, unknown>; ip?: string } = {},
    ) => {
        const { response, body } = await start(jar, provider, options.purpose, options.next);
        expect(response.status).toBe(200);
        const r = issuer.completeWeb(body.url!, sub, options.claims);
        return { r, response: await back(jar, `r=${r}`, options.ip) };
    };
    const signedIn = async (jar: Jar) =>
        ((await (await call(jar, '/api/auth/session')).json()) as { user: { id: string } | null }).user;
    const savePolicy = (policy: Record<string, unknown>) => {
        db.prepare(
            `INSERT INTO access_policy(id, version, policy, updatedAt, updatedBy) VALUES (1, 1, ?, ?, 'test')
             ON CONFLICT(id) DO UPDATE SET policy = excluded.policy, version = version + 1`,
        ).run(JSON.stringify(policy), Date.now());
    };
    const methods = async () =>
        ((await (await call(new Jar(), '/api/auth/session')).json()) as { methods: { social?: string[] } }).methods;
    const manifest = async () =>
        workspaceManifestSchema.parse(await (await app.request('/.well-known/socio/workspace')).json());
    return {
        app,
        provider,
        issuer,
        db,
        call,
        account,
        signIn,
        linkRow,
        start,
        back,
        landing,
        flow,
        signedIn,
        savePolicy,
        methods,
        manifest,
    };
}
type Brain = Awaited<ReturnType<typeof brain>>;

const location = (response: Response) => {
    const to = new URL(response.headers.get('location')!);
    expect(to.origin).toBe(ORIGIN);
    return to;
};

async function adaLinked(b: Brain, provider: 'google' | 'apple' = 'google') {
    const ada = await b.account('ada@example.com', 'Ada');
    b.linkRow(ada.id, provider, `${provider}-sub-ada`);
    return ada;
}

it.each(['google', 'apple'] as const)('ends the session a sign-in with %s takes the place of', async (provider) => {
    const b = await brain();
    const ada = await adaLinked(b, provider);
    const bob = await b.account('bob@example.com', 'Bob');
    const jar = await b.signIn('bob@example.com');
    const left = () => b.db.prepare('SELECT userId FROM auth_session').all();
    expect(left()).toEqual([{ userId: bob.id }]);
    await b.flow(jar, provider, `${provider}-sub-ada`);
    expect(left()).toEqual([{ userId: ada.id }]);
    // And this one's is ended by the next, with the session cookie held back or not.
    jar.cookies.delete(SESSION);
    await b.call(jar, '/api/auth/sign-in/email', { body: { email: 'bob@example.com', password: PASSWORD } });
    expect(left()).toEqual([{ userId: bob.id }]);
});

describe('start', () => {
    it('answers the cloud’s page and sets a binding cookie whose hash alone is stored with the nonce', async () => {
        const b = await brain();
        const jar = new Jar();
        const before = Date.now();
        const { response, body } = await b.start(jar, 'google', 'signin', '/spaces/1?tab=pages');
        expect(response.status).toBe(200);
        expect(body.url).toMatch(new RegExp(`^${AUTH_PAGE}/s\\?t=`));
        const cookie = response.headers.getSetCookie().find((header) => header.startsWith(`${BINDING}=`))!;
        // __Host-: no page on a subdomain can plant one (cookie tossing).
        expect(cookie).toMatch(/; Max-Age=600; Path=\/; HttpOnly; Secure; SameSite=Lax$/);
        const binding = jar.cookies.get(BINDING)!;
        expect(Buffer.from(binding, 'base64url')).toHaveLength(32);
        const rows = b.db.prepare('SELECT * FROM auth_social_web_nonce').all() as Record<string, unknown>[];
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({
            provider: 'google',
            purpose: 'web-signin',
            sessionId: null,
            next: '/spaces/1?tab=pages',
            usedAt: null,
        });
        expect(Number(rows[0]!.expiresAt) - before).toBeGreaterThanOrEqual(10 * 60_000);
        expect(Number(rows[0]!.expiresAt) - Date.now()).toBeLessThanOrEqual(10 * 60_000);
        expect(JSON.stringify(rows)).not.toContain(binding);
        // The issuer got the raw nonce, which the row holds only as a hash; no next, no return address.
        const sent = JSON.parse(b.issuer.requests.find((request) => request.path === '/v1/social/web/start')!.body);
        expect(Object.keys(sent).sort()).toEqual(['nonce', 'provider', 'purpose']);
        expect(sent).toMatchObject({ provider: 'google', purpose: 'signin' });
        expect(JSON.stringify(rows)).not.toContain(sent.nonce);
        // The app's nonces are another table, with their own 5 minutes.
        expect(b.db.prepare('SELECT count(*) AS n FROM auth_social_nonce').get()).toEqual({ n: 0 });
    });

    it.each([
        ['an absolute URL', 'https://evil.example.com/'],
        ['a protocol-relative URL', '//evil.example.com/x'],
        ['a backslash', '/\\evil.example.com'],
        ['a backslash later on', '/x\\..\\y'],
        ['a scheme', 'javascript:alert(1)'],
        ['the API', '/api/auth/device/start'],
        ['a control character', '/x\ny'],
        ['nothing like a path', 'spaces'],
        // Normalized, these would be protocol-relative (`//evil…`): checked after normalizing.
        ['a dot segment before //', '/a/..//evil.example.com/path'],
        ['dot segments before //', '/a/b/../..//evil.example.com'],
        ['a percent-encoded //', '/%2F%2Fevil.example.com'],
        ['a percent-encoded backslash', '/%5Cevil.example.com'],
        ['mixed encodings', '/%2f%5cevil.example.com'],
        ['an encoded dot segment before //', '/a/%2e%2e//evil.example.com'],
    ])('stores / for %s as next', async (_, next) => {
        const b = await brain();
        const { response } = await b.start(new Jar(), 'google', 'signin', next);
        expect(response.status).toBe(200);
        expect(b.db.prepare('SELECT next FROM auth_social_web_nonce').get()).toEqual({ next: '/' });
    });

    it.each([
        '/a/..//evil.example.com/path',
        '/%2F%2Fevil.example.com',
        '/%5Cevil.example.com',
        '/a/%2e%2e//evil.example.com',
        '//evil.example.com',
        '/\\evil.example.com',
    ])('never makes %s a path that leaves the origin', (next) => {
        const kept = safeNext(next, ORIGIN);
        expect(new URL(kept, ORIGIN).origin).toBe(ORIGIN);
        expect(kept).toBe('/');
    });

    it('keeps a same-origin path, its query and fragment', () => {
        expect(safeNext('/connect/x?y=1#z', ORIGIN)).toBe('/connect/x?y=1#z');
        expect(safeNext('/a/../b', ORIGIN)).toBe('/b');
        expect(safeNext(undefined, ORIGIN, '/settings')).toBe('/settings');
    });

    it('refuses a sixth start a minute from one address', async () => {
        const b = await brain();
        for (let i = 0; i < 5; i++) {
            expect((await b.start(new Jar(), 'google', 'signin', undefined, '10.9.9.9')).response.status).toBe(200);
        }
        const refused = await b.start(new Jar(), 'google', 'signin', undefined, '10.9.9.9');
        expect(refused.response.status).toBe(429);
        expect(refused.response.headers.get('retry-after')).toBe('60');
        expect(refused.body).toMatchObject({ code: 'too_many' });
        expect((await b.start(new Jar(), 'google', 'signin', undefined, '10.9.9.10')).response.status).toBe(200);
    });

    it(`refuses a start beyond ${WEB_SOCIAL_PENDING_MAX} waiting flows, with no call to the cloud`, async () => {
        const b = await brain();
        const insert = b.db.prepare(
            "INSERT INTO auth_social_web_nonce(nonceHash, bindHash, provider, purpose, next, createdAt, expiresAt) VALUES (?, ?, 'google', 'web-signin', '/', ?, ?)",
        );
        // One transaction: 200 commits are slow on a loaded machine.
        b.db.exec('BEGIN');
        for (let i = 0; i < WEB_SOCIAL_PENDING_MAX; i++) {
            insert.run(`n${i}`, `b${i}`, Date.now(), Date.now() + 60_000);
        }
        b.db.exec('COMMIT');
        const refused = await b.start(new Jar(), 'apple');
        expect(refused.response.status).toBe(429);
        expect(refused.body).toMatchObject({ code: 'too_many' });
        expect(b.issuer.requests.some((request) => request.path === '/v1/social/web/start')).toBe(false);
        // Used ones don't count.
        b.db.prepare("UPDATE auth_social_web_nonce SET usedAt = 1 WHERE nonceHash = 'n0'").run();
        expect((await b.start(new Jar(), 'apple')).response.status).toBe(200);
    });

    it('maps the cloud’s refusals: origin or provider unavailable, and its Retry-After', async () => {
        const b = await brain();
        const answer =
            (status: number, body: unknown, headers: Record<string, string> = {}) =>
            () =>
                new Response(JSON.stringify(body), {
                    status,
                    headers: { 'content-type': 'application/json', ...headers },
                });
        for (const [status, error] of [
            [409, 'origin_unavailable'],
            [422, 'provider_unavailable'],
        ] as const) {
            b.issuer.socialWebStart = answer(status, { error });
            const refused = await b.start(new Jar(), 'google');
            expect(refused.response.status).toBe(503);
            expect(refused.body).toMatchObject({ code: 'provider_unavailable' });
        }
        b.issuer.socialWebStart = answer(429, { error: 'rate_limited' }, { 'retry-after': '42' });
        const limited = await b.start(new Jar(), 'google');
        expect(limited.response.status).toBe(429);
        expect(limited.response.headers.get('retry-after')).toBe('42');
        expect(limited.response.headers.getSetCookie()).toEqual([]);
        // A start that went nowhere leaves nothing waiting.
        expect(b.db.prepare('SELECT count(*) AS n FROM auth_social_web_nonce').get()).toEqual({ n: 0 });
    });

    it('refuses a link without a session, a provider the policy turned off, and a bad body', async () => {
        const b = await brain();
        expect((await b.start(new Jar(), 'google', 'link')).body).toMatchObject({ code: 'not_authorized' });
        b.savePolicy({ apple: false });
        expect((await b.start(new Jar(), 'apple')).body).toMatchObject({ code: 'method_off' });
        const bad = await b.call(new Jar(), START, { body: { provider: 'github', purpose: 'signin' } });
        expect(bad.status).toBe(400);
    });
});

describe('sign-in', () => {
    it.each(['google', 'apple'] as const)(
        'signs a linked person in with %s: a web session with that method, then next',
        async (provider) => {
            const b = await brain();
            const ada = await adaLinked(b, provider);
            const jar = new Jar();
            const { response } = await b.flow(jar, provider, `${provider}-sub-ada`, { next: '/spaces/1?tab=pages' });
            expect(response.status).toBe(302);
            expect(location(response).pathname + location(response).search).toBe('/spaces/1?tab=pages');
            expect(jar.cookies.has(BINDING)).toBe(false);
            expect(jar.cookies.has(SESSION)).toBe(true);
            expect(await b.signedIn(jar)).not.toBeNull();
            const sessions = b.db
                .prepare('SELECT signInMethod, deviceId FROM auth_session WHERE userId = ?')
                .all(ada.id) as { signInMethod: string; deviceId: string | null }[];
            expect(sessions).toEqual([{ signInMethod: provider, deviceId: null }]);
            expect(logs.join('\n')).not.toMatch(/sub-ada|ada@example/);
        },
    );

    it('finds no account by email and makes none: not_linked', async () => {
        const b = await brain();
        await b.account('ada@example.com', 'Ada');
        const jar = new Jar();
        const { response } = await b.flow(jar, 'google', 'google-sub-stranger');
        const to = location(response);
        expect(to.pathname).toBe('/');
        expect(to.searchParams.get('error')).toBe('social_not_linked');
        expect(jar.cookies.has(SESSION)).toBe(false);
        expect(b.db.prepare('SELECT count(*) AS n FROM auth_user').get()).toEqual({ n: 1 });
    });

    it('refuses a result without this browser’s cookie, or with another browser’s (login CSRF)', async () => {
        const b = await brain();
        await adaLinked(b);
        // The attacker starts and finishes a flow as themselves, then hands the result to a victim.
        const attacker = new Jar();
        const { body } = await b.start(attacker, 'google');
        const r = b.issuer.completeWeb(body.url!, 'google-sub-ada');
        const victim = new Jar();
        const bare = await b.back(victim, `r=${r}`);
        expect(location(bare).searchParams.get('error')).toBe('social_nonce_invalid');
        // A victim with a flow of their own: the result names the attacker's nonce, not theirs.
        await b.start(victim, 'google');
        const crossed = await b.back(victim, `r=${r}`);
        expect(location(crossed).searchParams.get('error')).toBe('social_nonce_invalid');
        expect(victim.cookies.has(SESSION)).toBe(false);
        expect(b.db.prepare('SELECT count(*) AS n FROM auth_session').get()).toEqual({ n: 0 });
    });

    it('refuses a statement for another nonce or another provider', async () => {
        const b = await brain();
        await adaLinked(b);
        for (const extra of [{ nonce: 'x'.repeat(43) }, { provider: 'apple' }]) {
            const jar = new Jar();
            const { body } = await b.start(jar, 'google');
            const r = b.issuer.completeWeb(body.url!, 'google-sub-ada', extra);
            const response = await b.back(jar, `r=${r}`);
            expect(location(response).searchParams.get('error')).toMatch(/^social_(nonce_invalid|failed)$/);
            expect(jar.cookies.has(SESSION)).toBe(false);
        }
    });

    it('refuses a statement for another deployment', async () => {
        const b = await brain();
        await adaLinked(b);
        const jar = new Jar();
        const { body } = await b.start(jar, 'google');
        const r = b.issuer.completeWeb(body.url!, 'google-sub-ada', { aud: 'dep_SOMEONEELSE' });
        const response = await b.back(jar, `r=${r}`);
        expect(location(response).searchParams.get('error')).toBe('social_failed');
        expect(jar.cookies.has(SESSION)).toBe(false);
    });

    it('answers nonce_invalid for a replayed result', async () => {
        const b = await brain();
        await adaLinked(b);
        const jar = new Jar();
        const { body } = await b.start(jar, 'google');
        const r = b.issuer.completeWeb(body.url!, 'google-sub-ada');
        const binding = jar.cookies.get(BINDING)!;
        expect(location(await b.back(jar, `r=${r}`)).searchParams.get('error')).toBeNull();
        // The same browser cookie and result again: the issuer's 422, and the nonce used.
        const again = new Jar();
        again.cookies.set(BINDING, binding);
        expect(location(await b.back(again, `r=${r}`)).searchParams.get('error')).toBe('social_nonce_invalid');
        expect(b.db.prepare('SELECT count(*) AS n FROM auth_session').get()).toEqual({ n: 1 });
    });

    it('refuses a flow older than 10 minutes', async () => {
        const b = await brain();
        await adaLinked(b);
        const jar = new Jar();
        const { body } = await b.start(jar, 'google', 'signin', '/later');
        const r = b.issuer.completeWeb(body.url!, 'google-sub-ada');
        b.db.prepare('UPDATE auth_social_web_nonce SET expiresAt = ?').run(Date.now() - 1);
        const response = await b.back(jar, `r=${r}`);
        expect(location(response).pathname).toBe('/later');
        expect(location(response).searchParams.get('error')).toBe('social_nonce_invalid');
        expect(b.issuer.requests.some((request) => request.path === '/v1/social/web/redeem')).toBe(false);
    });

    it.each([
        ['canceled', 'social_canceled'],
        ['provider_unavailable', 'social_provider_unavailable'],
        ['expired', 'social_expired'],
        ['<script>alert(1)</script>', 'social_failed'],
        ['access_denied', 'social_failed'],
    ])('maps ?error=%s to %s, never echoing it, and spends the flow', async (error, code) => {
        const b = await brain();
        const jar = new Jar();
        await b.start(jar, 'google', 'signin', '/here');
        const response = await b.back(jar, `error=${encodeURIComponent(error)}`);
        const to = location(response);
        expect(to.pathname).toBe('/here');
        expect(to.searchParams.get('error')).toBe(code);
        expect(response.headers.get('location')).not.toContain('script');
        expect(jar.cookies.has(BINDING)).toBe(false);
        expect(b.db.prepare('SELECT usedAt FROM auth_social_web_nonce').get()).toEqual({ usedAt: expect.any(Number) });
    });

    it('refuses once the policy turned the provider off meanwhile, and a deactivated person', async () => {
        const b = await brain();
        const ada = await adaLinked(b);
        const jar = new Jar();
        const { body } = await b.start(jar, 'google');
        const r = b.issuer.completeWeb(body.url!, 'google-sub-ada');
        b.savePolicy({ google: false });
        expect(location(await b.back(jar, `r=${r}`)).searchParams.get('error')).toBe('social_method_off');
        b.savePolicy({});
        b.db.prepare('UPDATE auth_user SET banned = 1 WHERE id = ?').run(ada.id);
        const other = new Jar();
        const second = await b.start(other, 'google');
        const r2 = b.issuer.completeWeb(second.body.url!, 'google-sub-ada');
        expect(location(await b.back(other, `r=${r2}`)).searchParams.get('error')).toBe('social_deactivated');
        expect(b.db.prepare('SELECT count(*) AS n FROM auth_session').get()).toEqual({ n: 0 });
    });

    it('waits off the thread for a write that another unit in this process holds across an await', async () => {
        const b = await brain();
        await adaLinked(b);
        const jar = new Jar();
        const { body } = await b.start(jar, 'google', 'signin', '/after');
        const r = b.issuer.completeWeb(body.url!, 'google-sub-ada');
        const page = await b.landing(jar, `r=${r}`);
        const to = refreshTarget(await page.text());
        // Another connection to the file (as the app's unit of work) takes the
        // write lock and commits from a timer, which runs only while the thread
        // is free. Waiting on the thread instead held it for the whole 5 s
        // busy timeout, and then failed the sign-in.
        b.db.exec('BEGIN IMMEDIATE');
        b.db.prepare("UPDATE auth_user SET name = name WHERE email = 'ada@example.com'").run();
        let committedAt = 0;
        setTimeout(() => {
            b.db.exec('COMMIT');
            committedAt = performance.now();
        }, 100);
        const response = await b.call(jar, `${to.pathname}${to.search}`, { headers: { 'sec-fetch-mode': 'navigate' } });
        expect(committedAt).toBeGreaterThan(0);
        expect(location(response).pathname).toBe('/after');
        expect(location(response).searchParams.get('error')).toBeNull();
        expect(await b.signedIn(jar)).not.toBeNull();
    });

    it('can’t be finished through Better Auth’s own handler', async () => {
        const b = await brain();
        const response = await b.call(new Jar(), '/api/auth/web/social/finish', {
            body: { binding: 'x', result: 'y' },
        });
        expect(response.status).toBe(404);
    });
});

describe('the return from Socio’s sign-in page', () => {
    it('answers a page of this origin that redeems nothing yet, without the Strict session cookie', async () => {
        const b = await brain();
        await b.account('ada@example.com', 'Ada');
        const web = await b.signIn('ada@example.com');
        const { body } = await b.start(web, 'google', 'link');
        const r = b.issuer.completeWeb(body.url!, 'google-sub-ada');
        // The cross-site return carries the Lax binding, not the Strict session.
        expect(web.sameSite.get(SESSION)).toBe('strict');
        expect(web.sameSite.get(BINDING)).toBe('lax');
        expect(web.headerFor('cross-site')).toContain(`${BINDING}=`);
        expect(web.headerFor('cross-site')).not.toContain(SESSION);
        const page = await b.landing(web, `r=${r}`);
        expect(page.status).toBe(200);
        expect(page.headers.get('content-type')).toMatch(/^text\/html/);
        expect(page.headers.get('cache-control')).toBe('no-store');
        expect(page.headers.get('referrer-policy')).toBe('no-referrer');
        const html = await page.text();
        // It goes on by a meta refresh to complete, with the same query; no
        // script, and a policy that runs none and allows no form.
        const to = refreshTarget(html);
        expect(to.pathname).toBe(COMPLETE);
        expect(to.searchParams.get('r')).toBe(r);
        expect(html).not.toMatch(/<script|<form/i);
        expect(page.headers.get('content-security-policy')).toBe(
            "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
        );
        // If nothing happens, a link to the same place, but only after 10 s
        // (hidden until then, from screen readers too): a click while the
        // refresh's complete is on its way would send a second one.
        const link = /<a class="later" href="([^"]+)">Continue signing in<\/a>/.exec(html)?.[1];
        expect(unescapeHtml(link!)).toBe(`${to.pathname}${to.search}`);
        expect(html).toContain(
            '.later{visibility:hidden;animation:later 0s 10s forwards}@keyframes later{to{visibility:visible}}',
        );
        expect(html.match(/<a /g)).toHaveLength(1);
        // Nothing redeemed, the binding kept, nothing linked yet.
        expect(b.issuer.requests.some((request) => request.path === '/v1/social/web/redeem')).toBe(false);
        expect(web.cookies.has(BINDING)).toBe(true);
        expect(page.headers.getSetCookie()).toEqual([]);
        expect(b.db.prepare("SELECT count(*) AS n FROM auth_account WHERE providerId = 'google-native'").get()).toEqual(
            { n: 0 },
        );
    });

    it('escapes what the return carried', async () => {
        const b = await brain();
        const carried = '"><script>alert(1)</script>';
        const html = await (await b.landing(new Jar(), `error=${encodeURIComponent(carried)}&r=a"b`)).text();
        expect(html).not.toMatch(/<script/i);
        const to = refreshTarget(html);
        expect(to.searchParams.get('error')).toBe(carried);
        expect(to.searchParams.get('r')).toBe('a"b');
    });

    it('redeems only on this origin’s own request: complete from another site is refused', async () => {
        const b = await brain();
        await adaLinked(b);
        const jar = new Jar();
        const { body } = await b.start(jar, 'google');
        const r = b.issuer.completeWeb(body.url!, 'google-sub-ada');
        const refused = await b.call(jar, `${COMPLETE}?r=${r}`, { site: 'cross-site' });
        expect(refused.status).toBe(403);
        expect(b.issuer.requests.some((request) => request.path === '/v1/social/web/redeem')).toBe(false);
        expect(jar.cookies.has(SESSION)).toBe(false);
        // The flow still finishes from this origin, once.
        const done = await b.back(jar, `r=${r}`);
        expect(location(done).searchParams.get('error')).toBeNull();
        expect(b.issuer.requests.filter((request) => request.path === '/v1/social/web/redeem')).toHaveLength(1);
    });
});

describe('one redeem per flow', () => {
    const redeems = (b: Brain) =>
        b.issuer.requests.filter((request) => request.path === '/v1/social/web/redeem').length;
    /** A raw client's complete with this binding, from its own address unless told. */
    const complete = (b: Brain, binding: string, query: string, ip?: string) => {
        const jar = new Jar();
        jar.cookies.set(BINDING, binding);
        return b.call(jar, `${COMPLETE}?${query}`, { ip });
    };

    it('reaches the cloud once, however often a kept binding comes back with made-up results', async () => {
        const b = await brain();
        await adaLinked(b);
        const jar = new Jar();
        await b.start(jar, 'google');
        const binding = jar.cookies.get(BINDING)!;
        for (let i = 0; i < 20; i++) {
            const response = await complete(b, binding, `r=${randomBytes(32).toString('base64url')}`);
            expect(location(response).searchParams.get('error')).toBe('social_nonce_invalid');
        }
        expect(redeems(b)).toBe(1);
        expect(b.db.prepare('SELECT redeemStartedAt, usedAt FROM auth_social_web_nonce').get()).toEqual({
            redeemStartedAt: expect.any(Number),
            usedAt: expect.any(Number),
        });
    });

    it('redeems once for two completes at the same time with one binding', async () => {
        const b = await brain();
        await adaLinked(b);
        const jar = new Jar();
        const { body } = await b.start(jar, 'google');
        const r = b.issuer.completeWeb(body.url!, 'google-sub-ada');
        const binding = jar.cookies.get(BINDING)!;
        const answers = await Promise.all([complete(b, binding, `r=${r}`), complete(b, binding, `r=${r}`)]);
        expect(redeems(b)).toBe(1);
        const errors = answers.map((response) => location(response).searchParams.get('error')).sort();
        expect(errors).toEqual(['social_nonce_invalid', null].sort());
        expect(b.db.prepare('SELECT count(*) AS n FROM auth_session').get()).toEqual({ n: 1 });
    });

    it('stays spent after the cloud refused it: no second call', async () => {
        const b = await brain();
        await adaLinked(b);
        const jar = new Jar();
        const { body } = await b.start(jar, 'google');
        const r = b.issuer.completeWeb(body.url!, 'google-sub-ada');
        const binding = jar.cookies.get(BINDING)!;
        const redeem = b.issuer.socialWebRedeem;
        b.issuer.socialWebRedeem = () =>
            new Response(JSON.stringify({ error: 'result_invalid' }), {
                status: 422,
                headers: { 'content-type': 'application/json' },
            });
        expect(location(await complete(b, binding, `r=${r}`)).searchParams.get('error')).toBe('social_nonce_invalid');
        b.issuer.socialWebRedeem = redeem;
        expect(location(await complete(b, binding, `r=${r}`)).searchParams.get('error')).toBe('social_nonce_invalid');
        expect(redeems(b)).toBe(1);
        // And after the cloud was unreachable, the same.
        const other = new Jar();
        const second = await b.start(other, 'google');
        const r2 = b.issuer.completeWeb(second.body.url!, 'google-sub-ada');
        b.issuer.down = 'network';
        expect(location(await complete(b, other.cookies.get(BINDING)!, `r=${r2}`)).searchParams.get('error')).toBe(
            'social_provider_unavailable',
        );
        b.issuer.down = false;
        expect(location(await complete(b, other.cookies.get(BINDING)!, `r=${r2}`)).searchParams.get('error')).toBe(
            'social_nonce_invalid',
        );
        expect(redeems(b)).toBe(2);
    });

    it('refuses an eleventh complete a minute from one address before anything goes out', async () => {
        const b = await brain();
        await adaLinked(b);
        const jar = new Jar();
        const { body } = await b.start(jar, 'google');
        const r = b.issuer.completeWeb(body.url!, 'google-sub-ada');
        const binding = jar.cookies.get(BINDING)!;
        for (let i = 0; i < 10; i++) {
            expect((await b.call(new Jar(), `${COMPLETE}?r=x`, { ip: '10.7.7.7' })).status).toBe(302);
        }
        const limited = await complete(b, binding, `r=${r}`, '10.7.7.7');
        expect(limited.status).toBe(429);
        expect(limited.headers.get('retry-after')).toBe('60');
        expect(redeems(b)).toBe(0);
        // The flow is untouched: from another address it finishes.
        const done = await complete(b, binding, `r=${r}`, '10.7.7.8');
        expect(location(done).searchParams.get('error')).toBeNull();
        expect(redeems(b)).toBe(1);
    });
});

describe('the same return completed twice', () => {
    const redeems = (b: Brain) =>
        b.issuer.requests.filter((request) => request.path === '/v1/social/web/redeem').length;
    const sessions = (b: Brain) => (b.db.prepare('SELECT count(*) AS n FROM auth_session').get() as { n: number }).n;
    /** Where a complete with this jar and query goes. */
    const target = async (b: Brain, jar: Jar, query: string) => {
        const response = await b.call(jar, `${COMPLETE}?${query}`, { headers: { 'sec-fetch-mode': 'navigate' } });
        expect(response.status).toBe(302);
        return response.headers.get('location');
    };

    it('sends the browser the flow signed in on to next, with no second redeem or session', async () => {
        const b = await brain();
        await adaLinked(b);
        const jar = new Jar();
        const { r, response } = await b.flow(jar, 'google', 'google-sub-ada', { next: '/spaces/1?tab=pages' });
        expect(location(response).searchParams.get('error')).toBeNull();
        expect(jar.cookies.has(BINDING)).toBe(false);
        // Back, a reload, or the link once the first answer arrived: the same return again.
        const again = await b.back(jar, `r=${r}`);
        expect(again.status).toBe(302);
        expect(location(again).pathname + location(again).search).toBe('/spaces/1?tab=pages');
        expect(await b.signedIn(jar)).not.toBeNull();
        expect(redeems(b)).toBe(1);
        expect(sessions(b)).toBe(1);
        expect(logs.join('\n')).toContain('came again from the browser it signed in');
        // The flow keeps hashes only: neither the result nor the session's id.
        const row = b.db.prepare('SELECT * FROM auth_social_web_nonce').get() as Record<string, unknown>;
        const session = b.db.prepare('SELECT id, token FROM auth_session').get() as { id: string; token: string };
        expect(row.resultHash).toEqual(expect.any(String));
        expect(row.sessionHash).toEqual(expect.any(String));
        for (const secret of [r, session.id, session.token]) {
            expect(JSON.stringify(row)).not.toContain(secret);
        }
    });

    it('refuses it from another browser, or this one without its session, as it refuses any spent flow', async () => {
        const b = await brain();
        await adaLinked(b);
        const jar = new Jar();
        const { body } = await b.start(jar, 'google', 'signin', '/later');
        const binding = jar.cookies.get(BINDING)!;
        const r = b.issuer.completeWeb(body.url!, 'google-sub-ada');
        expect(location(await b.back(jar, `r=${r}`)).searchParams.get('error')).toBeNull();
        // This browser without its session (signed out meanwhile, or the cookie lost).
        const bare = new Jar();
        expect(await target(b, bare, `r=${r}`)).toBe(await target(b, new Jar(), 'r=x'));
        expect(location(await b.call(bare, `${COMPLETE}?r=${r}`)).searchParams.get('error')).toBe(
            'social_nonce_invalid',
        );
        // With the flow's binding cookie but no session: refused as a spent flow.
        const kept = new Jar();
        kept.cookies.set(BINDING, binding);
        const keptTo = new URL((await target(b, kept, `r=${r}`))!);
        expect(keptTo.pathname).toBe('/later');
        expect(keptTo.searchParams.get('error')).toBe('social_nonce_invalid');
        // Another browser of the same person, signed in by password: its session isn't the flow's.
        const other = await b.signIn('ada@example.com');
        expect(await target(b, other, `r=${r}`)).toBe(await target(b, other, 'r=x'));
        other.cookies.set(BINDING, binding);
        const otherTo = new URL((await target(b, other, `r=${r}`))!);
        expect(otherTo.pathname).toBe('/later');
        expect(otherTo.searchParams.get('error')).toBe('social_nonce_invalid');
        // The browser the flow signed in, with a binding cookie that names no
        // flow (well-formed or not): a cookie that is there must name this flow.
        for (const stray of ['A'.repeat(43), 'not-a-binding']) {
            jar.cookies.set(BINDING, stray);
            const strayTo = new URL((await target(b, jar, `r=${r}`))!);
            expect(strayTo.searchParams.get('social_link')).toBe('nonce_invalid');
            jar.cookies.delete(BINDING);
        }
        // The browser the flow signed in, with another result: not this return.
        expect(await target(b, jar, 'r=x')).toBe(await target(b, other, 'r=x'));
        expect(redeems(b)).toBe(1);
        expect(sessions(b)).toBe(2);
        expect(logs.join('\n')).not.toContain('came again');
    });

    it('refuses it once the flow expired', async () => {
        const b = await brain();
        await adaLinked(b);
        const jar = new Jar();
        const { r } = await b.flow(jar, 'google', 'google-sub-ada', { next: '/later' });
        b.db.prepare('UPDATE auth_social_web_nonce SET expiresAt = ?').run(Date.now() - 1);
        const again = await b.back(jar, `r=${r}`);
        expect(again.headers.get('location')).toBe(await target(b, jar, 'r=x'));
        expect(location(again).searchParams.get('social_link') ?? location(again).searchParams.get('error')).toBe(
            'nonce_invalid',
        );
        expect(logs.join('\n')).not.toContain('came again');
    });

    it('never sends on a link’s flow, nor a sign-in that made no session', async () => {
        const b = await brain();
        await b.account('ada@example.com', 'Ada');
        // A sign-in with no linked account: refused, no session to repeat.
        const stranger = new Jar();
        const { r } = await b.flow(stranger, 'google', 'google-sub-stranger');
        expect(location(await b.back(stranger, `r=${r}`)).searchParams.get('error')).toBe('social_nonce_invalid');
        // A link from Settings, then the same return again from that session.
        const web = await b.signIn('ada@example.com');
        const linked = await b.flow(web, 'google', 'google-sub-ada', { purpose: 'link' });
        expect(location(linked.response).searchParams.get('social_link')).toBe('linked');
        const again = await b.back(web, `r=${linked.r}`);
        expect(location(again).searchParams.get('social_link')).toBe('nonce_invalid');
        expect(logs.join('\n')).not.toContain('came again');
    });
});

describe('link from Settings', () => {
    it.each(['google', 'apple'] as const)(
        'links %s to the session that started it, then back to Settings',
        async (provider) => {
            const b = await brain();
            const ada = await b.account('ada@example.com', 'Ada');
            const web = await b.signIn('ada@example.com');
            const { response } = await b.flow(web, provider, `${provider}-sub-ada`, { purpose: 'link' });
            const to = location(response);
            expect(`${to.pathname}${to.hash}`).toBe('/settings/account#sign-in-methods');
            expect(to.searchParams.get('social_link')).toBe('linked');
            expect(b.db.prepare('SELECT purpose, sessionId FROM auth_social_web_nonce').get()).toMatchObject({
                purpose: 'web-link',
                sessionId: expect.any(String),
            });
            expect(
                b.db
                    .prepare('SELECT userId, accountId FROM auth_account WHERE providerId = ?')
                    .all(`${provider}-native`),
            ).toEqual([{ userId: ada.id, accountId: `${provider}-sub-ada` }]);
            // Listed as the app's links are, and the person signs in with it next time.
            const links = (await (await b.call(web, '/api/auth/social/links')).json()) as { provider: string }[];
            expect(links.map((link) => link.provider)).toEqual([provider]);
            const fresh = new Jar();
            await b.flow(fresh, provider, `${provider}-sub-ada`);
            expect(await b.signedIn(fresh)).not.toBeNull();
        },
    );

    it('refuses a link callback in another session, or signed out', async () => {
        const b = await brain();
        await b.account('ada@example.com', 'Ada');
        const web = await b.signIn('ada@example.com');
        const { body } = await b.start(web, 'google', 'link');
        const r = b.issuer.completeWeb(body.url!, 'google-sub-ada');
        // The same browser cookie, another session of Ada's.
        const other = await b.signIn('ada@example.com');
        other.cookies.set(BINDING, web.cookies.get(BINDING)!);
        const elsewhere = await b.back(other, `r=${r}`);
        expect(location(elsewhere).searchParams.get('social_link')).toBe('not_authorized');
        // That spent the flow: even its own session can't finish it now.
        expect(location(await b.back(web, `r=${r}`)).searchParams.get('social_link')).toBe('nonce_invalid');
        // Signed out, with a flow of its own.
        const second = await b.start(web, 'google', 'link');
        const r2 = b.issuer.completeWeb(second.body.url!, 'google-sub-ada');
        const signedOut = new Jar();
        signedOut.cookies.set(BINDING, web.cookies.get(BINDING)!);
        expect(location(await b.back(signedOut, `r=${r2}`)).searchParams.get('social_link')).toBe('not_authorized');
        // Neither reached the cloud.
        expect(b.issuer.requests.some((request) => request.path === '/v1/social/web/redeem')).toBe(false);
        expect(b.db.prepare("SELECT count(*) AS n FROM auth_account WHERE providerId = 'google-native'").get()).toEqual(
            { n: 0 },
        );
    });

    it('refuses a subject linked to another person', async () => {
        const b = await brain();
        await adaLinked(b);
        await b.account('bob@example.com', 'Bob');
        const bob = await b.signIn('bob@example.com');
        const { response } = await b.flow(bob, 'google', 'google-sub-ada', { purpose: 'link' });
        expect(location(response).searchParams.get('social_link')).toBe('already_linked_other');
    });

    it('never takes a link’s flow for a sign-in, nor a sign-in’s for a link', async () => {
        const b = await brain();
        const ada = await adaLinked(b);
        const web = await b.signIn('ada@example.com');
        // A sign-in flow from a signed-in browser makes no link.
        await b.account('bob@example.com', 'Bob');
        const bob = await b.signIn('bob@example.com');
        const { response: signin } = await b.flow(bob, 'google', 'google-sub-bob', { purpose: 'signin' });
        expect(location(signin).searchParams.get('error')).toBe('social_not_linked');
        expect(location(signin).searchParams.get('social_link')).toBeNull();
        expect(b.db.prepare("SELECT count(*) AS n FROM auth_account WHERE accountId = 'google-sub-bob'").get()).toEqual(
            { n: 0 },
        );
        // A link flow for a linked subject signs nobody in: it links (here, already linked).
        const before = (
            b.db.prepare('SELECT count(*) AS n FROM auth_session WHERE userId = ?').get(ada.id) as { n: number }
        ).n;
        const { response: link } = await b.flow(web, 'google', 'google-sub-ada', { purpose: 'link' });
        expect(location(link).searchParams.get('social_link')).toBe('linked');
        expect(b.db.prepare('SELECT count(*) AS n FROM auth_session WHERE userId = ?').get(ada.id)).toEqual({
            n: before,
        });
        // And a web nonce is never an app nonce.
        const { body } = await b.start(new Jar(), 'google');
        const nonce = JSON.parse(
            b.issuer.requests.filter((request) => request.path === '/v1/social/web/start').at(-1)!.body,
        ).nonce as string;
        const response = await b.call(new Jar(), '/api/auth/device/social/redeem', {
            body: {
                provider: 'google',
                idToken: 'eyJhbGciOiJSUzI1NiJ9.eyJ0ZXN0IjoxfQ.google-sub-ada',
                nonce,
                installId: randomBytes(32).toString('base64url'),
                platform: 'ios',
            },
        });
        expect(body.url).toBeDefined();
        expect(response.status).toBe(401);
        expect(await response.json()).toMatchObject({ code: 'nonce_invalid' });
    });

    it('unlinks from the website as from the app', async () => {
        const b = await brain();
        await b.account('ada@example.com', 'Ada');
        const web = await b.signIn('ada@example.com');
        await b.flow(web, 'google', 'google-sub-ada', { purpose: 'link' });
        const response = await b.app.request('/api/auth/social/link/google', {
            method: 'DELETE',
            // As the web client's `api` sends it.
            headers: {
                origin: ORIGIN,
                'sec-fetch-site': 'same-origin',
                'content-type': 'application/json',
                cookie: web.header,
            },
        });
        expect(response.status).toBe(200);
        expect(b.db.prepare("SELECT count(*) AS n FROM auth_account WHERE providerId = 'google-native'").get()).toEqual(
            { n: 0 },
        );
    });
});

describe('what the sign-in page offers', () => {
    it('lists the providers the cloud offers for the web, the policy allows, while connected', async () => {
        const b = await brain();
        expect((await b.methods()).social).toEqual(['google', 'apple']);
        b.savePolicy({ apple: false });
        expect((await b.methods()).social).toEqual(['google']);
        const appOnly = await brain({
            config: { google: { serverClientId: 'x.apps.example.test' }, apple: { web: true } },
        });
        expect((await appOnly.methods()).social).toEqual(['apple']);
        expect((await appOnly.start(new Jar(), 'google')).body).toMatchObject({ code: 'provider_unavailable' });
        const disconnected = await brain({ enroll: false });
        expect((await disconnected.methods()).social).toEqual([]);
        const unscoped = await brain({ scopes: 'reports:write' });
        expect((await unscoped.methods()).social).toEqual([]);
        expect((await unscoped.start(new Jar(), 'google')).body).toMatchObject({ code: 'provider_unavailable' });
    });

    it('leaves the app’s manifest as it was: every provider the cloud verifies, web or not', async () => {
        const b = await brain({ config: { google: { serverClientId: 'x.apps.example.test' }, apple: {} } });
        expect((await b.methods()).social).toEqual([]);
        expect((await b.manifest()).methods.social).toEqual(['google', 'apple']);
    });
});

// The automatic link, as the app's sign-in makes it (the same rule,
// social-auto-link.ts), here through the real cloud adapter's statement.
describe('the automatic link by verified email', () => {
    type Claims = { email?: string; emailVerified?: boolean; hostedDomain?: string };
    async function auto(options: { mailer?: 'none' | 'fails' | 'held' } = {}) {
        const mails: { to: string; subject: string; text: string }[] = [];
        // 'held': each email waits for `release` (true: sent, false: it fails).
        let asked!: () => void;
        const mailAsked = new Promise<void>((resolve) => (asked = resolve));
        let release!: (sent: boolean) => void;
        const released = new Promise<boolean>((resolve) => (release = resolve));
        const b = await brain(
            options.mailer === 'none'
                ? {}
                : {
                      mailer: {
                          send: async (message) => {
                              asked();
                              if (options.mailer === 'fails' || (options.mailer === 'held' && !(await released))) {
                                  throw new Error('smtp down');
                              }
                              mails.push(message);
                          },
                      },
                  },
        );
        const signInAs = async (provider: 'google' | 'apple', sub: string, claims: Claims) => {
            const jar = new Jar();
            const { response } = await b.flow(jar, provider, sub, { claims });
            return { jar, response, error: location(response).searchParams.get('error') };
        };
        const links = () =>
            b.db
                .prepare(
                    "SELECT userId, providerId, accountId FROM auth_account WHERE providerId IN ('google-native', 'apple-native') ORDER BY providerId, accountId",
                )
                .all();
        const pending = () => b.db.prepare('SELECT count(*) AS n FROM auth_social_pending_link').get();
        const sessions = (accountId: string) =>
            b.db.prepare('SELECT count(*) AS n FROM auth_session WHERE userId = ?').get(accountId);
        return { ...b, mails, signInAs, links, pending, sessions, mailAsked, release };
    }

    const accepted = [
        ['Google, gmail.com', 'google', 'ada@gmail.com', { email: 'ada@gmail.com', emailVerified: true }],
        [
            'Google, googlemail.com',
            'google',
            'ada@googlemail.com',
            { email: 'ada@googlemail.com', emailVerified: true },
        ],
        [
            'Google Workspace, hostedDomain is the domain',
            'google',
            'ada@example.com',
            { email: 'ada@example.com', emailVerified: true, hostedDomain: 'example.com' },
        ],
        [
            'any case, in the email and the hostedDomain',
            'google',
            'ada@example.com',
            { email: 'Ada@Example.COM', emailVerified: true, hostedDomain: 'EXAMPLE.com' },
        ],
        ['Apple, icloud.com', 'apple', 'ada@icloud.com', { email: 'ada@icloud.com', emailVerified: true }],
        ['Apple, me.com', 'apple', 'ada@me.com', { email: 'ada@me.com', emailVerified: true }],
        ['Apple, mac.com', 'apple', 'ada@mac.com', { email: 'ada@mac.com', emailVerified: true }],
    ] as const;

    it.each(accepted)('links and signs in: %s', async (_, provider, address, claims) => {
        const b = await auto();
        const ada = await b.account(address, 'Ada');
        const { jar, response, error } = await b.signInAs(provider, `${provider}-sub-ada`, claims);
        expect(response.status).toBe(302);
        expect(error).toBeNull();
        expect(await b.signedIn(jar)).not.toBeNull();
        expect(b.links()).toEqual([
            { userId: ada.id, providerId: `${provider}-native`, accountId: `${provider}-sub-ada` },
        ]);
        const name = provider === 'google' ? 'Google' : 'Apple';
        expect(b.mails).toHaveLength(1);
        expect(b.mails[0]).toMatchObject({ to: address, subject: `${name} sign-in was added to your Socio account` });
        expect(b.mails[0]!.text).toContain('Settings → Account');
        expect(b.mails[0]!.text).toContain('contact an admin');
        expect(logs).toContain(
            `Auth: account=${ada.id} linked ${provider} sign-in automatically (its verified email).`,
        );
        expect(logs.join('\n')).not.toMatch(/ada@|sub-ada/i);
        // The next sign-in finds the link: no second notice.
        expect((await b.signInAs(provider, `${provider}-sub-ada`, claims)).error).toBeNull();
        expect(b.mails).toHaveLength(1);
    });

    const refused = [
        [
            'the statement’s email is not verified',
            'google',
            'ada@gmail.com',
            { email: 'ada@gmail.com', emailVerified: false },
        ],
        ['the statement has no email', 'google', 'ada@gmail.com', {}],
        [
            'an Apple private relay address',
            'apple',
            'ada@privaterelay.appleid.com',
            { email: 'ada@privaterelay.appleid.com', emailVerified: true },
        ],
        ['no dot folding', 'google', 'ada.lovelace@gmail.com', { email: 'adalovelace@gmail.com', emailVerified: true }],
    ] as const;

    it.each(refused)('refuses with today’s answer: %s', async (_, provider, address, claims) => {
        const b = await auto();
        await b.account(address, 'Ada');
        const { jar, error } = await b.signInAs(provider, `${provider}-sub-ada`, claims);
        expect(error).toBe('social_not_linked');
        expect(jar.cookies.has(SESSION)).toBe(false);
        expect(b.links()).toEqual([]);
        expect(b.mails).toEqual([]);
    });

    const vouched = { email: 'ada@gmail.com', emailVerified: true };

    it('refuses an account whose own email is not verified, and links it once it is', async () => {
        const b = await auto();
        const ada = await b.account('ada@gmail.com', 'Ada');
        b.db.prepare('UPDATE auth_user SET emailVerified = 0 WHERE id = ?').run(ada.id);
        expect((await b.signInAs('google', 'google-sub-ada', vouched)).error).toBe('social_not_linked');
        expect(b.links()).toEqual([]);
        b.db.prepare('UPDATE auth_user SET emailVerified = 1 WHERE id = ?').run(ada.id);
        expect((await b.signInAs('google', 'google-sub-ada', vouched)).error).toBeNull();
        expect(b.links()).toHaveLength(1);
    });

    it('refuses when two accounts have the email, in any case', async () => {
        const b = await auto();
        const ada = await b.account('ada@gmail.com', 'Ada');
        b.db
            .prepare(
                `INSERT INTO auth_user(id, name, email, emailVerified, createdAt, updatedAt, appUserId, role)
             SELECT 'second', 'Ada too', 'ADA@gmail.com', 1, createdAt, updatedAt, 'ada-too', 'member' FROM auth_user WHERE id = ?`,
            )
            .run(ada.id);
        expect((await b.signInAs('google', 'google-sub-ada', vouched)).error).toBe('social_not_linked');
        expect(b.links()).toEqual([]);
        expect(b.mails).toEqual([]);
    });

    it('refuses a deactivated account, and a service account', async () => {
        const b = await auto();
        const ada = await b.account('ada@gmail.com', 'Ada');
        const alice = await b.account('alice@gmail.com', 'Alice');
        b.db.prepare('UPDATE auth_user SET banned = 1 WHERE id = ?').run(ada.id);
        const { appUserId } = b.db.prepare('SELECT appUserId FROM auth_user WHERE id = ?').get(alice.id) as {
            appUserId: string;
        };
        b.db.prepare('INSERT INTO service_accounts(userId, createdAt) VALUES (?, ?)').run(appUserId, Date.now());
        expect((await b.signInAs('google', 'google-sub-ada', vouched)).error).toBe('social_not_linked');
        expect(
            (await b.signInAs('google', 'google-sub-alice', { email: 'alice@gmail.com', emailVerified: true })).error,
        ).toBe('social_not_linked');
        expect(b.links()).toEqual([]);
        expect(b.mails).toEqual([]);
    });

    it('refuses an account that linked another subject of that provider, and keeps that link', async () => {
        const b = await auto();
        const ada = await b.account('ada@gmail.com', 'Ada');
        b.linkRow(ada.id, 'google', 'google-sub-old');
        expect((await b.signInAs('google', 'google-sub-new', vouched)).error).toBe('social_not_linked');
        expect(b.links()).toEqual([{ userId: ada.id, providerId: 'google-native', accountId: 'google-sub-old' }]);
        expect(b.mails).toEqual([]);
    });

    it('makes no link on a server that can’t email the notice', async () => {
        const b = await auto({ mailer: 'none' });
        await b.account('ada@gmail.com', 'Ada');
        expect((await b.signInAs('google', 'google-sub-ada', vouched)).error).toBe('social_not_linked');
        expect(b.links()).toEqual([]);
        expect(logs).toContain('Social sign-in: no automatic link (this server sends no email).');
    });

    it('makes no link when the notice can’t be sent', async () => {
        const b = await auto({ mailer: 'fails' });
        await b.account('ada@gmail.com', 'Ada');
        const { jar, error } = await b.signInAs('google', 'google-sub-ada', vouched);
        expect(error).toBe('social_not_linked');
        expect(jar.cookies.has(SESSION)).toBe(false);
        expect(b.links()).toEqual([]);
    });

    it('keeps to the access policy’s switch for the provider', async () => {
        const b = await auto();
        await b.account('ada@gmail.com', 'Ada');
        const jar = new Jar();
        const { body } = await b.start(jar, 'google');
        const r = b.issuer.completeWeb(body.url!, 'google-sub-ada', vouched);
        b.savePolicy({ google: false });
        const response = await b.back(jar, `r=${r}`);
        expect(location(response).searchParams.get('error')).toBe('social_method_off');
        expect(b.links()).toEqual([]);
        expect(b.mails).toEqual([]);
    });

    it('never makes an account', async () => {
        const b = await auto();
        const accounts = b.db.prepare('SELECT count(*) AS n FROM auth_user').get();
        expect(
            (await b.signInAs('google', 'google-sub-alice', { email: 'alice@gmail.com', emailVerified: true })).error,
        ).toBe('social_not_linked');
        expect(b.db.prepare('SELECT count(*) AS n FROM auth_user').get()).toEqual(accounts);
    });

    // While its notice is out, a link is pending: no sign-in can use it.
    it.each([
        ['the email is sent: the first signs in, and the link is made', true],
        ['the email fails: nobody signs in, and no link is made', false],
    ] as const)('a second sign-in while the notice is out is not_linked; %s', async (_, sent) => {
        const b = await auto({ mailer: 'held' });
        const ada = await b.account('ada@gmail.com', 'Ada');
        const first = b.signInAs('google', 'google-sub-ada', vouched);
        await b.mailAsked;
        expect(b.pending()).toEqual({ n: 1 });
        expect(b.links()).toEqual([]);
        const second = await b.signInAs('google', 'google-sub-ada', vouched);
        expect(second.error).toBe('social_not_linked');
        expect(second.jar.cookies.has(SESSION)).toBe(false);
        expect(b.sessions(ada.id)).toEqual({ n: 0 });
        b.release(sent);
        const done = await first;
        expect(b.pending()).toEqual({ n: 0 });
        if (sent) {
            expect(done.error).toBeNull();
            expect(await b.signedIn(done.jar)).not.toBeNull();
            expect(b.links()).toEqual([{ userId: ada.id, providerId: 'google-native', accountId: 'google-sub-ada' }]);
            expect(b.sessions(ada.id)).toEqual({ n: 1 });
        } else {
            expect(done.error).toBe('social_not_linked');
            expect(done.jar.cookies.has(SESSION)).toBe(false);
            expect(b.links()).toEqual([]);
            expect(b.sessions(ada.id)).toEqual({ n: 0 });
        }
    });

    it('waits off the thread for a write lock another unit took while the notice was out', async () => {
        const b = await auto({ mailer: 'held' });
        const ada = await b.account('ada@gmail.com', 'Ada');
        const first = b.signInAs('google', 'google-sub-ada', vouched);
        await b.mailAsked;
        // Another connection takes the write lock while the email is out and
        // commits from a timer, which runs only while the thread is free.
        b.db.exec('BEGIN IMMEDIATE');
        b.db.prepare('UPDATE auth_user SET name = name WHERE id = ?').run(ada.id);
        let committed = false;
        setTimeout(() => {
            b.db.exec('COMMIT');
            committed = true;
        }, 50);
        b.release(true);
        const done = await first;
        expect(committed).toBe(true);
        expect(done.error).toBeNull();
        expect(await b.signedIn(done.jar)).not.toBeNull();
        expect(b.links()).toEqual([{ userId: ada.id, providerId: 'google-native', accountId: 'google-sub-ada' }]);
    });

    it('makes no link when the notice takes too long, nor when it is sent after', async () => {
        const b = await auto({ mailer: 'held' });
        b.provider.socialSignIn().noticeMs = 100;
        const ada = await b.account('ada@gmail.com', 'Ada');
        const first = b.signInAs('google', 'google-sub-ada', vouched);
        await b.mailAsked;
        expect((await b.signInAs('google', 'google-sub-ada', vouched)).error).toBe('social_not_linked');
        expect((await first).error).toBe('social_not_linked');
        b.release(true);
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(b.links()).toEqual([]);
        expect(b.pending()).toEqual({ n: 0 });
        expect(b.sessions(ada.id)).toEqual({ n: 0 });
    });

    it('makes no link when the method is turned off while the notice is out', async () => {
        const b = await auto({ mailer: 'held' });
        const ada = await b.account('ada@gmail.com', 'Ada');
        const first = b.signInAs('google', 'google-sub-ada', vouched);
        await b.mailAsked;
        b.savePolicy({ google: false });
        b.release(true);
        expect((await first).error).toBe('social_method_off');
        expect(b.links()).toEqual([]);
        expect(b.pending()).toEqual({ n: 0 });
        expect(b.sessions(ada.id)).toEqual({ n: 0 });
    });

    it('never signs in with a pending link a crash left behind, which expires and is cleared', async () => {
        const b = await auto();
        const ada = await b.account('ada@gmail.com', 'Ada');
        b.db
            .prepare(
                `INSERT INTO auth_social_pending_link(id, providerId, accountId, userId, linkEmail, createdAt, expiresAt)
             VALUES ('left', 'google-native', 'google-sub-ada', ?, 'ada@gmail.com', ?, ?)`,
            )
            .run(ada.id, Date.now(), Date.now() + 10 * 60_000);
        expect((await b.signInAs('google', 'google-sub-ada', vouched)).error).toBe('social_not_linked');
        expect((await b.signInAs('google', 'google-sub-ada', {})).error).toBe('social_not_linked');
        expect(b.sessions(ada.id)).toEqual({ n: 0 });
        expect(b.mails).toEqual([]);
        b.db.prepare("UPDATE auth_social_pending_link SET expiresAt = ? WHERE id = 'left'").run(Date.now() - 1);
        expect((await b.signInAs('google', 'google-sub-ada', vouched)).error).toBeNull();
        expect(b.db.prepare('SELECT id FROM auth_social_pending_link').all()).toEqual([]);
        expect(b.links()).toEqual([{ userId: ada.id, providerId: 'google-native', accountId: 'google-sub-ada' }]);
        expect(b.mails).toHaveLength(1);
    });

    // A domain the provider isn't the authority for: the website asks for a
    // code emailed to the account's address, bound to this browser.
    describe('by an email code, where the provider isn’t the address’s authority', () => {
        const CODE_COOKIE = '__Host-socio-social-code';
        const stated = { email: 'ada@example.com', emailVerified: true };
        const codeOf = (mail: { text: string } | undefined) =>
            (/(\d{3}) (\d{3})/.exec(mail?.text ?? '') ?? []).slice(1).join('');
        /** The six digits on their own, so a timestamp that holds them by chance doesn't match. */
        const asCode = (code: string) => new RegExp(`(?<![0-9])${code}(?![0-9])`);
        /** Ada at example.com, signing in with Google: back with a challenge, and the code emailed. */
        async function pending(b: Awaited<ReturnType<typeof auto>>, sub = 'google-sub-ada', claims: Claims = stated) {
            const jar = new Jar();
            const { response } = await b.flow(jar, 'google', sub, { claims });
            const challenge = location(response).searchParams.get('social_code');
            return { jar, response, challenge: challenge!, code: codeOf(b.mails.at(-1)) };
        }
        const verify = (b: Awaited<ReturnType<typeof auto>>, jar: Jar, challenge: string, code: string) =>
            b.call(jar, '/api/auth/web/social/code', { body: { challenge, code } });
        const resend = (b: Awaited<ReturnType<typeof auto>>, jar: Jar, challenge: string) =>
            b.call(jar, '/api/auth/web/social/code/resend', { body: { challenge } });
        const backdate = (b: Awaited<ReturnType<typeof auto>>, column: 'sentAt' | 'expiresAt', ms: number) =>
            b.db.prepare(`UPDATE auth_social_pending_link SET ${column} = ${column} - ?`).run(ms);

        it.each([
            [
                'Google for a domain it isn’t the authority for',
                'google',
                { email: 'ada@example.com', emailVerified: true },
            ],
            [
                'a hostedDomain that is another domain',
                'google',
                { email: 'ada@example.com', emailVerified: true, hostedDomain: 'other.example.com' },
            ],
            ['Apple for an example.com address', 'apple', { email: 'ada@example.com', emailVerified: true }],
        ] as const)('signs in once the code is typed: %s', async (_, provider, claims) => {
            const b = await auto();
            const ada = await b.account('ada@example.com', 'Ada');
            const jar = new Jar();
            const { response } = await b.flow(jar, provider, `${provider}-sub-ada`, { claims });
            const to = location(response);
            const challenge = to.searchParams.get('social_code')!;
            expect(challenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
            expect(to.searchParams.get('error')).toBeNull();
            expect(jar.cookies.has(SESSION)).toBe(false);
            expect(jar.cookies.has(CODE_COOKIE)).toBe(true);
            expect(jar.sameSite.get(CODE_COOKIE)).toBe('strict');
            const header = response.headers.getSetCookie().find((cookie) => cookie.startsWith(`${CODE_COOKIE}=`))!;
            expect(header).toMatch(/HttpOnly/);
            expect(header).toMatch(/Max-Age=600/);
            // Pending, which no sign-in can use; one email, with the code, which is the notice too.
            expect(b.links()).toEqual([]);
            expect(b.pending()).toEqual({ n: 1 });
            const name = provider === 'google' ? 'Google' : 'Apple';
            expect(b.mails).toHaveLength(1);
            expect(b.mails[0]).toMatchObject({
                to: 'ada@example.com',
                subject: `Your code to add ${name} sign-in to Socio`,
            });
            expect(b.mails[0]!.text).toContain(`Enter this code to add ${name} sign-in to your Socio account`);
            expect(b.mails[0]!.text).toContain("If this wasn't you, ignore this email.");
            const code = codeOf(b.mails[0]);
            // Only hashes are kept.
            const row = JSON.stringify(b.db.prepare('SELECT * FROM auth_social_pending_link').all());
            expect(row).not.toMatch(asCode(code));
            expect(row).not.toContain(challenge);
            const info = await b.call(jar, `/api/auth/web/social/code?challenge=${challenge}`);
            expect(await info.json()).toEqual({ provider, email: 'a•••@example.com', expiresAt: expect.any(String) });
            const done = await verify(b, jar, challenge, code);
            expect(done.status).toBe(200);
            expect(await done.json()).toEqual({ next: '/' });
            expect(jar.cookies.has(SESSION)).toBe(true);
            expect(jar.cookies.has(CODE_COOKIE)).toBe(false);
            expect(await b.signedIn(jar)).not.toBeNull();
            expect(b.links()).toEqual([
                { userId: ada.id, providerId: `${provider}-native`, accountId: `${provider}-sub-ada` },
            ]);
            expect(b.pending()).toEqual({ n: 0 });
            expect(b.mails).toHaveLength(1);
            expect(logs.join('\n')).not.toMatch(/ada@|sub-ada/i);
            expect(logs.join('\n')).not.toMatch(asCode(code));
            // The link stands: the next sign-in needs no code.
            expect((await b.signInAs(provider, `${provider}-sub-ada`, claims)).error).toBeNull();
            expect(b.mails).toHaveLength(1);
        });

        it('kills the challenge on the fifth wrong code', async () => {
            const b = await auto();
            await b.account('ada@example.com', 'Ada');
            const { jar, challenge, code } = await pending(b);
            const wrong = code === '000000' ? '111111' : '000000';
            for (let i = 0; i < 4; i++) {
                const answer = await verify(b, jar, challenge, wrong);
                expect(answer.status).toBe(400);
                expect(await answer.json()).toMatchObject({ code: 'code_invalid' });
            }
            expect(await (await verify(b, jar, challenge, wrong)).json()).toMatchObject({ code: 'code_expired' });
            const late = await verify(b, jar, challenge, code);
            expect(await late.json()).toMatchObject({ code: 'code_expired' });
            expect(jar.cookies.has(SESSION)).toBe(false);
            expect(b.links()).toEqual([]);
            expect(logs.join('\n')).not.toMatch(asCode(code));
        });

        it('refuses an expired code', async () => {
            const b = await auto();
            await b.account('ada@example.com', 'Ada');
            const { jar, challenge, code } = await pending(b);
            backdate(b, 'expiresAt', 10 * 60_000 + 1);
            expect(await (await verify(b, jar, challenge, code)).json()).toMatchObject({ code: 'code_expired' });
            expect(b.links()).toEqual([]);
        });

        it('sends a new code no sooner than 30 seconds apart, three in all, and only the newest works', async () => {
            const b = await auto();
            const ada = await b.account('ada@example.com', 'Ada');
            const { jar, challenge, code: first } = await pending(b);
            const soon = await resend(b, jar, challenge);
            expect(soon.status).toBe(429);
            expect(b.mails).toHaveLength(1);
            backdate(b, 'sentAt', 31_000);
            const again = await resend(b, jar, challenge);
            expect(again.status).toBe(200);
            expect(await again.json()).toEqual({
                provider: 'google',
                email: 'a•••@example.com',
                expiresAt: expect.any(String),
            });
            expect(b.mails).toHaveLength(2);
            const second = codeOf(b.mails[1]);
            backdate(b, 'sentAt', 31_000);
            expect((await resend(b, jar, challenge)).status).toBe(200);
            const third = codeOf(b.mails[2]);
            backdate(b, 'sentAt', 31_000);
            expect((await resend(b, jar, challenge)).status).toBe(429);
            expect(b.mails).toHaveLength(3);
            for (const old of new Set([first, second].filter((code) => code !== third))) {
                expect(await (await verify(b, jar, challenge, old)).json()).toMatchObject({ code: 'code_invalid' });
            }
            expect((await verify(b, jar, challenge, third)).status).toBe(200);
            expect(b.links()).toEqual([{ userId: ada.id, providerId: 'google-native', accountId: 'google-sub-ada' }]);
        });

        it('works in no other browser: the challenge alone, or with another flow’s cookie, is refused', async () => {
            const b = await auto();
            const ada = await b.account('ada@example.com', 'Ada');
            await b.account('alice@example.com', 'Alice');
            const { jar, challenge, code } = await pending(b);
            // Another browser with no cookie, and one with its own flow's cookie.
            const bare = new Jar();
            const other = (await pending(b, 'google-sub-alice', { email: 'alice@example.com', emailVerified: true }))
                .jar;
            for (const stranger of [bare, other]) {
                expect(
                    await (await b.call(stranger, `/api/auth/web/social/code?challenge=${challenge}`)).json(),
                ).toMatchObject({
                    code: 'code_expired',
                });
                expect(await (await verify(b, stranger, challenge, code)).json()).toMatchObject({
                    code: 'code_expired',
                });
                expect((await resend(b, stranger, challenge)).status).toBe(400);
                expect(stranger.cookies.has(SESSION)).toBe(false);
            }
            // None of that counted against the real browser.
            expect((await verify(b, jar, challenge, code)).status).toBe(200);
            expect(await b.signedIn(jar)).not.toBeNull();
            expect(b.sessions(ada.id)).toEqual({ n: 1 });
        });

        it('lets one of two checks at once sign in', async () => {
            const b = await auto();
            await b.account('ada@example.com', 'Ada');
            const { jar, challenge, code } = await pending(b);
            const twin = new Jar();
            twin.cookies = new Map(jar.cookies);
            twin.sameSite = new Map(jar.sameSite);
            const answers = await Promise.all([verify(b, jar, challenge, code), verify(b, twin, challenge, code)]);
            expect(answers.map((answer) => answer.status).sort()).toEqual([200, 400]);
            expect(b.links()).toHaveLength(1);
        });

        it('makes no link when the method is turned off before the code is typed', async () => {
            const b = await auto();
            const ada = await b.account('ada@example.com', 'Ada');
            const { jar, challenge, code } = await pending(b);
            b.savePolicy({ google: false });
            const answer = await verify(b, jar, challenge, code);
            expect(answer.status).toBe(403);
            expect(await answer.json()).toMatchObject({ code: 'method_off' });
            expect(b.links()).toEqual([]);
            expect(b.sessions(ada.id)).toEqual({ n: 0 });
        });

        it.each([
            ['deactivated', 'UPDATE auth_user SET banned = 1 WHERE id = ?'],
            ['given another email', "UPDATE auth_user SET email = 'ada.new@example.com' WHERE id = ?"],
            ['made unverified', 'UPDATE auth_user SET emailVerified = 0 WHERE id = ?'],
        ])('makes no link when the account is %s before the code is typed', async (_, change) => {
            const b = await auto();
            const ada = await b.account('ada@example.com', 'Ada');
            const { jar, challenge, code } = await pending(b);
            b.db.prepare(change).run(ada.id);
            const answer = await verify(b, jar, challenge, code);
            expect(answer.status).toBe(404);
            expect(await answer.json()).toMatchObject({ code: 'not_linked' });
            expect(b.links()).toEqual([]);
            expect(b.sessions(ada.id)).toEqual({ n: 0 });
        });

        it('makes nothing wait when the code can’t be emailed, nor without a mailer', async () => {
            for (const mailer of ['fails', 'none'] as const) {
                const b = await auto({ mailer });
                await b.account('ada@example.com', 'Ada');
                const { response } = await pending(b);
                expect(location(response).searchParams.get('error')).toBe('social_not_linked');
                expect(location(response).searchParams.get('social_code')).toBeNull();
                expect(b.pending()).toEqual({ n: 0 });
            }
        });

        /** A browser that drops a cookie once its Max-Age is over, on a clock the test moves. */
        class ExpiringJar extends Jar {
            clock = 0;
            private expires = new Map<string, number>();
            override store(response: Response) {
                super.store(response);
                for (const header of response.headers.getSetCookie()) {
                    const name = header.slice(0, header.indexOf('=')).trim();
                    const maxAge = /;\s*max-age=(\d+)/i.exec(header)?.[1];
                    if (maxAge !== undefined) {
                        this.expires.set(name, this.clock + Number(maxAge) * 1000);
                    }
                }
                return response;
            }
            /** Moves the clock: cookies past their Max-Age go, as a browser drops them. */
            pass(ms: number) {
                this.clock += ms;
                for (const [name, at] of this.expires) {
                    if (at <= this.clock) {
                        this.cookies.delete(name);
                        this.sameSite.delete(name);
                        this.expires.delete(name);
                    }
                }
            }
        }
        /** Time passing on the server, for the challenge: its times move back. */
        const later = (b: Awaited<ReturnType<typeof auto>>, jar: ExpiringJar, ms: number) => {
            b.db
                .prepare(
                    'UPDATE auth_social_pending_link SET createdAt = createdAt - ?, sentAt = sentAt - ?, expiresAt = expiresAt - ?',
                )
                .run(ms, ms, ms);
            jar.pass(ms);
        };

        it('renews the code cookie with a new code, so the new code works for its full 10 minutes', async () => {
            const b = await auto();
            const ada = await b.account('ada@example.com', 'Ada');
            const jar = new ExpiringJar();
            const { response } = await b.flow(jar, 'google', 'google-sub-ada', { claims: stated });
            const challenge = location(response).searchParams.get('social_code')!;
            later(b, jar, 9 * 60_000);
            expect(jar.cookies.has(CODE_COOKIE)).toBe(true);
            const resent = await resend(b, jar, challenge);
            expect(resent.status).toBe(200);
            const header = resent.headers.getSetCookie().find((cookie) => cookie.startsWith(`${CODE_COOKIE}=`))!;
            const maxAge = Number(/Max-Age=(\d+)/.exec(header)![1]);
            const { expiresAt } = (await resent.json()) as { expiresAt: string };
            // The cookie's life is the challenge's new one.
            expect(Math.abs(maxAge - (Date.parse(expiresAt) - Date.now()) / 1000)).toBeLessThanOrEqual(2);
            expect(maxAge).toBeGreaterThan(9 * 60);
            expect(header).toMatch(/HttpOnly/);
            expect(header).toMatch(/SameSite=Strict/);
            later(b, jar, 2 * 60_000);
            // Minute 11: the first cookie would have gone at minute 10.
            expect(jar.cookies.has(CODE_COOKIE)).toBe(true);
            const done = await verify(b, jar, challenge, codeOf(b.mails.at(-1)));
            expect(done.status).toBe(200);
            expect(b.links()).toEqual([{ userId: ada.id, providerId: 'google-native', accountId: 'google-sub-ada' }]);
        });

        it('without a new code, the cookie goes at minute 10, and the code with it', async () => {
            const b = await auto();
            await b.account('ada@example.com', 'Ada');
            const jar = new ExpiringJar();
            const { response } = await b.flow(jar, 'google', 'google-sub-ada', { claims: stated });
            const challenge = location(response).searchParams.get('social_code')!;
            later(b, jar, 10 * 60_000);
            expect(jar.cookies.has(CODE_COOKIE)).toBe(false);
            expect(await (await verify(b, jar, challenge, codeOf(b.mails.at(-1)))).json()).toMatchObject({
                code: 'code_expired',
            });
        });

        it('shares one budget of 5 code emails per address between the app and the website, first codes and new ones', async () => {
            const b = await auto();
            const IP = '10.9.9.9';
            let appEmail = '';
            b.issuer.socialVerify = (body, deploymentId) =>
                Response.json({
                    statement: b.issuer.signStatement(
                        statementClaims(body, deploymentId, { email: appEmail, emailVerified: true }),
                    ),
                });
            /** The Socio app's sign-in, from the one address, as an app that takes a code. */
            const appSignIn = async (name: string) => {
                appEmail = `${name}@example.com`;
                const started = await b.call(new Jar(), '/api/auth/device/social/start', {
                    body: { provider: 'google', purpose: 'signin' },
                    ip: IP,
                });
                const { nonce } = (await started.json()) as { nonce: string };
                const installId = randomBytes(32).toString('base64url');
                return b.call(new Jar(), '/api/auth/device/social/redeem', {
                    body: {
                        provider: 'google',
                        idToken: `eyJhbGciOiJFZERTQSJ9.eyJ0IjoxfQ.${name}`,
                        nonce,
                        installId,
                        platform: 'ios',
                        emailCode: true,
                    },
                    headers: { [INSTALL_HEADER]: installId },
                    ip: IP,
                });
            };
            const webSignIn = async (name: string, ip = IP) => {
                const jar = new Jar();
                const { response } = await b.flow(jar, 'google', `google-sub-${name}`, {
                    claims: { email: `${name}@example.com`, emailVerified: true },
                    ip,
                });
                return { jar, to: location(response) };
            };
            for (const name of ['ada', 'alice', 'bob', 'carol', 'dave', 'erin']) {
                await b.account(`${name}@example.com`, name);
            }
            // App, app, app: three first codes.
            for (const name of ['ada', 'alice', 'bob']) {
                expect((await appSignIn(name)).status).toBe(202);
            }
            // Website: the fourth.
            const web = await webSignIn('carol');
            const challenge = web.to.searchParams.get('social_code')!;
            expect(challenge).toBeTruthy();
            // A new code on the website: the fifth.
            backdate(b, 'sentAt', 31_000);
            expect(
                (await b.call(web.jar, '/api/auth/web/social/code/resend', { body: { challenge }, ip: IP })).status,
            ).toBe(200);
            expect(b.mails).toHaveLength(5);
            // Spent, for every kind of code email from this address.
            const app = await appSignIn('dave');
            expect(app.status).toBe(429);
            expect(app.headers.get('retry-after')).toBe('600');
            expect(await app.json()).toMatchObject({ code: 'too_many' });
            expect((await webSignIn('erin')).to.searchParams.get('error')).toBe('social_too_many');
            backdate(b, 'sentAt', 31_000);
            const again = await b.call(web.jar, '/api/auth/web/social/code/resend', { body: { challenge }, ip: IP });
            expect(again.status).toBe(429);
            expect(again.headers.get('retry-after')).toBe('600');
            expect(b.mails).toHaveLength(5);
            // Another address has its own budget.
            expect((await webSignIn('dave', '10.9.9.10')).to.searchParams.get('social_code')).toBeTruthy();
        });
    });
});
