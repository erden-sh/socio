import { readFileSync } from 'node:fs';

import { redactAppLog } from '@socio/foundation/apps/log-redact';
import { COLUMN_TYPES } from '@socio/shared/data-types';
import { checkFieldSetting } from '@socio/shared/dataset-views/field-settings';
import {
    ANALYTICAL_COLUMN_TYPES,
    ANALYTICAL_DECIMAL,
    ANALYTICAL_RETAIN_DAYS_MAX,
} from '@socio/shared/dataspace/analytics';
import { pluginStorageWarnings } from '@socio/shared/plugins/plugin-backup';
import {
    PLUGIN_CONFIG_DEFAULT_FROM_FIELDS,
    PLUGIN_CONFIG_DEFAULT_FROM_KEY_MAX,
    pluginConfigFieldProblem,
    type PluginConfigField,
    type PluginConfigFieldProblemCode,
    type PluginConfigProblemCode,
    type PluginConfigProblemParams,
} from '@socio/shared/plugins/plugin-config';
import {
    PLUGIN_PAGES_MAX,
    PLUGIN_PAGE_BODY_MAX,
    PLUGIN_PAGE_TITLE_MAX,
    pluginPagePath,
    pluginPageProblems,
    type PluginPage,
} from '@socio/shared/plugins/plugin-pages';
import { parsePluginReleaseNotes } from '@socio/shared/plugins/plugin-release-notes';
import {
    PINNED_IMAGE,
    PLUGIN_ID,
    checkServiceSpec,
    statefulVolumes,
    type PluginServiceSpec,
} from '@socio/shared/plugins/plugin-service';
import { parsePluginTableViews, PLUGIN_VIEW_KEY } from '@socio/shared/plugins/plugin-views';
import {
    PLUGIN_AUDIENCES,
    PLUGIN_DATASET_MAX_TABLES,
    PLUGIN_DATASETS_MAX,
    PLUGIN_DATASET_NAME,
    PLUGIN_ISSUES_ACCESS,
    PLUGIN_PERSON_PERMISSION,
    PLUGIN_TOOL_NAME,
    PLUGIN_WEBHOOKS_MAX,
    PLUGIN_WEBHOOK_BODY_MAX,
    PLUGIN_WEBHOOK_PER_MINUTE_MAX,
    bridgeOpenRule,
    PLUGIN_FRAME_MAX,
    pluginFramePath,
    pluginFrameRule,
    pluginPermissionAccess,
    pluginScope,
    pluginScopeLabel,
    type PluginAudience,
    type PluginDataset,
    type PluginDatasetColumn,
    type PluginDatasetField,
    type PluginDatasetTable,
    type PluginDelegation,
    type PluginBridgeSpec,
    type PluginHostAccess,
    type PluginIssuesAccess,
    type PluginManifest,
    type PluginWebhook,
    pluginEntryPathname,
    pluginWebhookPath,
    plainLineOk,
} from '@socio/shared/plugins/plugins';
import { SECRET_NAME, SECRET_NAME_HINT, type AppManifestSecret } from '@socio/shared/workspace-secrets';

import { bundledPlugins } from './bundled.js';
import type { CatalogRef, CatalogSources } from './contract.js';
import { APPROVED_UPDATES_KEY, parseUpdateApprovals, type PluginUpdateApproval } from './update-approvals.js';

export type { CatalogRef, CatalogSources };

/** Public host from the first `APP_ORIGIN`, otherwise `HOST`. */
export function catalogPublicHost(env: Record<string, string | undefined>) {
    const origin = env.APP_ORIGIN?.split(',')[0]?.trim();
    if (origin) {
        try {
            return new URL(origin).hostname.toLowerCase();
        } catch {
            /* HOST below. */
        }
    }
    return (env.HOST ?? '').trim().toLowerCase();
}

function hostList(raw: string | undefined) {
    const hosts = new Set<string>();
    for (const item of (raw ?? '').split(',')) {
        const host = item.trim().toLowerCase();
        if (host) {
            hosts.add(host);
        }
    }
    return hosts;
}

/**
 * Where this instance's catalog may be used, from the operator's settings:
 * `PLUGIN_CATALOG_HOSTS` lists the public hosts that may offer it (unset:
 * this instance's own host, so no extra restriction), and
 * `PLUGIN_CATALOG_DENY_HOSTS` hosts that never may. Pin
 * `PLUGIN_CATALOG_HOSTS` to the instance a catalog is meant for, and a
 * copy of that environment on another instance refuses to boot instead of
 * offering its plugins there. Socio names no instance itself.
 */
export function catalogHostPolicy(env: Record<string, string | undefined>) {
    const host = catalogPublicHost(env);
    const allowed = hostList(env.PLUGIN_CATALOG_HOSTS);
    return {
        host,
        /** Undefined: the default, this instance's own host, whatever it is. */
        allowed: allowed.size ? allowed : undefined,
        denied: hostList(env.PLUGIN_CATALOG_DENY_HOSTS),
    };
}

/**
 * Why the instance-host policy refuses catalogs on this host, or undefined
 * when it doesn't: this host is in `PLUGIN_CATALOG_DENY_HOSTS`, or outside a
 * set `PLUGIN_CATALOG_HOSTS`.
 */
export function catalogHostRefusal(env: Record<string, string | undefined>) {
    const { host, allowed, denied } = catalogHostPolicy(env);
    if (denied.has(host)) {
        return `${host || 'This host'} is in PLUGIN_CATALOG_DENY_HOSTS.`;
    }
    if (allowed && !allowed.has(host)) {
        return `${host || 'This host'} is not in PLUGIN_CATALOG_HOSTS.`;
    }
    return undefined;
}

/** Hosts a catalog may be fetched from over plain http: this machine only (tests, a local mirror). */
const LOOPBACK_HOSTS = new Set(['127.0.0.1', '[::1]', 'localhost']);

/** The longest catalog URL accepted. */
export const CATALOG_URL_MAX = 2048;

/**
 * A catalog URL Socio may fetch, or why not: https (http only on loopback),
 * no user name or password in it, no fragment, at most `CATALOG_URL_MAX`
 * characters. The reason never repeats the URL, which may carry a query
 * string the admin wants kept private.
 */
export function checkCatalogUrl(raw: string): { url: URL } | { problem: string } {
    if (raw.length > CATALOG_URL_MAX) {
        return { problem: `A catalog URL is at most ${CATALOG_URL_MAX} characters.` };
    }
    let url: URL;
    try {
        url = new URL(raw);
    } catch {
        return { problem: 'A catalog URL must be an https:// address.' };
    }
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname))) {
        return { problem: 'A catalog URL must be an https:// address (http:// only on this machine’s loopback).' };
    }
    if (url.username || url.password) {
        return { problem: 'A catalog URL can’t carry a user name or password; use a token instead.' };
    }
    if (url.hash) {
        return { problem: 'A catalog URL can’t have a #fragment.' };
    }
    return { url };
}

/** What a catalog is called on the admin's pages and in the log: its host, or its file's name. Never a query string or a token. */
export function catalogLabel(ref: CatalogRef) {
    if (ref.kind === 'bundled') {
        return ref.id;
    }
    if (ref.kind === 'file') {
        return ref.path.split('/').pop() || ref.path;
    }
    try {
        return new URL(ref.url).host;
    } catch {
        return 'catalog';
    }
}

/** An env variable's name, as `|ENV_NAME` gives a catalog's token. */
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;

/**
 * `PLUGIN_CATALOG_SOURCES`: a comma list of https origins
 * (`https://catalog.example.com`, an explicit port included) and host
 * suffixes (`.example.com`, which matches `a.example.com` over https but not
 * `example.com` itself). Unset or empty: admins can't add any catalog. A
 * malformed entry refuses to boot, naming it, so a typo can't widen it.
 * `http://` is accepted only for a loopback origin (tests).
 */
