import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';

import { redactAppLog } from '@socio/foundation/apps/log-redact';
import { DataError } from '@socio/foundation/dataspace/data-error';
import type { AppEnv } from '@socio/foundation/http/app-env';
import { errorBody, errorParamsOf } from '@socio/foundation/http/error-body';
import { requireAdmin } from '@socio/foundation/http/guards';
import type { PluginBindingChoices } from '@socio/shared/plugins/bindings';
import { pluginBackupStatuses, pluginStorageWarnings } from '@socio/shared/plugins/plugin-backup';
import {
    PLUGIN_JOB_CODE,
    PLUGIN_JOB_EVERY_MAX_SECONDS,
    PLUGIN_JOB_EVERY_MIN_SECONDS,
    PLUGIN_JOB_ID,
} from '@socio/shared/plugins/plugin-jobs';
import { PLUGIN_NOTICE_BODY_MAX_BYTES } from '@socio/shared/plugins/plugin-notices';
import { PLUGIN_PAGE_VIEW_CODES } from '@socio/shared/plugins/plugin-pages';
import { PluginSpecError } from '@socio/shared/plugins/plugin-service';
import {
    PLUGIN_UPDATE_ACK_MAX,
    type PluginHistoryEntry,
    type PluginRollbackAck,
    type PluginUpdateAck,
} from '@socio/shared/plugins/plugin-update';
import { pluginAudience, pluginMode } from '@socio/shared/plugins/plugins';

import type { ActorActionsShape, ActorCall } from '../actors/contract.js';
import type { AuditShape } from '../workspace/contract.js';

import { approvalState, autoUpdateNotice, updateAuditDetail } from './approved-updates.js';
import { PluginCatalogError, type CatalogStateView } from './catalogs.js';
import type { InstalledPlugin } from './contract.js';
import { identityRotationAudit } from './identity.js';
import { maskJobReason, type PluginJobOutcome } from './jobs.js';
import { rollbackAuditDetail, rolledBackNotice } from './rollbacks.js';
import { PluginError, type PluginService } from './service.js';

/**
 * What the plugin routes are given besides the service: the socio-access
 * calls they share with apps, actors' `ActorActions` (the continuation
 * over socio access's own app view), which the module reads from its
 * services.
 */
export type PluginRoutesActions = Pick<ActorActionsShape, 'accessContinuationCall' | 'approvalCall' | 'consumeCall'>;

/**
 * `/api/plugins`. Installing and managing plugins is for admins. Opening
 * one (`launch`) and its data routes are for the people its install's
 * audience names (CB-254), and for the plugin's own service; its
 * socio-access calls (`actor`) for its own service only (CB-232).
 */
/**
 * An update's acknowledgment (CB-531), when shaped right: the review's two
 * revisions and the keys of the additions it listed. Anything else is none.
 */
function updateAck(value: unknown): PluginUpdateAck | undefined {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        return undefined;
    }
    const { from, to, additions } = value as Record<string, unknown>;
    if (
        typeof from !== 'string' ||
        typeof to !== 'string' ||
        !Array.isArray(additions) ||
        additions.length > PLUGIN_UPDATE_ACK_MAX ||
        !additions.every((item) => typeof item === 'string')
    ) {
        return undefined;
    }
    return { from, to, additions: additions as string[] };
}

/** socio-173: `POST /plugins/:id/rollback`'s `acknowledged`, or undefined when it isn't one. */
function rollbackAck(value: unknown): PluginRollbackAck | undefined {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        return undefined;
    }
    const { from, to, keys } = value as Record<string, unknown>;
    if (
        typeof from !== 'string' ||
        typeof to !== 'string' ||
        !Array.isArray(keys) ||
        keys.length > PLUGIN_UPDATE_ACK_MAX ||
        !keys.every((item) => typeof item === 'string')
    ) {
        return undefined;
    }
    return { from, to, keys: keys as string[] };
}

/**
 * socio-173: a service plugin's **Roll back** (the version and its review,
 * or why it isn't offered) and its last adopted manifests, by name.
 */
function rollbackOf(plugins: PluginService, row: Pick<InstalledPlugin, 'id' | 'mode' | 'installedAt'>) {
    const plan = row.mode === 'service' ? plugins.rollbackPlan(row.id) : undefined;
    if (!plan) {
        return {};
    }
    const history: PluginHistoryEntry[] = plugins.history.recent(row.id, row.installedAt ?? 0).map((entry) => ({
        version: entry.version,
        how: entry.how,
        by: entry.actor.startsWith('system') ? '' : plugins.personName(entry.actor),
        at: entry.adoptedAt,
    }));
    return {
        rollback:
            'unavailable' in plan
                ? { unavailable: plan.unavailable }
                : { version: plan.review.version, review: plan.review },
        history,
    };
}

/**
 * An installed plugin's backup status (CB-458), for a plugin that keeps
 * state on its own volumes: what its snapshots say once the backups are
 * wired, else its manifest's.
 */
