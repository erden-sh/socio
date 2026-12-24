// Several plugin catalogs per instance (socio-7): URL entries in
// PLUGIN_CATALOGS, catalogs admins add behind PLUGIN_CATALOG_SOURCES,
// fetching with a last good copy, first-listed-wins precedence, refresh,
// and the admin routes. Catalogs are served from a loopback server; no
// other network.
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { Hono } from 'hono';
import { afterEach, expect, it } from 'vitest';

import type { AppEnv } from '@socio/foundation/http/app-env';
import type { User } from '@socio/shared/types';

import { fetchCatalogDocument, writeCachedCatalog } from '../src/server/plugins/catalog-fetch.js';
import {
    catalogHostRefusal,
    catalogsFromEnv,
    catalogSourceAllows,
    catalogSourcesFromEnv,
    pluginOAuthScopes,
    readCatalog,
} from '../src/server/plugins/catalog.js';
import { storedAdminCatalogEntries, type CatalogStateView } from '../src/server/plugins/catalogs.js';
import type { CatalogRef, CatalogSources } from '../src/server/plugins/contract.js';
import { pluginsSchema } from '../src/server/plugins/migrations.js';
import { pluginRoutes } from '../src/server/plugins/routes.js';
import { PluginService } from '../src/server/plugins/service.js';
import type { WorkspaceAuditEntry } from '../src/server/workspace/contract.js';

import { testDatabase } from './helpers/test-database.js';

const TOKEN = 'fake-catalog-token-0123456789abcdef';
const cleanup: Array<() => unknown> = [];
afterEach(async () => {
    for (const fn of cleanup.splice(0).reverse()) {
        await fn();
    }
});

const ada: User = { id: 'ada', name: 'Ada', role: 'admin' };

function entry(id: string, patch: Record<string, unknown> = {}) {
    return {
        id,
        name: `Plugin ${id}`,
        version: '1.0.0',
        author: 'Elsewhere',
        description: 'A third-party plugin.',
        display: 'tab',
        permissions: [],
        service: { image: `company-brain-plugin-${id}@sha256:${'cd'.repeat(32)}`, port: 8080 },
        ...patch,
    };
}

function catalogFile(plugins: unknown[]) {
    const dir = mkdtempSync(join(tmpdir(), 'cb-catalogs-'));
    const path = join(dir, 'local.json');
    writeFileSync(path, JSON.stringify({ plugins }));
    return path;
}

type Handler = (headers: IncomingHttpHeaders) => { status: number; body?: string; headers?: Record<string, string> };

