/**
 * Workspace plugins at the HTTP edge: subscription feeds, a service plugin's
 * identity on the workload routes, and its calls back for data and socio
 * access. `index.ts` mounts each where app.ts did.
 *
 * They take the whole plugin service from the app's services (`LegacyPlugins`):
 * what they call (`feed`, `workloadIdentity`, `staleIdentity`,
 * `acceptsServiceCall`, `serviceCaller`) is plugins' own edge, not in the
 * `Plugins` contract, and none of it is an Effect, so no route here runs
 * through `handle(...)`. A stale identity is reported to Socio Secrets by
 * its contract's slice (`refuseStaleIdentity`).
 */
import { Context } from 'effect';
import type { Context as HonoContext, Hono } from 'hono';

import { DataError } from '@socio/foundation/dataspace/data-error';
import { allowedHost, originList } from '@socio/foundation/http/allowed-host';
import type { AppEnv } from '@socio/foundation/http/app-env';
import { errorBody, errorParamsOf } from '@socio/foundation/http/error-body';
import { RateLimits } from '@socio/foundation/http/rate-limits';
import { PLUGIN_IDENTITY_PREFIX } from '@socio/shared/identity-delivery';

import type { AppEdge } from '../../main.js';
import { hostIssuesAllow, hostIssuesLevelFor } from '../../plugins/host-access.js';
import type { PluginService } from '../../plugins/service.js';
import { LegacyWorkspace } from '../base.js';
import { LegacyData } from '../dataspace.js';
import { LegacyPlugins } from '../plugins.js';
import { LegacyServiceAccounts } from '../service-accounts.js';
import { LegacyWorkspaceSecrets } from '../workspace-secrets.js';

/**
 * A bundled plugin's subscription feed (CB-254, a calendar's .ics): the
 * token in the path is the only credential, as a calendar app has no
 * session. The plugin checks it and that its person may still use the
 * plugin. Outside /api, before the pages; only GET and HEAD.
 */
export function mountPluginFeeds(app: Hono<AppEnv>, edge: AppEdge, origin: string | string[] | undefined) {
    const plugins = Context.get(edge.services, LegacyPlugins);
    app.on(['GET', 'HEAD'], '/plugin-feeds/:id/:token', async (c) => {
        c.header('Cache-Control', 'no-store');
        c.header('X-Content-Type-Options', 'nosniff');
        c.header('Referrer-Policy', 'no-referrer');
        if (!allowedHost(c.req.url, originList(origin))) {
            return c.text('Unrecognized host.', 403);
        }
        const found = await plugins.feed(c.req.param('id'), c.req.param('token')).catch(() => undefined);
        return found ?? c.text('Not found.', 404);
    });
}

/**
 * Socio Secrets phase 2: a service plugin reads its secrets with its own
 * identity token (`cbpi_`, delivered by the runtime) and the proof of its
 * id; the shared PLUGIN_SERVICE_TOKEN never reaches these routes.
 */
export function mountPluginIdentities(app: Hono<AppEnv>, edge: AppEdge | undefined) {
    const plugins = edge && Context.get(edge.services, LegacyPlugins);
    const workspaceSecrets = edge && Context.get(edge.services, LegacyWorkspaceSecrets);
    app.use('/api/workload/*', async function pluginIdentity(c, next) {
        const header = c.req.header('authorization') ?? '';
        if (!plugins || !workspaceSecrets || !header.startsWith(`Bearer ${PLUGIN_IDENTITY_PREFIX}`)) {
            return next();
        }
        const token = header.slice(7).trim();
        const proof = c.req.header('x-cb-plugin-proof');
        const identity = plugins.workloadIdentity(token, proof);
        if (!identity) {
            // Socio Secrets phase 4: a plugin's own identity that is no longer
            // accepted, with its valid proof, is audited as a stale identity.
            const stale = plugins.staleIdentity(token, proof);
            if (stale) {
                const names =
                    c.req.path.match(/^\/api\/workload\/secrets\/([^/]+)$/)?.[1] ?? c.req.query('names') ?? '';
                workspaceSecrets.refuseStaleIdentity(stale.pluginId, stale.version, names);
            }
            return c.json({ error: 'The plugin identity was refused.', code: 'plugins.identity_refused' }, 401);
        }
        c.header('Cache-Control', 'no-store');
        c.header('X-Content-Type-Options', 'nosniff');
        c.set('pluginService', {
            pluginId: identity.pluginId,
            identity: true,
            identityVersion: identity.version,
        });
        await next();
    });
}

