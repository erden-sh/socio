import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';

import type { AppEnv } from '@socio/foundation/http/app-env';
import { requireAdminPerson } from '@socio/foundation/operations/require-admin-person';
import type { User } from '@socio/shared/types';

import { cloudRoutes } from '../src/server/cloud/routes.js';
import { mountDocsExports } from '../src/server/docs/http.js';
import { domainRoutes } from '../src/server/domains/routes.js';
import { dotAdminRoutes } from '../src/server/dots/dot-admin.js';
import { i18nRoutes } from '../src/server/i18n/routes.js';
import { inferenceRoutes } from '../src/server/inference/routes.js';
import { ByoError } from '../src/server/inference/types.js';

// The last uncoded answers got codes (docs/I18N.md, "Error codes"). Nothing
// else about them may change: the status, the English and the body's keys
// stay as they were, with `code` the only addition. Each expected answer is
// written out by hand.

type Answer = { status: number; keys: string[]; body: object };
const exactly = (status: number, body: object): Answer => ({ status, keys: Object.keys(body).sort(), body });
const answerOf = async (response: Response): Promise<Answer> => {
    const body = (await response.json()) as Record<string, unknown>;
    return { status: response.status, keys: Object.keys(body).sort(), body };
};

const person = (role: User['role'], id: string = role): User => ({ id, name: id, role });

/** An app with `user` (and optionally a key or a data token) set, as the session check does. */
function signedIn(user: User, extra: { serviceKey?: boolean; dataToken?: boolean } = {}) {
    const app = new Hono<AppEnv>();
    app.use('*', async (c, next) => {
        c.set('user', user);
        if (extra.serviceKey) {
            c.set('serviceKey', { id: 'key-1' } as never);
        }
        if (extra.dataToken) {
            c.set('dataToken', { id: 'token-1' } as never);
        }
        await next();
    });
    return app;
}

const json = (method: string, body: unknown): RequestInit => ({
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
});

describe('the last uncoded answers, each as it was with a code beside it', () => {
    it('PUT /cloud/reply-reports without a boolean: 400 cloud.sharing_invalid', async () => {
        const app = signedIn(person('admin'));
        app.route(
            '/',
            cloudRoutes(
                { status: () => ({}) as never },
                { admin: () => ({}) as never, setSharing: async () => ({}) as never },
            ),
        );
        expect(await answerOf(await app.request('/cloud/reply-reports', json('PUT', { sharing: 'yes' })))).toEqual(
            exactly(400, { error: 'Send { sharing: true } or { sharing: false }.', code: 'cloud.sharing_invalid' }),
        );
    });

    it('GET /docs/search with a query over 128 characters: 400 docs.query_too_long', async () => {
        const app = signedIn(person('member'));
        mountDocsExports(app, {
            services: () => ({
                services: {
                    user: async () => person('member'),
                    docsSearch: async () => [],
                    docsLlms: async () => null,
                    docsMarkdown: async () => null,
                } as never,
                headers: [],
            }),
        });
        expect(await answerOf(await app.request(`/docs/search?query=${'q'.repeat(129)}`))).toEqual(
            exactly(400, { error: 'Query too long.', code: 'docs.query_too_long' }),
        );
    });

    it('POST /domains/hosts without a hostname: 400 domains.hostname_missing', async () => {
        const app = signedIn(person('admin'));
        app.route('/', domainRoutes({} as never));
        expect(await answerOf(await app.request('/domains/hosts', json('POST', {})))).toEqual(
            exactly(400, { error: 'Give a hostname.', code: 'domains.hostname_missing' }),
        );
    });

    it('GET /admin/dots/:id for no such socio: 404 dots.socio_not_found', async () => {
        const app = signedIn(person('admin'));
        app.route(
            '/',
            dotAdminRoutes({ workspace: { dot: () => undefined } } as never, { activity: () => [] } as never),
        );
        expect(await answerOf(await app.request('/admin/dots/missing'))).toEqual(
            exactly(404, { error: 'Socio not found.', code: 'dots.socio_not_found' }),
        );
    });

    it('a dictionary file the build does not have: 404 i18n.file_not_found, not stored', async () => {
        const app = new Hono<AppEnv>();
        app.route(
            '/i18n',
            i18nRoutes({ file: () => undefined, manifestBody: () => ({ body: '{}', etag: '"m"' }) } as never),
        );
        for (const path of ['/i18n/en-US/common.0123456789.json', '/i18n/nowhere']) {
            const response = await app.request(path);
            expect(response.headers.get('cache-control'), path).toBe('no-store');
            expect(await answerOf(response), path).toEqual(
                exactly(404, { error: 'Not found.', code: 'i18n.file_not_found' }),
            );
        }
    });

    it("a ChatGPT sign-in's failure: its status and the provider's English, with one generic code", async () => {
        for (const [message, status] of [
            ['ChatGPT is busy. Try again in a few minutes.', 429],
            ['The ChatGPT sign-in did not finish.', 502],
        ] as const) {
            const app = signedIn(person('member'));
            app.route(
                '/',
                inferenceRoutes({
                    connect: async () => {
                        throw new ByoError(message, status);
                    },
                } as never),
            );
            expect(await answerOf(await app.request('/me/inference/chatgpt/connect', json('POST', {})))).toEqual(
                exactly(status, { error: message, code: 'inference.chatgpt_sign_in_failed' }),
            );
        }
    });

    it('requireAdminPerson: 403 operations.admin_in_person for a member, a key and a data token', async () => {
        const refused = exactly(403, {
            error: 'Only an admin, signed in as themselves, can open this.',
            code: 'operations.admin_in_person',
        });
        for (const [user, extra] of [
            [person('member'), {}],
            [person('admin'), { serviceKey: true }],
            [person('admin'), { dataToken: true }],
        ] as const) {
            const app = signedIn(user, extra);
            app.get('/person-level', requireAdminPerson, (c) => c.json({ ok: true }));
            expect(await answerOf(await app.request('/person-level'))).toEqual(refused);
        }
        const app = signedIn(person('admin'));
        app.get('/person-level', requireAdminPerson, (c) => c.json({ ok: true }));
        expect(await answerOf(await app.request('/person-level'))).toEqual(exactly(200, { ok: true }));
    });
});
