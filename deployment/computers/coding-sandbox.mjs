// Coding sandboxes (CB-239): one container per coding session, created
// by the computer supervisor (which already holds the Docker socket) on an
// internal network of its own whose only other member is the coding egress
// proxy.
//
// The API takes no container spec. A create names a session, an opaque
// workspace volume key and resource numbers, each clamped to this
// supervisor's own ceilings; the image (a pinned digest), user,
// capabilities, mounts, read-only root, network shape and DNS are fixed
// here. Every created container is inspected and removed unless it matches
// the fixed spec. Execs take argv from a fixed set, never a shell string built
// from a request (one fixed script ends their stdin), and a prompt arrives on
// stdin; they run detached, keyed by the prompt run's
// id, so another Socio runtime can collect them after a deploy. A start-up
// self-test runs a canary sandbox and refuses to create sandboxes if any
// outside name resolves or any outside address answers.
//
// Plain JavaScript with no imports, so the supervisor (Bun, harden-
// supervisor.mjs mounts it) and the tests (Node, with a fake Docker) load
// the same file. Nothing here starts a container in the tests.

/** The sandbox's only user (the image's `node`, uid 1000). */
export const SANDBOX_USER = '1000:1000';
export const WORK_DIR = '/work';
export const REPO_DIR = '/work/repo';
export const TOKEN_DIR = '/run/socio';
export const TOKEN_FILE = '/run/socio/token';
export const PROXY_PORT = 3128;
/** No resolver answers here: outside names can't resolve. */
export const SANDBOX_DNS = ['127.0.0.1'];
export const SANDBOX_TOOLS = '/usr/local/lib/socio';
/**
 * Subscription sandboxes (Claude Code on its user's own Claude
 * subscription): the user's Claude Code profile volume, which holds the
 * sign-in Anthropic's flow writes and which nothing of Socio's reads; the
 * user's raw-body export volume; and the managed settings, a root-owned host
 * file mounted read-only.
 */
export const CLAUDE_PROFILE_DIR = '/var/lib/claude/profile';
export const CLAUDE_CAPTURE_DIR = '/var/lib/claude/capture';
export const CLAUDE_MANAGED_SETTINGS = '/etc/claude-code/managed-settings.json';

/** Labels on everything this creates; not OpenBot's, so no computer listing shows it. */
export const LABELS = {
    owner: 'socio.coding.supervisor',
    namespace: 'socio.coding.namespace',
    session: 'socio.coding.session',
    volume: 'socio.coding.volume',
    cpus: 'socio.coding.cpus',
    memory: 'socio.coding.memory',
    pids: 'socio.coding.pids',
    profile: 'socio.coding.profile',
    /** A sign-in sandbox's id (`/sign-ins`): never a session's. */
    signIn: 'socio.coding.sign-in',
};
/** The coding egress proxy's container carries `socio.coding-egress=<namespace>`. */
export const EGRESS_LABEL = 'socio.coding-egress';

const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const VOLUME_KEY = /^[a-f0-9]{64}$/;
/** A user's opaque profile key (Socio derives it; never a user id or name). */
const PROFILE_KEY = /^[a-f0-9]{64}$/;
/** An absolute host path to a `.json` file, no `..` segments. */
const HOST_JSON_PATH = /^\/(?:[A-Za-z0-9._-]+\/)*[A-Za-z0-9._-]+\.json$/;
const RUN_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
/**
 * A pinned image only: `name@sha256:<64 hex>` (a repository digest, with an
 * optional tag), or `sha256:<64 hex>`, the local image ID that
 * `scripts/build-images.mjs` prints for an image built on this node and
 * never pushed (no repository digest exists for it). Docker resolves the ID
 * locally; a tag alone never passes.
 */
const IMAGE_PIN = /^(?:[a-z0-9][a-z0-9._/-]*(?::[A-Za-z0-9_.-]{1,128})?@)?sha256:[a-f0-9]{64}$/;
const IMAGE_ID = /^sha256:[a-f0-9]{64}$/;
const SELF_TEST = 'selftest';
/** The lock key every create and workspace delete shares; never a session id. */
const CREATES = ' creates';
const GiB = 1024 ** 3;
const MiB = 1024 ** 2;

const integer = (raw, fallback) => {
    if (raw === undefined || String(raw).trim() === '') return fallback;
    const value = Number(raw);
    return Number.isFinite(value) && value > 0 ? value : NaN;
};

function parseCidr(cidr) {
    const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\/(\d{1,2})$/.exec(String(cidr ?? ''));
    if (!match) return undefined;
    const parts = match.slice(1, 5).map(Number);
    const bits = Number(match[5]);
    if (parts.some((part) => part > 255) || bits > 32) return undefined;
    const base = parts.reduce((total, part) => total * 256 + part, 0);
    const size = 2 ** (32 - bits);
    return { base: Math.floor(base / size) * size, bits };
}

const ipOf = (number) => [24, 16, 8, 0].map((shift) => Math.floor(number / 2 ** shift) % 256).join('.');

/** Private ranges only: a sandbox subnet must never shadow a public address. */
const isPrivatePool = ({ base, bits }) => {
    const first = base;
    const last = base + 2 ** (32 - bits) - 1;
    const within = (start, prefix) => {
        const range = parseCidr(`${start}/${prefix}`);
        const end = range.base + 2 ** (32 - prefix) - 1;
        return first >= range.base && last <= end;
    };
    return within('10.0.0.0', 8) || within('172.16.0.0', 12) || within('192.168.0.0', 16);
};

/**
 * The supervisor's coding settings, from its own environment. Anything
 * missing or malformed turns sandboxes off with a reason (the computers keep
 * working); nothing here is taken from a request.
 */
export function sandboxConfig(env, namespace) {
    const reasons = [];
    const image = env.CODING_SANDBOX_IMAGE?.trim() ?? '';
    if (!image) reasons.push('CODING_SANDBOX_IMAGE is not set');
    else if (!IMAGE_PIN.test(image))
        reasons.push('CODING_SANDBOX_IMAGE must be pinned by digest (name@sha256:…) or local image ID (sha256:…)');
    const cpus = integer(env.CODING_SANDBOX_MAX_CPUS, 2);
    const memoryBytes = integer(env.CODING_SANDBOX_MAX_MEMORY_BYTES, 4 * GiB);
    const pids = integer(env.CODING_SANDBOX_MAX_PIDS, 512);
    const sandboxes = integer(env.CODING_SANDBOX_MAX, 8);
    const promptSeconds = integer(env.CODING_PROMPT_MAX_SECONDS, 1200);
    if (!(cpus >= 0.25 && cpus <= 16)) reasons.push('CODING_SANDBOX_MAX_CPUS must be 0.25–16');
    if (!(memoryBytes >= 256 * MiB && memoryBytes <= 64 * GiB))
        reasons.push('CODING_SANDBOX_MAX_MEMORY_BYTES must be 256 MiB–64 GiB');
    if (!(Number.isInteger(pids) && pids >= 64 && pids <= 8192))
        reasons.push('CODING_SANDBOX_MAX_PIDS must be 64–8192');
    if (!(Number.isInteger(sandboxes) && sandboxes >= 1 && sandboxes <= 256))
        reasons.push('CODING_SANDBOX_MAX must be 1–256');
    if (!(Number.isInteger(promptSeconds) && promptSeconds >= 60 && promptSeconds <= 8 * 3600))
        reasons.push('CODING_PROMPT_MAX_SECONDS must be 60–28800');
    const pool = parseCidr(env.CODING_SANDBOX_SUBNETS?.trim() || '10.213.0.0/16');
    if (!pool || pool.bits < 8 || pool.bits > 28 || !isPrivatePool(pool))
        reasons.push('CODING_SANDBOX_SUBNETS must be a private IPv4 range, /8 to /28');
    // By the owner's decision, only the read-only virtual hosts are built.
    const mode = env.CODING_EGRESS_MODE?.trim() || 'virtual-hosts';
    if (mode !== 'virtual-hosts')
        reasons.push(`CODING_EGRESS_MODE=${mode.slice(0, 40)} is not built (only virtual-hosts)`);
    const runtime = env.COMPUTER_RUNTIME?.trim() || undefined;
    if (runtime !== undefined && !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(runtime))
        reasons.push('COMPUTER_RUNTIME is not a runtime name');
    return {
        subscription: subscriptionConfig(env, runtime),
        enabled: reasons.length === 0,
        reason: reasons.join('; ') || undefined,
        namespace,
        image,
        runtime,
        mode,
        pool,
        ceilings: { cpus, memoryBytes, pids, sandboxes, promptSeconds },
    };
}

/**
 * Subscription sandboxes, off unless `CODING_CLAUDE_SUBSCRIPTION=on`. They
 * need the managed settings file on the host (`CODING_CLAUDE_MANAGED_SETTINGS`,
 * an absolute path, root-owned; deployment/coding/claude-managed-settings.json)
 * and gVisor (`COMPUTER_RUNTIME=runsc`): their network can reach more than
 * the gateway, so the kernel boundary is not optional for them.
 */
export function subscriptionConfig(env, runtime) {
    const setting = env.CODING_CLAUDE_SUBSCRIPTION?.trim() || 'off';
    const reasons = [];
    if (setting !== 'on')
        reasons.push(
            setting === 'off' ? 'CODING_CLAUDE_SUBSCRIPTION is off' : 'CODING_CLAUDE_SUBSCRIPTION must be on or off',
        );
    const managedSettings = env.CODING_CLAUDE_MANAGED_SETTINGS?.trim() ?? '';
    const standbySetting = env.CODING_SIGN_IN_STANDBY?.trim() || 'on';
    if (!['on', 'off'].includes(standbySetting)) reasons.push('CODING_SIGN_IN_STANDBY must be on or off');
    if (setting === 'on') {
        if (!HOST_JSON_PATH.test(managedSettings) || managedSettings.split('/').includes('..'))
            reasons.push('CODING_CLAUDE_MANAGED_SETTINGS must be an absolute host path to a .json file');
        if (runtime !== 'runsc') reasons.push('subscription sandboxes need COMPUTER_RUNTIME=runsc (gVisor)');
    }
    return {
        enabled: reasons.length === 0,
        reason: reasons.join('; ') || undefined,
        managedSettings,
        standby: standbySetting === 'on',
    };
}

/** Everything one session's sandbox is named; derived, never accepted. */
export function sandboxNames(namespace, sessionId, volumeKey, profileKey) {
    return {
        sessionId,
        volumeKey,
        container: `${namespace}-code-${sessionId}`,
        network: `${namespace}-code-${sessionId}`,
        volume: `${namespace}-code-work-${volumeKey}`,
        // Per user, not per session: the sign-in and the export outlive it.
        ...(profileKey
            ? {
                  profileKey,
                  profileVolume: `${namespace}-claude-profile-${profileKey}`,
                  captureVolume: `${namespace}-claude-capture-${profileKey}`,
              }
            : {}),
    };
}

/** The first free /28 in the pool, or undefined when it is full. */
export function allocateSubnet(pool, used) {
    const bits = 28;
    const count = 2 ** (bits - pool.bits);
    for (let index = 0; index < count; index++) {
        const cidr = `${ipOf(pool.base + index * 16)}/${bits}`;
        if (!used.has(cidr)) return cidr;
    }
    return undefined;
}

const fail = (reason) => ({ ok: false, reason });

/** Refuses any field it doesn't know: an image, mount, capability or command never passes. */
function onlyFields(body, allowed) {
    if (typeof body !== 'object' || body === null || Array.isArray(body)) return 'Send a JSON object.';
    for (const key of Object.keys(body))
        if (!allowed.includes(key)) return `Field "${key.slice(0, 40)}" is not accepted.`;
    return undefined;
}

const clamp = (value, min, max, fallback) => {
    if (value === undefined) return Math.min(fallback, max);
    if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
    return Math.min(Math.max(value, min), max);
};

/** `POST /sandboxes`: a session, a volume key, resource numbers. Nothing else. */
export function parseCreateRequest(body, config) {
    const unknown = onlyFields(body, ['sessionId', 'volumeKey', 'cpus', 'memoryBytes', 'pids', 'profileKey']);
    if (unknown) return fail(unknown);
    if (body.profileKey !== undefined) {
        if (typeof body.profileKey !== 'string' || !PROFILE_KEY.test(body.profileKey))
            return fail('profileKey must be 64 lowercase hex characters.');
        if (!config.subscription?.enabled)
            return fail(`Subscription sandboxes are off: ${config.subscription?.reason ?? 'not configured'}.`);
    }
    if (typeof body.sessionId !== 'string' || !SESSION_ID.test(body.sessionId) || body.sessionId === SELF_TEST)
        return fail('sessionId must be 1–64 letters, digits, "-" or "_".');
    if (typeof body.volumeKey !== 'string' || !VOLUME_KEY.test(body.volumeKey))
        return fail('volumeKey must be 64 lowercase hex characters.');
    const { ceilings } = config;
    const cpus = clamp(body.cpus, 0.25, ceilings.cpus, 2);
    const memoryBytes = clamp(body.memoryBytes, 256 * MiB, ceilings.memoryBytes, 4 * GiB);
    const pids = clamp(body.pids, 64, ceilings.pids, 512);
    if (cpus === undefined || memoryBytes === undefined || pids === undefined)
        return fail('cpus, memoryBytes and pids must be numbers.');
    return {
        ok: true,
        value: {
            sessionId: body.sessionId,
            volumeKey: body.volumeKey,
            cpus: Math.round(cpus * 100) / 100,
            memoryBytes: Math.floor(memoryBytes),
            pids: Math.floor(pids),
            ...(body.profileKey !== undefined ? { profileKey: body.profileKey } : {}),
        },
    };
}

/** `POST /sandboxes/:id/start`: the proxy credential Socio signed (CB-239). */
export function parseStartRequest(body) {
    const unknown = onlyFields(body, ['proxyUser', 'proxyPassword']);
    if (unknown) return fail(unknown);
    if (typeof body.proxyUser !== 'string' || !/^[A-Za-z0-9_-]{1,4096}$/.test(body.proxyUser))
        return fail('proxyUser must be base64url.');
    if (typeof body.proxyPassword !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(body.proxyPassword))
        return fail('proxyPassword must be a 43-character MAC.');
    return {
        ok: true,
        value: { user: body.proxyUser, password: body.proxyPassword },
    };
}

/**
 * The fixed environment of every sandbox: the proxy, managed config paths.
 * A subscription sandbox also names its profile volume as Claude Code's
 * config folder; the managed settings file does the rest.
 */
export function sandboxEnvironment(proxyUrl, subscription = false) {
    return [
        ...(subscription ? [`CLAUDE_CONFIG_DIR=${CLAUDE_PROFILE_DIR}`] : []),
        // libcurl (git) reads only the lowercase http_proxy for http URLs.
        `HTTP_PROXY=${proxyUrl}`,
        `HTTPS_PROXY=${proxyUrl}`,
        `http_proxy=${proxyUrl}`,
        `https_proxy=${proxyUrl}`,
        'NO_PROXY=',
        'no_proxy=',
        'HOME=/tmp/home',
        'TMPDIR=/tmp',
        'OPENCODE_CONFIG=/etc/socio/opencode.json',
        // Convenience only: the network is the enforcement.
        'OPENCODE_DISABLE_AUTOUPDATE=1',
        'OPENCODE_DISABLE_MODELS_FETCH=1',
        'OPENCODE_DISABLE_CLAUDE_CODE=1',
        'OPENCODE_DISABLE_PROJECT_CONFIG=1',
        `SOCIO_GATEWAY_TOKEN_FILE=${TOKEN_FILE}`,
        'npm_config_registry=http://npm.registry.socio.internal/',
        'npm_config_update_notifier=false',
        'npm_config_audit=false',
        'npm_config_fund=false',
        'PIP_CONFIG_FILE=/etc/pip.conf',
        'PIP_DISABLE_PIP_VERSION_CHECK=1',
        'GIT_TERMINAL_PROMPT=0',
        'COREPACK_ENABLE_NETWORK=0',
        'COREPACK_ENABLE_DOWNLOAD_PROMPT=0',
        'DO_NOT_TRACK=1',
    ];
}

const ownLabels = (config) => ({
    [LABELS.owner]: 'true',
    [LABELS.namespace]: config.namespace,
});

/** The sandbox's network: internal (no route out), IPv4 only, one /28. */
export function networkSpec(config, names, subnet, resources) {
    return {
        Name: names.network,
        Driver: 'bridge',
        Internal: true,
        EnableIPv6: false,
        Attachable: false,
        CheckDuplicate: true,
        // The gateway address named, so Docker reserves it: with inhibit_ipv4,
        // Docker 29 no longer does on its own and hands it to the first
        // member (the egress proxy). Nothing on the host holds it either way.
        IPAM: { Driver: 'default', Config: [{ Subnet: subnet, Gateway: ipOf(parseCidr(subnet).base + 1) }] },
        Options: {
            'com.docker.network.bridge.enable_icc': 'true',
            'com.docker.network.bridge.enable_ip_masquerade': 'false',
            // No address for the host on this bridge: the sandbox can't reach
            // services listening on the host through the gateway address.
            'com.docker.network.bridge.inhibit_ipv4': 'true',
        },
        Labels: names.signInId
            ? { ...ownLabels(config), [LABELS.signIn]: names.signInId }
            : {
                  ...ownLabels(config),
                  [LABELS.session]: names.sessionId,
                  [LABELS.volume]: names.volumeKey,
                  [LABELS.cpus]: String(resources.cpus),
                  [LABELS.memory]: String(resources.memoryBytes),
                  [LABELS.pids]: String(resources.pids),
                  ...(names.profileKey ? { [LABELS.profile]: names.profileKey } : {}),
              },
    };
}

