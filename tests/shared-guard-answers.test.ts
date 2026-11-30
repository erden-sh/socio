import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Hono } from 'hono';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { requireFlag } from '@socio/foundation/flags/guard';
import type { AppEnv } from '@socio/foundation/http/app-env';
import { requireAdmin, requireOperator } from '@socio/foundation/http/guards';
import type { FlagKey } from '@socio/shared/flags';
import type { User } from '@socio/shared/types';

import type { createApp } from '../src/server/app.js';
import { MockAuthProvider } from '../src/server/auth/mock.js';

import { makeTestRuntime } from './helpers/test-runtime.js';

// The shared guards and fallbacks got codes (docs/I18N.md, "Error codes").
// Nothing else about their answers may change: the status, the English and
// the body's keys stay as they were, with `code` the only addition. Each
// expected answer below is written out by hand, and the app's own routes are
// walked so that every route behind the admin guard is checked. The shell's
// unknown /api/* answer is pinned where the pages are mounted
// (web-server.test.ts).

const ADMIN_ONLY = { error: 'Only an admin can change this.', code: 'access.admin_only' };
const FEATURE_OFF = { error: 'This feature isn’t available to you.', code: 'flags.unavailable' };
const NOT_FOUND = { error: 'Not found.', code: 'api.not_found' };

/** An answer's status, and its body with its keys in order, for an exact comparison. */
const answerOf = async (response: Response) => {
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
            expect(await answerOf(await guarded(guard, person('member')))).toEqual({
                status: 403,
                keys: ['code', 'error'],
                body: ADMIN_ONLY,
            });
        }
    });

    it('requireFlag: 404, the same English, error and code only', async () => {
        const app = new Hono<AppEnv>();
        app.use('*', async (c, next) => {
            c.set('user', person('member'));
            await next();
        });
        app.get('/flagged', requireFlag({ enabled: () => false }, 'beta-board' as FlagKey), (c) => c.json({}));
        expect(await answerOf(await app.request('/flagged'))).toEqual({
            status: 404,
            keys: ['code', 'error'],
            body: FEATURE_OFF,
        });
    });
});

describe('the app, end to end', () => {
    const PEOPLE: User[] = [
        { id: 'alice', name: 'Alice', role: 'admin' },
        { id: 'bob', name: 'Bob', role: 'member' },
    ];
    const dir = mkdtempSync(join(tmpdir(), 'guard-answers-'));
    let app: ReturnType<typeof createApp>;
    let dispose: () => Promise<void>;
    let cookie: string;

    beforeAll(async () => {
        vi.spyOn(console, 'log').mockImplementation(() => {});
        const runtime = await makeTestRuntime({
            config: { apiKey: '', model: '', data: { userDataDir: dir } },
            app: {
                auth: {
                    provider: new MockAuthProvider(PEOPLE, 'guard-answers-secret-0123456789abcdef'),
                    secureCookies: false,
                },
            },
        });
        ({ app, dispose } = runtime);
        for (const user of PEOPLE) {
            runtime.workspace.recordUser(user);
        }
        const login = await app.request('/api/auth/mock/login', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ userId: 'bob' }),
        });
        cookie = login.headers.get('set-cookie')!.split(';')[0]!;
    });
    afterAll(async () => {
        await dispose();
        rmSync(dir, { recursive: true, force: true });
        vi.restoreAllMocks();
    });

    /** A member's request to `path`: a JSON body for anything but GET, as the app sends. */
    const asMember = (method: string, path: string) =>
        app.request(path, {
            method,
            headers: {
                cookie,
                ...(method === 'GET' || method === 'HEAD' ? {} : { 'Content-Type': 'application/json' }),
            },
            ...(method === 'GET' || method === 'HEAD' ? {} : { body: '{}' }),
        });

    /**
     * The guarded routes another check answers first, for a member: a Socio
     * they can't use is a 404 before the admin guard, and so is a feature
     * that is off (both shared answers, exact too).
     */
    const ANSWERED_FIRST: Record<string, { status: number; keys: string[]; body: object }> = {
        'PATCH /api/dots/:id/web': {
            status: 404,
            keys: ['code', 'error'],
            body: { error: 'Socio not found.', code: 'web.socio_not_found' },
        },
        'ALL /api/actors/admin': { status: 404, keys: ['code', 'error'], body: FEATURE_OFF },
        'ALL /api/actors/admin/*': { status: 404, keys: ['code', 'error'], body: FEATURE_OFF },
        'ALL /api/gateway/sandbox': { status: 404, keys: ['code', 'error'], body: FEATURE_OFF },
        'ALL /api/gateway/harnesses': { status: 404, keys: ['code', 'error'], body: FEATURE_OFF },
    };

    /** A route's pattern as a path a request can take: each `:param` and `*` filled in. */
    const concrete = (pattern: string) =>
        pattern
            .replace(/:([A-Za-z]+)(\{[^}]*\})?/g, (_whole, _name, constraint?: string) =>
                constraint?.includes('v\\d') ? 'v0.0.1' : 'x',
            )
            .replace(/\*/g, 'x');

    it('answers a member on every route behind the admin guard with its 403, error and code only', async () => {
        const guardedRoutes = app.routes.filter(({ handler }) => handler === requireAdmin);
        // The admin guard sits on dozens of routes (the PR's table lists them).
        expect(guardedRoutes.length).toBeGreaterThan(40);
        const differing: string[] = [];
        for (const { method, path } of guardedRoutes) {
            const verb = method === 'ALL' ? 'GET' : method;
            const answer = await answerOf(await asMember(verb, concrete(path)));
            const expected = ANSWERED_FIRST[`${method} ${path}`] ?? {
                status: 403,
                keys: ['code', 'error'],
                body: ADMIN_ONLY,
            };
            if (JSON.stringify(answer) !== JSON.stringify(expected)) {
                differing.push(`${method} ${path}: ${JSON.stringify(answer)}`);
            }
        }
        expect(differing).toEqual([]);
    });

    it('answers the force stop outside development as if it were not there: 404, error and code only', async () => {
        expect(await answerOf(await asMember('POST', '/api/operator/force-stop'))).toEqual({
            status: 404,
            keys: ['code', 'error'],
            body: NOT_FOUND,
        });
    });
});
