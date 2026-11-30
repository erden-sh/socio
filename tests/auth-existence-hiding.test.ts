import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { migrateDatabase } from '@socio/data/migrate';
import { INSTALL_HEADER } from '@socio/shared/device-sign-in';

import type { createApp } from '../src/server/app.js';
import type { BetterAuthProvider } from '../src/server/auth/better-auth.js';
import { authFromEnv } from '../src/server/composition/auth.js';
import { schemas } from '../src/server/modules/index.js';

import { makeTestRuntime } from './helpers/test-runtime.js';

// No error code may tell apart what the English deliberately doesn't
// (docs/I18N.md, "Error codes"): wherever "there is no such account" and
// "the code or password is wrong" share one answer, they share one code too.
// Each group below asks both ways, as a stranger would, and requires the
// same status, English and code (and, where the answer is a success, the
// same body's shape). The PR body lists the groups.

const ORIGIN = 'http://localhost:4310';
const PASSWORD = 'correct-horse-battery';
const APP_UA = 'Socio/0.6.1 (iPhone; iOS 26)';
const KNOWN = 'ada@example.test';
/** Known accounts of their own for the link and code groups: each account may get three links in 15 minutes. */
const LINKED = 'cara@example.test';
const CODED = 'dan@example.test';
const VERIFIED = 'eve@example.test';
const UNKNOWN = 'nobody@example.test';

type Seen = { status: number; error: unknown; code: unknown; keys: string[] };
const seen = async (response: Response): Promise<Seen> => {
    const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    return { status: response.status, error: body.error, code: body.code, keys: Object.keys(body).sort() };
};

const b64 = (bytes: Buffer) => bytes.toString('base64url');
const pkce = () => {
    const verifier = b64(randomBytes(32));
    return { verifier, challenge: b64(createHash('sha256').update(verifier).digest()) };
};

