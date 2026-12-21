import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import { connect, createServer, type AddressInfo, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, expect, it } from 'vitest';

import { appsSettingsFromEnv } from '@socio/foundation/apps/settings';
import {
    PluginSpecError,
    checkServiceSpec,
    egressHostFromUrl,
    pluginNetworkName,
    pluginServiceName,
    resolvePluginEgress,
    swarmServiceBody,
} from '@socio/shared/plugins/plugin-service';

import { MemoryDocker } from '../src/apps-runtime/docker.js';
import { SwarmIdentityDelivery } from '../src/apps-runtime/identity-delivery.js';
import {
    egressAnnouncement,
    egressAnnouncer,
    egressTenant,
    egressUser,
    type EgressState,
    pluginEgress,
    EGRESS_CURRENT_PATH,
} from '../src/apps-runtime/keys.js';
import { PluginServices } from '../src/apps-runtime/services.js';
import { egressProxy } from '../src/egress/proxy.js';
import { DEFAULT_MOCK_USERS } from '../src/server/auth/config.js';
import { MockAuthProvider } from '../src/server/auth/mock.js';
import { loadCatalog, parseManifest } from '../src/server/plugins/catalog.js';
import type { PluginRuntime } from '../src/server/plugins/contract.js';
import { installRevision } from '../src/server/plugins/service.js';

import { makeTestRuntime } from './helpers/test-runtime.js';

// CB-441: a plugin's egress may name a `url` setting (`{ fromConfig }`), so an
// admin types the host (a Cloudflare Worker's domain, say) and the signed
// allow list follows the setting at every provision.

const SECRET = 'plugin-egress-runtime-secret-0123456789';
const SESSION = 'plugin-egress-session-secret-0123456789';
const IMAGE = `company-brain-plugin-forms@sha256:${'a'.repeat(64)}`;
const EGRESS = 'lab_apps-egress';

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
    for (const fn of cleanup.splice(0).reverse()) {
        await fn();
    }
});

const formsManifest = (patch: { egress?: unknown[]; config?: Record<string, unknown>; version?: string } = {}) => ({
    id: 'forms',
    name: 'Forms',
    version: patch.version ?? '1.0.0',
    author: 'Socio tests',
    description: 'Forms on a Worker',
    display: 'tab',
    permissions: [],
    config: patch.config ?? {
        WORKER_URL: { description: 'The Worker that serves the forms.', type: 'url' },
    },
    service: {
        image: IMAGE,
        port: 8080,
        egress: patch.egress ?? ['api.example.com', { fromConfig: 'WORKER_URL' }],
    },
});

const fields = { WORKER_URL: { description: 'The Worker.', type: 'url' as const } };

it('accepts fromConfig only for a declared url setting, with a clear error otherwise', () => {
    const spec = (egress: unknown[]) =>
        ({ image: 'company-brain-plugin-forms', port: 8080, egress }) as Parameters<typeof checkServiceSpec>[0];
    expect(() => checkServiceSpec(spec([{ fromConfig: 'WORKER_URL' }]), { config: fields })).not.toThrow();
    expect(() => checkServiceSpec(spec([{ fromConfig: 'NOPE' }]), { config: fields })).toThrow(
        /fromConfig NOPE names no setting/,
    );
    expect(() => checkServiceSpec(spec([{ fromConfig: 'NAME' }]), { config: { NAME: { description: 'x' } } })).toThrow(
        /must name a url setting; NAME is string/,
    );
    expect(() => checkServiceSpec(spec([{ fromConfig: 'WORKER_URL', extra: 1 }]), { config: fields })).toThrow(
        /\{ "fromConfig": "<url setting>" \} and nothing else/,
    );
    expect(() => checkServiceSpec(spec([{ fromConfig: 7 }]), { config: fields })).toThrow(/nothing else/);
    expect(() => checkServiceSpec(spec([['api.example.com']]), { config: fields })).toThrow(/hostnames/);
    // The runtime takes only hostnames: an unresolved entry never reaches a service.
    expect(() => checkServiceSpec(spec([{ fromConfig: 'WORKER_URL' }]))).toThrow(/unresolved/);
    expect(() =>
        swarmServiceBody({
            id: 'forms',
            image: IMAGE,
            spec: spec([{ fromConfig: 'WORKER_URL' }]),
            replicas: 1,
            networkId: 'net',
            proof: 'proof',
            egressProxy: 'http://u:p@proxy:3128',
        }),
    ).toThrow(PluginSpecError);

    // The catalog refuses such a manifest, naming the plugin.
    expect(parseManifest(formsManifest(), 'catalog').service?.egress).toEqual([
        'api.example.com',
        { fromConfig: 'WORKER_URL' },
    ]);
    expect(() => parseManifest(formsManifest({ egress: [{ fromConfig: 'MISSING' }] }), 'catalog')).toThrow(
        /fromConfig MISSING names no setting/,
    );
    expect(() =>
        parseManifest(formsManifest({ config: { WORKER_URL: { description: 'x', type: 'string' } } }), 'catalog'),
    ).toThrow(/must name a url setting/);
    expect(() => parseManifest({ ...formsManifest(), config: undefined }, 'catalog')).toThrow(/names no setting/);
});

it('takes an https URL’s host under the egress host rules', () => {
    expect(egressHostFromUrl('https://forms.acme.workers.dev/submit?x=1')).toEqual({
        host: 'forms.acme.workers.dev',
    });
    expect(egressHostFromUrl(' https://Forms.Example.com:8443/ ')).toEqual({ host: 'forms.example.com:8443' });
    expect(egressHostFromUrl('https://forms.example.com:443/')).toEqual({ host: 'forms.example.com' });
    for (const [value, problem] of [
        ['', /empty/],
        ['forms.example.com', /not a URL/],
        ['http://forms.example.com', /only https/],
        ['https://localhost:8787', /not a public host/],
        ['https://worker.internal', /not a public host/],
        ['https://10.0.0.5', /IP addresses/],
        ['https://[::1]/', /IP addresses/],
        ['https://intranet/', /IP addresses|not a host name/],
    ] as const) {
        const result = egressHostFromUrl(value);
        expect('problem' in result && result.problem, value).toMatch(problem);
    }
});

