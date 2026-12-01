import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { Hono } from 'hono';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { migrateDatabase } from '@socio/data/migrate';
import { DataError } from '@socio/foundation/dataspace/data-error';
import type { AppEnv } from '@socio/foundation/http/app-env';
import { INSTALL_HEADER, WORKSPACE_MANIFEST_PATH } from '@socio/shared/device-sign-in';
import { LEAVE_WORKSPACE_PATH } from '@socio/shared/leave-workspace';
import type { User } from '@socio/shared/types';
import { WEB_SOCIAL_CODE_PATH, WEB_SOCIAL_CODE_RESEND_PATH, WEB_SOCIAL_START_PATH } from '@socio/shared/web-social';

import type { createApp } from '../src/server/app.js';
import { accessPolicyRoutes } from '../src/server/auth/access-policy-routes.js';
import type { AccessPolicyService } from '../src/server/auth/access-policy.js';
import type { BetterAuthProvider } from '../src/server/auth/better-auth.js';
import { MockAuthProvider, sessionRoutes } from '../src/server/auth/mock.js';
import { WEB_SOCIAL_COMPLETE_PATH } from '../src/server/auth/web-social-sign-in.js';
import { authFromEnv } from '../src/server/composition/auth.js';
import { schemas } from '../src/server/modules/index.js';

import { makeTestRuntime } from './helpers/test-runtime.js';

// Sign-in and account answers got codes (docs/I18N.md, "Error codes").
// Nothing else about them may change: the status, the English and the body's
// keys stay as they were, with `code` (and `params`) the only addition. Each
// expected answer below is written out by hand, and every route the four
// files register is in ROUTES, so a new one fails here until its answers are
// pinned. The app runs on Better Auth, as in production; mock auth's own
// routes run on mock auth. A few answers need a state a request can't reach
// in a test (a mail server that fails, a data store's refusal): the provider's
// collaborator is replaced for that one request, and the route's own code
// answers as it would.

/** The source files whose routes this test holds, from the repository root. */
const FILES = [
    'src/server/auth/better-auth.ts',
    'src/server/auth/access-policy-routes.ts',
    'src/server/auth/mock.ts',
    'src/server/composition/http/auth.ts',
] as const;

/**
 * Every route the four files register, as `file: METHOD first-argument`
 * (the argument as written: a path, or the constant that holds it). The PR's
 * table. Each is answered by at least one case below, or listed in
 * NO_ERROR_OF_ITS_OWN with why.
 */
const ROUTES = [
    'better-auth.ts: POST WEB_SOCIAL_START_PATH',
    'better-auth.ts: GET WEB_SOCIAL_CALLBACK_PATH',
    'better-auth.ts: GET WEB_SOCIAL_COMPLETE_PATH',
    'better-auth.ts: GET WEB_SOCIAL_CODE_PATH',
    'better-auth.ts: POST WEB_SOCIAL_CODE_PATH',
    'better-auth.ts: POST WEB_SOCIAL_CODE_RESEND_PATH',
    'better-auth.ts: GET path',
    'better-auth.ts: GET path',
    "better-auth.ts: POST '/api/auth/sign-in-link'",
    "better-auth.ts: GET,POST '/api/auth/*'",
    "better-auth.ts: GET '/api/auth/devices'",
    "better-auth.ts: DELETE '/api/auth/devices/:id'",
    'better-auth.ts: GET LEAVE_WORKSPACE_PATH',
    'better-auth.ts: POST LEAVE_WORKSPACE_PATH',
    "better-auth.ts: POST '/api/auth/social/link'",
    "better-auth.ts: GET '/api/auth/social/links'",
    "better-auth.ts: DELETE '/api/auth/social/link/:provider'",
    "better-auth.ts: GET '/api/auth/device/app-link'",
    "better-auth.ts: POST '/api/auth/device/send-link'",
    "better-auth.ts: PUT '/api/auth/device/push'",
    "better-auth.ts: POST '/api/notifications/push/subscriptions'",
    "better-auth.ts: GET '/api/agent-consent'",
    "better-auth.ts: POST '/api/agent-consent'",
    "better-auth.ts: GET '/api/accounts'",
    "better-auth.ts: GET '/api/accounts/roster'",
    "better-auth.ts: GET '/api/accounts/:id/deactivation-impact'",
    "better-auth.ts: GET '/api/accounts/:id'",
    "better-auth.ts: GET '/api/accounts/:id/audit'",
    "better-auth.ts: GET '/api/accounts/:id/assets'",
    "better-auth.ts: POST '/api/accounts/:id/transfer'",
    "better-auth.ts: POST '/api/accounts/:id/purge/step-up'",
    "better-auth.ts: POST '/api/accounts/:id/purge'",
    "better-auth.ts: POST '/api/accounts'",
    "better-auth.ts: PATCH '/api/accounts/:id'",
    "better-auth.ts: POST '/api/accounts/:id/password-link'",
    "better-auth.ts: POST '/api/accounts/:id/sign-in-link'",
    "better-auth.ts: DELETE '/api/accounts/:id/sessions'",
    "better-auth.ts: GET '/api/accounts/:id/devices'",
    "better-auth.ts: DELETE '/api/accounts/:id/devices/:deviceId'",
    "better-auth.ts: DELETE '/api/accounts/:id/sessions/:sessionId'",
    "better-auth.ts: POST '/api/accounts/:id/deactivate'",
    "better-auth.ts: DELETE '/api/accounts/:id'",
    "better-auth.ts: POST '/api/accounts/:id/reactivate'",
    "better-auth.ts: POST '/api/accounts/:id/owner/step-up'",
    "better-auth.ts: POST '/api/accounts/:id/owner'",
    "better-auth.ts: GET '/api/groups'",
    "better-auth.ts: POST '/api/groups'",
    "better-auth.ts: PATCH '/api/groups/:id'",
    "better-auth.ts: DELETE '/api/groups/:id'",
    "better-auth.ts: PUT '/api/groups/:id/members/:accountId'",
    "better-auth.ts: DELETE '/api/groups/:id/members/:accountId'",
    "access-policy-routes.ts: USE '/access-policy'",
    "access-policy-routes.ts: USE '/access-policy/*'",
    "access-policy-routes.ts: GET '/access-policy'",
    "access-policy-routes.ts: POST '/access-policy/preview'",
    "access-policy-routes.ts: POST '/access-policy/step-up'",
    "access-policy-routes.ts: PUT '/access-policy'",
    "mock.ts: GET '/api/auth/mock/users'",
    "mock.ts: POST '/api/auth/mock/login'",
    "mock.ts: GET '/api/auth/session'",
    "mock.ts: POST '/api/auth/logout'",
    'auth.ts: GET WORKSPACE_MANIFEST_PATH',
    "auth.ts: USE '/api/*'",
];

/** Routes with no error answer of their own: what they answer instead. */
const NO_ERROR_OF_ITS_OWN: Record<string, string> = {
    'better-auth.ts: GET WEB_SOCIAL_CALLBACK_PATH': 'a landing page (HTML) that goes on to complete',
    'better-auth.ts: GET path': 'OAuth metadata (RFC 9728 and RFC 8414), the same for everyone',
    "better-auth.ts: GET '/api/auth/devices'": "the person's own devices, empty when they have none",
    "better-auth.ts: GET '/api/auth/device/app-link'": 'the link, or null: none is an answer, not an error',
    "better-auth.ts: POST '/api/notifications/push/subscriptions'": "middleware: the notifications route's own answer",
    "better-auth.ts: GET '/api/accounts'": 'the list (the admin guard answers members: shared-guard-answers.test.ts)',
    "better-auth.ts: GET '/api/accounts/roster'": 'the list (the admin guard answers members)',
    "better-auth.ts: GET '/api/groups'": 'the list (the admin guard answers members)',
    "access-policy-routes.ts: GET '/access-policy'": "the view, behind USE '/access-policy'",
    "mock.ts: GET '/api/auth/mock/users'": 'the fixed list',
    "mock.ts: POST '/api/auth/logout'": 'ok, with the cookies cleared',
};

