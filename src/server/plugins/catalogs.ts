/**
 * Several plugin catalogs per instance (socio-7): the operator's pinned
 * `PLUGIN_CATALOGS` first, in their order, then the catalogs admins add
 * (`plugin_catalogs`), in theirs. On a duplicate plugin id the first
 * catalog's copy is offered (`mergeCatalogs`).
 *
 * Bundled and file catalogs are read once, at boot; a broken file still
 * refuses it. URL catalogs are fetched without blocking boot, then every
 * `CATALOG_REFRESH_MS` and on an admin's refresh. Each one's last good copy
 * is kept in the data directory and read at boot, so a restart offers it at
 * once, and is offered while a fetch fails ("last good copy from …"). With
 * none, that catalog offers nothing and shows why; the others are not
 * affected. Every change of what is offered goes through `assemble`, the
 * path boot takes, so update detection and "no longer in the catalog" read
 * the same after a refresh as after a restart.
 *
 * Admin catalogs are offered only while the instance-host policy
 * (`PLUGIN_CATALOG_HOSTS`, `PLUGIN_CATALOG_DENY_HOSTS`) allows catalogs here
 * and `PLUGIN_CATALOG_SOURCES` lists their origin; otherwise their state says
 * why. Their token is a Socio Secret, by name, read at each fetch.
 */
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

import { transaction } from '@socio/data/open';
import { redactAppLog } from '@socio/foundation/apps/log-redact';
import { errorParamsOf } from '@socio/foundation/http/error-body';
import type { ErrorParams } from '@socio/shared/api-error';
import type { PluginManifest } from '@socio/shared/plugins/plugins';
import { SECRET_NAME, SECRET_NAME_HINT, SECRET_VALUE_MAX_BYTES } from '@socio/shared/workspace-secrets';

import { bundledPlugins } from './bundled.js';
import {
    cachedCatalogEntries,
    CatalogFetchError,
    fetchCatalogDocument,
    readCachedCatalog,
    removeCachedCatalog,
    writeCachedCatalog,
    type CatalogFetchCode,
} from './catalog-fetch.js';
import {
    catalogDuplicateLine,
    catalogLabel,
    catalogProblemLine,
    catalogSourceAllows,
    checkCatalogUrl,
    mergeCatalogs,
    parseCatalogDocument,
    readCatalogFile,
    type CatalogEntries,
    type CatalogPart,
    type CatalogProblem,
} from './catalog.js';
import type { CatalogRef, CatalogSources } from './contract.js';
import { SqlitePluginCatalogs, type AdminCatalogRow } from './infra/catalogs.js';
import type { FileUpdateApproval } from './update-approvals.js';

/** How often URL catalogs are fetched again. */
export const CATALOG_REFRESH_MS = 15 * 60_000;
/** The most catalogs admins may add. */
export const ADMIN_CATALOGS_MAX = 20;
/** Who reads an admin catalog's token from Socio Secrets, in the secrets' audit. */
export const CATALOG_SECRET_READER = 'system:plugin-catalogs';

/** Where an offer came from, for Discover's label (PR 2). */
export interface CatalogSource {
    catalogId: string;
    kind: CatalogRef['kind'];
    /** A bundled plugin's id, a file's name or a URL catalog's host. */
    label: string;
}

/**
 * One catalog's state, as the admin's Catalogs section shows it:
 * - `ok`: offered from its latest fetch (or, a file or bundled plugin, read at boot);
 * - `stale`: its latest fetch failed, and its last good copy (`lastGoodAt`) is offered;
 * - `failed`: no good copy, so it offers nothing (`reason`);
 * - `refused`: not offered by the operator's settings (`reason`);
 * - `pending`: not fetched yet, and no good copy kept.
 */
export type CatalogStateName = 'ok' | 'stale' | 'failed' | 'refused' | 'pending';