export function catalogSourcesFromEnv(env: Record<string, string | undefined>): CatalogSources {
    const origins = new Set<string>();
    const suffixes = new Set<string>();
    for (const item of (env.PLUGIN_CATALOG_SOURCES ?? '').split(',')) {
        const value = item.trim().toLowerCase();
        if (!value) {
            continue;
        }
        if (value.startsWith('.')) {
            if (!/^(\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(value)) {
                throw new Error(`PLUGIN_CATALOG_SOURCES entry "${value}" is not a host suffix such as .example.com.`);
            }
            suffixes.add(value);
            continue;
        }
        const checked = checkCatalogUrl(value);
        if ('problem' in checked || checked.url.origin !== value.replace(/\/$/, '')) {
            throw new Error(
                `PLUGIN_CATALOG_SOURCES entry "${value}" must be an https origin such as https://catalog.example.com, or a host suffix such as .example.com.`,
            );
        }
        origins.add(checked.url.origin);
    }
    return { origins: [...origins], suffixes: [...suffixes] };
}

/** Whether `PLUGIN_CATALOG_SOURCES` lets admins add (and Socio fetch) this URL. */
export function catalogSourceAllows(sources: CatalogSources | undefined, url: URL) {
    if (!sources) {
        return false;
    }
    if (sources.origins.includes(url.origin)) {
        return true;
    }
    const host = url.hostname.toLowerCase();
    return url.protocol === 'https:' && sources.suffixes.some((suffix) => host.endsWith(suffix));
}

/**
 * Bundled plugins that later builds removed: the calendar (CB-254), which
 * dataset views' calendar layout replaced. Instances may still name one in
 * `PLUGIN_CATALOGS`, as `bundled:<id>` or `-bundled:<id>`; either is
 * ignored with one warning, so an old setting never stops a boot. Never
 * reuse one of these ids for a new plugin.
 */
export const RETIRED_BUNDLED_PLUGINS: readonly string[] = ['calendar'];

/** Retired ids already warned about, so a process says it once. */
const warnedRetired = new Set<string>();

function skipRetired(id: string, value: string, warn: (line: string) => void) {
    if (!RETIRED_BUNDLED_PLUGINS.includes(id)) {
        return false;
    }
    if (!warnedRetired.has(id)) {
        warnedRetired.add(id);
        warn(
            `PLUGIN_CATALOGS lists ${value}, but the ${id} plugin was removed from Socio. It is ignored; drop it from PLUGIN_CATALOGS.`,
        );
    }
    return true;
}

/** Where an entry sits in `PLUGIN_CATALOGS`, for an error that mustn't repeat a URL (its query string may be private). */
const listedAt = (index: number) => `#${index + 1} (a URL)`;

/**
 * `PLUGIN_CATALOGS` is everything this instance offers (CB-371): no
 * plugin is offered just because this build ships it. Unset, or `off`,
 * offers nothing. `bundled:<id>` is a plugin shipped in this build.
 * `file:<path>` is a JSON document `{ plugins: PluginManifest[] }` on the
 * server. `https://<host>/<path>` is one fetched over https (socio-7), its
 * bearer token in the env variable `|ENV_NAME` names, or in the file its
 * `ENV_NAME_FILE` names; http only on loopback. `-bundled:<id>` is still
 * accepted, from when the calendar was offered by default (CB-254), and
 * now takes nothing away, since no plugin is offered unless listed. A
 * retired bundled id (`RETIRED_BUNDLED_PLUGINS`), listed or excluded, is
 * ignored with one warning. Any other unknown bundled id refuses to boot,
 * so a typo cannot silently offer nothing, and so does an id both listed
 * and excluded. A catalog on a host outside `PLUGIN_CATALOG_HOSTS`, or in
 * `PLUGIN_CATALOG_DENY_HOSTS`, refuses to boot (`catalogHostPolicy`); an
 * exclusion adds nothing, so those lists do not apply to a value of only
 * exclusions. Offering is not installing: nothing runs until an admin
 * installs it, and a plugin no longer offered stays installed.
 */
export function catalogsFromEnv(
    env: Record<string, string | undefined>,
    warn: (line: string) => void = (line) => console.warn(line),
): CatalogRef[] {
    const raw = env.PLUGIN_CATALOGS?.trim();
    if (!raw || raw === 'off') {
        return [];
    }
    const excluded = new Set<string>();
    const listed: CatalogRef[] = [];
    for (const [index, item] of raw.split(',').entries()) {
        const value = item.trim();
        if (value.startsWith('-bundled:')) {
            const id = value.slice('-bundled:'.length).trim();
            if (skipRetired(id, value, warn)) {
                continue;
            }
            if (!bundledPlugins[id]) {
                throw new Error(
                    `Unknown bundled plugin "${id}" in -bundled:${id}. PLUGIN_CATALOGS only excludes plugins this build ships.`,
                );
            }
            excluded.add(id);
            continue;
        }
        if (value.startsWith('bundled:')) {
            const id = value.slice('bundled:'.length);
            if (skipRetired(id, value, warn)) {
                continue;
            }
            if (!bundledPlugins[id]) {
                throw new Error(`Unknown bundled plugin "${id}". PLUGIN_CATALOGS only lists plugins this build ships.`);
            }
            listed.push({ kind: 'bundled', id });
            continue;
        }
        if (value.startsWith('https://') || value.startsWith('http://')) {
            const bar = value.lastIndexOf('|');
            const address = (bar === -1 ? value : value.slice(0, bar)).trim();
            const tokenEnv = bar === -1 ? undefined : value.slice(bar + 1).trim();
            const checked = checkCatalogUrl(address);
            if ('problem' in checked) {
                throw new Error(`PLUGIN_CATALOGS entry ${listedAt(index)}: ${checked.problem}`);
            }
            if (tokenEnv !== undefined && !ENV_NAME.test(tokenEnv)) {
                throw new Error(
                    `PLUGIN_CATALOGS entry ${listedAt(index)}: after | comes the name of the env variable holding its token, such as CATALOG_TOKEN.`,
                );
            }
            listed.push({ kind: 'url', url: checked.url.href, ...(tokenEnv ? { tokenEnv } : {}) });
            continue;
        }
        if (value.startsWith('file:')) {
            const path = value.slice('file:'.length).trim();
            if (!path) {
                throw new Error('PLUGIN_CATALOGS file: entry needs a path.');
            }
            listed.push({ kind: 'file', path });
            continue;
        }
        throw new Error(
            `PLUGIN_CATALOGS entry "${value}" must be bundled:<id>, -bundled:<id>, file:<path> or https://<host>/<path>[|ENV_NAME].`,
        );
    }
    const named = new Set(listed.flatMap((ref) => (ref.kind === 'bundled' ? [ref.id] : [])));
    const both = [...excluded].filter((id) => named.has(id));
    if (both.length) {
        throw new Error(
            `PLUGIN_CATALOGS both lists and excludes ${both.map((id) => `"${id}"`).join(', ')}. Keep bundled:<id> or -bundled:<id>, not both.`,
        );
    }
    if (listed.length) {
        const { host, allowed, denied } = catalogHostPolicy(env);
        if (denied.has(host) || (allowed && !allowed.has(host))) {
            throw new Error(
                `PLUGIN_CATALOGS is refused on ${host || 'this host'}: it is ${denied.has(host) ? 'in PLUGIN_CATALOG_DENY_HOSTS' : 'not in PLUGIN_CATALOG_HOSTS'}. Unset PLUGIN_CATALOGS on this instance, or change those lists.`,
            );
        }
    }
    return listed;
}

const MANIFEST_KEYS = [
    'id',
    'name',
    'version',
    'author',
    'description',
    'icon',
    'entry',
    'display',
    'permissions',
    'mcp',
    'config',
    'audience',
    'bridge',
    'service',
    'delegation',
    'secrets',
    'datasets',
    'webhooks',
    'releaseNotes',
    'hostAccess',
    'pages',
    'minSocio',
] as const;
const SERVICE_KEYS = [
    'image',
    'port',
    'env',
    'secrets',
    'healthcheck',
    'resources',
    'replicas',
    'volumes',
    'backup',
    'egress',
];
const BANNED_KEY = new Set([
    'privileged',
    'capadd',
    'capabilityadd',
    'capabilities',
    'devices',
    'devicerequests',
    'hostnetwork',
    'networkmode',
    'pidmode',
    'ipcmode',
    'binds',
    'sysctls',
    'securityopt',
    'mounts',
    'bind',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
    return !!value && typeof value === 'object' && !Array.isArray(value);
}

/**
 * A manifest's `bridge.frame` (CB-543): an embed's list of at most
 * `PLUGIN_FRAME_MAX` paths (`pluginFrameRule`), each once, that covers its
 * `entry.path` and no webhook path (a public path is never a page).
 */
function parseBridgeFrame(frame: unknown, row: Record<string, unknown>, from: string) {
    if (row.display !== 'embed') {
        throw new Error(`${from} bridge.frame is for an embed; a tab plugin's pages aren't framed.`);
    }
    if (!Array.isArray(frame) || frame.length === 0 || frame.length > PLUGIN_FRAME_MAX) {
        throw new Error(`${from} bridge.frame must be a list of 1 to ${PLUGIN_FRAME_MAX} paths.`);
    }
    const seen = new Set<string>();
    for (const entry of frame) {
        if (!pluginFrameRule(entry)) {
            throw new Error(
                `${from} bridge.frame entry ${String(entry).slice(0, 80)} must be a path of letters, digits, _, ., ~ or - segments (no . or .., no %, query or fragment), not under /__cb/.`,
            );
        }
        if (seen.has(entry)) {
            throw new Error(`${from} bridge.frame: ${entry} is listed twice.`);
        }
        seen.add(entry);
    }
    const list = frame as string[];
    const entryPath = pluginEntryPathname(
        isRecord(row.entry) && typeof row.entry.path === 'string' ? row.entry.path : '/',
    );
    if (!pluginFramePath(entryPath, list)) {
        throw new Error(`${from} bridge.frame must include the entry path ${entryPath}.`);
    }
    for (const hook of Array.isArray(row.webhooks) ? row.webhooks : []) {
        const hookPath = isRecord(hook) ? hook.path : undefined;
        if (typeof hookPath === 'string' && pluginFramePath(hookPath, list)) {
            throw new Error(`${from} bridge.frame covers the webhook ${hookPath}, which is never framed.`);
        }
    }
}

/** A checked manifest's `bridge`, copied. */
const bridgeSpec = (bridge: PluginBridgeSpec): PluginBridgeSpec => ({
    ...(bridge.open ? { open: [...bridge.open] } : {}),
    ...(bridge.openAnyHttps !== undefined ? { openAnyHttps: bridge.openAnyHttps } : {}),
    ...(bridge.routes !== undefined ? { routes: bridge.routes } : {}),
    ...(bridge.query !== undefined ? { query: bridge.query } : {}),
    ...(bridge.frame ? { frame: [...bridge.frame] } : {}),
});

function rejectUnknown(row: Record<string, unknown>, allowed: readonly string[], where: string) {
    for (const key of Object.keys(row)) {
        if (!allowed.includes(key)) {
            throw new Error(`${where} field ${key} is not allowed.`);
        }
    }
}

function rejectBanned(value: unknown, where: string) {
    if (!value || typeof value !== 'object') {
        return;
    }
    if (Array.isArray(value)) {
        for (const item of value) {
            rejectBanned(item, where);
        }
        return;
    }
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
        if (BANNED_KEY.has(key.toLowerCase())) {
            throw new Error(
                `${where} must not set ${key}. Privileged, host network, devices, mounts and extra capabilities are refused.`,
            );
        }
        rejectBanned(child, where);
    }
}

/**
 * A manifest's `secrets`: names, required (true by default) and a one-line
 * description, as an app manifest's. A name can't also be a plain env
 * setting of the service.
 */
export function parseManifestSecrets(
    value: unknown,
    from: string,
    env: Record<string, string> = {},
): AppManifestSecret[] {
    if (!Array.isArray(value) || value.length > 50) {
        throw new Error(`${from} secrets must be a list of at most 50.`);
    }
    const seen = new Set<string>();
    return value.map((item) => {
        if (!isRecord(item)) {
            throw new Error(`${from} secret is not an object.`);
        }
        rejectUnknown(item, ['name', 'required', 'description'], `${from} secret`);
        const name = item.name;
        if (typeof name !== 'string' || !SECRET_NAME.test(name)) {
            throw new Error(`${from} secret ${String(name).slice(0, 64)}: names are ${SECRET_NAME_HINT}.`);
        }
        if (seen.has(name)) {
            throw new Error(`${from} secrets: ${name} is listed twice.`);
        }
        seen.add(name);
        if (Object.hasOwn(env, name)) {
            throw new Error(
                `${from} secrets: ${name} is also a service env setting; a secret is read through Socio Secrets.`,
            );
        }
        if (item.required !== undefined && typeof item.required !== 'boolean') {
            throw new Error(`${from} secret ${name}: required is true or false.`);
        }
        const access = item.access;
        if (access !== undefined && access !== 'read' && access !== 'write') {
            throw new Error(`${from} dataset ${name}: access is read or write.`);
        }
        const description = item.description;
        if (
            description !== undefined &&
            (typeof description !== 'string' || description.length > 300 || /[\r\n]/.test(description))
        ) {
            throw new Error(`${from} secret ${name}: the description is one line of at most 300 characters.`);
        }
        return {
            name,
            required: item.required !== false,
            ...(typeof description === 'string' && description.trim() ? { description: description.trim() } : {}),
        };
    });
}

/**
 * A service plugin's `datasets`: the datasets it needs (CB-451), each a
 * name it uses in the data API (letters, digits, `_`, `-` and `.`, unique
 * without regard to case), `read` or `write` access (absent: `write`), and
 * an optional one-line description; at most `PLUGIN_DATASETS_MAX`.
 */
export function parseManifestDatasets(
    value: unknown,
    from: string,
    permissions: readonly string[] = [],
): PluginDataset[] {
    if (!Array.isArray(value) || value.length > PLUGIN_DATASETS_MAX) {
        throw new Error(`${from} datasets must be a list of at most ${PLUGIN_DATASETS_MAX}.`);
    }
    const seen = new Set<string>();
    return value.map((item) => {
        if (!isRecord(item)) {
            throw new Error(`${from} dataset is not an object.`);
        }
        rejectUnknown(item, ['name', 'description', 'access', 'tables'], `${from} dataset`);
        const name = item.name;
        if (typeof name !== 'string' || !PLUGIN_DATASET_NAME.test(name)) {
            throw new Error(
                `${from} dataset ${String(name).slice(0, 64)}: a name is 1 to 63 letters, digits, _, - or ., starting with a letter or digit.`,
            );
        }
        if (seen.has(name.toLowerCase())) {
            throw new Error(`${from} datasets: ${name} is listed twice.`);
        }
        seen.add(name.toLowerCase());
        const access = item.access;
        if (access !== undefined && access !== 'read' && access !== 'write') {
            throw new Error(`${from} dataset ${name}: access is read or write.`);
        }
        const description = item.description;
        if (
            description !== undefined &&
            (typeof description !== 'string' || description.length > 500 || /[\r\n]/.test(description))
        ) {
            throw new Error(`${from} dataset ${name}: the description is one line of at most 500 characters.`);
        }
        return {
            name,
            ...(typeof description === 'string' && description.trim() ? { description: description.trim() } : {}),
            ...(access ? { access } : {}),
            ...(item.tables === undefined
                ? {}
                : {
                      tables: parseDatasetTables(
                          item.tables,
                          `${from} dataset ${name}`,
                          permissions,
                          access ?? 'write',
                      ),
                  }),
        };
    });
}

/**
 * A declared column's field setting (CB-451): `{ kind, label?,
 * ...settings }`, checked against the declared type as a person's save
 * is, so install shows it and every view of the data starts right. A
 * `person` or `people` field names users, which a plugin only sees with
 * `person:read`.
 */
function parseColumnField(
    value: unknown,
    column: { name: string; type: string; primaryKey: boolean },
    from: string,
    permissions: readonly string[],
): PluginDatasetField {
    if (!isRecord(value)) {
        throw new Error(`${from}: field is an object with a kind.`);
    }
    rejectUnknown(
        value,
        ['kind', 'label', 'options', 'currency', 'minorUnits', 'decimals', 'unit', 'dateFormat', 'allowSocios'],
        `${from} field:`,
    );
    const { kind, label, ...settings } = value;
    const check = checkFieldSetting(column, { kind, label, settings });
    if (!check.ok) {
        const problem = check.problems[0]!;
        throw new Error(`${from} field ${problem.path.replace(/^\$\.?/, '') || 'kind'}: ${problem.message}`);
    }
    if ((check.kind === 'person' || check.kind === 'people') && !permissions.includes(PLUGIN_PERSON_PERMISSION)) {
        throw new Error(
            `${from}: a ${check.kind} field holds people's ids, which needs the ${PLUGIN_PERSON_PERMISSION} permission.`,
        );
    }
    return {
        kind: check.kind,
        ...(check.label ? { label: check.label } : {}),
        ...check.settings,
    } as PluginDatasetField;
}

/** A dataset table or column name, as the data API takes it. */
const DATASET_IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]{0,62}$/;