type Answer = { status: number; keys: string[]; body: object };
const exactly = (status: number, body: object): Answer => ({ status, keys: Object.keys(body).sort(), body });
const answerOf = async (response: Response): Promise<Answer> => {
    const body = (await response.json()) as Record<string, unknown>;
    return { status: response.status, keys: Object.keys(body).sort(), body };
};

describe('the inventory', () => {
    const root = join(import.meta.dirname, '..');
    it('lists every route the four files register', () => {
        const found: string[] = [];
        for (const file of FILES) {
            const text = readFileSync(join(root, file), 'utf8');
            const name = file.split('/').pop();
            for (const [, method, first] of text.matchAll(
                /\bapp\.(get|post|put|patch|delete|all|use)\(\s*([^,\n]+?)\s*,/g,
            )) {
                found.push(`${name}: ${method!.toUpperCase()} ${first}`);
            }
            for (const [, methods, first] of text.matchAll(/\bapp\.on\(\s*\[([^\]]*)\]\s*,\s*([^,\n]+?)\s*,/g)) {
                found.push(`${name}: ${methods!.replace(/['\s]/g, '')} ${first}`);
            }
        }
        expect([...found].sort()).toEqual([...ROUTES].sort());
    });
});

const ORIGIN = 'http://localhost:4310';
const PASSWORD = 'correct-horse-battery';
const APP_UA = 'Socio/1.0 (iOS)';

// Every expected answer, by hand.
const NOT_FOUND = { error: 'Not found.', code: 'api.not_found' };
const ACCOUNT_NOT_FOUND = { error: 'Account not found.', code: 'auth.account_not_found' };
const OWNER_ONLY = {
    error: 'This is the workspace owner’s account: only the owner can change it. The owner can make another admin the owner first.',
    code: 'auth.owner_only',
};
const DEACTIVATED = { error: 'This person is deactivated. Reactivate them first.', code: 'auth.person_deactivated' };
const OWNER_STAYS_ADMIN = {
    error: 'The workspace owner stays an active admin. Make another admin the owner first.',
    code: 'auth.owner_stays_admin',
};
const KEEP_ONE_ADMIN = { error: 'Keep at least one admin.', code: 'auth.keep_one_admin' };
const NAME_MISMATCH = { error: 'Type their name exactly as shown to confirm.', code: 'auth.confirm_name_mismatch' };
const STEP_UP_FIRST = { error: 'Confirm it’s you first (step-up).', code: 'auth.step_up_required' };
const STEP_UP_EXPIRED = {
    error: 'This confirmation has expired or was already used. Confirm the change again.',
    code: 'auth.step_up_expired',
};
const STEP_UP_LOCKED = {
    error: 'Too many failed confirmations. Try again in 15 minutes.',
    code: 'auth.step_up_locked',
};
const WRONG_PASSWORD = { error: 'That password is not right.', code: 'auth.step_up_password_wrong' };
const SIGN_IN = { error: 'Sign in to continue.', code: 'sign_in' };
const DEVICE_NOT_FOUND = { error: 'Device not found.', code: 'auth.device_not_found' };
const LEAVE_IN_PERSON = {
    error: 'Only a person signed in to their own account can leave.',
    code: 'auth.leave_in_person',
};
const GROUP_NOT_FOUND = { error: 'Group not found.', code: 'auth.group_not_found' };
const ACCOUNT_CHANGED = {
    error: 'This account changed while you confirmed: check it again.',
    code: 'auth.account_changed',
};
const NOT_AUTHORIZED = { error: 'Sign in to link an account.', code: 'not_authorized' };
const POLICY_INVALID = { error: 'That is not an access policy change.', code: 'auth.policy_invalid' };

type Who = 'ada' | 'bob' | 'carol' | 'dee' | 'nobody';

describe('the app on Better Auth, end to end', () => {
    const dir = mkdtempSync(join(tmpdir(), 'auth-answers-'));
    let app: ReturnType<typeof createApp>;
    let provider: BetterAuthProvider;
    let dispose: () => Promise<void>;
    let db: DatabaseSync;
    const cookies: Partial<Record<Who, string>> = {};
    const users: Partial<Record<Who, User>> = {};
    /** Account ids by email's local part. */
    const ids: Record<string, string> = {};

    // Private parts the cases replace for one request: never the logic under test.
    type Internals = {
        accounts(): { id: string; email: string; userId: string; name: string }[];
        assets: unknown;
        purger: unknown;
        inviteVariant(): unknown;
        senderFor(userId: string): Promise<unknown>;
        sendSignInLink(account: unknown): Promise<unknown>;
        linksSent: { take(key: string): boolean };
        inForce(): Record<string, unknown>;
        agentConsentRequest(query: string, user: User): Promise<unknown>;
        oauthConsent(...args: unknown[]): Promise<string | undefined>;
        purgeRefusal(...args: unknown[]): string | undefined;
        stepUp: { finish(...args: unknown[]): Promise<unknown> };
    };
    const internals = () => provider as unknown as Internals;

    /** Replaces `key` on the provider for `run`, then puts it back. */
    const swapped = async <K extends keyof Internals>(
        key: K,
        value: unknown,
        run: () => Promise<Response> | Response,
    ): Promise<Response> => {
        const target = provider as unknown as Record<string, unknown>;
        const before = Object.getOwnPropertyDescriptor(target, key);
        Object.defineProperty(target, key, { value, configurable: true, writable: true });
        try {
            return await run();
        } finally {
            if (before) {
                Object.defineProperty(target, key, before);
            } else {
                delete target[key];
            }
        }
    };

    beforeAll(async () => {
        vi.spyOn(console, 'log').mockImplementation(() => {});
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        vi.spyOn(console, 'error').mockImplementation(() => {});
        const path = join(dir, 'brain.sqlite');
        migrateDatabase(path, schemas, { backupDirectory: join(dir, 'backups') });
        const auth = authFromEnv(
            {
                AUTH_PROVIDER: 'betterauth',
                APP_ORIGIN: ORIGIN,
                SESSION_SECRET: 'auth-answers-secret-0123456789',
                AUTH_TRUST_PROXY: 'true',
                AUTH_PASSKEY: 'false',
                AUTH_ADMIN_EMAILS: 'rule@example.test',
            },
            '127.0.0.1',
            {
                database: path,
                hasher: {
                    hash: async (password: string) => `test:${password}`,
                    verify: async ({ hash, password }: { hash: string; password: string }) =>
                        hash === `test:${password}`,
                },
                mailer: { send: async () => {} },
            },
        );
        provider = auth.provider as BetterAuthProvider;
        const runtime = await makeTestRuntime({
            database: path,
            config: { baseUrl: 'https://model.invalid', data: { userDataDir: dir } },
            app: { config: { mode: 'live', baseUrl: 'https://model.invalid' }, origin: [ORIGIN], auth },
        });
        ({ app, dispose } = runtime);
        db = new DatabaseSync(path);
        await provider.start();
        const people: [string, string, User['role']][] = [
            ['ada', 'Ada', 'admin'],
            ['bob', 'Bob', 'member'],
            ['carol', 'Carol', 'admin'],
            ['dee', 'Dee', 'member'],
            ['newbie', 'Newbie', 'member'],
            ['nadmin', 'Nadmin', 'admin'],
            ['rule', 'Rule', 'admin'],
        ];
        for (const [local, name, role] of people) {
            await provider.createAccount({ email: `${local}@example.test`, name, role, password: PASSWORD });
            ids[local] = internals()
                .accounts()
                .find((a) => a.email === `${local}@example.test`)!.id;
        }
        for (const who of ['ada', 'bob', 'carol', 'dee'] as const) {
            const signIn = await app.request('/api/auth/sign-in/email', {
                method: 'POST',
                headers: { origin: ORIGIN, 'content-type': 'application/json', 'x-forwarded-for': '10.9.8.7' },
                body: JSON.stringify({ email: `${who}@example.test`, password: PASSWORD }),
            });
            expect(signIn.status).toBe(200);
            cookies[who] = signIn.headers
                .getSetCookie()
                .map((header) => header.split(';')[0])
                .join('; ');
            const session = await app.request('/api/auth/session', { headers: { cookie: cookies[who]! } });
            users[who] = ((await session.json()) as { user: User }).user;
        }
        // Newbie and Nadmin have no app user yet (as before a first sign-in).
        db.prepare('UPDATE auth_user SET appUserId = NULL WHERE id IN (?, ?)').run(ids.newbie!, ids.nadmin!);
        // Dee is deactivated (a member Ada removes later); Ada is the owner.
        expect((await call('POST', `/api/accounts/${ids.dee}/deactivate`, { as: 'ada' })).status).toBe(200);
        expect(provider.ownerAccount()?.id).toBe(ids.ada);
    });
    afterAll(async () => {
        db.close();
        provider.close();
        await dispose();
        rmSync(dir, { recursive: true, force: true });
        vi.restoreAllMocks();
    });

    let ip = 0;
    /** A request as `as` (signed in) or nobody, from its own address unless `from` is given. */
    const call = (
        method: string,
        path: string,
        options: { as?: Who; body?: unknown; headers?: Record<string, string>; from?: string } = {},
    ) => {
        const read = method === 'GET' || method === 'HEAD';
        const who = options.as ?? 'nobody';
        return app.request(path, {
            method,
            headers: {
                origin: ORIGIN,
                'x-forwarded-for': options.from ?? `10.1.${Math.floor(++ip / 250)}.${ip % 250}`,
                ...(cookies[who] ? { cookie: cookies[who] } : {}),
                ...(read ? {} : { 'content-type': 'application/json' }),
                ...options.headers,
            },
            ...(read ? {} : { body: JSON.stringify(options.body ?? {}) }),
        });
    };

    /**
     * The provider's protected routes and the access policy's, on an app that
     * signs `user` in its own way: with a service key (`keyed`), or with no
     * session cookie (`bare`), as a key or a data token would reach them.
     */
    const harness = (who: Who, keyed: boolean) => {
        const side = new Hono<AppEnv>();
        side.use('*', async (c, next) => {
            c.set('user', users[who]!);
            if (keyed) {
                c.set('serviceKey', { id: 'key', name: 'Key' } as never);
            }
            await next();
        });
        provider.protectedRoutes(side);
        side.route('/api', accessPolicyRoutes({} as AccessPolicyService));
        return (method: string, path: string, body: unknown = {}) =>
            side.request(path, {
                method,
                headers: { origin: ORIGIN, 'content-type': 'application/json' },
                ...(method === 'GET' ? {} : { body: JSON.stringify(body) }),
            });
    };

    const pinned: string[] = [];
    /** One case: `route` answers `expected` exactly. */
    const pin = async (route: string, response: Promise<Response> | Response, expected: Answer) => {
        expect(ROUTES).toContain(route);
        pinned.push(route);
        expect({ route, ...(await answerOf(await response)) }).toEqual({ route, ...expected });
    };

    it('the website’s Google and Apple routes (their codes are from before)', async () => {
        await pin(
            'better-auth.ts: POST WEB_SOCIAL_START_PATH',
            call('POST', WEB_SOCIAL_START_PATH, { body: {} }),
            exactly(400, { error: 'This request is not valid.', code: 'code_invalid' }),
        );
        const complete = await call('GET', WEB_SOCIAL_COMPLETE_PATH);
        expect(complete.status).toBe(302);
        pinned.push('better-auth.ts: GET WEB_SOCIAL_COMPLETE_PATH');
        await pin(
            'better-auth.ts: GET WEB_SOCIAL_CODE_PATH',
            call('GET', WEB_SOCIAL_CODE_PATH),
            exactly(400, {
                error: 'This code has expired or was tried too often. Sign in again to get a new one.',
                code: 'code_expired',
            }),
        );
        await pin(
            'better-auth.ts: POST WEB_SOCIAL_CODE_PATH',
            call('POST', WEB_SOCIAL_CODE_PATH, { body: {} }),
            exactly(400, { error: 'This request is not valid.', code: 'code_invalid' }),
        );
        await pin(
            'better-auth.ts: POST WEB_SOCIAL_CODE_RESEND_PATH',
            call('POST', WEB_SOCIAL_CODE_RESEND_PATH, { body: {} }),
            exactly(400, { error: 'This request is not valid.', code: 'code_invalid' }),
        );
    });

    it('asking for a sign-in link', async () => {
        const route = "better-auth.ts: POST '/api/auth/sign-in-link'";
        await pin(
            route,
            call('POST', '/api/auth/sign-in-link', { body: { email: 'not an address' } }),
            exactly(400, { error: 'Enter a valid email address.', code: 'auth.email_invalid' }),
        );
        for (let i = 0; i < 5; i++) {
            await call('POST', '/api/auth/sign-in-link', { body: { email: 'x@example.test' }, from: '10.200.0.1' });
        }
        await pin(
            route,
            call('POST', '/api/auth/sign-in-link', { body: { email: 'x@example.test' }, from: '10.200.0.1' }),
            exactly(429, { error: 'Too many requests. Try again in a few minutes.', code: 'auth.too_many_requests' }),
        );
    });

    it('Better Auth’s own endpoints, behind the app’s checks', async () => {
        const route = "better-auth.ts: GET,POST '/api/auth/*'";
        await pin(
            route,
            call('POST', '/api/auth/passkey/generate-authenticate-options'),
            exactly(404, { error: 'Passkeys are turned off.', code: 'auth.passkeys_off' }),
        );
        for (const [method, path] of [
            ['POST', '/api/auth/sign-in/magic-link'],
            ['POST', '/api/auth/web/social/finish'],
            ['POST', '/api/auth/web/social/code/verify'],
            ['GET', '/api/auth/admin/list-users'],
            ['POST', '/api/auth/organization/create'],
            ['GET', '/api/auth/oauth2/anything'],
        ] as const) {
            await pin(route, call(method, path, { as: 'ada' }), exactly(404, NOT_FOUND));
        }
        // A native Google link is unlinked through /api/auth/social/link only.
        db.prepare(
            "INSERT INTO auth_account(id, accountId, providerId, userId, createdAt, updatedAt) VALUES ('native-1', 'sub-1', 'google-native', ?, 0, 0)",
        ).run(ids.bob);
        await pin(
            route,
            call('POST', '/api/auth/unlink-account', { as: 'bob', body: { accountId: 'native-1' } }),
            exactly(404, NOT_FOUND),
        );
        db.prepare("DELETE FROM auth_account WHERE id = 'native-1'").run();
        // Better Auth's own errors pass through in the app's shape, their codes as they are.
        await pin(
            route,
            call('POST', '/api/auth/sign-in/email', {
                body: { email: 'bob@example.test', password: 'wrong-password' },
            }),
            exactly(401, { error: 'Invalid email or password', code: 'INVALID_EMAIL_OR_PASSWORD' }),
        );
    });

    it('a person’s own devices, leaving, and their Google and Apple links', async () => {
        await pin(
            "better-auth.ts: DELETE '/api/auth/devices/:id'",
            call('DELETE', '/api/auth/devices/nope', { as: 'bob' }),
            exactly(404, DEVICE_NOT_FOUND),
        );
        const keyed = harness('bob', true);
        await pin(
            'better-auth.ts: GET LEAVE_WORKSPACE_PATH',
            keyed('GET', LEAVE_WORKSPACE_PATH),
            exactly(403, LEAVE_IN_PERSON),
        );
        await pin(
            'better-auth.ts: POST LEAVE_WORKSPACE_PATH',
            keyed('POST', LEAVE_WORKSPACE_PATH),
            exactly(403, LEAVE_IN_PERSON),
        );
        await pin(
            'better-auth.ts: POST LEAVE_WORKSPACE_PATH',
            call('POST', LEAVE_WORKSPACE_PATH, { as: 'bob', body: {} }),
            exactly(400, {
                error: 'Confirm that you want to leave: send { "confirm": "leave" }.',
                code: 'auth.leave_confirm_required',
            }),
        );
        await pin(
            'better-auth.ts: POST LEAVE_WORKSPACE_PATH',
            call('POST', LEAVE_WORKSPACE_PATH, { as: 'ada', body: { confirm: 'leave' } }),
            exactly(409, {
                error: 'You own this workspace. Make another admin its owner (Settings → People) before you leave.',
                code: 'owner',
            }),
        );
        await pin(
            "better-auth.ts: POST '/api/auth/social/link'",
            keyed('POST', '/api/auth/social/link'),
            exactly(401, NOT_AUTHORIZED),
        );
        await pin(
            "better-auth.ts: GET '/api/auth/social/links'",
            keyed('GET', '/api/auth/social/links'),
            exactly(401, NOT_AUTHORIZED),
        );
        await pin(
            "better-auth.ts: DELETE '/api/auth/social/link/:provider'",
            call('DELETE', '/api/auth/social/link/myspace', { as: 'bob' }),
            exactly(404, {
                error: 'No Socio account here is linked to this account. Sign in another way, then link it in Settings.',
                code: 'not_linked',
            }),
        );
    });

    it('the app’s link and push routes', async () => {
        const route = "better-auth.ts: POST '/api/auth/device/send-link'";
        await pin(
            route,
            swapped(
                'inviteVariant',
                () => undefined,
                () => call('POST', '/api/auth/device/send-link', { as: 'bob' }),
            ),
            exactly(409, { error: 'This workspace doesn’t send links for the Socio app.', code: 'auth.app_links_off' }),
        );
        await swapped(
            'inviteVariant',
            () => 'preview',
            async () => {
                await pin(
                    route,
                    swapped(
                        'senderFor',
                        async () => undefined,
                        () => call('POST', '/api/auth/device/send-link', { as: 'bob' }),
                    ),
                    exactly(409, {
                        error: 'There is no way to send you a link: no email or Telegram reaches you.',
                        code: 'auth.no_link_channel',
                    }),
                );
                const failing = { via: 'email', deliver: async () => Promise.reject(new Error('down')) };
                await swapped(
                    'senderFor',
                    async () => failing,
                    async () => {
                        await pin(
                            route,
                            swapped('linksSent', { take: () => false }, () =>
                                call('POST', '/api/auth/device/send-link', { as: 'bob' }),
                            ),
                            exactly(429, {
                                error: 'Several links went to you in the last 15 minutes. Try again later.',
                                code: 'auth.app_link_rate_limited',
                            }),
                        );
                        await pin(
                            route,
                            swapped('linksSent', { take: () => true }, () =>
                                call('POST', '/api/auth/device/send-link', { as: 'bob' }),
                            ),
                            exactly(502, {
                                error: 'The link could not be sent. Try again later.',
                                code: 'auth.app_link_not_sent',
                            }),
                        );
                        return new Response();
                    },
                );
                return new Response();
            },
        );
        await pin(
            "better-auth.ts: PUT '/api/auth/device/push'",
            call('PUT', '/api/auth/device/push', { as: 'bob', body: {} }),
            exactly(400, { error: 'Send the push subscription’s https endpoint.', code: 'auth.push_endpoint_invalid' }),
        );
        await pin(
            "better-auth.ts: PUT '/api/auth/device/push'",
            call('PUT', '/api/auth/device/push', { as: 'bob', body: { endpoint: 'https://push.example.test/1' } }),
            exactly(403, { error: 'Only the Socio app’s own session can say this.', code: 'auth.app_session_only' }),
        );
    });

    it('the agent consent screen', async () => {
        const get = "better-auth.ts: GET '/api/agent-consent'";
        const post = "better-auth.ts: POST '/api/agent-consent'";
        const again = { error: 'Connect again from your agent.', code: 'auth.consent_invalid' };
        const expired = {
            error: 'This approval has expired or is not valid. Connect again from your agent.',
            code: 'auth.consent_expired',
        };
        await pin(get, call('GET', '/api/agent-consent', { as: 'bob' }), exactly(400, again));
        await pin(get, call('GET', '/api/agent-consent?query=x', { as: 'bob' }), exactly(400, expired));
        await pin(
            post,
            call('POST', '/api/agent-consent', { as: 'bob', body: {} }),
            exactly(400, {
                error: 'Approve or deny the agent.',
                code: 'auth.consent_answer_required',
            }),
        );
        await pin(
            post,
            call('POST', '/api/agent-consent', { as: 'bob', body: { query: 'x', accept: true } }),
            exactly(400, expired),
        );
        const view = (refusal: string | null, scopes: string[]) => async () => ({
            view: {
                clientId: 'c',
                clientName: 'Agent',
                metadataHost: 'agent.example.test',
                scopes,
                refusal,
                redirectUri: 'https://agent.example.test/cb',
            },
            resource: `${ORIGIN}/mcp`,
        });
        const consent = (body: object, who: Who = 'bob') => call('POST', '/api/agent-consent', { as: who, body });
        await swapped('agentConsentRequest', view(null, ['issues:read']), async () => {
            await pin(
                post,
                swapped(
                    'oauthConsent',
                    async () => undefined,
                    () => consent({ query: 'q', accept: false }),
                ),
                exactly(400, again),
            );
            await pin(
                post,
                swapped(
                    'oauthConsent',
                    async () => undefined,
                    () =>
                        swapped(
                            'grants' as keyof Internals,
                            () => ({ create: () => ({ grantId: 'g' }), discard: () => {} }),
                            () => consent({ query: 'q', accept: true }),
                        ),
                ),
                exactly(400, {
                    error: 'The agent could not be connected. Connect again from your agent.',
                    code: 'auth.consent_failed',
                }),
            );
            // A user the session check let in, with no Better Auth session (a key's).
            await pin(
                post,
                harness('bob', false)('POST', '/api/agent-consent', { query: 'q', accept: true }),
                exactly(401, SIGN_IN),
            );
            return new Response();
        });
        await pin(
            post,
            swapped(
                'agentConsentRequest',
                view(
                    "This workspace's admins allow agents from example.com only, and agent.example.test is not one of them.",
                    ['issues:read'],
                ),
                () => consent({ query: 'q', accept: true }),
            ),
            exactly(403, {
                error: "This workspace's admins allow agents from example.com only, and agent.example.test is not one of them.",
                code: 'auth.agent_domain_refused',
                params: { host: 'agent.example.test' },
            }),
        );
        await pin(
            post,
            swapped('agentConsentRequest', view(null, ['nothing:here']), () => consent({ query: 'q', accept: true })),
            exactly(400, {
                error: 'The agent asked for nothing it could use here.',
                code: 'auth.consent_nothing_usable',
            }),
        );
    });

    it('accounts: the account a route names', async () => {
        for (const [method, path, route] of [
            [
                'GET',
                '/api/accounts/nope/deactivation-impact',
                "better-auth.ts: GET '/api/accounts/:id/deactivation-impact'",
            ],
            ['GET', '/api/accounts/nope', "better-auth.ts: GET '/api/accounts/:id'"],
            ['GET', '/api/accounts/nope/audit', "better-auth.ts: GET '/api/accounts/:id/audit'"],
            ['GET', '/api/accounts/nope/assets', "better-auth.ts: GET '/api/accounts/:id/assets'"],
            ['POST', '/api/accounts/nope/password-link', "better-auth.ts: POST '/api/accounts/:id/password-link'"],
            ['POST', '/api/accounts/nope/sign-in-link', "better-auth.ts: POST '/api/accounts/:id/sign-in-link'"],
            ['DELETE', '/api/accounts/nope/sessions', "better-auth.ts: DELETE '/api/accounts/:id/sessions'"],
            ['GET', '/api/accounts/nope/devices', "better-auth.ts: GET '/api/accounts/:id/devices'"],
            ['DELETE', '/api/accounts/nope/devices/x', "better-auth.ts: DELETE '/api/accounts/:id/devices/:deviceId'"],
            [
                'DELETE',
                '/api/accounts/nope/sessions/x',
                "better-auth.ts: DELETE '/api/accounts/:id/sessions/:sessionId'",
            ],
            ['POST', '/api/accounts/nope/deactivate', "better-auth.ts: POST '/api/accounts/:id/deactivate'"],
            ['DELETE', '/api/accounts/nope', "better-auth.ts: DELETE '/api/accounts/:id'"],
            ['POST', '/api/accounts/nope/reactivate', "better-auth.ts: POST '/api/accounts/:id/reactivate'"],
            ['POST', '/api/accounts/nope/owner/step-up', "better-auth.ts: POST '/api/accounts/:id/owner/step-up'"],
            ['POST', '/api/accounts/nope/purge/step-up', "better-auth.ts: POST '/api/accounts/:id/purge/step-up'"],
        ] as const) {
            await pin(route, call(method, path, { as: 'ada' }), exactly(404, ACCOUNT_NOT_FOUND));
        }
        // The owner's account is changed by the owner only.
        await pin(
            "better-auth.ts: DELETE '/api/accounts/:id/sessions'",
            call('DELETE', `/api/accounts/${ids.ada}/sessions`, { as: 'carol' }),
            exactly(403, OWNER_ONLY),
        );
        await pin(
            "better-auth.ts: GET '/api/accounts/:id/audit'",
            call('GET', `/api/accounts/${ids.bob}/audit?limit=999`, { as: 'ada' }),
            exactly(400, {
                error: 'Page with `before` from the last page and a limit from 1 to 200.',
                code: 'auth.audit_page_invalid',
            }),
        );
        await pin(
            "better-auth.ts: DELETE '/api/accounts/:id/devices/:deviceId'",
            call('DELETE', `/api/accounts/${ids.bob}/devices/nope`, { as: 'ada' }),
            exactly(404, DEVICE_NOT_FOUND),
        );
        await pin(
            "better-auth.ts: DELETE '/api/accounts/:id/sessions/:sessionId'",
            call('DELETE', `/api/accounts/${ids.bob}/sessions/nope`, { as: 'ada' }),
            exactly(404, { error: 'Session not found.', code: 'auth.session_not_found' }),
        );
    });

    it('accounts: creating, roles, deactivating', async () => {
        await pin(
            "better-auth.ts: POST '/api/accounts'",
            call('POST', '/api/accounts', { as: 'ada', body: {} }),
            exactly(400, {
                error: 'Enter a name, a valid email and a role.',
                code: 'auth.account_invalid',
            }),
        );
        await pin(
            "better-auth.ts: POST '/api/accounts'",
            call('POST', '/api/accounts', {
                as: 'ada',
                body: { email: 'bob@example.test', name: 'Bob Again', role: 'member', password: PASSWORD },
            }),
            exactly(400, { error: 'An account with this email already exists.', code: 'auth.account_not_created' }),
        );
        const patch = "better-auth.ts: PATCH '/api/accounts/:id'";
        await pin(
            patch,
            call('PATCH', `/api/accounts/${ids.bob}`, { as: 'ada', body: { role: 'king' } }),
            exactly(400, {
                error: 'Unknown role.',
                code: 'auth.role_unknown',
            }),
        );
        await pin(
            patch,
            call('PATCH', `/api/accounts/${ids.rule}`, { as: 'ada', body: { role: 'member' } }),
            exactly(400, {
                error: 'This account is an admin by AUTH_ADMIN_EMAILS; an admin can take it off that list under Settings → Access.',
                code: 'auth.admin_by_rule',
            }),
        );
        await pin(
            patch,
            call('PATCH', `/api/accounts/${ids.ada}`, { as: 'ada', body: { role: 'member' } }),
            exactly(400, OWNER_STAYS_ADMIN),
        );
        await pin(
            patch,
            call('PATCH', `/api/accounts/${ids.ada}`, { as: 'carol', body: { role: 'member' } }),
            exactly(403, OWNER_ONLY),
        );
        await pin(
            "better-auth.ts: POST '/api/accounts/:id/deactivate'",
            call('POST', `/api/accounts/${ids.ada}/deactivate`, { as: 'ada' }),
            exactly(400, OWNER_STAYS_ADMIN),
        );
        // With no owner recorded, the last admin stays.
        const owner = db.prepare('SELECT * FROM auth_workspace_owner').all();
        const admins = ['carol', 'nadmin', 'rule'].map((local) => ids[local]!);
        db.prepare('DELETE FROM auth_workspace_owner').run();
        db.prepare(`UPDATE auth_user SET banned = 1 WHERE id IN (${admins.map(() => '?').join(', ')})`).run(...admins);
        try {
            await pin(
                patch,
                call('PATCH', `/api/accounts/${ids.ada}`, { as: 'ada', body: { role: 'member' } }),
                exactly(400, KEEP_ONE_ADMIN),
            );
            await pin(
                "better-auth.ts: DELETE '/api/accounts/:id'",
                call('DELETE', `/api/accounts/${ids.ada}`, { as: 'ada' }),
                exactly(400, KEEP_ONE_ADMIN),
            );
        } finally {
            db.prepare(`UPDATE auth_user SET banned = 0 WHERE id IN (${admins.map(() => '?').join(', ')})`).run(
                ...admins,
            );
            for (const row of owner as Record<string, never>[]) {
                const columns = Object.keys(row);
                db.prepare(
                    `INSERT INTO auth_workspace_owner(${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
                ).run(...columns.map((column) => row[column]!));
            }
        }
        expect(provider.ownerAccount()?.id).toBe(ids.ada);
        await pin(
            "better-auth.ts: POST '/api/accounts/:id/password-link'",
            call('POST', `/api/accounts/${ids.dee}/password-link`, { as: 'ada' }),
            exactly(409, DEACTIVATED),
        );
    });

    it('accounts: sign-in links an admin sends', async () => {
        const route = "better-auth.ts: POST '/api/accounts/:id/sign-in-link'";
        const send = () => call('POST', `/api/accounts/${ids.bob}/sign-in-link`, { as: 'ada' });
        await pin(
            route,
            call('POST', `/api/accounts/${ids.dee}/sign-in-link`, { as: 'ada' }),
            exactly(409, DEACTIVATED),
        );
        const inForce = provider.inForce.bind(provider);
        const off = () => ({ ...inForce(), signInLink: false, emailLinks: false });
        await pin(
            route,
            swapped('inForce', off, send),
            exactly(409, {
                error: 'Sign-in links are turned off (Settings → Access). Make a password link instead.',
                code: 'auth.sign_in_links_off',
            }),
        );
        const on = () => ({ ...inForce(), signInLink: true });
        await swapped('inForce', on, async () => {
            await pin(
                route,
                swapped('senderFor', async () => undefined, send),
                exactly(409, {
                    error: 'This person has no linked Telegram, or the bot is not running. Make a password link instead.',
                    code: 'auth.no_telegram',
                }),
            );
            for (const [via, expected] of [
                ['email', { error: 'The mail server did not take the message.', code: 'auth.mail_not_sent' }],
                ['telegram', { error: 'Telegram did not take the message.', code: 'auth.telegram_not_sent' }],
            ] as const) {
                await swapped(
                    'senderFor',
                    async () => ({ via }),
                    async () => {
                        await pin(
                            route,
                            swapped('sendSignInLink', async () => Promise.reject(new Error('down')), send),
                            exactly(502, expected),
                        );
                        await pin(
                            route,
                            swapped('sendSignInLink', async () => false, send),
                            exactly(429, {
                                error: 'Several links went to this person in the last 15 minutes. Try again later.',
                                code: 'auth.person_link_rate_limited',
                            }),
                        );
                        return new Response();
                    },
                );
            }
            return new Response();
        });
    });

    it('accounts: handing over what a person owns', async () => {
        const route = "better-auth.ts: POST '/api/accounts/:id/transfer'";
        const transfer = (from: string, body: unknown) =>
            call('POST', `/api/accounts/${from}/transfer`, { as: 'ada', body });
        await pin(
            route,
            transfer(ids.bob!, {}),
            exactly(400, {
                error: 'Name the new owner (to), and any of: apps, schedules, socios, spaces, data, conversations, memories.',
                code: 'auth.transfer_invalid',
                params: { kinds: 'apps, schedules, socios, spaces, data, conversations, memories' },
            }),
        );
        await pin(route, transfer('nope', { to: ids.carol }), exactly(404, ACCOUNT_NOT_FOUND));
        await pin(
            route,
            transfer(ids.newbie!, { to: ids.carol }),
            exactly(400, {
                error: 'This account has no app user: it owns nothing.',
                code: 'auth.transfer_no_user',
            }),
        );
        await pin(
            route,
            transfer(ids.bob!, { to: 'nope' }),
            exactly(400, {
                error: 'The new owner’s account was not found.',
                code: 'auth.transfer_recipient_not_found',
            }),
        );
        await pin(
            route,
            transfer(ids.bob!, { to: ids.bob }),
            exactly(400, {
                error: 'Choose someone else as the new owner.',
                code: 'auth.transfer_same_person',
            }),
        );
        await pin(
            route,
            transfer(ids.bob!, { to: ids.dee }),
            exactly(400, {
                error: 'The new owner is deactivated: choose an active person.',
                code: 'auth.transfer_recipient_deactivated',
            }),
        );
        await pin(
            route,
            transfer(ids.bob!, { to: ids.newbie }),
            exactly(400, {
                error: 'The new owner hasn’t signed in yet: choose a person with an app user.',
                code: 'auth.transfer_recipient_no_user',
            }),
        );
        // Carol's app user as a service account's, for one request each.
        const asServiceAccount = async (run: () => Promise<Response> | Response) => {
            db.prepare('INSERT INTO service_accounts(userId, createdAt) VALUES (?, 0)').run(users.carol!.id);
            try {
                return await run();
            } finally {
                db.prepare('DELETE FROM service_accounts WHERE userId = ?').run(users.carol!.id);
            }
        };
        await pin(
            route,
            asServiceAccount(() => transfer(ids.bob!, { to: ids.carol })),
            exactly(400, {
                error: 'A service account can’t own a person’s work: choose a person.',
                code: 'auth.transfer_recipient_service_account',
            }),
        );
        await pin(
            "better-auth.ts: POST '/api/accounts/:id/owner/step-up'",
            asServiceAccount(() => call('POST', `/api/accounts/${ids.carol}/owner/step-up`, { as: 'ada' })),
            exactly(403, {
                error: 'A service account can’t own the workspace: choose a person.',
                code: 'auth.owner_service_account',
            }),
        );
        await pin(
            route,
            swapped('assets', undefined, () => transfer(ids.bob!, { to: ids.carol })),
            exactly(501, {
                error: 'Transfers aren’t available on this server.',
                code: 'auth.transfers_unavailable',
            }),
        );
        const failing = (error: Error) => ({ assets: () => [], transfer: async () => Promise.reject(error) });
        await pin(
            route,
            swapped(
                'assets',
                failing(new DataError('That file changed meanwhile.', 409, 'dataspace.changed', { file: 'Payroll' })),
                () => transfer(ids.bob!, { to: ids.carol }),
            ),
            exactly(409, {
                error: 'That file changed meanwhile.',
                code: 'dataspace.changed',
                params: { file: 'Payroll' },
            }),
        );
        await pin(
            route,
            swapped('assets', failing(Object.assign(new Error('Storage is down.'), { status: 503 })), () =>
                transfer(ids.bob!, { to: ids.carol }),
            ),
            exactly(503, { error: 'Storage is down.', code: 'auth.transfer_failed' }),
        );
    });

    it('accounts: removing a person for good', async () => {
        const stepUp = "better-auth.ts: POST '/api/accounts/:id/purge/step-up'";
        const route = "better-auth.ts: POST '/api/accounts/:id/purge'";
        const purge = (id: string, body: unknown, who: Who = 'ada') =>
            call('POST', `/api/accounts/${id}/purge`, { as: who, body });
        const keyed = harness('ada', true);
        const bare = harness('ada', false);
        const inPerson = { error: 'People are removed in person, not with a key.', code: 'auth.purge_in_person' };
        await pin(stepUp, keyed('POST', `/api/accounts/${ids.dee}/purge/step-up`), exactly(403, inPerson));
        await pin(
            stepUp,
            bare('POST', `/api/accounts/${ids.dee}/purge/step-up`),
            exactly(401, {
                error: 'Confirming a removal needs your own signed-in session.',
                code: 'auth.purge_session_required',
            }),
        );
        await pin(
            route,
            purge(ids.dee!, {}),
            exactly(400, {
                error: 'Say whether to apply it; to apply, type their name and confirm.',
                code: 'auth.purge_invalid',
            }),
        );
        await pin(route, purge('nope', { apply: false }), exactly(404, ACCOUNT_NOT_FOUND));
        await pin(route, keyed('POST', `/api/accounts/${ids.dee}/purge`, { apply: false }), exactly(403, inPerson));
        await pin(
            route,
            swapped('purger', undefined, () => purge(ids.dee!, { apply: false })),
            exactly(501, {
                error: 'Permanent removal isn’t available on this server.',
                code: 'auth.purge_unavailable',
            }),
        );
        await pin(
            route,
            purge(ids.newbie!, { apply: false }),
            exactly(400, {
                error: 'This account has no app user to remove.',
                code: 'auth.purge_no_user',
            }),
        );
        await pin(
            route,
            purge(ids.ada!, { apply: true }),
            exactly(409, { error: 'You can’t remove yourself.', code: 'auth.purge_self' }),
        );
        await pin(route, purge(ids.ada!, { apply: true }, 'carol'), exactly(403, OWNER_ONLY));
        await pin(
            route,
            purge(ids.bob!, { apply: true }),
            exactly(409, {
                error: 'Deactivate them first.',
                code: 'auth.purge_deactivate_first',
            }),
        );
        await pin(route, purge(ids.dee!, { apply: true, confirmName: 'Not Dee' }), exactly(400, NAME_MISMATCH));
        await pin(route, purge(ids.dee!, { apply: true, confirmName: 'Dee' }), exactly(401, STEP_UP_FIRST));
        const proof = { id: 'nope', password: PASSWORD };
        await pin(
            route,
            purge(ids.dee!, { apply: true, confirmName: 'Dee', stepUp: proof }),
            exactly(403, STEP_UP_EXPIRED),
        );
        await pin(
            route,
            bare('POST', `/api/accounts/${ids.dee}/purge`, { apply: true, confirmName: 'Dee', stepUp: proof }),
            exactly(401, SIGN_IN),
        );
        const challenge = async (who: Who = 'ada') =>
            (
                (await (await call('POST', `/api/accounts/${ids.dee}/purge/step-up`, { as: who })).json()) as {
                    id: string;
                }
            ).id;
        await pin(
            route,
            purge(ids.dee!, {
                apply: true,
                confirmName: 'Dee',
                stepUp: { id: await challenge(), password: 'wrong-one' },
            }),
            exactly(403, WRONG_PASSWORD),
        );
        // The account changed while they confirmed: read again, refused.
        let reads = 0;
        const real = internals().purgeRefusal.bind(provider);
        await pin(
            route,
            swapped(
                'purgeRefusal',
                (...args: unknown[]) =>
                    ++reads === 2 ? 'Keep at least one admin.' : real(...(args as [never, never])),
                async () =>
                    purge(ids.dee!, {
                        apply: true,
                        confirmName: 'Dee',
                        stepUp: { id: await challenge(), password: PASSWORD },
                    }),
            ),
            exactly(409, KEEP_ONE_ADMIN),
        );
        const failingPurger = {
            plan: async () => ({ refusals: [] }),
            apply: async () => Promise.reject(new Error('The backup failed.')),
        };
        await pin(
            route,
            swapped('purger', failingPurger, async () =>
                purge(ids.dee!, {
                    apply: true,
                    confirmName: 'Dee',
                    stepUp: { id: await challenge(), password: PASSWORD },
                }),
            ),
            exactly(409, { error: 'The backup failed.', code: 'auth.purge_failed' }),
        );
        // Carol's failures lock her step-up: the fifth wrong password answers 429.
        for (let i = 0; i < 4; i++) {
            await purge(
                ids.dee!,
                { apply: true, confirmName: 'Dee', stepUp: { id: await challenge('carol'), password: 'wrong' } },
                'carol',
            );
        }
        await pin(
            route,
            purge(
                ids.dee!,
                { apply: true, confirmName: 'Dee', stepUp: { id: await challenge('carol'), password: 'wrong' } },
                'carol',
            ),
            exactly(429, STEP_UP_LOCKED),
        );
    });

    it('accounts: a new workspace owner', async () => {
        const stepUp = "better-auth.ts: POST '/api/accounts/:id/owner/step-up'";
        const route = "better-auth.ts: POST '/api/accounts/:id/owner'";
        const refusal = (error: string, code: string) => exactly(403, { error, code });
        await pin(
            stepUp,
            harness('ada', true)('POST', `/api/accounts/${ids.carol}/owner/step-up`),
            refusal('Ownership is handed over in person, not with a key.', 'auth.owner_in_person'),
        );
        await pin(
            stepUp,
            call('POST', `/api/accounts/${ids.carol}/owner/step-up`, { as: 'carol' }),
            refusal('Only the workspace owner can make someone else the owner.', 'auth.owner_transfer_owner_only'),
        );
        await pin(
            stepUp,
            call('POST', `/api/accounts/${ids.ada}/owner/step-up`, { as: 'ada' }),
            refusal('They are the workspace owner already.', 'auth.owner_already'),
        );
        await pin(
            stepUp,
            call('POST', `/api/accounts/${ids.dee}/owner/step-up`, { as: 'ada' }),
            refusal('Choose an active admin as the new owner.', 'auth.owner_inactive'),
        );
        await pin(
            stepUp,
            call('POST', `/api/accounts/${ids.bob}/owner/step-up`, { as: 'ada' }),
            refusal('Only an admin can be the workspace owner: make them an admin first.', 'auth.owner_not_admin'),
        );
        await pin(
            stepUp,
            call('POST', `/api/accounts/${ids.nadmin}/owner/step-up`, { as: 'ada' }),
            refusal('The new owner hasn’t signed in yet: choose an admin with an app user.', 'auth.owner_no_user'),
        );
        await pin(
            stepUp,
            harness('ada', false)('POST', `/api/accounts/${ids.carol}/owner/step-up`),
            exactly(401, {
                error: 'Confirming a new owner needs your own signed-in session.',
                code: 'auth.owner_session_required',
            }),
        );
        const owner = (body: unknown, who: Who = 'ada', id = ids.carol!) =>
            call('POST', `/api/accounts/${id}/owner`, { as: who, body });
        await pin(
            route,
            owner({}),
            exactly(400, { error: 'Type their name and confirm.', code: 'auth.owner_confirm_invalid' }),
        );
        await pin(
            route,
            owner({ confirmName: 'Bob' }, 'ada', ids.bob),
            refusal('Only an admin can be the workspace owner: make them an admin first.', 'auth.owner_not_admin'),
        );
        await pin(route, owner({ confirmName: 'Not Carol' }), exactly(400, NAME_MISMATCH));
        await pin(route, owner({ confirmName: 'Carol' }), exactly(401, STEP_UP_FIRST));
        await pin(
            route,
            owner({ confirmName: 'Carol', stepUp: { id: 'nope', password: PASSWORD } }),
            exactly(403, STEP_UP_EXPIRED),
        );
        // The account changed while they confirmed.
        const challenge = (
            (await (await call('POST', `/api/accounts/${ids.carol}/owner/step-up`, { as: 'ada' })).json()) as {
                id: string;
            }
        ).id;
        const finish = provider.stepUp.finish.bind(provider.stepUp);
        const renamed = async (...args: Parameters<typeof finish>) => {
            const proof = await finish(...args);
            db.prepare("UPDATE auth_user SET name = 'Carol B' WHERE id = ?").run(ids.carol!);
            return proof;
        };
        try {
            await pin(
                route,
                swapped('stepUp', { ...provider.stepUp, finish: renamed }, () =>
                    owner({ confirmName: 'Carol', stepUp: { id: challenge, password: PASSWORD } }),
                ),
                exactly(409, ACCOUNT_CHANGED),
            );
        } finally {
            db.prepare("UPDATE auth_user SET name = 'Carol' WHERE id = ?").run(ids.carol!);
        }
        expect(provider.ownerAccount()?.id).toBe(ids.ada);
    });

    it('groups', async () => {
        await pin(
            "better-auth.ts: POST '/api/groups'",
            call('POST', '/api/groups', { as: 'ada', body: {} }),
            exactly(400, {
                error: 'Name the group (up to 60 characters) and choose its permissions.',
                code: 'auth.group_invalid',
            }),
        );
        const made = await call('POST', '/api/groups', { as: 'ada', body: { name: 'Coders', permissions: [] } });
        expect(made.status).toBe(201);
        await pin(
            "better-auth.ts: POST '/api/groups'",
            call('POST', '/api/groups', { as: 'ada', body: { name: 'coders', permissions: [] } }),
            exactly(409, {
                error: 'There is already a group called “coders”.',
                code: 'auth.group_name_taken',
                params: { name: 'coders' },
            }),
        );
        await pin(
            "better-auth.ts: PATCH '/api/groups/:id'",
            call('PATCH', '/api/groups/nope', { as: 'ada', body: {} }),
            exactly(400, {
                error: 'Give the group a name (up to 60 characters) or permissions.',
                code: 'auth.group_change_invalid',
            }),
        );
        await pin(
            "better-auth.ts: PATCH '/api/groups/:id'",
            call('PATCH', '/api/groups/nope', { as: 'ada', body: { name: 'X' } }),
            exactly(404, GROUP_NOT_FOUND),
        );
        await pin(
            "better-auth.ts: DELETE '/api/groups/:id'",
            call('DELETE', '/api/groups/nope', { as: 'ada' }),
            exactly(404, GROUP_NOT_FOUND),
        );
        const group = ((await made.json()) as { id: string }).id;
        await pin(
            "better-auth.ts: PUT '/api/groups/:id/members/:accountId'",
            call('PUT', `/api/groups/${group}/members/nope`, { as: 'ada' }),
            exactly(404, ACCOUNT_NOT_FOUND),
        );
        await pin(
            "better-auth.ts: DELETE '/api/groups/:id/members/:accountId'",
            call('DELETE', `/api/groups/nope/members/${ids.bob}`, { as: 'ada' }),
            exactly(404, GROUP_NOT_FOUND),
        );
    });

    it('the access policy', async () => {
        const keyed = harness('ada', true);
        const inPerson = exactly(403, {
            error: 'The access policy is changed in person, not with a key.',
            code: 'auth.policy_in_person',
        });
        const adminOnly = exactly(403, {
            error: 'Only an admin can see or change the access policy.',
            code: 'auth.policy_admin_only',
        });
        await pin("access-policy-routes.ts: USE '/access-policy'", keyed('GET', '/api/access-policy'), inPerson);
        await pin(
            "access-policy-routes.ts: USE '/access-policy'",
            call('GET', '/api/access-policy', { as: 'bob' }),
            adminOnly,
        );
        await pin(
            "access-policy-routes.ts: USE '/access-policy/*'",
            keyed('POST', '/api/access-policy/preview'),
            inPerson,
        );
        await pin(
            "access-policy-routes.ts: USE '/access-policy/*'",
            call('POST', '/api/access-policy/preview', { as: 'bob' }),
            adminOnly,
        );
        for (const [method, path, route] of [
            ['POST', '/api/access-policy/preview', "access-policy-routes.ts: POST '/access-policy/preview'"],
            ['POST', '/api/access-policy/step-up', "access-policy-routes.ts: POST '/access-policy/step-up'"],
            ['PUT', '/api/access-policy', "access-policy-routes.ts: PUT '/access-policy'"],
        ] as const) {
            await pin(route, call(method, path, { as: 'ada', body: {} }), exactly(400, POLICY_INVALID));
        }
        const view = (await (await call('GET', '/api/access-policy', { as: 'ada' })).json()) as {
            saved: unknown;
            version: number;
        };
        const change = { policy: view.saved, version: view.version };
        await pin(
            "access-policy-routes.ts: PUT '/access-policy'",
            call('PUT', '/api/access-policy', {
                as: 'ada',
                body: { ...change, stepUp: { id: 'nope', password: PASSWORD } },
            }),
            exactly(403, STEP_UP_EXPIRED),
        );
        const challenge = (await (
            await call('POST', '/api/access-policy/step-up', { as: 'ada', body: change })
        ).json()) as { id: string };
        const unchanged = await answerOf(
            await call('PUT', '/api/access-policy', {
                as: 'ada',
                body: { ...change, stepUp: { id: challenge.id, password: PASSWORD } },
            }),
        );
        pinned.push("access-policy-routes.ts: PUT '/access-policy'");
        expect({ status: unchanged.status, keys: unchanged.keys }).toEqual({
            status: 400,
            keys: ['code', 'error', 'impact'],
        });
        expect(unchanged.body).toMatchObject({
            error: 'Nothing to save: this is the policy in force.',
            code: 'auth.policy_unchanged',
        });
    });

    it('the workspace manifest and the session check', async () => {
        await pin(
            'auth.ts: GET WORKSPACE_MANIFEST_PATH',
            swapped(
                'workspaceManifest' as keyof Internals,
                async () => undefined,
                () => call('GET', WORKSPACE_MANIFEST_PATH),
            ),
            exactly(404, NOT_FOUND),
        );
        await pin("auth.ts: USE '/api/*'", call('GET', '/api/accounts'), exactly(401, SIGN_IN));
        await pin(
            "auth.ts: USE '/api/*'",
            call('GET', '/api/accounts', { headers: { [INSTALL_HEADER]: 'x'.repeat(43), 'user-agent': APP_UA } }),
            exactly(401, SIGN_IN),
        );
    });

    it('pins every route, or says why it has no error answer of its own', () => {
        const unpinned = [...new Set(ROUTES)].filter(
            (route) => !pinned.includes(route) && !(route in NO_ERROR_OF_ITS_OWN) && !route.startsWith('mock.ts: '),
        );
        expect(unpinned).toEqual([]);
    });
});

describe('mock auth’s own routes', () => {
    const users: User[] = [{ id: 'ada', name: 'Ada', role: 'admin' }];
    const app = new Hono<AppEnv>();
    const provider = new MockAuthProvider(users, 'mock-secret-0123456789abcdef');
    provider.routes(app);
    sessionRoutes(app, provider, false);

    it('answers an unknown user with its code', async () => {
        const answer = await app.request('/api/auth/mock/login', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ userId: 'nobody' }),
        });
        expect(await answerOf(answer)).toEqual(
            exactly(400, { error: 'Unknown user.', code: 'auth.mock_user_unknown' }),
        );
    });

    it('answers the session without a user, and a step-up that is not one, as before', async () => {
        const session = await app.request('/api/auth/session');
        expect(session.status).toBe(200);
        expect(((await session.json()) as { user: unknown }).user).toBeNull();
        const proof = await provider.stepUp.finish(new Request(`${ORIGIN}/`), users[0]!, 'digest', {
            id: 'x',
            confirm: true,
        });
        expect(proof).toEqual({
            ok: false,
            status: 403,
            error: 'This confirmation has expired or was already used. Confirm the change again.',
            code: 'auth.step_up_expired',
            counted: false,
            locked: false,
        });
    });
});
