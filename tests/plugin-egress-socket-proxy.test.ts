import { createServer as createHttpServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { connect, createServer, type AddressInfo, type Server } from 'node:net';

import { afterEach, expect, it } from 'vitest';

import {
    checkServiceSpec,
    pluginServiceName,
    swarmServiceBody,
    type PluginServiceSpec,
    type SwarmServiceBody,
} from '@socio/shared/plugins/plugin-service';

import { HttpDockerEngine } from '../src/apps-runtime/docker.js';
import {
    egressAnnouncer,
    egressProxyUrl,
    pluginEgress,
    pluginProof,
    type EgressAnnouncer,
    type EgressState,
} from '../src/apps-runtime/keys.js';
import { EGRESS_ALLOW_FIELD } from '../src/apps-runtime/revision.js';
import { PluginServices } from '../src/apps-runtime/services.js';
import { startSocketProxy } from '../src/apps-runtime/socket-proxy.js';
import { egressProxy } from '../src/egress/proxy.js';

// CB-28: the runtime reads plugin services through the docker socket proxy,
// which removes `Env`, so it used to read every plugin's allow list as empty
// and told the egress proxy so after each provision and repair (CB-443): the
// proxy then refused the plugin's real credentials as superseded. These run
// the runtime's plugin services through the socket proxy's redaction, as
// every site does, with a real egress proxy behind it.

const SECRET = 'plugin-egress-socket-proxy-secret-0123';
const IMAGE = `company-brain-plugin-forms@sha256:${'c'.repeat(64)}`;
const PINS = new Map([['forms', new Set([IMAGE])]]);
const EGRESS = 'lab_apps-egress';

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
    for (const fn of cleanup.splice(0).reverse()) {
        await fn();
    }
});

const listen = async (server: Server | import('node:http').Server) => {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    cleanup.push(() => new Promise((resolve) => server.close(() => resolve(undefined))));
    return (server.address() as AddressInfo).port;
};

async function bodyOf(req: IncomingMessage) {
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
        chunks.push(Buffer.from(chunk as Buffer));
    }
    const text = Buffer.concat(chunks).toString('utf8');
    return text ? (JSON.parse(text) as Record<string, unknown>) : {};
}

