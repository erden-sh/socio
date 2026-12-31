import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';

import { Hono } from 'hono';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { migrateDatabase } from '@socio/data/migrate';
import { requireFlag } from '@socio/foundation/flags/guard';
import type { AppEnv } from '@socio/foundation/http/app-env';
import { requireAdmin, requireOperator } from '@socio/foundation/http/guards';
import type { FlagKey } from '@socio/shared/flags';
import type { User } from '@socio/shared/types';

import type { createApp } from '../src/server/app.js';
import type { BetterAuthProvider } from '../src/server/auth/better-auth.js';
import { authFromEnv } from '../src/server/composition/auth.js';
import { schemas } from '../src/server/modules/index.js';

import { makeTestRuntime } from './helpers/test-runtime.js';

// The shared guards and fallbacks got codes (docs/I18N.md, "Error codes").
// Nothing else about their answers may change: the status, the English and
// the body's keys stay as they were, with `code` the only addition. Each
// expected answer below is written out by hand. The routes behind the guards
// are an inventory written out by hand too, checked three ways: every route
// in it answers a member exactly as written; every route the app registers
// with the admin guard is in it (a route mounted in a sub-app with its own
// error handler, or a guard called inside another middleware, is wrapped and
// can't be found that way, so those are listed by hand); and the source's
// uses of the guards are counted per file, so a new one fails here until it
// is added. The app runs on Better Auth, as in production, so the account and
// group routes are there. The shell's unknown /api/* answer is pinned where
// the pages are mounted (web-server.test.ts).

const ADMIN_ONLY = { error: 'Only an admin can change this.', code: 'access.admin_only' };
const FEATURE_OFF = { error: 'This feature isn’t available to you.', code: 'flags.unavailable' };
const NOT_FOUND = { error: 'Not found.', code: 'api.not_found' };

type Answer = { status: number; keys: string[]; body: object };
const exactly = (status: number, body: object): Answer => ({ status, keys: Object.keys(body).sort(), body });

/** An answer's status, its body's keys and its body, for an exact comparison. */
const answerOf = async (response: Response): Promise<Answer> => {
    const body = (await response.json()) as Record<string, unknown>;
    return { status: response.status, keys: Object.keys(body).sort(), body };
};

const person = (role: User['role']): User => ({ id: role, name: role, role });

const guarded = (guard: typeof requireAdmin, user: User) => {
    const app = new Hono<AppEnv>();
    app.use('*', async (c, next) => {
        c.set('user', user);
        await next();
    });
    app.post('/change', guard, (c) => c.json({ ok: true }));
    return app.request('/change', { method: 'POST' });
};

describe('each shared guard on its own', () => {
    it('requireAdmin and requireOperator: 403, the same English, error and code only', async () => {
        for (const guard of [requireAdmin, requireOperator]) {
            expect(await answerOf(await guarded(guard, person('member')))).toEqual(exactly(403, ADMIN_ONLY));
        }
    });

    it('requireFlag: 404, the same English, error and code only', async () => {
        const app = new Hono<AppEnv>();
        app.use('*', async (c, next) => {
            c.set('user', person('member'));
            await next();
        });
        app.get('/flagged', requireFlag({ enabled: () => false }, 'beta-board' as FlagKey), (c) => c.json({}));
        expect(await answerOf(await app.request('/flagged'))).toEqual(exactly(404, FEATURE_OFF));
    });
});

/**
 * Every route behind the admin guard (`requireAdmin`, and `requireOperator`,
 * the same function), as `METHOD pattern`: the PR's table. A member gets
 * ADMIN_ONLY on each, but for those in ANSWERED_FIRST.
 */
