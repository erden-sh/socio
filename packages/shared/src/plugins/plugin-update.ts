import type { PluginOrigins } from './plugin-config.js';
import type { PluginPage } from './plugin-pages.js';
import {
    PLUGIN_DEFAULT_CPUS,
    PLUGIN_DEFAULT_MEMORY_MB,
    resolvePluginEgress,
    type PluginVolume,
} from './plugin-service.js';
import {
    PLUGIN_WEBHOOK_BODY_DEFAULT,
    PLUGIN_WEBHOOK_PER_MINUTE_DEFAULT,
    pluginIssuesAccessRank,
    pluginNeedAccess,
    type PluginIssuesAccess,
    type PluginManifest,
    type PluginWebhook,
} from './plugins.js';

/**
 * What a plugin update from the catalog adds to what the installed version
 * may do or reach (CB-531): the admin reviews it, and the server adopts the
 * new manifest only with an acknowledgment that names exactly these. Each
 * addition has a stable `key`; removals, and a new image or version alone,
 * add nothing.
 */
export type PluginUpdateAddition =
    /** A host its service may now reach (a `fromConfig` one resolved from the stored settings). */
    | { key: string; kind: 'egress'; host: string }
    /** A new `{ fromConfig }` egress entry: the host its setting names, now or later. */
    | { key: string; kind: 'egress-setting'; field: string; host?: string }
    /** A permission (scope) the installed version doesn't request. */
    | { key: string; kind: 'permission'; permission: string }
    /** A URL the embed may now ask the host to open. */
    | { key: string; kind: 'bridge-open'; url: string }
    /** The sensitive scope `bridge.openAnyHttps`. */
    | { key: string; kind: 'bridge-open-any-https' }
    /** It now renders inside the workspace (`display: embed`), where its `bridge` applies. */
    | { key: string; kind: 'embed' }
    /** A socio-access action it didn't declare, or one at another tier (`delegation.actions`). */
    | { key: string; kind: 'action'; action: string; tier: string; from?: string }
    /** `delegation.alwaysAsk` dropped: a socio's access request may be approved without the person's card. */
    | { key: string; kind: 'always-ask-dropped' }
    /** Deep links (`bridge.routes`). */
    | { key: string; kind: 'bridge-routes' }
    /**
     * A page that shows one of its dataset views (`pages`, factory-292), at
     * an address or on a view the installed version doesn't show. It grants
     * no access: people see it only where the data is shared with them.
     * `dataset` is the need's name, the plugin's own label for the dataset.
     */
    | { key: string; kind: 'page-view'; path: string; title: string; dataset: string }
    /** Reads workspace data as the viewer from its page (`bridge.query`, CB-452). */
    | { key: string; kind: 'bridge-query' }
    /** A Socio Secret it reads (`secrets`), required or optional. */
    | { key: string; kind: 'secret'; name: string; required: boolean }
    /** A runtime secret mounted into its service (`service.secrets`). */
    | { key: string; kind: 'service-secret'; name: string }
    /** A dataset need it didn't have. */
    | { key: string; kind: 'dataset'; name: string; access: 'read' | 'write' }
    /** A read need that now writes. */
    | { key: string; kind: 'dataset-write'; name: string }
    /** A public inbound path (`webhooks`). */
    | { key: string; kind: 'webhook'; method: 'GET' | 'POST'; path: string }
    /** A public path's body or rate limit, raised. */
    | { key: string; kind: 'webhook-limit'; method: 'GET' | 'POST'; path: string }
    /** A path it serves without an actor envelope (`delegation.public`). */
    | { key: string; kind: 'public-path'; path: string }
    /** More CPUs than the installed version requests. */
    | { key: string; kind: 'cpus'; from: number; to: number }
    /** More memory, in MB. */
    | { key: string; kind: 'memory'; from: number; to: number }
    /** A volume it didn't have, or one declared differently. */
    | { key: string; kind: 'volume'; name: string }
    /**
     * The host workspace's issues board as the plugin itself
     * (`hostAccess.issues`), new or at a higher level (`from`, the installed one).
     */
    | { key: string; kind: 'host-issues'; level: PluginIssuesAccess; from?: PluginIssuesAccess };

/**
 * An update's review, as `/api/plugins` lists it on an installed plugin and
 * a refused update (409) answers it: what the new version adds, the
 * settings whose stored values it deletes, and the two revisions an
 * acknowledgment is bound to.
 */
