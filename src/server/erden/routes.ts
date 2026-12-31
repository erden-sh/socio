/**
 * `/api/erden/projects`, for people alone, behind the `erden-projects` flag:
 * off, every route answers 404 `flags.unavailable`, as if it weren't there.
 */
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { getCookie } from 'hono/cookie';
import type { z } from 'zod';

import { requireFlag, type FlagGate } from '@socio/foundation/flags/guard';
import type { AppEnv } from '@socio/foundation/http/app-env';
import { LOCALE_COOKIE, normalizeTag, parseAcceptLanguage } from '@socio/i18n/negotiate';
import {
    addErdenWordBody,
    archiveErdenProjectBody,
    checkErdenProjectBody,
    createErdenProjectBody,
    ERDEN_PROJECT_CODES,
    ERDEN_PROJECT_LIMITS,
    saveErdenProjectBody,
    writeErdenWordBody,
} from '@socio/shared/erden/api';

import { ErdenProjectError, tooLarge, type ErdenProjects } from './service.js';

const AT = '/erden/projects';
/**
 * The most a project's files take as JSON: escaping makes at most six bytes of
 * one (`\u0001`). The rest is for the names. The edge leaves these two routes to
 * this limit (`contract.ts`); the others keep the API's own.
 */
const MAX_BODY = 6 * ERDEN_PROJECT_LIMITS.bytes + 64 * 1024;
const badRequest = () =>
    new ErdenProjectError('This request isn’t in the shape this route takes.', 400, ERDEN_PROJECT_CODES.badRequest);
const parsed = <T>(schema: z.ZodType<T>, input: unknown): T => {
    const read = schema.safeParse(input);
    if (!read.success) {
        throw badRequest();
    }
    return read.data;
};

/** The save asked for, or the newest. */
const askedRevision = (c: Context) => {
    const revision = c.req.query('revision');
    if (revision !== undefined && !/^[1-9]\d{0,8}$/.test(revision)) {
        throw badRequest();
    }
    return revision === undefined ? undefined : Number(revision);
};

/** Of each request: more would only read the same words again. */
const MOST_LANGUAGES = 5;
/**
 * The languages someone reads, the one they want most first: the one they chose
 * in Socio, then their browser's, as it asks for them. Socio needn't have them:
 * the words are the project's own.
 */
const languagesOf = (c: Context, saved: string | null | undefined) => {
    const wanted = [
        saved ?? getCookie(c, LOCALE_COOKIE) ?? '',
        ...parseAcceptLanguage(c.req.header('Accept-Language')),
    ];
    const tags = wanted.map((tag) => (tag.length > 35 ? null : normalizeTag(tag))).filter((tag) => tag !== null);
    return [...new Set(tags)].slice(0, MOST_LANGUAGES);
};

/** `savedLocale`: the language someone chose in their settings, if they did. */
export function erdenRoutes(
    service: ErdenProjects,
    flags: FlagGate,
    savedLocale: (userId: string) => string | null | undefined,
) {
    const app = new Hono<AppEnv>();
    app.use(AT, requireFlag(flags, 'erden-projects'));
    app.use(`${AT}/*`, requireFlag(flags, 'erden-projects'));
    const refused = (c: Context, { message, code, extra, status }: ErdenProjectError) =>
        c.json({ error: message, code, ...extra }, status);
    const limit = bodyLimit({ maxSize: MAX_BODY, onError: (c) => refused(c, tooLarge()) });
    /** A change's body, read only for someone who may make one. */
    const body = async <T>(c: Context<AppEnv>, schema: z.ZodType<T>) => {
        service.editor(c.get('user').id);
        return parsed(schema, await c.req.json().catch(() => undefined));
    };
    const answer =
        (work: (c: Context<AppEnv>, userId: string) => Promise<object>, status: 200 | 201 = 200) =>
        async (c: Context<AppEnv>) => {
            try {
                return c.json(await work(c, c.get('user').id), status);
            } catch (error) {
                if (error instanceof ErdenProjectError) {
                    return refused(c, error);
                }
                throw error;
            }
        };

    app.get(
        AT,
        answer(async (c) => ({ projects: await service.list(c.req.query('archived') === 'true') })),
    );
    app.post(
        AT,
        limit,
        answer(async (c, userId) => service.create(userId, await body(c, createErdenProjectBody)), 201),
    );
    app.get(
        `${AT}/:id`,
        answer((c, userId) => service.read(userId, c.req.param('id')!, askedRevision(c))),
    );
    app.get(
        `${AT}/:id/words`,
        answer((c, userId) =>
            service.inWords(userId, c.req.param('id')!, languagesOf(c, savedLocale(userId)), askedRevision(c)),
        ),
    );
    app.put(
        `${AT}/:id`,
        limit,
        answer(async (c, userId) => service.save(userId, c.req.param('id')!, await body(c, saveErdenProjectBody))),
    );
    app.post(
        `${AT}/:id/words`,
        answer(async (c, userId) => {
            const word = await body(c, addErdenWordBody);
            return service.addWord(userId, c.req.param('id')!, word, languagesOf(c, savedLocale(userId)));
        }, 201),
    );
    app.put(
        `${AT}/:id/words`,
        answer(async (c, userId) => {
            const word = await body(c, writeErdenWordBody);
            return service.writeWord(userId, c.req.param('id')!, word, languagesOf(c, savedLocale(userId)));
        }),
    );
    app.get(
        `${AT}/:id/saves`,
        answer(async (c) => ({ saves: await service.saves(c.req.param('id')!) })),
    );
    app.post(
        `${AT}/:id/check`,
        answer(async (c, userId) => {
            const { revision } = await body(c, checkErdenProjectBody);
            return service.check(userId, c.req.param('id')!, revision);
        }),
    );
    for (const [path, archived] of [
        ['archive', true],
        ['restore', false],
    ] as const) {
        app.post(
            `${AT}/:id/${path}`,
            answer(async (c, userId) => {
                const { baseRevision } = await body(c, archiveErdenProjectBody);
                return service.archive(userId, c.req.param('id')!, baseRevision, archived);
            }),
        );
    }
    return app;
}
