/**
 * `POST /api/dashboards/plugins/:id/query` (CB-452, build step 15a): a plugin
 * page's read of workspace data, which the host sends for the page on the
 * person's own session. Read-only, inline definitions only: a query spec,
 * a whole dashboard, or one table row's detail, each run as the person
 * (`{ kind: 'user', userId, plugin }`), on what both the person reads and
 * the plugin reaches (decisions 8 and 14: a live binding its installed
 * manifest declares, or a dataset the person shared with it). A dataset
 * outside that answers exactly as one that doesn't exist.
 *
 * Refused: a data token, a service key or a plugin's own service (only a
 * session asks); anyone the `dashboards` flag is off for; a plugin that
 * isn't installed, is disabled or whose audience leaves the person out
 * (one 404 for all three); a manifest without `bridge.query`. The same
 * runner, caps and per-person rate as `POST /api/data/specs/run`; each
 * query is audited as the person's, through the plugin.
 */
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';

import { DataError } from '@socio/foundation/dataspace/data-error';
import { requireFlag, type FlagGate } from '@socio/foundation/flags/guard';
import type { AppEnv } from '@socio/foundation/http/app-env';
import { errorParamsOf } from '@socio/foundation/http/error-body';
import { DASHBOARD_ROUTE_CODES, type UnsavedRunResponse } from '@socio/shared/dashboards/api';
import { DASHBOARD_LIMITS } from '@socio/shared/dashboards/definition';
import { PLUGIN_QUERY_CODES, pluginQueryBody } from '@socio/shared/plugins/plugin-query';

import type { DataReader, DataSpecsShape } from '../dataspace/contract.js';
import type { PluginsShape } from '../plugins/contract.js';

import { DashboardError, type Dashboards } from './service.js';

const MAX_BODY = DASHBOARD_LIMITS.bytes + 16 * 1024;
const PATH = '/dashboards/plugins/:id/query';

export interface PluginQueryDeps {
    dashboards: Pick<Dashboards, 'preview' | 'previewDetail'>;
    specs: Pick<DataSpecsShape, 'run'>;
    plugins: Pick<PluginsShape, 'current' | 'mayUse'>;
    flags: FlagGate;
}

export function pluginQueryRoutes({ dashboards, specs, plugins, flags }: PluginQueryDeps) {
    const app = new Hono<AppEnv>();
    // Only the person's session: never a token or a service acting on its own.
    app.use(PATH, async (c, next) => {
        if (c.get('dataToken') || c.get('serviceKey') || c.get('pluginService') || !c.get('user')) {
            return c.json(
                { error: 'Only a signed-in person’s page can ask this.', code: PLUGIN_QUERY_CODES.sessionOnly },
                403,
            );
        }
        await next();
    });
    app.use(PATH, requireFlag(flags, 'dashboards'));
    app.post(
        PATH,
        bodyLimit({
            maxSize: MAX_BODY,
            onError: (c) =>
                c.json({ error: 'Send a smaller query: up to 256 KB.', code: DASHBOARD_ROUTE_CODES.tooLarge }, 413),
        }),
        async (c) => {
            const pluginId = c.req.param('id');
            // As the database has it now: a plugin another runtime disabled is disabled here too.
            const row = plugins.current(pluginId);
            if (!row || !plugins.mayUse(row, c.get('user'))) {
                return c.json(
                    { error: 'This plugin isn’t available to you.', code: PLUGIN_QUERY_CODES.unavailable },
                    404,
                );
            }
            if (row.manifest.bridge?.query !== true) {
                return c.json(
                    {
                        error: 'This plugin doesn’t ask to read workspace data.',
                        code: PLUGIN_QUERY_CODES.notDeclared,
                    },
                    403,
                );
            }
            const parsed = pluginQueryBody.safeParse(await c.req.json().catch(() => undefined));
            if (!parsed.success) {
                return c.json(
                    {
                        error: 'This request isn’t in the shape this route takes.',
                        code: DASHBOARD_ROUTE_CODES.badRequest,
                    },
                    400,
                );
            }
            const reader: DataReader = { kind: 'user', userId: c.get('user').id, plugin: row.id };
            try {
                const body = parsed.data;
                if (body.kind === 'spec') {
                    const { kind: _, ...run } = body;
                    const answer = await specs.run(
                        reader,
                        run,
                        'plugin_page',
                        undefined,
                        undefined,
                        undefined,
                        c.req.raw.signal,
                    );
                    return 'ok' in answer
                        ? c.json({ error: 'This spec has problems.', code: 'dataspace.spec_problems', ...answer }, 400)
                        : c.json(answer);
                }
                if (body.kind === 'dashboard') {
                    const run = await dashboards.preview(reader, body.definition, body.params, {
                        ...(body.blocks ? { blocks: body.blocks } : {}),
                        fresh: body.fresh ?? false,
                        unreadable: 'blocks',
                        signal: c.req.raw.signal,
                    });
                    return c.json({ ...run, rowsAsRead: true } satisfies UnsavedRunResponse);
                }
                const { kind: _, definition, ...detail } = body;
                return c.json(await dashboards.previewDetail(reader, definition, detail, 'blocks', c.req.raw.signal));
            } catch (error) {
                return refused(c, error);
            }
        },
    );
    return app;
}

/** A dashboard's or the data space's refusal, in its own shape and status. */
function refused(c: Context<AppEnv>, error: unknown) {
    if (error instanceof DashboardError) {
        return c.json({ error: error.message, code: error.code, ...error.extra }, error.status);
    }
    if (error instanceof DataError) {
        const params = errorParamsOf(error);
        return c.json(
            { error: error.message, code: error.code, ...(params && Object.keys(params).length ? { params } : {}) },
            error.status as 400,
        );
    }
    throw error;
}