export interface PluginUpdateReview {
    /** The catalog's version, which **Update** adopts. */
    version: string;
    /** The installed manifest's revision (a SHA-256 of it). */
    from: string;
    /** The catalog manifest's revision: the update an acknowledgment is for. */
    to: string;
    additions: PluginUpdateAddition[];
    /** Settings with a stored value the new version doesn't declare: their values are deleted. */
    removedSettings: string[];
    /** The new manifest has `bridge.openAnyHttps`. */
    openAnyHttps: boolean;
    /** It adds `bridge.openAnyHttps` (one of `additions`). */
    addsOpenAnyHttps: boolean;
    /**
     * socio-146: the site file approves this update. `pending`: it installs
     * on its own at the next check; `held`: it waits for an admin's
     * **Update**, for `reason`.
     */
    approval?: PluginUpdateApprovalState;
}

/** Why an approved update waits for an admin (socio-146). */
export type PluginUpdateHoldReason =
    | 'image_mismatch'
    | 'not_newer'
    | 'removes_settings'
    | 'open_any_https'
    | 'third_party_additions'
    | 'not_acknowledged'
    | 'refused'
    // socio-62: an update the setting would install isn't digest-pinned, or it adds access.
    | 'not_digest'
    | 'adds_access'
    // socio-173: this version (or its image) was rolled back from on this install.
    | 'rolled_back';

/**
 * What **Roll back** would do (socio-173): adopt the manifest this install
 * ran before its last update, reviewed against the running one. Everything
 * in `keys` is acknowledged, bound to both revisions.
 */
export interface PluginRollbackReview {
    /** The older version it goes back to. */
    version: string;
    /** The running manifest's revision. */
    from: string;
    /** The older manifest's revision. */
    to: string;
    /** What the older version has that the running one doesn't. */
    additions: PluginUpdateAddition[];
    /** What the running version has that the older one doesn't (shown only). */
    removals: PluginUpdateAddition[];
    /** Settings with a stored value the older version doesn't declare: their values are deleted. */
    removedSettings: string[];
    /** Settings whose stored value the older version's field rejects: kept, shown with their error. */
    invalidSettings: string[];
    /** Settings the update being undone deleted: they don't come back. */
    lostSettings: string[];
    /** The running version keeps state in volumes without a data schema: Socio can't tell whether it converted it. */
    privateData: boolean;
    /** Every key the acknowledgment names: the additions', then `setting-removed:`, `setting-invalid:`, `private-data`. */
    keys: string[];
}

/** Why **Roll back** isn't offered (socio-173). */
export type PluginRollbackUnavailable = 'none' | 'of_rollback' | 'not_digest' | 'unsupported' | 'data_schema';

/** What `POST /api/plugins/:id/rollback` takes as `acknowledged`. */
export interface PluginRollbackAck {
    from: string;
    to: string;
    keys: string[];
}

/** An adopted manifest in an install's history, as its page lists it (socio-173). */
export interface PluginHistoryEntry {
    version: string;
    how: 'baseline' | 'observed' | 'install' | 'update' | 'site' | 'auto' | 'rollback' | 'auto-rollback';
    /** A person's name, or empty for Socio itself. */
    by: string;
    at: number;
}

/** An approved update's state on the plugin's page (socio-146). */
export interface PluginUpdateApprovalState {
    /**
     * `site`: a site-file approval; `setting` (socio-62): the plugin is set
     * to install updates automatically. Unset: `site`.
     */
    source?: 'site' | 'setting';
    /** Who approved it: in the site file's words, or the name of who turned the setting on. */
    approvedBy: string;
    state: 'pending' | 'held';
    reason?: PluginUpdateHoldReason;
    /** `not_acknowledged`: the addition keys the approval doesn't list. */
    missing?: string[];
}

/**
 * What `POST /api/plugins/:id/update` takes as `acknowledged` when the
 * update adds anything: both revisions of the review the admin confirmed,
 * and the keys of every addition it listed.
 */
export interface PluginUpdateAck {
    from: string;
    to: string;
    additions: string[];
}

/** The most addition keys an acknowledgment may name. */
export const PLUGIN_UPDATE_ACK_MAX = 512;

/** `host` and `host:443` are one host. */
const egressKey = (host: string) => host.toLowerCase().replace(/:443$/, '');

const webhookMethod = (method: string | undefined): 'GET' | 'POST' => (method === 'GET' ? 'GET' : 'POST');

const volumeShape = (volume: PluginVolume) =>
    JSON.stringify([volume.mount, volume.shared === true, volume.driver ?? '', volume.ephemeral === true]);