it('resolves the installed setting over its default, and adds nothing for an empty or unusable value', () => {
    const egress = ['api.example.com', { fromConfig: 'WORKER_URL' }];
    const withDefault = { WORKER_URL: { ...fields.WORKER_URL, default: 'https://default.example.dev' } };
    expect(resolvePluginEgress(egress, withDefault, {})).toEqual({
        hosts: ['api.example.com', 'default.example.dev'],
        settings: [{ field: 'WORKER_URL', host: 'default.example.dev' }],
    });
    expect(resolvePluginEgress(egress, withDefault, { WORKER_URL: 'https://forms.acme.workers.dev' })).toEqual({
        hosts: ['api.example.com', 'forms.acme.workers.dev'],
        settings: [{ field: 'WORKER_URL', host: 'forms.acme.workers.dev' }],
    });
    expect(resolvePluginEgress(egress, fields, {})).toEqual({
        hosts: ['api.example.com'],
        settings: [{ field: 'WORKER_URL', problem: 'it is empty' }],
    });
    expect(resolvePluginEgress(egress, fields, { WORKER_URL: 'http://forms.example.com' }).settings).toEqual([
        { field: 'WORKER_URL', problem: 'only https addresses are allowed' },
    ]);
    // A host the manifest already lists is not added twice.
    expect(resolvePluginEgress(egress, fields, { WORKER_URL: 'https://API.example.com/x' }).hosts).toEqual([
        'api.example.com',
    ]);
});

// A url setting may default to an origin Socio knows (`defaultFrom`): the
// plugin's own app origin or the host site's (APP_ORIGIN), never a header.

const origins = {
    pluginOrigin: 'https://forms.apps.example',
    siteOrigin: 'https://brain.example',
};

it('resolves a defaultFrom setting after the saved value and the fixed default', () => {
    const egress = [{ fromConfig: 'SITE_URL' }];
    const site = {
        SITE_URL: {
            description: 'The site.',
            type: 'url' as const,
            defaultFrom: 'siteOrigin' as const,
        },
    };
    expect(resolvePluginEgress(egress, site, {}, origins)).toEqual({
        hosts: ['brain.example'],
        settings: [{ field: 'SITE_URL', host: 'brain.example', derived: 'siteOrigin' }],
    });
    // A saved value wins, then the fixed default, then the origin.
    expect(resolvePluginEgress(egress, site, { SITE_URL: 'https://saved.example.com' }, origins).settings).toEqual([
        { field: 'SITE_URL', host: 'saved.example.com' },
    ]);
    expect(resolvePluginEgress(egress, site, { SITE_URL: '  ' }, origins).hosts).toEqual(['brain.example']);
    const fixed = {
        SITE_URL: { ...site.SITE_URL, default: 'https://fixed.example.com' },
    };
    expect(resolvePluginEgress(egress, fixed, {}, origins).settings).toEqual([
        { field: 'SITE_URL', host: 'fixed.example.com' },
    ]);
    const own = {
        SITE_URL: { ...site.SITE_URL, defaultFrom: 'pluginOrigin' as const },
    };
    expect(resolvePluginEgress(egress, own, {}, origins).hosts).toEqual(['forms.apps.example']);
    // No origins (or not this one): nothing is added, and the reason says so.
    expect(resolvePluginEgress(egress, site, {})).toEqual({
        hosts: [],
        settings: [
            {
                field: 'SITE_URL',
                problem: "it is empty, and the workspace's address (APP_ORIGIN) is not known",
                derived: 'siteOrigin',
            },
        ],
    });
    // A derived origin still passes the egress host rules: https only, no local names.
    expect(resolvePluginEgress(egress, site, {}, { siteOrigin: 'https://socio.beastie.local' })).toEqual({
        hosts: [],
        settings: [
            {
                field: 'SITE_URL',
                problem: "socio.beastie.local is not a public host; the value is the workspace's address (APP_ORIGIN)",
                derived: 'siteOrigin',
            },
        ],
    });
    expect(resolvePluginEgress(egress, own, {}, { pluginOrigin: 'http://forms.apps.lan:8080' }).settings).toEqual([
        {
            field: 'SITE_URL',
            problem: "only https addresses are allowed; the value is the plugin's own address",
            derived: 'pluginOrigin',
        },
    ]);
});

it('carries Socio’s origins to the service as CB_PLUGIN_ORIGIN and CB_SITE_ORIGIN, and only Socio sets them', () => {
    const spec = (extra: Record<string, unknown>) =>
        ({
            image: 'company-brain-plugin-forms',
            port: 8080,
            ...extra,
        }) as Parameters<typeof checkServiceSpec>[0];
    const body = swarmServiceBody({
        id: 'forms',
        image: IMAGE,
        spec: spec({ origins }),
        replicas: 1,
        networkId: 'net',
        proof: 'proof',
    });
    const env = body.TaskTemplate.ContainerSpec.Env;
    expect(env).toContain('CB_PLUGIN_ORIGIN=https://forms.apps.example');
    expect(env).toContain('CB_SITE_ORIGIN=https://brain.example');
    // One of them unknown: only the other is set.
    const one = swarmServiceBody({
        id: 'forms',
        image: IMAGE,
        spec: spec({ origins: { siteOrigin: 'https://brain.example' } }),
        replicas: 1,
        networkId: 'net',
        proof: 'proof',
    }).TaskTemplate.ContainerSpec.Env;
    expect(one.filter((line) => line.startsWith('CB_') && line.includes('ORIGIN'))).toEqual([
        'CB_SITE_ORIGIN=https://brain.example',
    ]);
    for (const origins of [
        'https://brain.example',
        ['https://brain.example'],
        { siteOrigin: 'https://brain.example/path' },
        { siteOrigin: 'https://brain.example/' },
        { siteOrigin: 'ftp://brain.example' },
        { siteOrigin: 7 },
        { otherOrigin: 'https://brain.example' },
    ]) {
        expect(() => checkServiceSpec(spec({ origins })), JSON.stringify(origins)).toThrow(PluginSpecError);
    }
    // A manifest can't set them itself: CB_* is the runtime's.
    for (const key of ['CB_PLUGIN_ORIGIN', 'CB_SITE_ORIGIN']) {
        expect(() => checkServiceSpec(spec({ env: { [key]: 'https://evil.example' } }))).toThrow(/CB_\*/);
    }
    // And the catalog refuses `origins` in a manifest's service.
    expect(() =>
        parseManifest({ ...formsManifest(), service: { ...formsManifest().service, origins } }, 'catalog'),
    ).toThrow(/origins/);
});