describe('answers that hide whether an account exists', () => {
    const dir = mkdtempSync(join(tmpdir(), 'auth-existence-'));
    const mails: { to: string }[] = [];
    let app: ReturnType<typeof createApp>;
    let provider: BetterAuthProvider;
    let dispose: () => Promise<void>;
    let db: DatabaseSync;
    let bob = '';

    beforeAll(async () => {
        vi.spyOn(console, 'log').mockImplementation(() => {});
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        const path = join(dir, 'brain.sqlite');
        migrateDatabase(path, schemas, { backupDirectory: join(dir, 'backups') });
        const auth = authFromEnv(
            {
                AUTH_PROVIDER: 'betterauth',
                APP_ORIGIN: ORIGIN,
                SESSION_SECRET: 'auth-existence-secret-0123456789',
                AUTH_TRUST_PROXY: 'true',
                AUTH_APP_PREVIEW_LINKS: 'true',
            },
            '127.0.0.1',
            {
                database: path,
                hasher: {
                    hash: async (password: string) => `test:${password}`,
                    verify: async ({ hash, password }: { hash: string; password: string }) =>
                        hash === `test:${password}`,
                },
                mailer: { send: async (message) => void mails.push(message) },
            },
        );
        provider = auth.provider as BetterAuthProvider;
        const runtime = await makeTestRuntime({
            database: path,
            config: { baseUrl: 'https://model.invalid', data: { userDataDir: dir } },
            app: { config: { mode: 'live', baseUrl: 'https://model.invalid' }, origin: [ORIGIN], auth },
        });
        ({ app, dispose } = runtime);
        await provider.start();
        await provider.createAccount({ email: KNOWN, name: 'Ada', role: 'admin', password: PASSWORD });
        await provider.createAccount({ email: 'bob@example.test', name: 'Bob', role: 'member', password: PASSWORD });
        for (const [email, name] of [
            [LINKED, 'Cara'],
            [CODED, 'Dan'],
            [VERIFIED, 'Eve'],
        ]) {
            await provider.createAccount({ email: email!, name: name!, role: 'member', password: PASSWORD });
        }
        // Email links and codes on, so a known address really gets its link or code.
        db = new DatabaseSync(path);
        db.prepare(
            `INSERT INTO access_policy(id, version, policy, updatedAt, updatedBy) VALUES (1, 1, ?, ?, 'test')
             ON CONFLICT(id) DO UPDATE SET policy = excluded.policy, version = version + 1`,
        ).run(JSON.stringify({ emailLinks: true }), Date.now());
        mails.length = 0;
        // Bob signs in from the app, so he has a device of his own.
        const signIn = await call('POST', '/api/auth/sign-in/email', {
            body: { email: 'bob@example.test', password: PASSWORD },
            headers: { [INSTALL_HEADER]: b64(randomBytes(32)), 'user-agent': APP_UA },
        });
        expect(signIn.status).toBe(200);
        bob = (db.prepare('SELECT id FROM auth_user WHERE email = ?').get('bob@example.test') as { id: string }).id;
    });
    afterAll(async () => {
        db.close();
        provider.close();
        await dispose();
        rmSync(dir, { recursive: true, force: true });
        vi.restoreAllMocks();
    });

    let ip = 0;
    /** Each call from its own address, so no rate limit answers instead. */
    const call = (
        method: string,
        path: string,
        options: { body?: unknown; headers?: Record<string, string>; cookie?: string } = {},
    ) =>
        app.request(path, {
            method,
            headers: {
                origin: ORIGIN,
                'x-forwarded-for': `10.2.${Math.floor(++ip / 250)}.${ip % 250}`,
                ...(options.body === undefined ? {} : { 'content-type': 'application/json' }),
                ...(options.cookie ? { cookie: options.cookie } : {}),
                ...options.headers,
            },
            ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
        });

    it('password sign-in: no such account and a wrong password answer alike', async () => {
        const unknown = await seen(
            await call('POST', '/api/auth/sign-in/email', { body: { email: UNKNOWN, password: 'whatever-it-is' } }),
        );
        const wrong = await seen(
            await call('POST', '/api/auth/sign-in/email', { body: { email: KNOWN, password: 'whatever-it-is' } }),
        );
        expect(unknown.status).toBe(401);
        expect(wrong).toEqual(unknown);
    });

    it('a sign-in link: asked for an unknown address and a known one alike', async () => {
        const unknown = await call('POST', '/api/auth/sign-in-link', { body: { email: UNKNOWN } });
        const known = await call('POST', '/api/auth/sign-in-link', { body: { email: LINKED } });
        expect(unknown.status).toBe(200);
        expect(known.status).toBe(unknown.status);
        expect(await known.json()).toEqual(await unknown.json());
        // The known one really got its link; the unknown one nothing.
        await vi.waitFor(() => expect(mails.map((mail) => mail.to)).toContain(LINKED));
        expect(mails.map((mail) => mail.to)).not.toContain(UNKNOWN);
    });

    it('an email code: asked for an unknown address and a known one alike', async () => {
        const ask = (email: string) =>
            call('POST', '/api/auth/device/code', {
                body: { email, challenge: pkce().challenge, platform: 'ios', variant: 'preview' },
            });
        const unknown = await seen(await ask(UNKNOWN));
        const known = await seen(await ask(CODED));
        expect(unknown).toEqual({ status: 200, error: undefined, code: undefined, keys: ['requestId'] });
        expect(known).toEqual(unknown);
        await vi.waitFor(() => expect(mails.map((mail) => mail.to)).toContain(CODED));
    });

    it('an email code: checked for no such account and a wrong code alike, to the last try', async () => {
        const request = async (email: string) => {
            const flow = pkce();
            const answer = await call('POST', '/api/auth/device/code', {
                body: { email, challenge: flow.challenge, platform: 'ios', variant: 'preview' },
            });
            return { flow, requestId: ((await answer.json()) as { requestId: string }).requestId };
        };
        const unknown = await request(UNKNOWN);
        const known = await request(VERIFIED);
        // The known request really has its code out (and an account behind it).
        await vi.waitFor(() => expect(mails.map((mail) => mail.to)).toContain(VERIFIED));
        const row = db.prepare('SELECT userId FROM auth_device_code WHERE id = ?').get(known.requestId) as {
            userId: string | null;
        };
        expect(row.userId).toBeTruthy();
        const redeem = (asked: Awaited<ReturnType<typeof request>>) =>
            call('POST', '/api/auth/device/code/redeem', {
                body: {
                    requestId: asked.requestId,
                    code: 'ZZZZ-ZZZZ',
                    verifier: asked.flow.verifier,
                    installId: b64(randomBytes(32)),
                    label: 'iPhone',
                    variant: 'preview',
                },
            });
        // Every try, through the last and the one after it.
        for (let attempt = 1; attempt <= 6; attempt++) {
            const nobody = await seen(await redeem(unknown));
            const wrong = await seen(await redeem(known));
            expect(nobody.status).toBeGreaterThanOrEqual(400);
            expect({ attempt, ...wrong }).toEqual({ attempt, ...nobody });
        }
    });

    it('a password reset: asked for an unknown address and a known one alike', async () => {
        const ask = (email: string) =>
            call('POST', '/api/auth/request-password-reset', { body: { email, redirectTo: '/reset-password' } });
        const unknown = await ask(UNKNOWN);
        const known = await ask(KNOWN);
        expect(unknown.status).toBe(200);
        expect(known.status).toBe(unknown.status);
        expect(await known.json()).toEqual(await unknown.json());
        await vi.waitFor(() => expect(mails.map((mail) => mail.to)).toContain(KNOWN));
    });

    it("signing out a device: someone else's and one that doesn't exist answer alike", async () => {
        const signIn = await call('POST', '/api/auth/sign-in/email', { body: { email: KNOWN, password: PASSWORD } });
        const cookie = signIn.headers
            .getSetCookie()
            .map((header) => header.split(';')[0])
            .join('; ');
        const device = (db.prepare('SELECT id FROM auth_device WHERE userId = ?').get(bob) as { id: string }).id;
        const others = await seen(await call('DELETE', `/api/auth/devices/${device}`, { cookie, body: {} }));
        const none = await seen(await call('DELETE', '/api/auth/devices/no-such-device', { cookie, body: {} }));
        expect(none.status).toBe(404);
        expect(others).toEqual(none);
        // Bob's device is still his.
        expect(db.prepare('SELECT state FROM auth_device WHERE id = ?').get(device)).toEqual({ state: 'active' });
    });
});