const ADMIN_ROUTES = [
    'ALL /api/service-accounts',
    'ALL /api/service-accounts/*',
    'ALL /api/admin/agent-grants',
    'ALL /api/admin/agent-grants/*',
    'ALL /api/inference',
    'ALL /api/inference/*',
    'PATCH /api/dots/:id/web',
    'ALL /api/operator',
    'ALL /api/operator/*',
    'ALL /api/learning/containers/*',
    'ALL /api/learning/containers',
    'ALL /api/learning/proposals/*',
    'ALL /api/learning/settings',
    'ALL /api/learning/settings/*',
    'ALL /api/learning/threads/*',
    'ALL /api/github',
    'ALL /api/github/*',
    'ALL /api/domains',
    'ALL /api/domains/*',
    'POST /api/chat-skills/import/preview',
    'POST /api/chat-skills/import/apply',
    'PUT /api/chat-skills/:name',
    'GET /api/chat-skills/:name/revisions',
    'POST /api/chat-skills/:name/rollback',
    'DELETE /api/chat-skills/:name',
    'ALL /api/operations',
    'ALL /api/operations/*',
    'ALL /api/updates',
    'ALL /api/updates/*',
    'ALL /api/cloud',
    'ALL /api/cloud/*',
    'GET /api/flags',
    'PUT /api/flags/tiers/:id',
    'DELETE /api/flags/tiers/:id',
    'PUT /api/flags/tier',
    'PUT /api/flags/:key/instance',
    'DELETE /api/flags/:key/instance',
    'PUT /api/flags/:key/workspace',
    'DELETE /api/flags/:key/workspace',
    'GET /api/rooms/readiness',
    'GET /api/rooms/socio-requests',
    'POST /api/rooms/:id/socios/:dotId/authorize',
    'POST /api/rooms/:id/socios/:dotId/withdraw',
    'ALL /api/classify',
    'ALL /api/classify/*',
    'ALL /api/plugins',
    'ALL /api/actors/admin',
    'ALL /api/actors/admin/*',
    'ALL /api/gateway/coding/*',
    'ALL /api/gateway/coding',
    'ALL /api/gateway/sandbox',
    'ALL /api/gateway/subscription-network/*',
    'ALL /api/gateway/harnesses',
    'PATCH /api/settings',
    'POST /api/backups/restore-drill',
    'POST /api/data-key/reseal',
    'POST /api/backups/verify-key',
    'ALL /api/operator/bundles',
    'ALL /api/operator/bundles/*',
    'ALL /api/admin/people/:id/releases',
    'PATCH /api/dots/:id/computer/permissions',
    'ALL /api/admin/dots',
    'ALL /api/admin/dots/*',
    'GET /api/admin/spaces/deleted',
    'POST /api/admin/spaces/:spaceId/restore',
    'ALL /api/plugins/*',
    'ALL /api/gateway/repositories',
    'ALL /api/gateway/repositories/*',
    'ALL /api/gateway/git-limits',
    'GET /api/accounts',
    'GET /api/accounts/roster',
    'GET /api/accounts/:id/deactivation-impact',
    'GET /api/accounts/:id',
    'GET /api/accounts/:id/audit',
    'GET /api/accounts/:id/assets',
    'POST /api/accounts/:id/transfer',
    'POST /api/accounts/:id/purge/step-up',
    'POST /api/accounts/:id/purge',
    'POST /api/accounts',
    'PATCH /api/accounts/:id',
    'POST /api/accounts/:id/password-link',
    'POST /api/accounts/:id/sign-in-link',
    'DELETE /api/accounts/:id/sessions',
    'GET /api/accounts/:id/devices',
    'DELETE /api/accounts/:id/devices/:deviceId',
    'DELETE /api/accounts/:id/sessions/:sessionId',
    'POST /api/accounts/:id/deactivate',
    'DELETE /api/accounts/:id',
    'POST /api/accounts/:id/reactivate',
    'POST /api/accounts/:id/owner/step-up',
    'POST /api/accounts/:id/owner',
    'GET /api/groups',
    'POST /api/groups',
    'PATCH /api/groups/:id',
    'DELETE /api/groups/:id',
    'PUT /api/groups/:id/members/:accountId',
    'DELETE /api/groups/:id/members/:accountId',
];

/**
 * The guarded routes another check answers first, for a member, with that
 * answer: a Socio they can't use is a 404 before the admin guard, a feature
 * that is off is the feature guard's 404, and so is the Git settings' own
 * flag check (`gateway/git.ts`, with the feature guard's code), which answers
 * before its admin guard.
 */