/**
 * A plugin service calls back over the apps network. Its bearer is not a
 * browser's, so the host check does not apply. The proof binds the call
 * to that plugin's id: the shared token alone cannot open another plugin.
 */
export function mountPluginServiceCalls(app: Hono<AppEnv>, edge: AppEdge | undefined) {
    const plugins = edge && Context.get(edge.services, LegacyPlugins);
    app.use('/api/plugins/:id/data/*', async function pluginServiceCall(c, next) {
        if (!plugins) {
            return next();
        }
        const header = c.req.header('authorization') ?? '';
        if (!header.startsWith('Bearer ')) {
            return next();
        }
        const token = header.slice('Bearer '.length).trim();
        const id = c.req.param('id');
        const proof = c.req.header('x-cb-plugin-proof');
        if (!plugins.acceptsServiceCall(id, token, proof)) {
            return c.json({ error: 'The plugin service was refused.', code: 'plugins.service_refused' }, 401);
        }
        if (
            !['GET', 'HEAD', 'DELETE'].includes(c.req.method) &&
            !c.req.header('content-type')?.includes('application/json')
        ) {
            return c.json({ error: 'Use application/json.', code: 'http.json_required' }, 415);
        }
        // Whose call it is (CB-232): the person or socio behind the
        // request's `x-cb-obo`, else the service's own background work.
        const caller = await plugins.serviceCaller(id, c.req.header('x-cb-obo'), c.req.method);
        if (!caller.ok) {
            return c.json({ error: caller.error, code: caller.code }, caller.status);
        }
        c.set('pluginService', { pluginId: id });
        c.set('user', caller.user);
        await next();
    });
}

/** Socio routes a service plugin may call for a person, beside its own data routes. */
export const PLUGIN_PERSON_PATHS = [
    '/api/coding/claude-accounts',
    '/api/coding/claude-accounts/*',
    '/api/coding/accounts',
    '/api/coding/accounts/*',
];

/**
 * A service plugin calls a Socio route for the person a request it serves
 * was for (the factory's Claude accounts page): its own identity token
 * (`cbpi_`), the proof of its id, and the request's `x-cb-obo`, the same
 * three as its data routes (docs/PLUGINS.md, "Calling back into Socio").
 * Only a person's own plugin session opens it: no background work (no
 * `x-cb-obo`), no socio's grant, never the deprecated shared token. A call
 * without a plugin identity goes on to the session as before.
 */
export function mountPluginPersonCalls(app: Hono<AppEnv>, edge: AppEdge | undefined) {
    const plugins = edge && Context.get(edge.services, LegacyPlugins);
    for (const path of PLUGIN_PERSON_PATHS) {
        app.use(path, async function pluginPersonCall(c, next) {
            const header = c.req.header('authorization') ?? '';
            if (!plugins || !header.startsWith(`Bearer ${PLUGIN_IDENTITY_PREFIX}`)) {
                return next();
            }
            const identity = plugins.workloadIdentity(header.slice(7).trim(), c.req.header('x-cb-plugin-proof'));
            if (!identity) {
                return c.json({ error: 'The plugin identity was refused.', code: 'plugins.identity_refused' }, 401);
            }
            c.header('Cache-Control', 'no-store');
            c.header('X-Content-Type-Options', 'nosniff');
            const obo = c.req.header('x-cb-obo');
            if (!obo) {
                return c.json(
                    { error: 'A call for a person needs their x-cb-obo.', code: 'plugins.obo_required' },
                    403,
                );
            }
            if (
                !['GET', 'HEAD', 'DELETE'].includes(c.req.method) &&
                !c.req.header('content-type')?.includes('application/json')
            ) {
                return c.json({ error: 'Use application/json.', code: 'http.json_required' }, 415);
            }
            // A person-direct token (their own use of the page) is taken here.
            const caller = await plugins.serviceCaller(identity.pluginId, obo, c.req.method, { personDirect: true });
            if (!caller.ok) {
                return c.json({ error: caller.error, code: caller.code }, caller.status);
            }
            // A socio's grant is not the person themselves.
            if ('grantId' in caller && caller.grantId) {
                return c.json({ error: 'This access was revoked.', code: 'plugins.access_revoked' }, 403);
            }
            c.set('pluginService', { pluginId: identity.pluginId, identity: true, identityVersion: identity.version });
            c.set('user', caller.user);
            await next();
        });
    }
}

