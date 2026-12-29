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
import { LOCALE_COOKIE, resolveRequestLocale } from '@socio/i18n/negotiate';
import { PSEUDO_LOCALE, SUPPORTED_LOCALES } from '@socio/i18n/registry';
import {
    archiveErdenProjectBody,
    checkErdenProjectBody,
    createErdenProjectBody,
    ERDEN_PROJECT_CODES,
    ERDEN_PROJECT_LIMITS,
    saveErdenProjectBody,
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

/** Any language Socio knows, offered yet or not: a project may have words in it. */
const LANGUAGES = SUPPORTED_LOCALES.filter((locale) => locale !== PSEUDO_LOCALE);
const localeOf = (c: Context) =>
    resolveRequestLocale(
        { cookie: getCookie(c, LOCALE_COOKIE) ?? null, acceptLanguage: c.req.header('Accept-Language') ?? null },
        LANGUAGES,
    );

export function erdenRoutes(service: ErdenProjects, flags: FlagGate) {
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
        answer((c, userId) => service.inWords(userId, c.req.param('id')!, localeOf(c), askedRevision(c))),
    );
    app.put(
        `${AT}/:id`,
        limit,
        answer(async (c, userId) => service.save(userId, c.req.param('id')!, await body(c, saveErdenProjectBody))),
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