export interface CatalogStateView {
    id: string;
    kind: CatalogRef['kind'];
    /** `PLUGIN_CATALOGS`' (the operator's; admins can't remove it), else an admin's. */
    pinned: boolean;
    /** Its place in precedence, from 1: the first catalog listing a plugin is the one offered. */
    position: number;
    /** A bundled plugin's id, a file's name or a URL's host: never the full URL or a token. */
    label: string;
    state: CatalogStateName;
    /** Why it is `stale`, `failed` or `refused`, in English, redacted. */
    reason?: string;
    /** `reason` by code: a fetch's (`CatalogFetchCode`), or `host_refused`, `sources_unset`, `source_refused`. */
    code?: CatalogFetchCode | 'host_refused' | 'sources_unset' | 'source_refused';
    /** When its offered copy was fetched (ms), a URL catalog's. */
    lastGoodAt?: number;
    /** When it was last fetched, successfully or not (ms). */
    fetchedAt?: number;
    /** Whether a token is sent with its fetch. */
    authenticated: boolean;
    /** An admin catalog's token: the Socio Secret's name. */
    secretName?: string;
    /** The entries it lists that this build reads, before duplicates. */
    entries: number;
    /** Its skipped entries (`needs_socio`, `invalid`) and later copies of plugins an earlier catalog offers (`duplicate`). */
    problems: CatalogProblem[];
    /** An admin catalog's: who added it and when. */
    addedBy?: string;
    addedAt?: number;
}

/** Whether admins may add catalogs, else the code an add is refused with (`PluginCatalogs.adding`). */
export type CatalogAdding =
    | { allowed: true }
    | {
          allowed: false;
          code: 'plugins.catalog_host_refused' | 'plugins.catalog_sources_unset';
          params?: ErrorParams;
      };

/**
 * Why Socio Secrets refused a catalog's token (socio-7), as the add
 * answers it: a taken name as the catalogs' own code; any other coded
 * refusal (`workspace-secrets.limit` and the like) as it is, with its
 * status, code and params; anything else as one generic error, never
 * the runtime's.
 */
function secretRefusal(error: unknown, name: string) {
    const coded = error as { code?: unknown; status?: unknown; message?: unknown } | null;
    if (coded?.code === 'workspace-secrets.name_taken') {
        return new PluginCatalogError(
            `A Socio Secret named ${name} already exists; choose another name, or leave the token out to use that secret.`,
            409,
            'plugins.catalog_secret_exists',
            { name },
        );
    }
    if (
        typeof coded?.code === 'string' &&
        coded.code.startsWith('workspace-secrets.') &&
        typeof coded.status === 'number' &&
        [400, 403, 404, 409, 429].includes(coded.status)
    ) {
        return new PluginCatalogError(
            typeof coded.message === 'string' && coded.message ? coded.message : 'Socio Secrets refused the token.',
            coded.status as 400 | 403 | 404 | 409 | 429,
            coded.code,
            errorParamsOf(error),
        );
    }
    return new PluginCatalogError(
        'The catalog’s token couldn’t be saved as a Socio Secret, so the catalog wasn’t added.',
        500,
        'plugins.catalog_secret_failed',
    );
}

/** Saving an admin catalog's token as a Socio Secret, with the catalog (socio-7). */
export interface CatalogSecretWriter {
    /** Whether a workspace secret of that name exists. */
    has(name: string): boolean;
    /** Creates it as the admin's own; throws `workspace-secrets.name_taken` when the name is taken. */
    create(actor: string, input: { name: string; description: string; value: string }): Promise<{ id: string }>;
    /** Removes it again, when the catalog couldn't be saved. */
    remove(actor: string, id: string): Promise<void>;
}

/** A catalog request refused: its English, status and code (`plugins.<reason>`). */
export class PluginCatalogError extends Error {
    constructor(
        message: string,
        readonly status: 400 | 403 | 404 | 409 | 429 | 500,
        readonly code: string,
        readonly params?: ErrorParams,
    ) {
        super(message);
    }
}

/** What `PluginCatalogs` hands the service on each change: the offers and their problems. */
export interface AssembledCatalog {
    offers: Map<string, PluginManifest>;
    /** Skipped entries of the catalogs offered. */
    problems: CatalogProblem[];
    /** Later copies of plugins an earlier catalog offers. */
    duplicates: CatalogProblem[];
    sources: Map<string, CatalogSource>;
    /**
     * The updates approved for each offered plugin (socio-146): only by the
     * catalog file that offers it.
     */
    approvals: Map<string, FileUpdateApproval[]>;
}

