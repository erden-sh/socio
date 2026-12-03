import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { buildCatalog, type Sources } from '@socio/i18n/catalog';
import type { Dictionary } from '@socio/i18n/keys';

import { dictionaryCacheOn, type DictionaryCache, openCacheDb } from '../../src/data';
import { syncServerWords } from '../../src/i18n/server-words';
import type { AuthedFetch, AuthedRequestInit } from '../../src/net/authed-fetch';
import { manifestQuery } from '../../src/net/dictionaries';
import { createNodeSqliteDriver } from '../helpers/node-sqlite-driver';

// The workspace server's words against a fake server built from made-up
// dictionaries by the real build (buildCatalog), and a real cache.db.

const KEY = '3c'.repeat(32);
let directory: string;
beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'socio-words-'));
});
afterEach(() => {
    rmSync(directory, { recursive: true, force: true });
});

const english: Dictionary = { product: 'Socio', title: 'Settings', hello: 'Hi {{name}}' };
const spanish: Dictionary = { product: 'Socio', title: 'Configuración', hello: 'Hola {{name}}' };
const bundled = { 'en-US': { common: english }, 'es-419': { common: spanish } };

/** A server whose build is `sources`: its manifest (ETag `"m-<release>"`) and files, recording each request. */
function server(sources: Sources, release = '1') {
    const { manifest, files } = buildCatalog(sources, release);
    const calls: { path: string; init: AuthedRequestInit | undefined }[] = [];
    const etag = `"m-${release}"`;
    const fetch: AuthedFetch = async (path, init) => {
        calls.push({ path, init });
        if (path.startsWith('/i18n/manifest.json')) {
            const headers = (init?.headers ?? {}) as Record<string, string>;
            if (headers['if-none-match'] === etag) {
                return new Response(null, { status: 304, headers: { etag } });
            }
            return new Response(JSON.stringify(manifest), { status: 200, headers: { etag } });
        }
        const file = files.find((f) => path === `/i18n/${f.locale}/${f.ns}.${f.hash}.json`);
        return file ? new Response(file.text, { status: 200 }) : new Response('{}', { status: 404 });
    };
    return { fetch, calls, manifest };
}

async function run(fetch: AuthedFetch, locale = 'es-419', signal = new AbortController().signal) {
    const used: Record<string, Dictionary | null> = {};
    const withCache = async <T>(task: (cache: DictionaryCache) => Promise<T>) => {
        const { db } = await openCacheDb(createNodeSqliteDriver(), directory, KEY);
        try {
            return await task(dictionaryCacheOn(db));
        } finally {
            await db.close();
        }
    };
    const result = await syncServerWords({
        locale,
        namespaces: ['common'],
        bundled,
        fetch,
        withCache,
        apply: (tag, ns, dictionary) => {
            used[`${tag}/${ns}`] = dictionary;
        },
        signal,
    });
    return { result, used };
}

describe('the workspace server’s words', () => {
    it('takes a namespace whose source matches the bundled one, reads it anonymously, and keeps it', async () => {
        const fixed = { ...spanish, title: 'Ajustes' };
        const { fetch, calls } = server({ 'en-US': { common: english }, 'es-419': { common: fixed } });
        const { result, used } = await run(fetch);
        expect(result).toEqual({ used: ['es-419/common'], manifest: 'fresh' });
        expect(used).toEqual({ 'es-419/common': fixed });
        expect(calls.map((call) => call.path)).toEqual([
            manifestQuery(['es-419']),
            expect.stringMatching(/^\/i18n\/es-419\/common\.[0-9a-f]{12}\.json$/),
        ]);
        // en-US is the same as the bundle's: not read.
        expect(calls.every((call) => call.init?.anonymous === true)).toBe(true);
    });

    it('revalidates the manifest with its ETag: a 304 uses what cache.db kept and reads no file', async () => {
        const fixed = { ...spanish, title: 'Ajustes' };
        const first = server({ 'en-US': { common: english }, 'es-419': { common: fixed } });
        await run(first.fetch);
        const again = server({ 'en-US': { common: english }, 'es-419': { common: fixed } });
        const { result, used } = await run(again.fetch);
        expect(result).toEqual({ used: ['es-419/common'], manifest: 'not-modified' });
        expect(used).toEqual({ 'es-419/common': fixed });
        expect(again.calls).toHaveLength(1);
        const sent = (again.calls[0]?.init?.headers ?? {}) as Record<string, string>;
        expect(sent['if-none-match']).toBe('"m-1"');
    });

    it('uses the kept copy offline', async () => {
        const fixed = { ...spanish, title: 'Ajustes' };
        await run(server({ 'en-US': { common: english }, 'es-419': { common: fixed } }).fetch);
        const offline: AuthedFetch = async () => {
            throw new TypeError('Network request failed');
        };
        const { result, used } = await run(offline);
        expect(result).toEqual({ used: ['es-419/common'], manifest: 'failed' });
        expect(used).toEqual({ 'es-419/common': fixed });
    });

    it('ignores a server whose source differs (another release’s keys): the bundle wins', async () => {
        const newer = { ...english, subtitle: 'More' };
        const { fetch, calls } = server({
            'en-US': { common: newer },
            'es-419': { common: { ...spanish, title: 'Ajustes', subtitle: 'Más' } },
        });
        const { result, used } = await run(fetch);
        expect(result).toEqual({ used: [], manifest: 'fresh' });
        expect(used).toEqual({});
        expect(calls).toHaveLength(1);
        // A variable renamed is another source too.
        const renamed = server({ 'en-US': { common: { ...english, hello: 'Hi {{who}}' } } }, '2');
        expect((await run(renamed.fetch)).used).toEqual({});
    });

    it('puts the bundled words back when a later manifest no longer fits', async () => {
        const fixed = { ...spanish, title: 'Ajustes' };
        await run(server({ 'en-US': { common: english }, 'es-419': { common: fixed } }).fetch);
        const later = server({ 'en-US': { common: { ...english, subtitle: 'More' } } }, '2');
        const { result, used } = await run(later.fetch);
        expect(result.used).toEqual([]);
        // Kept copy used first, then taken back.
        expect(used).toEqual({ 'es-419/common': null });
    });

    it('never takes a file whose content doesn’t match its hash, nor a server without dictionaries', async () => {
        const { fetch: honest } = server({
            'en-US': { common: english },
            'es-419': { common: { ...spanish, title: 'Ajustes' } },
        });
        const tampered: AuthedFetch = async (path, init) =>
            path.startsWith('/i18n/es-419/')
                ? new Response(JSON.stringify({ ...spanish, title: 'Pwned' }), { status: 200 })
                : honest(path, init);
        expect((await run(tampered)).used).toEqual({});
        const old: AuthedFetch = async () => new Response('{"error":"Not found."}', { status: 404 });
        expect((await run(old)).result).toEqual({ used: [], manifest: 'unusable' });
    });

    it('reads nothing for the pseudo-locale', async () => {
        const { fetch, calls } = server({ 'en-US': { common: english } });
        expect((await run(fetch, 'en-XA')).result).toEqual({ used: [], manifest: 'skipped' });
        expect(calls).toEqual([]);
    });

    it('uses nothing once the scope stopped', async () => {
        const controller = new AbortController();
        const { fetch } = server({
            'en-US': { common: english },
            'es-419': { common: { ...spanish, title: 'Ajustes' } },
        });
        const stopping: AuthedFetch = async (path, init) => {
            controller.abort();
            return fetch(path, init);
        };
        expect((await run(stopping, 'es-419', controller.signal)).used).toEqual({});
    });
});