/**
 * The one container spec. `command` is only for the self-test's canary,
 * which runs the egress probe instead of idling.
 */
export function containerSpec(config, names, resources, proxy, command) {
    const proxyUrl = `http://${proxy.user}:${proxy.password}@${proxy.address}:${PROXY_PORT}`;
    return {
        name: names.container,
        Image: config.image,
        User: SANDBOX_USER,
        WorkingDir: WORK_DIR,
        Hostname: 'sandbox',
        Entrypoint: command ? command.slice(0, 1) : ['sleep'],
        Cmd: command ? command.slice(1) : ['infinity'],
        Env: sandboxEnvironment(proxyUrl, Boolean(names.profileKey)),
        Labels: {
            ...ownLabels(config),
            [LABELS.session]: names.sessionId,
            [LABELS.volume]: names.volumeKey,
            ...(names.profileKey ? { [LABELS.profile]: names.profileKey } : {}),
        },
        ExposedPorts: {},
        StopTimeout: 5,
        HostConfig: {
            Binds: [],
            Mounts: [
                {
                    Type: 'volume',
                    Source: names.volume,
                    Target: WORK_DIR,
                    ReadOnly: false,
                },
                ...(names.profileKey ? subscriptionMounts(config, names) : []),
            ],
            Tmpfs: {
                '/tmp': 'rw,nosuid,nodev,size=1073741824,mode=1777',
                [TOKEN_DIR]: 'rw,nosuid,nodev,noexec,size=65536,uid=1000,gid=1000,mode=0700',
            },
            ReadonlyRootfs: true,
            Privileged: false,
            CapDrop: ['ALL'],
            CapAdd: [],
            SecurityOpt: ['no-new-privileges:true'],
            NetworkMode: names.network,
            Dns: [...SANDBOX_DNS],
            DnsSearch: [],
            DnsOptions: [],
            ExtraHosts: [],
            PortBindings: {},
            PublishAllPorts: false,
            Devices: [],
            IpcMode: 'private',
            CgroupnsMode: 'private',
            NanoCpus: Math.round(resources.cpus * 1e9),
            Memory: resources.memoryBytes,
            MemorySwap: resources.memoryBytes,
            PidsLimit: resources.pids,
            Ulimits: [
                { Name: 'nofile', Soft: 4096, Hard: 8192 },
                { Name: 'core', Soft: 0, Hard: 0 },
            ],
            ShmSize: 64 * MiB,
            Init: true,
            RestartPolicy: { Name: 'no' },
            ...(config.runtime ? { Runtime: config.runtime } : {}),
        },
    };
}

/**
 * A subscription sandbox's mounts: that user's own two named volumes and
 * the managed settings file, read-only. The only host path any sandbox gets:
 * never a host folder for users' work or data. Letting users mount specific
 * host folders may be added later (owner pinned it). The settings file is
 * mounted rather than baked into the image because, baked in, it would also
 * pin API-key sandboxes to api.anthropic.com instead of the gateway.
 */
function subscriptionMounts(config, names) {
    return [
        { Type: 'volume', Source: names.profileVolume, Target: CLAUDE_PROFILE_DIR, ReadOnly: false },
        { Type: 'volume', Source: names.captureVolume, Target: CLAUDE_CAPTURE_DIR, ReadOnly: false },
        { Type: 'bind', Source: config.subscription.managedSettings, Target: CLAUDE_MANAGED_SETTINGS, ReadOnly: true },
    ];
}

// ---------------------------------------------------------------------------
// Web sign-in (docs/CODING-CLAUDE-ACCOUNTS.md): a sign-in sandbox runs the
// image's unmodified `claude auth login --claudeai` for one profile volume,
// with only Anthropic's hosts reachable, and reports its URL and outcome.