/** A loopback catalog server: each path's answer, and every request it heard. */
async function catalogServer() {
    const routes = new Map<string, Handler>();
    const heard: Array<{ path: string; headers: IncomingHttpHeaders }> = [];
    const server: Server = createServer((req, res) => {
        heard.push({ path: req.url ?? '', headers: req.headers });
        const handler = routes.get((req.url ?? '').split('?')[0]!);
        const answer = handler ? handler(req.headers) : { status: 404, body: 'no' };
        res.writeHead(answer.status, { 'content-type': 'application/json', ...answer.headers });
        res.end(answer.body ?? '');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    cleanup.push(() => new Promise((resolve) => server.close(resolve)));
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const serve = (path: string, plugins: unknown[] | Handler) =>
        routes.set(
            path,
            typeof plugins === 'function' ? plugins : () => ({ status: 200, body: JSON.stringify({ plugins }) }),
        );
    return { origin, serve, heard, routes };
}

function service(
    catalogs: readonly CatalogRef[],
    options: {
        db?: DatabaseSync;
        sources?: CatalogSources;
        hostRefusal?: string;
        cacheDir?: string;
        env?: Record<string, string | undefined>;
        fetch?: typeof fetch;
        lines?: string[];
    } = {},
) {
    const db = options.db ?? testDatabase();
    if (!options.db) {
        cleanup.push(() => db.close());
    }
    return new PluginService(db, {
        catalogs,
        socioVersion: '0.74.0',
        parentOrigin: 'https://brain.example.com',
        users: () => [ada],
        log: (line) => options.lines?.push(line),
        catalogSources: options.sources,
        catalogHostRefusal: options.hostRefusal,
        catalogCacheDir: options.cacheDir,
        catalogEnv: options.env ?? {},
        catalogTimeoutMs: 2000,
        ...(options.fetch ? { catalogFetch: options.fetch } : {}),
    });
}

const ids = (plugins: PluginService) => plugins.catalogEntries().map((manifest) => manifest.id);
const states = (plugins: PluginService) =>
    plugins.catalogs.list().map(({ label, state, pinned, kind }) => ({ label, kind, pinned, state }));

function routes(plugins: PluginService, audited: WorkspaceAuditEntry[]) {
    const app = new Hono<AppEnv>();
    app.use('*', async (c, next) => {
        c.set('user', { id: 'ada', name: 'Ada', role: 'admin' });
        await next();
    });
    app.route('/api', pluginRoutes(plugins, {} as never, { audit: (line) => void audited.push(line) }));
    return app;
}

// ---- env parsing --------------------------------------------------------

it('parses the old PLUGIN_CATALOGS forms exactly as before, and the new URL entries', () => {
    expect(catalogsFromEnv({ PLUGIN_CATALOGS: 'bundled:social-strategy,file:/run/catalog.json' })).toEqual([
        { kind: 'bundled', id: 'social-strategy' },
        { kind: 'file', path: '/run/catalog.json' },
    ]);
    expect(catalogsFromEnv({ PLUGIN_CATALOGS: 'off' })).toEqual([]);
    expect(
        catalogsFromEnv({
            PLUGIN_CATALOGS:
                'https://catalog.example.com/plugins.json|CATALOG_TOKEN, file:/run/catalog.json, http://127.0.0.1:9/c.json',
        }),
    ).toEqual([
        { kind: 'url', url: 'https://catalog.example.com/plugins.json', tokenEnv: 'CATALOG_TOKEN' },
        { kind: 'file', path: '/run/catalog.json' },
        { kind: 'url', url: 'http://127.0.0.1:9/c.json' },
    ]);
    // Plain http only on loopback; no credentials in the URL; a real env name after |.
    expect(() => catalogsFromEnv({ PLUGIN_CATALOGS: 'http://catalog.example.com/c.json' })).toThrow(/https/);
    expect(() =>
        catalogsFromEnv({ PLUGIN_CATALOGS: 'https://user:hunter2-secret@catalog.example.com/c.json' }),
    ).toThrow(/user name or password/);
    expect(() => catalogsFromEnv({ PLUGIN_CATALOGS: 'https://catalog.example.com/c.json|not a name' })).toThrow(
        /env variable/,
    );
    // The error never repeats the URL (its query string may be private).
    try {
        catalogsFromEnv({ PLUGIN_CATALOGS: 'http://catalog.example.com/c.json?key=private-value' });
    } catch (error) {
        expect(String(error)).not.toContain('private-value');
    }
    // The host policy applies to URL catalogs as to files.
    expect(() =>
        catalogsFromEnv({
            PLUGIN_CATALOGS: 'https://catalog.example.com/c.json',
            HOST: 'other.example.com',
            PLUGIN_CATALOG_HOSTS: 'brain.example.com',
        }),
    ).toThrow(/not in PLUGIN_CATALOG_HOSTS/);
});

it('reads PLUGIN_CATALOG_SOURCES as origins and host suffixes, closed when unset', () => {
    expect(catalogSourcesFromEnv({})).toEqual({ origins: [], suffixes: [] });
    const sources = catalogSourcesFromEnv({
        PLUGIN_CATALOG_SOURCES: 'https://catalog.example.com, .example.test',
    });
    expect(sources).toEqual({ origins: ['https://catalog.example.com'], suffixes: ['.example.test'] });
    expect(catalogSourceAllows(sources, new URL('https://catalog.example.com/a.json'))).toBe(true);
    expect(catalogSourceAllows(sources, new URL('https://catalog.example.com:8443/a.json'))).toBe(false);
    expect(catalogSourceAllows(sources, new URL('https://a.example.test/a.json'))).toBe(true);
    expect(catalogSourceAllows(sources, new URL('https://example.test/a.json'))).toBe(false);
    expect(catalogSourceAllows(sources, new URL('https://a.example.test.evil.example.com/'))).toBe(false);
    expect(() => catalogSourcesFromEnv({ PLUGIN_CATALOG_SOURCES: 'https://catalog.example.com/path' })).toThrow(
        /https origin/,
    );
    expect(() => catalogSourcesFromEnv({ PLUGIN_CATALOG_SOURCES: 'http://catalog.example.com' })).toThrow(
        /https origin/,
    );
    expect(catalogHostRefusal({ HOST: 'brain.example.com' })).toBeUndefined();
    expect(catalogHostRefusal({ HOST: 'brain.example.com', PLUGIN_CATALOG_DENY_HOSTS: 'brain.example.com' })).toMatch(
        /PLUGIN_CATALOG_DENY_HOSTS/,
    );
});

// ---- the add gate -------------------------------------------------------

it('refuses an add while PLUGIN_CATALOG_SOURCES is unset, naming the setting', async () => {
    const audited: WorkspaceAuditEntry[] = [];
    const app = routes(service([]), audited);
    const answer = await app.request('/api/plugins/catalogs', {
        method: 'POST',
        body: JSON.stringify({ url: 'https://catalog.example.com/c.json' }),
    });
    expect(answer.status).toBe(403);
    expect(await answer.json()).toEqual({
        error: 'Admins can’t add catalogs until the operator sets PLUGIN_CATALOG_SOURCES.',
        code: 'plugins.catalog_sources_unset',
        params: { setting: 'PLUGIN_CATALOG_SOURCES' },
    });
    expect(audited).toEqual([]);
});

it('says in the list whether admins may add catalogs, with the code an add would get', async () => {
    const closed = await routes(service([]), []).request('/api/plugins/catalogs');
    expect(((await closed.json()) as { adding: unknown }).adding).toEqual({
        allowed: false,
        code: 'plugins.catalog_sources_unset',
        params: { setting: 'PLUGIN_CATALOG_SOURCES' },
    });
    const open = service([], { sources: { origins: ['https://catalog.example.com'], suffixes: [] } });
    const listed = await routes(open, []).request('/api/plugins/catalogs');
    expect(((await listed.json()) as { adding: unknown }).adding).toEqual({ allowed: true });
    const denied = service([], {
        sources: { origins: ['https://catalog.example.com'], suffixes: [] },
        hostRefusal: 'no',
    });
    expect(denied.catalogs.adding()).toEqual({ allowed: false, code: 'plugins.catalog_host_refused' });
});

it('adds a catalog from an allowed origin, fetches it, offers it and audits the add', async () => {
    const remote = await catalogServer();
    remote.serve('/c.json', [entry('remote-one')]);
    const plugins = service([], { sources: { origins: [remote.origin], suffixes: [] } });
    const audited: WorkspaceAuditEntry[] = [];
    const app = routes(plugins, audited);
    const answer = await app.request('/api/plugins/catalogs', {
        method: 'POST',
        body: JSON.stringify({ url: `${remote.origin}/c.json?view=private-query` }),
    });
    expect(answer.status).toBe(200);
    const body = (await answer.json()) as { catalog: CatalogStateView };
    expect(body.catalog).toMatchObject({ kind: 'url', pinned: false, state: 'ok', entries: 1, addedBy: 'ada' });
    expect(body.catalog.label).toBe(new URL(remote.origin).host);
    expect(JSON.stringify(body)).not.toContain('private-query');
    expect(ids(plugins)).toEqual(['remote-one']);
    expect(plugins.catalogSource('remote-one')).toMatchObject({ kind: 'url', label: new URL(remote.origin).host });
    expect(audited).toHaveLength(1);
    expect(audited[0]).toMatchObject({ actor: 'ada', action: 'create', targetKind: 'plugin_catalog' });
    expect(audited[0]!.detail).not.toContain('private-query');
    // The same URL twice is refused.
    const again = await app.request('/api/plugins/catalogs', {
        method: 'POST',
        body: JSON.stringify({ url: `${remote.origin}/c.json?view=private-query` }),
    });
    expect(again.status).toBe(409);
    expect(((await again.json()) as { code: string }).code).toBe('plugins.catalog_exists');
});

it('allows a host suffix match over https, and refuses a host outside the sources', async () => {
    const heard: string[] = [];
    const fake: typeof fetch = async (input) => {
        heard.push(String(input));
        return new Response(JSON.stringify({ plugins: [entry('suffix-one')] }), { status: 200 });
    };
    const plugins = service([], { sources: { origins: [], suffixes: ['.example.test'] }, fetch: fake });
    const added = await plugins.catalogs.add({ url: 'https://catalog.example.test/c.json' }, 'ada');
    expect(added).toMatchObject({ state: 'ok', label: 'catalog.example.test' });
    expect(ids(plugins)).toEqual(['suffix-one']);
    await expect(plugins.catalogs.add({ url: 'https://catalog.example.com/c.json' }, 'ada')).rejects.toMatchObject({
        code: 'plugins.catalog_source_refused',
        status: 403,
        params: { host: 'catalog.example.com', setting: 'PLUGIN_CATALOG_SOURCES' },
    });
    expect(heard).toEqual(['https://catalog.example.test/c.json']);
});

it('refuses adds where the instance-host policy refuses catalogs, and never offers saved ones there', async () => {
    const remote = await catalogServer();
    remote.serve('/c.json', [entry('remote-one')]);
    const db = testDatabase();
    cleanup.push(() => db.close());
    const sources = { origins: [remote.origin], suffixes: [] };
    const open = service([], { db, sources });
    await open.catalogs.add({ url: `${remote.origin}/c.json` }, 'ada');
    expect(ids(open)).toEqual(['remote-one']);
    // The same database on a denied host.
    const refusal = catalogHostRefusal({ HOST: 'other.example.com', PLUGIN_CATALOG_HOSTS: 'brain.example.com' });
    const denied = service([], { db, sources, hostRefusal: refusal });
    await denied.refreshCatalogs();
    expect(ids(denied)).toEqual([]);
    expect(denied.catalogs.list()).toMatchObject([{ state: 'refused', code: 'host_refused' }]);
    await expect(denied.catalogs.add({ url: `${remote.origin}/d.json` }, 'ada')).rejects.toMatchObject({
        code: 'plugins.catalog_host_refused',
        status: 403,
    });
    // And a saved catalog whose origin the sources no longer list.
    const narrowed = service([], { db, sources: { origins: ['https://catalog.example.com'], suffixes: [] } });
    expect(ids(narrowed)).toEqual([]);
    expect(narrowed.catalogs.list()[0]).toMatchObject({ state: 'refused', code: 'source_refused' });
    expect(narrowed.catalogs.list()[0]!.reason).toMatch(/PLUGIN_CATALOG_SOURCES doesn’t list/);
});

// ---- failures and the last good copy ------------------------------------

it('offers a good file beside a failing URL catalog, which shows its error', async () => {
    const remote = await catalogServer();
    remote.serve('/broken.json', () => ({ status: 500, body: 'oops' }));
    const file = catalogFile([entry('local-one')]);
    const lines: string[] = [];
    const plugins = service(
        [
            { kind: 'url', url: `${remote.origin}/broken.json` },
            { kind: 'file', path: file },
        ],
        { lines },
    );
    // Before any fetch the file is offered at once; the URL is pending.
    expect(ids(plugins)).toEqual(['local-one']);
    expect(states(plugins).map((item) => item.state)).toEqual(['pending', 'ok']);
    await plugins.refreshCatalogs();
    expect(ids(plugins)).toEqual(['local-one']);
    const [url, local] = plugins.catalogs.list();
    expect(url).toMatchObject({ state: 'failed', code: 'http_status', entries: 0, pinned: true });
    expect(url!.reason).toMatch(/answered HTTP 500/);
    expect(local).toMatchObject({ kind: 'file', label: 'local.json', state: 'ok', entries: 1 });
    expect(lines.filter((line) => line.includes('could not be fetched'))).toHaveLength(1);
});

it('serves the last good copy while a fetch fails, and offers nothing without one', async () => {
    const remote = await catalogServer();
    remote.serve('/c.json', [entry('remote-one')]);
    const cacheDir = mkdtempSync(join(tmpdir(), 'cb-catalog-cache-'));
    const ref: CatalogRef = { kind: 'url', url: `${remote.origin}/c.json` };
    const first = service([ref], { cacheDir });
    await first.refreshCatalogs();
    expect(ids(first)).toEqual(['remote-one']);
    const goodAt = first.catalogs.list()[0]!.lastGoodAt!;
    // The catalog goes down; a restart offers the kept copy before any fetch.
    remote.serve('/c.json', () => ({ status: 503 }));
    const restarted = service([ref], { cacheDir });
    expect(ids(restarted)).toEqual(['remote-one']);
    expect(restarted.catalogs.list()[0]).toMatchObject({ state: 'stale', lastGoodAt: goodAt });
    await restarted.refreshCatalogs();
    expect(ids(restarted)).toEqual(['remote-one']);
    expect(restarted.catalogs.list()[0]).toMatchObject({ state: 'stale', lastGoodAt: goodAt, code: 'http_status' });
    // Without a kept copy, the same failure offers nothing.
    const bare = service([ref], {});
    await bare.refreshCatalogs();
    expect(ids(bare)).toEqual([]);
    expect(bare.catalogs.list()[0]).toMatchObject({ state: 'failed' });
});

it('skips a URL catalog entry for a plugin this build ships as a problem, not a boot refusal', async () => {
    const remote = await catalogServer();
    remote.serve('/c.json', [entry('social-strategy'), entry('remote-one')]);
    const plugins = service([{ kind: 'url', url: `${remote.origin}/c.json` }]);
    await plugins.refreshCatalogs();
    expect(ids(plugins)).toEqual(['remote-one']);
    expect(plugins.catalogProblems()).toMatchObject([{ id: 'social-strategy', kind: 'invalid', entry: 1 }]);
    // A file doing the same still refuses boot.
    expect(() => service([{ kind: 'file', path: catalogFile([entry('social-strategy')]) }])).toThrow(/already ships/);
});

it('refuses too large bodies, too many redirects and non-JSON answers, without throwing out of refresh', async () => {
    const remote = await catalogServer();
    remote.serve('/big.json', () => ({ status: 200, body: `{"plugins":[],"pad":"${'x'.repeat(1024 * 1024)}"}` }));
    remote.serve('/a', () => ({ status: 302, headers: { location: '/b' } }));
    remote.serve('/b', () => ({ status: 302, headers: { location: '/c' } }));
    remote.serve('/c', () => ({ status: 302, headers: { location: '/d' } }));
    remote.serve('/text', () => ({ status: 200, body: 'not json' }));
    await expect(fetchCatalogDocument(`${remote.origin}/big.json`)).rejects.toMatchObject({ code: 'too_large' });
    await expect(fetchCatalogDocument(`${remote.origin}/a`)).rejects.toMatchObject({ code: 'too_many_redirects' });
    await expect(fetchCatalogDocument(`${remote.origin}/text`)).rejects.toMatchObject({ code: 'not_json' });
    // A catalog that never answers is given up on at the time limit.
    const silent = createServer(() => undefined);
    await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve));
    cleanup.push(() => {
        silent.closeAllConnections();
        return new Promise((resolve) => silent.close(resolve));
    });
    const port = (silent.address() as AddressInfo).port;
    await expect(fetchCatalogDocument(`http://127.0.0.1:${port}/c.json`, { timeoutMs: 200 })).rejects.toMatchObject({
        code: 'timeout',
    });
    expect(remote.heard.every((request) => request.headers['user-agent'] === 'socio-catalog/1')).toBe(true);
});