const ANSWERED_FIRST: Record<string, Answer> = {
    'PATCH /api/dots/:id/web': exactly(404, { error: 'Socio not found.', code: 'web.socio_not_found' }),
    'ALL /api/actors/admin': exactly(404, FEATURE_OFF),
    'ALL /api/actors/admin/*': exactly(404, FEATURE_OFF),
    'ALL /api/gateway/sandbox': exactly(404, FEATURE_OFF),
    'ALL /api/gateway/subscription-network/*': exactly(404, FEATURE_OFF),
    'ALL /api/gateway/harnesses': exactly(404, FEATURE_OFF),
    'ALL /api/gateway/repositories': exactly(404, FEATURE_OFF),
    'ALL /api/gateway/repositories/*': exactly(404, FEATURE_OFF),
    'ALL /api/gateway/git-limits': exactly(404, FEATURE_OFF),
};

/** Each source file's uses of the shared guards' names (`requireAdmin`, `requireOperator`, `requireFlag`). */
const GUARD_USES: Record<string, number> = {
    'packages/foundation/src/flags/guard.ts': 1,
    'packages/foundation/src/http/guards.ts': 3,
    'src/server/actors/routes.ts': 5,
    'src/server/agents/routes.ts': 3,
    'src/server/auth/better-auth.ts': 29,
    'src/server/auth/contract.ts': 2,
    'src/server/bundle/routes.ts': 3,
    'src/server/cloud/routes.ts': 3,
    'src/server/coding/routes.ts': 8,
    'src/server/composition/http/backup.ts': 4,
    'src/server/composition/http/settings.ts': 2,
    'src/server/computers/computer-routes.ts': 2,
    'src/server/dashboards/plugin-query.ts': 2,
    'src/server/dashboards/routes.ts': 12,
    'src/server/dataspace/api-tokens.ts': 4,
    'src/server/dataspace/intake-tokens.ts': 4,
    'src/server/dataspace/routes.ts': 4,
    'src/server/domains/routes.ts': 3,
    'src/server/dots/dot-admin.ts': 3,
    'src/server/erden/routes.ts': 3,
    'src/server/flags/contract.ts': 1,
    'src/server/flags/module.ts': 1,
    'src/server/flags/routes.ts': 10,
    'src/server/gateway/coding-routes.ts': 6,
    'src/server/gateway/git.ts': 2,
    'src/server/inference/routes.ts': 3,
    'src/server/issues/routes.ts': 9,
    'src/server/learning/learning-routes.ts': 8,
    'src/server/metrics/routes.ts': 3,
    'src/server/modules/contract.ts': 1,
    'src/server/modules/mount.ts': 3,
    'src/server/operator/operator-routes.ts': 3,
    'src/server/plugins/routes.ts': 3,
    'src/server/rooms/routes.ts': 5,
    'src/server/service-accounts/service-account-routes.ts': 3,
    'src/server/skills/routes.ts': 7,
    'src/server/updates/release-seen-routes.ts': 2,
    'src/server/updates/routes.ts': 3,
    'src/server/web/web-routes.ts': 2,
    'src/server/workspace/workspace-routes.ts': 3,
};

describe('the inventory', () => {
    const root = join(import.meta.dirname, '..');
    const sources = (dir: string): string[] =>
        readdirSync(dir).flatMap((name) => {
            const path = join(dir, name);
            if (statSync(path).isDirectory()) {
                return name === 'node_modules' ? [] : sources(path);
            }
            return /\.[cm]?tsx?$/.test(name) && !/\.test\.|\.d\.[cm]?ts$/.test(name) ? [path] : [];
        });

    it('counts every use of the shared guards in the source: a new one is added to ADMIN_ROUTES first', () => {
        const uses: Record<string, number> = {};
        for (const top of ['src/server', 'packages/foundation/src']) {
            for (const path of sources(join(root, top))) {
                const count = readFileSync(path, 'utf8').match(/\brequire(?:Admin|Operator|Flag)\b/g)?.length ?? 0;
                if (count) {
                    uses[relative(root, path)] = count;
                }
            }
        }
        expect(uses).toEqual(GUARD_USES);
    });
});