export interface PluginCatalogsOptions {
    pinned: readonly CatalogRef[];
    socioVersion?: string;
    /** `PLUGIN_CATALOG_SOURCES`; none: admins can't add catalogs. */
    sources?: CatalogSources;
    /** Why the instance-host policy refuses catalogs here (`catalogHostRefusal`). */
    hostRefusal?: string;
    /** Where URL catalogs' last good copies are kept; none: not kept. */
    cacheDir?: string;
    /** Where a pinned catalog's `|ENV_NAME` token is read (default `process.env`). */
    env?: Record<string, string | undefined>;
    /** Reads an `ENV_NAME_FILE` (default the file system). */
    readFile?: (path: string) => string;
    fetch?: typeof fetch;
    /** For tests: the fetch's limit. */
    timeoutMs?: number;
    now?: () => number;
    log: (line: string) => void;
    onChange: (assembled: AssembledCatalog) => void;
}

interface UrlState {
    fetchedAt?: number;
    lastGood?: { fetchedAt: number; entries: CatalogEntries };
    error?: { reason: string; code: CatalogFetchCode };
}

/** One catalog in precedence order: a pinned ref, or an admin's row. */
type Listed =
    | { id: string; pinned: true; ref: CatalogRef }
    | { id: string; pinned: false; ref: Extract<CatalogRef, { kind: 'url' }>; row: AdminCatalogRow };

const urlKey = (id: string, url: string) => `${id} ${url}`;

export class PluginCatalogs {
    private repo: SqlitePluginCatalogs;
    /** Bundled and file catalogs, read at boot, by pinned id. */
    private fixed = new Map<string, CatalogEntries>();
    private urls = new Map<string, UrlState>();
    private admin: AdminCatalogRow[] = [];
    private adminStamp = '';
    private lastRefresh = 0;
    private chain: Promise<void> = Promise.resolve();
    private logged = new Set<string>();
    private secretRead?: (name: string) => string | undefined;
    private secretWrite?: CatalogSecretWriter;
    private assembled!: AssembledCatalog;
    /** Approvals for a plugin their own file doesn't offer (socio-146), for the catalogs' list. */
    private unoffered: CatalogProblem[] = [];

    constructor(
        private db: DatabaseSync,
        private options: PluginCatalogsOptions,
    ) {
        this.repo = new SqlitePluginCatalogs(db);
        options.pinned.forEach((ref, index) => {
            const id = `env-${index + 1}`;
            if (ref.kind === 'file') {
                // A broken file refuses boot, as before.
                this.fixed.set(id, readCatalogFile(ref.path, { socioVersion: options.socioVersion }));
            }
        });
        this.readAdmin();
        this.assemble();
    }

    /** The admin catalogs the policy offers, from their last good copies on disk (`adminCatalogEntries`). */
    adminEntries() {
        return adminCatalogEntries(this.db, this.options);
    }

    /** Admin catalogs' tokens: Socio Secrets, by name, read at each fetch. */
    useSecrets(read: (name: string) => string | undefined, write?: CatalogSecretWriter) {
        this.secretRead = read;
        this.secretWrite = write;
    }

    private now() {
        return this.options.now?.() ?? Date.now();
    }

    /**
     * Reads the admin catalogs again, then the last good copy of every URL
     * catalog with none in memory: one another runtime of the deploy added
     * (and fetched) since this one started offers its kept copy here too,
     * even while its fetch fails.
     */
    private readAdmin() {
        this.admin = this.repo.list();
        this.adminStamp = JSON.stringify(this.admin.map((row) => [row.id, row.position, row.url, row.secretName]));
        for (const item of this.listed()) {
            if (item.ref.kind === 'url' && !this.urls.get(urlKey(item.id, item.ref.url))?.lastGood) {
                this.loadCached(item.id, item.ref.url, catalogLabel(item.ref));
            }
        }
    }

    private listed(): Listed[] {
        return [
            ...this.options.pinned.map((ref, index) => ({ id: `env-${index + 1}`, pinned: true as const, ref })),
            ...this.admin.map((row) => ({
                id: row.id,
                pinned: false as const,
                ref: { kind: 'url' as const, url: row.url },
                row,
            })),
        ];
    }

    private parse(document: unknown, label: string) {
        return parseCatalogDocument(document, label, { socioVersion: this.options.socioVersion, shipped: 'skip' });
    }

    private loadCached(id: string, url: string, label: string) {
        const kept = readCachedCatalog(this.options.cacheDir, url);
        if (!kept) {
            return;
        }
        try {
            const entries = this.parse(kept.document, label);
            const key = urlKey(id, url);
            this.urls.set(key, { ...this.urls.get(key), lastGood: { fetchedAt: kept.fetchedAt, entries } });
        } catch {
            // A copy this build can't read is no copy.
        }
    }