// ---- precedence ---------------------------------------------------------

it('offers the first catalog’s copy of a duplicate id and records the later copy once', async () => {
    const remote = await catalogServer();
    remote.serve('/c.json', [entry('shared', { version: '2.0.0' }), entry('remote-one')]);
    const file = catalogFile([entry('shared', { version: '1.0.0' })]);
    const lines: string[] = [];
    const plugins = service(
        [
            { kind: 'file', path: file },
            { kind: 'url', url: `${remote.origin}/c.json` },
        ],
        { lines },
    );
    await plugins.refreshCatalogs();
    await plugins.refreshCatalogs();
    expect(ids(plugins)).toEqual(['shared', 'remote-one']);
    expect(plugins.catalogEntries().find((manifest) => manifest.id === 'shared')!.version).toBe('1.0.0');
    expect(plugins.catalogSource('shared')).toMatchObject({ kind: 'file', label: 'local.json' });
    const [, url] = plugins.catalogs.list();
    expect(url!.problems).toEqual([
        expect.objectContaining({ kind: 'duplicate', id: 'shared', entry: 1, offeredFrom: file }),
    ]);
    expect(url!.problems[0]!.reason).toBe(`shared is also listed in ${file}; the copy from ${file} is offered.`);
    // Duplicates are not skipped entries: the Plugins page's list stays as it was.
    expect(plugins.catalogProblems()).toEqual([]);
    expect(lines.filter((line) => line.includes('also lists shared'))).toHaveLength(1);
});

