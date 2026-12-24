import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { appsSettingsFromEnv } from '@socio/foundation/apps/settings';
import { PLUGIN_SANDBOX, pluginFramePath, pluginFrameRule } from '@socio/shared/plugins/plugins';
import type { User } from '@socio/shared/types';

import { ingressServer } from '../src/apps-runtime/ingress.js';
import { pluginProof } from '../src/apps-runtime/keys.js';
import { MockAuthProvider } from '../src/server/auth/mock.js';
import { parseManifest } from '../src/server/plugins/catalog.js';

import { makeTestRuntime } from './helpers/test-runtime.js';

// CB-543: an embed's manifest names the pages on its own origin the
// workspace may frame (`bridge.frame`). The proxy answers every other path
// with `frame-ancestors 'none'` (and doesn't even forward a frame load of
// one), a launch outside the list opens at the entry, and a manifest
// without the list frames every path, as before. Refusals first.

const SECRET = 'secret-0123456789abcdef-xyz';
const RUNTIME = 'runtime-secret-runtime-secret-32';
const SERVICE = 'plugin-service-token-plugin-service-token';
const WORKSPACE = 'http://localhost:4310';
const USERS: User[] = [
    { id: 'alice', name: 'Alice', role: 'admin' },
    { id: 'bob', name: 'Bob', role: 'member' },
];
const image = (id: string) => `company-brain-plugin-${id}@sha256:${'a'.repeat(64)}`;

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
    vi.restoreAllMocks();
    for (const fn of cleanup.splice(0).reverse()) {
        await fn();
    }
});

const closeServer = (server: Server) => () =>
    new Promise<void>((ok) => {
        server.closeAllConnections();
        server.close(() => ok());
    });

const entry = (id: string, extra: Record<string, unknown> = {}) => ({
    id,
    name: id.toUpperCase(),
    version: '1.0.0',
    author: 'Test',
    description: 'Deals.',
    display: 'embed',
    permissions: [`${id}:read`],
    audience: 'members',
    service: { image: image(id), port: 8080 },
    ...extra,
});

/** The plugins' task: HTML for any path, a PDF at any `…/file.pdf`, and a redirect at `/app/away` to `/admin`. */
async function task() {
    const seen: string[] = [];
    const server = createServer((req, res) => {
        seen.push(req.url!);
        if (req.url === '/app/away') {
            res.writeHead(302, { location: '/admin' });
            res.end();
        } else if (req.url?.endsWith('/file.pdf')) {
            res.writeHead(200, { 'content-type': 'application/pdf' });
            res.end('%PDF-1.7');
        } else {
            res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'x-frame-options': 'DENY' });
            res.end('<!doctype html><p>page</p>');
        }
    });
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', () => ok()));
    cleanup.push(closeServer(server));
    return { port: (server.address() as AddressInfo).port, seen };
}