    /** Why an admin catalog isn't offered or fetched now, or undefined when it is. */
    private refusal(url: string) {
        return adminCatalogRefusal(url, this.options);
    }

    /** Rebuilds the offers from every catalog's current entries, then hands them to the service. */
    private assemble() {
        const parts: CatalogPart[] = [];
        const problems: CatalogProblem[] = [];
        const kinds: CatalogSource[] = [];
        const approved: FileUpdateApproval[][] = [];
        for (const item of this.listed()) {
            const label = item.ref.kind === 'file' ? item.ref.path : catalogLabel(item.ref);
            let entries: CatalogEntries | undefined;
            if (item.ref.kind === 'bundled') {
                const bundled = bundledPlugins[item.ref.id]?.manifest;
                entries = { manifests: bundled ? [bundled] : [], positions: bundled ? [1] : [], problems: [] };
            } else if (item.ref.kind === 'file') {
                entries = this.fixed.get(item.id);
            } else if (item.pinned || !this.refusal(item.ref.url)) {
                entries = this.urls.get(urlKey(item.id, item.ref.url))?.lastGood?.entries;
            }
            parts.push({
                id: item.id,
                label,
                manifests: entries?.manifests ?? [],
                ...(entries ? { positions: entries.positions } : {}),
            });
            kinds.push({ catalogId: item.id, kind: item.ref.kind, label: catalogLabel(item.ref) });
            problems.push(...(entries?.problems ?? []).map((problem) => ({ ...problem, catalogId: item.id })));
            // Only an operator's file approves (socio-146); a URL catalog's were refused when read.
            approved.push(
                item.ref.kind === 'file'
                    ? (entries?.approvals ?? []).map((approval) => ({
                          ...approval,
                          catalogId: item.id,
                          catalog: label,
                      }))
                    : [],
            );
        }
        const merged = mergeCatalogs(parts);
        const sources = new Map<string, CatalogSource>();
        for (const [pluginId, index] of merged.sources) {
            sources.set(pluginId, kinds[index]!);
        }
        // An approval counts only for a plugin its own file offers: never
        // for another catalog's copy of it.
        const approvals = new Map<string, FileUpdateApproval[]>();
        this.unoffered = [];
        approved.forEach((list, partIndex) => {
            for (const approval of list) {
                if (merged.sources.get(approval.id) !== partIndex) {
                    const problem: CatalogProblem = {
                        catalog: approval.catalog,
                        catalogId: approval.catalogId,
                        entry: approval.entry,
                        id: approval.id,
                        kind: 'approval',
                        reason: `Approved update ${approval.entry} (${approval.id}) is ignored: ${approval.catalog} doesn't offer ${approval.id}.`,
                    };
                    problems.push(problem);
                    this.unoffered.push(problem);
                    continue;
                }
                approvals.set(approval.id, [...(approvals.get(approval.id) ?? []), approval]);
            }
        });
        for (const problem of problems) {
            this.logOnce(problem, catalogProblemLine(problem));
        }
        for (const problem of merged.duplicates) {
            this.logOnce(problem, catalogDuplicateLine(problem));
        }
        this.assembled = { offers: merged.offers, problems, duplicates: merged.duplicates, sources, approvals };
        this.options.onChange(this.assembled);
    }

    private logOnce(problem: CatalogProblem, line: string) {
        const key = `${problem.catalogId ?? problem.catalog}|${problem.entry}|${problem.kind}|${problem.reason}`;
        if (!this.logged.has(key)) {
            this.logged.add(key);
            this.options.log(line);
        }
    }

    /** The token a URL catalog's fetch sends, or why it can't be read. */
    private token(item: Listed): { token?: string } | { missing: string } {
        if (item.pinned) {
            const name = item.ref.kind === 'url' ? item.ref.tokenEnv : undefined;
            if (!name) {
                return {};
            }
            const env = this.options.env ?? process.env;
            const direct = env[name]?.trim();
            if (direct) {
                return { token: direct };
            }
            const file = env[`${name}_FILE`]?.trim();
            if (file) {
                try {
                    const value = (this.options.readFile ?? ((path) => readFileSync(path, 'utf8')))(file).trim();
                    if (value) {
                        return { token: value };
                    }
                } catch {
                    return { missing: `${name}_FILE could not be read.` };
                }
            }
            return { missing: `Its token’s env variable ${name} (or ${name}_FILE) is not set.` };
        }
        const name = item.row.secretName;
        if (!name) {
            return {};
        }
        const value = this.secretRead?.(name);
        return value ? { token: value } : { missing: `Its token’s Socio Secret ${name} is not set.` };
    }