/**
 * A declared dataset's `tables` (CB-369): their shape, so a bad manifest is
 * refused when it is read. The data space checks them again (reserved
 * names, keys) when install or enable makes them. An analytical table
 * (CB-387) declares `kind`, `partitionBy` and optionally `retainDays`, with
 * analytical column types and no keys, uniques, defaults or `history`.
 */
function parseDatasetTables(
    value: unknown,
    from: string,
    permissions: readonly string[],
    access: 'read' | 'write',
): PluginDatasetTable[] {
    if (!Array.isArray(value) || value.length > PLUGIN_DATASET_MAX_TABLES) {
        throw new Error(`${from} tables must be a list of at most ${PLUGIN_DATASET_MAX_TABLES}.`);
    }
    const seen = new Set<string>();
    return value.map((item) => {
        if (!isRecord(item)) {
            throw new Error(`${from} table is not an object.`);
        }
        const table = item.table;
        if (typeof table !== 'string' || !DATASET_IDENTIFIER.test(table) || /^sqlite_/i.test(table)) {
            throw new Error(`${from} table ${String(table).slice(0, 64)}: use letters, digits and _ (up to 63).`);
        }
        if (item.kind !== undefined && item.kind !== 'transactional' && item.kind !== 'analytical') {
            throw new Error(`${from} table ${table}: kind is transactional or analytical.`);
        }
        const analytical = item.kind === 'analytical';
        rejectUnknown(
            item,
            analytical
                ? ['table', 'kind', 'columns', 'partitionBy', 'retainDays', 'views']
                : ['table', 'kind', 'columns', 'history', 'views'],
            `${from} table`,
        );
        if (seen.has(table.toLowerCase())) {
            throw new Error(`${from} tables: ${table} is listed twice.`);
        }
        seen.add(table.toLowerCase());
        if (item.history !== undefined && typeof item.history !== 'boolean') {
            throw new Error(`${from} table ${table}: history is true or false.`);
        }
        if (!Array.isArray(item.columns) || !item.columns.length || item.columns.length > 100) {
            throw new Error(`${from} table ${table}: columns must be a list of 1 to 100.`);
        }
        const names = new Set<string>();
        const columns = item.columns.map((column): PluginDatasetColumn => {
            if (!isRecord(column)) {
                throw new Error(`${from} table ${table}: a column is not an object.`);
            }
            rejectUnknown(
                column,
                analytical
                    ? ['name', 'type', 'notNull', 'field']
                    : ['name', 'type', 'notNull', 'primaryKey', 'unique', 'default', 'field'],
                `${from} table ${table} column`,
            );
            if (typeof column.name !== 'string' || !DATASET_IDENTIFIER.test(column.name)) {
                throw new Error(
                    `${from} table ${table}: column ${String(column.name).slice(0, 64)} needs a name of letters, digits and _.`,
                );
            }
            if (analytical) {
                if (names.has(column.name.toLowerCase())) {
                    throw new Error(`${from} table ${table}: column ${column.name} is listed twice.`);
                }
                names.add(column.name.toLowerCase());
                if (column.name.startsWith('__')) {
                    throw new Error(`${from} table ${table}: column ${column.name} can't start with __.`);
                }
                if (column.type !== undefined && !analyticalColumnType(column.type)) {
                    throw new Error(
                        `${from} table ${table} column ${column.name}: the type is one of ${ANALYTICAL_COLUMN_TYPES.join(', ')} or DECIMAL(p,s).`,
                    );
                }
            } else if (
                column.type !== undefined &&
                (typeof column.type !== 'string' || !(COLUMN_TYPES as readonly string[]).includes(column.type))
            ) {
                throw new Error(
                    `${from} table ${table} column ${column.name}: the type is one of ${COLUMN_TYPES.join(', ')}.`,
                );
            }
            for (const flag of ['notNull', 'primaryKey', 'unique'] as const) {
                if (column[flag] !== undefined && typeof column[flag] !== 'boolean') {
                    throw new Error(`${from} table ${table} column ${column.name}: ${flag} is true or false.`);
                }
            }
            const fallback = column.default;
            if (
                fallback !== undefined &&
                fallback !== null &&
                typeof fallback !== 'boolean' &&
                typeof fallback !== 'number' &&
                !(typeof fallback === 'string' && fallback.length <= 1000)
            ) {
                throw new Error(
                    `${from} table ${table} column ${column.name}: a default is a string, number, boolean or null.`,
                );
            }
            if (column.field !== undefined) {
                column.field = parseColumnField(
                    column.field,
                    {
                        name: column.name,
                        type: typeof column.type === 'string' ? column.type : 'TEXT',
                        primaryKey: column.primaryKey === true,
                    },
                    `${from} table ${table} column ${column.name}`,
                    permissions,
                );
            }
            return column as unknown as PluginDatasetColumn;
        });
        // Shared views (CB-451): only on a table the plugin writes.
        if (item.views !== undefined && access === 'read') {
            throw new Error(`${from} table ${table}: a read need declares no views; the dataset's writer does.`);
        }
        const views =
            item.views === undefined ? {} : { views: parsePluginTableViews(item.views, { table, columns }, from) };
        if (!analytical) {
            return {
                table,
                ...(item.kind === undefined ? {} : { kind: 'transactional' as const }),
                columns,
                ...(item.history === undefined ? {} : { history: item.history }),
                ...views,
            };
        }
        const partitionBy = item.partitionBy;
        if (!isRecord(partitionBy)) {
            throw new Error(`${from} table ${table}: an analytical table needs partitionBy { column, grain }.`);
        }
        rejectUnknown(partitionBy, ['column', 'grain'], `${from} table ${table} partitionBy`);
        const partition = columns.find(
            (column) =>
                typeof partitionBy.column === 'string' &&
                column.name.toLowerCase() === partitionBy.column.toLowerCase(),
        );
        const partitionType = typeof partition?.type === 'string' ? partition.type.trim().toUpperCase() : 'TEXT';
        if (!partition || !['DATE', 'TIMESTAMP'].includes(partitionType) || partition.notNull !== true) {
            throw new Error(
                `${from} table ${table}: partitionBy.column must be a NOT NULL DATE or TIMESTAMP column of the table.`,
            );
        }
        if (partitionBy.grain !== 'day' && partitionBy.grain !== 'month') {
            throw new Error(`${from} table ${table}: partitionBy.grain is day or month.`);
        }
        const retainDays = item.retainDays;
        if (
            retainDays !== undefined &&
            (!Number.isInteger(retainDays) ||
                (retainDays as number) < 1 ||
                (retainDays as number) > ANALYTICAL_RETAIN_DAYS_MAX)
        ) {
            throw new Error(
                `${from} table ${table}: retainDays is a whole number of days from 1 to ${ANALYTICAL_RETAIN_DAYS_MAX}.`,
            );
        }
        return {
            table,
            kind: 'analytical' as const,
            columns,
            partitionBy: { column: partition.name, grain: partitionBy.grain },
            ...(retainDays === undefined ? {} : { retainDays: retainDays as number }),
            ...views,
        };
    });
}