/** The host workspace's routes a service plugin may call as itself (`hostAccess`), beside its own. */
export const PLUGIN_HOST_PATHS = ['/api/issues', '/api/issues/*'];

/** Board calls one plugin may make in a minute, as a service key may. */
const HOST_CALLS_PER_MINUTE = 300;

/**
 * A service plugin uses the host workspace's issues board as itself
 * (`hostAccess.issues` in its installed manifest), over the apps network:
 * its own identity token (`cbpi_`, never the shared token) and the proof of
 * its id, for an installed, enabled service plugin. Never for a person: a
 * call with `x-cb-obo` is refused, and the call acts as the plugin's own
 * actor (a service account it owns, `svc_plugin_<id>`, named after it), so
 * the board shows the plugin as the author. Only the routes its level lists
 * (`plugins/host-access.ts`) pass, each then held to the issues routes' own
 * rules: `read` and `write` as a member, `triage` as an admin of the
 * board's fields, for that request only. Rate-limited per plugin; every
 * write that succeeds is a workspace audit line. A call without a plugin
 * identity goes on to the service keys and the session as before.
 */
export function mountPluginHostCalls(app: Hono<AppEnv>, edge: AppEdge | undefined) {
    const plugins = edge && Context.get(edge.services, LegacyPlugins);
    const serviceAccounts = edge && Context.get(edge.services, LegacyServiceAccounts);
    const workspace = edge && Context.get(edge.services, LegacyWorkspace);
    const limits = new RateLimits(HOST_CALLS_PER_MINUTE, 60_000);
    for (const path of PLUGIN_HOST_PATHS) {
        app.use(path, async function pluginHostCall(c, next) {
            const header = c.req.header('authorization') ?? '';
            // Once per request, whichever of the paths matched first.
            if (c.get('pluginService')) {
                return next();
            }
            if (!plugins || !serviceAccounts || !header.startsWith(`Bearer ${PLUGIN_IDENTITY_PREFIX}`)) {
                return next();
            }
            const identity = plugins.workloadIdentity(header.slice(7).trim(), c.req.header('x-cb-plugin-proof'));
            if (!identity) {
                return c.json({ error: 'The plugin identity was refused.', code: 'plugins.identity_refused' }, 401);
            }
            c.header('Cache-Control', 'no-store');
            c.header('X-Content-Type-Options', 'nosniff');
            const id = identity.pluginId;
            if (c.req.header('x-cb-obo')) {
                return c.json(
                    {
                        error: 'A plugin uses the issues board as itself, never for a person: send no x-cb-obo.',
                        code: 'plugins.host_obo_refused',
                    },
                    400,
                );
            }
            const level = plugins.hostIssuesLevel(id);
            if (!level) {
                return c.json(
                    {
                        error: 'This plugin’s manifest doesn’t ask for the issues board (hostAccess.issues).',
                        code: 'plugins.host_access_undeclared',
                    },
                    403,
                );
            }
            if (!hostIssuesAllow(level, c.req.method, c.req.path)) {
                const needed = hostIssuesLevelFor(c.req.method, c.req.path);
                return c.json(
                    needed
                        ? {
                              error: `This needs hostAccess.issues ${needed}; the plugin has ${level}.`,
                              code: 'plugins.host_access_level',
                              params: { needed, level },
                          }
                        : {
                              error: 'A plugin can’t make this call on the issues board.',
                              code: 'plugins.host_access_route',
                          },
                    403,
                );
            }
            if (!limits.take(id)) {
                c.header('Retry-After', '60');
                return c.json(
                    {
                        error: 'Too many issues board calls for this plugin. Try again in a minute.',
                        code: 'plugins.host_rate_limited',
                    },
                    429,
                );
            }
            if (
                !['GET', 'HEAD'].includes(c.req.method) &&
                !c.req.header('content-type')?.includes('application/json')
            ) {
                return c.json({ error: 'Use application/json.', code: 'http.json_required' }, 415);
            }
            // Its own actor: made at install; made here if that failed, or
            // brought back if the plugin was installed again.
            let actor = serviceAccounts.pluginActor(id);
            if (!actor || actor.disabledAt) {
                actor = serviceAccounts.ensurePluginActor(id, plugins.get(id)?.manifest.name ?? id, 'system');
            }
            c.set('pluginService', { pluginId: id, identity: true, identityVersion: identity.version });
            // A member always; an admin of the board's fields for `triage`, on this request only.
            c.set('user', { ...actor.user, role: level === 'triage' ? 'admin' : 'member' });
            await next();
            if (!['GET', 'HEAD'].includes(c.req.method) && c.res.status < 400) {
                workspace?.audit({
                    actor: actor.user.id,
                    action: c.req.method === 'POST' ? 'create' : 'update',
                    targetKind: 'plugin',
                    targetId: id,
                    detail: `${c.req.method} ${c.req.path} on the issues board as the plugin (hostAccess.issues ${level}); status ${c.res.status}`,
                });
            }
        });
    }
}