    private async fetchOne(item: Listed) {
        if (item.ref.kind !== 'url') {
            return;
        }
        const key = urlKey(item.id, item.ref.url);
        const label = catalogLabel(item.ref);
        const state: UrlState = { ...this.urls.get(key) };
        const at = this.now();
        state.fetchedAt = at;
        const credential = this.token(item);
        try {
            if ('missing' in credential) {
                throw new CatalogFetchError(credential.missing, 'token_missing');
            }
            const document = await fetchCatalogDocument(item.ref.url, {
                ...(credential.token ? { token: credential.token } : {}),
                ...(item.pinned ? {} : { mayRedirectTo: (url: URL) => catalogSourceAllows(this.options.sources, url) }),
                ...(this.options.fetch ? { fetch: this.options.fetch } : {}),
                ...(this.options.timeoutMs ? { timeoutMs: this.options.timeoutMs } : {}),
            });
            let entries: CatalogEntries;
            try {
                entries = this.parse(document, label);
            } catch (error) {
                throw new CatalogFetchError(
                    error instanceof Error ? error.message : `${label} is not a catalog.`,
                    'not_a_catalog',
                );
            }
            state.lastGood = { fetchedAt: at, entries };
            delete state.error;
            try {
                writeCachedCatalog(this.options.cacheDir, item.ref.url, { fetchedAt: at, document });
            } catch {
                this.options.log(`Plugins: could not keep the last good copy of the catalog ${label}.`);
            }
        } catch (error) {
            const secret = 'token' in credential ? credential.token : undefined;
            const message = error instanceof Error ? error.message : `${label} could not be fetched.`;
            const reason = redactAppLog(message, [secret]).slice(0, 300);
            const code = error instanceof CatalogFetchError ? error.code : 'unreachable';
            const changed = state.error?.reason !== reason;
            state.error = { reason, code };
            if (changed) {
                this.options.log(
                    `Plugins: the catalog ${label} could not be fetched: ${reason}${state.lastGood ? ' Its last good copy is offered.' : ' It offers nothing until it can be.'}`,
                );
            }
        }
        this.urls.set(key, state);
    }

    private async refreshNow(ids?: readonly string[]) {
        this.readAdmin();
        if (!ids) {
            this.lastRefresh = this.now();
        }
        const due = this.listed().filter(
            (item) =>
                item.ref.kind === 'url' &&
                (!ids || ids.includes(item.id)) &&
                (item.pinned || !this.refusal(item.ref.url)),
        );
        await Promise.all(due.map((item) => this.fetchOne(item)));
        this.assemble();
    }

    /**
     * Fetches URL catalogs again (`ids`: only those), one refresh at a
     * time, then rebuilds the offers. Never throws: a failure is the
     * catalog's state.
     */
    refresh(ids?: readonly string[]) {
        const next = this.chain.then(() => this.refreshNow(ids));
        this.chain = next.catch(() => undefined);
        return next;
    }

    /**
     * Whether the plugins tick should refresh now: `CATALOG_REFRESH_MS`
     * since the last one, or the admin catalogs changed on another
     * runtime of the deploy.
     */
    refreshDue() {
        if (this.now() - this.lastRefresh >= CATALOG_REFRESH_MS) {
            return true;
        }
        const before = this.adminStamp;
        this.readAdmin();
        return this.adminStamp !== before;
    }

    current() {
        return this.assembled;
    }

