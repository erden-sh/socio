import { sourceHash, type Dictionary } from '@socio/i18n/keys';
import { acceptsServerNamespace, namespaceEntry, type I18nManifest } from '@socio/i18n/manifest';
import { PSEUDO_LOCALE, resolutionChain } from '@socio/i18n/registry';
import { sha256Hex } from '@socio/i18n/sha256';

import type { CachedNamespace, DictionaryCache } from '../data/dictionaries';
import type { AuthedFetch } from '../net/authed-fetch';
import { fetchDictionaryManifest, fetchNamespace, manifestQuery, readManifest } from '../net/dictionaries';

// The open workspace's server may have newer words than this build for the
// same strings (a fixed typo, a translation that came after the build). It
// serves its dictionaries itself (docs/I18N.md), and the app takes a server's
// copy of a namespace only when its `sourceHash` (the en-US keys and their
// variables) equals the bundled en-US's: then every key the code asks for is
// there with the variables it passes. A server older or newer than the app,
// whose keys differ, keeps the bundled words. A copy is used only once it has
// arrived whole and checked (its content hash, a dictionary of strings), so
// the app always has words: the bundled ones until then.
//
// Each run: the copies kept in cache.db for the locale's chain are used at once
// (offline too), then the manifest is asked with the kept ETag (a 304 keeps
// the kept one), and each namespace whose server copy fits and differs is
// read once and kept. Only the workspace's origin is asked, through its
// authedFetch (anonymous); nothing else. No React Native: tests/i18n runs it
// under Node.

type Bundled = Readonly<Record<string, Readonly<Record<string, Dictionary | undefined>>>>;

export interface ServerWordsDeps {
    /** The language shown: its chain (es-US, es-419, en-US) is read. en-XA reads nothing (made from en-US). */
    readonly locale: string;
    readonly namespaces: readonly string[];
    readonly bundled: Bundled;
    readonly fetch: AuthedFetch;
    /** Runs `task` on the workspace's cache.db; rejects when it can't be opened. */
    readonly withCache: <T>(task: (cache: DictionaryCache) => Promise<T>) => Promise<T>;
    /** Puts a server copy in use; null puts the bundled one back. */
    readonly apply: (locale: string, ns: string, dictionary: Dictionary | null) => void;
    /** The scope's, or the run's: once aborted nothing more is used or kept. */
    readonly signal: AbortSignal;
}

/** What a run did, for tests and the log. */
export interface ServerWordsRun {
    /** `locale/ns` of each server copy in use after it, from cache.db or the network. */
    readonly used: readonly string[];
    /** How the manifest came: `fresh`, `not-modified`, `unusable` (or an old server), `failed` (no answer). */
    readonly manifest: 'fresh' | 'not-modified' | 'unusable' | 'failed' | 'skipped';
}

const parse = (json: string): unknown => {
    try {
        return JSON.parse(json) as unknown;
    } catch {
        return null;
    }
};

const contentHash = (dictionary: Dictionary) => sha256Hex(JSON.stringify(dictionary)).slice(0, 12);

/** The en-US source hash of each bundled namespace, made once per bundle. */
const sourceHashes = new WeakMap<object, Map<string, string>>();
function bundledSourceHash(bundled: Bundled, ns: string): string | undefined {
    let known = sourceHashes.get(bundled);
    if (!known) {
        known = new Map();
        sourceHashes.set(bundled, known);
    }
    if (!known.has(ns)) {
        const english = bundled['en-US']?.[ns];
        if (!english) {
            return undefined;
        }
        known.set(ns, sourceHash(english));
    }
    return known.get(ns);
}

