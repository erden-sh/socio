import type { SqlConnection } from './driver';

// The workspace server's dictionaries in its cache.db (schema version 2): the
// manifest it last served for a `?locales=` query, with its ETag, so the next
// read is a cheap 304, and the namespace files the app took over its bundled
// ones (src/i18n/server-words.ts). Disposable like the rest of cache.db: Clear
// cache drops them and the next scope open reads them again.

/** The manifest as served, and the ETag it came with. */
export interface CachedManifest {
    readonly etag: string;
    /** The body, as the server sent it. */
    readonly json: string;
}

/** One namespace file the server served. */
export interface CachedNamespace {
    readonly locale: string;
    readonly ns: string;
    /** The file's content hash (its URL and ETag). */
    readonly hash: string;
    /** Its en-US source's hash (`sourceHash` in @socio/i18n's keys.ts), as the manifest gave it. */
    readonly sourceHash: string;
    /** The file's body. */
    readonly json: string;
}

export interface DictionaryCache {
    /** The manifest kept for `query`, or null. */
    manifest(query: string): Promise<CachedManifest | null>;
    setManifest(query: string, manifest: CachedManifest): Promise<void>;
    /** The namespace files kept for `locales`. */
    namespaces(locales: readonly string[]): Promise<CachedNamespace[]>;
    /** Keeps one namespace file, in place of the one kept for its locale and namespace. */
    setNamespace(row: CachedNamespace): Promise<void>;
}

const text = (value: unknown) => (typeof value === 'string' ? value : null);

/** The dictionaries in the cache.db `db`, which the caller opened and closes. */
export function dictionaryCacheOn(db: SqlConnection): DictionaryCache {
    return {
        manifest: async (query) => {
            const row = await db.get<{ etag: unknown; json: unknown }>(
                'SELECT etag, json FROM dictionary_manifests WHERE query = ?',
                [query],
            );
            const etag = text(row?.etag);
            const json = text(row?.json);
            return etag === null || json === null ? null : { etag, json };
        },
        setManifest: async (query, { etag, json }) => {
            await db.run(
                `INSERT INTO dictionary_manifests (query, etag, json) VALUES (?, ?, ?)
                 ON CONFLICT (query) DO UPDATE SET etag = excluded.etag, json = excluded.json`,
                [query, etag, json],
            );
        },
        namespaces: async (locales) => {
            if (locales.length === 0) {
                return [];
            }
            const rows = await db.all<Record<keyof CachedNamespace, unknown>>(
                `SELECT locale, ns, hash, sourceHash, json FROM dictionaries
                 WHERE locale IN (${locales.map(() => '?').join(', ')}) ORDER BY locale, ns`,
                [...locales],
            );
            return rows.flatMap((row) => {
                const [locale, ns, hash, sourceHash, json] = [
                    row.locale,
                    row.ns,
                    row.hash,
                    row.sourceHash,
                    row.json,
                ].map(text);
                return locale && ns && hash && sourceHash && json ? [{ locale, ns, hash, sourceHash, json }] : [];
            });
        },
        setNamespace: async ({ locale, ns, hash, sourceHash, json }) => {
            await db.run(
                `INSERT INTO dictionaries (locale, ns, hash, sourceHash, json) VALUES (?, ?, ?, ?, ?)
                 ON CONFLICT (locale, ns) DO UPDATE SET
                     hash = excluded.hash, sourceHash = excluded.sourceHash, json = excluded.json`,
                [locale, ns, hash, sourceHash, json],
            );
        },
    };
}