    /** Every catalog in precedence order, with its state. */
    list(): CatalogStateView[] {
        const duplicates = this.assembled.duplicates;
        return this.listed().map((item, index) => {
            const label = catalogLabel(item.ref);
            const base = {
                id: item.id,
                kind: item.ref.kind,
                pinned: item.pinned,
                position: index + 1,
                label,
                authenticated: item.pinned ? item.ref.kind === 'url' && !!item.ref.tokenEnv : !!item.row.secretName,
                ...(item.pinned ? {} : item.row.secretName ? { secretName: item.row.secretName } : {}),
                ...(item.pinned ? {} : { addedBy: item.row.addedBy, addedAt: item.row.addedAt }),
            };
            const own = (problems: readonly CatalogProblem[]) =>
                problems.map((problem) => ({ ...problem, catalogId: item.id }));
            const later = duplicates
                .filter((problem) => problem.catalogId === item.id)
                .map((problem) => ({ ...problem }));
            if (item.ref.kind !== 'url') {
                const file = item.ref.kind === 'file' ? this.fixed.get(item.id) : undefined;
                return {
                    ...base,
                    state: 'ok' as const,
                    entries: file ? file.manifests.length : bundledPlugins[(item.ref as { id: string }).id] ? 1 : 0,
                    problems: [
                        ...own(file?.problems ?? []),
                        ...this.unoffered.filter((problem) => problem.catalogId === item.id).map((p) => ({ ...p })),
                        ...later,
                    ],
                };
            }
            const refused = item.pinned ? undefined : this.refusal(item.ref.url);
            const url = this.urls.get(urlKey(item.id, item.ref.url));
            if (refused) {
                return {
                    ...base,
                    state: 'refused' as const,
                    ...refused,
                    entries: 0,
                    problems: [],
                    ...(url?.fetchedAt ? { fetchedAt: url.fetchedAt } : {}),
                };
            }
            const good = url?.lastGood;
            const state: CatalogStateName = url?.error
                ? good
                    ? 'stale'
                    : 'failed'
                : good
                  ? url?.fetchedAt
                      ? 'ok'
                      : 'stale'
                  : 'pending';
            return {
                ...base,
                state,
                ...(url?.error ? { reason: url.error.reason, code: url.error.code } : {}),
                ...(state === 'stale' && !url?.error
                    ? { reason: 'Not fetched since this server started; its last good copy is offered.' }
                    : {}),
                ...(good ? { lastGoodAt: good.fetchedAt } : {}),
                ...(url?.fetchedAt ? { fetchedAt: url.fetchedAt } : {}),
                entries: good?.entries.manifests.length ?? 0,
                problems: [...own(good?.entries.problems ?? []), ...later],
            };
        });
    }

    /** One catalog's state, or undefined. */
    get(id: string) {
        return this.list().find((item) => item.id === id);
    }

    /**
     * Whether admins may add catalogs here at all (for the Catalogs
     * section's closed state): not while the instance-host policy refuses
     * catalogs, nor while `PLUGIN_CATALOG_SOURCES` is unset. Answers the
     * code `add` would refuse with.
     */
    adding(): CatalogAdding {
        if (this.options.hostRefusal) {
            return { allowed: false, code: 'plugins.catalog_host_refused' };
        }
        const sources = this.options.sources;
        if (!sources || (!sources.origins.length && !sources.suffixes.length)) {
            return {
                allowed: false,
                code: 'plugins.catalog_sources_unset',
                params: { setting: 'PLUGIN_CATALOG_SOURCES' },
            };
        }
        return { allowed: true };
    }