describe('the app on Better Auth, end to end', () => {
    const ORIGIN = 'http://localhost:4310';
    const PASSWORD = 'correct-horse-battery';
    const dir = mkdtempSync(join(tmpdir(), 'guard-answers-'));
    let app: ReturnType<typeof createApp>;
    let provider: BetterAuthProvider;
    let dispose: () => Promise<void>;
    let cookie = '';

    beforeAll(async () => {
        vi.spyOn(console, 'log').mockImplementation(() => {});
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        const path = join(dir, 'brain.sqlite');
        migrateDatabase(path, schemas, { backupDirectory: join(dir, 'backups') });
        const auth = authFromEnv(
            {
                AUTH_PROVIDER: 'betterauth',
                APP_ORIGIN: ORIGIN,
                SESSION_SECRET: 'guard-answers-secret-0123456789',
                AUTH_TRUST_PROXY: 'true',
            },
            '127.0.0.1',
            {
                database: path,
                hasher: {
                    hash: async (password: string) => `test:${password}`,
                    verify: async ({ hash, password }: { hash: string; password: string }) =>
                        hash === `test:${password}`,
                },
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
        await provider.createAccount({ email: 'ada@example.test', name: 'Ada', role: 'admin', password: PASSWORD });
        await provider.createAccount({ email: 'bob@example.test', name: 'Bob', role: 'member', password: PASSWORD });
        const signIn = await app.request('/api/auth/sign-in/email', {
            method: 'POST',
            headers: { origin: ORIGIN, 'content-type': 'application/json', 'x-forwarded-for': '10.9.8.7' },
            body: JSON.stringify({ email: 'bob@example.test', password: PASSWORD }),
        });
        expect(signIn.status).toBe(200);
        cookie = signIn.headers
            .getSetCookie()
            .map((header) => header.split(';')[0])
            .join('; ');
    });
    afterAll(async () => {
        provider.close();
        await dispose();
        rmSync(dir, { recursive: true, force: true });
        vi.restoreAllMocks();
    });

    /** A member's request to `path`: a JSON body for anything but GET, as the app sends. */
    const asMember = (method: string, path: string) => {
        const read = method === 'GET' || method === 'HEAD';
        return app.request(path, {
            method,
            headers: {
                origin: ORIGIN,
                'x-forwarded-for': '10.9.8.7',
                cookie,
                ...(read ? {} : { 'content-type': 'application/json' }),
            },
            ...(read ? {} : { body: '{}' }),
        });
    };

    /** A route's pattern as a path a request can take: each `:param` and `*` filled in. */
    const concrete = (pattern: string) =>
        pattern
            .replace(/:([A-Za-z]+)(\{[^}]*\})?/g, (_whole, _name, constraint?: string) =>
                constraint?.includes('v\\d') ? 'v0.0.1' : 'x',
            )
            .replace(/\*/g, 'x');

    it('lists every route the app registers with the admin guard', () => {
        const registered = app.routes
            .filter(({ handler }) => handler === requireAdmin)
            .map(({ method, path }) => `${method} ${path}`);
        expect(registered.length).toBeGreaterThan(80);
        expect(registered.filter((route) => !ADMIN_ROUTES.includes(route))).toEqual([]);
    });

    it('answers a member on every route behind the admin guard exactly as before, with its code', async () => {
        const differing: string[] = [];
        for (const route of ADMIN_ROUTES) {
            const [method, path] = route.split(' ') as [string, string];
            const answer = await answerOf(await asMember(method === 'ALL' ? 'GET' : method, concrete(path)));
            const expected = ANSWERED_FIRST[route] ?? exactly(403, ADMIN_ONLY);
            if (JSON.stringify(answer) !== JSON.stringify(expected)) {
                differing.push(`${route}: ${JSON.stringify(answer)}`);
            }
        }
        expect(differing).toEqual([]);
    });

    it('answers the force stop outside development as if it were not there: 404, error and code only', async () => {
        expect(await answerOf(await asMember('POST', '/api/operator/force-stop'))).toEqual(exactly(404, NOT_FOUND));
    });
});