/** The Factory plugin's shape: its own public URL and the host site's, both derived. */
const originsManifest = (config: Record<string, unknown> = {}) =>
    formsManifest({
        egress: [{ fromConfig: 'ING_SITE_URL' }],
        config: {
            PUBLIC_URL: {
                description: 'Its public address.',
                type: 'url',
                defaultFrom: 'pluginOrigin',
            },
            ING_SITE_URL: {
                description: 'The site it reports to.',
                type: 'url',
                defaultFrom: 'siteOrigin',
                required: true,
            },
            ...config,
        },
    });

it('gives a plugin its derived settings, CB_* origins and egress with no admin form', async () => {
    const w = await world({ appOrigin: 'https://brain.example' });
    w.setCatalog(originsManifest());
    await w.platform.plugins.install('forms');
    const env = w.env();
    expect(JSON.parse(env.PLUGIN_CONFIG!)).toEqual({
        PUBLIC_URL: 'https://forms.apps.example',
        ING_SITE_URL: 'https://brain.example',
    });
    expect(env.CB_PLUGIN_ORIGIN).toBe('https://forms.apps.example');
    expect(env.CB_SITE_ORIGIN).toBe('https://brain.example');
    expect(w.allowed()).toEqual(['brain.example:443']);

    // The settings form gets the derived values, so the fields don't look empty,
    // and nothing is stored for them.
    const list = await w.admin('GET', '/plugins');
    const row = (list.body.installed as Array<Record<string, unknown>>).find((item) => item.id === 'forms');
    expect(row?.config).toEqual({});
    expect(row?.configDerived).toEqual({
        PUBLIC_URL: 'https://forms.apps.example',
        ING_SITE_URL: 'https://brain.example',
    });
    expect(row?.egress).toEqual({
        hosts: ['brain.example'],
        settings: [{ field: 'ING_SITE_URL', host: 'brain.example', derived: 'siteOrigin' }],
    });

    // A saved value wins over the origin, in PLUGIN_CONFIG and in the egress.
    await w.platform.plugins.configure('forms', { ING_SITE_URL: 'https://site.other.example' }, { apply: 'now' });
    expect(JSON.parse(w.env().PLUGIN_CONFIG!)).toEqual({
        PUBLIC_URL: 'https://forms.apps.example',
        ING_SITE_URL: 'https://site.other.example',
    });
    expect(w.allowed()).toEqual(['site.other.example:443']);
    // Clearing a required setting its origin fills is allowed: the origin is back.
    const cleared = await w.admin('PUT', '/plugins/forms/config', { config: {} });
    expect(cleared.status).toBe(200);
    await w.platform.plugins.applySettings('forms');
    expect(JSON.parse(w.env().PLUGIN_CONFIG!).ING_SITE_URL).toBe('https://brain.example');
    expect(w.allowed()).toEqual(['brain.example:443']);
});

it('keeps a saved configuration near the old PLUGIN_CONFIG limit valid once origins are derived', async () => {
    const w = await world({ appOrigin: 'https://brain.example' });
    w.setCatalog(originsManifest({ TEMPLATE: { description: 'A long template.' } }));
    // 1965 characters of saved JSON: valid before, and still valid with the derived origins added.
    const template = 'x'.repeat(1950);
    expect(JSON.stringify({ TEMPLATE: template }).length).toBe(1965);
    await w.platform.plugins.install('forms', { TEMPLATE: template });
    const config = w.env().PLUGIN_CONFIG!;
    expect(config.length).toBeGreaterThan(2000);
    expect(JSON.parse(config)).toEqual({
        TEMPLATE: template,
        PUBLIC_URL: 'https://forms.apps.example',
        ING_SITE_URL: 'https://brain.example',
    });
    // The saved settings keep the limit they always had.
    await expect(
        w.platform.plugins.configure('forms', { TEMPLATE: 'x'.repeat(1990) }, { apply: 'now' }),
    ).rejects.toThrow(/PLUGIN_CONFIG must be a string of at most 2000 characters/);
});

it('refuses clearing a required defaultFrom setting whose origin is unknown', async () => {
    // No APP_ORIGIN: the site's origin is unknown here.
    const w = await world();
    w.setCatalog(originsManifest());
    await w.platform.plugins.install('forms', {
        ING_SITE_URL: 'https://brain.example',
    });
    expect(w.env().CB_SITE_ORIGIN).toBeUndefined();
    expect(w.env().CB_PLUGIN_ORIGIN).toBe('https://forms.apps.example');
    const cleared = await w.admin('PUT', '/plugins/forms/config', { config: {} });
    expect(cleared.status).toBe(400);
    expect(String(cleared.body.error)).toMatch(/ING_SITE_URL: This setting is required/);
});

it('adds no egress for a derived origin on a local name, and the page says why', async () => {
    const w = await world({
        appOrigin: 'https://socio.beastie.local',
        appsHost: 'apps.beastie.local',
    });
    w.setCatalog(originsManifest());
    await w.platform.plugins.install('forms');
    // The plugin still reads both origins; only the egress refuses the local host.
    expect(JSON.parse(w.env().PLUGIN_CONFIG!)).toEqual({
        PUBLIC_URL: 'https://forms.apps.beastie.local',
        ING_SITE_URL: 'https://socio.beastie.local',
    });
    expect(w.allowed()).toBeUndefined();
    const list = await w.admin('GET', '/plugins');
    const row = (list.body.installed as Array<Record<string, unknown>>).find((item) => item.id === 'forms');
    expect(row?.egress).toEqual({
        hosts: [],
        settings: [
            {
                field: 'ING_SITE_URL',
                problem: "socio.beastie.local is not a public host; the value is the workspace's address (APP_ORIGIN)",
                derived: 'siteOrigin',
            },
        ],
    });
});

it('provisions again when an origin a setting derives from changes', async () => {
    const w = await world({ appOrigin: 'https://brain.example' });
    w.setCatalog(originsManifest());
    await w.platform.plugins.install('forms');
    const revision = w.platform.plugins.get('forms')!.revision;
    // Without origins and defaultFrom settings, a revision is what it was.
    const plain = formsManifest() as unknown as Parameters<typeof installRevision>[0];
    expect(installRevision(plain, { WORKER_URL: 'https://x.example' })).toBe(
        createHash('sha256')
            .update(`{"config":{"WORKER_URL":"https://x.example"},"manifest":${stableJsonOf(plain)}}`)
            .digest('hex'),
    );
    // APP_ORIGIN changes (a restart reads it again): the installed revision
    // follows, so the service is provisioned with the new origin.
    const plugins = w.platform.plugins as unknown as {
        options: { parentOrigin: string };
        refresh: () => void;
    };
    plugins.options.parentOrigin = 'https://socio.example';
    plugins.refresh();
    expect(w.platform.plugins.get('forms')!.revision).not.toBe(revision);
    const before = w.provisions();
    await w.platform.plugins.reconcileAll();
    expect(w.provisions()).toBe(before + 1);
    expect(JSON.parse(w.env().PLUGIN_CONFIG!).ING_SITE_URL).toBe('https://socio.example');
    expect(w.env().CB_SITE_ORIGIN).toBe('https://socio.example');
    expect(w.allowed()).toEqual(['socio.example:443']);
    // Settled: the next check leaves it alone.
    await w.platform.plugins.reconcileAll();
    expect(w.provisions()).toBe(before + 1);
});

