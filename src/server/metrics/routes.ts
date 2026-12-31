/**
 * `/api/metrics`, behind the `metrics` flag: off, every route answers 404
 * `flags.unavailable`, as if it weren't there. Every answer and refusal is in
 * the shared contract's shapes (`@socio/shared/metrics/api`), with a code from
 * `METRIC_ROUTE_CODES`; the data space's own (a rate limit) pass through.
 */
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { z } from 'zod';

import { DataError, dataErrorBody } from '@socio/foundation/dataspace/data-error';
import { requireFlag, type FlagGate } from '@socio/foundation/flags/guard';
import type { AppEnv } from '@socio/foundation/http/app-env';
import {
    archiveMetricBody,
    compareMetricVersionsBody,
    createMetricBody,
    discardMetricBody,
    keepPartsBody,
    listMetricsQuery,
    METRIC_ROUTE_CODES,
    publishMetricBody,
    publishPartsBody,
    queryMetricBody,
    saveMetricBody,
    takeOverMetricBody,
    tryMetricBody,
    validateMetricBody,
} from '@socio/shared/metrics/api';
import { METRIC_LIMITS } from '@socio/shared/metrics/definition';

import { MetricError, type Metrics } from './service.js';

/** A body over the definition's limit, with room for the envelope around it. */
const MAX_BODY = METRIC_LIMITS.bytes + 16 * 1024;

const badRequest = () =>
    new MetricError('This request isn’t in the shape this route takes.', 400, METRIC_ROUTE_CODES.badRequest);
const parsed = <T>(schema: z.ZodType<T>, input: unknown): T => {
    const read = schema.safeParse(input);
    if (!read.success) {
        throw badRequest();
    }
    return read.data;
};

export function metricRoutes(service: Metrics, flags: FlagGate) {
    const app = new Hono<AppEnv>();
    app.use('/metrics', requireFlag(flags, 'metrics'));
    app.use('/metrics/*', requireFlag(flags, 'metrics'));
    const limit = bodyLimit({
        maxSize: MAX_BODY,
        onError: (c) =>
            c.json({ error: 'Send a smaller metric: up to 64 KB.', code: METRIC_ROUTE_CODES.tooLarge }, 413),
    });
    const body = async <T>(c: Context<AppEnv>, schema: z.ZodType<T>) =>
        parsed(schema, await c.req.json().catch(() => undefined));
    const answer =
        (work: (c: Context<AppEnv>, userId: string) => Promise<object>, status: 200 | 201 = 200) =>
        async (c: Context<AppEnv>) => {
            try {
                return c.json(await work(c, c.get('user').id), status);
            } catch (error) {
                if (error instanceof MetricError) {
                    return c.json({ error: error.message, code: error.code, ...error.extra }, error.status);
                }
                if (error instanceof DataError) {
                    return c.json(dataErrorBody(error), error.status);
                }
                throw error;
            }
        };

    const versionAsked = (c: Context<AppEnv>) => {
        const version = c.req.query('version');
        if (version !== undefined && !/^[1-9]\d{0,8}$/.test(version)) {
            throw badRequest();
        }
        return version === undefined ? undefined : Number(version);
    };

    app.get(
        '/metrics',
        answer((c, userId) => service.list(userId, parsed(listMetricsQuery, c.req.query()))),
    );
    app.post(
        '/metrics/validate',
        limit,
        answer(async (c, userId) => {
            const { definition, version } = await body(c, validateMetricBody);
            return service.validate(userId, definition, version);
        }),
    );
    app.post(
        '/metrics/try',
        limit,
        answer(async (c, userId) => service.try(userId, await body(c, tryMetricBody))),
    );
    app.post(
        '/metrics',
        limit,
        answer(async (c, userId) => service.create(userId, await body(c, createMetricBody)), 201),
    );
    // No metric's name has a dash.
    app.get(
        '/metrics/data-gone',
        answer((_, userId) => service.withoutData(userId)),
    );
    app.get(
        '/metrics/:name',
        answer(async (c, userId) => {
            const name = c.req.param('name')!;
            const version = versionAsked(c);
            return (await service.openGone(userId, name)) ?? service.open(userId, name, version);
        }),
    );
    app.get(
        '/metrics/:name/dashboards',
        answer((c, userId) => service.dashboards(userId, c.req.param('name')!)),
    );
    app.get(
        '/metrics/:name/choices',
        answer((c, userId) => service.choices(userId, c.req.param('name')!, versionAsked(c))),
    );
    // Left by who asked, it stops reading: a list doesn't wait for a slow one.
    app.post(
        '/metrics/:name/query',
        limit,
        answer(async (c, userId) =>
            service.query(userId, c.req.param('name')!, await body(c, queryMetricBody), c.req.raw.signal),
        ),
    );
    app.put(
        '/metrics/:name',
        limit,
        answer(async (c, userId) => service.save(userId, c.req.param('name')!, await body(c, saveMetricBody))),
    );
    app.post(
        '/metrics/:name/publish',
        limit,
        answer(async (c, userId) => service.publish(userId, c.req.param('name')!, await body(c, publishMetricBody))),
    );
    app.put(
        '/metrics/:name/newer-parts',
        limit,
        answer(async (c, userId) => service.keepParts(userId, c.req.param('name')!, await body(c, keepPartsBody))),
    );
    app.post(
        '/metrics/:name/draft/compare',
        answer((c, userId) => service.compareDraft(userId, c.req.param('name')!, c.req.raw.signal)),
    );
    app.post(
        '/metrics/:name/newer-parts/compare',
        answer((c, userId) => service.compareParts(userId, c.req.param('name')!, c.req.raw.signal)),
    );
    app.post(
        '/metrics/:name/newer-parts/publish',
        limit,
        answer(async (c, userId) =>
            service.publishParts(userId, c.req.param('name')!, await body(c, publishPartsBody)),
        ),
    );
    app.post(
        '/metrics/:name/remove',
        limit,
        answer(async (c, userId) => service.remove(userId, c.req.param('name')!, await body(c, archiveMetricBody))),
    );
    app.post(
        '/metrics/:name/take-over',
        limit,
        answer(async (c, userId) => {
            // An app from before it could say which one sends none.
            const asked = parsed(takeOverMetricBody, await c.req.json().catch(() => ({})));
            return service.takeOver(userId, c.req.param('name')!, asked);
        }),
    );
    app.post(
        '/metrics/:name/versions/compare',
        limit,
        answer(async (c, userId) =>
            service.compareVersions(userId, c.req.param('name')!, await body(c, compareMetricVersionsBody)),
        ),
    );
    app.post(
        '/metrics/:name/discard',
        limit,
        answer(async (c, userId) => service.discard(userId, c.req.param('name')!, await body(c, discardMetricBody))),
    );
    app.post(
        '/metrics/:name/archive',
        limit,
        answer(async (c, userId) => service.archive(userId, c.req.param('name')!, await body(c, archiveMetricBody))),
    );
    app.post(
        '/metrics/:name/restore',
        limit,
        answer(async (c, userId) =>
            service.archive(userId, c.req.param('name')!, await body(c, archiveMetricBody), false),
        ),
    );
    return app;
}