/**
 * What `next` adds over `installed`, with `config` the install's stored
 * settings (for the hosts `fromConfig` egress resolves to), and the stored
 * settings the update deletes. `origins` are the ones a `defaultFrom`
 * setting derives from, the same for both versions, so a derived host the
 * installed version already reaches is no addition. Pure, so the server,
 * the web and mobile clients agree on it.
 */
export function pluginUpdateDiff(
    installed: PluginManifest,
    next: PluginManifest,
    config: Readonly<Record<string, string>>,
    origins?: PluginOrigins,
): { additions: PluginUpdateAddition[]; removedSettings: string[] } {
    const additions: PluginUpdateAddition[] = [];
    const seen = new Set<string>();
    const add = (addition: PluginUpdateAddition) => {
        if (!seen.has(addition.key)) {
            seen.add(addition.key);
            additions.push(addition);
        }
    };
    const nextFields = next.config ?? {};
    const kept = Object.fromEntries(Object.entries(config).filter(([key]) => Object.hasOwn(nextFields, key)));

    // Egress: the hosts the runtime would get, before and after.
    const before = resolvePluginEgress(installed.service?.egress, installed.config, config, origins);
    const after = resolvePluginEgress(next.service?.egress, next.config, kept, origins);
    const reached = new Set(before.hosts.map(egressKey));
    for (const host of after.hosts) {
        if (!reached.has(egressKey(host))) {
            add({ key: `egress:${egressKey(host)}`, kind: 'egress', host: egressKey(host) });
        }
    }
    const settingsBefore = new Set(
        (installed.service?.egress ?? []).flatMap((entry) => (typeof entry === 'string' ? [] : [entry.fromConfig])),
    );
    for (const entry of next.service?.egress ?? []) {
        if (typeof entry !== 'string' && !settingsBefore.has(entry.fromConfig)) {
            const host = after.settings.find((setting) => setting.field === entry.fromConfig)?.host;
            add({
                key: `egress-setting:${entry.fromConfig}`,
                kind: 'egress-setting',
                field: entry.fromConfig,
                ...(host ? { host: egressKey(host) } : {}),
            });
        }
    }

    // Permissions.
    const permissions = new Set(installed.permissions ?? []);
    for (const permission of next.permissions ?? []) {
        if (!permissions.has(permission)) {
            add({ key: `permission:${permission}`, kind: 'permission', permission });
        }
    }

    // Display: an embed's bridge applies inside the workspace.
    if (next.display === 'embed' && installed.display !== 'embed') {
        add({ key: 'display:embed', kind: 'embed' });
    }

    // Bridge.
    const opens = new Set(installed.bridge?.open ?? []);
    for (const url of next.bridge?.open ?? []) {
        if (!opens.has(url)) {
            add({ key: `bridge-open:${url}`, kind: 'bridge-open', url });
        }
    }
    if (next.bridge?.openAnyHttps === true && installed.bridge?.openAnyHttps !== true) {
        add({ key: 'bridge.openAnyHttps', kind: 'bridge-open-any-https' });
    }
    if (next.bridge?.routes === true && installed.bridge?.routes !== true) {
        add({ key: 'bridge.routes', kind: 'bridge-routes' });
    }
    // Pages that show a dataset view: one at a new address, or one that now
    // shows another view. A new title alone adds nothing. The references
    // resolve without regard to case, as the data space compares them; the
    // path is a route, matched exactly.
    const pageRef = (page: PluginPage) => `${page.view.dataset}/${page.view.table}/${page.view.view}`.toLowerCase();
    const shownPages = new Set((installed.pages ?? []).map((page) => `${page.path} ${pageRef(page)}`));
    for (const page of next.pages ?? []) {
        if (!shownPages.has(`${page.path} ${pageRef(page)}`)) {
            add({
                key: `page-view:${page.path}:${pageRef(page)}`,
                kind: 'page-view',
                path: page.path,
                title: page.title,
                dataset: page.view.dataset,
            });
        }
    }
    // A new way for its page to read data as the person viewing it, beyond
    // what the dataset needs' review covers (step 15c).
    if (next.bridge?.query === true && installed.bridge?.query !== true) {
        add({ key: 'bridge.query', kind: 'bridge-query' });
    }

    // Secrets: Socio Secrets it reads (`secrets`), required or optional, and
    // runtime secrets mounted into its service (`service.secrets`), apart:
    // they are separate grants even under one name.
    const socioSecrets = new Set((installed.secrets ?? []).map((secret) => secret.name));
    for (const secret of next.secrets ?? []) {
        if (!socioSecrets.has(secret.name)) {
            add({
                key: `secret:${secret.name}`,
                kind: 'secret',
                name: secret.name,
                required: secret.required === true,
            });
        }
    }
    const mounted = new Set((installed.service?.secrets ?? []).map((ref) => ref.name));
    for (const ref of next.service?.secrets ?? []) {
        if (!mounted.has(ref.name)) {
            add({ key: `service-secret:${ref.name}`, kind: 'service-secret', name: ref.name });
        }
    }

    // Datasets: a new need, or a read need that now writes. Their tables'
    // declared views (`views`) grant no access, so a new one is no addition.
    const needs = new Map((installed.datasets ?? []).map((need) => [need.name, pluginNeedAccess(need)]));
    for (const need of next.datasets ?? []) {
        const access = pluginNeedAccess(need);
        const had = needs.get(need.name);
        if (!had) {
            add({ key: `dataset:${need.name}`, kind: 'dataset', name: need.name, access });
        } else if (had === 'read' && access === 'write') {
            add({ key: `dataset-write:${need.name}`, kind: 'dataset-write', name: need.name });
        }
    }

    // Public paths: webhooks (with their limits) and delegation's own.
    const hooks = new Map<string, PluginWebhook>(
        (installed.webhooks ?? []).map((hook) => [`${webhookMethod(hook.method)} ${hook.path}`, hook]),
    );
    for (const hook of next.webhooks ?? []) {
        const method = webhookMethod(hook.method);
        const id = `${method} ${hook.path}`;
        const had = hooks.get(id);
        if (!had) {
            add({ key: `webhook:${id}`, kind: 'webhook', method, path: hook.path });
            continue;
        }
        const body = (value: number | undefined) => (method === 'GET' ? 0 : (value ?? PLUGIN_WEBHOOK_BODY_DEFAULT));
        const rate = (value: number | undefined) => value ?? PLUGIN_WEBHOOK_PER_MINUTE_DEFAULT;
        if (body(hook.maxBodyBytes) > body(had.maxBodyBytes) || rate(hook.perMinute) > rate(had.perMinute)) {
            add({ key: `webhook-limit:${id}`, kind: 'webhook-limit', method, path: hook.path });
        }
    }
    // Delegation: a new action, or one at another tier (higher does more; lower
    // asks less: `admin` is never delegated, `consequential` needs an approval),
    // and every access request no longer showing the person's card.
    const actions = installed.delegation?.actions ?? {};
    for (const [action, tier] of Object.entries(next.delegation?.actions ?? {})) {
        const had = Object.hasOwn(actions, action) ? actions[action] : undefined;
        if (had !== tier) {
            add({
                key: `action:${action}:${tier}`,
                kind: 'action',
                action,
                tier,
                ...(had ? { from: had } : {}),
            });
        }
    }
    if (installed.delegation?.alwaysAsk === true && next.delegation?.alwaysAsk !== true) {
        add({ key: 'delegation.alwaysAsk', kind: 'always-ask-dropped' });
    }
    const publicPaths = new Set(installed.delegation?.public ?? []);
    for (const path of next.delegation?.public ?? []) {
        if (!publicPaths.has(path)) {
            add({ key: `public-path:${path}`, kind: 'public-path', path });
        }
    }

    // The host workspace's board as itself: new, or raised. A lower level adds nothing.
    const issuesBefore = installed.hostAccess?.issues;
    const issuesAfter = next.hostAccess?.issues;
    if (issuesAfter && pluginIssuesAccessRank(issuesAfter) > pluginIssuesAccessRank(issuesBefore)) {
        add({
            key: `host-access:issues:${issuesAfter}`,
            kind: 'host-issues',
            level: issuesAfter,
            ...(issuesBefore ? { from: issuesBefore } : {}),
        });
    }

    // Resources.
    const cpus = (manifest: PluginManifest) => manifest.service?.resources?.cpus ?? PLUGIN_DEFAULT_CPUS;
    const memory = (manifest: PluginManifest) => manifest.service?.resources?.memoryMb ?? PLUGIN_DEFAULT_MEMORY_MB;
    if (cpus(next) > cpus(installed)) {
        add({ key: `cpus:${cpus(next)}`, kind: 'cpus', from: cpus(installed), to: cpus(next) });
    }
    if (memory(next) > memory(installed)) {
        add({ key: `memory:${memory(next)}`, kind: 'memory', from: memory(installed), to: memory(next) });
    }
    const volumes = new Map((installed.service?.volumes ?? []).map((volume) => [volume.name, volumeShape(volume)]));
    for (const volume of next.service?.volumes ?? []) {
        if (volumes.get(volume.name) !== volumeShape(volume)) {
            add({ key: `volume:${volume.name}`, kind: 'volume', name: volume.name });
        }
    }

    const removedSettings = Object.keys(config)
        .filter((key) => !Object.hasOwn(nextFields, key))
        .sort();
    return { additions, removedSettings };
}