/**
 * CB-232: a service plugin's socio-access calls (action approvals,
 * continuations) are its own service's only, by the same token and
 * proof, and never a person's session: no fallback past this check.
 * Whom they are for is the request's `x-cb-obo` (plugins/routes.ts).
 */
export function mountPluginActorCalls(app: Hono<AppEnv>, edge: AppEdge | undefined) {
    const plugins = edge && Context.get(edge.services, LegacyPlugins);
    app.use('/api/plugins/:id/actor/*', async function pluginActorCall(c, next) {
        if (!plugins) {
            return next();
        }
        const header = c.req.header('authorization') ?? '';
        const token = header.startsWith('Bearer ') ? header.slice('Bearer '.length).trim() : undefined;
        const id = c.req.param('id');
        if (!plugins.acceptsServiceCall(id, token, c.req.header('x-cb-plugin-proof'))) {
            return c.json({ error: 'The plugin service was refused.', code: 'plugins.service_refused' }, 401);
        }
        if (!c.req.header('content-type')?.includes('application/json')) {
            return c.json({ error: 'Use application/json.', code: 'http.json_required' }, 415);
        }
        c.header('Cache-Control', 'no-store');
        c.header('X-Content-Type-Options', 'nosniff');
        c.set('pluginService', { pluginId: id });
        await next();
    });
}

/**
 * A service plugin's own calls into Socio that its identity alone opens:
 * its own token (`cbpi_`) and the proof of its id, never the shared
 * token or a person's session, for the plugin the path names only. No
 * fallback past this check: one place for every such route.
 */
function pluginOwnIdentity(plugins: PluginService | undefined, { json }: { json: boolean }) {
    return async function pluginOwnCall(c: HonoContext<AppEnv>, next: () => Promise<void>) {
        if (!plugins) {
            return next();
        }
        const header = c.req.header('authorization') ?? '';
        const token = header.startsWith(`Bearer ${PLUGIN_IDENTITY_PREFIX}`) ? header.slice(7).trim() : undefined;
        const identity = token ? plugins.workloadIdentity(token, c.req.header('x-cb-plugin-proof')) : undefined;
        if (!identity || identity.pluginId !== c.req.param('id')) {
            return c.json({ error: 'The plugin identity was refused.', code: 'plugins.identity_refused' }, 401);
        }
        if (json && !c.req.header('content-type')?.includes('application/json')) {
            return c.json({ error: 'Use application/json.', code: 'http.json_required' }, 415);
        }
        c.header('Cache-Control', 'no-store');
        c.header('X-Content-Type-Options', 'nosniff');
        c.set('pluginService', { pluginId: identity.pluginId, identity: true, identityVersion: identity.version });
        await next();
    };
}