/** How long a sign-in may take, start to outcome. */
export const SIGN_IN_MS = 10 * 60_000;
/** How long an ended sign-in's outcome stays readable. */
export const SIGN_IN_KEEP_MS = 15 * 60_000;
/** The fixed argv of a sign-in; nothing from a request is added. */
export const SIGN_IN_ARGV = ['claude', 'auth', 'login', '--claudeai'];
/** The fixed argv of a status read. */
export const AUTH_STATUS_ARGV = ['claude', 'auth', 'status', '--json'];
/** Where Claude's sign-in pages live: the only URLs a sign-in reports. */
export const SIGN_IN_URL_HOSTS = ['claude.com', 'claude.ai', 'platform.claude.com', 'console.anthropic.com'];
/** A one-time code as Claude shows it (`<code>#<state>`, base64url and a few URL-safe marks). */
const SIGN_IN_CODE = /^[A-Za-z0-9._~#-]{8,1024}$/;
const SIGN_IN_RESOURCES = { cpus: 1, memoryBytes: GiB, pids: 256 };

/**
 * A sign-in sandbox's names: its container, network and config volume (where
 * Claude Code signs in), the container that saves the sign-in into the
 * profile, and, once a person's sign-in claims it, that profile key's
 * volumes. `signInId` is the id its Docker objects are labeled with: a
 * standby's own id, which stays when a sign-in claims it.
 */
export function signInNames(namespace, signInId, profileKey) {
    return {
        signInId,
        profileKey,
        container: `${namespace}-signin-${signInId}`,
        network: `${namespace}-signin-${signInId}`,
        configVolume: `${namespace}-signin-${signInId}`,
        saver: `${namespace}-signin-${signInId}-save`,
        ...(profileKey
            ? {
                  profileVolume: `${namespace}-claude-profile-${profileKey}`,
                  captureVolume: `${namespace}-claude-capture-${profileKey}`,
              }
            : {}),
    };
}

/** A standby's id: `standby-` and 12 random letters and digits (a SESSION_ID). */
export function standbyId(random = Math.random) {
    return `standby-${Array.from({ length: 12 }, () => Math.floor(random() * 36).toString(36)).join('')}`;
}

/** `POST /sign-ins`: a sign-in id and a profile key. Nothing else. */
export function parseSignInRequest(body, config) {
    const unknown = onlyFields(body, ['signInId', 'profileKey']);
    if (unknown) return fail(unknown);
    if (!config.subscription?.enabled)
        return fail(`Subscription sandboxes are off: ${config.subscription?.reason ?? 'not configured'}.`);
    if (typeof body.signInId !== 'string' || !SESSION_ID.test(body.signInId) || body.signInId === SELF_TEST)
        return fail('signInId must be 1–64 letters, digits, "-" or "_".');
    if (typeof body.profileKey !== 'string' || !PROFILE_KEY.test(body.profileKey))
        return fail('profileKey must be 64 lowercase hex characters.');
    return { ok: true, value: { signInId: body.signInId, profileKey: body.profileKey } };
}

/**
 * `POST /sign-ins/:id/start`: the proxy credential Socio signed, which must
 * name this sign-in, no registries and an empty tunnel list (the proxy then
 * opens tunnels to Anthropic's hosts only). The supervisor can't check the
 * MAC (the proxy does); it checks the claims, so a credential for anything
 * wider is refused here too.
 */
export function parseSignInStart(body, signInId) {
    const parsed = parseStartRequest(body);
    if (!parsed.ok) return parsed;
    let claims;
    try {
        claims = JSON.parse(Buffer.from(parsed.value.user, 'base64url').toString('utf8'));
    } catch {
        claims = undefined;
    }
    if (
        !claims ||
        claims.s !== signInId ||
        !Array.isArray(claims.a) ||
        claims.a.length !== 0 ||
        !Array.isArray(claims.t) ||
        claims.t.length !== 0
    )
        return fail(
            'The proxy credential must name this sign-in, with no registries and no tunnels beyond Anthropic’s.',
        );
    return parsed;
}

/** Where the saver sees a sign-in's config volume (read-only). */
export const SIGN_IN_CONFIG_DIR = '/var/lib/claude/sign-in';
/** The fixed argv that saves a finished sign-in into the profile, run in the saver. */
export const SIGN_IN_SAVE_ARGV = ['cp', '-a', '--', `${SIGN_IN_CONFIG_DIR}/.`, `${CLAUDE_PROFILE_DIR}/`];

/**
 * A sign-in sandbox's spec: the subscription sandbox's (image, runtime,
 * user, read-only root, no capabilities, its own internal network, the
 * proxy) with its own config volume and the managed settings only: no
 * profile, no workspace, no capture volume, no Git token. It is made and
 * started before anyone signs in (the standby), so it holds nobody's
 * profile and no proxy credential: `proxy` is a placeholder the proxy
 * refuses, and the sign-in's credential reaches only the login process
 * (`signInExecEnvironment`). Claude Code's config folder is the config
 * volume; the saver copies it into the profile once the sign-in succeeds.
 */
export function signInContainerSpec(config, names, proxy) {
    const resources = {
        cpus: Math.min(SIGN_IN_RESOURCES.cpus, config.ceilings.cpus),
        memoryBytes: Math.min(SIGN_IN_RESOURCES.memoryBytes, config.ceilings.memoryBytes),
        pids: Math.min(SIGN_IN_RESOURCES.pids, config.ceilings.pids),
    };
    const spec = containerSpec(
        config,
        { ...names, profileKey: undefined, sessionId: undefined, volumeKey: undefined, volume: names.configVolume },
        resources,
        proxy,
    );
    // Claude Code's config folder, as in every subscription sandbox.
    spec.Env = [`CLAUDE_CONFIG_DIR=${CLAUDE_PROFILE_DIR}`, ...spec.Env];
    spec.WorkingDir = '/tmp';
    spec.Labels = { ...ownLabels(config), [LABELS.signIn]: names.signInId };
    spec.HostConfig.Mounts = [
        { Type: 'volume', Source: names.configVolume, Target: CLAUDE_PROFILE_DIR, ReadOnly: false },
        { Type: 'bind', Source: config.subscription.managedSettings, Target: CLAUDE_MANAGED_SETTINGS, ReadOnly: true },
    ];
    return spec;
}

/** The login process's proxy settings: the sign-in's own credential, given only to it. */
export function signInExecEnvironment(proxy) {
    const proxyUrl = `http://${proxy.user}:${proxy.password}@${proxy.address}:${PROXY_PORT}`;
    return [`HTTP_PROXY=${proxyUrl}`, `HTTPS_PROXY=${proxyUrl}`, `http_proxy=${proxyUrl}`, `https_proxy=${proxyUrl}`];
}

/** The placeholder proxy credential a sign-in sandbox is made with: the proxy refuses it. */
export const STANDBY_PROXY = { user: 'standby', password: 'standby' };

/**
 * The saver's spec: made when a sign-in claims a sandbox, with no network,
 * the sign-in's config volume read-only and that person's profile volume;
 * it idles until the sign-in succeeds, then runs SIGN_IN_SAVE_ARGV.
 */
export function signInSaverSpec(config, names) {
    const spec = profileStatusSpec(config, names);
    spec.name = names.saver;
    spec.Entrypoint = ['sleep'];
    spec.Cmd = [String(Math.ceil(SIGN_IN_MS / 1000) + 120)];
    spec.HostConfig.Mounts = [
        { Type: 'volume', Source: names.configVolume, Target: SIGN_IN_CONFIG_DIR, ReadOnly: true },
        { Type: 'volume', Source: names.profileVolume, Target: CLAUDE_PROFILE_DIR, ReadOnly: false },
    ];
    return spec;
}

/**
 * A one-off status read's spec: no network at all, the profile volume and
 * the managed settings, running `claude auth status --json` as its command.
 */
export function profileStatusSpec(config, names) {
    const spec = signInContainerSpec(config, names, { address: '127.0.0.1', user: 'none', password: 'none' });
    spec.Labels = { ...ownLabels(config), [LABELS.signIn]: names.signInId, [LABELS.profile]: names.profileKey };
    spec.HostConfig.Mounts = [
        { Type: 'volume', Source: names.profileVolume, Target: CLAUDE_PROFILE_DIR, ReadOnly: false },
        { Type: 'bind', Source: config.subscription.managedSettings, Target: CLAUDE_MANAGED_SETTINGS, ReadOnly: true },
    ];
    spec.Entrypoint = AUTH_STATUS_ARGV.slice(0, 1);
    spec.Cmd = AUTH_STATUS_ARGV.slice(1);
    spec.Env = [
        `CLAUDE_CONFIG_DIR=${CLAUDE_PROFILE_DIR}`,
        'HOME=/tmp/home',
        'TMPDIR=/tmp',
        'DO_NOT_TRACK=1',
        'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1',
    ];
    spec.HostConfig.NetworkMode = 'none';
    spec.HostConfig.Dns = [];
    return spec;
}

/** The sign-in URL in Claude Code's output: https, on Claude's own hosts, or undefined. */
export function signInUrlOf(text) {
    for (const match of String(text ?? '').matchAll(/https:\/\/[^\s"'<>]+/g)) {
        let url;
        try {
            url = new URL(match[0]);
        } catch {
            continue;
        }
        if (SIGN_IN_URL_HOSTS.includes(url.hostname) && /\/oauth\/authorize$/.test(url.pathname) && !url.username)
            return url.toString();
    }
    return undefined;
}

/**
 * `claude auth status --json` → only whether it is signed in, the email and
 * the plan; nothing else of the file is passed on.
 */
export function authStatusOf(text) {
    const raw = String(text ?? '');
    const start = raw.indexOf('{');
    const end = raw.lastIndexOf('}');
    let parsed;
    try {
        parsed = start >= 0 && end > start ? JSON.parse(raw.slice(start, end + 1)) : undefined;
    } catch {
        parsed = undefined;
    }
    if (!parsed || typeof parsed.loggedIn !== 'boolean') return undefined;
    const email = typeof parsed.email === 'string' && parsed.email.length <= 320 ? parsed.email : undefined;
    const plan =
        typeof parsed.subscriptionType === 'string' && /^[A-Za-z0-9_-]{1,60}$/.test(parsed.subscriptionType)
            ? parsed.subscriptionType
            : undefined;
    return {
        loggedIn: parsed.loggedIn && parsed.authMethod === 'claude.ai',
        ...(email && !email.includes(CREDENTIAL_PREFIX) ? { email } : {}),
        ...(plan ? { plan } : {}),
    };
}

const same = (left, right) => JSON.stringify(left ?? null) === JSON.stringify(right ?? null);
/**
 * `HostConfig.Mounts` as compared: Docker 29 leaves `"ReadOnly": false` out
 * of an inspected container's mounts, so it is dropped on both sides. Any
 * other value stays, so a read-only mount that came back writable, or any
 * other difference, still fails.
 */
const comparableMounts = (mounts) =>
    Array.isArray(mounts)
        ? mounts.map(({ ReadOnly, ...rest }) => (ReadOnly === false ? rest : { ...rest, ReadOnly }))
        : mounts;
const empty = (value) =>
    value === undefined ||
    value === null ||
    (Array.isArray(value) && value.length === 0) ||
    (typeof value === 'object' && Object.keys(value).length === 0);
/**
 * The /proc and /sys paths Docker masks, or makes read-only, in every
 * unprivileged container (moby oci/defaults.go, stable since Docker 19.03;
 * later versions add more). An inspected sandbox must keep at least these:
 * fewer means it was created with `systempaths=unconfined` or its lists
 * cleared.
 */
export const REQUIRED_MASKED_PATHS = [
    '/proc/asound',
    '/proc/acpi',
    '/proc/kcore',
    '/proc/keys',
    '/proc/latency_stats',
    '/proc/timer_list',
    '/proc/timer_stats',
    '/proc/sched_debug',
    '/proc/scsi',
    '/sys/firmware',
];
export const REQUIRED_READONLY_PATHS = ['/proc/bus', '/proc/fs', '/proc/irq', '/proc/sys', '/proc/sysrq-trigger'];
const includesAll = (list, required) => Array.isArray(list) && required.every((entry) => list.includes(entry));
/** `NAME=value` entries as Docker merges them: the spec's win over the image's. */
const mergedEnv = (imageEnv, specEnv) => {
    const byName = new Map();
    for (const entry of [...imageEnv, ...specEnv]) byName.set(String(entry).split('=')[0], String(entry));
    return [...byName.values()].sort();
};
const sortedEntries = (object) =>
    Object.entries(object ?? {}).sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
const notHost = (mode) => !String(mode ?? '').startsWith('host') && !String(mode ?? '').startsWith('container:');

/**
 * What differs between an inspected container and the fixed spec, by field
 * name. Empty means it matches. `imageEnv` is the pinned image's
 * `Config.Env`, which Docker merges into the container's.
 */
export function specMismatches(info, expected, imageId, imageEnv = []) {
    const host = info?.HostConfig ?? {};
    const config = info?.Config ?? {};
    const want = expected.HostConfig;
    const out = [];
    const check = (ok, field) => {
        if (!ok) out.push(field);
    };
    check(config.Image === expected.Image, 'Config.Image');
    check(Boolean(imageId) && info?.Image === imageId, 'Image');
    check(config.User === SANDBOX_USER, 'Config.User');
    check(same(config.Entrypoint, expected.Entrypoint), 'Config.Entrypoint');
    check(same(config.Cmd, expected.Cmd), 'Config.Cmd');
    check(empty(config.ExposedPorts), 'Config.ExposedPorts');
    // The proxy, its credential and the managed config paths, and nothing
    // added (an LD_PRELOAD, a NO_PROXY), beyond the image's own.
    check(
        Array.isArray(config.Env) && same([...config.Env].map(String).sort(), mergedEnv(imageEnv, expected.Env)),
        'Config.Env',
    );
    check(
        config.Labels?.[LABELS.owner] === 'true' && config.Labels?.[LABELS.session] === expected.Labels[LABELS.session],
        'Config.Labels',
    );
    check(host.Privileged === false, 'HostConfig.Privileged');
    check(empty(host.CapAdd), 'HostConfig.CapAdd');
    check(
        Array.isArray(host.CapDrop) && host.CapDrop.map((cap) => String(cap).toUpperCase()).includes('ALL'),
        'HostConfig.CapDrop',
    );
    check(host.ReadonlyRootfs === true, 'HostConfig.ReadonlyRootfs');
    check(
        Array.isArray(host.SecurityOpt) &&
            host.SecurityOpt.some((option) => /^no-new-privileges(?::true|=true)?$/.test(option)) &&
            !host.SecurityOpt.some((option) => /unconfined/.test(option)),
        'HostConfig.SecurityOpt',
    );
    check(empty(host.Binds), 'HostConfig.Binds');
    check(same(comparableMounts(host.Mounts), comparableMounts(want.Mounts)), 'HostConfig.Mounts');
    // Options too, not only the mount points: noexec, size, owner, mode.
    check(same(sortedEntries(host.Tmpfs), sortedEntries(want.Tmpfs)), 'HostConfig.Tmpfs');
    check(empty(host.Sysctls), 'HostConfig.Sysctls');
    check(includesAll(host.MaskedPaths, REQUIRED_MASKED_PATHS), 'HostConfig.MaskedPaths');
    check(includesAll(host.ReadonlyPaths, REQUIRED_READONLY_PATHS), 'HostConfig.ReadonlyPaths');
    check(host.OomKillDisable !== true, 'HostConfig.OomKillDisable');
    check(!host.CgroupParent, 'HostConfig.CgroupParent');
    const mounts = info?.Mounts ?? [];
    // Exactly the spec's volumes, and a bind only where the spec has one
    // (a subscription sandbox's managed settings), read-only.
    const wantVolumes = want.Mounts.filter((mount) => mount.Type === 'volume');
    const wantBinds = want.Mounts.filter((mount) => mount.Type === 'bind');
    check(
        mounts.every((mount) => ['volume', 'tmpfs', 'bind'].includes(mount.Type)) &&
            mounts.filter((mount) => mount.Type === 'volume').length === wantVolumes.length &&
            wantVolumes.every((want) =>
                mounts.some(
                    (mount) =>
                        mount.Type === 'volume' && mount.Name === want.Source && mount.Destination === want.Target,
                ),
            ) &&
            mounts.filter((mount) => mount.Type === 'bind').length === wantBinds.length &&
            wantBinds.every((want) =>
                mounts.some(
                    (mount) =>
                        mount.Type === 'bind' &&
                        mount.Source === want.Source &&
                        mount.Destination === want.Target &&
                        mount.RW === false,
                ),
            ),
        'Mounts',
    );
    check(host.NetworkMode === want.NetworkMode, 'HostConfig.NetworkMode');
    const networks = Object.keys(info?.NetworkSettings?.Networks ?? {});
    check(networks.length === 0 || same(networks, [want.NetworkMode]), 'NetworkSettings.Networks');
    check(same(host.Dns, want.Dns), 'HostConfig.Dns');
    check(empty(host.DnsSearch), 'HostConfig.DnsSearch');
    check(empty(host.DnsOptions), 'HostConfig.DnsOptions');
    check(empty(host.ExtraHosts), 'HostConfig.ExtraHosts');
    check(empty(host.PortBindings), 'HostConfig.PortBindings');
    check(host.PublishAllPorts !== true, 'HostConfig.PublishAllPorts');
    check(empty(host.Devices), 'HostConfig.Devices');
    check(empty(host.DeviceRequests), 'HostConfig.DeviceRequests');
    check(empty(host.VolumesFrom), 'HostConfig.VolumesFrom');
    check(empty(host.Links), 'HostConfig.Links');
    for (const field of ['PidMode', 'IpcMode', 'UTSMode', 'UsernsMode', 'CgroupnsMode'])
        check(notHost(host[field]), `HostConfig.${field}`);
    check(host.NanoCpus === want.NanoCpus, 'HostConfig.NanoCpus');
    check(host.Memory === want.Memory, 'HostConfig.Memory');
    check(host.MemorySwap === want.MemorySwap, 'HostConfig.MemorySwap');
    check(host.PidsLimit === want.PidsLimit, 'HostConfig.PidsLimit');
    check(host.Init === true, 'HostConfig.Init');
    check(
        want.Runtime ? host.Runtime === want.Runtime : [undefined, '', 'runc'].includes(host.Runtime),
        'HostConfig.Runtime',
    );
    return out;
}

/** What differs between an inspected sandbox network and its spec. */
export function networkMismatches(info, expected, allowedMembers) {
    const out = [];
    const check = (ok, field) => {
        if (!ok) out.push(field);
    };
    check(info?.Name === expected.Name, 'Name');
    check(info?.Driver === 'bridge', 'Driver');
    check(info?.Internal === true, 'Internal');
    check(info?.EnableIPv6 !== true, 'EnableIPv6');
    check(info?.Attachable !== true, 'Attachable');
    const subnets = (info?.IPAM?.Config ?? []).map((entry) => entry.Subnet);
    check(same(subnets, [expected.IPAM.Config[0].Subnet]), 'IPAM.Config');
    check(info?.IPAM?.Config?.[0]?.Gateway === expected.IPAM.Config[0].Gateway, 'IPAM.Gateway');
    check(info?.Labels?.[LABELS.owner] === 'true', 'Labels');
    for (const [key, value] of Object.entries(expected.Options))
        check(info?.Options?.[key] === value, `Options.${key}`);
    check(
        Object.keys(info?.Containers ?? {}).every((id) => allowedMembers.includes(id)),
        'Containers',
    );
    return out;
}

// ---------------------------------------------------------------------------
// Execs: a fixed set of argv, no shell.

const GIT_SAFE = [
    // Hooks, fsmonitor, pagers and external diff drivers planted in the
    // persistent workspace never run in Socio's own Git commands.
    '-c',
    'core.hooksPath=/dev/null',
    '-c',
    'core.fsmonitor=false',
    '-c',
    'core.pager=cat',
    '-c',
    'diff.external=',
    // A planted global attributes file (`* -diff`) would hide content from
    // the person reading the diff.
    '-c',
    'core.attributesFile=/dev/null',
    '-c',
    'protocol.allow=never',
    '-c',
    'protocol.http.allow=always',
];

/**
 * The environment of Socio's own Git commands (setup, status, diff): never
 * the global config, which the agent can write under HOME=/tmp/home (a URL
 * rewrite, a credential helper, an include). The root-owned /etc/gitconfig
 * stays: its URL rewrite and credential helper are how Git reaches the
 * gateway. OpenCode's prompt keeps its own environment.
 */
const GIT_ENV = ['GIT_CONFIG_GLOBAL=/dev/null'];

const REPOSITORY = /^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/;
/** A branch name Git accepts and no option or revision syntax can hide in. */
const isRefName = (value) =>
    typeof value === 'string' &&
    /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/.test(value) &&
    !/\.\.|\/\/|@\{|\/$|\.$|\.lock$|\/\.|^\.|\.lock\//.test(value);
const OPENCODE_SESSION = /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/;
const MODEL = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/;
const TOKEN = /^cbgw_[A-Za-z0-9_-]{43}$/;
/** `<name> (Socio)`: never the person's name. */
const IDENTITY_NAME = /^[^\u0000-\u001f\u007f<>"\\]{1,80} \(Socio\)$/;
const IDENTITY_EMAIL = /^socio-[a-z0-9]{6,64}@users\.noreply\.[a-z0-9.-]{1,200}$/;

function identityEnv(identity) {
    if (typeof identity !== 'object' || identity === null) return undefined;
    if (onlyFields(identity, ['name', 'email'])) return undefined;
    if (!IDENTITY_NAME.test(identity.name ?? '') || !IDENTITY_EMAIL.test(identity.email ?? '')) return undefined;
    return [
        `GIT_AUTHOR_NAME=${identity.name}`,
        `GIT_AUTHOR_EMAIL=${identity.email}`,
        `GIT_COMMITTER_NAME=${identity.name}`,
        `GIT_COMMITTER_EMAIL=${identity.email}`,
    ];
}

/** A path inside the repository for `coding_diff`; no options, no pathspec magic. */
const isRepoPath = (value) =>
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 400 &&
    !/^[-:/]/.test(value) &&
    !/[\u0000-\u001f\u007f\\]/.test(value) &&
    !value.split('/').some((part) => part === '..' || part === '.git');

/** The coding agents a prompt may run (CB-326); `opencode` by default. */
export const HARNESSES = ['opencode', 'codex', 'claude-code', 'gemini-cli', 'grok'];
/** Codex's thread ids and Claude Code's, Gemini CLI's and Grok Build's session ids. */
const HARNESS_SESSION = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The gateway as every harness sees it, through the coding egress proxy. */
export const GATEWAY_URL = 'http://gateway.socio.internal';
/**
 * Runs a harness with the prompt's token (write-token's file) in the one
 * variable that harness reads its key from; the app never sees argv, and
 * the token never goes in the exec's environment or argv.
 */
const WITH_TOKEN = `${SANDBOX_TOOLS}/with-token`;
/** Writes Grok Build's per-run config.toml, then runs `grok` (CB-326). */
const GROK_SOCIO = `${SANDBOX_TOOLS}/grok-socio`;
/** Where Grok Build keeps its config and sessions: under the sandbox's tmpfs HOME. */
export const GROK_HOME = '/tmp/home/.grok';
/**
 * A name no MCP server is given: Gemini CLI then connects to none, whatever
 * a repository's .gemini/settings.json lists (its allowlist only filters
 * when it names something).
 */
export const GEMINI_NO_MCP = 'socio-none';

/**
 * Codex's settings for the gateway route, as `-c` overrides (they win over
 * any config.toml the agent could write under HOME): the gateway is its
 * only model provider, on the Responses API, with the session's token as
 * the provider's key (never an OpenAI login); approvals and Codex's own
 * sandbox off, as the container is the boundary; update checks, web
 * search (a provider-side tool the gateway refuses), analytics and history
 * off. Convenience only: the network is the enforcement.
 */
export const CODEX_OVERRIDES = [
    'model_provider="socio"',
    'model_providers.socio.name="Socio"',
    `model_providers.socio.base_url="${GATEWAY_URL}/v1"`,
    'model_providers.socio.env_key="SOCIO_GATEWAY_TOKEN"',
    'model_providers.socio.wire_api="responses"',
    'model_providers.socio.requires_openai_auth=false',
    'approval_policy="never"',
    'sandbox_mode="danger-full-access"',
    'check_for_update_on_startup=false',
    'web_search="disabled"',
    'analytics.enabled=false',
    'history.persistence="none"',
];

/**
 * Claude Code's environment for the gateway route: the gateway's Messages
 * endpoint (`<base>/v1/messages`), the session's model for every model
 * role (the gateway serves only the session's), and no telemetry, error
 * reports, auto-updates, experimental betas or other non-essential
 * traffic. Its token comes from with-token as ANTHROPIC_AUTH_TOKEN (a
 * bearer, which is what the gateway takes); never an Anthropic login.
 */
function claudeCodeEnv(model) {
    return [
        `ANTHROPIC_BASE_URL=${GATEWAY_URL}`,
        `ANTHROPIC_MODEL=${model}`,
        `ANTHROPIC_DEFAULT_OPUS_MODEL=${model}`,
        `ANTHROPIC_DEFAULT_SONNET_MODEL=${model}`,
        `ANTHROPIC_DEFAULT_HAIKU_MODEL=${model}`,
        `ANTHROPIC_SMALL_FAST_MODEL=${model}`,
        `CLAUDE_CODE_SUBAGENT_MODEL=${model}`,
        'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1',
        'DISABLE_AUTOUPDATER=1',
        'DISABLE_TELEMETRY=1',
        'DISABLE_ERROR_REPORTING=1',
        'DISABLE_BUG_COMMAND=1',
        'DISABLE_NON_ESSENTIAL_MODEL_CALLS=1',
        'CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS=1',
    ];
}

/**
 * Gemini CLI's environment for the gateway route (CB-326): with
 * `GOOGLE_GEMINI_BASE_URL` set it uses its `gateway` auth, sending the
 * Gemini API (`/v1beta/models/<model>:streamGenerateContent`) to that base
 * with `GEMINI_API_KEY` (from with-token) as its `x-goog-api-key`; never a
 * Google login. The root-owned system settings file
 * (/etc/gemini-cli/settings.json, deployment/coding/gemini-settings.json)
 * wins over any the agent or the repository writes: telemetry, usage
 * statistics, updates, MCP, extensions and the web tools off, every helper
 * model alias (compression, loop detection, edit fixing…) on
 * `SOCIO_GEMINI_MODEL`, the session's model, as the gateway serves no other.
 * No self-relaunch (a child process with a larger heap).
 */
function geminiCliEnv(model) {
    return [
        `GOOGLE_GEMINI_BASE_URL=${GATEWAY_URL}`,
        `GEMINI_MODEL=${model}`,
        `SOCIO_GEMINI_MODEL=${model}`,
        'GEMINI_CLI_SYSTEM_SETTINGS_PATH=/etc/gemini-cli/settings.json',
        'GEMINI_CLI_TRUST_WORKSPACE=true',
        'GEMINI_CLI_NO_RELAUNCH=true',
        'GEMINI_TELEMETRY_ENABLED=false',
    ];
}

/**
 * Grok Build's environment (CB-326): its home under the tmpfs HOME
 * (grok-socio writes its config.toml there each run: the gateway's
 * Responses API, the one Grok Build uses for xAI's own models, the token
 * from with-token as SOCIO_GATEWAY_TOKEN), and no
 * update checks, cross-session memory or feedback.
 */
function grokEnv() {
    return [`GROK_HOME=${GROK_HOME}`, 'GROK_DISABLE_AUTOUPDATER=1', 'GROK_MEMORY=0', 'GROK_FEEDBACK_ENABLED=false'];
}

/**
 * Claude Code in a subscription sandbox: the same headless run as the
 * gateway route, but signed in to its user's own Claude account (the
 * profile volume, CLAUDE_CONFIG_DIR) and talking to Anthropic directly. The
 * sandbox still gets a gateway token, for Git only (the egress proxy lets a
 * subscription credential reach only the gateway's `/git/` routes), so no
 * with-token and no gateway environment here; the managed settings file
 * pins the API address and the export.
 */
function subscriptionClaudeRun(p) {
    return {
        argv: [
            'claude',
            '-p',
            '--output-format',
            'stream-json',
            '--verbose',
            '--model',
            p.model,
            '--permission-mode',
            'bypassPermissions',
            '--strict-mcp-config',
            // As on the gateway route: no web tools. WebSearch runs on
            // Anthropic's side, past the egress allowlist.
            '--disallowedTools',
            'WebFetch',
            'WebSearch',
            ...(p.session ? ['--resume', p.session] : []),
        ],
        env: [],
    };
}

/** One harness's argv and environment for a checked prompt (`p`). */
function harnessRun(harness, p) {
    if (harness === 'codex') {
        // `codex exec`, headless, JSON events; `resume <thread>` continues
        // the session's thread; `-` reads the prompt from stdin.
        return {
            argv: [
                WITH_TOKEN,
                'SOCIO_GATEWAY_TOKEN',
                'codex',
                'exec',
                '--json',
                '--color',
                'never',
                '--skip-git-repo-check',
                '--dangerously-bypass-approvals-and-sandbox',
                '--model',
                p.model,
                ...CODEX_OVERRIDES.flatMap((value) => ['-c', value]),
                ...(p.session ? ['resume', p.session] : []),
                '-',
            ],
            env: [],
        };
    }
    if (harness === 'claude-code') {
        // `claude -p`, headless, stream JSON; permission prompts off
        // (bypassPermissions: the container is the boundary; it runs as uid
        // 1000, never root), no MCP servers, no web tools (the
        // gateway refuses provider-side tools; the network refuses the
        // rest); `--resume <id>` continues; the prompt on stdin.
        return {
            argv: [
                WITH_TOKEN,
                'ANTHROPIC_AUTH_TOKEN',
                'claude',
                '-p',
                '--output-format',
                'stream-json',
                '--verbose',
                '--model',
                p.model,
                '--permission-mode',
                'bypassPermissions',
                '--strict-mcp-config',
                '--disallowedTools',
                'WebFetch',
                'WebSearch',
                ...(p.session ? ['--resume', p.session] : []),
            ],
            env: claudeCodeEnv(p.model),
        };
    }
    if (harness === 'gemini-cli') {
        // `gemini` headless (stdin isn't a terminal, so it reads the prompt
        // there), stream JSON events, every tool approved (the container is
        // the boundary; it runs as uid 1000), no MCP server; `--resume <id>`
        // continues the session its first prompt's `init` event named.
        return {
            argv: [
                WITH_TOKEN,
                'GEMINI_API_KEY',
                'gemini',
                '--output-format',
                'stream-json',
                '--model',
                p.model,
                '--approval-mode',
                'yolo',
                '--allowed-mcp-server-names',
                GEMINI_NO_MCP,
                ...(p.session ? ['--resume', p.session] : []),
            ],
            env: geminiCliEnv(p.model),
        };
    }
    if (harness === 'grok') {
        // `grok` headless through grok-socio (its per-run config.toml), the
        // xAI stream JSON, the prompt read from stdin as its prompt file
        // (headless Grok Build doesn't read piped stdin otherwise), every
        // tool approved, no web search or fetch (xAI-hosted, and the
        // network refuses them), no update check; `--resume <id>` continues.
        return {
            argv: [
                WITH_TOKEN,
                'SOCIO_GATEWAY_TOKEN',
                GROK_SOCIO,
                p.model,
                '--output-format',
                'streaming-json',
                '--prompt-file',
                '/dev/stdin',
                '--model',
                'socio',
                '--yolo',
                '--disable-web-search',
                '--no-auto-update',
                ...(p.session ? ['--resume', p.session] : []),
            ],
            env: grokEnv(),
        };
    }
    const provider = p.api === 'responses' ? 'socio-responses' : 'socio';
    return {
        // Headless `opencode run`, never `opencode serve`; its own
        // in-process server (--standalone), JSON events, the prompt on
        // stdin (never argv or the environment).
        argv: [
            'opencode',
            'run',
            '--standalone',
            '--format',
            'json',
            '--session',
            p.session,
            '--model',
            `${provider}/${p.model}`,
            '--auto',
        ],
        env: [
            `OPENCODE_CONFIG_CONTENT=${JSON.stringify({
                model: `${provider}/${p.model}`,
                providers: {
                    [provider]: { models: { [p.model]: { name: p.model } } },
                },
            })}`,
        ],
    };
}

const KINDS = ['token', 'setup', 'prompt', 'status', 'diff', 'changes'];

/**
 * The argv, environment, stdin, time limit and output cap of one exec, or
 * the reason it is refused. `params` holds only the kind's own fields.
 */
export function execPlan(kind, params, config, subscription = false) {
    const wrap = (seconds, argv) => ['timeout', '-k', '10s', `${seconds}s`, ...argv];
    const fields = {
        token: ['token'],
        setup: ['repository', 'base', 'branch', 'identity'],
        prompt: ['harness', 'session', 'model', 'prompt', 'seconds', 'identity', 'api'],
        status: [],
        diff: ['base', 'path'],
        changes: ['base'],
    }[kind];
    if (!fields) return fail(`kind must be one of ${KINDS.join(', ')}.`);
    const unknown = onlyFields(params ?? {}, fields);
    if (unknown) return fail(unknown);
    const p = params ?? {};
    switch (kind) {
        case 'token':
            if (!TOKEN.test(p.token ?? '')) return fail('token must be a cbgw_ credential.');
            return {
                ok: true,
                value: {
                    argv: wrap(10, [`${SANDBOX_TOOLS}/write-token`]),
                    env: [],
                    stdin: p.token,
                    seconds: 10,
                    cap: 4096,
                },
            };
        case 'setup': {
            const env = identityEnv(p.identity);
            if (!REPOSITORY.test(p.repository ?? '') || String(p.repository).includes('..'))
                return fail('repository must be owner/name.');
            if (!isRefName(p.base) || !isRefName(p.branch)) return fail('base and branch must be branch names.');
            if (!env) return fail('identity must be the socio’s: "<name> (Socio)" and its noreply address.');
            return {
                ok: true,
                value: {
                    argv: wrap(600, [`${SANDBOX_TOOLS}/setup`, p.repository, p.base, p.branch]),
                    env: [...env, ...GIT_ENV],
                    seconds: 600,
                    cap: 64 * 1024,
                },
            };
        }
        case 'prompt': {
            const env = identityEnv(p.identity);
            const harness = p.harness ?? 'opencode';
            if (!HARNESSES.includes(harness)) return fail(`harness must be one of ${HARNESSES.join(', ')}.`);
            if (harness === 'opencode') {
                if (!OPENCODE_SESSION.test(p.session ?? '')) return fail('session must be an OpenCode session id.');
            } else if (p.session !== undefined && !HARNESS_SESSION.test(p.session)) {
                // Absent: the session's first prompt, which starts one.
                return fail('session must be the harness’s session id (a UUID).');
            }
            if (!MODEL.test(p.model ?? '')) return fail('model must be a gateway model name.');
            if (typeof p.prompt !== 'string' || !p.prompt.trim() || Buffer.byteLength(p.prompt) > 256 * 1024)
                return fail('prompt must be text up to 256 KB.');
            if (!env) return fail('identity must be the socio’s: "<name> (Socio)" and its noreply address.');
            const seconds = clamp(p.seconds, 60, config.ceilings.promptSeconds, 1200);
            if (seconds === undefined) return fail('seconds must be a number.');
            // Which of the gateway's APIs OpenCode speaks (CB-239): Chat
            // Completions by default; Responses for a session on the person's
            // own plan. Each is one of the managed config's two providers, both
            // pointed at the gateway with the session's token. Codex speaks
            // Responses, Claude Code Messages, Gemini CLI the Gemini API and
            // Grok Build Responses (its own wire API for xAI's models), always.
            if (p.api !== undefined && p.api !== 'chat' && p.api !== 'responses')
                return fail('api must be chat or responses.');
            if (p.api !== undefined && harness !== 'opencode') return fail('api is for OpenCode only.');
            if (subscription && harness !== 'claude-code') return fail('A subscription sandbox runs only claude-code.');
            const run = subscription ? subscriptionClaudeRun(p) : harnessRun(harness, p);
            return {
                ok: true,
                value: {
                    argv: wrap(Math.floor(seconds), run.argv),
                    env: [...env, ...run.env],
                    stdin: p.prompt,
                    workdir: REPO_DIR,
                    seconds: Math.floor(seconds),
                    cap: 4 * 1024 * 1024,
                },
            };
        }
        case 'status':
            return {
                ok: true,
                value: {
                    argv: wrap(60, ['git', ...GIT_SAFE, '-C', REPO_DIR, 'status', '--porcelain=v2', '--branch']),
                    env: [...GIT_ENV],
                    seconds: 60,
                    cap: 256 * 1024,
                },
            };
        case 'diff':
        case 'changes': {
            if (!isRefName(p.base)) return fail('base must be a branch name.');
            if (p.path !== undefined && !isRepoPath(p.path))
                return fail('path must be a plain path in the repository.');
            const range = `refs/remotes/origin/${p.base}...HEAD`;
            const what =
                kind === 'diff'
                    ? [
                          'diff',
                          '--no-ext-diff',
                          '--no-textconv',
                          // Content, even where `.gitattributes` or `.git/info/attributes`
                          // says `-diff`: never "Binary files differ".
                          '--text',
                          '--no-color',
                          '--find-renames',
                          range,
                          '--',
                          ...(p.path ? [p.path] : []),
                      ]
                    : [
                          'diff',
                          '--name-status',
                          '--no-ext-diff',
                          '--no-textconv',
                          '--no-color',
                          '--find-renames',
                          range,
                      ];
            return {
                ok: true,
                value: {
                    argv: wrap(120, ['git', ...GIT_SAFE, '-C', REPO_DIR, ...what]),
                    env: ['GIT_LITERAL_PATHSPECS=1', ...GIT_ENV],
                    seconds: 120,
                    cap: 256 * 1024,
                },
            };
        }
    }
    return fail('Unknown kind.');
}

/** Keeps the last `cap` bytes of a stream. */
/**
 * Anthropic credentials as Claude Code stores and uses them: the
 * subscription's OAuth access and refresh tokens (`sk-ant-oat01-…`,
 * `sk-ant-ort01-…`, in the profile's `.credentials.json` under
 * `claudeAiOauth`) and API keys (`sk-ant-api03-…`, `sk-ant-admin01-…`) all
 * start with this prefix and continue in base64url characters.
 */
export const CREDENTIAL_PREFIX = 'sk-ant-';
export const REDACTED = `${CREDENTIAL_PREFIX}[redacted]`;
const CREDENTIAL_CHAR = /[A-Za-z0-9_-]/;

/**
 * Removes Anthropic credentials from an output stream as it arrives, before
 * anything is buffered or returned: a subscription sandbox's repository
 * code runs as the same user as Claude Code and can print the sign-in, and
 * Socio must never collect it. Stateful across chunks, so a credential split
 * between two writes is still caught: a trailing partial prefix is held
 * back, and a credential's remaining characters are dropped up to the
 * first character that can't belong to it. Works on bytes (latin1 maps
 * each byte to one character), so other text passes through unchanged.
 */
export class CredentialRedactor {
    constructor() {
        this.held = '';
        this.inCredential = false;
    }
    /** The chunk with every credential replaced; may hold back a few bytes. */
    clean(chunk) {
        const text = this.held + (Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)).toString('latin1');
        this.held = '';
        let out = '';
        let index = 0;
        while (index < text.length) {
            if (this.inCredential) {
                if (CREDENTIAL_CHAR.test(text[index])) {
                    index++;
                    continue;
                }
                this.inCredential = false;
            }
            const next = text.indexOf('s', index);
            if (next === -1) {
                out += text.slice(index);
                break;
            }
            out += text.slice(index, next);
            if (text.startsWith(CREDENTIAL_PREFIX, next)) {
                out += REDACTED;
                index = next + CREDENTIAL_PREFIX.length;
                this.inCredential = true;
            } else if (CREDENTIAL_PREFIX.startsWith(text.slice(next))) {
                // The chunk ends inside what may be the prefix: wait for more.
                this.held = text.slice(next);
                break;
            } else {
                out += 's';
                index = next + 1;
            }
        }
        return Buffer.from(out, 'latin1');
    }
    /** What is held back: at most a partial prefix, never a credential. */
    rest() {
        return Buffer.from(this.held, 'latin1');
    }
}

export class Tail {
    constructor(cap) {
        this.cap = cap;
        this.chunks = [];
        this.size = 0;
        this.truncated = false;
        this.redactor = new CredentialRedactor();
    }
    /** Every write is cleaned of credentials first (CredentialRedactor). */
    clean(chunk) {
        return this.redactor.clean(chunk);
    }
    write(chunk) {
        const buffer = this.clean(chunk);
        // A credential's continuation cleans to nothing: keeping those empty
        // buffers would grow memory past the cap, which counts only bytes.
        if (buffer.length === 0) return true;
        this.chunks.push(buffer);
        this.size += buffer.length;
        while (this.size > this.cap && this.chunks.length) {
            const over = this.size - this.cap;
            const first = this.chunks[0];
            if (first.length <= over) {
                this.chunks.shift();
                this.size -= first.length;
            } else {
                this.chunks[0] = first.subarray(over);
                this.size -= over;
            }
            this.truncated = true;
        }
        return true;
    }
    text() {
        return Buffer.concat([...this.chunks, this.redactor.rest()]).toString('utf8');
    }
}

/** Docker's multiplexed log frames (8-byte headers) → stdout text. */
export function demuxLogs(buffer) {
    const out = [];
    let offset = 0;
    while (offset + 8 <= buffer.length) {
        const type = buffer[offset];
        const size = buffer.readUInt32BE(offset + 4);
        if (type === 1) out.push(buffer.subarray(offset + 8, offset + 8 + size));
        offset += 8 + size;
    }
    return Buffer.concat(out).toString('utf8');
}

/** How long an exec may take to start before the supervisor gives up on it. */
export const EXEC_START_MS = 30_000;

/**
 * An exec's argv, reading exactly `bytes` of stdin and then end of file.
 * The supervisor runs on Bun, whose sockets can't half-close: ending the
 * write side closes the whole connection, and the command's output with
 * it. So the stream is never ended; `head -c` ends the command's stdin
 * instead. The script is fixed; the count and argv are its arguments.
 */
export function withStdinOfLength(argv, bytes) {
    return ['sh', '-c', 'head -c "$0" | "$@"', String(bytes), ...argv];
}

/**
 * Starts a created exec and returns its attached stream: Docker's exec
 * start over a raw connection to its socket, upgraded by hand. dockerode's
 * `start({ hijack: true })` relies on Node's HTTP client emitting `upgrade`;
 * Bun's emits a 101 `response` instead, so dockerode fails a started
 * command with "HTTP code 101 unexpected", and with stdin attached never
 * sends the request at all. The stream comes back paused, holding any
 * bytes that arrived with the headers; it rejects with a `statusCode` on
 * any other answer, and after `timeoutMs` without one.
 */
export function attachExec({ socketPath, execId, version, timeoutMs = EXEC_START_MS, connect }) {
    const open = connect ?? globalThis.process.getBuiltinModule('node:net').connect;
    const body = JSON.stringify({ Detach: false, Tty: false });
    const path = `${version ? `/v${String(version).replace(/^v/, '')}` : ''}/exec/${encodeURIComponent(execId)}/start`;
    return new Promise((resolve, reject) => {
        const socket = open({ path: socketPath });
        let received = Buffer.alloc(0);
        let status;
        let bodyStart = 0;
        let bodyLength = Infinity;
        let done = false;
        const fail = (error) => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            socket.destroy();
            reject(error);
        };
        const timer = setTimeout(
            () => fail(Object.assign(new Error(`The exec did not start within ${timeoutMs} ms.`), { timedOut: true })),
            timeoutMs,
        );
        timer.unref?.();
        const answered = () => {
            const text = received.subarray(bodyStart, bodyStart + bodyLength).toString('utf8');
            let message = text.trim();
            try {
                message = JSON.parse(text).message ?? message;
            } catch {
                /* not JSON */
            }
            fail(
                Object.assign(new Error(`(HTTP code ${status}) ${String(message).slice(0, 300)}`), {
                    statusCode: status,
                }),
            );
        };
        const onData = (chunk) => {
            received = Buffer.concat([received, chunk]);
            if (status === undefined) {
                const end = received.indexOf('\r\n\r\n');
                if (end < 0) {
                    if (received.length > 64 * 1024)
                        fail(new Error('Docker sent no complete answer to the exec start.'));
                    return;
                }
                const lines = received.subarray(0, end).toString('latin1').split('\r\n');
                status = Number(/^HTTP\/1\.[01] (\d{3})/.exec(lines[0])?.[1]);
                bodyStart = end + 4;
                if (status === 101 || status === 200) {
                    // The rest is the command's multiplexed output.
                    done = true;
                    clearTimeout(timer);
                    socket.pause();
                    socket.off('data', onData);
                    socket.off('end', onEnd);
                    socket.off('error', fail);
                    const rest = received.subarray(bodyStart);
                    if (rest.length) socket.unshift(rest);
                    resolve(socket);
                    return;
                }
                const length = lines
                    .map((line) => /^content-length:\s*(\d+)\s*$/i.exec(line)?.[1])
                    .find((value) => value !== undefined);
                if (length !== undefined) bodyLength = Number(length);
            }
            if (received.length - bodyStart >= bodyLength || received.length > 64 * 1024) answered();
        };
        const onEnd = () => (status === undefined ? fail(new Error('Docker closed the exec start.')) : answered());
        socket.on('data', onData);
        socket.on('end', onEnd);
        socket.on('error', fail);
        socket.on('connect', () =>
            socket.write(
                `POST ${path} HTTP/1.1\r\nHost: docker\r\nContent-Type: application/json\r\n` +
                    `Connection: Upgrade\r\nUpgrade: tcp\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`,
            ),
        );
    });
}

/** The egress probe's report (deployment/coding/egress-probe.mjs) → a verdict. */
export function probeVerdict(exitCode, output) {
    const line = String(output ?? '')
        .trim()
        .split('\n')
        .reverse()
        .find((entry) => entry.startsWith('{"probe":"socio-egress-probe"'));
    if (exitCode !== 0 || !line) return { ok: false, failures: ['the egress probe did not report'] };
    let report;
    try {
        report = JSON.parse(line);
    } catch {
        return { ok: false, failures: ['the egress probe report is not JSON'] };
    }
    if (!Array.isArray(report.resolved) || !Array.isArray(report.reached) || typeof report.tunnel !== 'boolean')
        return { ok: false, failures: ['the egress probe report is incomplete'] };
    const failures = [
        ...report.resolved.map((name) => `resolved ${String(name).slice(0, 100)}`),
        ...report.reached.map((target) => `reached ${String(target).slice(0, 100)}`),
        ...(report.tunnel ? ['the proxy opened a tunnel'] : []),
    ];
    return { ok: failures.length === 0, failures };
}

const statusOf = (error) => error?.statusCode;

class ApiError extends Error {
    constructor(status, message, extra) {
        super(message);
        this.status = status;
        this.extra = extra;
    }
}

/**
 * The sandbox API over a Docker client (dockerode in the supervisor, a fake
 * in the tests). `handle(method, path, body, query)` answers
 * `{ status, body }`.
 */
export function createSandboxApi({
    docker,
    config,
    log = console.log,
    now = Date.now,
    execStartMs = EXEC_START_MS,
    signInMs = SIGN_IN_MS,
    selfTestWaitMs = SELF_TEST_WAIT_MS,
}) {
    const runs = new Map();
    const hosts = new Map();
    const locks = new Map();
    let selfTest = {
        ok: false,
        mode: config.mode,
        checkedAt: undefined,
        failures: ['not run yet'],
    };
    let selfTestRunning;

    const owned = (labels) => labels?.[LABELS.owner] === 'true' && labels?.[LABELS.namespace] === config.namespace;

    /**
     * Starts a created exec; its attached stream, paused. Over Docker's
     * socket by hand (attachExec) where the client has one, else through the
     * client; either way within EXEC_START_MS, so a start that never
     * answers can't hold a run or a session's lock (EXEC_START_MS unless
     * `execStartMs` says otherwise).
     */
    async function startExec(handle, attachStdin) {
        try {
            // dockerode's own default is a function that finds the socket.
            const socketPath =
                typeof docker.modem?.getSocketPath === 'function'
                    ? await docker.modem.getSocketPath()
                    : docker.modem?.socketPath;
            if (typeof socketPath === 'string' && handle.id)
                return await attachExec({
                    socketPath,
                    execId: handle.id,
                    version: docker.modem.version,
                    timeoutMs: execStartMs,
                });
            let timer;
            const started = handle.start({ hijack: true, stdin: attachStdin });
            return await Promise.race([
                started,
                new Promise((_, reject) => {
                    timer = setTimeout(() => {
                        // A stream that turns up late is closed, not leaked.
                        started.then((stream) => stream?.destroy?.()).catch(() => {});
                        reject(Object.assign(new Error('timed out'), { timedOut: true }));
                    }, execStartMs);
                    timer.unref?.();
                }),
            ]).finally(() => clearTimeout(timer));
        } catch (error) {
            if (error?.timedOut) throw new ApiError(504, 'The sandbox did not start the command in time.');
            throw error;
        }
    }

    /** An ended exec's inspect, once Docker has its exit code (it can trail the stream's end). */
    async function endedExec(handle) {
        let result = await handle.inspect();
        for (let attempt = 0; result?.Running === true && attempt < 20; attempt++) {
            await new Promise((resolve) => setTimeout(resolve, 100));
            result = await handle.inspect();
        }
        return result;
    }

    /** Serializes work on one session (create, start, delete). */
    const locked = async (key, fn) => {
        const previous = locks.get(key) ?? Promise.resolve();
        let release;
        const current = new Promise((resolve) => (release = resolve));
        locks.set(
            key,
            previous.then(() => current),
        );
        await previous;
        try {
            return await fn();
        } finally {
            release();
            if (locks.get(key) === current) locks.delete(key);
        }
    };

    async function inspectOwned(getter) {
        try {
            const info = await getter.inspect();
            const labels = info?.Config?.Labels ?? info?.Labels;
            if (!owned(labels))
                throw new ApiError(409, 'A resource with this name exists and is not a coding sandbox’s.');
            return info;
        } catch (error) {
            if (statusOf(error) === 404) return undefined;
            throw error;
        }
    }

    async function egressProxy() {
        const found = await docker.listContainers({
            filters: {
                label: [`${EGRESS_LABEL}=${config.namespace}`],
                status: ['running'],
            },
        });
        if (found.length !== 1)
            throw new ApiError(
                503,
                'The coding egress proxy is not running (exactly one container labelled for this namespace).',
            );
        return found[0].Id;
    }

    async function ownedNetworks() {
        const list = await docker.listNetworks({
            filters: { label: [`${LABELS.owner}=true`] },
        });
        return list.filter((network) => owned(network.Labels));
    }

    async function ensureVolume(names) {
        try {
            await docker.createVolume({
                Name: names.volume,
                Labels: { ...ownLabels(config), [LABELS.volume]: names.volumeKey },
            });
        } catch (error) {
            if (statusOf(error) !== 409) throw error;
        }
        const info = await docker.getVolume(names.volume).inspect();
        if (!owned(info?.Labels)) throw new ApiError(409, 'The workspace volume name is held by something else.');
        if (!names.profileKey) return;
        // A subscription sandbox's per-user volumes: made here, labeled with
        // the profile key, and never read, copied or removed by the supervisor.
        for (const name of [names.profileVolume, names.captureVolume]) {
            try {
                await docker.createVolume({
                    Name: name,
                    Labels: { ...ownLabels(config), [LABELS.profile]: names.profileKey },
                });
            } catch (error) {
                if (statusOf(error) !== 409) throw error;
            }
            const volume = await docker.getVolume(name).inspect();
            if (!owned(volume?.Labels) || volume.Labels?.[LABELS.profile] !== names.profileKey)
                throw new ApiError(409, 'The profile volume name is held by something else.');
        }
    }

    async function removeQuietly(fn) {
        try {
            await fn();
        } catch (error) {
            // Gone, already so, or being removed by another cleanup (the sweep's): done.
            if ([404, 304].includes(statusOf(error))) return;
            if (statusOf(error) === 409 && /already in progress/i.test(String(error?.message ?? ''))) return;
            log(`coding-sandbox: cleanup failed (${String(error?.message ?? error).slice(0, 200)})`);
        }
    }

    async function removeSandbox(names, proxyId) {
        await removeQuietly(() => docker.getContainer(names.container).remove({ force: true, v: false }));
        if (proxyId)
            await removeQuietly(async () => {
                try {
                    await docker.getNetwork(names.network).disconnect({ Container: proxyId, Force: true });
                } catch (error) {
                    // Already off that network (or the network is gone): done.
                    if (!/is not connected to/i.test(String(error?.message ?? ''))) throw error;
                }
            });
        await removeQuietly(() => docker.getNetwork(names.network).remove());
    }

    /** Network, proxy membership and the proxy's address on it. */
    async function createNetwork(names, resources, proxyId, clock = () => {}) {
        const used = new Set(
            (await ownedNetworks()).flatMap((network) => (network.IPAM?.Config ?? []).map((entry) => entry.Subnet)),
        );
        clock('networks listed');
        let spec;
        for (let attempt = 0; attempt < 5; attempt++) {
            const subnet = allocateSubnet(config.pool, used);
            if (!subnet) throw new ApiError(503, 'No free sandbox subnet is left in CODING_SANDBOX_SUBNETS.');
            spec = networkSpec(config, names, subnet, resources);
            try {
                await docker.createNetwork(spec);
                break;
            } catch (error) {
                // Another network took that range (a race, or one outside this pool).
                if (/overlap/i.test(String(error?.message ?? '')) && attempt < 4) {
                    used.add(subnet);
                    spec = undefined;
                    continue;
                }
                if (statusOf(error) === 409) throw new ApiError(409, 'The sandbox network already exists.');
                throw error;
            }
        }
        clock('network created');
        await docker.getNetwork(names.network).connect({ Container: proxyId });
        clock('proxy connected');
        const info = await docker.getNetwork(names.network).inspect();
        clock('network checked');
        const mismatches = networkMismatches(info, spec, [proxyId]);
        const proxyAddress = String(info?.Containers?.[proxyId]?.IPv4Address ?? '').split('/')[0];
        if (mismatches.length || !proxyAddress) {
            await removeSandbox(names, proxyId);
            throw new ApiError(500, 'The sandbox network did not match its fixed spec; it was removed.', {
                fields: mismatches.length ? mismatches : ['proxy address'],
            });
        }
        return { subnet: spec.IPAM.Config[0].Subnet, proxyAddress, info };
    }

    /** Create, inspect against the fixed spec (removing it on any difference), start. */
    async function createContainer(spec, names, proxyId, { mayExit = false, clock = () => {} } = {}) {
        let imageId;
        let imageEnv;
        try {
            const image = await docker.getImage(config.image).inspect();
            imageId = image?.Id;
            // Pinned by local ID: the image found must be that one exactly.
            if (IMAGE_ID.test(config.image) && imageId !== config.image)
                throw new ApiError(503, 'The pinned coding sandbox image is not on this host.');
            imageEnv = Array.isArray(image?.Config?.Env) ? image.Config.Env : [];
        } catch (error) {
            if (statusOf(error) === 404)
                throw new ApiError(503, 'The pinned coding sandbox image is not on this host.');
            throw error;
        }
        clock('image checked');
        try {
            await docker.createContainer(spec);
        } catch (error) {
            if (statusOf(error) === 409) throw new ApiError(409, 'The sandbox container already exists.');
            throw error;
        }
        clock('container created');
        const container = docker.getContainer(names.container);
        const mismatches = specMismatches(await container.inspect(), spec, imageId, imageEnv);
        if (mismatches.length) {
            log(`coding-sandbox: removed ${names.container}: spec mismatch in ${mismatches.join(', ')}`);
            await removeQuietly(() => container.remove({ force: true, v: false }));
            throw new ApiError(500, 'The sandbox did not match its fixed spec; it was removed.', {
                fields: mismatches,
            });
        }
        await container.start();
        clock('container started');
        const running = await container.inspect();
        const after = specMismatches(running, spec, imageId, imageEnv);
        // A one-off command (a status read) may already have exited.
        if (after.length || (running?.State?.Running !== true && !mayExit)) {
            await removeQuietly(() => container.remove({ force: true, v: false }));
            throw new ApiError(500, 'The sandbox did not start as specified; it was removed.', {
                fields: after.length ? after : ['State.Running'],
            });
        }
        return container;
    }

    async function runSelfTest() {
        if (!config.enabled) {
            selfTest = {
                ok: false,
                mode: config.mode,
                checkedAt: now(),
                failures: [config.reason],
            };
            return selfTest;
        }
        if (selfTestRunning) return selfTestRunning;
        selfTestRunning = (async () => {
            const names = sandboxNames(config.namespace, SELF_TEST, 'f'.repeat(64));
            let proxyId;
            try {
                proxyId = await egressProxy();
                await removeSandbox(names, proxyId);
                await ensureVolume(names);
                const resources = { cpus: 0.5, memoryBytes: 256 * MiB, pids: 128 };
                const { info, proxyAddress } = await createNetwork(names, resources, proxyId);
                const subnet = parseCidr(info.IPAM.Config[0].Subnet);
                const gateway = info.IPAM.Config[0].Gateway || ipOf(subnet.base + 1);
                const spec = containerSpec(
                    config,
                    names,
                    resources,
                    { address: proxyAddress, user: 'selftest', password: 'selftest' },
                    ['node', `${SANDBOX_TOOLS}/egress-probe.mjs`, gateway, proxyAddress],
                );
                const container = await createContainer(spec, names, proxyId);
                const waited = await Promise.race([
                    container.wait(),
                    new Promise((resolve) => setTimeout(() => resolve({ StatusCode: -1 }), 90_000).unref?.()),
                ]);
                const logs = await container.logs({
                    stdout: true,
                    stderr: false,
                    follow: false,
                });
                const output = Buffer.isBuffer(logs) ? demuxLogs(logs) : String(logs ?? '');
                const verdict = probeVerdict(waited?.StatusCode, output);
                selfTest = {
                    ok: verdict.ok,
                    mode: config.mode,
                    checkedAt: now(),
                    failures: verdict.failures,
                };
            } catch (error) {
                selfTest = {
                    ok: false,
                    mode: config.mode,
                    checkedAt: now(),
                    failures: [`the self-test could not run: ${String(error?.message ?? error).slice(0, 200)}`],
                };
            } finally {
                await removeSandbox(names, proxyId);
                await removeQuietly(() => docker.getVolume(names.volume).remove());
                selfTestRunning = undefined;
            }
            log(
                selfTest.ok
                    ? 'coding-sandbox: egress self-test passed'
                    : `coding-sandbox: egress self-test FAILED, no sandboxes will be created: ${selfTest.failures.join('; ')}`,
            );
            return selfTest;
        })();
        return selfTestRunning;
    }

    /**
     * Refuses at once (503, `self_test_not_ready`) until the egress
     * self-test has passed; a request never runs the canary itself. A run in
     * flight is waited for a few seconds (`selfTestWaitMs`), so a request
     * that comes as it finishes goes ahead; with none in flight and the last
     * result older than SELF_TEST_KICK_MS, one is started in the background
     * (the supervisor's own retries do the same on their schedule).
     */
    async function requireSelfTest() {
        if (selfTest.ok) return;
        if (
            !selfTestRunning &&
            config.enabled &&
            (!selfTest.checkedAt || now() - selfTest.checkedAt > SELF_TEST_KICK_MS)
        )
            void runSelfTest();
        if (selfTestRunning && selfTestWaitMs > 0) {
            let timer;
            await Promise.race([
                selfTestRunning,
                new Promise((resolve) => {
                    timer = setTimeout(resolve, selfTestWaitMs);
                    timer.unref?.();
                }),
            ]);
            clearTimeout(timer);
        }
        if (!selfTest.ok)
            throw new ApiError(
                503,
                'Coding sandboxes aren’t ready yet: the egress self-test hasn’t passed. Try again shortly.',
                { code: 'self_test_not_ready', failures: selfTest.failures },
            );
    }

    async function create(body) {
        const parsed = parseCreateRequest(body, config);
        if (!parsed.ok) throw new ApiError(400, parsed.reason);
        const request = parsed.value;
        await requireSelfTest();
        const names = sandboxNames(config.namespace, request.sessionId, request.volumeKey, request.profileKey);
        return locked(request.sessionId, async () => {
            const proxyId = await egressProxy();
            const existing = await inspectOwned(docker.getNetwork(names.network));
            if (existing) {
                if (existing.Labels?.[LABELS.volume] !== request.volumeKey)
                    throw new ApiError(409, 'This session already has a sandbox with another workspace.');
                if (existing.Labels?.[LABELS.profile] !== request.profileKey)
                    throw new ApiError(409, 'This session already has a sandbox with another profile.');
                if (await inspectOwned(docker.getContainer(names.container)))
                    throw new ApiError(409, 'This session’s sandbox is already started.');
                const proxyAddress = String(existing.Containers?.[proxyId]?.IPv4Address ?? '').split('/')[0];
                return {
                    status: 200,
                    body: {
                        sessionId: names.sessionId,
                        state: 'network-ready',
                        subnet: existing.IPAM?.Config?.[0]?.Subnet,
                        proxyAddress: `${proxyAddress}:${PROXY_PORT}`,
                    },
                };
            }
            // Counted and created under one lock across sessions: two creates
            // can't both see room for one more (CODING_SANDBOX_MAX).
            return locked(CREATES, async () => {
                if ((await inUse()) >= config.ceilings.sandboxes)
                    throw new ApiError(429, 'The supervisor’s sandbox ceiling (CODING_SANDBOX_MAX) is reached.');
                await ensureVolume(names);
                const { subnet, proxyAddress } = await createNetwork(names, request, proxyId);
                log(`coding-sandbox: network ready for ${names.sessionId}`);
                return {
                    status: 201,
                    body: {
                        sessionId: names.sessionId,
                        state: 'network-ready',
                        subnet,
                        proxyAddress: `${proxyAddress}:${PROXY_PORT}`,
                    },
                };
            });
        });
    }

    async function start(sessionId, body) {
        const parsed = parseStartRequest(body);
        if (!parsed.ok) throw new ApiError(400, parsed.reason);
        await requireSelfTest();
        return locked(sessionId, async () => {
            const network = await inspectOwned(docker.getNetwork(`${config.namespace}-code-${sessionId}`));
            if (!network) throw new ApiError(404, 'No sandbox network for this session; create it first.');
            const volumeKey = network.Labels?.[LABELS.volume];
            if (!VOLUME_KEY.test(volumeKey ?? '')) throw new ApiError(409, 'The sandbox network has no workspace key.');
            const profileKey = network.Labels?.[LABELS.profile];
            const names = sandboxNames(config.namespace, sessionId, volumeKey, profileKey);
            if (await inspectOwned(docker.getContainer(names.container)))
                throw new ApiError(409, 'This session’s sandbox is already started.');
            // The resources were clamped at create; clamp again in case the ceilings fell since.
            const again = parseCreateRequest(
                {
                    sessionId,
                    volumeKey,
                    cpus: Number(network.Labels?.[LABELS.cpus]),
                    memoryBytes: Number(network.Labels?.[LABELS.memory]),
                    pids: Number(network.Labels?.[LABELS.pids]),
                    ...(profileKey !== undefined ? { profileKey } : {}),
                },
                config,
            );
            if (!again.ok) throw new ApiError(409, `The sandbox network’s labels are not usable: ${again.reason}`);
            const proxyId = await egressProxy();
            const proxyAddress = String(network.Containers?.[proxyId]?.IPv4Address ?? '').split('/')[0];
            if (!proxyAddress) throw new ApiError(409, 'The coding egress proxy is not on this sandbox’s network.');
            const spec = containerSpec(config, names, again.value, {
                address: proxyAddress,
                ...parsed.value,
            });
            // The volume is (re)made with its labels before the container names
            // it: Docker would otherwise create it unlabeled, and the workspace
            // would answer 409 forever.
            await ensureVolume(names);
            await createContainer(spec, names, proxyId);
            log(`coding-sandbox: started ${names.sessionId}`);
            return { status: 200, body: { sessionId, state: 'running' } };
        });
    }

    async function remove(sessionId) {
        return locked(sessionId, async () => {
            const network = await inspectOwned(docker.getNetwork(`${config.namespace}-code-${sessionId}`));
            const container = await inspectOwned(docker.getContainer(`${config.namespace}-code-${sessionId}`));
            if (!network && !container) return { status: 200, body: { removed: false } };
            let proxyId;
            try {
                proxyId = await egressProxy();
            } catch {
                proxyId = Object.keys(network?.Containers ?? {}).find((id) => !container || id !== container.Id);
            }
            await removeSandbox(sandboxNames(config.namespace, sessionId, 'x'), proxyId);
            for (const [runId, run] of runs) if (run.sessionId === sessionId) runs.delete(runId);
            forgetHost(sessionId);
            log(`coding-sandbox: removed ${sessionId}`);
            return { status: 200, body: { removed: true } };
        });
    }

    async function list() {
        const networks = await ownedNetworks();
        const containers = (
            await docker.listContainers({
                all: true,
                filters: { label: [`${LABELS.owner}=true`] },
            })
        ).filter((container) => owned(container.Labels));
        const sandboxes = networks
            // A sign-in's network is no session's: the reaper never sees it.
            .filter((network) => network.Labels?.[LABELS.session] !== SELF_TEST && !network.Labels?.[LABELS.signIn])
            .map((network) => {
                const sessionId = network.Labels?.[LABELS.session];
                const container = containers.find((entry) => entry.Labels?.[LABELS.session] === sessionId);
                return {
                    sessionId,
                    state: container ? container.State : 'network-ready',
                    ...(container?.Created ? { startedAt: new Date(container.Created * 1000).toISOString() } : {}),
                };
            });
        // A container whose network is gone is listed too, so the leader's
        // reaper sees it (and its workspace volume is freed).
        const sessions = new Set(networks.map((network) => network.Labels?.[LABELS.session]));
        for (const container of containers) {
            const sessionId = container.Labels?.[LABELS.session];
            if (typeof sessionId !== 'string' || sessionId === SELF_TEST || sessions.has(sessionId)) continue;
            sessions.add(sessionId);
            sandboxes.push({
                sessionId,
                state: container.State,
                networkMissing: true,
                ...(container.Created ? { startedAt: new Date(container.Created * 1000).toISOString() } : {}),
            });
        }
        return { status: 200, body: { sandboxes } };
    }

    async function removeWorkspace(volumeKey) {
        if (!VOLUME_KEY.test(volumeKey))
            throw new ApiError(400, 'The workspace key must be 64 lowercase hex characters.');
        const names = sandboxNames(config.namespace, 'x', volumeKey);
        // Under the creates' lock, so no network for it appears meanwhile.
        return locked(CREATES, async () => {
            const containers = (
                await docker.listContainers({
                    all: true,
                    filters: { label: [`${LABELS.volume}=${volumeKey}`] },
                })
            ).filter((container) => owned(container.Labels));
            // A network-ready sandbox mounts it at start: refused too.
            const networks = (await ownedNetworks()).filter((network) => network.Labels?.[LABELS.volume] === volumeKey);
            if (containers.length || networks.length)
                throw new ApiError(409, 'A sandbox still uses this workspace; stop it first.');
            const volume = await inspectOwned(docker.getVolume(names.volume));
            if (!volume) return { status: 200, body: { removed: false } };
            await docker.getVolume(names.volume).remove();
            return { status: 200, body: { removed: true } };
        });
    }

    const view = (run) => ({
        runId: run.runId,
        kind: run.kind,
        state: run.state,
        ...(run.exitCode !== undefined ? { exitCode: run.exitCode } : {}),
        stdout: run.stdout.text(),
        stderr: run.stderr.text(),
        truncated: { stdout: run.stdout.truncated, stderr: run.stderr.truncated },
        startedAt: new Date(run.startedAt).toISOString(),
        ...(run.endedAt ? { endedAt: new Date(run.endedAt).toISOString() } : {}),
    });

    const waitFor = async (run, seconds) => {
        if (!seconds || run.state !== 'running') return;
        await Promise.race([run.done, new Promise((resolve) => setTimeout(resolve, seconds * 1000).unref?.())]);
    };

    const waitSeconds = (raw) => {
        if (raw === undefined || raw === null || raw === '') return 0;
        const value = Number(raw);
        if (!Number.isFinite(value) || value < 0) throw new ApiError(400, 'wait must be a number of seconds.');
        return Math.min(value, 60);
    };

    function prune() {
        const cutoff = now() - 3600_000;
        for (const [runId, run] of runs) if (run.endedAt && run.endedAt < cutoff) runs.delete(runId);
        if (runs.size < 512) return true;
        for (const [runId, run] of runs)
            if (run.endedAt) {
                runs.delete(runId);
                return true;
            }
        return false;
    }

    async function exec(sessionId, body) {
        const unknown = onlyFields(body, ['runId', 'kind', 'params', 'wait']);
        if (unknown) throw new ApiError(400, unknown);
        if (typeof body.runId !== 'string' || !RUN_ID.test(body.runId))
            throw new ApiError(400, 'runId must be 1–64 letters, digits, "-" or "_".');
        const wait = waitSeconds(body.wait);
        const existing = runs.get(body.runId);
        if (existing) {
            // A retried request re-attaches instead of running twice.
            if (existing.sessionId !== sessionId || existing.kind !== body.kind)
                throw new ApiError(409, 'This run id is taken.');
            await waitFor(existing, wait);
            return { status: 200, body: view(existing) };
        }
        let plan = execPlan(body.kind, body.params, config);
        if (!plan.ok) throw new ApiError(400, plan.reason);
        const container = docker.getContainer(`${config.namespace}-code-${sessionId}`);
        const info = await inspectOwned(container);
        if (!info) throw new ApiError(404, 'No sandbox for this session.');
        // A subscription sandbox (its container carries a profile key) runs
        // only Claude Code on its user's own sign-in.
        if (info.Config?.Labels?.[LABELS.profile]) {
            plan = execPlan(body.kind, body.params, config, true);
            if (!plan.ok) throw new ApiError(400, plan.reason);
        }
        if (info.State?.Running !== true) throw new ApiError(409, 'The sandbox is not running.');
        const active = [...runs.values()].filter((run) => run.sessionId === sessionId && run.state === 'running');
        if (active.length >= 4) throw new ApiError(429, 'Too many execs are running in this sandbox.');
        if (['setup', 'prompt'].includes(body.kind) && active.some((run) => ['setup', 'prompt'].includes(run.kind)))
            throw new ApiError(409, 'A setup or prompt is already running in this sandbox.');
        if (!prune()) throw new ApiError(503, 'Too many execs are being kept; collect finished ones first.');
        const { argv, env, stdin, cap, workdir } = plan.value;
        const run = {
            runId: body.runId,
            sessionId,
            kind: body.kind,
            state: 'running',
            stdout: new Tail(cap),
            stderr: new Tail(64 * 1024),
            startedAt: now(),
        };
        let finish;
        run.done = new Promise((resolve) => (finish = resolve));
        runs.set(run.runId, run);
        let handle;
        let stream;
        try {
            handle = await container.exec({
                Cmd: stdin === undefined ? argv : withStdinOfLength(argv, Buffer.byteLength(stdin)),
                Env: env,
                User: SANDBOX_USER,
                WorkingDir: workdir ?? WORK_DIR,
                AttachStdin: stdin !== undefined,
                AttachStdout: true,
                AttachStderr: true,
                Tty: false,
                Privileged: false,
            });
            stream = await startExec(handle, stdin !== undefined);
        } catch (error) {
            // Never left "running": the run ends as failed, and the caller learns why.
            run.state = 'failed';
            run.endedAt = now();
            finish();
            throw error;
        }
        docker.modem.demuxStream(stream, run.stdout, run.stderr);
        stream.resume?.();
        let settled = false;
        const settle = async () => {
            if (settled) return;
            settled = true;
            try {
                const result = await endedExec(handle);
                run.exitCode = result?.ExitCode ?? undefined;
            } catch {
                run.exitCode = undefined;
            }
            run.state = run.exitCode === 124 ? 'timed-out' : run.exitCode === undefined ? 'failed' : 'exited';
            run.endedAt = now();
            finish();
        };
        stream.on('end', settle);
        stream.on('close', settle);
        stream.on('error', settle);
        // Never ended: the command's stdin ends after exactly these bytes
        // (withStdinOfLength), and the stream when the command exits.
        if (stdin !== undefined) stream.write(stdin);
        await waitFor(run, wait);
        return { status: run.state === 'running' ? 202 : 200, body: view(run) };
    }

    // -----------------------------------------------------------------------
    // Session hosts (CB-326 step 3): a long-lived process in the sandbox that
    // reads JSON-RPC commands from stdin and writes ndjson events to stdout.
    // One host per session, one stream per host.

    const HOST_KINDS = ['codex', 'claude-code', 'gemini-cli', 'grok', 'opencode'];
    const HOST_COMMAND_OPS = [
        'turn_start',
        'turn_steer',
        'turn_interrupt',
        'thread_resume',
        'thread_snapshot',
        'thread_rollback',
        'thread_fork',
        'respond_runtime',
        'close',
    ];

    // CB-326 step 7: the real session-host entry, baked into the socio-coding
    // image at /usr/local/lib/socio/session-host.js. Runs under tsx because
    // the vendored @t3tools/* and effect-codex-app-server packages ship
    // TypeScript source (their exports point at .ts files). The loader is
    // referenced by its absolute path — `--import tsx` (bare) resolves from
    // the process cwd (/work), which has no node_modules, so it fails with
    // ERR_MODULE_NOT_FOUND; the absolute path resolves regardless of cwd.
    // The entry parses process.argv.slice(2) as [sessionId, kind, model];
    // startHost appends sessionId, kind, and (optionally) model below.
    const HOST_ENTRY = [
        'node',
        '--import',
        '/usr/local/lib/socio/node_modules/tsx/dist/loader.mjs',
        '/usr/local/lib/socio/session-host.js',
    ];

    /**
     * Starts a session host process in the sandbox. Idempotent if already
     * running. Returns { sessionId, state: "running" }.
     */
    async function startHost(sessionId, body) {
        const unknown = onlyFields(body, ['kind', 'model']);
        if (unknown) throw new ApiError(400, unknown);
        const kind = body.kind ?? 'codex';
        if (!HOST_KINDS.includes(kind)) throw new ApiError(400, `kind must be one of ${HOST_KINDS.join(', ')}.`);
        if (body.model !== undefined && !MODEL.test(body.model))
            throw new ApiError(400, 'model must be a gateway model name.');
        return locked(sessionId, async () => {
            const existing = hosts.get(sessionId);
            if (existing && existing.state === 'running') {
                if (existing.kind !== kind)
                    throw new ApiError(409, 'A host of another kind is already running for this session.');
                return {
                    status: 200,
                    body: { sessionId, hostPid: existing.hostPid, state: 'running' },
                };
            }
            const container = docker.getContainer(`${config.namespace}-code-${sessionId}`);
            const info = await inspectOwned(container);
            if (!info) throw new ApiError(404, 'No sandbox for this session.');
            if (info.State?.Running !== true) throw new ApiError(409, 'The sandbox is not running.');
            // The session host speaks to the gateway's model routes, which a
            // subscription sandbox's credential can't reach: not offered there yet.
            if (info.Config?.Labels?.[LABELS.profile])
                throw new ApiError(409, 'Session hosts are not available in subscription sandboxes yet.');
            // The entry's contract: node --import <tsx-loader> session-host.js <sessionId> <kind> [model].
            // sessionId is required (the entry fails closed without it); kind and
            // model come from the request body (model optional).
            const argv = [...HOST_ENTRY, sessionId, kind, ...(body.model ? [body.model] : [])];
            let handle;
            let stream;
            try {
                handle = await container.exec({
                    Cmd: argv,
                    Env: [],
                    User: SANDBOX_USER,
                    WorkingDir: WORK_DIR,
                    AttachStdin: true,
                    AttachStdout: true,
                    AttachStderr: true,
                    Tty: false,
                    Privileged: false,
                });
                stream = await startExec(handle, true);
            } catch (error) {
                if (error instanceof ApiError) throw error;
                throw new ApiError(
                    503,
                    `Could not start the session host: ${String(error?.message ?? error).slice(0, 200)}`,
                );
            }
            // Demux stdout/stderr separately: stdout carries ndjson events,
            // stderr carries diagnostic logs we keep but don't stream.
            const stdout = new Tail(8 * 1024 * 1024);
            const stderr = new Tail(64 * 1024);
            docker.modem.demuxStream(stream, stdout, stderr);
            stream.resume?.();
            let hostPid;
            try {
                const result = await handle.inspect();
                hostPid = result?.Pid;
            } catch {
                hostPid = undefined;
            }
            const host = {
                sessionId,
                kind,
                model: body.model,
                state: 'running',
                handle,
                stream,
                stdin: stream,
                stdout,
                stderr,
                hostPid,
                startedAt: now(),
                endedAt: undefined,
                streamOpen: false,
                streamController: undefined,
                heartbeat: undefined,
                pendingAcks: [],
            };
            let settled = false;
            const settle = async () => {
                if (settled) return;
                settled = true;
                host.state = 'ended';
                host.endedAt = now();
                if (host.heartbeat) {
                    clearInterval(host.heartbeat);
                    host.heartbeat = undefined;
                }
                if (host.streamController) {
                    try {
                        host.streamController.close();
                    } catch {
                        /* already closed */
                    }
                }
            };
            host.settle = settle;
            stream.on('end', settle);
            stream.on('close', settle);
            stream.on('error', settle);
            hosts.set(sessionId, host);
            log(`coding-sandbox: host started for ${sessionId} (${kind})`);
            return { status: 200, body: { sessionId, hostPid, state: 'running' } };
        });
    }

    /**
     * Returns a ReadableStream of ndjson events from the host's stdout. The
     * caller (mountCodingSandboxes) builds a Hono Response from this. Only
     * one stream per session (second GET returns 409).
     */
    async function hostStream(sessionId) {
        const host = hosts.get(sessionId);
        if (!host) throw new ApiError(404, 'No host for this session; start one first.');
        if (host.streamOpen) throw new ApiError(409, 'A stream is already open for this session.');
        host.streamOpen = true;
        // The host may have already ended; the stream closes immediately.
        if (host.state !== 'running') {
            host.streamOpen = false;
            throw new ApiError(409, 'The host is not running.');
        }
        const controller = new ReadableStream({
            start(controller) {
                host.streamController = controller;
                // Replay whatever stdout already captured (line-buffered).
                const text = host.stdout.text();
                if (text) controller.enqueue(Buffer.from(text));
                // Hook the Tail so new bytes flow straight into the stream.
                host.stdout.write = (chunk) => {
                    const buffer = host.stdout.clean(chunk);
                    // Nothing left after redaction: nothing to keep or send.
                    if (buffer.length === 0) return true;
                    host.stdout.chunks.push(buffer);
                    host.stdout.size += buffer.length;
                    try {
                        controller.enqueue(buffer);
                    } catch {
                        /* controller closed */
                    }
                    return true;
                };
                // Heartbeat: every 30 seconds write one ndjson line so the
                // client knows the connection is alive (the host's own
                // heartbeat is separate; this covers the transport).
                host.heartbeat = setInterval(() => {
                    try {
                        controller.enqueue(Buffer.from(`${JSON.stringify({ type: 'heartbeat', ts: now() })}\n`));
                    } catch {
                        /* controller closed */
                    }
                }, 30_000);
                if (host.heartbeat.unref) host.heartbeat.unref();
            },
            cancel() {
                host.streamOpen = false;
                if (host.heartbeat) {
                    clearInterval(host.heartbeat);
                    host.heartbeat = undefined;
                }
            },
        });
        // When the controller closes, drop the write hook so the Tail
        // keeps working for a later stream (none yet, but harmless).
        // Track cleanup via the stream's own settle.
        return controller;
    }

    /**
     * Writes a JSON-RPC command to the host's stdin and reads one ack line
     * from stdout. Returns the ack object.
     */
    async function hostCommand(sessionId, body) {
        const unknown = onlyFields(body, ['op', 'payload']);
        if (unknown) throw new ApiError(400, unknown);
        const op = body.op;
        if (!HOST_COMMAND_OPS.includes(op))
            throw new ApiError(400, `op must be one of ${HOST_COMMAND_OPS.join(', ')}.`);
        if (body.payload !== undefined && (typeof body.payload !== 'object' || body.payload === null))
            throw new ApiError(400, 'payload must be an object.');
        return locked(sessionId, async () => {
            const host = hosts.get(sessionId);
            if (!host) throw new ApiError(404, 'No host for this session; start one first.');
            if (host.state !== 'running') throw new ApiError(409, 'The host is not running.');
            const command = JSON.stringify({ op, ...(body.payload ?? {}) }) + '\n';
            // Collect the ack: a line written to stdout after the command.
            const before = host.stdout.size;
            try {
                host.stdin.write(command);
            } catch (error) {
                throw new ApiError(
                    503,
                    `Could not write to the host: ${String(error?.message ?? error).slice(0, 200)}`,
                );
            }
            // Wait briefly for an ack line to appear after `before`.
            const ack = await new Promise((resolve, reject) => {
                const deadline = setTimeout(() => {
                    clearInterval(poller);
                    reject(new ApiError(504, 'The host did not acknowledge the command in time.'));
                }, 10_000);
                const poller = setInterval(() => {
                    const text = host.stdout.text();
                    if (host.stdout.size > before) {
                        const newPart = text.slice(Math.max(0, text.length - (host.stdout.size - before)));
                        const lines = newPart.split('\n').filter(Boolean);
                        if (lines.length) {
                            clearTimeout(deadline);
                            clearInterval(poller);
                            try {
                                resolve(JSON.parse(lines[lines.length - 1]));
                            } catch {
                                resolve({ ack: lines[lines.length - 1] });
                            }
                        }
                    }
                    if (host.state !== 'running') {
                        clearTimeout(deadline);
                        clearInterval(poller);
                        reject(new ApiError(409, 'The host ended before acknowledging.'));
                    }
                }, 50);
                if (poller.unref) poller.unref();
            });
            if (op === 'close') {
                // The host exits on close; let settle mark it ended.
                try {
                    host.stdin.end();
                } catch {
                    /* already closed */
                }
            }
            return { status: 200, body: { ack } };
        });
    }

    /** Stops and forgets a session's host (called from remove). */
    function forgetHost(sessionId) {
        const host = hosts.get(sessionId);
        if (!host) return;
        if (host.heartbeat) clearInterval(host.heartbeat);
        if (host.streamController) {
            try {
                host.streamController.close();
            } catch {
                /* already closed */
            }
        }
        try {
            host.stream.destroy();
        } catch {
            /* already gone */
        }
        host.state = 'ended';
        host.endedAt = now();
        hosts.delete(sessionId);
    }

    // -----------------------------------------------------------------------
    // Web sign-in (docs/CODING-CLAUDE-ACCOUNTS.md). Each sign-in is held in
    // this process: its container, its network and the attached login
    // process, whose stdin stays open until the person's code is written to
    // it. A restart loses them; the sweep removes what they leave.

    const signIns = new Map();
    /**
     * The warm standby (CODING_SIGN_IN_STANDBY): one sign-in sandbox made
     * and started before anyone asks, with no profile and no proxy
     * credential, so a sign-in only claims it and launches the login. Its
     * id, while it is being made, and the making itself.
     */
    let standby;
    let standbyMaking;
    let standbyMakingId;
    /** Sandboxes a claim has taken and not yet recorded a sign-in for. */
    const handoffs = new Set();
    /** Whether this process holds a sign-in sandbox: the standby, one being made or handed off, or a live sign-in's. */
    const signInHeld = (id) =>
        id === standby?.id ||
        id === standbyMakingId ||
        handoffs.has(id) ||
        [...signIns.values()].some((record) => record.labelId === id && !signInFinal(record.state));
    /** Status reads holding a place under the ceiling, and the read in flight per profile key. */
    let statusReserved = 0;
    const statusReads = new Map();
    /** Status reads past their volume check, per profile key, until their container is gone. */
    const statusPending = new Map();

    /**
     * What counts against CODING_SANDBOX_MAX: every sandbox's and sign-in's
     * network (the standby's too) but the self-test's, and every status read
     * in flight (they have no network). Read under the creates' lock.
     */
    async function inUse() {
        const networks = (await ownedNetworks()).filter((network) => network.Labels?.[LABELS.session] !== SELF_TEST);
        return networks.length + statusReserved;
    }
    const signInFinal = (state) => ['signed-in', 'failed', 'expired'].includes(state);
    const signInView = (record) => ({
        signInId: record.signInId,
        state: ['preparing', 'network-ready'].includes(record.state) ? 'starting' : record.state,
        ...(record.url && !signInFinal(record.state) ? { url: record.url } : {}),
        ...(record.error ? { error: record.error } : {}),
        ...(record.account ? { account: record.account } : {}),
        expiresAt: new Date(record.expiresAt).toISOString(),
    });

    function pruneSignIns() {
        for (const [id, record] of signIns)
            if (record.endedAt && now() - record.endedAt > SIGN_IN_KEEP_MS) signIns.delete(id);
    }

    /** Records a sign-in's outcome; the first one stays. */
    function markSignInEnded(record, state, error, account) {
        if (!signInFinal(record.state)) {
            record.state = state;
            if (error) record.error = error;
            if (account) record.account = account;
            record.endedAt = now();
        }
        clearTimeout(record.timer);
    }

    /** Removes a sign-in's sandbox and network, and drops its attach: whatever is there now. */
    async function cleanSignIn(record) {
        try {
            record.stream?.destroy?.();
        } catch {
            /* already gone */
        }
        let proxyId;
        try {
            proxyId = await egressProxy();
        } catch {
            proxyId = undefined;
        }
        await record.saver?.catch(() => undefined);
        await removeSignInSandbox(record.names, proxyId);
        if (!record.endLogged) {
            record.endLogged = true;
            log(`coding-sandbox: sign-in ${record.signInId} ended (${record.state})`);
        }
    }

    /**
     * Ends a sign-in with its outcome and removes its sandbox. Under the
     * sign-in's own lock, as `/start` is: a cancel, a replacement or the
     * expiry during a start cleans up once the start's steps have settled,
     * and every call cleans again, so a second DELETE removes anything that
     * turned up late.
     */
    async function endSignIn(record, state, error, account) {
        markSignInEnded(record, state, error, account);
        return locked(`sign-in ${record.signInId}`, () => cleanSignIn(record));
    }

    /**
     * One log line per phase of a sign-in, with the phase's and the running
     * elapsed milliseconds: `coding-sandbox: sign-in <id> <phase> +<ms> ms (<total> ms)`.
     */
    function phaseClock(signInId, from = now()) {
        let last = from;
        const clock = (phase) => {
            const at = now();
            log(`coding-sandbox: sign-in ${signInId} ${phase} +${at - last} ms (${at - from} ms)`);
            last = at;
        };
        clock.from = from;
        return clock;
    }

    /** A sign-in sandbox's container, saver, network and config volume: whatever is there now. */
    async function removeSignInSandbox(names, proxyId) {
        await removeQuietly(() => docker.getContainer(names.saver).remove({ force: true, v: false }));
        await removeSandbox(names, proxyId);
        await removeQuietly(() => docker.getVolume(names.configVolume).remove());
    }

    /**
     * A sign-in sandbox's place: its config volume and network, made under
     * the creates' lock (the network is its place under the ceiling).
     */
    async function reserveSignInSandbox(id, proxyId, clock) {
        const names = signInNames(config.namespace, id);
        try {
            await docker.createVolume({
                Name: names.configVolume,
                Driver: 'local',
                Labels: { ...ownLabels(config), [LABELS.signIn]: id },
            });
            const volume = await inspectOwned(docker.getVolume(names.configVolume));
            if (!volume || volume.Labels?.[LABELS.signIn] !== id)
                throw new ApiError(409, 'The sign-in config volume name is held by something else.');
            clock('config volume made');
            const { subnet, proxyAddress } = await createNetwork(names, SIGN_IN_RESOURCES, proxyId, clock);
            return { id, names, subnet, proxyAddress };
        } catch (error) {
            await removeSignInSandbox(names, proxyId);
            throw error;
        }
    }

    /** A reserved sign-in sandbox's container, made and started with the placeholder credential. */
    async function startSignInSandbox(sandbox, proxyId, clock) {
        const spec = signInContainerSpec(config, sandbox.names, { address: sandbox.proxyAddress, ...STANDBY_PROXY });
        return createContainer(spec, sandbox.names, proxyId, { clock });
    }

    /**
     * Makes the standby when there is none, sign-ins are on, the standby is
     * on, the self-test has passed and the ceiling has room; one at a time.
     * Its outcome (the standby or undefined), never an error.
     */
    function fillStandby() {
        if (standby || standbyMaking) return standbyMaking ?? Promise.resolve(standby);
        if (!config.enabled || !config.subscription?.enabled || !config.subscription.standby || !selfTest.ok)
            return Promise.resolve(undefined);
        const id = standbyId();
        const clock = phaseClock(id);
        standbyMakingId = id;
        standbyMaking = (async () => {
            let proxyId;
            let reserved;
            try {
                reserved = await locked(CREATES, async () => {
                    proxyId = await egressProxy();
                    if ((await inUse()) >= config.ceilings.sandboxes) return undefined;
                    return reserveSignInSandbox(id, proxyId, clock);
                });
                if (!reserved) return undefined;
                await startSignInSandbox(reserved, proxyId, clock);
                standby = reserved;
                clock('standby ready');
                return standby;
            } catch (error) {
                log(
                    `coding-sandbox: the sign-in standby was not made (${String(error?.message ?? error).slice(0, 200)})`,
                );
                if (reserved) await removeSignInSandbox(reserved.names, proxyId);
                return undefined;
            } finally {
                standbyMaking = undefined;
                standbyMakingId = undefined;
            }
        })();
        return standbyMaking;
    }

    /** Takes the standby if its container still runs; a dead one is removed. Under the creates' lock. */
    /**
     * Takes the standby if its container still runs; a dead one is removed.
     * Under the creates' lock. A taken one stays held (`handoffs`) until the
     * caller has recorded its sign-in and calls `handedOff`.
     */
    async function claimStandby(proxyId) {
        const taken = standby;
        if (!taken) return undefined;
        standby = undefined;
        handoffs.add(taken.id);
        let info;
        try {
            info = await docker.getContainer(taken.names.container).inspect();
        } catch {
            info = undefined;
        }
        if (info?.State?.Running === true && info?.Config?.Labels?.[LABELS.signIn] === taken.id) return taken;
        log(`coding-sandbox: sign-in ${taken.id} was not running; removed`);
        try {
            await removeSignInSandbox(taken.names, proxyId);
        } finally {
            handoffs.delete(taken.id);
        }
        return undefined;
    }

    /**
     * `POST /sign-ins`: claims the standby (or makes a sign-in sandbox now
     * when there is none), then mounts nothing yet: the person's profile
     * volume is made here but reaches only the saver, after the URL.
     */
    async function createSignIn(body) {
        const parsed = parseSignInRequest(body, config);
        if (!parsed.ok) throw new ApiError(400, parsed.reason);
        const { signInId, profileKey } = parsed.value;
        const clock = phaseClock(signInId);
        await requireSelfTest();
        clock('self-test checked');
        // A standby on its way is waited for, not made twice.
        if (standbyMaking) {
            await standbyMaking;
            clock('standby waited for');
        }
        let proxyId;
        let sandbox;
        // Checked and recorded under one lock: two creates for one profile
        // can't both pass (one sign-in per profile at a time).
        const record = await locked(CREATES, async () => {
            pruneSignIns();
            if (signIns.has(signInId)) throw new ApiError(409, 'This sign-in id is taken.');
            if ([...signIns.values()].some((entry) => entry.profileKey === profileKey && !signInFinal(entry.state)))
                throw new ApiError(409, 'A sign-in for this profile is already running.');
            proxyId = await egressProxy();
            sandbox = await claimStandby(proxyId);
            if (sandbox) clock(`standby ${sandbox.id} claimed`);
            else if ((await inUse()) >= config.ceilings.sandboxes)
                throw new ApiError(429, 'The supervisor’s sandbox ceiling (CODING_SANDBOX_MAX) is reached.');
            // Nothing awaited from here to recording the sign-in: the claimed sandbox is never unheld.
            const id = sandbox?.id ?? standbyId();
            const entry = {
                clock,
                signInId,
                profileKey,
                labelId: id,
                names: signInNames(config.namespace, id, profileKey),
                state: 'preparing',
                createdAt: now(),
                expiresAt: now() + signInMs,
            };
            signIns.set(signInId, entry);
            // Held by its sign-in now.
            if (sandbox) handoffs.delete(sandbox.id);
            try {
                await ensureProfileVolume(entry.names);
                clock('profile volume ready');
                if (!sandbox) sandbox = { ...(await reserveSignInSandbox(id, proxyId, clock)), fresh: true };
            } catch (error) {
                markSignInEnded(entry, 'failed', {
                    reason: 'unavailable',
                    message: 'The sign-in sandbox did not start.',
                });
                if (sandbox) await removeSignInSandbox(entry.names, proxyId);
                throw error;
            }
            entry.subnet = sandbox.subnet;
            entry.proxyAddress = sandbox.proxyAddress;
            entry.timer = setTimeout(() => {
                if (!signInFinal(entry.state))
                    void endSignIn(entry, 'expired', { reason: 'expired', message: 'The sign-in took too long.' });
            }, signInMs);
            entry.timer.unref?.();
            return entry;
        });
        void fillStandby();
        return locked(`sign-in ${signInId}`, async () => {
            try {
                if (signInFinal(record.state)) throw new ApiError(409, 'This sign-in was canceled.');
                if (sandbox.fresh) await startSignInSandbox(sandbox, proxyId, clock);
                if (signInFinal(record.state)) throw new ApiError(409, 'This sign-in was canceled.');
            } catch (error) {
                markSignInEnded(record, 'failed', {
                    reason: 'unavailable',
                    message: 'The sign-in sandbox did not start.',
                });
                await cleanSignIn(record);
                throw error;
            }
            record.state = 'network-ready';
            clock('ready');
            return {
                status: 201,
                body: {
                    signInId,
                    state: 'network-ready',
                    subnet: record.subnet,
                    proxyAddress: `${record.proxyAddress}:${PROXY_PORT}`,
                },
            };
        });
    }

    /**
     * The saver: made and started once the URL is shown (the person is in
     * their browser then), so saving the sign-in is one exec. Its outcome is
     * awaited only by the save and the cleanup.
     */
    function startSaver(record) {
        const saving = createContainer(
            signInSaverSpec(config, record.names),
            { container: record.names.saver },
            undefined,
        );
        saving.catch(() => undefined);
        return saving;
    }

    /** Copies the signed-in config into the person's profile volume: true when it did. */
    async function saveSignIn(record) {
        const saver = await (record.saver ??= startSaver(record));
        const handle = await saver.exec({
            Cmd: SIGN_IN_SAVE_ARGV,
            Env: [],
            User: SANDBOX_USER,
            WorkingDir: '/tmp',
            AttachStdin: false,
            AttachStdout: true,
            AttachStderr: true,
            Tty: false,
            Privileged: false,
        });
        const stream = await startExec(handle, false);
        docker.modem.demuxStream(stream, new Tail(4096), new Tail(4096));
        await new Promise((resolve) => {
            const timer = setTimeout(resolve, 60_000);
            timer.unref?.();
            for (const event of ['end', 'close', 'error'])
                stream.on(event, () => {
                    clearTimeout(timer);
                    resolve();
                });
            stream.resume?.();
        });
        return (await endedExec(handle))?.ExitCode === 0;
    }

    /** The profile volume, made here and labeled with its key; never another's. */
    async function ensureProfileVolume(names) {
        try {
            await docker.createVolume({
                Name: names.profileVolume,
                Labels: { ...ownLabels(config), [LABELS.profile]: names.profileKey },
            });
        } catch (error) {
            if (statusOf(error) !== 409) throw error;
        }
        const volume = await docker.getVolume(names.profileVolume).inspect();
        if (!owned(volume?.Labels) || volume.Labels?.[LABELS.profile] !== names.profileKey)
            throw new ApiError(409, 'The profile volume name is held by something else.');
    }

    /** Watches the login's output: its URL, a rejected code. */
    function watchSignIn(record) {
        const text = () => `${record.stdout.text()}\n${record.stderr.text()}`;
        for (const tail of [record.stdout, record.stderr]) {
            const write = tail.write.bind(tail);
            tail.write = (chunk) => {
                const result = write(chunk);
                if (record.state === 'starting' && !record.url) {
                    const url = signInUrlOf(text());
                    if (url) {
                        record.url = url;
                        record.state = 'awaiting-code';
                        record.clock?.('url shown');
                        record.saver ??= startSaver(record);
                    }
                }
                if (record.state === 'verifying') {
                    // Claude Code re-prompts on a code it can't read instead of
                    // exiting: that ends the attempt too.
                    const after = text().slice(record.outputAtCode ?? 0);
                    if (/Invalid code/i.test(after))
                        void endSignIn(record, 'failed', {
                            reason: 'code-rejected',
                            message: 'Claude didn’t accept that code.',
                        });
                }
                return result;
            };
        }
    }

    /** When the login process exits: its outcome, read with `claude auth status`. */
    async function signInExited(record, handle, container) {
        if (signInFinal(record.state)) return;
        let exitCode;
        try {
            exitCode = (await endedExec(handle))?.ExitCode;
        } catch {
            exitCode = undefined;
        }
        if (signInFinal(record.state)) return;
        if (exitCode !== 0) {
            const rejected = record.state === 'verifying';
            return endSignIn(record, 'failed', {
                reason: rejected ? 'code-rejected' : 'exited',
                message: rejected ? 'Claude didn’t accept that code.' : 'The sign-in ended before a code was given.',
            });
        }
        let status;
        try {
            const read = await container.exec({
                Cmd: AUTH_STATUS_ARGV,
                Env: [],
                User: SANDBOX_USER,
                WorkingDir: '/tmp',
                AttachStdin: false,
                AttachStdout: true,
                AttachStderr: true,
                Tty: false,
                Privileged: false,
            });
            const stream = await startExec(read, false);
            const out = new Tail(64 * 1024);
            const err = new Tail(16 * 1024);
            docker.modem.demuxStream(stream, out, err);
            await new Promise((resolve) => {
                const timer = setTimeout(resolve, 60_000);
                timer.unref?.();
                for (const event of ['end', 'close', 'error'])
                    stream.on(event, () => {
                        clearTimeout(timer);
                        resolve();
                    });
                stream.resume?.();
            });
            status = authStatusOf(out.text());
        } catch {
            status = undefined;
        }
        if (status?.loggedIn) {
            const { loggedIn: _signedIn, ...account } = status;
            if (signInFinal(record.state)) return;
            const saved = await saveSignIn(record).catch(() => false);
            if (!saved)
                return endSignIn(record, 'failed', {
                    reason: 'not-saved',
                    message: 'The sign-in finished, but it couldn’t be saved.',
                });
            record.clock?.('saved');
            return endSignIn(record, 'signed-in', undefined, account);
        }
        return endSignIn(record, 'failed', {
            reason: 'not-signed-in',
            message: 'The sign-in ended, but Claude Code doesn’t report an account.',
        });
    }

    async function startSignIn(signInId, body) {
        const record = signIns.get(signInId);
        if (!record) throw new ApiError(404, 'No such sign-in.');
        const parsed = parseSignInStart(body, signInId);
        if (!parsed.ok) throw new ApiError(400, parsed.reason);
        await requireSelfTest();
        return locked(`sign-in ${signInId}`, async () => {
            if (record.state !== 'network-ready') throw new ApiError(409, 'This sign-in is already started.');
            record.state = 'starting';
            // Ended (canceled, replaced, expired) while a step was awaited: stop here.
            const stillWanted = () => {
                if (signInFinal(record.state)) throw new ApiError(409, 'This sign-in was canceled.');
            };
            try {
                const proxyId = await egressProxy();
                stillWanted();
                const network = await inspectOwned(docker.getNetwork(record.names.network));
                const proxyAddress = String(network?.Containers?.[proxyId]?.IPv4Address ?? '').split('/')[0];
                if (!network || network.Labels?.[LABELS.signIn] !== record.labelId || !proxyAddress)
                    throw new ApiError(409, 'The sign-in network is not ready.');
                const container = docker.getContainer(record.names.container);
                const info = await container.inspect();
                stillWanted();
                if (info?.Config?.Labels?.[LABELS.signIn] !== record.labelId || info?.State?.Running !== true)
                    throw new ApiError(500, 'The sign-in sandbox is not running.');
                record.clock('sandbox checked');
                // The sign-in's own proxy credential, for the login process only.
                const handle = await container.exec({
                    Cmd: SIGN_IN_ARGV,
                    Env: signInExecEnvironment({ address: proxyAddress, ...parsed.value }),
                    User: SANDBOX_USER,
                    WorkingDir: '/tmp',
                    AttachStdin: true,
                    AttachStdout: true,
                    AttachStderr: true,
                    Tty: false,
                    Privileged: false,
                });
                // Held open: the code is written to it later, and the stream
                // is never ended (Bun can't half-close; see withStdinOfLength).
                const stream = await startExec(handle, true);
                record.stream = stream;
                stillWanted();
                record.stdout = new Tail(64 * 1024);
                record.stderr = new Tail(64 * 1024);
                watchSignIn(record);
                docker.modem.demuxStream(stream, record.stdout, record.stderr);
                let settled = false;
                const settle = () => {
                    if (settled) return;
                    settled = true;
                    void signInExited(record, handle, container).catch(() =>
                        endSignIn(record, 'failed', { reason: 'exited', message: 'The sign-in failed.' }),
                    );
                };
                stream.on('end', settle);
                stream.on('close', settle);
                stream.on('error', settle);
                stream.resume?.();
                record.clock('login launched');
                return { status: 200, body: signInView(record) };
            } catch (error) {
                // Already holding the sign-in's lock: end it and clean here.
                markSignInEnded(record, 'failed', {
                    reason: 'unavailable',
                    message: 'The sign-in sandbox did not start.',
                });
                await cleanSignIn(record);
                throw error;
            }
        });
    }

    async function signInCode(signInId, body) {
        const record = signIns.get(signInId);
        if (!record) throw new ApiError(404, 'No such sign-in.');
        const unknown = onlyFields(body, ['code']);
        if (unknown) throw new ApiError(400, unknown);
        const code = typeof body.code === 'string' ? body.code.trim() : '';
        if (!SIGN_IN_CODE.test(code)) throw new ApiError(400, 'Paste the code exactly as Claude shows it.');
        if (record.state !== 'awaiting-code' || record.codeSent)
            throw new ApiError(409, 'This sign-in is not waiting for a code.');
        record.codeSent = true;
        record.outputAtCode = `${record.stdout.text()}\n${record.stderr.text()}`.length;
        record.state = 'verifying';
        record.clock?.('code submitted');
        try {
            record.stream.write(`${code}\n`);
        } catch {
            await endSignIn(record, 'failed', { reason: 'exited', message: 'The sign-in ended before the code.' });
        }
        return { status: 202, body: signInView(record) };
    }

    async function removeSignIn(signInId) {
        const record = signIns.get(signInId);
        if (!record) return { status: 200, body: { removed: false } };
        await endSignIn(record, 'failed', { reason: 'canceled', message: 'The sign-in was canceled.' });
        return { status: 200, body: { removed: true } };
    }

    /**
     * Removes sign-in sandboxes and networks this process doesn't hold (a
     * previous process's, whose login can't be reached again) or whose
     * sign-in ended. Only this namespace's.
     */
    async function sweepSignIns() {
        let proxyId;
        try {
            proxyId = await egressProxy();
        } catch {
            proxyId = undefined;
        }
        // What to remove is decided under the creates' lock, which a claim
        // holds from taking the standby to recording its sign-in, and a
        // standby's reservation holds while its network is made: nothing
        // changes hands while the sweep reads who holds what. The removals
        // run after: an id found unheld is never held again.
        const doomed = await locked(CREATES, async () => {
            // A standby that stopped running is dropped, if it is still the standby.
            const current = standby;
            if (current) {
                let info;
                try {
                    info = await docker.getContainer(current.names.container).inspect();
                } catch {
                    info = undefined;
                }
                if (standby === current && info?.State?.Running !== true) {
                    log(`coding-sandbox: sign-in ${current.id} was not running; removed`);
                    standby = undefined;
                }
            }
            const containers = (await docker.listContainers({ all: true, filters: { label: [LABELS.signIn] } })).filter(
                (container) => owned(container.Labels),
            );
            const networks = (await ownedNetworks()).filter((network) => network.Labels?.[LABELS.signIn]);
            const volumes = ((await docker.listVolumes({ filters: { label: [LABELS.signIn] } }))?.Volumes ?? []).filter(
                (volume) => owned(volume.Labels),
            );
            const ids = new Set([
                ...containers.map((container) => container.Labels[LABELS.signIn]),
                ...networks.map((network) => network.Labels[LABELS.signIn]),
                ...volumes.map((volume) => volume.Labels[LABELS.signIn]),
            ]);
            return [...ids].filter((id) => {
                if (typeof id !== 'string' || !SESSION_ID.test(id) || signInHeld(id)) return false;
                if (id.startsWith('status-')) {
                    // A status read in flight is its own: left to finish.
                    const container = containers.find((entry) => entry.Labels[LABELS.signIn] === id);
                    if (container?.State === 'running' && now() - (container.Created ?? 0) * 1000 < 120_000)
                        return false;
                }
                return true;
            });
        });
        for (const id of doomed) await removeSignInSandbox(signInNames(config.namespace, id), proxyId);
        pruneSignIns();
        return doomed.length;
    }

    /**
     * `POST /profiles/:key/status`: `claude auth status --json` in a one-off
     * sandbox with that profile volume and no network; only whether it is
     * signed in, the email and the plan come back.
     */
    function profileStatus(profileKey) {
        if (!PROFILE_KEY.test(profileKey))
            return Promise.reject(new ApiError(400, 'The profile key must be 64 lowercase hex characters.'));
        // Concurrent checks of one profile share one read.
        const running = statusReads.get(profileKey);
        if (running) return running;
        const read = readProfileStatus(profileKey).finally(() => statusReads.delete(profileKey));
        statusReads.set(profileKey, read);
        return read;
    }

    async function readProfileStatus(profileKey) {
        if (!PROFILE_KEY.test(profileKey))
            throw new ApiError(400, 'The profile key must be 64 lowercase hex characters.');
        if (!config.subscription?.enabled)
            throw new ApiError(
                409,
                `Subscription sandboxes are off: ${config.subscription?.reason ?? 'not configured'}.`,
            );
        const id = `status-${Array.from({ length: 12 }, () => Math.floor(Math.random() * 36).toString(36)).join('')}`;
        const names = signInNames(config.namespace, id, profileKey);
        const spec = profileStatusSpec(config, names);
        // Under the creates' lock, with the profile's removal: the volume is
        // checked (a missing one reads as signed out, and is never made
        // here, so Docker can't make an unlabeled one by name), a place under
        // the ceiling is taken, and the read is marked pending, which
        // `removeProfile` waits for and refuses while it lasts.
        const found = await locked(CREATES, async () => {
            const volume = await inspectOwned(docker.getVolume(names.profileVolume));
            if (!volume) return false;
            if (volume.Labels?.[LABELS.profile] !== profileKey)
                throw new ApiError(409, 'The profile volume name is held by something else.');
            if ((await inUse()) >= config.ceilings.sandboxes)
                throw new ApiError(429, 'The supervisor’s sandbox ceiling (CODING_SANDBOX_MAX) is reached.');
            statusReserved++;
            statusPending.set(profileKey, (statusPending.get(profileKey) ?? 0) + 1);
            return true;
        });
        if (!found) return { status: 200, body: { loggedIn: false } };
        let container;
        try {
            container = await createContainer(spec, names, undefined, { mayExit: true });
            const waited = await Promise.race([
                container.wait(),
                new Promise((resolve) => setTimeout(() => resolve({ StatusCode: -1 }), 60_000).unref?.()),
            ]);
            const logs = await container.logs({ stdout: true, stderr: false, follow: false });
            const raw = Buffer.isBuffer(logs) ? Buffer.from(demuxLogs(logs)) : Buffer.from(String(logs ?? ''));
            const tail = new Tail(64 * 1024);
            tail.write(raw);
            const status = waited?.StatusCode === -1 ? undefined : authStatusOf(tail.text());
            if (!status) throw new ApiError(502, 'Claude Code did not report a status.');
            return { status: 200, body: status };
        } finally {
            await removeQuietly(() => docker.getContainer(names.container).remove({ force: true, v: false }));
            statusReserved--;
            const left = (statusPending.get(profileKey) ?? 1) - 1;
            if (left > 0) statusPending.set(profileKey, left);
            else statusPending.delete(profileKey);
        }
    }

    /**
     * `DELETE /profiles/:key`: that key's profile and capture volumes, only
     * where they carry this namespace's labels and that key; refused while
     * any sandbox or sign-in of that key exists.
     */
    async function removeProfile(profileKey) {
        if (!PROFILE_KEY.test(profileKey))
            throw new ApiError(400, 'The profile key must be 64 lowercase hex characters.');
        const names = signInNames(config.namespace, 'x', profileKey);
        // A status read of it in flight finishes first.
        await statusReads.get(profileKey)?.catch(() => undefined);
        return locked(CREATES, async () => {
            if (statusPending.get(profileKey))
                throw new ApiError(409, 'A status read of this profile is running; try again.');
            const containers = (
                await docker.listContainers({ all: true, filters: { label: [`${LABELS.profile}=${profileKey}`] } })
            ).filter((container) => owned(container.Labels));
            const networks = (await ownedNetworks()).filter(
                (network) => network.Labels?.[LABELS.profile] === profileKey,
            );
            const signingIn = [...signIns.values()].some(
                (record) => record.profileKey === profileKey && !signInFinal(record.state),
            );
            if (containers.length || networks.length || signingIn)
                throw new ApiError(409, 'A sandbox or sign-in still uses this profile; stop it first.');
            const removed = [];
            for (const name of [names.profileVolume, names.captureVolume]) {
                const volume = await inspectOwned(docker.getVolume(name));
                if (!volume) continue;
                if (volume.Labels?.[LABELS.profile] !== profileKey)
                    throw new ApiError(409, 'A volume with this name is not this profile’s; it was left alone.');
                await docker.getVolume(name).remove();
                removed.push(name === names.profileVolume ? 'profile' : 'capture');
            }
            log(`coding-sandbox: removed a profile's volumes (${removed.join(', ') || 'none'})`);
            return { status: 200, body: { removed } };
        });
    }

    async function handle(method, path, body, query = new URLSearchParams()) {
        try {
            const parts = path.split('/').filter(Boolean);
            if (parts[0] === 'sandboxes' && parts[1] === 'self-test' && parts.length === 2) {
                if (method === 'GET') return { status: 200, body: selfTest };
                if (method === 'POST') return { status: 200, body: await runSelfTest() };
                throw new ApiError(405, 'Method not allowed.');
            }
            if (!config.enabled) throw new ApiError(503, `Coding sandboxes are off: ${config.reason}.`);
            if (parts[0] === 'sign-ins') {
                if (parts.length === 1) {
                    if (method !== 'POST') throw new ApiError(405, 'Method not allowed.');
                    return await createSignIn(body);
                }
                const signInId = parts[1];
                if (!SESSION_ID.test(signInId)) throw new ApiError(400, 'Not a sign-in id.');
                if (parts.length === 2) {
                    if (method === 'GET') {
                        const record = signIns.get(signInId);
                        if (!record) throw new ApiError(404, 'No such sign-in.');
                        return { status: 200, body: signInView(record) };
                    }
                    if (method === 'DELETE') return await removeSignIn(signInId);
                    throw new ApiError(405, 'Method not allowed.');
                }
                if (parts.length === 3 && parts[2] === 'start') {
                    if (method !== 'POST') throw new ApiError(405, 'Method not allowed.');
                    return await startSignIn(signInId, body);
                }
                if (parts.length === 3 && parts[2] === 'code') {
                    if (method !== 'POST') throw new ApiError(405, 'Method not allowed.');
                    return await signInCode(signInId, body);
                }
                throw new ApiError(404, 'Not found.');
            }
            if (parts[0] === 'profiles' && parts.length === 3 && parts[2] === 'status') {
                if (method !== 'POST') throw new ApiError(405, 'Method not allowed.');
                return await profileStatus(parts[1]);
            }
            if (parts[0] === 'profiles' && parts.length === 2) {
                if (method !== 'DELETE') throw new ApiError(405, 'Method not allowed.');
                return await removeProfile(parts[1]);
            }
            if (parts[0] === 'workspaces' && parts.length === 2) {
                if (method !== 'DELETE') throw new ApiError(405, 'Method not allowed.');
                return await removeWorkspace(parts[1]);
            }
            if (parts[0] !== 'sandboxes') throw new ApiError(404, 'Not found.');
            if (parts.length === 1) {
                if (method === 'GET') return await list();
                if (method === 'POST') return await create(body);
                throw new ApiError(405, 'Method not allowed.');
            }
            const sessionId = parts[1];
            if (!SESSION_ID.test(sessionId) || sessionId === SELF_TEST) throw new ApiError(400, 'Not a session id.');
            if (parts.length === 2) {
                if (method === 'DELETE') return await remove(sessionId);
                throw new ApiError(405, 'Method not allowed.');
            }
            if (parts.length === 3 && parts[2] === 'start') {
                if (method !== 'POST') throw new ApiError(405, 'Method not allowed.');
                return await start(sessionId, body);
            }
            if (parts.length === 3 && parts[2] === 'exec') {
                if (method !== 'POST') throw new ApiError(405, 'Method not allowed.');
                return await exec(sessionId, body);
            }
            if (parts.length === 4 && parts[2] === 'exec') {
                const run = runs.get(parts[3]);
                if (!run || run.sessionId !== sessionId) throw new ApiError(404, 'No such run in this sandbox.');
                if (method === 'GET') {
                    await waitFor(run, waitSeconds(query.get('wait') ?? undefined));
                    return { status: 200, body: view(run) };
                }
                if (method === 'DELETE') {
                    if (run.state === 'running') throw new ApiError(409, 'The run is still running.');
                    runs.delete(run.runId);
                    return { status: 200, body: { forgotten: true } };
                }
                throw new ApiError(405, 'Method not allowed.');
            }
            if (parts.length === 3 && parts[2] === 'host') {
                if (method !== 'POST') throw new ApiError(405, 'Method not allowed.');
                return await startHost(sessionId, body);
            }
            if (parts.length === 4 && parts[2] === 'host' && parts[3] === 'stream') {
                if (method !== 'GET') throw new ApiError(405, 'Method not allowed.');
                // The stream is returned out-of-band: mountCodingSandboxes
                // detects the sentinel and builds a Hono streaming Response.
                const stream = await hostStream(sessionId);
                return { status: 200, stream };
            }
            if (parts.length === 4 && parts[2] === 'host' && parts[3] === 'command') {
                if (method !== 'POST') throw new ApiError(405, 'Method not allowed.');
                return await hostCommand(sessionId, body);
            }
            throw new ApiError(404, 'Not found.');
        } catch (error) {
            if (error instanceof ApiError)
                return {
                    status: error.status,
                    body: { error: error.message, ...(error.extra ?? {}) },
                };
            log(`coding-sandbox: Docker error (${String(error?.message ?? error).slice(0, 200)})`);
            return {
                status: 503,
                body: { error: 'The supervisor could not reach Docker.' },
            };
        }
    }

    return {
        handle,
        runSelfTest,
        selfTestState: () => selfTest,
        sweepSignIns,
        fillStandby,
        standbyState: () => standby,
    };
}

/** How long a request waits for a self-test in flight before it is refused as not ready. */
export const SELF_TEST_WAIT_MS = 5_000;
/** A failed self-test older than this is run again (in the background) when a request needs it. */
const SELF_TEST_KICK_MS = 15_000;
/** The supervisor's own retries of a failed self-test: after 5 s, doubling, at most this far apart. */
const SELF_TEST_RETRY_MAX_MS = 60_000;

/** Largest request body: a prompt (256 KB) and its envelope. */
const MAX_BODY = 512 * 1024;

/**
 * Mounts the API on the supervisor's Hono app, behind its existing
 * `SUPERVISOR_TOKEN` check (harden-supervisor.mjs), and starts the
 * self-test.
 */
export function mountCodingSandboxes(app, { docker, env, namespace, log = console.log }) {
    const config = sandboxConfig(env, namespace);
    const api = createSandboxApi({ docker, config, log });
    const handler = async (context) => {
        let body;
        if (context.req.method === 'POST') {
            const text = await context.req.text();
            if (Buffer.byteLength(text) > MAX_BODY) return context.json({ error: 'Request body too large.' }, 413);
            try {
                body = text ? JSON.parse(text) : {};
            } catch {
                return context.json({ error: 'Send JSON.' }, 400);
            }
        }
        const result = await api.handle(
            context.req.method,
            context.req.path,
            body,
            new URL(context.req.url).searchParams,
        );
        // The host stream route returns a sentinel { stream } instead of a
        // body: build a Hono streaming Response with ndjson content type.
        if (result.stream) {
            return new Response(result.stream, {
                status: result.status,
                headers: {
                    'content-type': 'application/x-ndjson; charset=utf-8',
                    'cache-control': 'no-cache',
                    'x-accel-buffering': 'no',
                },
            });
        }
        return context.json(result.body, result.status);
    };
    app.all('/sandboxes', handler);
    app.all('/sandboxes/*', handler);
    app.all('/workspaces/*', handler);
    app.all('/sign-ins', handler);
    app.all('/sign-ins/*', handler);
    app.all('/profiles/*', handler);
    if (config.enabled) {
        // Retried until it passes (the proxy may start after the
        // supervisor), so no request waits on it; then the standby is made.
        const selfTest = (delay) =>
            api
                .runSelfTest()
                .then((result) => {
                    if (result.ok) return api.fillStandby();
                    setTimeout(() => selfTest(Math.min(delay * 2, SELF_TEST_RETRY_MAX_MS)), delay).unref?.();
                    return undefined;
                })
                .catch((error) =>
                    log(`coding-sandbox: the self-test did not run (${String(error?.message ?? error).slice(0, 200)})`),
                );
        void selfTest(5_000);
    } else log(`coding-sandbox: off (${config.reason})`);
    {
        // What a previous process left (its logins can't be reached again),
        // then every minute what this one is done with. Whatever the
        // settings say now: a restart with sandboxes or subscriptions off
        // still removes this namespace's own leftovers.
        const sweep = () =>
            api
                .sweepSignIns()
                // A standby used, failed or removed is made again here too.
                .then(() => api.fillStandby())
                .catch((error) =>
                    log(`coding-sandbox: the sign-in sweep failed (${String(error?.message ?? error).slice(0, 200)})`),
                );
        void sweep();
        setInterval(sweep, 60_000).unref?.();
    }
    return api;
}