/** JSON with sorted keys, as `installRevision` hashes it. */
function stableJsonOf(value: unknown): string {
    if (Array.isArray(value)) {
        return `[${value.map(stableJsonOf).join(',')}]`;
    }
    if (value && typeof value === 'object') {
        return `{${Object.keys(value)
            .sort()
            .map((key) => `${JSON.stringify(key)}:${stableJsonOf((value as Record<string, unknown>)[key])}`)
            .join(',')}}`;
    }
    return JSON.stringify(value) ?? 'null';
}

const listen = async (server: Server) => {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    cleanup.push(() => new Promise((resolve) => server.close(resolve)));
    return (server.address() as AddressInfo).port;
};

/**
 * The apps' egress proxy as the stack runs it (CB-443), on loopback: every
 * name resolves to one local site, and `logs` has its lines.
 */
async function egressService() {
    const site = createServer((socket) => {
        socket.on('error', () => socket.destroy());
        socket.on('data', (data) => socket.write(`echo:${data}`));
    });
    const sitePort = await listen(site);
    const logs: string[] = [];
    const gate = pluginEgress(SECRET);
    const server = egressProxy({
        allow: [],
        tenant: gate.tenant,
        control: gate.control,
        publicOnly: true,
        lookup: async () => [{ address: '127.0.0.1' }],
        isPublic: () => true,
        upstreamPort: sitePort,
        log: (line) => logs.push(line),
    });
    const port = await listen(server);
    return { url: `http://127.0.0.1:${port}`, port, logs };
}