/** One addition in plain words, for the update review. */
export function pluginUpdateAdditionLabel(addition: PluginUpdateAddition): string {
    switch (addition.kind) {
        case 'egress':
            return `Can now reach ${addition.host}`;
        case 'egress-setting':
            return addition.host
                ? `Can now reach the host in its setting ${addition.field} (now ${addition.host})`
                : `Can reach the host you enter in its setting ${addition.field}`;
        case 'permission':
            return `Asks for the permission ${addition.permission}`;
        case 'bridge-open':
            return `Can ask to open ${addition.url} in a new tab`;
        case 'bridge-open-any-https':
            return 'Can ask to open any https link, after the person confirms it (a sensitive scope)';
        case 'embed':
            return 'Now opens inside the workspace instead of in a new tab';
        case 'action':
            return addition.from
                ? `Changes its socio action ${addition.action} from ${addition.from} to ${addition.tier}`
                : `Lets socios ask for its action ${addition.action} (${addition.tier})`;
        case 'always-ask-dropped':
            return 'No longer shows the person’s card on every socio access request';
        case 'bridge-routes':
            return 'Its pages get their own addresses, so people can link straight to a page like Backlog.';
        case 'page-view':
            return `Shows ${addition.title} as a Socio view of its ${addition.dataset} data. People see it only if that data is shared with them.`;
        case 'bridge-query':
            return 'Its page can read workspace data as the person viewing it';
        case 'secret':
            return `Asks for a new ${addition.required ? 'required' : 'optional'} secret ${addition.name}`;
        case 'service-secret':
            return `Gets the runtime secret ${addition.name} mounted into its service`;
        case 'dataset':
            return `Needs a new dataset ${addition.name}, to ${addition.access === 'read' ? 'read' : 'read and write'}`;
        case 'dataset-write':
            return `Can now write to the dataset ${addition.name}, which it only read`;
        case 'webhook':
            return `Takes public ${addition.method} requests at ${addition.path}, with no sign-in`;
        case 'webhook-limit':
            return `Takes larger or more frequent public requests at ${addition.method} ${addition.path}`;
        case 'public-path':
            return `Serves ${addition.path} without a socio’s envelope`;
        case 'cpus':
            return `Requests ${addition.to} CPUs, up from ${addition.from}`;
        case 'memory':
            return `Requests ${addition.to} MB of memory, up from ${addition.from} MB`;
        case 'volume':
            return `Keeps data on a new or changed volume ${addition.name}`;
        case 'host-issues':
            return addition.from
                ? `Raises its own access to this workspace’s issues board from ${addition.from} to ${addition.level}: ${pluginIssuesAccessWords(addition.level)}`
                : `Uses this workspace’s issues board as itself (${addition.level}): ${pluginIssuesAccessWords(addition.level)}`;
    }
}