it('puts pinned catalogs before admin ones, and admin ones in their order', async () => {
    const remote = await catalogServer();
    remote.serve('/pinned.json', [entry('shared', { version: '1.0.0' })]);
    remote.serve('/a.json', [entry('shared', { version: '2.0.0' }), entry('both', { version: '2.0.0' })]);
    remote.serve('/b.json', [entry('both', { version: '3.0.0' })]);
    const plugins = service([{ kind: 'url', url: `${remote.origin}/pinned.json` }], {
        sources: { origins: [remote.origin], suffixes: [] },
    });
    const a = await plugins.catalogs.add({ url: `${remote.origin}/a.json` }, 'ada');
    const b = await plugins.catalogs.add({ url: `${remote.origin}/b.json` }, 'ada');
    await plugins.refreshCatalogs();
    const version = (id: string) => plugins.catalogEntries().find((manifest) => manifest.id === id)!.version;
    expect(version('shared')).toBe('1.0.0');
    expect(version('both')).toBe('2.0.0');
    const audited: WorkspaceAuditEntry[] = [];
    const app = routes(plugins, audited);
    const moved = await app.request('/api/plugins/catalogs/order', {
        method: 'PUT',
        body: JSON.stringify({ ids: [b.id, a.id] }),
    });
    expect(moved.status).toBe(200);
    expect(version('both')).toBe('3.0.0');
    expect(plugins.catalogs.list().map((item) => item.position)).toEqual([1, 2, 3]);
    expect(audited).toMatchObject([{ action: 'move', targetKind: 'plugin_catalog' }]);
    const bad = await app.request('/api/plugins/catalogs/order', {
        method: 'PUT',
        body: JSON.stringify({ ids: [a.id] }),
    });
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { code: string }).code).toBe('plugins.catalog_order_invalid');
    // A pinned catalog can't be removed; an admin's can, and is audited.
    const pinned = await app.request('/api/plugins/catalogs/env-1', { method: 'DELETE' });
    expect(pinned.status).toBe(409);
    expect(((await pinned.json()) as { code: string }).code).toBe('plugins.catalog_pinned');
    const removed = await app.request(`/api/plugins/catalogs/${b.id}`, { method: 'DELETE' });
    expect(removed.status).toBe(200);
    expect(version('both')).toBe('2.0.0');
    expect(audited.map((line) => line.action)).toEqual(['move', 'delete']);
});

