import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';

import { DATA_TOKEN_PREFIX } from '@socio/foundation/actors/redact';
import type { AgentActor } from '@socio/foundation/agents/actor';
import { MCP_PATH, mcpResource, protectedResourceMetadataUrl } from '@socio/foundation/agents/oauth';
import { allowedHost } from '@socio/foundation/http/allowed-host';
import type { AppEnv } from '@socio/foundation/http/app-env';
import { RateLimits } from '@socio/foundation/http/rate-limits';
import { isGrantableScope, scopeFlagOn } from '@socio/shared/agents/scopes';
import { METRIC_TOOL_NAMES, metricToolsOn } from '@socio/shared/metrics/agent-tools';

import type { FlagsShape } from '../flags/contract.js';
import type { BoardShape } from '../issues/contract.js';
import type { PluginsShape } from '../plugins/contract.js';
import { SERVICE_KEY_PREFIX, type ServiceAccountsShape } from '../service-accounts/contract.js';

import { agentByline } from './actor.js';
import type { AgentsWorkspace } from './board.js';
import type {
    AgentDataReads,
    AgentDataWrites,
    AgentDocsCatalog,
    AgentMetricReads,
    AgentMetricWrites,
    AgentTokenResolver,
} from './contract.js';
import { AGENT_TOOL_SCOPES, agentMcpServer, toolScopes, type AgentToolName } from './mcp-tools.js';

// One definition of the endpoint and its resource URL, shared with the
// authorization side that binds tokens to it (oauth.ts).

/** Per grant, like a service account's key. */
const GRANT_REQUESTS_PER_MINUTE = 300;
/** Room for one attachment at the 5 MB limit, as base64, in a call. */
const BODY_LIMIT = 8_000_000;

/**
 * The origin the resource is named on: the app's origin with this
 * request's hostname (behind the proxy the request itself is plain http),
 * else the request's own.
 */
function resourceOrigin(url: string, origins?: string[]) {
    const { hostname, origin } = new URL(url);
    return (
        origins?.find((one) => {
            try {
                return new URL(one).hostname === hostname;
            } catch {
                return false;
            }
        }) ?? origin
    );
}

/**
 * The scopes the JSON-RPC message (or batch) lacks: tools/call names one.
 * A plugin tool is allowed by any one of its scopes (its plugin's own, or
 * the legacy `plugins:read|write` for the planner); when none is granted the plugin's own is the
 * one asked for. `builtIn` are the tools there are for the person: any other
 * name, one behind a flag that is off for them included, is an unknown tool's.
 */
function scopesMissing(
    body: unknown,
    pluginTools: ReadonlyMap<string, readonly string[]>,
    granted: readonly string[],
    builtIn: ReadonlySet<string>,
): string[] {
    const needed = new Set<string>();
    for (const message of Array.isArray(body) ? body : [body]) {
        if (!message || typeof message !== 'object' || (message as { method?: unknown }).method !== 'tools/call') {
            continue;
        }
        const name = (message as { params?: { name?: unknown } }).params?.name;
        if (typeof name !== 'string') {
            continue;
        }
        if (builtIn.has(name)) {
            toolScopes(name as AgentToolName)
                .filter((scope) => !granted.includes(scope))
                .forEach((scope) => needed.add(scope));
        } else {
            const plugin = pluginTools.get(name);
            if (plugin?.length && !plugin.some((scope) => granted.includes(scope))) {
                needed.add(plugin[0]!);
            }
        }
    }
    return [...needed];
}

/**
 * What the MCP endpoint reads, each typed by its owner's contract. The
 * workspace is read once, when the routes are made; every other member at
 * each request (`agentTokens` and `docs` are set after the routes are
 * mounted). `composition/http/agents.ts` builds it from the graph's tags and ports.
 */
