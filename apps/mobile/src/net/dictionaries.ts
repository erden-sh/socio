import { flatten, type Dictionary } from '@socio/i18n/keys';
import { MANIFEST_PATH, namespacePath, type I18nManifest } from '@socio/i18n/manifest';
import { sha256Hex } from '@socio/i18n/sha256';

import type { AuthedFetch } from './authed-fetch';
import { readText } from './read-body';

// The workspace server's dictionaries (docs/I18N.md, Build and delivery): its
// manifest, `GET /i18n/manifest.json?locales=…`, revalidated with its ETag,
// and a namespace file, `GET /i18n/<locale>/<ns>.<hash>.json`, which never
// changes. Both are public and outside /api, so they go anonymous (no cookie,
// no install id) through the workspace's authedFetch: same origin only, and
// never counted as contact with the session. Nothing here calls any other
// host. src/i18n/server-words.ts decides what to take.

/** What a manifest request came back with. */
export type ManifestAnswer =
    /** 304 to the ETag sent: the kept copy stands. */
    | { readonly kind: 'not-modified' }
    | { readonly kind: 'fresh'; readonly manifest: I18nManifest; readonly etag: string | null; readonly json: string }
    /** Anything else: a server without dictionaries (404), an error, a body that isn't a manifest. */
    | { readonly kind: 'unusable'; readonly status: number };

/** The manifest's path for `locales` (the server adds their fallbacks). */
export const manifestQuery = (locales: readonly string[]) =>
    `${MANIFEST_PATH}?locales=${locales.map(encodeURIComponent).join(',')}`;

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

/** A content hash as the build writes it: 12 lowercase hex digits. */
const HASH = /^[0-9a-f]{12}$/;

/** `value` as a manifest, or null when it isn't one: every namespace entry has both hashes. */
export function readManifest(value: unknown): I18nManifest | null {
    if (!isRecord(value) || typeof value.release !== 'string' || !isRecord(value.locales)) {
        return null;
    }
    for (const entry of Object.values(value.locales)) {
        if (!isRecord(entry) || typeof entry.coverage !== 'number' || !isRecord(entry.ns)) {
            return null;
        }
        for (const file of Object.values(entry.ns)) {
            if (!isRecord(file) || typeof file.hash !== 'string' || !HASH.test(file.hash)) {
                return null;
            }
            if (typeof file.sourceHash !== 'string' || !HASH.test(file.sourceHash)) {
                return null;
            }
        }
    }
    return value as unknown as I18nManifest;
}

/**
 * Reads the manifest for `locales`, sending `etag` (the kept copy's) as
 * If-None-Match. Rejects only as authedFetch and readText do: no answer, or
 * the scope stopped.
 */
export async function fetchDictionaryManifest(
    fetch: AuthedFetch,
    locales: readonly string[],
    etag: string | null,
    signal?: AbortSignal,
): Promise<ManifestAnswer> {
    const response = await fetch(manifestQuery(locales), {
        anonymous: true,
        signal,
        headers: etag === null ? { accept: 'application/json' } : { accept: 'application/json', 'if-none-match': etag },
    });
    if (response.status === 304 && etag !== null) {
        return { kind: 'not-modified' };
    }
    if (response.status !== 200) {
        return { kind: 'unusable', status: response.status };
    }
    const json = await readText(response, signal);
    let manifest: I18nManifest | null;
    try {
        manifest = readManifest(JSON.parse(json));
    } catch {
        manifest = null;
    }
    return manifest === null
        ? { kind: 'unusable', status: response.status }
        : { kind: 'fresh', manifest, etag: response.headers.get('etag'), json };
}

/** A namespace file as served: its dictionary, and the body it came as. */
export interface ServedNamespace {
    readonly dictionary: Dictionary;
    readonly json: string;
}

/**
 * Reads one namespace file. Null unless it is a 200 whose body is a
 * dictionary (an object of strings, nested) with exactly the content hash
 * its name gives: a proxy's page or a cut body is never taken.
 */
export async function fetchNamespace(
    fetch: AuthedFetch,
    locale: string,
    ns: string,
    hash: string,
    signal?: AbortSignal,
): Promise<ServedNamespace | null> {
    const response = await fetch(namespacePath(locale, ns, hash), {
        anonymous: true,
        signal,
        headers: { accept: 'application/json' },
    });
    if (response.status !== 200) {
        return null;
    }
    const json = await readText(response, signal);
    let dictionary: unknown;
    try {
        dictionary = JSON.parse(json);
        flatten(dictionary);
    } catch {
        return null;
    }
    // The build names a file by the hash of its JSON text, as it wrote it (catalog.ts).
    if (sha256Hex(JSON.stringify(dictionary)).slice(0, 12) !== hash) {
        return null;
    }
    return { dictionary: dictionary as Dictionary, json };
}