/** Whether a manifest's analytical column type is one the data space takes. */
function analyticalColumnType(raw: unknown) {
    if (typeof raw !== 'string') {
        return false;
    }
    const type = raw.trim().toUpperCase().replace(/\s+/g, '');
    if ((ANALYTICAL_COLUMN_TYPES as readonly string[]).includes(type)) {
        return true;
    }
    const decimal = ANALYTICAL_DECIMAL.exec(type);
    return !!decimal && Number(decimal[1]) >= 1 && Number(decimal[1]) <= 38 && Number(decimal[2]) <= Number(decimal[1]);
}

/**
 * A service plugin's `webhooks` (CB-370): public paths on its origin, each
 * an exact path (`PLUGIN_WEBHOOK_PATH`, listed once), `POST` by default or
 * `GET` for one OAuth callback at most, with an optional body limit (POST
 * only, up to `PLUGIN_WEBHOOK_BODY_MAX`) and rate (up to
 * `PLUGIN_WEBHOOK_PER_MINUTE_MAX`); at most `PLUGIN_WEBHOOKS_MAX`. A path
 * the plugin's entry also uses is refused: a page that needs a session
 * can't also be public.
 */
export function parseManifestWebhooks(value: unknown, from: string, entryPath = '/'): PluginWebhook[] {
    if (!Array.isArray(value) || value.length > PLUGIN_WEBHOOKS_MAX) {
        throw new Error(`${from} webhooks must be a list of at most ${PLUGIN_WEBHOOKS_MAX}.`);
    }
    const seen = new Set<string>();
    let gets = 0;
    return value.map((item) => {
        if (!isRecord(item)) {
            throw new Error(`${from} webhook is not an object.`);
        }
        rejectUnknown(item, ['path', 'method', 'maxBodyBytes', 'perMinute'], `${from} webhook`);
        const path = item.path;
        if (!pluginWebhookPath(path)) {
            throw new Error(
                `${from} webhook ${String(path).slice(0, 80)}: a path is 1 to 8 segments of letters, digits, _, -, ~ or ., none starting with ., with no trailing / and not under /__cb/.`,
            );
        }
        if (seen.has(path)) {
            throw new Error(`${from} webhooks: ${path} is listed twice.`);
        }
        seen.add(path);
        if (path === pluginEntryPathname(entryPath)) {
            throw new Error(`${from} webhook ${path} is the plugin's entry, which needs a session.`);
        }
        const method = item.method ?? 'POST';
        if (method !== 'POST' && method !== 'GET') {
            throw new Error(`${from} webhook ${path}: method must be POST or GET.`);
        }
        if (method === 'GET' && ++gets > 1) {
            throw new Error(`${from} webhooks: only one GET path (an OAuth callback) is allowed.`);
        }
        const maxBodyBytes = item.maxBodyBytes;
        if (maxBodyBytes !== undefined) {
            if (method === 'GET') {
                throw new Error(`${from} webhook ${path}: a GET path takes no body, so it has no maxBodyBytes.`);
            }
            if (
                typeof maxBodyBytes !== 'number' ||
                !Number.isInteger(maxBodyBytes) ||
                maxBodyBytes < 1 ||
                maxBodyBytes > PLUGIN_WEBHOOK_BODY_MAX
            ) {
                throw new Error(
                    `${from} webhook ${path}: maxBodyBytes is a whole number from 1 to ${PLUGIN_WEBHOOK_BODY_MAX}.`,
                );
            }
        }
        const perMinute = item.perMinute;
        if (
            perMinute !== undefined &&
            (typeof perMinute !== 'number' ||
                !Number.isInteger(perMinute) ||
                perMinute < 1 ||
                perMinute > PLUGIN_WEBHOOK_PER_MINUTE_MAX)
        ) {
            throw new Error(
                `${from} webhook ${path}: perMinute is a whole number from 1 to ${PLUGIN_WEBHOOK_PER_MINUTE_MAX}.`,
            );
        }
        return {
            path,
            method,
            ...(maxBodyBytes !== undefined ? { maxBodyBytes } : {}),
            ...(perMinute !== undefined ? { perMinute } : {}),
        };
    });
}