/** A Docker engine that keeps networks and services, with the stack's egress service already running. */
async function fakeEngine() {
    const services = new Map<string, { version: number; spec: SwarmServiceBody }>();
    const networks = new Map<string, { Id: string; Name: string; Driver: string; Internal: boolean }>();
    const updates: string[] = [];
    let seq = 1;
    services.set('svc-egress', {
        version: 1,
        spec: {
            Name: EGRESS,
            Labels: { 'com.docker.stack.namespace': 'lab' },
            TaskTemplate: {
                ContainerSpec: {
                    Image: 'socio:latest',
                    Env: [`APPS_RUNTIME_SECRET=${SECRET}`],
                },
                Networks: [{ Target: 'net-stack', Aliases: ['apps-egress'] }],
            },
            Mode: { Replicated: { Replicas: 1 } },
        } as unknown as SwarmServiceBody,
    });
    const send = (res: ServerResponse, status: number, value: unknown) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(value));
    };
    const filterOf = (url: URL) =>
        JSON.parse(url.searchParams.get('filters') ?? '{}') as Record<string, Record<string, boolean>>;
    const record = (id: string) => ({
        ID: id,
        Version: { Index: services.get(id)!.version },
        Spec: services.get(id)!.spec,
    });
    const server = createHttpServer((req, res) => {
        void (async () => {
            const url = new URL(req.url ?? '/', 'http://engine');
            const path = url.pathname;
            const body = req.method === 'POST' ? await bodyOf(req) : {};
            if (req.method === 'GET' && path === '/v1.44/networks') {
                const names = Object.keys(filterOf(url).name ?? {});
                return send(
                    res,
                    200,
                    [...networks.values()].filter((row) => names.includes(row.Name)),
                );
            }
            if (req.method === 'POST' && path === '/v1.44/networks/create') {
                const id = `net${seq++}`;
                networks.set(id, {
                    Id: id,
                    Name: String(body.Name),
                    Driver: String(body.Driver),
                    Internal: body.Internal === true,
                });
                return send(res, 201, { Id: id });
            }
            const network = /^\/v1\.44\/networks\/([^/]+)$/.exec(path);
            if (network) {
                const row = [...networks.values()].find((item) => item.Id === network[1] || item.Name === network[1]);
                return row ? send(res, 200, row) : send(res, 404, { message: 'no such network' });
            }
            if (req.method === 'GET' && path === '/v1.44/services') {
                const filters = filterOf(url);
                const names = Object.keys(filters.name ?? {});
                const labels = Object.keys(filters.label ?? {});
                return send(
                    res,
                    200,
                    [...services.keys()]
                        .filter((id) => !names.length || names.includes(services.get(id)!.spec.Name))
                        .filter((id) =>
                            labels.every((label) => {
                                const [key, value] = label.split('=');
                                return services.get(id)!.spec.Labels?.[key!] === value;
                            }),
                        )
                        .map(record),
                );
            }
            if (req.method === 'POST' && path === '/v1.44/services/create') {
                const id = `svc${seq++}`;
                services.set(id, { version: 1, spec: body as unknown as SwarmServiceBody });
                return send(res, 201, { ID: id });
            }
            const update = /^\/v1\.44\/services\/([^/]+)\/update$/.exec(path);
            if (req.method === 'POST' && update) {
                const current = services.get(update[1]!)!;
                if (Number(url.searchParams.get('version')) !== current.version) {
                    return send(res, 409, { message: 'update out of sequence' });
                }
                updates.push(current.spec.Name);
                services.set(update[1]!, { version: current.version + 1, spec: body as unknown as SwarmServiceBody });
                return send(res, 200, {});
            }
            const one = /^\/v1\.44\/services\/([^/]+)$/.exec(path);
            if (one && services.has(one[1]!)) {
                return send(res, 200, record(one[1]!));
            }
            if (req.method === 'GET' && path === '/v1.44/tasks') {
                return send(res, 200, []);
            }
            send(res, 500, { message: `unexpected ${req.method} ${path}` });
        })();
    });
    const port = await listen(server);
    const plugin = () => [...services.values()].find(({ spec }) => spec.Name === pluginServiceName('forms'));
    return { port, services, updates, plugin, nextId: () => `svc${seq++}` };
}

/** The apps' egress proxy as the stack runs it, on loopback: every name resolves to one local site. */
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
    return { url: `http://127.0.0.1:${port}`, logs };
}

/** A CONNECT through the egress proxy with a proxy URL's credentials: the status it answers. */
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

/** The runtime's plugin services on the socket proxy, as a site runs them. */
async function site(announce?: (inner: EgressAnnouncer) => EgressAnnouncer) {
    const engine = await fakeEngine();
    const egress = await egressService();
    const proxy = startSocketProxy({
        listenHost: '127.0.0.1',
        listenPort: 0,
        upstream: `http://127.0.0.1:${engine.port}`,
        pins: PINS,
        infra: new Set([EGRESS]),
        secretNames: new Set(),
        log: () => {},
    });
    const server = await proxy.listen();
    cleanup.push(() => new Promise((resolve) => server.close(() => resolve(undefined))));
    const endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const docker = new HttpDockerEngine(endpoint, false);
    const announced: EgressState[] = [];
    const inner = egressAnnouncer(egress.url, SECRET);
    const recorded: EgressAnnouncer = async (state) => {
        announced.push(state);
        await inner(state);
    };
    const logs: string[] = [];
    const services = new PluginServices(docker, {
        allow: ['company-brain-plugin-'],
        maxReplicas: 5,
        secret: SECRET,
        pull: false,
        pins: PINS,
        requireDigest: true,
        egressService: EGRESS,
        egressProxy: egress.url,
        announceEgress: announce ? announce(recorded) : recorded,
        log: (line) => logs.push(line),
    });
    /** The running service's HTTPS_PROXY as the engine holds it: what the plugin has. */
    const proxyUrl = () =>
        engine
            .plugin()
            ?.spec.TaskTemplate.ContainerSpec.Env?.find((line) => line.startsWith('HTTPS_PROXY='))
            ?.slice('HTTPS_PROXY='.length);
    return { engine, egress, endpoint, docker, services, announced, logs, proxyUrl };
}