/**
 * CB-458 step 5: a service plugin asks for a snapshot of its own storage
 * (`socio.backup.request`) with its own identity (`pluginOwnIdentity`).
 * The route rate-limits it (plugins/routes.ts).
 */
export function mountPluginBackupRequests(app: Hono<AppEnv>, edge: AppEdge | undefined) {
    const plugins = edge && Context.get(edge.services, LegacyPlugins);
    const guard = pluginOwnIdentity(plugins, { json: true });
    app.use('/api/plugins/:id/backup/request', async function pluginBackupRequest(c, next) {
        return guard(c, next);
    });
}

/**
 * socio-157: a service plugin reports on its own jobs
 * (`socio.jobs.report`, `POST …/jobs/<job>/report`) and retires one
 * (`DELETE …/jobs/<job>`), with its own identity (`pluginOwnIdentity`).
 * The routes check the body and rate-limit it (plugins/routes.ts).
 */
export function mountPluginJobReports(app: Hono<AppEnv>, edge: AppEdge | undefined) {
    const plugins = edge && Context.get(edge.services, LegacyPlugins);
    const reports = pluginOwnIdentity(plugins, { json: true });
    const retires = pluginOwnIdentity(plugins, { json: false });
    app.use('/api/plugins/:id/jobs/:job/report', async function pluginJobReport(c, next) {
        return reports(c, next);
    });
    app.use('/api/plugins/:id/jobs/:job', async function pluginJobRetire(c, next) {
        return retires(c, next);
    });
}

/**
 * A service plugin's notice to one person (`POST …/notify`, plugins/notices.ts),
 * with its own identity (`pluginOwnIdentity`). The route checks the body,
 * the person and the manifest's `notify` permission, and rate-limits it.
 */
export function mountPluginNotices(app: Hono<AppEnv>, edge: AppEdge | undefined) {
    const plugins = edge && Context.get(edge.services, LegacyPlugins);
    const guard = pluginOwnIdentity(plugins, { json: true });
    app.use('/api/plugins/:id/notify', async function pluginNotice(c, next) {
        return guard(c, next);
    });
}

/** Token exchanges a plugin may make in a minute. */
const DATA_TOKEN_EXCHANGES_PER_MINUTE = 30;

/**
 * A service plugin exchanges its identity (its own `cbpi_` token and the
 * proof of its id, checked by `mountPluginIdentities` on `/api/workload/*`)
 * for a short-lived data token (`cbdt_`, purpose `plugin`) that reaches the
 * datasets bound to its manifest's needs (CB-451), each with its binding's
 * access, and nothing else, at `/api/data/*`, as the plugin: no `x-cb-obo`
 * (its scheduled work, no person present), audited as the plugin. The
 * shared service token, an app's data token and a session are refused.
 * `datasets` narrows it to some of the plugin's needs by name.
 */