async function fixture() {
    const dir = mkdtempSync(join(tmpdir(), 'cb-plugin-frame-'));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const catalog = join(dir, 'catalog.json');
    writeFileSync(
        catalog,
        JSON.stringify({
            plugins: [
                entry('crm', {
                    entry: { path: '/app/?tab=deals' },
                    bridge: { routes: true, frame: ['/app/', '/help'] },
                    webhooks: [{ path: '/webhooks/crm' }],
                }),
                // No `bridge.frame`: every path, as before.
                entry('notes', { bridge: { routes: true } }),
            ],
        }),
    );
    const up = await task();
    const ingress = ingressServer(
        {
            running: () => false,
            connectApp: () => {
                throw new Error('no apps here');
            },
        } as never,
        RUNTIME,
        {
            refresh: async () => {},
            owns: (id: string) => id === 'crm' || id === 'notes',
            targets: async () => [{ host: '127.0.0.1', port: up.port }],
            proof: (id: string) => pluginProof(RUNTIME, id),
        } as never,
    );
    await new Promise<void>((ok) => ingress.listen(0, '127.0.0.1', () => ok()));
    cleanup.push(closeServer(ingress));
    const running = (id: string) => ({
        id,
        service: `socio-plugin-${id}`,
        image: image(id),
        replicas: 1,
        running: 1,
        state: 'running' as const,
    });
    const { app, workspace, platform, dispose } = await makeTestRuntime({
        config: {
            sessionSecret: SECRET,
            appOrigin: WORKSPACE,
            data: { userDataDir: dir, apiUrl: 'http://company-brain-app:4310' },
            apps: appsSettingsFromEnv({}, WORKSPACE)!,
            appsRuntime: {
                url: 'http://127.0.0.1:9',
                token: RUNTIME,
                ingress: { host: '127.0.0.1', port: (ingress.address() as AddressInfo).port },
            },
            plugins: {
                catalogs: [{ kind: 'file', path: catalog }],
                serviceToken: SERVICE,
                runtime: {
                    provisionService: async (id: string) => running(id),
                    scaleService: async (id: string) => running(id),
                    removeService: async () => {},
                    serviceStatus: async (id: string) => running(id),
                },
            },
        },
        app: {
            config: { mode: 'live', baseUrl: '' },
            origin: WORKSPACE,
            auth: { provider: new MockAuthProvider(USERS, SECRET), secureCookies: false },
        },
    });
    cleanup.push(dispose);
    for (const user of USERS) {
        workspace.recordUser(user);
    }
    const { plugins } = platform;
    await plugins.install('crm');
    await plugins.install('notes');
    const login = async (userId: string) => {
        const response = await app.request('/api/auth/mock/login', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ userId }),
        });
        return response.headers.get('set-cookie')!.split(';')[0]!;
    };
    /** `/__cb/auth`'s answer for a launch of `id` with `next`, as the frame gets it. */
    const redeem = async (id: string, next?: string) => {
        const launched = await app.request(`${WORKSPACE}/api/plugins/${id}/launch`, {
            method: 'POST',
            headers: { cookie: await login('bob'), 'content-type': 'application/json' },
            body: JSON.stringify(next === undefined ? {} : { next }),
        });
        const { url } = (await launched.json()) as { url: string };
        return app.request(url);
    };
    const signIn = async (id: string) => (await redeem(id)).headers.get('set-cookie')!.split(';')[0]!;
    const cookies = { crm: await signIn('crm'), notes: await signIn('notes') };
    /** A request on a plugin's origin with its session; `frame` sends `Sec-Fetch-Dest: iframe`. */
    const get = (id: 'crm' | 'notes', path: string, frame = false) =>
        app.request(new Request(`${plugins.origin(id)}${path}`), {
            headers: { cookie: cookies[id], ...(frame ? { 'sec-fetch-dest': 'iframe' } : {}) },
        });
    return { app, plugins, get, redeem, seen: up.seen };
}

/** The `frame-ancestors` a response carries (its last CSP directive of that name). */
const ancestors = (response: Response) =>
    /frame-ancestors ([^;,]+)/.exec(
        (response.headers.get('content-security-policy') ?? '').split(/,\s*/).reverse().join(', '),
    )?.[1];

describe('pluginFramePath', () => {
    const frame = ['/app/', '/help'];
    it('refuses paths outside the list, traversal, encoded tricks and the host’s own', () => {
        for (const path of [
            '/',
            '/admin',
            '/app',
            '/help/',
            '/helpdesk',
            '/App/',
            '/HELP',
            '/app/../admin',
            '/app/./x',
            '/app/%2e%2e/admin',
            '/app/%2E%2E/admin',
            '/app/..%2fadmin',
            '/app/..%2Fadmin',
            '/app/%5c..%5cadmin',
            '/app/%252e%252e/admin',
            '/app/%00',
            '/app/..;/admin',
            '/app/.;x/admin',
            '/app//admin',
            '//evil.example/app/',
            '/app/\\admin',
            '/app/x?y',
            '/app/x#y',
            '/app/ x',
            'app/',
            'https://evil.example/app/',
            '/__cb/app/',
        ]) {
            expect(pluginFramePath(path, frame), path).toBe(false);
        }
    });
    it('frames the listed paths: exact, or below one ending in /', () => {
        for (const path of ['/app/', '/app/deals', '/app/deals/42', '/help', '/app/a..b', '/app/%41']) {
            expect(pluginFramePath(path, frame), path).toBe(true);
        }
        // No list: every path, exactly as before.
        expect(pluginFramePath('/anything/%2f', undefined)).toBe(true);
    });
    it('takes only plain path entries', () => {
        for (const rule of ['/', '/app/', '/help', '/a.b/c~d_e-f/']) {
            expect(pluginFrameRule(rule), rule).toBe(true);
        }
        for (const rule of [
            '',
            'app/',
            '//app',
            '/app//',
            '/app/../x',
            '/./x',
            '/a%2fb',
            '/a?b',
            '/a#b',
            '/__cb/',
            '/__CB/x',
            'https://evil.example/',
            '/a b',
            1,
            null,
        ]) {
            expect(pluginFrameRule(rule), String(rule)).toBe(false);
        }
    });
    it('refuses a long malformed entry at once, with no catastrophic backtracking', () => {
        const started = performance.now();
        for (const rule of [`/${'a'.repeat(290)}?x`, `/${'ab/'.repeat(95)}?`, `/${'a'.repeat(40)}!`]) {
            expect(pluginFrameRule(rule)).toBe(false);
            expect(pluginFramePath('/x', [rule])).toBe(false);
        }
        expect(performance.now() - started).toBeLessThan(1000);
    });
});

