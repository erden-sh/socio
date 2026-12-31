/**
 * `/api/dashboards` (CB-452, build step 12b), behind the `dashboards`
 * flag: off, every route answers 404 `flags.unavailable`, as if it weren't
 * there. Every answer and refusal is in the shared contract's shapes
 * (`@socio/shared/dashboards/api`), with a code from
 * `DASHBOARD_ROUTE_CODES`.
 */
import { createHash } from 'node:crypto';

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
    keepVersionsBody,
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
} from '@socio/shared/dashboards/definition';
import {
    dashboardExplainBody,
    dashboardExplainQueryBody,
    dashboardExplainRowsBody,
    metricExplainBody,
} from '@socio/shared/dashboards/explain';
import { ALONE_BLOCK } from '@socio/shared/dashboards/metric-block';
import {
    metricDashboardJsonSchema,
    previewBlockBody,
    updateMetricDashboardBody,
} from '@socio/shared/dashboards/metric-refs';
import { compareVersionsBody } from '@socio/shared/dashboards/newer-version';
import { newerFigureBody } from '@socio/shared/dashboards/recount';

import { DashboardError, type Dashboards } from './service.js';

/** A body over the definition's limit, with room for the envelope around it. */
const MAX_BODY = DASHBOARD_LIMITS.bytes + 16 * 1024;

/** Whether the client asked for the definition whole, to edit it (`DASHBOARD_EDIT_FORM`). */
const edits = (c: Context<AppEnv>) => c.req.query('form') === 'edit';
/** Whether it says which day a level's figure is from (`DASHBOARD_DATED_LEVELS`). */
const dated = (c: Context<AppEnv>) => c.req.query('levels') === 'dated';