/** A CONNECT through the proxy with a proxy URL's credentials: the status it answers. */
function tunnel(proxyUrl: string, target: string) {
    const url = new URL(proxyUrl);
    const basic = Buffer.from(`${decodeURIComponent(url.username)}:${decodeURIComponent(url.password)}`).toString(
        'base64',
    );
    return new Promise<number>((resolve) => {
        const socket = connect(Number(url.port), url.hostname);
        let got = '';
        socket.on('data', (data) => {
            got += data;
            socket.destroy();
        });
        socket.on('close', () => resolve(Number(/^HTTP\/1\.1 (\d{3})/.exec(got)?.[1] ?? 0)));
        socket.on('error', () => socket.destroy());
        socket.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\nProxy-Authorization: Basic ${basic}\r\n\r\n`);
    });
}

async function world(options: { proxy?: string; appOrigin?: string; appsHost?: string } = {}) {
    const dir = mkdtempSync(join(tmpdir(), 'socio-plugin-egress-'));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const catalog = join(dir, 'catalog.json');
    writeFileSync(catalog, JSON.stringify({ plugins: [formsManifest()] }));
    const engine = new MemoryDocker();
    const services = new PluginServices(engine, {
        allow: ['company-brain-plugin-'],
        maxReplicas: 5,
        secret: SECRET,
        pull: false,
        identity: new SwarmIdentityDelivery(engine),
        infraServices: ['lab_apps', 'lab_app'],
        egressService: EGRESS,
        egressProxy: options.proxy ?? 'http://acme-apps-egress:3128',
        ...(options.proxy ? { announceEgress: egressAnnouncer(options.proxy, SECRET) } : {}),
    });
    const repairs: string[] = [];
    let provisions = 0;
    const runtime: PluginRuntime = {
        provisionService: async (id, spec, identity, registry) => {
            provisions += 1;
            return services.ensure(id, spec, identity, registry);
        },
        repairServiceNetworks: async (id, egress) => {
            repairs.push(`${id}:${egress}`);
            await services.repairNetworks(id, egress);
        },
        scaleService: (id, replicas) => services.scale(id, replicas),
        removeService: (id) => services.remove(id),
        serviceStatus: (id) => services.status(id),
    };
    const {
        app: http,
        platform,
        dispose,
    } = await makeTestRuntime({
        config: {
            sessionSecret: SESSION,
            data: { userDataDir: dir },
            apps: appsSettingsFromEnv({ APPS_HOST: options.appsHost ?? 'apps.example' }, 'https://brain.example'),
            ...(options.appOrigin ? { appOrigin: options.appOrigin } : {}),
            appsRuntime: {
                url: 'http://127.0.0.1:9',
                token: SECRET,
                ingress: { host: '127.0.0.1', port: 9 },
            },
            plugins: { catalogs: [{ kind: 'file', path: catalog }], runtime },
        },
        app: {
            config: { mode: 'live' as const, baseUrl: '' },
            auth: { provider: new MockAuthProvider(DEFAULT_MOCK_USERS, SESSION), secureCookies: false },
        },
    });
    cleanup.push(dispose);
    platform.context.log = () => {};
    (platform.plugins as unknown as { options: { log: (line: string) => void } }).options.log = () => {};
    platform.plugins.useActiveUsers(() => DEFAULT_MOCK_USERS);
    const admin = async (method: string, path: string, body?: unknown) => {
        const login = await http.request('/api/auth/mock/login', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ userId: 'alice' }),
        });
        const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
        const response = await http.request(`/api${path}`, {
            method,
            headers: { cookie, 'Content-Type': 'application/json' },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        return { status: response.status, body: (await response.json()) as Record<string, unknown> };
    };
    /**
     * The hosts the running service's HTTPS_PROXY lets it reach, as the egress
     * proxy reads them: the credentials must verify against the runtime's secret.
     */
    /** The running service's HTTPS_PROXY: what a plugin could save. */
    const proxyUrl = () => {
        const env = engine.specNamed(pluginServiceName('forms'))?.TaskTemplate.ContainerSpec.Env ?? [];
        return env.find((line) => line.startsWith('HTTPS_PROXY='))?.slice('HTTPS_PROXY='.length);
    };
    const allowed = () => {
        const proxy = proxyUrl();
        if (!proxy) {
            return undefined;
        }
        const url = new URL(proxy);
        const basic = Buffer.from(`${decodeURIComponent(url.username)}:${decodeURIComponent(url.password)}`).toString(
            'base64',
        );
        const tenant = egressTenant(SECRET)({
            headers: { 'proxy-authorization': `Basic ${basic}` },
        } as unknown as IncomingMessage);
        expect(tenant?.label).toBe('forms');
        return [...(tenant?.allow ?? [])];
    };
    const setCatalog = (manifest: ReturnType<typeof formsManifest>) => {
        writeFileSync(catalog, JSON.stringify({ plugins: [manifest] }));
        (platform.plugins as unknown as { catalog: unknown }).catalog = loadCatalog([{ kind: 'file', path: catalog }]);
    };
    /** The running service's environment, as `KEY` → value. */
    const env = () =>
        Object.fromEntries(
            (engine.specNamed(pluginServiceName('forms'))?.TaskTemplate.ContainerSpec.Env ?? []).map((line) => {
                const eq = line.indexOf('=');
                return [line.slice(0, eq), line.slice(eq + 1)];
            }),
        );
    return {
        platform,
        engine,
        services,
        admin,
        allowed,
        proxyUrl,
        env,
        repairs,
        setCatalog,
        provisions: () => provisions,
    };
}

it('adds the url setting’s host to the signed allow list, and follows the setting when it changes', async () => {
    const w = await world();
    await w.platform.plugins.install('forms', { WORKER_URL: 'https://forms.acme.workers.dev/api' });
    expect(w.allowed()).toEqual(['api.example.com:443', 'forms.acme.workers.dev:443']);
    expect(w.engine.attached.get(EGRESS)).toEqual([`net-${pluginNetworkName('forms')}`]);

    // A settings change provisions again (a new revision), and the host follows it.
    const before = w.provisions();
    await w.platform.plugins.configure('forms', { WORKER_URL: 'https://forms.other.example:8443/' }, { apply: 'now' });
    expect(w.provisions()).toBe(before + 1);
    expect(w.allowed()).toEqual(['api.example.com:443', 'forms.other.example:8443']);
    expect(w.allowed()).not.toContain('forms.acme.workers.dev:443');

    // Cleared: nothing is added for it, the manifest's own host stays.
    await w.platform.plugins.configure('forms', {}, { apply: 'now' });
    expect(w.allowed()).toEqual(['api.example.com:443']);

    // The page says what it allowed, and why the setting added none.
    const list = await w.admin('GET', '/plugins');
    const row = (list.body.installed as Array<Record<string, unknown>>).find((item) => item.id === 'forms');
    expect(row?.egress).toEqual({
        hosts: ['api.example.com'],
        settings: [{ field: 'WORKER_URL', problem: 'it is empty' }],
    });
    // A save answers with the hosts its settings give, for the page.
    const saved = await w.admin('PUT', '/plugins/forms/config', { config: { WORKER_URL: 'https://x.example.dev' } });
    expect(saved.status).toBe(200);
    expect(saved.body.egress).toEqual({
        hosts: ['api.example.com', 'x.example.dev'],
        settings: [{ field: 'WORKER_URL', host: 'x.example.dev' }],
    });
});

it('gives a plugin whose only egress is an empty url setting no egress at all', async () => {
    const w = await world();
    w.setCatalog(formsManifest({ egress: [{ fromConfig: 'WORKER_URL' }] }));
    await w.platform.plugins.install('forms');
    expect(w.allowed()).toBeUndefined();
    expect(w.engine.attached.get(EGRESS) ?? []).toEqual([]);
    await w.platform.plugins.repairNetworks();
    expect(w.repairs).toEqual(['forms:false']);

    await w.platform.plugins.configure('forms', { WORKER_URL: 'https://forms.acme.workers.dev' }, { apply: 'now' });
    expect(w.allowed()).toEqual(['forms.acme.workers.dev:443']);
    expect(w.engine.attached.get(EGRESS)).toEqual([`net-${pluginNetworkName('forms')}`]);
    w.repairs.length = 0;
    await w.platform.plugins.repairNetworks();
    expect(w.repairs).toEqual(['forms:true']);

    // Cleared again: the service has no egress, and the egress proxy leaves its
    // network, so credentials kept from before reach nothing.
    await w.platform.plugins.configure('forms', {}, { apply: 'now' });
    expect(w.allowed()).toBeUndefined();
    expect(w.engine.attached.get(EGRESS)).toEqual([]);
    // A repair keeps it off (and attaches nothing else).
    await w.platform.plugins.repairNetworks();
    expect(w.engine.attached.get(EGRESS)).toEqual([]);
});

it('leaves the egress proxy to the running service until saved settings apply (CB-441 review)', async () => {
    const w = await world();
    w.setCatalog(formsManifest({ egress: [{ fromConfig: 'WORKER_URL' }] }));
    await w.platform.plugins.install('forms', { WORKER_URL: 'https://forms.acme.workers.dev' });
    expect(w.allowed()).toEqual(['forms.acme.workers.dev:443']);
    const before = w.provisions();
    // Cleared as the settings page saves it: stored now, applied after the wait.
    await w.platform.plugins.configure('forms', {}, { apply: 'later' });
    w.repairs.length = 0;
    await w.platform.plugins.repairNetworks();
    // The running service still has its egress, and the repair didn't take the proxy away.
    expect(w.repairs).toEqual([]);
    expect(w.provisions()).toBe(before);
    expect(w.allowed()).toEqual(['forms.acme.workers.dev:443']);
    expect(w.engine.attached.get(EGRESS)).toEqual([`net-${pluginNetworkName('forms')}`]);
    // Once they apply, the service has no egress and the proxy leaves.
    await w.platform.plugins.applySettings('forms');
    expect(w.allowed()).toBeUndefined();
    expect(w.engine.attached.get(EGRESS)).toEqual([]);
    await w.platform.plugins.repairNetworks();
    expect(w.repairs).toEqual(['forms:false']);
});

it('keeps catalog update detection working with fromConfig entries (CB-370)', async () => {
    const w = await world();
    await w.platform.plugins.install('forms', { WORKER_URL: 'https://forms.acme.workers.dev' });
    // The same manifest, read again: nothing to update.
    w.setCatalog(formsManifest());
    expect(w.platform.plugins.catalogUpdate('forms')).toBeUndefined();
    // Only the egress entries change (same version): that alone is an update, and
    // adopting it keeps the setting's host.
    w.setCatalog(formsManifest({ egress: [{ fromConfig: 'WORKER_URL' }] }));
    expect(w.platform.plugins.catalogUpdate('forms')?.version).toBe('1.0.0');
    const updated = await w.admin('POST', '/plugins/forms/update');
    expect(updated.status).toBe(200);
    expect(w.platform.plugins.catalogUpdate('forms')).toBeUndefined();
    expect(w.allowed()).toEqual(['forms.acme.workers.dev:443']);
});

// CB-443: the egress proxy holds each plugin's current allow list (the runtime
// tells it at every provision and repair), so credentials from an earlier list
// stop working when the list changes.

it('refuses a plugin’s earlier credentials once a catalog update drops a host (CB-443)', async () => {
    const proxy = await egressService();
    const w = await world({ proxy: proxy.url });
    w.setCatalog(formsManifest({ egress: ['api.example.com', 'old.example.com'] }));
    await w.platform.plugins.install('forms');
    const before = w.proxyUrl()!;
    expect(await tunnel(before, 'api.example.com:443')).toBe(200);
    expect(await tunnel(before, 'old.example.com:443')).toBe(200);

    w.setCatalog(formsManifest({ egress: ['api.example.com'], version: '1.1.0' }));
    expect((await w.admin('POST', '/plugins/forms/update')).status).toBe(200);
    const after = w.proxyUrl()!;
    expect(after).not.toBe(before);
    // The saved proxy URL reaches nothing now: not the dropped host, not the kept one.
    proxy.logs.length = 0;
    expect(await tunnel(before, 'old.example.com:443')).toBe(403);
    expect(await tunnel(before, 'api.example.com:443')).toBe(403);
    expect(proxy.logs).toEqual([
        'egress-proxy: denied CONNECT old.example.com:443 for forms (superseded credentials)',
        'egress-proxy: denied CONNECT api.example.com:443 for forms (superseded credentials)',
    ]);
    // The service's own credentials reach what the update left.
    expect(await tunnel(after, 'api.example.com:443')).toBe(200);
    expect(await tunnel(after, 'old.example.com:443')).toBe(403);
});

it('refuses a plugin’s earlier credentials once its url setting changes (CB-443)', async () => {
    const proxy = await egressService();
    const w = await world({ proxy: proxy.url });
    await w.platform.plugins.install('forms', { WORKER_URL: 'https://forms.acme.workers.dev/api' });
    const before = w.proxyUrl()!;
    expect(await tunnel(before, 'forms.acme.workers.dev:443')).toBe(200);

    await w.platform.plugins.configure('forms', { WORKER_URL: 'https://forms.other.example/' }, { apply: 'now' });
    const after = w.proxyUrl()!;
    expect(await tunnel(before, 'forms.acme.workers.dev:443')).toBe(403);
    expect(await tunnel(before, 'api.example.com:443')).toBe(403);
    expect(await tunnel(after, 'forms.other.example:443')).toBe(200);
    expect(await tunnel(after, 'forms.acme.workers.dev:443')).toBe(403);

    // The setting cleared: the manifest's own host is all that is left.
    await w.platform.plugins.configure('forms', {}, { apply: 'now' });
    expect(await tunnel(after, 'forms.other.example:443')).toBe(403);
    expect(await tunnel(w.proxyUrl()!, 'api.example.com:443')).toBe(200);

    // Uninstalled: nothing it ever held works.
    const last = w.proxyUrl()!;
    await w.services.remove('forms');
    expect(await tunnel(last, 'api.example.com:443')).toBe(403);
});

it('refuses every plugin credential after a proxy restart until the runtime’s repair names the current list (CB-443)', async () => {
    const first = await egressService();
    const w = await world({ proxy: first.url });
    w.setCatalog(formsManifest({ egress: ['api.example.com', 'old.example.com'] }));
    await w.platform.plugins.install('forms');
    const before = w.proxyUrl()!;
    w.setCatalog(formsManifest({ egress: ['api.example.com'], version: '1.1.0' }));
    expect((await w.admin('POST', '/plugins/forms/update')).status).toBe(200);
    const after = w.proxyUrl()!;

    // A new proxy knows no list: the same credentials against it, as after a restart.
    const second = await egressService();
    const at = (url: string) => url.replace(first.url.slice('http://'.length), second.url.slice('http://'.length));
    expect(await tunnel(at(before), 'old.example.com:443')).toBe(403);
    expect(await tunnel(at(after), 'api.example.com:443')).toBe(403);
    // The minute tick's repair reads the running service's list and tells the proxy.
    const services = new PluginServices(w.engine, {
        allow: ['company-brain-plugin-'],
        maxReplicas: 5,
        secret: SECRET,
        pull: false,
        infraServices: ['lab_apps', 'lab_app'],
        egressService: EGRESS,
        egressProxy: second.url,
        announceEgress: egressAnnouncer(second.url, SECRET),
    });
    await services.repairNetworks('forms', true);
    expect(await tunnel(at(after), 'api.example.com:443')).toBe(200);
    expect(await tunnel(at(before), 'old.example.com:443')).toBe(403);
    expect(await tunnel(at(before), 'api.example.com:443')).toBe(403);
});

it('takes a plugin’s egress state only from the runtime, in its service’s order, and leaves mini apps as they were (CB-443)', async () => {
    const proxy = await egressService();
    const url = (id: string, allow: string[]) => {
        const { user, password } = egressUser(SECRET, id, allow);
        return `http://${user}:${password}@127.0.0.1:${proxy.port}`;
    };
    const send = (body: string, signature?: string, method = 'POST') =>
        fetch(`${proxy.url}${EGRESS_CURRENT_PATH}`, {
            method,
            headers: signature ? { 'x-cb-runtime-sig': signature } : {},
            ...(method === 'POST' ? { body } : {}),
        }).then((response) => response.status);
    const state = (allow: string[] | null, version: number, service = 'svc-1', id = 'forms'): EgressState => ({
        id,
        service,
        version,
        allow,
    });
    const announce = (what: EgressState, secret = SECRET) => {
        const { body, signature } = egressAnnouncement(secret, what);
        return send(body, signature);
    };
    const a = ['a.example.com:443'];
    const b = ['b.example.com:443'];
    // A mini app (its id has `--`) needs no announcement.
    expect(await tunnel(url('tracker--dot-ab12cd', a), 'a.example.com:443')).toBe(200);
    // A plugin does.
    expect(await tunnel(url('forms', a), 'a.example.com:443')).toBe(403);
    // Unsigned, signed with another secret, or a body other than the signed one: refused.
    expect(await send(egressAnnouncement(SECRET, state(a, 5)).body)).toBe(401);
    expect(await announce(state(a, 5), 'another-secret-0123456789abcdef')).toBe(401);
    expect(
        await send(egressAnnouncement(SECRET, state(a, 5)).body, egressAnnouncement(SECRET, state(b, 5)).signature),
    ).toBe(401);
    expect(await send('', undefined, 'GET')).toBe(405);
    expect(await tunnel(url('forms', a), 'a.example.com:443')).toBe(403);
    // A plugin can't sign one with its own credentials' password.
    expect(await send(egressAnnouncement(SECRET, state(a, 5)).body, egressUser(SECRET, 'forms', a).password)).toBe(401);
    // Signed, but not a plugin's state: refused.
    expect(await announce(state(a, 5, 'svc-1', 'tracker--dot-ab12cd'))).toBe(400);
    expect(await announce(state(['two hosts,in one'], 5))).toBe(400);
    expect(await announce({ ...state(a, 5), version: 1.5 })).toBe(400);

    expect(await announce(state(a, 5))).toBe(204);
    expect(await tunnel(url('forms', a), 'a.example.com:443')).toBe(200);
    expect(await announce(state(b, 6))).toBe(204);
    expect(await tunnel(url('forms', a), 'a.example.com:443')).toBe(403);
    expect(await tunnel(url('forms', b), 'b.example.com:443')).toBe(200);
    // One read from the service before that, arriving late: refused, and said so.
    expect(await announce(state(a, 5))).toBe(409);
    expect(await tunnel(url('forms', a), 'a.example.com:443')).toBe(403);
    expect(await tunnel(url('forms', b), 'b.example.com:443')).toBe(200);
    // Another plugin's list is its own.
    expect(await tunnel(url('other', b), 'b.example.com:443')).toBe(403);
    // Closed at the same version (before a write that drops a host), and open again (the write failed).
    expect(await announce(state(null, 6))).toBe(204);
    expect(await tunnel(url('forms', b), 'b.example.com:443')).toBe(403);
    expect(await announce(state(b, 6))).toBe(204);
    expect(await tunnel(url('forms', b), 'b.example.com:443')).toBe(200);
    // No hosts: nothing it holds works, not even credentials for no hosts.
    expect(await announce(state([], 7))).toBe(204);
    expect(await tunnel(url('forms', b), 'b.example.com:443')).toBe(403);
    expect(await tunnel(url('forms', []), 'b.example.com:443')).toBe(403);
    // Installed again: another service, whose versions start over.
    expect(await announce(state(a, 1, 'svc-2'))).toBe(204);
    expect(await tunnel(url('forms', a), 'a.example.com:443')).toBe(200);
});