export interface AgentMcpSources {
    readonly workspace: AgentsWorkspace;
    readonly board: BoardShape;
    readonly plugins: Pick<PluginsShape, 'toolScopes' | 'contributeMcp'>;
    readonly serviceAccounts: Pick<ServiceAccountsShape, 'isService'>;
    /** The authorization side's resolver; the endpoint answers 503 without it. */
    readonly agentTokens?: AgentTokenResolver;
    readonly docs?: AgentDocsCatalog;
    /** Whether a flag is on for a person: a scope behind one is usable only then (`AGENT_SCOPE_FLAGS`). */
    readonly flags?: Pick<FlagsShape, 'enabled'>;
    /** The read-only data tools' work (`data:read`); those tools are absent without it. */
    readonly data?: AgentDataReads;
    /** The writing data tools' work (`dashboards:write`) and `list_views`; those tools are absent without it. */
    readonly writes?: AgentDataWrites;
    /** The metric tools' work (`data:read`, and `dashboards:write` to define one), used only while their flags are on for the person. */
    readonly metrics?: AgentMetricReads & AgentMetricWrites;
}

/**
 * `/mcp` (CB-90): the MCP resource server, Streamable HTTP in stateless
 * mode (a server per request, JSON answers). A bearer token from the
 * authorization side (`platform.agentTokens`) names the agent and its
 * person; tools act as that person, within the grant's scopes. Not under
 * /api, so neither service keys (`cbk_`) nor data tokens reach it, nor
 * does a session cookie: the host check applies, and a browser's Origin
 * must be the app's. Rate limited per grant.
 */
