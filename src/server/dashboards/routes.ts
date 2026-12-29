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

import { DataError, dataErrorBody } from '@socio/foundation/dataspace/data-error';
import { requireFlag, type FlagGate } from '@socio/foundation/flags/guard';
import type { AppEnv } from '@socio/foundation/http/app-env';
import {
    createDashboardBody,
    DASHBOARD_ROUTE_CODES,
    dashboardDetailBody,
    dashboardRunBody,
    dashboardStateBody,
    moveDashboardBody,
    publishDashboardBody,
    shareDashboardBody,
    updateDashboardBody,
    validateDashboardBody,
    type DashboardResponse,
} from '@socio/shared/dashboards/api';
import {
    DASHBOARD_LIMITS,
    DASHBOARDS_SCHEMA,
    dashboardDefinitionJsonSchema,
    readerForm,
} from '@socio/shared/dashboards/definition';

import { DashboardError, type Dashboards } from './service.js';

/** A body over the definition's limit, with room for the envelope around it. */
const MAX_BODY = DASHBOARD_LIMITS.bytes + 16 * 1024;

/** Whether the client asked for the definition whole, to edit it (`DASHBOARD_EDIT_FORM`). */
const edits = (c: Context<AppEnv>) => c.req.query('form') === 'edit';

/** A dashboard as this client reads it: its checks in the form every client knows, unless it asked for them whole. */
function sent(c: Context<AppEnv>, dashboard: DashboardResponse['dashboard']) {
    const definition = edits(c) ? dashboard.definition : readerForm(dashboard.definition);
    return definition === dashboard.definition ? dashboard : { ...dashboard, definition };
}
const sentIn = (c: Context<AppEnv>, answer: DashboardResponse): DashboardResponse => ({
    ...answer,
    dashboard: sent(c, answer.dashboard),
});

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
            // A conflict's current dashboard, in the form this client reads.
            const current = error.extra.current as DashboardResponse['dashboard'] | undefined;
            return c.json(
                {
                    error: error.message,
                    code: error.code,
                    ...error.extra,
                    ...(current ? { current: sent(c, current) } : {}),
                },
                error.status,
            );
        }
        // The data space's own, such as too many checks a minute.
        if (error instanceof DataError) {
            return c.json(dataErrorBody(error), error.status);
        }
        throw error;
    };
    const badRequest = () =>
        new DashboardError('This request isn’t in the shape this route takes.', 400, DASHBOARD_ROUTE_CODES.badRequest);
    /** The body as `schema` reads it, or a 400 `dashboards.bad_request`. */
    const body = async <T>(c: Context<AppEnv>, schema: z.ZodType<T>): Promise<T> => {
        const parsed = schema.safeParse(await c.req.json().catch(() => undefined));
        if (!parsed.success) {
            throw badRequest();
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
    // address per schema version, so an editor or a definition's `$schema` finds it here.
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
        answer(async (c, userId) => sentIn(c, await service.create(userId, await body(c, createDashboardBody))), 201),
    );
    // A cheap refresh: an unchanged dashboard (version, status, rights and
    // the person's state) answers 304 to its ETag.
    app.get(
        '/dashboards/:id',
        answer(async (c, userId) => {
            const { answer: stored, etag: whole } = await service.read(userId, c.req.param('id')!);
            const read = sentIn(c, stored);
            // A copy kept with the whole definition's tag isn't this one.
            const etag =
                read.dashboard.definition === stored.dashboard.definition ? whole : whole.replace(/"$/, '.read"');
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
        answer(async (c, userId) =>
            sentIn(
                c,
                await service.update(userId, c.req.param('id')!, await body(c, updateDashboardBody), {
                    partial: !edits(c),
                }),
            ),
        ),
    );
    app.delete(
        '/dashboards/:id',
        answer((c, userId) => service.remove(userId, c.req.param('id')!)),
    );
    app.post(
        '/dashboards/:id/publish',
        limit,
        answer(async (c, userId) => {
            // Older clients and scripts send no body, or one without a version.
            const sentBody = (await c.req.text()) ? await body(c, publishDashboardBody) : {};
            return sentIn(c, await service.publish(userId, c.req.param('id')!, sentBody));
        }),
    );
    app.post(
        '/dashboards/:id/draft',
        limit,
        answer(async (c, userId) =>
            sentIn(c, await service.returnToDraft(userId, c.req.param('id')!, await body(c, moveDashboardBody))),
        ),
    );
    app.post(
        '/dashboards/:id/unshare',
        limit,
        answer(async (c, userId) =>
            sentIn(c, await service.unshare(userId, c.req.param('id')!, await body(c, moveDashboardBody))),
        ),
    );
    app.post(
        '/dashboards/:id/share',
        limit,
        answer(async (c, userId) =>
            sentIn(c, await service.share(userId, c.req.param('id')!, await body(c, shareDashboardBody))),
        ),
    );
    // `?space=<id>`: as if it were shared to that Space; `?as=published`: as if it were published where it is.
    app.get(
        '/dashboards/:id/audience',
        answer((c, userId) => {
            const { space, as } = c.req.query();
            if (as !== undefined && (as !== 'published' || space !== undefined)) {
                throw badRequest();
            }
            return service.audience(userId, c.req.param('id')!, {
                to: space || undefined,
                published: as === 'published',
            });
        }),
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