// ---- tokens -------------------------------------------------------------

it('sends the token to the catalog’s own origin only, never across a redirect, and keeps it out of logs', async () => {
    const home = await catalogServer();
    const other = await catalogServer();
    other.serve('/moved.json', [entry('moved-one')]);
    home.serve('/c.json', [entry('home-one')]);
    home.serve('/redirect.json', () => ({ status: 302, headers: { location: `${other.origin}/moved.json` } }));
    home.serve('/fails.json', (headers) => ({ status: 401, body: `{"echo":"${headers.authorization}"}` }));
    const lines: string[] = [];
    const plugins = service(
        [
            { kind: 'url', url: `${home.origin}/c.json`, tokenEnv: 'CATALOG_TOKEN' },
            { kind: 'url', url: `${home.origin}/redirect.json`, tokenEnv: 'CATALOG_TOKEN' },
            { kind: 'url', url: `${home.origin}/fails.json`, tokenEnv: 'CATALOG_TOKEN' },
        ],
        { env: { CATALOG_TOKEN: TOKEN }, lines },
    );
    await plugins.refreshCatalogs();
    expect(ids(plugins).sort()).toEqual(['home-one', 'moved-one']);
    expect(home.heard.every((request) => request.headers.authorization === `Bearer ${TOKEN}`)).toBe(true);
    expect(other.heard).toHaveLength(1);
    expect(other.heard[0]!.headers.authorization).toBeUndefined();
    expect(plugins.catalogs.list()[2]).toMatchObject({ state: 'failed', authenticated: true });
    const everything = JSON.stringify([lines, plugins.catalogs.list()]);
    expect(everything).not.toContain(TOKEN);
});

it('reads a pinned token from its _FILE, and an admin catalog’s from Socio Secrets by name', async () => {
    const remote = await catalogServer();
    remote.serve('/c.json', (headers) =>
        headers.authorization === `Bearer ${TOKEN}`
            ? { status: 200, body: JSON.stringify({ plugins: [entry('secret-one')] }) }
            : { status: 401 },
    );
    const dir = mkdtempSync(join(tmpdir(), 'cb-catalog-token-'));
    writeFileSync(join(dir, 'token'), `${TOKEN}\n`);
    const pinned = service([{ kind: 'url', url: `${remote.origin}/c.json`, tokenEnv: 'CATALOG_TOKEN' }], {
        env: { CATALOG_TOKEN_FILE: join(dir, 'token') },
    });
    await pinned.refreshCatalogs();
    expect(ids(pinned)).toEqual(['secret-one']);

    const admin = service([], { sources: { origins: [remote.origin], suffixes: [] } });
    const read: string[] = [];
    admin.catalogs.useSecrets((name) => {
        read.push(name);
        return name === 'CATALOG_TOKEN' ? TOKEN : undefined;
    });
    const missing = await admin.catalogs.add({ url: `${remote.origin}/c.json`, secretName: 'NOT_SET' }, 'ada');
    expect(missing).toMatchObject({ state: 'failed', code: 'token_missing', secretName: 'NOT_SET' });
    await admin.catalogs.remove(missing.id);
    const added = await admin.catalogs.add({ url: `${remote.origin}/c.json`, secretName: 'CATALOG_TOKEN' }, 'ada');
    expect(added).toMatchObject({ state: 'ok', authenticated: true, secretName: 'CATALOG_TOKEN' });
    expect(read).toEqual(['NOT_SET', 'CATALOG_TOKEN']);
    await expect(
        admin.catalogs.add({ url: `${remote.origin}/d.json`, secretName: 'lower case' }, 'ada'),
    ).rejects.toMatchObject({ code: 'plugins.catalog_secret_invalid' });
});

// ---- refresh ------------------------------------------------------------

it('replaces the offers on refresh, as a restart would: updates seen, removed entries gone', async () => {
    const remote = await catalogServer();
    remote.serve('/c.json', [entry('one'), entry('two')]);
    const plugins = service([{ kind: 'url', url: `${remote.origin}/c.json` }]);
    await plugins.refreshCatalogs();
    expect(ids(plugins)).toEqual(['one', 'two']);
    remote.serve('/c.json', [entry('one', { version: '1.1.0' })]);
    const audited: WorkspaceAuditEntry[] = [];
    const answer = await routes(plugins, audited).request('/api/plugins/catalogs/refresh', { method: 'POST' });
    expect(answer.status).toBe(200);
    expect(ids(plugins)).toEqual(['one']);
    expect(plugins.catalogEntries()[0]!.version).toBe('1.1.0');
    const listed = (await (await routes(plugins, audited).request('/api/plugins')).json()) as {
        catalog: Array<{ id: string; source?: { kind: string } }>;
    };
    expect(listed.catalog).toMatchObject([{ id: 'one', source: { kind: 'url' } }]);
    const state = (await (await routes(plugins, audited).request('/api/plugins/catalogs')).json()) as {
        catalogs: CatalogStateView[];
    };
    expect(state.catalogs).toMatchObject([{ id: 'env-1', state: 'ok', entries: 1 }]);
    expect(plugins.catalogs.refreshDue()).toBe(false);
});

// ---- the migration ------------------------------------------------------