export function dashboardRoutes(service: Dashboards, flags: FlagGate) {
    const app = new Hono<AppEnv>();
    /** A dashboard as this client asked for it (`Dashboards.shown`). */
    const sent = async (c: Context<AppEnv>, dashboard: DashboardResponse['dashboard']) => {
        const shown = await service.shown(c.get('user').id, dashboard, edits(c));
        return edits(c) ? { ...shown, checkedAsSaved: true as const } : shown;
    };
    const sentIn = async (c: Context<AppEnv>, answer: DashboardResponse): Promise<DashboardResponse> => ({
        ...answer,
        dashboard: await sent(c, answer.dashboard),
    });
    app.use('/dashboards', requireFlag(flags, 'dashboards'));
    app.use('/dashboards/*', requireFlag(flags, 'dashboards'));
    const limit = bodyLimit({
        maxSize: MAX_BODY,
        onError: (c) =>
            c.json({ error: 'Send a smaller dashboard: up to 256 KB.', code: DASHBOARD_ROUTE_CODES.tooLarge }, 413),
    });

    const refused = async (c: Context<AppEnv>, error: unknown) => {
        if (error instanceof DashboardError) {
            // A conflict's current dashboard, in the form this client reads.
            const current = error.extra.current as DashboardResponse['dashboard'] | undefined;
            return c.json(
                {
                    error: error.message,
                    code: error.code,
                    ...error.extra,
                    ...(current ? { current: await sent(c, current) } : {}),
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
                return await refused(c, error);
            }
        };

    // The definition's JSON Schema, generated from the shared zod schema; an
    // address per schema version, so an editor or a definition's `$schema` finds it here.
    // Someone who has metrics gets the one with them, asked for again each time: it isn't for who loses the flag.
    const jsonSchema = JSON.stringify(dashboardDefinitionJsonSchema());
    let withMetrics: string | undefined;
    app.get('/dashboards/schema/:file', (c) => {
        if (c.req.param('file') !== `${DASHBOARDS_SCHEMA}.json`) {
            return c.json({ error: 'There is no such schema version.', code: DASHBOARD_ROUTE_CODES.notFound }, 404);
        }
        const metrics = service.hasMetrics(c.get('user').id);
        c.header('Cache-Control', metrics ? 'private, no-cache' : 'private, max-age=3600');
        const schema = metrics ? (withMetrics ??= JSON.stringify(metricDashboardJsonSchema())) : jsonSchema;
        return c.body(schema, 200, { 'Content-Type': 'application/schema+json; charset=utf-8' });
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
    app.get(
        '/dashboards/over/:dataset',
        answer((c, userId) => service.over(userId, c.req.param('dataset')!)),
    );
    app.post(
        '/dashboards/validate',
        limit,
        answer(async (c, userId) => {
            const { definition, dashboard } = await body(c, validateDashboardBody);
            return service.validate(userId, definition, dashboard);
        }),
    );
    // One block at a time, as each answer checks every query of what is sent. Not there without metrics.
    app.post(
        '/dashboards/preview',
        requireFlag(flags, 'metrics'),
        limit,
        answer(async (c, userId) => {
            const { definition, params } = await body(c, previewBlockBody);
            return service.preview(userId, definition, params, { drawn: true, signal: c.req.raw.signal });
        }),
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
            const read = await sentIn(c, stored);
            const { definition, metrics, notes, locked, unread, checkedAsSaved } = read.dashboard;
            // A copy kept with the whole definition's tag isn't this one. A metric changes without the dashboard:
            // its words, its unit, whether it is still there. So does what the person may read.
            const form = createHash('sha256')
                .update(
                    JSON.stringify([
                        definition,
                        metrics,
                        notes,
                        locked,
                        unread,
                        ...(checkedAsSaved ? [checkedAsSaved] : []),
                    ]),
                )
                .digest('base64url')
                .slice(0, 16);
            const etag = read.dashboard === stored.dashboard ? whole : whole.replace(/"$/, `.${form}"`);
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
                await service.update(
                    userId,
                    c.req.param('id')!,
                    await body(c, service.hasMetrics(userId) ? updateMetricDashboardBody : updateDashboardBody),
                    { partial: !edits(c) },
                ),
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
    app.get(
        '/dashboards/:id/review',
        answer((c, userId) => service.review(userId, c.req.param('id')!)),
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
        answer(async (c, userId) => {
            // `?version=`, not in the body: an older server refuses a key it doesn't know.
            const version = Number(c.req.query('version')) || undefined;
            return service.saveState(userId, c.req.param('id')!, await body(c, dashboardStateBody), version);
        }),
    );
    app.post(
        '/dashboards/:id/run',
        limit,
        answer(async (c, userId) =>
            service.run(userId, c.req.param('id')!, await body(c, dashboardRunBody), c.req.raw.signal, dated(c)),
        ),
    );
    // Not there without metrics.
    app.put(
        '/dashboards/:id/newer',
        requireFlag(flags, 'metrics'),
        limit,
        answer(async (c, userId) =>
            sentIn(c, await service.keepVersions(userId, c.req.param('id')!, await body(c, keepVersionsBody))),
        ),
    );
    app.post(
        '/dashboards/:id/newer/compare',
        requireFlag(flags, 'metrics'),
        limit,
        answer(async (c, userId) =>
            service.compareVersions(userId, c.req.param('id')!, await body(c, compareVersionsBody), c.req.raw.signal),
        ),
    );
    // For everyone who sees the figure: what it says is no more than who reads its data could add up.
    app.post(
        '/dashboards/:id/newer/figure',
        limit,
        answer(async (c, userId) =>
            service.newerFigure(userId, c.req.param('id')!, await body(c, newerFigureBody), c.req.raw.signal),
        ),
    );
    // Not there without metrics, as its icon isn't.
    app.post(
        '/dashboards/:id/explain',
        requireFlag(flags, 'metrics'),
        limit,
        answer(async (c, userId) =>
            service.explain(
                userId,
                c.req.param('id')!,
                await body(c, dashboardExplainBody),
                c.req.raw.signal,
                dated(c),
            ),
        ),
    );
    app.post(
        '/dashboards/:id/explain/rows',
        requireFlag(flags, 'metrics'),
        limit,
        answer(async (c, userId) =>
            service.explainRows(userId, c.req.param('id')!, await body(c, dashboardExplainRowsBody), c.req.raw.signal),
        ),
    );
    app.post(
        '/dashboards/:id/explain/query',
        requireFlag(flags, 'metrics'),
        limit,
        answer(async (c, userId) =>
            service.explainQuery(
                userId,
                c.req.param('id')!,
                await body(c, dashboardExplainQueryBody),
                c.req.raw.signal,
            ),
        ),
    );
    // The same of a metric by itself, on its own page.
    const alone = async (c: Context<AppEnv>) => {
        const { version, ...asked } = await body(c, metricExplainBody);
        const metric = c.req.param('name')!;
        return [
            { metric, version },
            { block: ALONE_BLOCK, metric, ...asked },
        ] as const;
    };
    app.post(
        '/dashboards/metrics/:name/explain',
        requireFlag(flags, 'metrics'),
        limit,
        answer(async (c, userId) => service.explain(userId, ...(await alone(c)), c.req.raw.signal, true)),
    );
    app.post(
        '/dashboards/metrics/:name/explain/rows',
        requireFlag(flags, 'metrics'),
        limit,
        answer(async (c, userId) => service.explainRows(userId, ...(await alone(c)), c.req.raw.signal)),
    );
    app.post(
        '/dashboards/metrics/:name/explain/query',
        requireFlag(flags, 'metrics'),
        limit,
        answer(async (c, userId) => service.explainQuery(userId, ...(await alone(c)), c.req.raw.signal)),
    );
    app.post(
        '/dashboards/:id/detail',
        limit,
        answer(async (c, userId) =>
            service.detail(userId, c.req.param('id')!, await body(c, dashboardDetailBody), c.req.raw.signal, dated(c)),
        ),
    );
    return app;
}
