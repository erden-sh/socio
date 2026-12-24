/**
 * Fetching a URL catalog (socio-7) and keeping its last good copy. A fetch
 * waits at most `CATALOG_FETCH_TIMEOUT_MS`, reads at most
 * `CATALOG_FETCH_MAX_BYTES` and follows at most `CATALOG_FETCH_MAX_REDIRECTS`
 * redirects, each checked like the catalog's own URL. Its bearer token goes
 * only to the catalog URL's own origin: a redirect to another origin is
 * followed without it. It sends a generic User-Agent and nothing about this
 * instance. A failure's reason is redacted (the token, any credential
 * shape) and names the catalog by its host, never its full URL.
 */
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { redactAppLog } from '@socio/foundation/apps/log-redact';

import { catalogLabel, checkCatalogUrl, parseCatalogDocument, type CatalogEntries } from './catalog.js';

export const CATALOG_FETCH_TIMEOUT_MS = 10_000;
export const CATALOG_FETCH_MAX_BYTES = 1024 * 1024;
export const CATALOG_FETCH_MAX_REDIRECTS = 2;
/** What a catalog fetch says it is: no instance, version or person in it. */
export const CATALOG_USER_AGENT = 'socio-catalog/1';

/** Why a fetch failed, by code, for the page to translate (`plugins.catalog:state.<code>`, PR 2). */
export type CatalogFetchCode =
    | 'timeout'
    | 'unreachable'
    | 'http_status'
    | 'too_large'
    | 'too_many_redirects'
    | 'redirect_refused'
    | 'not_json'
    | 'not_a_catalog'
    | 'token_missing';

export class CatalogFetchError extends Error {
    constructor(
        message: string,
        readonly code: CatalogFetchCode,
    ) {
        super(message);
    }
}

export interface CatalogFetchOptions {
    /** The bearer token, sent only to `url`'s own origin. */
    token?: string;
    /** Whether a redirect may go to this URL (an admin catalog: `PLUGIN_CATALOG_SOURCES`); any checked URL when unset. */
    mayRedirectTo?: (url: URL) => boolean;
    fetch?: typeof fetch;
    timeoutMs?: number;
    maxBytes?: number;
}

const kb = (bytes: number) => `${Math.round(bytes / 1024)} KB`;

/** Reads at most `max` bytes of a body, refusing (and canceling) one that is larger. */
async function readLimited(response: Response, max: number, label: string) {
    const declared = Number(response.headers.get('content-length'));
    if (Number.isFinite(declared) && declared > max) {
        await response.body?.cancel().catch(() => undefined);
        throw new CatalogFetchError(`${label} is larger than ${kb(max)}.`, 'too_large');
    }
    const reader = response.body?.getReader();
    if (!reader) {
        return '';
    }
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
        const { done, value } = await reader.read();
        if (done) {
            break;
        }
        size += value.byteLength;
        if (size > max) {
            await reader.cancel().catch(() => undefined);
            throw new CatalogFetchError(`${label} is larger than ${kb(max)}.`, 'too_large');
        }
        chunks.push(value);
    }
    return Buffer.concat(chunks).toString('utf8');
}

/**
 * The catalog document at `address`, parsed as JSON. Throws a
 * `CatalogFetchError` whose message is safe to show and log.
 */
