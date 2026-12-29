/**
 * `/api/erden/projects`, for people alone, behind the `erden-projects` flag:
 * off, every route answers 404 `flags.unavailable`, as if it weren't there. The
 * API's own 1 MB limit holds for a request: a bigger project takes a few saves.
 */
import { Hono, type Context } from 'hono';
import type { z } from 'zod';

import { requireFlag, type FlagGate } from '@socio/foundation/flags/guard';
import type { AppEnv } from '@socio/foundation/http/app-env';
import {
    archiveErdenProjectBody,
    createErdenProjectBody,
    ERDEN_PROJECT_CODES,
    saveErdenProjectBody,
} from '@socio/shared/erden/api';

import { ErdenProjectError, type ErdenProjects } from './service.js';

const AT = '/erden/projects';
const badRequest = () =>
    new ErdenProjectError('This request isn’t in the shape this route takes.', 400, ERDEN_PROJECT_CODES.badRequest);
const parsed = <T>(schema: z.ZodType<T>, input: unknown): T => {
    const read = schema.safeParse(input);
    if (!read.success) {
        throw badRequest();
    }
    return read.data;
};

export function erdenRoutes(service: ErdenProjects, flags: FlagGate) {
    const app = new Hono<AppEnv>();
    app.use(AT, requireFlag(flags, 'erden-projects'));
    app.use(`${AT}/*`, requireFlag(flags, 'erden-projects'));
    const body = async <T>(c: Context<AppEnv>, schema: z.ZodType<T>) =>
        parsed(schema, await c.req.json().catch(() => undefined));
    const answer =
        (work: (c: Context<AppEnv>, userId: string) => Promise<object>, status: 200 | 201 = 200) =>
        async (c: Context<AppEnv>) => {
            try {
                return c.json(await work(c, c.get('user').id), status);
            } catch (error) {
                if (error instanceof ErdenProjectError) {
                    return c.json({ error: error.message, code: error.code, ...error.extra }, error.status);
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
        answer(async (c, userId) => service.create(userId, await body(c, createErdenProjectBody)), 201),
    );
    app.get(
        `${AT}/:id`,
        answer((c, userId) => {
            const revision = c.req.query('revision');
            if (revision !== undefined && !/^[1-9]\d{0,8}$/.test(revision)) {
                throw badRequest();
            }
            return service.read(userId, c.req.param('id')!, revision === undefined ? undefined : Number(revision));
        }),
    );
    app.put(
        `${AT}/:id`,
        answer(async (c, userId) => service.save(userId, c.req.param('id')!, await body(c, saveErdenProjectBody))),
    );
    app.get(
        `${AT}/:id/saves`,
        answer(async (c) => ({ saves: await service.saves(c.req.param('id')!) })),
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