export function mountPluginDataTokens(app: Hono<AppEnv>, edge: AppEdge | undefined) {
    const plugins = edge && Context.get(edge.services, LegacyPlugins);
    const data = edge && Context.get(edge.services, LegacyData);
    const recent = new Map<string, number[]>();
    app.post('/api/workload/data-token', async (c) => {
        const plugin = c.get('pluginService');
        if (!plugins || !data || !plugin?.identity || plugin.identityVersion === undefined) {
            return c.json(
                { error: 'Send the plugin’s own identity token and its proof.', code: 'plugins.identity_required' },
                401,
            );
        }
        c.header('Cache-Control', 'no-store');
        c.header('X-Content-Type-Options', 'nosniff');
        const id = plugin.pluginId;
        const now = Date.now();
        const window = (recent.get(id) ?? []).filter((at) => at > now - 60_000);
        if (window.length >= DATA_TOKEN_EXCHANGES_PER_MINUTE) {
            recent.set(id, window);
            c.header('Retry-After', '60');
            return c.json(
                {
                    error: 'Too many data token exchanges for this plugin. Reuse a token until it expires.',
                    code: 'plugins.data_token_rate_limited',
                },
                429,
            );
        }
        window.push(now);
        recent.set(id, window);
        const raw = (await c.req.text().catch(() => '')).trim();
        let names: string[] | undefined;
        if (raw) {
            let parsed: unknown;
            try {
                parsed = JSON.parse(raw);
            } catch {
                return c.json(
                    {
                        error: 'Send JSON: {} or { "datasets": ["name", …] }.',
                        code: 'plugins.data_token_request_invalid',
                    },
                    400,
                );
            }
            const keys = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? Object.keys(parsed) : null;
            const wanted = (parsed as { datasets?: unknown } | null)?.datasets;
            if (
                !keys ||
                keys.some((key) => key !== 'datasets') ||
                (wanted !== undefined &&
                    (!Array.isArray(wanted) ||
                        wanted.length > 16 ||
                        wanted.some((name) => typeof name !== 'string' || !name || name.length > 63)))
            ) {
                return c.json(
                    {
                        error: 'Send JSON: {} or { "datasets": ["name", …] } (at most 16 names).',
                        code: 'plugins.data_token_datasets_invalid',
                        params: { max: 16 },
                    },
                    400,
                );
            }
            names = wanted as string[] | undefined;
        }
        if (!plugins.dataTokenLive(id, plugin.identityVersion)) {
            return c.json({ error: 'The plugin identity was refused.', code: 'plugins.identity_refused' }, 401);
        }
        try {
            const issued = await data.issuePluginToken(id, plugin.identityVersion, names);
            if (!issued.token) {
                return c.json(
                    {
                        error: issued.unbound.length
                            ? 'None of this plugin’s dataset needs is bound: an admin binds them on the plugin’s page.'
                            : 'This plugin has no datasets: its manifest declares none, or an admin deleted them (enable it again to make new ones).',
                        code: issued.unbound.length ? 'plugins.datasets_unbound' : 'plugins.no_datasets',
                        unbound: issued.unbound,
                    },
                    404,
                );
            }
            // Each bound need with its dataset's id and access (CB-451), and
            // the needs an admin left unbound, which the token doesn't cover.
            return c.json({
                token: issued.token,
                expiresAt: issued.expiresAt,
                dataUrl: '/api/data',
                datasets: issued.datasets,
                unbound: issued.unbound,
            });
        } catch (error) {
            if (error instanceof DataError) {
                // Its own code and params when it has a code, else the exchange's.
                return c.json(
                    error.code
                        ? errorBody(error.message, error.code, errorParamsOf(error))
                        : { error: error.message, code: 'plugins.data_token_refused' },
                    error.status,
                );
            }
            throw error;
        }
    });
}

/** Plugins' steps, as index.ts orders them: their feeds, identities, data tokens, service calls (their own data, a person's routes and the host's board) and actor calls. */
export const pluginsRoutes = {
    feeds: mountPluginFeeds,
    identities: mountPluginIdentities,
    dataTokens: mountPluginDataTokens,
    serviceCalls: (app: Hono<AppEnv>, edge: AppEdge | undefined) => {
        mountPluginServiceCalls(app, edge);
        mountPluginPersonCalls(app, edge);
        mountPluginHostCalls(app, edge);
    },
    actorCalls: (app: Hono<AppEnv>, edge: AppEdge | undefined) => {
        mountPluginActorCalls(app, edge);
        // CB-458: beside the actor calls, before the session, as theirs is.
        mountPluginBackupRequests(app, edge);
        // socio-157: its reports on its own jobs, the same way.
        mountPluginJobReports(app, edge);
        mountPluginNotices(app, edge);
    },
};