describe('manifest bridge.frame', () => {
    const base = entry('crm');
    it('refuses a bad list, a tab, an entry outside it and a webhook inside it', () => {
        expect(() => parseManifest({ ...base, bridge: { frame: '/app/' } }, 'c')).toThrow(
            /bridge.frame must be a list/,
        );
        expect(() => parseManifest({ ...base, bridge: { frame: [] } }, 'c')).toThrow(/bridge.frame must be a list/);
        expect(() =>
            parseManifest({ ...base, bridge: { frame: Array.from({ length: 33 }, (_, i) => `/p${i}`) } }, 'c'),
        ).toThrow(/bridge.frame must be a list/);
        expect(() => parseManifest({ ...base, bridge: { frame: ['/', '/a/../b'] } }, 'c')).toThrow(/entry/);
        expect(() => parseManifest({ ...base, bridge: { frame: ['/', '/a%2fb'] } }, 'c')).toThrow(/entry/);
        expect(() => parseManifest({ ...base, bridge: { frame: ['/', '/'] } }, 'c')).toThrow(/twice/);
        expect(() => parseManifest({ ...base, display: 'tab', bridge: { frame: ['/'] } }, 'c')).toThrow(/for an embed/);
        expect(() => parseManifest({ ...base, entry: { path: '/home' }, bridge: { frame: ['/app/'] } }, 'c')).toThrow(
            /must include the entry path \/home/,
        );
        expect(() =>
            parseManifest({ ...base, bridge: { frame: ['/'] }, webhooks: [{ path: '/webhooks/crm' }] }, 'c'),
        ).toThrow(/covers the webhook/);
    });
    it('keeps a good list, and a manifest without it has none', () => {
        expect(parseManifest({ ...base, bridge: { frame: ['/', '/help'] } }, 'c').bridge?.frame).toEqual([
            '/',
            '/help',
        ]);
        expect(parseManifest({ ...base, bridge: { routes: true } }, 'c').bridge).toEqual({ routes: true });
    });
});