it('adds only the plugin_catalogs table, leaving the other tables as they were', () => {
    const migrations = pluginsSchema.migrations ?? [];
    const at = migrations.findIndex((migration) => migration.version === 6);
    const last = migrations[at]!;
    expect(last).toMatchObject({ version: 6, phase: 'expand' });
    const db = new DatabaseSync(':memory:');
    cleanup.push(() => db.close());
    const schema = () =>
        (
            db
                .prepare("SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY name")
                .all() as Array<{
                name: string;
                sql: string;
            }>
        ).map((row) => `${row.name}: ${row.sql}`);
    for (const migration of migrations.slice(0, at)) {
        db.exec(migration.up as string);
    }
    const before = schema();
    db.exec(last.up as string);
    const after = schema();
    expect(after.filter((line) => !before.includes(line))).toEqual([
        expect.stringMatching(/^plugin_catalogs: CREATE TABLE plugin_catalogs\(/),
        'plugin_catalogs_url: CREATE UNIQUE INDEX plugin_catalogs_url ON plugin_catalogs(url)',
    ]);
    expect(before.filter((line) => !after.includes(line))).toEqual([]);
});

// ---- review fixes -------------------------------------------------------

it('offers the kept copy of an admin catalog another runtime added after this one started', async () => {
    const remote = await catalogServer();
    remote.serve('/c.json', [entry('remote-one')]);
    const cacheDir = mkdtempSync(join(tmpdir(), 'cb-catalog-shared-'));
    const db = testDatabase();
    cleanup.push(() => db.close());
    const sources = { origins: [remote.origin], suffixes: [] };
    const b = service([], { db, sources, cacheDir });
    const a = service([], { db, sources, cacheDir });
    await a.catalogs.add({ url: `${remote.origin}/c.json` }, 'ada');
    expect(ids(a)).toEqual(['remote-one']);
    // The catalog goes down before B ever fetched it.
    remote.serve('/c.json', () => ({ status: 503 }));
    await b.refreshCatalogs();
    expect(ids(b)).toEqual(['remote-one']);
    expect(b.catalogs.list()[0]).toMatchObject({ state: 'stale', code: 'http_status' });
    await b.refreshCatalogs();
    expect(ids(b)).toEqual(['remote-one']);
});

it('keeps each copy through a temporary file of its own, leaving none behind', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cb-catalog-write-'));
    const url = 'https://catalog.example.com/c.json';
    for (let round = 0; round < 3; round++) {
        writeCachedCatalog(dir, url, { fetchedAt: round, document: { plugins: [] } });
    }
    const files = readdirSync(dir);
    expect(files).toHaveLength(1);
    expect(files[0]).toMatch(/^[0-9a-f]{32}\.json$/);
    // A write that fails (the kept file's name is taken by a directory) removes its temporary file.
    const [target] = files;
    rmSync(join(dir, target!));
    mkdirSync(join(dir, target!));
    writeFileSync(join(dir, target!, 'x'), 'x');
    expect(() => writeCachedCatalog(dir, url, { fetchedAt: 9, document: { plugins: [] } })).toThrow();
    expect(readdirSync(dir)).toEqual([target]);
});