/** The runtime's plugin services alone, against a proxy, with an announcer a test can make fail. */
function runtimeWith(proxy: string) {
    const engine = new MemoryDocker();
    const real = egressAnnouncer(proxy, SECRET);
    const told: EgressState[] = [];
    const gate = {
        fail: (_state: EgressState) => false as boolean,
        /** Holds an announcement back before it is sent. */
        hold: async (_state: EgressState) => {},
    };
    const logs: string[] = [];
    /** A runtime process: `start()` again is a restart (the engine keeps the services). */
    const start = () =>
        new PluginServices(engine, {
            allow: ['company-brain-plugin-'],
            maxReplicas: 5,
            secret: SECRET,
            pull: false,
            infraServices: ['lab_apps', 'lab_app'],
            egressService: EGRESS,
            egressProxy: proxy,
            announceEgress: async (state) => {
                if (gate.fail(state)) {
                    throw new Error('no answer');
                }
                await gate.hold(state);
                told.push(state);
                await real(state);
            },
            log: (line) => logs.push(line),
        });
    const spec = (egress: string[]) => ({ image: IMAGE, port: 8080, egress });
    const proxyUrl = () =>
        (engine.specNamed(pluginServiceName('forms'))?.TaskTemplate.ContainerSpec.Env ?? [])
            .find((line) => line.startsWith('HTTPS_PROXY='))
            ?.slice('HTTPS_PROXY='.length);
    return { engine, services: start(), start, gate, told, logs, spec, proxyUrl };
}