describe('the apps proxy', () => {
    it('answers paths outside bridge.frame with frame-ancestors none, the listed ones with the workspace', async () => {
        const { get } = await fixture();
        for (const path of ['/admin', '/app', '/helpdesk', '/APP/', '/app/..%2fadmin', '/app/%2e%2e/admin', '/x']) {
            const response = await get('crm', path);
            expect(response.status, path).toBe(200);
            expect(ancestors(response), path).toBe("'none'");
        }
        for (const path of ['/app/', '/app/deals?x=1', '/help']) {
            const response = await get('crm', path);
            expect(ancestors(response), path).toBe(WORKSPACE);
            // The plugin's own X-Frame-Options can't override it.
            expect(response.headers.get('x-frame-options'), path).toBeNull();
        }
        // Any document off the list, not only HTML.
        expect(ancestors(await get('crm', '/file.pdf'))).toBe("'none'");
    });

    it('doesn’t forward a frame load of a refused path, and tells the host so', async () => {
        const { get, seen } = await fixture();
        for (const path of ['/admin', '/app/..%2Fadmin', '/app/%5cadmin', '/help/']) {
            const before = seen.length;
            const response = await get('crm', path, true);
            expect(response.status, path).toBe(401);
            const text = await response.text();
            expect(text, path).toContain("type:'embed-refused'");
            expect(text, path).toContain(JSON.stringify(WORKSPACE));
            expect(seen.length, path).toBe(before);
        }
        // A listed path loads in the frame.
        const allowed = await get('crm', '/app/deals', true);
        expect(allowed.status).toBe(200);
        expect(ancestors(allowed)).toBe(WORKSPACE);
    });

    it('gives the final page of a redirect off the list frame-ancestors none', async () => {
        const { get } = await fixture();
        const hop = await get('crm', '/app/away', true);
        expect(hop.status).toBe(302);
        const location = new URL(hop.headers.get('location')!, 'http://plugin.invalid').pathname;
        expect(location).toBe('/admin');
        const landed = await get('crm', location);
        expect(ancestors(landed)).toBe("'none'");
        expect((await get('crm', '/admin', true)).status).toBe(401);
    });

    it('frames every path of a plugin without bridge.frame, with the same headers as before', async () => {
        const { get } = await fixture();
        for (const path of ['/', '/admin', '/anything/deep', '/app/%2e%2e/x', '/a%2fb']) {
            const response = await get('notes', path, true);
            expect(response.status, path).toBe(200);
            // HTML: the plugin's default CSP, then frame-ancestors <workspace>, exactly as before.
            expect(response.headers.get('content-security-policy'), path).toBe(
                `default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'self', frame-ancestors ${WORKSPACE}`,
            );
        }
        // Non-HTML: no frame-ancestors of the proxy's, as before.
        const pdf = await get('notes', '/file.pdf', true);
        expect(pdf.status).toBe(200);
        expect(pdf.headers.get('content-security-policy')).toBeNull();
        // A listed path's non-HTML is unchanged too.
        expect((await get('crm', '/app/file.pdf')).headers.get('content-security-policy')).toBeNull();
    });
});

describe('launch', () => {
    it('opens a next outside bridge.frame, or outside the origin, at the entry', async () => {
        const { redeem } = await fixture();
        for (const next of [
            '/admin',
            '/app/../admin',
            '/app/..%2fadmin',
            '/app/%2e%2e/admin',
            '//evil.example/app/',
            'https://evil.example/app/',
            '/\tevil.example',
        ]) {
            const response = await redeem('crm', next);
            expect(response.headers.get('location'), next).toBe('/app/?tab=deals');
        }
        expect((await redeem('crm', '/app/deals?x=1#top')).headers.get('location')).toBe('/app/deals?x=1#top');
        expect((await redeem('crm', '/help')).headers.get('location')).toBe('/help');
        // Without the list, as before.
        expect((await redeem('notes', '/admin')).headers.get('location')).toBe('/admin');
    });

    it('carries bridge.frame to the launcher, and frames no other plugin’s origin on a plugin’s address', async () => {
        const { plugins } = await fixture();
        const bob = USERS[1]!;
        const launcher = plugins.launcher(bob);
        expect(launcher.find((row) => row.id === 'crm')?.frame).toEqual(['/app/', '/help']);
        expect(launcher.find((row) => row.id === 'notes')).not.toHaveProperty('frame');
        // Each plugin address allows exactly that plugin's origin.
        expect(plugins.embedOrigin('/plugins/crm/app/')).toBe(plugins.origin('crm'));
        expect(plugins.embedOrigin('/plugins/notes/admin')).toBe(plugins.origin('notes'));
        expect(plugins.embedOrigin('/plugins/crm/app/')).not.toBe(plugins.origin('notes'));
        expect(plugins.embedOrigin('/settings/plugins/crm')).toBeUndefined();
    });

    it('keeps the frame without popups or top navigation, so outside tabs are the host’s', () => {
        expect(PLUGIN_SANDBOX.split(' ').sort()).toEqual([
            'allow-downloads',
            'allow-forms',
            'allow-same-origin',
            'allow-scripts',
        ]);
    });
});