it('refuses concurrent adds past the limit or of the same URL, while another writer holds the lock', async () => {
    // A database file, so a second connection can hold the write lock the
    // way another runtime of the deploy would.
    const dir = mkdtempSync(join(tmpdir(), 'cb-catalog-race-'));
    const path = join(dir, 'socio.sqlite');
    const template = testDatabase();
    writeFileSync(path, template.serialize());
    template.close();
    const db = new DatabaseSync(path);
    const other = new DatabaseSync(path);
    cleanup.push(() => {
        other.close();
        db.close();
    });
    const fake: typeof fetch = async () => new Response(JSON.stringify({ plugins: [] }), { status: 200 });
    const plugins = service([], { db, sources: { origins: [], suffixes: ['.example.test'] }, fetch: fake });
    for (let n = 0; n < 18; n++) {
        await plugins.catalogs.add({ url: `https://c${n}.example.test/c.json` }, 'ada');
    }
    const rows = () =>
        db.prepare('SELECT url, position FROM plugin_catalogs').all() as Array<{ url: string; position: number }>;
    /** Both adds start while `other` holds the write lock, which it lets go once both are waiting. */
    const race = async (first: string, second: string) => {
        other.exec('BEGIN IMMEDIATE');
        const adds = [plugins.catalogs.add({ url: first }, 'ada'), plugins.catalogs.add({ url: second }, 'ada')];
        await new Promise((resolve) => setTimeout(resolve, 50));
        other.exec('COMMIT');
        return Promise.allSettled(adds);
    };
    const same = await race('https://same.example.test/c.json', 'https://same.example.test/c.json');
    expect(same.map((result) => result.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(same.find((result) => result.status === 'rejected')).toMatchObject({
        reason: { code: 'plugins.catalog_exists' },
    });
    expect(rows()).toHaveLength(19);
    const last = await race('https://x.example.test/c.json', 'https://y.example.test/c.json');
    expect(last.map((result) => result.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(last.find((result) => result.status === 'rejected')).toMatchObject({
        reason: { code: 'plugins.catalog_limit' },
    });
    // What was written, not what the list derives: 20 rows, distinct URLs, distinct stored positions.
    const stored = rows();
    expect(stored).toHaveLength(20);
    expect(new Set(stored.map((row) => row.url)).size).toBe(20);
    expect(new Set(stored.map((row) => row.position)).size).toBe(20);
});

it('numbers a duplicate by its place in the document, skipped entries counted', () => {
    const first = catalogFile([entry('shared')]);
    const second = catalogFile([entry('broken', { futureField: 1 }), entry('shared', { version: '2.0.0' })]);
    const { duplicates, problems } = readCatalog(
        [
            { kind: 'file', path: first },
            { kind: 'file', path: second },
        ],
        { socioVersion: '0.74.0' },
    );
    expect(problems).toMatchObject([{ catalog: second, entry: 1, id: 'broken' }]);
    expect(duplicates).toMatchObject([{ catalog: second, entry: 2, id: 'shared', kind: 'duplicate' }]);
    const plugins = service([
        { kind: 'file', path: first },
        { kind: 'file', path: second },
    ]);
    expect(plugins.catalogs.list()[1]!.problems).toMatchObject([
        { kind: 'invalid', entry: 1 },
        { kind: 'duplicate', entry: 2 },
    ]);
});

it('grants connected-agent scopes at boot from admin catalogs the policy allows, from their kept copies', async () => {
    const remote = await catalogServer();
    remote.serve('/c.json', [
        entry('tooled', {
            permissions: ['notes:read'],
            mcp: { tools: [{ name: 'look', description: 'Looks.', scope: 'notes:read' }] },
        }),
    ]);
    const dir = mkdtempSync(join(tmpdir(), 'cb-catalog-scopes-'));
    const path = join(dir, 'socio.sqlite');
    const template = testDatabase();
    writeFileSync(path, template.serialize());
    template.close();
    const cacheDir = join(dir, 'plugin-catalogs');
    const sources = { origins: [remote.origin], suffixes: [] };
    const db = new DatabaseSync(path);
    const plugins = service([], { db, sources, cacheDir });
    await plugins.catalogs.add({ url: `${remote.origin}/c.json` }, 'ada');
    expect(pluginOAuthScopes([], { after: plugins.catalogs.adminEntries() }).scopes).toEqual(['plugins:tooled:read']);
    db.close();
    // What Better Auth reads before the stores open: the database, read-only.
    const allowed = storedAdminCatalogEntries(path, { sources, cacheDir, socioVersion: '0.74.0' });
    expect(pluginOAuthScopes([], { after: allowed }).scopes).toEqual(['plugins:tooled:read']);
    // Outside the policy, none.
    expect(storedAdminCatalogEntries(path, { cacheDir })).toEqual([]);
    expect(storedAdminCatalogEntries(path, { sources, cacheDir, hostRefusal: 'denied' })).toEqual([]);
    expect(storedAdminCatalogEntries(join(dir, 'missing.sqlite'), { sources, cacheDir })).toEqual([]);
});

// ---- a token saved with the catalog (socio-7 review) ------------------------

/** Socio Secrets as the catalogs see them: in memory, refusing a taken name like the service. */
function secretsFake(existing: Record<string, string> = {}) {
    const values = new Map(Object.entries(existing));
    const made: Array<{ actor: string; name: string; description: string }> = [];
    const removed: string[] = [];
    return {
        values,
        made,
        removed,
        read: (name: string) => values.get(name),
        writer: {
            has: (name: string) => values.has(name),
            create: async (actor: string, input: { name: string; description: string; value: string }) => {
                if (values.has(input.name)) {
                    throw Object.assign(new Error('taken'), { code: 'workspace-secrets.name_taken' });
                }
                values.set(input.name, input.value);
                made.push({ actor, name: input.name, description: input.description });
                return { id: input.name };
            },
            remove: async (_actor: string, id: string) => {
                values.delete(id);
                removed.push(id);
            },
        },
    };
}

it('saves a catalog’s token as a new Socio Secret with the catalog, and fetches with it', async () => {
    const remote = await catalogServer();
    remote.serve('/private.json', (headers) =>
        headers.authorization === 'Bearer fake-new-token'
            ? { status: 200, body: JSON.stringify({ plugins: [entry('private-one')] }) }
            : { status: 401, body: 'no' },
    );
    const plugins = service([], { sources: { origins: [remote.origin], suffixes: [] } });
    const secrets = secretsFake();
    plugins.catalogs.useSecrets(secrets.read, secrets.writer);
    const audited: WorkspaceAuditEntry[] = [];
    const answer = await routes(plugins, audited).request('/api/plugins/catalogs', {
        method: 'POST',
        body: JSON.stringify({
            url: `${remote.origin}/private.json`,
            secretName: 'CATALOG_PRIVATE_TOKEN',
            token: 'fake-new-token',
            secretDescription: 'Token del catálogo',
        }),
    });
    expect(answer.status).toBe(200);
    const body = (await answer.json()) as { catalog: CatalogStateView };
    expect(body.catalog).toMatchObject({ state: 'ok', authenticated: true, secretName: 'CATALOG_PRIVATE_TOKEN' });
    expect(JSON.stringify(body)).not.toContain('fake-new-token');
    expect(secrets.made).toEqual([{ actor: 'ada', name: 'CATALOG_PRIVATE_TOKEN', description: 'Token del catálogo' }]);
    expect(remote.heard.map((request) => request.headers.authorization)).toEqual(['Bearer fake-new-token']);
    expect(ids(plugins)).toEqual(['private-one']);
    expect(audited[0]!.detail).not.toContain('fake-new-token');
});

it('refuses a token whose secret name is taken, before any catalog, secret or fetch', async () => {
    const remote = await catalogServer();
    remote.serve('/a.json', [entry('a-one')]);
    remote.serve('/b.json', [entry('b-one')]);
    const plugins = service([], { sources: { origins: [remote.origin], suffixes: [] } });
    const secrets = secretsFake();
    plugins.catalogs.useSecrets(secrets.read, secrets.writer);
    const name = 'CATALOG_127_0_0_1_TOKEN';
    await plugins.catalogs.add({ url: `${remote.origin}/a.json`, secretName: name, token: 'fake-first' }, 'ada');
    const fetchesBefore = remote.heard.length;
    // The second catalog on the same host gets the same suggested name.
    await expect(
        plugins.catalogs.add({ url: `${remote.origin}/b.json`, secretName: name, token: 'fake-second' }, 'ada'),
    ).rejects.toMatchObject({ status: 409, code: 'plugins.catalog_secret_exists', params: { name } });
    expect(remote.heard.length).toBe(fetchesBefore);
    expect(secrets.values.get(name)).toBe('fake-first');
    expect(plugins.catalogs.list().map((item) => item.label)).toHaveLength(1);
    // Naming the existing secret without a token still references it.
    const reused = await plugins.catalogs.add({ url: `${remote.origin}/b.json`, secretName: name }, 'ada');
    expect(reused).toMatchObject({ secretName: name, state: 'ok' });
});

it('stores no secret for a catalog the gate refuses, or a token without a name', async () => {
    const remote = await catalogServer();
    remote.serve('/c.json', [entry('c-one')]);
    const plugins = service([], { sources: { origins: ['https://catalog.example.com'], suffixes: [] } });
    const secrets = secretsFake();
    plugins.catalogs.useSecrets(secrets.read, secrets.writer);
    await expect(
        plugins.catalogs.add(
            { url: 'https://other.example.com/c.json', secretName: 'CATALOG_X', token: 'fake' },
            'ada',
        ),
    ).rejects.toMatchObject({ code: 'plugins.catalog_source_refused' });
    const closed = service([]);
    closed.catalogs.useSecrets(secrets.read, secrets.writer);
    await expect(
        closed.catalogs.add(
            { url: 'https://catalog.example.com/c.json', secretName: 'CATALOG_X', token: 'fake' },
            'ada',
        ),
    ).rejects.toMatchObject({ code: 'plugins.catalog_sources_unset' });
    // A token with no secret name is refused too.
    await expect(
        plugins.catalogs.add({ url: 'https://catalog.example.com/c.json', token: 'fake' }, 'ada'),
    ).rejects.toMatchObject({ code: 'plugins.catalog_token_invalid' });
    expect(secrets.made).toEqual([]);
    expect(remote.heard).toEqual([]);
});

it('refuses an admin catalog listed already before it saves a new token', async () => {
    const remote = await catalogServer();
    remote.serve('/c.json', [entry('c-one')]);
    const plugins = service([], { sources: { origins: [remote.origin], suffixes: [] } });
    const secrets = secretsFake();
    plugins.catalogs.useSecrets(secrets.read, secrets.writer);
    await plugins.catalogs.add(
        { url: `${remote.origin}/c.json`, secretName: 'CATALOG_FIRST', token: 'fake-first' },
        'ada',
    );
    const fetches = remote.heard.length;
    await expect(
        plugins.catalogs.add(
            { url: `${remote.origin}/c.json`, secretName: 'CATALOG_SECOND', token: 'fake-second' },
            'ada',
        ),
    ).rejects.toMatchObject({ status: 409, code: 'plugins.catalog_exists' });
    expect(secrets.made.map((made) => made.name)).toEqual(['CATALOG_FIRST']);
    expect(secrets.values.has('CATALOG_SECOND')).toBe(false);
    expect(remote.heard.length).toBe(fetches);
});

it('refuses the operator’s pinned catalog URL before it saves a new token', async () => {
    const remote = await catalogServer();
    remote.serve('/p.json', [entry('p-one')]);
    const url = `${remote.origin}/p.json`;
    const plugins = service([{ kind: 'url', url }], { sources: { origins: [remote.origin], suffixes: [] } });
    const secrets = secretsFake();
    plugins.catalogs.useSecrets(secrets.read, secrets.writer);
    const fetches = remote.heard.length;
    await expect(
        plugins.catalogs.add({ url, secretName: 'CATALOG_PINNED_COPY', token: 'fake-copy' }, 'ada'),
    ).rejects.toMatchObject({ status: 409, code: 'plugins.catalog_exists' });
    expect(secrets.made).toEqual([]);
    expect(remote.heard.length).toBe(fetches);
});

it('passes a coded Socio Secrets refusal through, and a generic error for anything else', async () => {
    const plugins = service([], { sources: { origins: ['https://catalog.example.com'], suffixes: [] } });
    const secrets = secretsFake();
    let refusal: unknown;
    plugins.catalogs.useSecrets(secrets.read, {
        ...secrets.writer,
        create: async () => {
            throw refusal;
        },
    });
    refusal = Object.assign(new Error('Check the secret’s name, value and description.'), {
        status: 400,
        code: 'workspace-secrets.invalid_request',
    });
    const add = (name: string) =>
        plugins.catalogs.add(
            { url: `https://catalog.example.com/${name}.json`, secretName: name, token: 'fake' },
            'ada',
        );
    await expect(add('CATALOG_A')).rejects.toMatchObject({
        status: 400,
        code: 'workspace-secrets.invalid_request',
        message: 'Check the secret’s name, value and description.',
    });
    refusal = new Error('disk I/O error');
    const generic = await add('CATALOG_B').catch((error: unknown) => error);
    expect(generic).toMatchObject({ status: 500, code: 'plugins.catalog_secret_failed' });
    expect((generic as Error).message).not.toContain('disk');
    expect(plugins.catalogs.list()).toEqual([]);
});

it('removes the secret it saved when the catalog can’t be written', async () => {
    const remote = await catalogServer();
    remote.serve('/d.json', [entry('d-one')]);
    const plugins = service([], { sources: { origins: [remote.origin], suffixes: [] } });
    const secrets = secretsFake();
    // Another runtime adds the same URL between the check and the write.
    let raced = false;
    plugins.catalogs.useSecrets(secrets.read, {
        ...secrets.writer,
        create: async (actor, input) => {
            const made = await secrets.writer.create(actor, input);
            if (!raced) {
                raced = true;
                await plugins.catalogs.add({ url: `${remote.origin}/d.json` }, 'bob');
            }
            return made;
        },
    });
    await expect(
        plugins.catalogs.add({ url: `${remote.origin}/d.json`, secretName: 'CATALOG_D', token: 'fake' }, 'ada'),
    ).rejects.toMatchObject({ code: 'plugins.catalog_exists' });
    expect(secrets.removed).toEqual(['CATALOG_D']);
    expect(secrets.values.has('CATALOG_D')).toBe(false);
});