function backupOf(row: InstalledPlugin, plugins: Pick<PluginService, 'backups'>) {
    const [manifest] = pluginBackupStatuses([row]);
    if (!manifest) {
        return {};
    }
    const status = plugins.backups?.status(row.id) ?? manifest;
    const { id: _id, name: _name, ...backup } = status;
    return { backup };
}

/** A plugin's own reason for a snapshot (`socio.backup.request`): 1 to 200 characters, no control characters. */
function requestReason(value: unknown) {
    if (typeof value !== 'string') {
        return undefined;
    }
    // oxlint-disable-next-line no-control-regex -- control characters are what it strips
    const reason = value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
    return reason && reason.length <= 200 ? reason : undefined;
}

/** The largest job report body, in bytes (socio-157). */
const JOB_REPORT_MAX_BYTES = 2048;

/** A job report's body (socio-157): a JSON object, else null. Its size is held to 2 KB before it is read. */
function jobReportBody(raw: string): { ok?: unknown; code?: unknown; reason?: unknown; everySeconds?: unknown } | null {
    try {
        const value: unknown = JSON.parse(raw);
        return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
    } catch {
        return null;
    }
}

/** The sensitive scopes a request says the admin reviewed (`acknowledged`), strings only. */
function acknowledgedScopes(value: unknown): string[] {
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string').slice(0, 8) : [];
}

const BINDINGS_SHAPE =
    'bindings: an object of need names, each "new", { "datasetId": "…" }, or null (a read need left unbound).';

/** An install's or a rebind's choices (CB-451), or null when they aren't shaped right. */
function parseBindingChoices(value: unknown): PluginBindingChoices | null {
    if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length > 32) {
        return null;
    }
    const out: PluginBindingChoices = {};
    for (const [need, choice] of Object.entries(value)) {
        if (choice === null || choice === 'new') {
            out[need] = choice;
        } else if (
            choice &&
            typeof choice === 'object' &&
            Object.keys(choice).length === 1 &&
            typeof (choice as { datasetId?: unknown }).datasetId === 'string' &&
            (choice as { datasetId: string }).datasetId.length <= 100
        ) {
            out[need] = { datasetId: (choice as { datasetId: string }).datasetId };
        } else {
            return null;
        }
    }
    return out;
}

/** An offer's catalog (socio-7), when the service knows it. */
function sourceOf(plugins: Pick<PluginService, 'catalogSource'>, id: string) {
    const source = plugins.catalogSource?.(id);
    return source ? { source: { catalogId: source.catalogId, kind: source.kind, label: source.label } } : {};
}

/** One catalog as the API answers it: its state (`CatalogStateView`), as is. */
const catalogView = (item: CatalogStateView) => item;

/** A catalog's address for the audit: its host and path, without its query string. */
function auditAddress(value: unknown) {
    try {
        const url = new URL(String(value));
        return `${url.host}${url.pathname}`;
    } catch {
        return 'catalog';
    }
}

/** socio-62: a service plugin's Install updates automatically, for its page: on (who, when) or off. */
function autoUpdateOf(plugins: PluginService, row: Pick<InstalledPlugin, 'id' | 'mode'>) {
    if (row.mode !== 'service') {
        return {};
    }
    const policy = plugins.autoUpdatePolicy(row.id);
    // socio-173: turned off by the 7-day guard, with when and why.
    const stop = policy ? undefined : plugins.autoUpdateStop(row.id);
    return {
        autoUpdate: policy
            ? { enabled: true, setBy: plugins.personName(policy.setBy), setAt: policy.setAt }
            : { enabled: false, ...(stop ? { stoppedAt: stop.stoppedAt } : {}) },
    };
}