    /**
     * An admin adds a catalog (after the others): refused, saying why, when
     * the instance-host policy refuses catalogs here, when
     * `PLUGIN_CATALOG_SOURCES` is unset or doesn't list its origin, or when
     * it is listed already. Fetched at once; answers its state.
     */
    async add(input: { url: unknown; secretName?: unknown; token?: unknown; secretDescription?: unknown }, by: string) {
        if (this.options.hostRefusal) {
            throw new PluginCatalogError(
                `Catalogs can’t be added on this instance: ${this.options.hostRefusal}`,
                403,
                'plugins.catalog_host_refused',
            );
        }
        const raw = typeof input.url === 'string' ? input.url.trim() : '';
        const checked = checkCatalogUrl(raw);
        if ('problem' in checked) {
            throw new PluginCatalogError(checked.problem, 400, 'plugins.catalog_url_invalid');
        }
        const sources = this.options.sources;
        if (!sources || (!sources.origins.length && !sources.suffixes.length)) {
            throw new PluginCatalogError(
                'Admins can’t add catalogs until the operator sets PLUGIN_CATALOG_SOURCES.',
                403,
                'plugins.catalog_sources_unset',
                { setting: 'PLUGIN_CATALOG_SOURCES' },
            );
        }
        if (!catalogSourceAllows(sources, checked.url)) {
            throw new PluginCatalogError(
                `PLUGIN_CATALOG_SOURCES doesn’t list ${checked.url.host}, so it can’t be added.`,
                403,
                'plugins.catalog_source_refused',
                { host: checked.url.host, setting: 'PLUGIN_CATALOG_SOURCES' },
            );
        }
        let secretName: string | null = null;
        if (input.secretName !== undefined && input.secretName !== null && input.secretName !== '') {
            if (typeof input.secretName !== 'string' || !SECRET_NAME.test(input.secretName)) {
                throw new PluginCatalogError(
                    `A catalog’s token is a Socio Secret’s name: ${SECRET_NAME_HINT}.`,
                    400,
                    'plugins.catalog_secret_invalid',
                );
            }
            secretName = input.secretName;
        }
        // A token comes with the name of a new Socio Secret to hold it
        // (socio-7): saved here, with the catalog, never from the page first.
        const token = input.token === undefined || input.token === null || input.token === '' ? undefined : input.token;
        if (token !== undefined) {
            if (
                typeof token !== 'string' ||
                !secretName ||
                Buffer.byteLength(token, 'utf8') > SECRET_VALUE_MAX_BYTES ||
                !this.secretWrite
            ) {
                throw new PluginCatalogError(
                    `A catalog’s token is text of at most ${SECRET_VALUE_MAX_BYTES} bytes, sent with the name of the Socio Secret to keep it in.`,
                    400,
                    'plugins.catalog_token_invalid',
                    { max: SECRET_VALUE_MAX_BYTES },
                );
            }
        }
        const url = checked.url.href;
        if (this.options.pinned.some((ref) => ref.kind === 'url' && ref.url === url)) {
            throw new PluginCatalogError('That catalog is listed already.', 409, 'plugins.catalog_exists');
        }
        const listedAlready = () =>
            new PluginCatalogError('That catalog is listed already.', 409, 'plugins.catalog_exists');
        const tooMany = () =>
            new PluginCatalogError(
                `At most ${ADMIN_CATALOGS_MAX} catalogs can be added.`,
                409,
                'plugins.catalog_limit',
                {
                    max: ADMIN_CATALOGS_MAX,
                },
            );
        const secretTaken = (name: string) =>
            new PluginCatalogError(
                `A Socio Secret named ${name} already exists; choose another name, or leave the token out to use that secret.`,
                409,
                'plugins.catalog_secret_exists',
                { name },
            );
        // The secret is saved only for a catalog that will be: checked now,
        // and again in the write below.
        let createdSecret: string | undefined;
        if (token !== undefined && secretName && this.secretWrite) {
            const rows = this.repo.list();
            if (rows.some((row) => row.url === url)) {
                throw listedAlready();
            }
            if (rows.length >= ADMIN_CATALOGS_MAX) {
                throw tooMany();
            }
            if (this.secretWrite.has(secretName)) {
                throw secretTaken(secretName);
            }
            const description =
                typeof input.secretDescription === 'string' && input.secretDescription.trim()
                    ? input.secretDescription.trim().slice(0, 300)
                    : `Token for the plugin catalog ${checked.url.host}`;
            try {
                createdSecret = (
                    await this.secretWrite.create(by, { name: secretName, description, value: token as string })
                ).id;
            } catch (error) {
                throw secretRefusal(error, secretName);
            }
        }
        const id = `cat_${randomBytes(9).toString('base64url')}`;
        // Read, checked and written in one write transaction, so two adds
        // (on this runtime or another) can't both pass the checks; the
        // unique index on url backs the duplicate check.
        await transaction(this.db, 'add plugin catalog', () => {
            const rows = this.repo.list();
            if (rows.some((row) => row.url === url)) {
                throw listedAlready();
            }
            if (rows.length >= ADMIN_CATALOGS_MAX) {
                throw tooMany();
            }
            this.repo.insert({
                id,
                position: Math.max(0, ...rows.map((row) => row.position)) + 1,
                url,
                secretName,
                addedBy: by,
                addedAt: this.now(),
            });
        }).catch(async (error: unknown) => {
            // No catalog, so no secret for it: the one saved above goes.
            if (createdSecret) {
                await this.secretWrite?.remove(by, createdSecret).catch(() => undefined);
            }
            if (error instanceof PluginCatalogError) {
                throw error;
            }
            if (/UNIQUE constraint failed/.test(error instanceof Error ? error.message : '')) {
                throw listedAlready();
            }
            throw error;
        });
        const row = { id };
        await this.refresh([row.id]);
        return this.get(row.id)!;
    }