/**
 * A manifest's `pages` (factory-292): an embed's pages that show one of its
 * own dataset views. Their shape is checked here and refuses the manifest
 * like any other field; whether each view names a declared need, table and
 * view key is not: a page that doesn't is invalid on its own
 * (`pluginPageProblem`), warned about here and shown as such at its address,
 * and the rest of the plugin works.
 */
export function parseManifestPages(value: unknown, row: Record<string, unknown>, from: string): PluginPage[] {
    if (row.display !== 'embed') {
        throw new Error(`${from} pages are for an embed; a tab plugin's pages aren't in the workspace.`);
    }
    if (!Array.isArray(value) || value.length === 0 || value.length > PLUGIN_PAGES_MAX) {
        throw new Error(`${from} pages must be a list of 1 to ${PLUGIN_PAGES_MAX} pages.`);
    }
    const routes = isRecord(row.bridge) && row.bridge.routes === true;
    const hooks = new Set(
        (Array.isArray(row.webhooks) ? row.webhooks : []).flatMap((hook) =>
            isRecord(hook) && typeof hook.path === 'string' ? [hook.path] : [],
        ),
    );
    const seen = new Set<string>();
    return value.map((item, index) => {
        const at = `${from} pages[${index}]`;
        if (!isRecord(item)) {
            throw new Error(
                `${at} must be an object, such as { "path": "/backlog", "title": "Backlog", "view": { … } }.`,
            );
        }
        rejectUnknown(item, ['path', 'title', 'view'], at);
        const { path, title, view } = item;
        if (!pluginPagePath(path)) {
            throw new Error(
                `${at} path must be / or segments of letters, digits, _, ., ~ or - (no . or .., no trailing /), not under /__cb/.`,
            );
        }
        if (seen.has(path)) {
            throw new Error(`${from} pages: ${path} is listed twice.`);
        }
        seen.add(path);
        if (path !== '/' && !routes) {
            throw new Error(`${at} path ${path} needs bridge.routes: without it the plugin's address is / only.`);
        }
        if (hooks.has(path)) {
            throw new Error(`${at} path ${path} is a webhook, which is never a page.`);
        }
        if (!plainLineOk(title, PLUGIN_PAGE_TITLE_MAX)) {
            throw new Error(`${at} title must be 1 to ${PLUGIN_PAGE_TITLE_MAX} characters of plain text.`);
        }
        if (!isRecord(view)) {
            throw new Error(`${at} view must be { "dataset", "table", "view" }.`);
        }
        rejectUnknown(view, ['dataset', 'table', 'view', 'empty'], `${at} view`);
        // Each name by the rule its own declaration follows: a dataset need's
        // name, a table's identifier (which may start with _) and a view's key.
        const rules = { dataset: PLUGIN_DATASET_NAME, table: DATASET_IDENTIFIER, view: PLUGIN_VIEW_KEY } as const;
        for (const key of ['dataset', 'table', 'view'] as const) {
            const name = view[key];
            if (typeof name !== 'string' || !rules[key].test(name)) {
                throw new Error(`${at} view.${key} must name the plugin's own declared ${key}.`);
            }
        }
        let empty: PluginPage['view']['empty'];
        if (view.empty !== undefined) {
            if (!isRecord(view.empty)) {
                throw new Error(`${at} view.empty must be { "title", "body" }.`);
            }
            rejectUnknown(view.empty, ['title', 'body'], `${at} view.empty`);
            if (!plainLineOk(view.empty.title, PLUGIN_PAGE_TITLE_MAX)) {
                throw new Error(
                    `${at} view.empty.title must be 1 to ${PLUGIN_PAGE_TITLE_MAX} characters of plain text.`,
                );
            }
            if (view.empty.body !== undefined && !plainLineOk(view.empty.body, PLUGIN_PAGE_BODY_MAX)) {
                throw new Error(`${at} view.empty.body must be 1 to ${PLUGIN_PAGE_BODY_MAX} characters of plain text.`);
            }
            empty = {
                title: view.empty.title,
                ...(view.empty.body !== undefined ? { body: view.empty.body as string } : {}),
            };
        }
        return {
            path,
            title,
            view: {
                dataset: view.dataset as string,
                table: view.table as string,
                view: view.view as string,
                ...(empty ? { empty } : {}),
            },
        };
    });
}

/**
 * A manifest's `hostAccess`: what the plugin may use of the host workspace
 * as itself. Closed: only `issues`, one of `PLUGIN_ISSUES_ACCESS`, and
 * nothing else; an empty object asks for nothing and is left out.
 */
export function parseManifestHostAccess(value: unknown, from: string): PluginHostAccess | undefined {
    if (!isRecord(value)) {
        throw new Error(`${from} hostAccess must be an object, such as { "issues": "read" }.`);
    }
    rejectUnknown(value, ['issues'], `${from} hostAccess`);
    const issues = value.issues;
    if (issues === undefined) {
        return undefined;
    }
    if (typeof issues !== 'string' || !(PLUGIN_ISSUES_ACCESS as readonly string[]).includes(issues)) {
        throw new Error(`${from} hostAccess.issues must be one of ${PLUGIN_ISSUES_ACCESS.join(', ')}.`);
    }
    return { issues: issues as PluginIssuesAccess };
}

/**
 * Checks a catalog manifest. `warn` hears deprecations that still load:
 * `service.secrets` (Swarm secrets in a manifest) is read for one release
 * after Socio Secrets, then refused.
 */