it('changes nothing when the proxy can’t be told that a host is dropped or a plugin removed (CB-443 review)', async () => {
    const proxy = await egressService();
    const r = runtimeWith(proxy.url);
    await r.services.ensure('forms', r.spec(['api.example.com', 'old.example.com']));
    const before = r.proxyUrl()!;
    expect(await tunnel(before, 'old.example.com:443')).toBe(200);

    // The proxy doesn't answer: a write that drops a host is refused, and the service is as it was.
    r.gate.fail = () => true;
    await expect(r.services.ensure('forms', r.spec(['api.example.com']))).rejects.toMatchObject({
        status: 503,
        message: expect.stringMatching(/didn’t confirm closing plugin forms’s earlier credentials/),
    });
    expect(r.proxyUrl()).toBe(before);
    expect(await tunnel(before, 'old.example.com:443')).toBe(200);
    // One that drops every host is refused too, with the proxy still on the plugin's network.
    const attached = [`net-${pluginNetworkName('forms')}`];
    expect(r.engine.attached.get(EGRESS)).toEqual(attached);
    await expect(r.services.ensure('forms', r.spec([]))).rejects.toMatchObject({ status: 503 });
    expect(r.proxyUrl()).toBe(before);
    expect(r.engine.attached.get(EGRESS)).toEqual(attached);
    expect(await tunnel(before, 'old.example.com:443')).toBe(200);
    // So is a removal: the service stays until the proxy has closed its credentials.
    await expect(r.services.remove('forms')).rejects.toMatchObject({ status: 503 });
    expect(r.proxyUrl()).toBe(before);

    // A write that only adds a host goes through: the earlier credentials reach
    // nothing the new list doesn't, and the new ones wait for the proxy to hear.
    await r.services.ensure('forms', r.spec(['api.example.com', 'old.example.com', 'more.example.com']));
    const wider = r.proxyUrl()!;
    expect(wider).not.toBe(before);
    expect(await tunnel(before, 'more.example.com:443')).toBe(403);
    expect(await tunnel(wider, 'more.example.com:443')).toBe(403);
    expect(r.logs.filter((line) => line.includes('didn’t take its allow list'))).toHaveLength(1);
    // The proxy answers again: the minute repair tells it.
    r.gate.fail = () => false;
    await r.services.repairNetworks('forms', true);
    expect(await tunnel(wider, 'more.example.com:443')).toBe(200);
    expect(await tunnel(before, 'old.example.com:443')).toBe(403);

    // Removed: closed first, then gone. Removing it again still tells the proxy.
    await r.services.remove('forms');
    expect(r.engine.specNamed(pluginServiceName('forms'))).toBeUndefined();
    expect(await tunnel(wider, 'api.example.com:443')).toBe(403);
    r.told.length = 0;
    await r.services.remove('forms');
    expect(r.told).toEqual([{ id: 'forms', service: '', version: 0, allow: null }]);
    expect(await tunnel(wider, 'api.example.com:443')).toBe(403);
});