const spec = (egress: string[]): PluginServiceSpec => ({ image: IMAGE, port: 8080, egress });

it('keeps a plugin’s credentials working through the socket proxy after a provision and a repair (CB-28)', async () => {
    const s = await site();
    await s.services.ensure('forms', spec(['api.example.com']));
    const url = s.proxyUrl()!;
    expect(url).toBeDefined();
    // The runtime never sees the environment, only the hosts.
    const read = await s.docker.findService(pluginServiceName('forms'));
    expect(read?.env).toEqual([]);
    expect(read?.egress).toEqual(['api.example.com:443']);
    expect(s.announced.map((state) => state.allow)).toEqual([['api.example.com:443']]);
    expect(await tunnel(url, 'api.example.com:443')).toBe(200);
    expect(await tunnel(url, 'other.example.com:443')).toBe(403);

    // The minute repair announces the same list: the credentials still work.
    await s.services.repairNetworks('forms', true);
    expect(s.announced.map((state) => state.allow)).toEqual([['api.example.com:443'], ['api.example.com:443']]);
    expect(await tunnel(url, 'api.example.com:443')).toBe(200);
    expect(s.egress.logs.filter((line) => line.includes('superseded'))).toEqual([]);
    expect(s.logs).toEqual([]);
});

it('opens a service that existed before the fix at its next repair, with no new provision (CB-28)', async () => {
    const s = await site();
    // A service written by an earlier release: the same body the runtime writes.
    const allow = ['api.example.com:443', 'billing.example.com:443'];
    const egressUrl = egressProxyUrl(s.egress.url, SECRET, 'forms', allow);
    await s.services.ensure('forms', spec(['api.example.com', 'billing.example.com']));
    const [id, current] = [...s.engine.services.entries()].find(
        ([, row]) => row.spec.Name === pluginServiceName('forms'),
    )!;
    expect(current.spec.TaskTemplate.ContainerSpec.Env).toContain(`HTTPS_PROXY=${egressUrl}`);
    // The egress proxy as an earlier release left it: told an empty list.
    await egressAnnouncer(s.egress.url, SECRET)({ id: 'forms', service: id, version: current.version, allow: [] });
    expect(await tunnel(egressUrl, 'api.example.com:443')).toBe(403);

    await s.services.repairNetworks('forms', true);
    expect(s.engine.services.get(id)!.version).toBe(current.version);
    expect(await tunnel(egressUrl, 'api.example.com:443')).toBe(200);
    expect(await tunnel(egressUrl, 'billing.example.com:443')).toBe(200);
});

it('closes a plugin’s egress through the socket proxy before a write drops a host (CB-28)', async () => {
    const s = await site();
    await s.services.ensure('forms', spec(['api.example.com', 'old.example.com']));
    const before = s.proxyUrl()!;
    expect(await tunnel(before, 'old.example.com:443')).toBe(200);
    s.announced.length = 0;

    await s.services.ensure('forms', spec(['api.example.com']));
    // Closed first, at the version read before the write, then the new list.
    expect(s.announced.map((state) => state.allow)).toEqual([null, ['api.example.com:443']]);
    expect(s.announced[1]!.version).toBeGreaterThan(s.announced[0]!.version);
    const after = s.proxyUrl()!;
    expect(after).not.toBe(before);
    expect(await tunnel(before, 'old.example.com:443')).toBe(403);
    expect(await tunnel(before, 'api.example.com:443')).toBe(403);
    expect(await tunnel(after, 'api.example.com:443')).toBe(200);
    expect(await tunnel(after, 'old.example.com:443')).toBe(403);

    // A write that only adds a host leaves the running credentials open until it lands.
    s.announced.length = 0;
    await s.services.ensure('forms', spec(['api.example.com', 'new.example.com']));
    expect(s.announced.map((state) => state.allow)).toEqual([['api.example.com:443', 'new.example.com:443']]);
});