export function parseManifest(
    value: unknown,
    from: string,
    warn: (line: string) => void = (line) => console.warn(line),
): PluginManifest {
    if (!isRecord(value)) {
        throw new Error(`${from} is not a plugin manifest.`);
    }
    rejectUnknown(value, MANIFEST_KEYS, from);
    rejectBanned(value, from);
    const minSocio = manifestMinSocio(value, from);
    const row = value as unknown as Partial<PluginManifest> & {
        service?: Record<string, unknown>;
    };
    if (typeof row.id !== 'string' || !PLUGIN_ID.test(row.id)) {
        throw new Error(`${from} has a plugin id Socio cannot route.`);
    }
    for (const key of ['name', 'version', 'author', 'description'] as const) {
        if (typeof row[key] !== 'string' || !row[key]) {
            throw new Error(`${from} needs a ${key}.`);
        }
    }
    if (row.display !== 'tab' && row.display !== 'embed') {
        throw new Error(`${from} display must be tab or embed.`);
    }
    if (!Array.isArray(row.permissions) || row.permissions.some((item) => typeof item !== 'string')) {
        throw new Error(`${from} permissions must be a list of strings.`);
    }
    if (row.entry !== undefined) {
        if (!isRecord(row.entry)) {
            throw new Error(`${from} entry must be an object.`);
        }
        rejectUnknown(row.entry, ['path'], `${from} entry`);
    }
    const path = row.entry?.path ?? '/';
    if (typeof path !== 'string' || !path.startsWith('/') || path.startsWith('//')) {
        throw new Error(`${from} entry path must start with /.`);
    }
    if (row.icon !== undefined && (typeof row.icon !== 'string' || row.icon.length > 64)) {
        throw new Error(`${from} icon must be a short name, not a URL.`);
    }
    if (row.mcp !== undefined) {
        if (!isRecord(row.mcp)) {
            throw new Error(`${from} mcp must be an object.`);
        }
        rejectUnknown(row.mcp, ['tools'], `${from} mcp`);
        if (!Array.isArray(row.mcp.tools)) {
            throw new Error(`${from} mcp.tools must be a list.`);
        }
        for (const tool of row.mcp.tools) {
            if (!isRecord(tool)) {
                throw new Error(`${from} tool is not an object.`);
            }
            rejectUnknown(tool, ['name', 'description', 'scope'], `${from} tool`);
            if (typeof tool.name !== 'string' || !PLUGIN_TOOL_NAME.test(tool.name)) {
                throw new Error(`${from} tool ${String(tool.name)} has a bad name.`);
            }
            if (typeof tool.description !== 'string' || !tool.description) {
                throw new Error(`${from} tool ${tool.name} needs a description.`);
            }
            if (typeof tool.scope !== 'string' || !row.permissions.includes(tool.scope)) {
                throw new Error(
                    `${from} tool ${tool.name} asks for ${String(tool.scope)}, which the plugin does not request.`,
                );
            }
        }
    }
    if (row.audience !== undefined && !(PLUGIN_AUDIENCES as readonly unknown[]).includes(row.audience)) {
        throw new Error(`${from} audience must be admins or members.`);
    }
    if (row.bridge !== undefined) {
        if (!isRecord(row.bridge)) {
            throw new Error(`${from} bridge must be an object.`);
        }
        rejectUnknown(row.bridge, ['open', 'openAnyHttps', 'routes', 'query', 'frame'], `${from} bridge`);
        const { open, openAnyHttps, routes, query, frame } = row.bridge as {
            open?: unknown;
            openAnyHttps?: unknown;
            routes?: unknown;
            query?: unknown;
            frame?: unknown;
        };
        if (open !== undefined) {
            if (!Array.isArray(open) || open.length > 20) {
                throw new Error(`${from} bridge.open must be a list of at most 20 URLs.`);
            }
            for (const entry of open) {
                if (!bridgeOpenRule(entry)) {
                    throw new Error(
                        `${from} bridge.open entry ${String(entry)} must be an https URL with a host and a path, and no port, query or fragment.`,
                    );
                }
            }
        }
        if (openAnyHttps !== undefined && typeof openAnyHttps !== 'boolean') {
            throw new Error(`${from} bridge.openAnyHttps must be true or false.`);
        }
        if (openAnyHttps === true && row.display !== 'embed') {
            throw new Error(`${from} bridge.openAnyHttps is for an embed; a tab plugin opens its own links.`);
        }
        if (routes !== undefined && typeof routes !== 'boolean') {
            throw new Error(`${from} bridge.routes must be true or false.`);
        }
        if (query !== undefined && typeof query !== 'boolean') {
            throw new Error(`${from} bridge.query must be true or false.`);
        }
        if (query === true && row.display !== 'embed') {
            throw new Error(`${from} bridge.query is for an embed; a tab plugin's pages aren't in the workspace.`);
        }
        if (frame !== undefined) {
            parseBridgeFrame(frame, row, from);
        }
    }
    // Only a plugin this build ships may run inside Socio (bundled mode).
    if (!isRecord(row.service)) {
        throw new Error(`${from} needs a service.`);
    }
    rejectUnknown(row.service, SERVICE_KEYS, `${from} service`);
    if (row.service.build !== undefined) {
        throw new Error(`${from} cannot ask for a Docker build. Pin a prebuilt image digest.`);
    }
    if (typeof row.service.image !== 'string' || !PINNED_IMAGE.test(row.service.image)) {
        throw new Error(`${from} image must be name@sha256:<64 hex digits>. A tag is not a pin.`);
    }
    if (row.service.volumes !== undefined) {
        if (!Array.isArray(row.service.volumes)) {
            throw new Error(`${from} volumes must be a list.`);
        }
        for (const volume of row.service.volumes) {
            if (!isRecord(volume)) {
                throw new Error(`${from} volume is not an object.`);
            }
            rejectUnknown(volume, ['name', 'mount', 'shared', 'driver', 'ephemeral'], `${from} volume`);
            if (volume.type !== undefined || volume.source !== undefined) {
                throw new Error(`${from} volumes are named volumes. Bind mounts and host paths are refused.`);
            }
        }
    }
    if (row.service.backup !== undefined) {
        if (!isRecord(row.service.backup)) {
            throw new Error(`${from} service.backup must be { protocol, schema }.`);
        }
        rejectUnknown(row.service.backup, ['protocol', 'schema'], `${from} service.backup`);
    }
    if (row.config !== undefined) {
        if (!isRecord(row.config)) {
            throw new Error(`${from} config must be an object.`);
        }
        let derived = 0;
        for (const [key, field] of Object.entries(row.config)) {
            if (!isRecord(field)) {
                throw new Error(`${from} config ${key} is not an object.`);
            }
            // Bounded, so the origins they derive always fit in PLUGIN_CONFIG.
            if (field.defaultFrom !== undefined) {
                derived += 1;
                if (key.length > PLUGIN_CONFIG_DEFAULT_FROM_KEY_MAX) {
                    throw new Error(
                        `${from} config ${key}: a defaultFrom setting's name is at most ${PLUGIN_CONFIG_DEFAULT_FROM_KEY_MAX} characters.`,
                    );
                }
                if (derived > PLUGIN_CONFIG_DEFAULT_FROM_FIELDS) {
                    throw new Error(
                        `${from} config: at most ${PLUGIN_CONFIG_DEFAULT_FROM_FIELDS} settings may declare defaultFrom.`,
                    );
                }
            }
            rejectUnknown(
                field,
                ['description', 'default', 'type', 'options', 'required', 'min', 'max', 'pattern', 'defaultFrom'],
                `${from} config ${key}`,
            );
            const problem = pluginConfigFieldProblem(field);
            if (problem) {
                throw new ManifestSettingError(`${from} config ${key}: ${problem.message}`, {
                    key,
                    code: problem.code,
                    params: problem.params,
                    ...(problem.value ? { value: { code: problem.value.code, params: problem.value.params } } : {}),
                });
            }
        }
    }
    const delegation = row.delegation === undefined ? undefined : parseDelegation(row.delegation, from);
    const service = row.service as unknown as PluginServiceSpec;
    // A `fromConfig` egress entry names one of these url settings (CB-441).
    checkServiceSpec(service, { config: (row.config ?? {}) as Record<string, PluginConfigField> });
    const secrets = row.secrets === undefined ? undefined : parseManifestSecrets(row.secrets, from, service.env ?? {});
    const datasets =
        row.datasets === undefined ? undefined : parseManifestDatasets(row.datasets, from, row.permissions);
    const webhooks = row.webhooks === undefined ? undefined : parseManifestWebhooks(row.webhooks, from, path);
    const hostAccess = row.hostAccess === undefined ? undefined : parseManifestHostAccess(row.hostAccess, from);
    const pages = row.pages === undefined ? undefined : parseManifestPages(row.pages, value, from);
    // A page whose view names nothing the plugin declares is invalid on its own (factory-292).
    for (const problem of pages ? pluginPageProblems({ datasets, pages }) : []) {
        warn(
            `${from}: plugin ${row.id} ${problem.reason} That page shows ${problem.code}; the rest of the plugin works.`,
        );
    }
    // CB-527: read at install and update, never fetched; rendered sanitized.
    const releaseNotes =
        row.releaseNotes === undefined ? undefined : parsePluginReleaseNotes(row.releaseNotes, from, row.version!);
    if (service.secrets?.length) {
        warn(
            `${from}: plugin ${row.id} sets service.secrets, which is deprecated: declare secrets and read them with socio.secrets (Socio Secrets). Swarm secrets in a manifest are mounted for one more release.`,
        );
    }
    // CB-458: state on a plugin's own volumes. Warned for one minor release,
    // then refused; private storage is warned while declared.
    const stateful = statefulVolumes(service).map((volume) => volume.name);
    for (const warning of pluginStorageWarnings(service)) {
        warn(
            warning.kind === 'not_backed_up'
                ? `${from}: plugin ${row.id} keeps data on volume(s) ${stateful.join(', ')} without service.backup. ${warning.message}: declare service.backup, or mark a cache volume ephemeral.`
                : `${from}: plugin ${row.id} keeps data on volume(s) ${stateful.join(', ')}. ${warning.message}.`,
        );
    }
    return {
        id: row.id,
        name: row.name!,
        version: row.version!,
        author: row.author!,
        description: row.description!,
        ...(row.icon ? { icon: row.icon } : {}),
        entry: { path },
        display: row.display,
        permissions: row.permissions,
        ...(row.mcp ? { mcp: { tools: row.mcp.tools } } : {}),
        ...(row.config ? { config: row.config } : {}),
        ...(row.audience ? { audience: row.audience as PluginAudience } : {}),
        ...(row.bridge ? { bridge: bridgeSpec(row.bridge as PluginBridgeSpec) } : {}),
        service,
        ...(delegation ? { delegation } : {}),
        ...(secrets?.length ? { secrets } : {}),
        ...(datasets?.length ? { datasets } : {}),
        ...(webhooks?.length ? { webhooks } : {}),
        ...(releaseNotes ? { releaseNotes } : {}),
        ...(hostAccess ? { hostAccess } : {}),
        ...(pages ? { pages } : {}),
        ...(minSocio ? { minSocio } : {}),
    };
}

const DELEGATION_ACTION = /^[A-Za-z][A-Za-z0-9_.:-]{0,79}$/;
const DELEGATION_TIERS = ['read', 'write', 'consequential', 'admin'] as const;

/**
 * A service plugin's socio-access contract (CB-232). Closed: no
 * scopes of its own and no `ownerColumn`. A `consequential` action is
 * taken: the plugin asks for its approval at
 * `/api/plugins/<id>/actor/approvals`, as an app does. `data:` names are
 * Socio's data operations, never a plugin's. `admin` stays the admins' own
 * (`admin_tier`: never a socio's).
 */