it('keeps a plugin’s egress closed when the proxy misses the new list, and opens it again when the write fails (CB-443 review)', async () => {
    const proxy = await egressService();
    const r = runtimeWith(proxy.url);
    await r.services.ensure('forms', r.spec(['api.example.com', 'old.example.com']));
    const before = r.proxyUrl()!;

    // The write fails after the proxy closed the earlier credentials: they work again.
    const update = r.engine.updateService.bind(r.engine);
    r.engine.updateService = async () => {
        throw new Error('the engine refused the update');
    };
    await expect(r.services.ensure('forms', r.spec(['api.example.com']))).rejects.toThrow(/refused the update/);
    r.engine.updateService = update;
    expect(r.proxyUrl()).toBe(before);
    expect(await tunnel(before, 'old.example.com:443')).toBe(200);

    // The engine takes a write and its answer is lost: the proxy hears what the
    // service has now, read again, so the earlier list doesn't come back.
    r.engine.updateService = async (...args) => {
        await update(...args);
        throw new Error('the answer was lost');
    };
    await expect(r.services.ensure('forms', r.spec(['api.example.com', 'kept.example.com']))).rejects.toThrow(
        /answer was lost/,
    );
    r.engine.updateService = update;
    const taken = r.proxyUrl()!;
    expect(taken).not.toBe(before);
    expect(await tunnel(before, 'old.example.com:443')).toBe(403);
    expect(await tunnel(before, 'api.example.com:443')).toBe(403);
    expect(await tunnel(taken, 'kept.example.com:443')).toBe(200);
    // And when the service can't be read either, what was closed stays closed until a repair.
    const find = r.engine.findService.bind(r.engine);
    r.engine.updateService = async (...args) => {
        await update(...args);
        r.engine.findService = async () => {
            throw new Error('the engine is away');
        };
        throw new Error('the answer was lost');
    };
    await expect(r.services.ensure('forms', r.spec(['api.example.com', 'old.example.com']))).rejects.toThrow(
        /answer was lost/,
    );
    r.engine.updateService = update;
    r.engine.findService = find;
    expect(await tunnel(taken, 'kept.example.com:443')).toBe(403);
    expect(await tunnel(r.proxyUrl()!, 'old.example.com:443')).toBe(403);
    await r.services.repairNetworks('forms', true);
    expect(await tunnel(r.proxyUrl()!, 'old.example.com:443')).toBe(200);
    expect(await tunnel(taken, 'kept.example.com:443')).toBe(403);
    await r.services.ensure('forms', r.spec(['api.example.com', 'old.example.com']));
    expect(r.proxyUrl()).toBe(before);

    // The proxy takes the closing and misses the new list: nothing is open until a repair.
    r.gate.fail = (state) => state.allow !== null;
    await r.services.ensure('forms', r.spec(['api.example.com']));
    const after = r.proxyUrl()!;
    expect(await tunnel(before, 'old.example.com:443')).toBe(403);
    expect(await tunnel(before, 'api.example.com:443')).toBe(403);
    expect(await tunnel(after, 'api.example.com:443')).toBe(403);
    r.gate.fail = () => false;
    await r.services.repairNetworks('forms', true);
    expect(await tunnel(after, 'api.example.com:443')).toBe(200);
    expect(await tunnel(before, 'old.example.com:443')).toBe(403);
});

it('leaves the proxy with the list of the last write when provisions overlap or the runtime restarts (CB-443 review)', async () => {
    const proxy = await egressService();
    const r = runtimeWith(proxy.url);
    await r.services.ensure('forms', r.spec(['api.example.com', 'old.example.com']));
    const first = r.proxyUrl()!;
    // The first of two overlapping provisions has written its list and is slow
    // to tell the proxy: the second waits its turn, so its list is the last told.
    r.gate.hold = async (state) => {
        if (state.allow?.[0] === 'a.example.com:443') {
            await new Promise((resolve) => setTimeout(resolve, 150));
        }
    };
    await Promise.all([
        r.services.ensure('forms', r.spec(['a.example.com'])),
        r.services.ensure('forms', r.spec(['b.example.com'])),
    ]);
    const last = r.proxyUrl()!;
    expect(r.told.map((state) => state.allow?.join())).toEqual([
        'api.example.com:443,old.example.com:443',
        undefined,
        'a.example.com:443',
        undefined,
        'b.example.com:443',
    ]);
    expect(r.told.at(-1)?.allow).toEqual(['b.example.com:443']);
    expect(await tunnel(last, 'b.example.com:443')).toBe(200);
    expect(await tunnel(last, 'a.example.com:443')).toBe(403);
    expect(await tunnel(first, 'old.example.com:443')).toBe(403);
    // What the proxy is told is the service's own id and version, never a clock's.
    const service = await r.engine.findService(pluginServiceName('forms'));
    expect(r.told.at(-1)).toEqual({
        id: 'forms',
        service: service!.id,
        version: service!.version,
        allow: ['b.example.com:443'],
    });

    // A restarted runtime (any clock) carries on from the service's version.
    const restarted = r.start();
    await restarted.ensure('forms', r.spec(['c.example.com']));
    expect(await tunnel(r.proxyUrl()!, 'c.example.com:443')).toBe(200);
    expect(await tunnel(last, 'b.example.com:443')).toBe(403);
});

it('announces an allow list as long as provisioning accepts (CB-443 review)', async () => {
    const proxy = await egressService();
    const r = runtimeWith(proxy.url);
    const hosts = Array.from({ length: 501 }, (_, index) => `h${index}.ex.io`);
    await r.services.ensure('forms', r.spec(hosts));
    expect(r.logs).toEqual([]);
    expect(await tunnel(r.proxyUrl()!, 'h500.ex.io:443')).toBe(200);
    expect(await tunnel(r.proxyUrl()!, 'h501.ex.io:443')).toBe(403);
});