    /** An admin removes a catalog they added; a pinned one is the operator's. Answers what it was. */
    async remove(id: string) {
        this.readAdmin();
        if (this.options.pinned.some((_, index) => `env-${index + 1}` === id)) {
            throw new PluginCatalogError(
                'That catalog is set by the operator (PLUGIN_CATALOGS); it can’t be removed here.',
                409,
                'plugins.catalog_pinned',
            );
        }
        const row = this.admin.find((item) => item.id === id);
        if (!row) {
            throw new PluginCatalogError('There is no such catalog.', 404, 'plugins.catalog_not_found');
        }
        await transaction(this.db, 'remove plugin catalog', () => this.repo.delete(id));
        this.urls.delete(urlKey(id, row.url));
        try {
            removeCachedCatalog(this.options.cacheDir, row.url);
        } catch {
            /* A copy left behind is never offered: no row lists it. */
        }
        this.readAdmin();
        this.assemble();
        return { id, label: catalogLabel({ kind: 'url', url: row.url }), url: row.url };
    }

    /** An admin puts the catalogs they added in a new order: `ids` names every one of them once. */
    async reorder(ids: unknown) {
        this.readAdmin();
        const known = this.admin.map((row) => row.id);
        if (
            !Array.isArray(ids) ||
            ids.length !== known.length ||
            new Set(ids).size !== ids.length ||
            !ids.every((id) => typeof id === 'string' && known.includes(id))
        ) {
            throw new PluginCatalogError(
                'Send { "ids": [...] } with every added catalog’s id once, in the new order.',
                400,
                'plugins.catalog_order_invalid',
            );
        }
        await transaction(this.db, 'reorder plugin catalogs', () => {
            (ids as string[]).forEach((id, index) => this.repo.setPosition(id, index + 1));
        });
        this.readAdmin();
        this.assemble();
        return this.list();
    }
}

/**
 * Why an admin catalog isn't offered or fetched (nor its scopes granted),
 * or undefined when it is: the instance-host policy refuses catalogs here,
 * `PLUGIN_CATALOG_SOURCES` is unset, or it doesn't list the URL's origin.
 */
export function adminCatalogRefusal(
    url: string,
    policy: { sources?: CatalogSources; hostRefusal?: string },
): Pick<CatalogStateView, 'reason' | 'code'> | undefined {
    if (policy.hostRefusal) {
        return {
            code: 'host_refused',
            reason: `Admin catalogs aren’t offered on this instance: ${policy.hostRefusal}`,
        };
    }
    const sources = policy.sources;
    if (!sources || (!sources.origins.length && !sources.suffixes.length)) {
        return {
            code: 'sources_unset',
            reason: 'PLUGIN_CATALOG_SOURCES is not set, so no admin catalog is offered.',
        };
    }
    const checked = checkCatalogUrl(url);
    if ('problem' in checked) {
        return { code: 'source_refused', reason: checked.problem };
    }
    if (!catalogSourceAllows(sources, checked.url)) {
        return {
            code: 'source_refused',
            reason: `PLUGIN_CATALOG_SOURCES doesn’t list ${checked.url.host}, so this catalog isn’t offered.`,
        };
    }
    return undefined;
}

/**
 * The admin catalogs' entries from their last good copies, for what is
 * fixed at boot (the connected agents' scopes): only those the policy
 * offers, in their order. A database without the table has none.
 */
export function adminCatalogEntries(
    db: DatabaseSync,
    options: { sources?: CatalogSources; hostRefusal?: string; cacheDir?: string; socioVersion?: string },
): CatalogEntries[] {
    const entries: CatalogEntries[] = [];
    for (const row of new SqlitePluginCatalogs(db).list()) {
        if (adminCatalogRefusal(row.url, options)) {
            continue;
        }
        const kept = cachedCatalogEntries(options.cacheDir, row.url, options.socioVersion);
        if (kept) {
            entries.push(kept);
        }
    }
    return entries;
}

/**
 * `adminCatalogEntries` for what is read before the stores open (Better
 * Auth's connected-agent scopes): the database at `path`, opened read-only
 * for this one read and closed. None when it doesn't exist yet or can't be
 * read (a first boot, a database a newer build locked).
 */
export function storedAdminCatalogEntries(
    path: string,
    options: Parameters<typeof adminCatalogEntries>[1],
): CatalogEntries[] {
    if (path === ':memory:' || !existsSync(path)) {
        return [];
    }
    let db: DatabaseSync | undefined;
    try {
        db = new DatabaseSync(path, { readOnly: true });
        return adminCatalogEntries(db, options);
    } catch {
        return [];
    } finally {
        db?.close();
    }
}