export function pluginRoutes(
    plugins: PluginService,
    actions: PluginRoutesActions,
    audit?: Pick<AuditShape, 'audit'> & Partial<Pick<AuditShape, 'auditOf'>>,
) {
    const app = new Hono<AppEnv>();
    // Everything but launch, data and actor is the admin's.
    app.use('/plugins', requireAdmin);
    app.use('/plugins/*', async (c, next) => {
        const rest = c.req.path.split('/').slice(4);
        if (rest[0] === 'launch' || rest[0] === 'data' || rest[0] === 'actor' || rest[0] === 'page-view') {
            return next();
        }
        // A plugin's own backup request (CB-458): its identity and proof, checked at the edge and below.
        if (rest[0] === 'backup' && rest[1] === 'request' && rest.length === 2) {
            return next();
        }
        // Its own notices to one person, the same way.
        if (rest[0] === 'notify' && rest.length === 1 && c.req.method === 'POST') {
            return next();
        }
        // Its own job reports and retirements (socio-157), the same way.
        if (
            rest[0] === 'jobs' &&
            ((rest.length === 3 && rest[2] === 'report' && c.req.method === 'POST') ||
                (rest.length === 2 && c.req.method === 'DELETE'))
        ) {
            return next();
        }
        return requireAdmin(c, next);
    });

    // ---- socio access: calls from the plugin's service (CB-232) -----------
    // A service plugin's consequential actions take the same consume-once
    // approvals as an app's, and its queued work the same continuations,
    // for audience `plugin:<id>`. The caller is the plugin's own service,
    // by the service token and the proof of its id (app.ts, the same check
    // as its data routes); the request's `x-cb-obo` must open for this
    // plugin; the grant comes from it, never from the body.
    const pluginCaller = (c: Context<AppEnv>): { status: 401 | 403; call?: undefined } | { call: ActorCall } => {
        const id = c.req.param('id') ?? '';
        if (c.get('pluginService')?.pluginId !== id) {
            return { status: 401 };
        }
        const access = plugins.actors;
        // Nothing on behalf of anyone while an older runtime is live.
        if (!access || !access.actors.issuable()) {
            return { status: 403 };
        }
        const audience = pluginAudience(id);
        const obo = access.actors.credentials.openObo(c.req.header('x-cb-obo'), audience);
        if (!obo) {
            return { status: 403 };
        }
        return {
            call: {
                audience,
                obo,
                personSession: async (hash) => !!(await plugins.sessionByHash(id, hash)),
                mintPersonObo: (sessionHash, requestId, ttlMs) => access.mintObo(id, { sessionHash }, requestId, ttlMs),
            },
        };
    };
    const actorRefused = (c: Context<AppEnv>, status: 401 | 403) =>
        status === 401
            ? c.json({ error: 'The plugin service was refused.', code: 'plugins.service_refused' }, 401)
            : c.json(
                  {
                      error: 'Send the plugin’s service token, its proof and the request’s x-cb-obo.',
                      code: 'plugins.service_proof_missing',
                  },
                  403,
              );
    app.post('/plugins/:id/actor/continuations', async (c) => {
        const found = pluginCaller(c);
        if (!found.call) {
            return actorRefused(c, found.status);
        }
        return actions.accessContinuationCall(c, found.call);
    });
    app.post('/plugins/:id/actor/approvals', async (c) => {
        const found = pluginCaller(c);
        if (!found.call) {
            return actorRefused(c, found.status);
        }
        return actions.approvalCall(c, found.call);
    });
    app.post('/plugins/:id/actor/approvals/:approval/consume', async (c) => {
        const found = pluginCaller(c);
        if (!found.call) {
            return actorRefused(c, found.status);
        }
        return actions.consumeCall(c, found.call, c.req.param('approval'));
    });
    app.all('/plugins/:id/actor/*', (c) => c.json({ error: 'Not found.', code: 'api.not_found' }, 404));
    const fail = (error: unknown) => {
        // `code` and `params` ride beside `error` (docs/I18N.md "Error codes").
        if (error instanceof PluginError) {
            return {
                ...errorBody(error.message, error.code ?? 'plugins.request_refused', errorParamsOf(error)),
                status: error.status,
                ...error.detail,
            };
        }
        // A catalog request refused (socio-7): its own status, code and params.
        if (error instanceof PluginCatalogError) {
            return { ...errorBody(error.message, error.code, error.params), status: error.status };
        }
        // The data space's refusals of a binding (CB-451), with their own
        // status, code and params; one without a code, as a binding refused.
        if (error instanceof DataError) {
            return {
                ...errorBody(error.message, error.code ?? 'plugins.binding_refused', errorParamsOf(error)),
                status: error.status,
            };
        }
        // The service spec's checks (`checkServiceSpec`): a sentence for the
        // plugin's developer, so a generic code.
        if (error instanceof PluginSpecError) {
            return { error: error.message, code: 'plugins.service_spec_invalid', status: 400 as const };
        }
        // The apps runtime's errors (apps/runtime-client.ts) carry a status:
        // a refusal (4xx, such as the socket proxy's) says why as a 409, an
        // unavailable runtime as a 503. Both messages are the runtime's own
        // short sentences. Anything else, a runtime 500 included (status
        // 502), stays in the server log.
        const status = error instanceof Error ? (error as { status?: unknown }).status : undefined;
        if (error instanceof Error && typeof status === 'number' && status >= 400 && status < 500) {
            return {
                error: redactAppLog(error.message).slice(0, 300),
                code: 'plugins.runtime_refused',
                status: 409 as const,
            };
        }
        if (error instanceof Error && status === 503) {
            return {
                error: redactAppLog(error.message).slice(0, 300),
                code: 'plugins.runtime_unavailable',
                status: 503 as const,
            };
        }
        console.error(
            'Plugin request failed:',
            error instanceof Error ? redactAppLog(error.message).slice(0, 300) : 'unknown',
        );
        return {
            error: 'The plugin could not be updated. The server log has the details.',
            code: 'plugins.update_failed',
            status: 502 as const,
        };
    };
    const run = async (work: () => Promise<unknown>): Promise<{ body: unknown; status: number }> => {
        try {
            return { body: (await work()) ?? { ok: true }, status: 200 };
        } catch (error) {
            const { status, ...body } = fail(error);
            return { body, status };
        }
    };

    app.get('/plugins', async (c) => {
        const installed = plugins.list();
        const known = new Set(installed.map((row) => row.id));
        const catalog = await Promise.all(
            plugins.catalogEntries().map(async (manifest) => ({
                id: manifest.id,
                name: manifest.name,
                version: manifest.version,
                author: manifest.author,
                description: manifest.description,
                display: manifest.display,
                mode: pluginMode(manifest),
                audience: manifest.audience ?? 'admins',
                permissions: manifest.permissions,
                // A sensitive scope, shown beside the permissions.
                openAnyHttps: manifest.bridge?.openAnyHttps === true,
                // What it may use of this workspace as itself, shown for the admin's consent.
                ...(manifest.hostAccess ? { hostAccess: manifest.hostAccess } : {}),
                icon: manifest.icon ?? '',
                installed: known.has(manifest.id),
                // socio-7: the catalog it comes from, for its label (built in, a file, a host).
                ...sourceOf(plugins, manifest.id),
                // CB-458: state on the plugin's own volumes, shown before install.
                ...(pluginMode(manifest) === 'service' && pluginStorageWarnings(manifest.service).length
                    ? { storageWarnings: pluginStorageWarnings(manifest.service) }
                    : {}),
            })),
        );
        const rows = await Promise.all(
            installed.map(async (row) => {
                // A runtime that didn't answer is a problem to show, not a service still starting (CB-422).
                let unanswered = false;
                const status = await plugins.status(row.id).catch(() => {
                    unanswered = true;
                    return undefined;
                });
                const review = plugins.updateReview(row.id);
                // socio-146: an update the site file approves, installed at the next check or held for a tap.
                const approval = review && approvalState(plugins, row.id, audit);
                const update = review && (approval ? { ...review, approval } : review);
                return {
                    id: row.id,
                    name: row.manifest.name,
                    description: row.manifest.description,
                    author: row.manifest.author,
                    version: row.version,
                    permissions: row.permissions,
                    openAnyHttps: row.manifest.bridge?.openAnyHttps === true,
                    ...(row.manifest.hostAccess ? { hostAccess: row.manifest.hostAccess } : {}),
                    icon: row.manifest.icon ?? '',
                    enabled: row.enabled,
                    display: row.display,
                    mode: row.mode,
                    audience: row.audience,
                    replicas: row.replicas,
                    running: status?.running ?? 0,
                    state: status?.state ?? (!row.enabled ? 'stopped' : unanswered ? 'failed' : 'starting'),
                    origin: row.mode === 'bundled' ? '' : (plugins.origin(row.id) ?? ''),
                    config: row.config,
                    configFields: row.manifest.config ?? {},
                    // What each `defaultFrom` setting is with nothing saved: the
                    // form shows it, so the field doesn't look empty.
                    configDerived: plugins.derivedConfig(row),
                    // The hosts its service may reach, a url setting's included (CB-441).
                    ...(row.mode === 'service' ? { egress: plugins.egress(row) } : {}),
                    // Whether its own volumes are backed up (CB-458); only plugins with state.
                    ...backupOf(row, plugins),
                    // socio-62: Install updates automatically, and who turned it on when.
                    ...autoUpdateOf(plugins, row),
                    // The catalog's newer manifest **Update** adopts (CB-370), and
                    // what it adds for the admin to review and acknowledge (CB-531).
                    ...(update ? { update } : {}),
                    // socio-173: Roll back, and what it ran before.
                    ...rollbackOf(plugins, row),
                };
            }),
        );
        // File catalog entries this build skipped at boot: one a newer Socio
        // wrote, or one that doesn't parse here. The others are offered.
        const problems = plugins.catalogProblems().map((problem) => ({
            catalog: problem.catalog,
            entry: problem.entry,
            ...(problem.id ? { id: problem.id } : {}),
            kind: problem.kind,
            ...(problem.minSocio ? { minSocio: problem.minSocio } : {}),
            reason: problem.reason,
            ...(problem.setting ? { setting: problem.setting } : {}),
        }));
        return c.json({ catalog, installed: rows, ...(problems.length ? { catalogProblems: problems } : {}) });
    });

    // ---- catalogs (socio-7): pinned PLUGIN_CATALOGS, then admins' ------
    // Registered before the per-plugin routes. Every change is audited by
    // the catalog's host and path, never its query string or a token.
    // `adding` says whether admins may add catalogs here, so the page shows
    // the closed state instead of a form that can only be refused.
    const catalogsBody = () => ({
        catalogs: plugins.catalogs.list().map(catalogView),
        adding: plugins.catalogs.adding(),
    });
    app.get('/plugins/catalogs', (c) => c.json(catalogsBody()));
    app.post('/plugins/catalogs', async (c) => {
        const body = (await c.req.json().catch(() => null)) as {
            url?: unknown;
            secretName?: unknown;
            token?: unknown;
            secretDescription?: unknown;
        } | null;
        const by = c.get('user').id;
        const result = await run(async () => {
            const added = await plugins.catalogs.add(
                {
                    url: body?.url,
                    secretName: body?.secretName,
                    token: body?.token,
                    secretDescription: body?.secretDescription,
                },
                by,
            );
            audit?.audit({
                actor: by,
                action: 'create',
                targetKind: 'plugin_catalog',
                targetId: added.id,
                detail: `catalog ${auditAddress(body?.url)}; ${added.secretName ? `token from the Socio Secret ${added.secretName}${body?.token ? ', saved with it' : ''}` : 'no token'}; at position ${added.position}`,
            });
            return { catalog: catalogView(added), ...catalogsBody() };
        });
        return c.json(result.body, result.status as 200);
    });
    app.put('/plugins/catalogs/order', async (c) => {
        const body = (await c.req.json().catch(() => null)) as { ids?: unknown } | null;
        const by = c.get('user').id;
        const result = await run(async () => {
            const list = await plugins.catalogs.reorder(body?.ids);
            audit?.audit({
                actor: by,
                action: 'move',
                targetKind: 'plugin_catalog',
                targetId: 'order',
                detail: `admin catalogs now ${list
                    .filter((item) => !item.pinned)
                    .map((item) => `${item.id} (${item.label})`)
                    .join(', ')}`,
            });
            return { catalogs: list.map(catalogView), adding: plugins.catalogs.adding() };
        });
        return c.json(result.body, result.status as 200);
    });
    app.post('/plugins/catalogs/refresh', async (c) => {
        const result = await run(async () => {
            await plugins.refreshCatalogs();
            return catalogsBody();
        });
        return c.json(result.body, result.status as 200);
    });
    app.delete('/plugins/catalogs/:catalog', async (c) => {
        const by = c.get('user').id;
        const result = await run(async () => {
            const removed = await plugins.catalogs.remove(c.req.param('catalog'));
            audit?.audit({
                actor: by,
                action: 'delete',
                targetKind: 'plugin_catalog',
                targetId: removed.id,
                detail: `catalog ${auditAddress(removed.url)}; installed plugins stay installed`,
            });
            return catalogsBody();
        });
        return c.json(result.body, result.status as 200);
    });

    app.post('/plugins/:id/install', async (c) => {
        const body = (await c.req.json().catch(() => ({}))) as {
            config?: Record<string, string>;
            bindings?: unknown;
            acknowledged?: unknown;
        };
        const bindings = body.bindings === undefined ? undefined : parseBindingChoices(body.bindings);
        if (bindings === null) {
            return c.json({ error: BINDINGS_SHAPE, code: 'plugins.bindings_invalid' }, 400);
        }
        const result = await run(() =>
            plugins.install(c.req.param('id'), body.config ?? {}, {
                ...(bindings ? { bindings } : {}),
                acknowledged: acknowledgedScopes(body.acknowledged),
                by: c.get('user').id,
            }),
        );
        return c.json(result.body, result.status as 200);
    });

    // CB-451: a plugin's dataset needs, their bindings and what each could
    // bind to (installed, or the catalog's manifest before install).
    app.get('/plugins/:id/bindings', async (c) => {
        const result = await run(async () => plugins.bindingPlan(c.req.param('id')));
        return c.json(result.body, result.status as 200);
    });

    // CB-451: rebind one need (`new`, `{ datasetId }`) or unbind a read need (`null`).
    app.put('/plugins/:id/bindings/:need', async (c) => {
        const body = (await c.req.json().catch(() => null)) as { choice?: unknown } | null;
        const choices = body && 'choice' in body ? parseBindingChoices({ need: body.choice }) : null;
        if (!choices) {
            return c.json(
                { error: 'Send { "choice": "new" | { "datasetId": "…" } | null }.', code: 'plugins.choice_invalid' },
                400,
            );
        }
        const result = await run(async () =>
            plugins.bindNeed(c.req.param('id'), c.req.param('need'), choices.need!, c.get('user').id),
        );
        return c.json(result.body, result.status as 200);
    });

    app.post('/plugins/:id/enable', async (c) => {
        const result = await run(() => plugins.setEnabled(c.req.param('id'), true, c.get('user').id));
        return c.json(result.body, result.status as 200);
    });

    app.post('/plugins/:id/disable', async (c) => {
        const result = await run(() => plugins.setEnabled(c.req.param('id'), false, c.get('user').id));
        return c.json(result.body, result.status as 200);
    });

    // No route sets a plugin's replicas (CB-396): the count is the
    // operator's, from the manifest's `service.replicas` at install.
    // `PluginService.scale` stays for provisioning.

    app.put('/plugins/:id/config', async (c) => {
        const body = (await c.req.json().catch(() => null)) as {
            config?: Record<string, string>;
        } | null;
        // Stored now; a service plugin's service gets them once the saves
        // settle (CB-398 follow-up), or at `/apply`.
        const result = await run(() => plugins.configure(c.req.param('id'), body?.config ?? {}, { apply: 'later' }));
        return c.json(result.body, result.status as 200);
    });

    // The settings page leaving, or **Apply now**: the service gets its stored settings now.
    app.post('/plugins/:id/apply', async (c) => {
        const result = await run(async () => {
            await plugins.applySettings(c.req.param('id'));
            return { ok: true, applied: true };
        });
        return c.json(result.body, result.status as 200);
    });

    app.put('/plugins/:id/audience', async (c) => {
        const body = (await c.req.json().catch(() => null)) as {
            audience?: unknown;
        } | null;
        const result = await run(() =>
            plugins.setAudience(c.req.param('id'), body?.audience as 'admins' | 'members', c.get('user').id),
        );
        return c.json(result.body, result.status as 200);
    });

    // socio-62: Install updates automatically, on or off. Any admin may set
    // it; each change is in the workspace audit, and every admin is told.
    app.put('/plugins/:id/auto-update', async (c) => {
        const id = c.req.param('id');
        const user = c.get('user');
        const body = (await c.req.json().catch(() => null)) as { enabled?: unknown } | null;
        if (typeof body?.enabled !== 'boolean') {
            return c.json({ error: 'Send enabled: true or false.', code: 'plugins.auto_update_invalid' }, 400);
        }
        const on = body.enabled;
        const result = await run(async () => {
            const changed = await plugins.setAutoUpdate(id, on, user.id);
            if (changed.changed) {
                audit?.audit({
                    actor: user.id,
                    action: 'update',
                    targetKind: 'plugin_update_policy',
                    targetId: id,
                    detail: `install updates automatically ${on ? 'on' : 'off'}`,
                });
                const name = plugins.get(id)?.manifest.name ?? id;
                void plugins.tellAdmins(autoUpdateNotice(id, name, on, user.name || user.id));
            }
            return { changed: changed.changed, enabled: on };
        });
        return c.json(result.body, result.status as 200);
    });

    // CB-370: adopt the catalog's current manifest in place (a new version,
    // image, webhooks), keeping the plugin's data, config and identity. In
    // the workspace audit with both versions and the public paths, which an
    // update may widen.
    app.post('/plugins/:id/update', async (c) => {
        const id = c.req.param('id');
        const by = c.get('user').id;
        const body = (await c.req.json().catch(() => ({}))) as { acknowledged?: unknown };
        const result = await run(async () => {
            const acknowledged = updateAck(body.acknowledged);
            const updated = await plugins.updateFromCatalog(id, by, acknowledged ? { acknowledged } : {});
            if (updated.changed) {
                audit?.audit({
                    actor: by,
                    action: 'update',
                    targetKind: 'plugin',
                    targetId: id,
                    // The webhooks: at most 10 paths a side. CB-531: the additions the
                    // admin acknowledged, by key and in the words the review showed.
                    detail: updateAuditDetail(updated),
                });
            }
            return { changed: updated.changed, from: updated.from, version: updated.to };
        });
        return c.json(result.body, result.status as 200);
    });

    // socio-173: back to the manifest the plugin ran before its last update,
    // through the same step and review as Update. In the workspace audit and
    // told to every admin.
    app.post('/plugins/:id/rollback', async (c) => {
        const id = c.req.param('id');
        const user = c.get('user');
        const body = (await c.req.json().catch(() => ({}))) as { acknowledged?: unknown };
        const result = await run(async () => {
            const acknowledged = rollbackAck(body.acknowledged);
            const done = await plugins.rollback(id, user.id, acknowledged ? { acknowledged } : {});
            if (done.changed) {
                audit?.audit({
                    actor: user.id,
                    action: 'rollback',
                    targetKind: 'plugin',
                    targetId: id,
                    detail: rollbackAuditDetail(done, 'an admin’s rollback'),
                });
                const name = plugins.get(id)?.manifest.name ?? id;
                void plugins.tellAdmins(rolledBackNotice(id, name, done.from, done.to, user.name || user.id));
            }
            return { changed: done.changed, from: done.from, version: done.to };
        });
        return c.json(result.body, result.status as 200);
    });

    // CB-458 step 5: a plugin's backup status and its stored snapshots, for its page.
    app.get('/plugins/:id/backups', (c) => {
        const row = plugins.get(c.req.param('id'));
        const { backup } = row ? (backupOf(row, plugins) as { backup?: unknown }) : {};
        if (!row || !backup) {
            return c.json({ error: 'That plugin keeps no data of its own.', code: 'plugins.no_own_data' }, 404);
        }
        return c.json({ backup, history: plugins.backups?.history(row.id) ?? [] });
    });

    // CB-458 step 5: **Back up now**, in the background; the page shows it running, then its result.
    app.post('/plugins/:id/backup', (c) => {
        const id = c.req.param('id');
        const host = plugins.backups;
        if (!host) {
            return c.json(
                { error: 'Plugin backups aren’t set up on this server.', code: 'plugins.backups_not_set_up' },
                409,
            );
        }
        const started = host.backUpNow(id);
        if (!started.ok) {
            return c.json({ error: started.error, code: started.code }, started.status);
        }
        if (!started.coalesced) {
            audit?.audit({
                actor: c.get('user').id,
                action: 'backup',
                targetKind: 'plugin',
                targetId: id,
                detail: 'snapshot of its own storage, outside the scheduled runs',
            });
        }
        return c.json({ coalesced: started.coalesced, backup: host.status(id) }, 202);
    });

    // CB-458 step 5: the plugin's own request (`socio.backup.request`), by
    // its identity token and proof only (`mountPluginBackupRequests`): joined
    // to a snapshot already under way, else at most one an hour and four a day.
    app.post('/plugins/:id/backup/request', async (c) => {
        const id = c.req.param('id');
        const caller = c.get('pluginService');
        if (caller?.pluginId !== id || !caller.identity) {
            return c.json(
                { error: 'Send the plugin’s own identity token and its proof.', code: 'plugins.identity_required' },
                401,
            );
        }
        const body = (await c.req.json().catch(() => null)) as { reason?: unknown } | null;
        const reason = requestReason(body?.reason);
        if (!reason) {
            return c.json(
                {
                    error: 'Send { "reason": "…" }, 1 to 200 characters.',
                    code: 'plugins.reason_invalid',
                    params: { max: 200 },
                },
                400,
            );
        }
        const host = plugins.backups;
        if (!host) {
            return c.json(
                { error: 'Plugin backups aren’t set up on this server.', code: 'plugins.backups_not_set_up' },
                409,
            );
        }
        const asked = host.request(id, reason);
        if (!asked.ok) {
            if (asked.status === 429) {
                c.header('Retry-After', String(asked.retryAfterSeconds));
            }
            return c.json({ error: asked.error, code: asked.code }, asked.status);
        }
        return c.json({ accepted: true, coalesced: asked.coalesced }, 202);
    });

    // ---- job health (socio-157) -------------------------------------------
    // A plugin's own report on one of its jobs (`socio.jobs.report`), by
    // its identity token and proof only (`mountPluginJobReports`): at most
    // 16 jobs, 60 reports a minute. The reason is masked before it is kept.
    const ownJob = (c: Context<AppEnv>) => {
        const id = c.req.param('id') ?? '';
        const caller = c.get('pluginService');
        if (caller?.pluginId !== id || !caller.identity) {
            return {
                refusal: c.json(
                    { error: 'Send the plugin’s own identity token and its proof.', code: 'plugins.identity_required' },
                    401,
                ),
            };
        }
        const job = c.req.param('job') ?? '';
        if (!PLUGIN_JOB_ID.test(job)) {
            return {
                refusal: c.json(
                    {
                        error: 'A job id is 1 to 40 lowercase letters, digits and dashes, starting with a letter or digit.',
                        code: 'plugins.job_invalid',
                    },
                    400,
                ),
            };
        }
        if (!plugins.jobs.ready()) {
            return {
                refusal: c.json({ error: 'Job reports aren’t set up yet.', code: 'plugins.jobs_not_ready' }, 503),
            };
        }
        return { id, job };
    };
    const JOB_REPORT_SHAPE =
        'Send { "ok": true, "everySeconds": n } or { "ok": false, "code": "…", "reason"?: "…", "everySeconds": n }, at most 2 KB: everySeconds 60 to 604800, code 1 to 40 of a-z 0-9 _ . -.';
    app.post(
        '/plugins/:id/jobs/:job/report',
        // Bytes, counted as the body streams in: a bigger one is never buffered whole.
        bodyLimit({
            maxSize: JOB_REPORT_MAX_BYTES,
            onError: (c) => c.json({ error: JOB_REPORT_SHAPE, code: 'plugins.job_report_invalid' }, 400),
        }),
        async (c) => {
            const own = ownJob(c);
            if ('refusal' in own) {
                return own.refusal;
            }
            const body = jobReportBody(await c.req.text().catch(() => ''));
            const every = body?.everySeconds;
            const everyOk =
                typeof every === 'number' &&
                Number.isInteger(every) &&
                every >= PLUGIN_JOB_EVERY_MIN_SECONDS &&
                every <= PLUGIN_JOB_EVERY_MAX_SECONDS;
            const failed = body?.ok === false;
            const codeOk = !failed || (typeof body?.code === 'string' && PLUGIN_JOB_CODE.test(body.code));
            const reasonOk = body?.reason === undefined || (failed && typeof body.reason === 'string');
            if (!body || (body.ok !== true && !failed) || !everyOk || !codeOk || !reasonOk) {
                return c.json({ error: JOB_REPORT_SHAPE, code: 'plugins.job_report_invalid' }, 400);
            }
            const reason = failed ? maskJobReason(body.reason) : undefined;
            const outcome: PluginJobOutcome = failed
                ? { ok: false, code: body.code as string, ...(reason ? { reason } : {}) }
                : { ok: true };
            const result = await plugins.jobs.report(own.id, own.job, outcome, every);
            if (!result.ok) {
                if (result.status === 429) {
                    c.header('Retry-After', String(result.retryAfterSeconds));
                }
                return c.json(errorBody(result.error, result.code, result.params), result.status);
            }
            return c.json({ recorded: true }, 202);
        },
    );
    // The plugin no longer runs this job: it is forgotten (and leaves /metrics).
    // A plugin's notice to one person (notices.ts): its own identity and proof, for its own id.
    app.post(
        '/plugins/:id/notify',
        bodyLimit({
            maxSize: PLUGIN_NOTICE_BODY_MAX_BYTES,
            onError: (c) =>
                c.json({ error: 'A notice is a JSON object of at most 4 KB.', code: 'plugins.notice_invalid' }, 400),
        }),
        async (c) => {
            const id = c.req.param('id');
            const caller = c.get('pluginService');
            if (caller?.pluginId !== id || !caller.identity) {
                return c.json(
                    { error: 'Send the plugin’s own identity token and its proof.', code: 'plugins.identity_required' },
                    401,
                );
            }
            const body = (await c.req.json().catch(() => undefined)) as unknown;
            if (!body || typeof body !== 'object' || Array.isArray(body)) {
                return c.json(
                    { error: 'A notice is a JSON object of at most 4 KB.', code: 'plugins.notice_invalid' },
                    400,
                );
            }
            const result = await plugins.notices.notify(id, body);
            if (!result.ok) {
                if (result.retryAfterSeconds) {
                    c.header('Retry-After', String(result.retryAfterSeconds));
                }
                return c.json(
                    { error: result.error, code: result.code, ...(result.params ? { params: result.params } : {}) },
                    result.status,
                );
            }
            return c.json({ sent: result.sent });
        },
    );
    app.delete('/plugins/:id/jobs/:job', async (c) => {
        const own = ownJob(c);
        if ('refusal' in own) {
            return own.refusal;
        }
        return c.json({ retired: await plugins.jobs.retire(own.id, own.job) });
    });
    // A plugin's jobs, for its page (admins): the masked reason shows only here.
    app.get('/plugins/:id/jobs', (c) => {
        const row = plugins.get(c.req.param('id'));
        if (!row) {
            return c.json({ error: 'That plugin isn’t installed.', code: 'plugins.not_installed' }, 404);
        }
        return c.json({ jobs: plugins.jobs.views(row.id) });
    });

    // A new identity token for the plugin's service now, in the workspace
    // audit by its versions (socio-185: the plugins command writes the same line).
    app.post('/plugins/:id/identity', async (c) => {
        const id = c.req.param('id');
        const by = c.get('user').id;
        const result = await run(async () => {
            const from = plugins.identityIssue(id)?.version;
            const rotated = await plugins.rotateIdentity(id);
            audit?.audit(identityRotationAudit(by, id, from, rotated.version));
            return rotated;
        });
        return c.json(result.body, result.status as 200);
    });

    app.delete('/plugins/:id', async (c) => {
        const result = await run(async () => {
            await plugins.uninstall(c.req.param('id'), c.get('user').id);
            return { ok: true, dataKept: true };
        });
        return c.json(result.body, result.status as 200);
    });

    // factory-292: the dataset view a page of the plugin shows, for the
    // person's own session only. Someone the plugin isn't open to, or a path
    // with no such page, gets the same 404.
    app.get('/plugins/:id/page-view', (c) => {
        const user = c.get('user');
        if (c.get('dataToken') || c.get('serviceKey') || c.get('pluginService') || !user) {
            return c.json(
                { error: 'Only a signed-in person’s page can ask this.', code: 'plugins.page_session_only' },
                403,
            );
        }
        const answer = plugins.pageView(c.req.param('id'), user, c.req.query('path') ?? '/');
        if (!answer) {
            return c.json({ error: 'That page isn’t here.', code: PLUGIN_PAGE_VIEW_CODES.notFound }, 404);
        }
        return c.json(answer);
    });

    app.post('/plugins/:id/launch', async (c) => {
        const body = (await c.req.json().catch(() => ({}))) as { next?: string };
        const result = await run(async () => ({
            url: await plugins.launch(
                c.req.param('id'),
                c.get('user').id,
                body.next ?? '/',
                await c.get('sessionId')?.(),
            ),
        }));
        return c.json(result.body, result.status as 200);
    });

    app.all('/plugins/:id/data', (c) => c.json({ error: 'Not found.', code: 'api.not_found' }, 404));
    app.all('/plugins/:id/data/*', async (c) => {
        const id = c.req.param('id');
        // The plugin's own service passed its proof (app.ts); a person must be
        // in the install's audience. Someone outside it learns nothing more
        // than a 404 would tell them.
        if (!c.get('pluginService') && !plugins.mayUse(plugins.get(id), c.get('user'))) {
            return c.json({ error: 'You can’t use this plugin.', code: 'plugins.use_forbidden' }, 403);
        }
        const data = plugins.dataApp(id);
        if (!data) {
            return c.json({ error: 'That plugin has no data here.', code: 'plugins.no_data_routes' }, 404);
        }
        const url = new URL(c.req.url);
        const prefix = `/api/plugins/${id}/data`;
        const path = `${url.pathname.slice(prefix.length) || '/'}${url.search}`;
        // Node 26's undici reads every property of the RequestInit (second arg),
        // and the `duplex` getter on a Request (c.req.raw is Hono's Request$1)
        // fails a brand check ("Illegal invocation"). Pass a plain init object
        // built from the raw request's parts instead (CB-203, Node 26).
        const init: RequestInit & { duplex?: 'half' } = {
            method: c.req.raw.method,
            headers: c.req.raw.headers,
        };
        if (c.req.raw.body) {
            init.body = c.req.raw.body;
            init.duplex = 'half';
        }
        const forwarded = new Request(new URL(path, 'http://plugin'), init);
        return data.fetch(forwarded, { user: c.get('user') });
    });

    return app;
}