/** What each `hostAccess.issues` level lets the plugin do, in plain words (the server's English). */
export function pluginIssuesAccessWords(level: PluginIssuesAccess): string {
    switch (level) {
        case 'read':
            return 'it can read every issue, comment and change';
        case 'write':
            return 'it can read every issue, and file new ones into triage and comment under its own name';
        case 'triage':
            return 'it can read every issue, file and comment under its own name, and change any issue’s status, priority, labels and assignee';
    }
}

/**
 * Whether `ack` acknowledges exactly `review`: both revisions, and every
 * addition named, nothing more or less.
 */
export function pluginUpdateAcknowledged(
    review: Pick<PluginUpdateReview, 'from' | 'to' | 'additions'>,
    ack: PluginUpdateAck | undefined,
) {
    if (!ack || ack.from !== review.from || ack.to !== review.to) {
        return false;
    }
    const named = new Set(ack.additions);
    return named.size === review.additions.length && review.additions.every((addition) => named.has(addition.key));
}

/** The acknowledgment of `review`, as the client sends it after the admin confirms. */
export const pluginUpdateAck = (review: Pick<PluginUpdateReview, 'from' | 'to' | 'additions'>): PluginUpdateAck => ({
    from: review.from,
    to: review.to,
    additions: review.additions.map((addition) => addition.key),
});