export function mcpRoutes(platform: AgentMcpSources, origins?: string[]) {
    const app = new Hono<AppEnv>();
    const limits = new RateLimits(GRANT_REQUESTS_PER_MINUTE, 60_000);
    const { workspace } = platform;

    /** The live person behind a grant: signed in before, not deactivated, never a service account. */
    const personOf = (actor: AgentActor) => {
        const person = workspace.users().find((user) => user.id === actor.userId);
        if (!person || workspace.isDeactivated(person.id) || platform.serviceAccounts.isService(person.id)) {
            return undefined;
        }
        return person;
    };

    app.all(
        MCP_PATH,
        bodyLimit({
            maxSize: BODY_LIMIT,
            onError: (c) =>
                c.json(
                    {
                        error: 'Request is too large: at most 8 MB, about 6 MB of attachments. Send large files in separate comments.',
                        code: 'agents.request_too_large',
                    },
                    413,
                ),
        }),
        async (c: Context<AppEnv>) => {
            c.header('Cache-Control', 'no-store');
            c.header('X-Content-Type-Options', 'nosniff');
            if (!allowedHost(c.req.url, origins)) {
                return c.json({ error: 'Unrecognized host.', code: 'http.unknown_host' }, 403);
            }
            const requestOrigin = c.req.header('origin');
            if (requestOrigin && !(origins ?? [new URL(c.req.url).origin]).includes(requestOrigin)) {
                return c.json({ error: 'Cross-origin requests are not allowed.', code: 'http.cross_origin' }, 403);
            }
            // The seam the authorization side fills (OAuth 2.1 + CIMD grants).
            const resolve = platform.agentTokens;
            if (!resolve) {
                return c.json({ error: 'Connected agents are not set up.', code: 'agents.not_set_up' }, 503);
            }
            const origin = resourceOrigin(c.req.url, origins);
            const challenge = (params: string[] = []) =>
                c.header(
                    'WWW-Authenticate',
                    `Bearer ${[...params, `resource_metadata="${protectedResourceMetadataUrl(origin)}"`].join(', ')}`,
                );
            const token = /^Bearer\s+(\S+)\s*$/i.exec(c.req.header('authorization') ?? '')?.[1];
            if (!token) {
                challenge();
                return c.json({ error: 'Connect this agent to continue.', code: 'sign_in' }, 401);
            }
            // Service keys and data tokens are for /api only, never resolved here.
            const actor =
                token.startsWith(SERVICE_KEY_PREFIX) || token.startsWith(DATA_TOKEN_PREFIX)
                    ? null
                    : await resolve(token, mcpResource(origin));
            const person = actor ? personOf(actor) : undefined;
            if (!actor || !person) {
                challenge(['error="invalid_token"', 'error_description="The token is invalid, expired or revoked."']);
                return c.json(
                    {
                        error: 'The token is invalid, expired or revoked.',
                        code: 'bad_token',
                    },
                    401,
                );
            }
            if (!limits.take(actor.grantId)) {
                c.header('Retry-After', '60');
                return c.json(
                    {
                        error: 'Too many requests for this connection. Try again in a minute.',
                        code: 'agents.rate_limited',
                    },
                    429,
                );
            }
            // Stateless: no session stream to open or end.
            if (c.req.method !== 'POST') {
                c.header('Allow', 'POST');
                return c.json({ error: 'Use POST.', code: 'agents.method_not_allowed' }, 405);
            }
            if (!c.req.header('content-type')?.includes('application/json')) {
                return c.json({ error: 'Use application/json.', code: 'http.json_required' }, 415);
            }
            const body: unknown = await c.req.json().catch(() => undefined);
            if (body === undefined) {
                return c.json(
                    {
                        jsonrpc: '2.0',
                        error: { code: -32700, message: 'Parse error' },
                        id: null,
                    },
                    400,
                );
            }
            // A scope behind a flag that is off for the person (or with no flags to ask) is not usable now.
            const scopes = actor.scopes.filter(
                (scope) =>
                    isGrantableScope(scope) && scopeFlagOn(scope, (flag) => !!platform.flags?.enabled(flag, person.id)),
            );
            const metrics = metricToolsOn((flag) => !!platform.flags?.enabled(flag, person.id))
                ? platform.metrics
                : undefined;
            const builtIn = new Set(Object.keys(AGENT_TOOL_SCOPES));
            if (!metrics) {
                METRIC_TOOL_NAMES.forEach((name) => builtIn.delete(name));
            }
            const missing = scopesMissing(body, platform.plugins.toolScopes(), scopes, builtIn);
            if (missing.length) {
                challenge([
                    'error="insufficient_scope"',
                    `scope="${missing.join(' ')}"`,
                    `error_description="This connection was not granted ${missing.join(', ')}."`,
                ]);
                return c.json(
                    {
                        error: `This connection was not granted ${missing.join(', ')}.`,
                        code: 'insufficient_scope',
                    },
                    403,
                );
            }
            const server = agentMcpServer({
                workspace,
                board: platform.board,
                actor: { ...actor, scopes },
                person,
                origin,
                docs: platform.docs,
                has: (flag) => !!platform.flags?.enabled(flag, person.id),
                ...(platform.data ? { data: platform.data } : {}),
                ...(platform.writes ? { writes: platform.writes } : {}),
                ...(metrics ? { metrics } : {}),
                viewsOn: !!platform.flags?.enabled('dataset-views', person.id),
                compactDocs: !!platform.flags?.enabled('agent-docs-compact', person.id),
                contribute: (mcp) =>
                    platform.plugins.contributeMcp(
                        mcp,
                        {
                            person,
                            origin,
                            scopes,
                            via: agentByline(actor, person.name),
                        },
                        builtIn,
                    ),
            });
            const transport = new WebStandardStreamableHTTPServerTransport({
                sessionIdGenerator: undefined,
                enableJsonResponse: true,
            });
            await server.connect(transport);
            try {
                return await transport.handleRequest(c.req.raw, {
                    parsedBody: body,
                    authInfo: {
                        token,
                        clientId: actor.clientId,
                        scopes: [...scopes],
                        resource: new URL(mcpResource(origin)),
                    },
                });
            } finally {
                await server.close();
            }
        },
    );
    return app;
}