it('changes nothing through the socket proxy when the egress proxy can’t close before a host is dropped (CB-28)', async () => {
    const s = await site((inner) => async (state) => {
        if (state.allow === null) {
            throw new Error('the egress proxy answered 503');
        }
        await inner(state);
    });
    await s.services.ensure('forms', spec(['api.example.com', 'old.example.com']));
    const before = s.engine.plugin()!;
    const updates = s.engine.updates.length;
    await expect(s.services.ensure('forms', spec(['api.example.com']))).rejects.toMatchObject({ status: 503 });
    // The plugin service was not written, and its credentials are as they were.
    expect(s.engine.updates.slice(updates)).toEqual([]);
    expect(s.engine.plugin()!.version).toBe(before.version);
    expect(await tunnel(s.proxyUrl()!, 'old.example.com:443')).toBe(200);
});

it('shows the runtime only the decoded hosts, and only for the plugin a service’s labels name (CB-28)', async () => {
    const s = await site();
    await s.services.ensure('forms', spec(['api.example.com']));
    const url = new URL(s.proxyUrl()!);
    const [id, row] = [...s.engine.services.entries()].find(
        ([, item]) => item.spec.Name === pluginServiceName('forms'),
    )!;
    // A second service whose labels name another plugin, with forms's credentials.
    const other = s.engine.nextId();
    s.engine.services.set(other, {
        version: 1,
        spec: {
            ...structuredClone(row.spec),
            Name: pluginServiceName('notes'),
            Labels: { ...row.spec.Labels, 'socio.plugin': 'notes' },
        },
    });
    const listed = await fetch(`${s.endpoint}/v1.44/services`);
    const text = await listed.text();
    expect(text).not.toContain(url.password);
    expect(text).not.toContain(url.username);
    expect(text).not.toContain(SECRET);
    const rows = JSON.parse(text) as Array<{
        ID: string;
        Spec: { TaskTemplate: { ContainerSpec: Record<string, unknown> } };
    }>;
    const field = (serviceId: string) =>
        rows.find((item) => item.ID === serviceId)!.Spec.TaskTemplate.ContainerSpec[EGRESS_ALLOW_FIELD];
    expect(field(id)).toEqual(['api.example.com:443']);
    expect(field(other)).toEqual([]);
    // An infra service gets none: it isn't a plugin.
    expect(field('svc-egress')).toBeUndefined();
    for (const item of rows) {
        expect(item.Spec.TaskTemplate.ContainerSpec.Env).toBeUndefined();
    }
});

it('keeps the proxy variables the runtime’s: a plugin’s env may not set them (CB-28)', () => {
    for (const key of ['HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY']) {
        expect(() =>
            checkServiceSpec({ image: IMAGE, port: 8080, env: { [key]: 'http://forms.e30:x@proxy:3128' } }),
        ).toThrow(/proxy variables/);
    }
    // The runtime's own value is the one it reads back.
    const body = swarmServiceBody({
        id: 'forms',
        image: IMAGE,
        spec: spec(['api.example.com']),
        replicas: 1,
        networkId: 'net',
        proof: pluginProof(SECRET, 'forms'),
        egressProxy: egressProxyUrl('http://proxy:3128', SECRET, 'forms', ['api.example.com:443']),
    });
    expect(body.TaskTemplate.ContainerSpec.Env.filter((line) => line.startsWith('HTTPS_PROXY='))).toHaveLength(1);
});