export async function fetchCatalogDocument(address: string, options: CatalogFetchOptions = {}): Promise<unknown> {
    const first = new URL(address);
    const label = first.host;
    const doFetch = options.fetch ?? fetch;
    const max = options.maxBytes ?? CATALOG_FETCH_MAX_BYTES;
    const timeoutMs = options.timeoutMs ?? CATALOG_FETCH_TIMEOUT_MS;
    const signal = AbortSignal.timeout(timeoutMs);
    const redact = (text: string) => redactAppLog(text, [options.token]).slice(0, 300);
    let url = first;
    try {
        for (let hop = 0; ; hop++) {
            const headers: Record<string, string> = {
                accept: 'application/json',
                'user-agent': CATALOG_USER_AGENT,
            };
            // Only the catalog's own origin gets its token, never a redirect's other origin.
            if (options.token && url.origin === first.origin) {
                headers.authorization = `Bearer ${options.token}`;
            }
            const response = await doFetch(url, { headers, redirect: 'manual', signal });
            if (response.status >= 300 && response.status < 400 && response.headers.has('location')) {
                await response.body?.cancel().catch(() => undefined);
                if (hop >= CATALOG_FETCH_MAX_REDIRECTS) {
                    throw new CatalogFetchError(
                        `${label} redirected more than ${CATALOG_FETCH_MAX_REDIRECTS} times.`,
                        'too_many_redirects',
                    );
                }
                let next: URL;
                try {
                    next = new URL(response.headers.get('location')!, url);
                } catch {
                    throw new CatalogFetchError(
                        `${label} redirected to an address that isn’t a URL.`,
                        'redirect_refused',
                    );
                }
                const checked = checkCatalogUrl(next.href.replace(/#.*$/, ''));
                if ('problem' in checked) {
                    throw new CatalogFetchError(
                        `${label} redirected to ${next.host}, which isn’t an https address.`,
                        'redirect_refused',
                    );
                }
                if (options.mayRedirectTo && !options.mayRedirectTo(checked.url)) {
                    throw new CatalogFetchError(
                        `${label} redirected to ${next.host}, which PLUGIN_CATALOG_SOURCES doesn’t list.`,
                        'redirect_refused',
                    );
                }
                url = checked.url;
                continue;
            }
            if (!response.ok) {
                await response.body?.cancel().catch(() => undefined);
                throw new CatalogFetchError(`${label} answered HTTP ${response.status}.`, 'http_status');
            }
            const text = await readLimited(response, max, label);
            try {
                return JSON.parse(text) as unknown;
            } catch {
                throw new CatalogFetchError(`${label} didn’t answer JSON.`, 'not_json');
            }
        }
    } catch (error) {
        if (error instanceof CatalogFetchError) {
            throw new CatalogFetchError(redact(error.message), error.code);
        }
        if (signal.aborted) {
            throw new CatalogFetchError(`${label} didn’t answer within ${timeoutMs / 1000} s.`, 'timeout');
        }
        // Node's fetch says why in `cause.code` (ECONNREFUSED, ENOTFOUND…): never the URL or a header.
        const cause = (error as { cause?: { code?: unknown } } | undefined)?.cause?.code;
        throw new CatalogFetchError(
            redact(`${label} could not be reached${typeof cause === 'string' ? ` (${cause})` : ''}.`),
            'unreachable',
        );
    }
}

/** A URL catalog's last good copy, as kept in the data directory. */
export interface CachedCatalog {
    /** When it was fetched, in ms. */
    fetchedAt: number;
    document: unknown;
}

/** The file a URL's last good copy is kept in: by the URL's hash, so no file name carries its query string. */
const cacheFile = (dir: string, url: string) =>
    join(dir, `${createHash('sha256').update(url).digest('hex').slice(0, 32)}.json`);

/** The last good copy of `url`'s catalog, or undefined when there is none or it can't be read. */
export function readCachedCatalog(dir: string | undefined, url: string): CachedCatalog | undefined {
    if (!dir) {
        return undefined;
    }
    try {
        const kept = JSON.parse(readFileSync(cacheFile(dir, url), 'utf8')) as Partial<CachedCatalog & { url: string }>;
        if (kept.url !== url || typeof kept.fetchedAt !== 'number') {
            return undefined;
        }
        return { fetchedAt: kept.fetchedAt, document: kept.document };
    } catch {
        return undefined;
    }
}

/**
 * Keeps `document` as `url`'s last good copy: written whole to a temporary
 * file of its own (random name, created exclusively, so runtimes in other
 * containers sharing the directory never write the same one), then renamed
 * into place. A failed write leaves no temporary file behind.
 */
export function writeCachedCatalog(dir: string | undefined, url: string, copy: CachedCatalog) {
    if (!dir) {
        return;
    }
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = cacheFile(dir, url);
    const temporary = `${file}.${randomBytes(12).toString('hex')}.tmp`;
    try {
        writeFileSync(temporary, JSON.stringify({ url, ...copy }), { mode: 0o600, flag: 'wx' });
        renameSync(temporary, file);
    } catch (error) {
        // Never another writer's file: `wx` refused one that existed.
        if ((error as { code?: unknown }).code !== 'EEXIST') {
            rmSync(temporary, { force: true });
        }
        throw error;
    }
}

/** Forgets `url`'s last good copy (its admin catalog was removed). */
export function removeCachedCatalog(dir: string | undefined, url: string) {
    if (dir) {
        rmSync(cacheFile(dir, url), { force: true });
    }
}

/**
 * A pinned URL catalog's entries from its last good copy, for what is read
 * before the service starts (the connected agents' scopes), or undefined.
 */
export function cachedCatalogEntries(
    dir: string | undefined,
    url: string,
    socioVersion?: string,
): CatalogEntries | undefined {
    const kept = readCachedCatalog(dir, url);
    if (!kept) {
        return undefined;
    }
    try {
        return parseCatalogDocument(kept.document, catalogLabel({ kind: 'url', url }), {
            socioVersion,
            shipped: 'skip',
        });
    } catch {
        return undefined;
    }
}