export async function syncServerWords(deps: ServerWordsDeps): Promise<ServerWordsRun> {
    const { locale, namespaces, bundled, fetch, withCache, apply, signal } = deps;
    const chain = resolutionChain(locale).filter((tag) => tag !== PSEUDO_LOCALE);
    if (locale === PSEUDO_LOCALE || chain.length === 0) {
        return { used: [], manifest: 'skipped' };
    }
    const query = manifestQuery([locale]);
    const used = new Map<string, string>();
    const fits = (ns: string, serverSourceHash: string) => {
        const own = bundledSourceHash(bundled, ns);
        return own !== undefined && serverSourceHash === own;
    };

    // What cache.db kept, used at once.
    const { kept, keptManifest } = await withCache(async (cache) => ({
        kept: await cache.namespaces(chain),
        keptManifest: await cache.manifest(query),
    }));
    const keptByKey = new Map(kept.map((row) => [`${row.locale}/${row.ns}`, row]));
    for (const row of kept) {
        const dictionary = parse(row.json) as Dictionary | null;
        if (signal.aborted) {
            return { used: [...used.keys()], manifest: 'skipped' };
        }
        if (namespaces.includes(row.ns) && fits(row.ns, row.sourceHash) && dictionary !== null) {
            apply(row.locale, row.ns, dictionary);
            used.set(`${row.locale}/${row.ns}`, row.hash);
        }
    }

    // The manifest, revalidated.
    let manifest: I18nManifest | null;
    let how: ServerWordsRun['manifest'];
    try {
        const answer = await fetchDictionaryManifest(fetch, [locale], keptManifest?.etag ?? null, signal);
        if (answer.kind === 'not-modified') {
            manifest = keptManifest && readManifest(parse(keptManifest.json));
            how = 'not-modified';
        } else if (answer.kind === 'fresh') {
            manifest = answer.manifest;
            how = 'fresh';
            if (answer.etag !== null) {
                const { etag, json } = answer;
                await withCache((cache) => cache.setManifest(query, { etag, json }));
            }
        } else {
            // A server without dictionaries, or an error page: what cache.db kept stands.
            return { used: [...used.keys()], manifest: 'unusable' };
        }
    } catch {
        // No answer: what cache.db kept stands.
        return { used: [...used.keys()], manifest: 'failed' };
    }
    if (signal.aborted) {
        return { used: [...used.keys()], manifest: how };
    }

    const fetched: CachedNamespace[] = [];
    for (const tag of chain) {
        for (const ns of namespaces) {
            const key = `${tag}/${ns}`;
            const entry = namespaceEntry(manifest ?? undefined, tag, ns);
            const own = bundledSourceHash(bundled, ns);
            if (own === undefined || entry === undefined || !acceptsServerNamespace(entry, own)) {
                // An older or newer server's keys, or none: the bundled words.
                if (used.delete(key)) {
                    apply(tag, ns, null);
                }
                continue;
            }
            const mine = bundled[tag]?.[ns];
            if (mine !== undefined && contentHash(mine) === entry.hash) {
                // The server has exactly the bundled words.
                if (used.delete(key)) {
                    apply(tag, ns, null);
                }
                continue;
            }
            if (used.get(key) === entry.hash) {
                continue;
            }
            const keptRow = keptByKey.get(key);
            let served: { dictionary: Dictionary; json: string } | null = null;
            if (keptRow?.hash === entry.hash && keptRow.sourceHash === entry.sourceHash) {
                const dictionary = parse(keptRow.json) as Dictionary | null;
                served = dictionary === null ? null : { dictionary, json: keptRow.json };
            }
            if (served === null) {
                try {
                    served = await fetchNamespace(fetch, tag, ns, entry.hash, signal);
                } catch {
                    served = null;
                }
                if (served !== null) {
                    fetched.push({
                        locale: tag,
                        ns,
                        hash: entry.hash,
                        sourceHash: entry.sourceHash,
                        json: served.json,
                    });
                }
            }
            if (signal.aborted) {
                return { used: [...used.keys()], manifest: how };
            }
            if (served !== null) {
                apply(tag, ns, served.dictionary);
                used.set(key, entry.hash);
            }
        }
    }
    if (fetched.length > 0 && !signal.aborted) {
        await withCache(async (cache) => {
            for (const row of fetched) {
                await cache.setNamespace(row);
            }
        });
    }
    return { used: [...used.keys()], manifest: how };
}