function parseDelegation(value: unknown, from: string): PluginDelegation {
    if (!isRecord(value)) {
        throw new Error(`${from} delegation must be an object.`);
    }
    rejectUnknown(value, ['contract', 'actions', 'public', 'alwaysAsk'], `${from} delegation`);
    if (value.contract !== 1) {
        throw new Error(`${from} delegation.contract must be 1.`);
    }
    if (!isRecord(value.actions)) {
        throw new Error(`${from} delegation.actions must be an object.`);
    }
    const actions: PluginDelegation['actions'] = {};
    const entries = Object.entries(value.actions);
    if (entries.length > 200) {
        throw new Error(`${from} delegation lists more than 200 actions.`);
    }
    for (const [name, tier] of entries) {
        if (!DELEGATION_ACTION.test(name)) {
            throw new Error(`${from} delegation action ${name} has a bad name.`);
        }
        if (name.startsWith('data:')) {
            throw new Error(
                `${from} delegation action ${name}: names starting with data: are reserved for Socio’s data operations.`,
            );
        }
        if (!(DELEGATION_TIERS as readonly unknown[]).includes(tier)) {
            throw new Error(`${from} delegation action ${name} must be read, write, consequential or admin.`);
        }
        actions[name] = tier as PluginDelegation['actions'][string];
    }
    const publicPaths = value.public;
    if (
        publicPaths !== undefined &&
        (!Array.isArray(publicPaths) ||
            publicPaths.length > 20 ||
            publicPaths.some((path) => typeof path !== 'string' || !path.startsWith('/') || path.length > 200))
    ) {
        throw new Error(`${from} delegation.public must be at most 20 paths starting with /.`);
    }
    if (value.alwaysAsk !== undefined && typeof value.alwaysAsk !== 'boolean') {
        throw new Error(`${from} delegation.alwaysAsk must be true or false.`);
    }
    return {
        contract: 1,
        actions,
        ...(publicPaths ? { public: [...(publicPaths as string[])] } : {}),
        ...(value.alwaysAsk === true ? { alwaysAsk: true } : {}),
    };
}

/** A Socio release, `MAJOR.MINOR.PATCH`, as `minSocio` and the build's version are written. */
const SOCIO_RELEASE = /^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/;

/** -1, 0 or 1: how release `a` compares to release `b` (both `SOCIO_RELEASE`). */
function compareReleases(a: string, b: string) {
    const left = a.split('.').map(Number);
    const right = b.split('.').map(Number);
    for (let i = 0; i < 3; i++) {
        if (left[i] !== right[i]) {
            return left[i]! < right[i]! ? -1 : 1;
        }
    }
    return 0;
}

/**
 * A manifest's `minSocio`, read from the raw entry: the oldest Socio
 * release that may offer it, `MAJOR.MINOR.PATCH` (`"0.69.0"`). Undefined
 * when it sets none; throws when it isn't a release.
 */
function manifestMinSocio(value: Record<string, unknown>, from: string) {
    const minSocio = value.minSocio;
    if (minSocio === undefined) {
        return undefined;
    }
    if (typeof minSocio !== 'string' || !SOCIO_RELEASE.test(minSocio)) {
        throw new Error(`${from} minSocio must be a Socio release such as 0.69.0.`);
    }
    return minSocio;
}

/**
 * Why a catalog's entry is not offered (`parseCatalogDocument`): it needs a
 * newer Socio (`needs_socio`, from its `minSocio`), it doesn't parse on
 * this build (`invalid`: an unknown or banned field, a bad value, or a URL
 * catalog listing a plugin this build ships), or an earlier catalog offers
 * the same plugin (`duplicate`, `mergeCatalogs`). Shown on the Plugins page
 * and logged once; never a secret.
 */
export interface CatalogProblem {
    /** The catalog: a file's path, a URL catalog's host, or a bundled plugin's id. */
    catalog: string;
    /** The entry's place in the file's `plugins`, from 1. */
    entry: number;
    /** Its plugin id, when it has one Socio can route. */
    id?: string;
    /**
     * `duplicate` (socio-7): a later catalog's copy of a plugin an earlier
     * one offers; `offeredFrom` names that one. `approval` (socio-146): an
     * approved update this build doesn't accept, or one in a catalog that
     * may not approve (a URL catalog); `entry` is its place in
     * `approvedUpdates` (0 for the list as a whole).
     */
    kind: 'needs_socio' | 'invalid' | 'duplicate' | 'approval';
    /** `needs_socio`: the release it needs. */
    minSocio?: string;
    /** `duplicate`: the catalog whose copy is offered. */
    offeredFrom?: string;
    /** The catalog's id in the catalogs' state (`PluginCatalogs`), when it has one. */
    catalogId?: string;
    /** In English, for the log and the page. */
    reason: string;
    /**
     * `invalid` for one of its settings: that setting's problem by code, for
     * the page to translate. Only when `reason` came out whole (nothing
     * redacted or cut), so it names nothing `reason` doesn't.
     */
    setting?: CatalogSettingProblem;
}

/**
 * A skipped entry's setting that isn't well formed (`pluginConfigFieldProblem`):
 * its key, and what is wrong with it by code, so the Plugins page says it in
 * the reader's language (`plugins.config:manifest.<code>`).
 */
export interface CatalogSettingProblem {
    key: string;
    code: PluginConfigFieldProblemCode;
    params: PluginConfigProblemParams;
    /** `default-does-not-fit`: why the default doesn't fit its own type. */
    value?: { code: PluginConfigProblemCode; params: PluginConfigProblemParams };
}

/** A manifest refused for one of its settings: the English, and the setting's problem by code. */
export class ManifestSettingError extends Error {
    constructor(
        message: string,
        readonly setting: CatalogSettingProblem,
    ) {
        super(message);
    }
}

/** A problem's reason as the log and the page get it: redacted, at most 300 characters. */
const problemReason = (text: string) => redactAppLog(text).slice(0, 300);

/** What `readCatalog` hears: the running build's version (`releases.json`, else package.json). */
export interface CatalogOptions {
    /**
     * The running Socio's version. An entry with a `minSocio` above it is
     * skipped; unknown (or not a release), every entry with a `minSocio` is.
     */
    socioVersion?: string;
}

/** One catalog's entries as this build reads them: its manifests in order, and the entries it skips. */
export interface CatalogEntries {
    manifests: PluginManifest[];
    /** Each manifest's place in the document's `plugins`, from 1 (skipped entries keep their numbers). */
    positions: number[];
    problems: CatalogProblem[];
    /**
     * The updates the document approves (socio-146), each with its place in
     * `approvedUpdates`: read from `file:` catalogs only.
     */
    approvals?: Array<PluginUpdateApproval & { entry: number }>;
}

/**
 * One catalog document's entries (`{ plugins: [...] }`), as `label` names
 * the catalog. One entry a newer Socio wrote is skipped with a problem, and
 * the rest are read. Its `minSocio` is read first, before any other field
 * is checked, so a build too old for an entry says so instead of naming a
 * field it doesn't know. A skipped entry is never offered, so a banned
 * field is never accepted that way. An entry for a plugin this build ships
 * throws (`shipped: 'refuse'`, a file: the deployment's mistake, the same on
 * every build) or is skipped as a problem (`'skip'`, a URL catalog, which
 * another party may publish). Throws when there is no `plugins` list.
 */
