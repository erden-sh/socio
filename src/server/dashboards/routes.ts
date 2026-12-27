/**
 * `/api/dashboards` (CB-452, build step 12b), behind the `dashboards`
 * flag: off, every route answers 404 `flags.unavailable`, as if it weren't
 * there. Every answer and refusal is in the shared contract's shapes
 * (`@socio/shared/dashboards/api`), with a code from
 * `DASHBOARD_ROUTE_CODES`.
 */
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { z } from 'zod';

import { requireFlag, type FlagGate } from '@socio/foundation/flags/guard';
import type { AppEnv } from '@socio/foundation/http/app-env';
import {
    createDashboardBody,
    DASHBOARD_ROUTE_CODES,
    dashboardDetailBody,
    dashboardRunBody,
    dashboardStateBody,
    updateDashboardBody,
    validateDashboardBody,
} from '@socio/shared/dashboards/api';
import {
    DASHBOARD_LIMITS,
    DASHBOARDS_SCHEMA,
    dashboardDefinitionJsonSchema,
} from '@socio/shared/dashboards/definition';

import { DashboardError, type Dashboards } from './service.js';

/** A body over the definition's limit, with room for the envelope around it. */
const MAX_BODY = DASHBOARD_LIMITS.bytes + 16 * 1024;

export function dashboardRoutes(service: Dashboards, flags: FlagGate) {
    const app = new Hono<AppEnv>();
    app.use('/dashboards', requireFlag(flags, 'dashboards'));
    app.use('/dashboards/*', requireFlag(flags, 'dashboards'));
    const limit = bodyLimit({
        maxSize: MAX_BODY,
        onError: (c) =>
            c.json({ error: 'Send a smaller dashboard: up to 256 KB.', code: DASHBOARD_ROUTE_CODES.tooLarge }, 413),
    });

    const refused = (c: Context<AppEnv>, error: unknown) => {
        if (error instanceof DashboardError) {
            return c.json({ error: error.message, code: error.code, ...error.extra }, error.status);
        }
        throw error;
    };
    /** The body as `schema` reads it, or a 400 `dashboards.bad_request`. */
    const body = async <T>(c: Context<AppEnv>, schema: z.ZodType<T>): Promise<T> => {
        const parsed = schema.safeParse(await c.req.json().catch(() => undefined));
        if (!parsed.success) {
            throw new DashboardError(
                'This request isn’t in the shape this route takes.',
                400,
                DASHBOARD_ROUTE_CODES.badRequest,
            );
        }
        return parsed.data;
    };
    const answer =
        (work: (c: Context<AppEnv>, userId: string) => unknown, status: 200 | 201 = 200) =>
        async (c: Context<AppEnv>) => {
            try {
                const result = await work(c, c.get('user').id);
                return result instanceof Response ? result : c.json(result, status);
            } catch (error) {
                return refused(c, error);
            }
        };

    // The definition's JSON Schema, generated from the shared zod schema; an
    // address per schema version, so an editor resolves `$schema` here.
    const jsonSchema = JSON.stringify(dashboardDefinitionJsonSchema());
    app.get('/dashboards/schema/:file', (c) => {
        if (c.req.param('file') !== `${DASHBOARDS_SCHEMA}.json`) {
            return c.json({ error: 'There is no such schema version.', code: DASHBOARD_ROUTE_CODES.notFound }, 404);
        }
        c.header('Cache-Control', 'private, max-age=3600');
        return c.body(jsonSchema, 200, { 'Content-Type': 'application/schema+json; charset=utf-8' });
    });

    // `?space=<id>`: one Space's dashboards; `?space=none`: the person's own.
    app.get(
        '/dashboards',
        answer((c, userId) => service.list(userId, c.req.query('space') || undefined)),
    );
    app.get(
        '/dashboards/socio-datasets/:dotId',
        answer((c, userId) => service.socioDatasets(userId, c.req.param('dotId')!)),
    );
    app.post(
        '/dashboards/validate',
        limit,
        answer(async (c, userId) => service.validate(userId, (await body(c, validateDashboardBody)).definition)),
    );
    app.post(
        '/dashboards',
        limit,
        answer(async (c, userId) => service.create(userId, await body(c, createDashboardBody)), 201),
    );
    // A cheap refresh: an unchanged dashboard (version, status, rights and
    // the person's state) answers 304 to its ETag.
    app.get(
        '/dashboards/:id',
        answer(async (c, userId) => {
            const { answer: read, etag } = await service.read(userId, c.req.param('id')!);
            c.header('ETag', etag);
            c.header('Cache-Control', 'private, no-cache');
            const asked = c.req.header('If-None-Match');
            if (asked && asked.split(',').some((tag) => tag.trim() === etag)) {
                return c.body(null, 304);
            }
            return read;
        }),
    );
    app.put(
        '/dashboards/:id',
        limit,
        answer(async (c, userId) => service.update(userId, c.req.param('id')!, await body(c, updateDashboardBody))),
    );
    app.delete(
        '/dashboards/:id',
        answer((c, userId) => service.remove(userId, c.req.param('id')!)),
    );
    app.post(
        '/dashboards/:id/publish',
        answer((c, userId) => service.publish(userId, c.req.param('id')!)),
    );
    app.get(
        '/dashboards/:id/versions',
        answer((c, userId) => service.versions(userId, c.req.param('id')!)),
    );
    app.put(
        '/dashboards/:id/state',
        limit,
        answer(async (c, userId) => service.saveState(userId, c.req.param('id')!, await body(c, dashboardStateBody))),
    );
    app.post(
        '/dashboards/:id/run',
        limit,
        answer(async (c, userId) => service.run(userId, c.req.param('id')!, await body(c, dashboardRunBody))),
    );
    app.post(
        '/dashboards/:id/detail',
        limit,
        answer(async (c, userId) => service.detail(userId, c.req.param('id')!, await body(c, dashboardDetailBody))),
    );
    return app;
}