export function parseCatalogDocument(
    parsed: unknown,
    label: string,
    options: {
        socioVersion?: string;
        shipped: 'refuse' | 'skip';
        /**
         * `read` an operator's file's approved updates (socio-146); `ignore`
         * them in a catalog that may not approve (a URL catalog), with a
         * problem. `ignore` unless set.
         */
        approvals?: 'read' | 'ignore';
    },
): CatalogEntries {
    const plugins = (parsed as { plugins?: unknown } | null)?.plugins;
    if (!Array.isArray(plugins)) {
        throw new Error(`${label} must be { plugins: [...] }.`);
    }
    const approved = readApprovals(parsed as Record<string, unknown>, label, options.approvals ?? 'ignore');
    const build = options.socioVersion && SOCIO_RELEASE.test(options.socioVersion) ? options.socioVersion : undefined;
    const manifests: PluginManifest[] = [];
    const positions: number[] = [];
    const problems: CatalogProblem[] = [];
    plugins.forEach((item: unknown, index) => {
        const raw = isRecord(item) ? item : undefined;
        const id = typeof raw?.id === 'string' && PLUGIN_ID.test(raw.id) ? raw.id : undefined;
        const problem = { catalog: label, entry: index + 1, ...(id ? { id } : {}) };
        // Checked before the entry's own: listing a plugin this build
        // ships is a mistake whatever the entry says.
        if (id && Object.hasOwn(bundledPlugins, id)) {
            if (options.shipped === 'refuse') {
                throw new Error(`${label} lists ${id}, which this build already ships. Use bundled:${id}.`);
            }
            problems.push({
                ...problem,
                kind: 'invalid',
                reason: problemReason(`Entry ${index + 1} (${id}): this build already ships ${id}.`),
            });
            return;
        }
        let manifest: PluginManifest;
        try {
            const minSocio = raw && manifestMinSocio(raw, label);
            if (minSocio && (!build || compareReleases(build, minSocio) < 0)) {
                problems.push({
                    ...problem,
                    kind: 'needs_socio',
                    minSocio,
                    reason: problemReason(
                        `Entry ${index + 1}${id ? ` (${id})` : ''} of ${label} needs Socio ${minSocio} or later; this build is ${build ?? 'of an unknown version'}.`,
                    ),
                });
                return;
            }
            manifest = parseManifest(item, label);
        } catch (error) {
            const why = error instanceof Error ? error.message : 'it is not a plugin manifest.';
            const text = `Entry ${index + 1}${id ? ` (${id})` : ''}: ${why}`;
            const reason = problemReason(text);
            problems.push({
                ...problem,
                kind: 'invalid',
                reason,
                ...(error instanceof ManifestSettingError && reason === text ? { setting: error.setting } : {}),
            });
            return;
        }
        manifests.push(manifest);
        positions.push(index + 1);
    });
    problems.push(...approved.problems);
    return { manifests, positions, problems, ...(approved.approvals ? { approvals: approved.approvals } : {}) };
}

/**
 * A catalog document's approved updates (socio-146), and a problem for
 * each one it doesn't accept. In a catalog that may not approve, one
 * problem says the list is ignored.
 */
function readApprovals(
    document: Record<string, unknown>,
    label: string,
    mode: 'read' | 'ignore',
): { approvals?: Array<PluginUpdateApproval & { entry: number }>; problems: CatalogProblem[] } {
    const value = document[APPROVED_UPDATES_KEY];
    if (value === undefined) {
        return { problems: [] };
    }
    if (mode === 'ignore') {
        return {
            problems: [
                {
                    catalog: label,
                    entry: 0,
                    kind: 'approval',
                    reason: problemReason(
                        `${label} lists approved updates, which only a catalog file on the server may; they are ignored.`,
                    ),
                },
            ],
        };
    }
    const { approvals, problems } = parseUpdateApprovals(value);
    return {
        approvals,
        problems: problems.map((problem) => ({
            catalog: label,
            entry: problem.entry,
            ...(problem.id ? { id: problem.id } : {}),
            kind: 'approval' as const,
            reason: problemReason(problem.reason),
        })),
    };
}

/**
 * A file catalog's entries (`parseCatalogDocument`). A file that can't be
 * read, isn't JSON or has no `plugins` list refuses to boot, as does an
 * entry for a plugin this build ships.
 */
export function readCatalogFile(path: string, options: CatalogOptions = {}): CatalogEntries {
    let parsed: unknown;
    try {
        parsed = JSON.parse(readFileSync(path, 'utf8')) as unknown;
    } catch {
        throw new Error(`Could not read the plugin catalog ${path}.`);
    }
    return parseCatalogDocument(parsed, path, {
        socioVersion: options.socioVersion,
        shipped: 'refuse',
        approvals: 'read',
    });
}

/** `readCatalog`'s options: the build's version, and what a URL catalog offers now (its last good copy, say). */
export type ReadCatalogOptions = CatalogOptions & {
    url?: (ref: Extract<CatalogRef, { kind: 'url' }>) => CatalogEntries | undefined;
};

/** One catalog's part in `mergeCatalogs`: its label, and its entries as read (none when it offers nothing now). */
export interface CatalogPart {
    /** The catalog's id in `PluginCatalogs` (pinned `env-<n>`, or an admin catalog's), when it has one. */
    id?: string;
    label: string;
    manifests: readonly PluginManifest[];
    /** Each manifest's entry number in its document (`CatalogEntries.positions`); its index from 1 when unset. */
    positions?: readonly number[];
}

/**
 * The offers of several catalogs, in precedence order (socio-7): on a
 * duplicate plugin id the first catalog's copy is offered, and each later
 * copy is a `duplicate` problem of its catalog ("also listed in X; the copy
 * from Y is offered"). Answers each offer's catalog too.
 */
export function mergeCatalogs(parts: readonly CatalogPart[]) {
    const offers = new Map<string, PluginManifest>();
    const sources = new Map<string, number>();
    const duplicates: CatalogProblem[] = [];
    parts.forEach((part, partIndex) => {
        part.manifests.forEach((manifest, index) => {
            const entry = part.positions?.[index] ?? index + 1;
            const first = sources.get(manifest.id);
            if (first === undefined) {
                offers.set(manifest.id, manifest);
                sources.set(manifest.id, partIndex);
                return;
            }
            // `bundled:<id>` listed twice: the same manifest, nothing to say.
            if (offers.get(manifest.id) === manifest) {
                return;
            }
            const winner = parts[first]!.label;
            duplicates.push({
                catalog: part.label,
                ...(part.id ? { catalogId: part.id } : {}),
                entry,
                id: manifest.id,
                kind: 'duplicate',
                offeredFrom: winner,
                reason: problemReason(
                    `${manifest.id} is also listed in ${winner}; the copy from ${winner} is offered.`,
                ),
            });
        });
    });
    return { offers, sources, duplicates };
}

/** One log line for a catalog's later copy of a plugin another catalog offers. */
export const catalogDuplicateLine = (problem: CatalogProblem) =>
    `Plugins: ${problem.catalog} also lists ${problem.id}. ${problem.reason}`;

/**
 * The manifests this instance may offer from bundled and file catalogs,
 * the entries it skips, and the later copies of a plugin an earlier catalog
 * already offers (`mergeCatalogs`: the first catalog listed wins). Bundled
 * ids always use the built-in manifest. A file that can't be read, isn't
 * JSON or has no `plugins` list still refuses to boot, as does an entry for
 * a plugin this build ships (`readCatalogFile`). A URL catalog is fetched
 * by `PluginCatalogs`, never here: its offers are `options.url`'s, its last
 * good copy, when one is given, else none.
 */
export function readCatalog(refs: readonly CatalogRef[], options: ReadCatalogOptions = {}) {
    const parts: CatalogPart[] = [];
    const problems: CatalogProblem[] = [];
    for (const ref of refs) {
        if (ref.kind === 'bundled') {
            const plugin = bundledPlugins[ref.id];
            parts.push({ label: ref.id, manifests: plugin ? [plugin.manifest] : [] });
            continue;
        }
        const read = ref.kind === 'file' ? readCatalogFile(ref.path, options) : options.url?.(ref);
        parts.push({
            label: ref.kind === 'file' ? ref.path : catalogLabel(ref),
            manifests: read?.manifests ?? [],
            ...(read ? { positions: read.positions } : {}),
        });
        problems.push(...(read?.problems ?? []));
    }
    const { offers, duplicates } = mergeCatalogs(parts);
    return { offers, problems, duplicates };
}

/** `readCatalog`'s offers only: what this instance may install. */
export function loadCatalog(refs: readonly CatalogRef[], options: ReadCatalogOptions = {}) {
    return readCatalog(refs, options).offers;
}

/** One log line for a skipped catalog entry. */
export const catalogProblemLine = (problem: CatalogProblem) =>
    problem.kind === 'approval'
        ? `Plugins: ignored an approved update in ${problem.catalog}. ${problem.reason}`
        : `Plugins: skipped a catalog entry. ${problem.reason}${problem.kind === 'invalid' ? ' It may need a newer Socio; the plugin should set minSocio.' : ''}`;

/**
 * The per-plugin connected-agent scopes this instance may grant
 * (`plugins:<id>:read|write`, one per kind of tool), with plain words for
 * the consent screen: its catalog's. Fixed at boot, like the catalog.
 */
export function pluginOAuthScopes(
    refs: readonly CatalogRef[],
    options: ReadCatalogOptions & {
        /** Catalogs after `refs` (admins', from their last good copies, socio-7): the first copy of an id wins. */
        after?: readonly CatalogEntries[];
    } = {},
) {
    const scopes: string[] = [];
    const labels: Record<string, string> = {};
    const offers = loadCatalog(refs, options);
    for (const entries of options.after ?? []) {
        for (const manifest of entries.manifests) {
            if (!offers.has(manifest.id)) {
                offers.set(manifest.id, manifest);
            }
        }
    }
    for (const manifest of offers.values()) {
        for (const tool of manifest.mcp?.tools ?? []) {
            const scope = pluginScope(manifest.id, tool.scope);
            if (labels[scope]) {
                continue;
            }
            scopes.push(scope);
            labels[scope] = pluginScopeLabel(manifest.name, pluginPermissionAccess(tool.scope));
        }
    }
    return { scopes: scopes.sort(), labels };
}
