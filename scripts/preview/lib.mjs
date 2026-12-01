// The parts of `pnpm preview` (scripts/preview/preview.mjs) that don't touch
// Docker, git or the network: arguments, settings, names, ports, records and
// what `prune` removes. tests/preview-script.test.ts covers them.
import { createHash, randomBytes } from 'node:crypto';
import {
    closeSync,
    constants,
    fchmodSync,
    fstatSync,
    lstatSync,
    mkdirSync,
    openSync,
    readdirSync,
    readFileSync,
    renameSync,
    rmSync,
    writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join, relative, resolve } from 'node:path';

export const COMMANDS = ['up', 'ls', 'update', 'reset', 'down', 'logs', 'prune', 'help'];

/** Options each command takes: `true` for a flag, `'value'` for one with a value. */
const OPTIONS = {
    up: { pr: 'value', ref: 'value', name: 'value', 'model-env': 'value', 'public-url': 'value', 'no-seed': true },
    ls: { json: true },
    update: {},
    reset: { 'no-seed': true },
    down: {},
    logs: { follow: true, tail: 'value' },
    prune: { ttl: 'value', 'dry-run': true, 'no-gh': true },
    help: {},
};
const SHORT = { f: 'follow', n: 'tail' };

export class UsageError extends Error {}

export const USAGE = `Usage: pnpm preview <command> [options]

  up [--pr N | --ref R | .] [--name NAME] [--model-env FILE] [--public-url URL] [--no-seed]
                        build a preview and start it; prints its URL and credentials file
  ls [--json]           the previews on this machine
  update <name|PR>      rebuild on the ref's newest commit (a PR's head), keeping the data
  reset <name|PR>       fresh data: a new owner and new demo content [--no-seed]
  down <name|PR>        remove the container, its data and its files
  logs <name|PR> [-f] [--tail N]
                        the container's output
  prune [--ttl 72h] [--dry-run] [--no-gh]
                        remove previews older than the TTL, and those whose PR is merged or closed

Settings come from the environment or from the settings file (SOCIO_PREVIEW_CONFIG,
default <state>/config.env); see docs/SETUP.md, "Preview environments".`;

/**
 * `pnpm preview <command> ...` as `{ command, target, options }`. `up`'s
 * target is `{ pr }`, `{ ref }` or `{ local: true }` (`.`, also the default);
 * the others take a preview's name or a PR number.
 */
export function parseArgs(argv) {
    const [command = 'help', ...rest] = argv;
    if (command === '--help' || command === '-h') {
        return { command: 'help', target: undefined, options: {} };
    }
    if (!COMMANDS.includes(command)) {
        throw new UsageError(`Unknown command "${command}".`);
    }
    const allowed = OPTIONS[command];
    const options = {};
    const positional = [];
    for (let index = 0; index < rest.length; index++) {
        const arg = rest[index];
        if (arg === '--') {
            continue;
        }
        if (arg === '-h' || arg === '--help') {
            return { command: 'help', target: undefined, options: {} };
        }
        if (!arg.startsWith('-') || arg === '.') {
            positional.push(arg);
            continue;
        }
        let key;
        let value;
        if (arg.startsWith('--')) {
            [key, value] = arg.slice(2).split(/=(.*)/s, 2);
        } else {
            key = SHORT[arg.slice(1)];
        }
        if (!key || !(key in allowed)) {
            throw new UsageError(`${command} has no option ${arg}.`);
        }
        if (allowed[key] === true) {
            if (value !== undefined) {
                throw new UsageError(`--${key} takes no value.`);
            }
            options[key] = true;
            continue;
        }
        if (value === undefined) {
            value = rest[++index];
        }
        if (value === undefined || value === '') {
            throw new UsageError(`--${key} needs a value.`);
        }
        options[key] = value;
    }
    if (command === 'up') {
        if (options.name !== undefined) {
            chosenNameError(options.name);
        }
        return { command, target: upTarget(options, positional), options };
    }
    if (['update', 'reset', 'down', 'logs'].includes(command)) {
        if (positional.length !== 1) {
            throw new UsageError(`${command} takes one preview: its name or a PR number.`);
        }
        if (options.tail !== undefined && !/^\d+$/.test(options.tail)) {
            throw new UsageError('--tail takes a number of lines.');
        }
        return { command, target: targetName(positional[0]), options };
    }
    if (positional.length) {
        throw new UsageError(`${command} takes no preview name.`);
    }
    if (options.ttl !== undefined) {
        parseDuration(options.ttl);
    }
    return { command, target: undefined, options };
}

function upTarget(options, positional) {
    const chosen = [options.pr !== undefined, options.ref !== undefined, positional.length > 0].filter(Boolean);
    if (chosen.length > 1 || positional.length > 1) {
        throw new UsageError('up builds one thing: --pr N, --ref R or . (the working tree).');
    }
    if (positional.length && positional[0] !== '.') {
        throw new UsageError(`up takes --pr N, --ref R or ., not "${positional[0]}".`);
    }
    if (options.pr !== undefined) {
        if (!/^[1-9]\d{0,6}$/.test(options.pr)) {
            throw new UsageError('--pr takes a pull request number.');
        }
        return { pr: Number(options.pr) };
    }
    if (options.ref !== undefined) {
        if (options.ref.startsWith('-') || /[\s~^:?*[\\]|\.\.|@\{/.test(options.ref)) {
            throw new UsageError(`"${options.ref}" isn't a git ref.`);
        }
        return { ref: options.ref };
    }
    return { local: true };
}

/** A command's preview: a bare number is that PR's preview. */
export function targetName(arg) {
    if (/^\d+$/.test(arg)) {
        return `pr-${Number(arg)}`;
    }
    const problem = nameError(arg, false);
    if (problem) {
        throw new UsageError(problem);
    }
    return arg;
}

const NAME = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;

/** Why `name` can't name a preview, or undefined. Names go into container and host names. */
export function nameError(name, raise = true) {
    const problem = NAME.test(name)
        ? undefined
        : `"${name}" can't name a preview: use 1 to 40 lowercase letters, digits and dashes, not starting or ending with a dash.`;
    if (problem && raise) {
        throw new UsageError(problem);
    }
    return problem;
}

/** Text as a name: lowercase, dashes for the rest, at most 40 characters. */
export function slug(text) {
    const cut = text
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 40)
        .replace(/-+$/, '');
    return cut || 'preview';
}

/** The preview's name: `--name`, else `pr-N`, the ref's slug, or `local-<branch>`. */
export function previewName(target, { name, branch } = {}) {
    if (name) {
        chosenNameError(name);
        return name;
    }
    if (target.pr !== undefined) {
        return `pr-${target.pr}`;
    }
    if (target.ref !== undefined) {
        const base = slug(target.ref.replace(/^(refs\/)?(heads\/|tags\/|remotes\/)?(origin\/)?/, ''));
        // A ref named like a PR's preview (`123`, `pr-123`) gets a prefix.
        return reservedName(base) ? slug(`ref-${base}`) : base;
    }
    return slug(`local-${branch || 'tree'}`);
}

/**
 * Names only `--pr N` makes: a bare number (which commands read as PR N)
 * and `pr-<number>`. Reading a bare number as a PR is the only reading, so
 * no other preview may be named either way.
 */
export const reservedName = (name) => /^(pr-)?\d+$/.test(name);

/** Why a name a person chose (`--name`) can't be used, or undefined; throws by default. */
export function chosenNameError(name, raise = true) {
    const problem =
        nameError(name, false) ??
        (reservedName(name)
            ? `"${name}" is a PR's preview name (a bare number means PR N): pick a name with a letter, other than pr-<number>.`
            : undefined);
    if (problem && raise) {
        throw new UsageError(problem);
    }
    return problem;
}

/** `72h`, `3d`, `90m`, `45s` (or bare hours) in milliseconds. */
export function parseDuration(text) {
    const match = /^(\d+(?:\.\d+)?)\s*([smhd]?)$/.exec(String(text).trim());
    if (!match || Number(match[1]) <= 0) {
        throw new UsageError(`"${text}" isn't a duration: use 72h, 3d or 90m.`);
    }
    const unit = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000, '': 3_600_000 }[match[2]];
    return Math.round(Number(match[1]) * unit);
}

/** `47100-47199` (or one port) as `[first, last]`. */
export function parsePortRange(text) {
    const match = /^(\d+)(?:\s*-\s*(\d+))?$/.exec(String(text).trim());
    const first = Number(match?.[1]);
    const last = Number(match?.[2] ?? match?.[1]);
    if (!match || first < 1024 || last > 65535 || first > last) {
        throw new UsageError(`"${text}" isn't a port range: use two ports from 1024 to 65535, like 47100-47199.`);
    }
    return [first, last];
}

/**
 * The first port in the range that no preview holds and `isFree` (a probe
 * of the host) allows, or undefined when the range is full.
 */
export async function pickPort([first, last], used, isFree = async () => true) {
    const taken = new Set(used);
    for (let port = first; port <= last; port++) {
        if (!taken.has(port) && (await isFree(port))) {
            return port;
        }
    }
    return undefined;
}

/**
 * KEY=VALUE lines (comments, blank lines and `export ` allowed; one pair
 * of matching quotes around a value is removed). Throws on anything else,
 * naming the line number but never its text, which may be a secret.
 */
export function parseEnvFile(text) {
    const values = {};
    for (const [index, raw] of text.split(/\r?\n/).entries()) {
        const line = raw.trim();
        if (!line || line.startsWith('#')) {
            continue;
        }
        const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line);
        if (!match) {
            throw new UsageError(`Line ${index + 1} isn't KEY=VALUE.`);
        }
        let value = match[2].trim();
        if (value.length >= 2 && (value[0] === '"' || value[0] === "'") && value.at(-1) === value[0]) {
            value = value.slice(1, -1);
        }
        values[match[1]] = value;
    }
    return values;
}

/** Where previews keep their state: SOCIO_PREVIEW_STATE, else $XDG_STATE_HOME/socio-previews or ~/.local/state/socio-previews. */
export function stateDir(env = process.env, home = homedir()) {
    if (env.SOCIO_PREVIEW_STATE) {
        return env.SOCIO_PREVIEW_STATE;
    }
    return join(env.XDG_STATE_HOME || join(home, '.local', 'state'), 'socio-previews');
}

/**
 * The settings: the environment wins over the settings file, which wins
 * over the defaults. Host-specific values (the host name in URLs, the
 * public URL pattern, the bind address) live here, never in the repo.
 */
export function loadSettings(env, fileValues = {}, cpus = 4) {
    const get = (key) => env[key] ?? fileValues[key];
    const number = (key, fallback, min = 1) => {
        const raw = get(key);
        if (raw === undefined || raw === '') {
            return fallback;
        }
        const value = Number(raw);
        if (!Number.isFinite(value) || value < min) {
            throw new UsageError(`${key} must be a number of at least ${min}.`);
        }
        return value;
    };
    const publicUrl = get('SOCIO_PREVIEW_PUBLIC_URL') || undefined;
    if (publicUrl && !publicUrl.includes('{name}')) {
        throw new UsageError(
            'SOCIO_PREVIEW_PUBLIC_URL is a pattern with {name}, like https://preview-{name}.example.com.',
        );
    }
    return {
        ports: parsePortRange(get('SOCIO_PREVIEW_PORTS') || '47100-47199'),
        max: number('SOCIO_PREVIEW_MAX', 4),
        ttlMs: parseDuration(get('SOCIO_PREVIEW_TTL') || '72h'),
        maxLoad: number('SOCIO_PREVIEW_MAX_LOAD', cpus, 0.1),
        loadWaitMs: parseDuration(get('SOCIO_PREVIEW_LOAD_WAIT') || '30m'),
        bind: get('SOCIO_PREVIEW_BIND') || '127.0.0.1',
        host: get('SOCIO_PREVIEW_HOST') || 'localhost',
        publicUrl,
        remote: get('SOCIO_PREVIEW_REMOTE') || 'origin',
        pids: number('SOCIO_PREVIEW_PIDS', 2048, 64),
        buildPids: number('SOCIO_PREVIEW_BUILD_PIDS', 4096, 64),
        buildTimeoutMs: parseDuration(get('SOCIO_PREVIEW_BUILD_TIMEOUT') || '45m'),
        cpus: get('SOCIO_PREVIEW_CPUS') || '4',
        memory: get('SOCIO_PREVIEW_MEMORY') || '4g',
        buildCpus: get('SOCIO_PREVIEW_BUILD_CPUS') || '4',
        buildMemory: get('SOCIO_PREVIEW_BUILD_MEMORY') || '8g',
        workDir: get('SOCIO_PREVIEW_WORK') || undefined,
        // More Node images (name@sha256:digest, comma-separated) a branch's Dockerfile may pick.
        images: (get('SOCIO_PREVIEW_NODE_IMAGES') || '')
            .split(',')
            .map((image) => image.trim())
            .filter(Boolean),
    };
}

/** The pattern's URL for a preview, or undefined without one. */
export function publicUrlFor(pattern, name) {
    if (!pattern) {
        return undefined;
    }
    const url = new URL(pattern.replaceAll('{name}', name));
    return url.origin;
}

/**
 * The preview's URL, which is its APP_ORIGIN: the public URL when there is
 * one, else the local one. Better Auth takes exactly one origin, so with a
 * public URL people sign in there only (the seed sends it as its Origin
 * while it calls the port on loopback, which the server always allows).
 */
export function previewOrigins({ host, port, publicUrl }) {
    const local = new URL(`http://${host}:${port}`).origin;
    const url = publicUrl ? new URL(publicUrl).origin : local;
    return { url, local, appOrigin: url };
}

/** A random secret: 32 bytes, base64url. */
export const secret = (bytes = 32) => randomBytes(bytes).toString('base64url');

const RECORD_KEYS = ['name', 'ref', 'sha', 'port', 'url', 'created', 'pr'];

/** Whether `value` is a preview record this version can use. */
export function isRecord(value) {
    return (
        !!value &&
        typeof value === 'object' &&
        typeof value.name === 'string' &&
        !nameError(value.name, false) &&
        Number.isInteger(value.port) &&
        typeof value.url === 'string' &&
        typeof value.sha === 'string' &&
        typeof value.created === 'string' &&
        !Number.isNaN(Date.parse(value.created)) &&
        (value.pr === null || Number.isInteger(value.pr)) &&
        (value.repo === undefined ||
            (typeof value.repo === 'string' && githubRepo(`https://github.com/${value.repo}`) === value.repo))
    );
}

/**
 * The record a router reads: name, ref, sha, port, url, created, pr (null
 * when the preview isn't a PR's), then the rest. No secrets go in it.
 */
export function makeRecord(fields) {
    // id: this preview's identity, so a later command can tell it from another of the same name.
    const record = { ...fields, pr: fields.pr ?? null, id: fields.id ?? secret(9) };
    const ordered = Object.fromEntries(RECORD_KEYS.map((key) => [key, record[key]]));
    const rest = Object.fromEntries(Object.entries(record).filter(([key]) => !RECORD_KEYS.includes(key)));
    const result = { ...ordered, ...rest };
    if (!isRecord(result)) {
        throw new Error(`Not a valid preview record for "${fields.name}".`);
    }
    return result;
}

export const recordsDir = (state) => join(state, 'previews');

/** Every readable record in the state folder, by name; broken files are skipped and reported. */
export function readRecords(state, warn = () => {}) {
    const dir = recordsDir(state);
    let files;
    try {
        files = readdirSync(dir).filter((file) => file.endsWith('.json'));
    } catch {
        return [];
    }
    const records = [];
    for (const file of files.sort()) {
        try {
            const record = JSON.parse(readFileSync(join(dir, file), 'utf8'));
            if (isRecord(record) && `${record.name}.json` === file) {
                records.push(record);
                continue;
            }
            if (isExternal(record) && `${record.name}.json` === file) {
                continue; // someone else's preview: readExternal lists it
            }
        } catch {
            // reported below
        }
        warn(`Skipped ${join(dir, file)}: not a preview record.`);
    }
    return records;
}

/**
 * Whether a record is an external one: a preview this command didn't make
 * (a hand-made container) that a router should still serve. It needs only
 * a valid name and a port (and usually a url); it has no sha or created.
 * The command lists it, keeps its port and name free, and never changes,
 * prunes or removes it.
 */
export const isExternal = (value) =>
    !!value &&
    typeof value === 'object' &&
    typeof value.name === 'string' &&
    !nameError(value.name, false) &&
    Number.isInteger(value.port) &&
    !isRecord(value);

/** The external records (see isExternal), by name. */
export function readExternal(state) {
    const dir = recordsDir(state);
    let files;
    try {
        files = readdirSync(dir).filter((file) => file.endsWith('.json'));
    } catch {
        return [];
    }
    const found = [];
    for (const file of files.sort()) {
        try {
            const record = JSON.parse(readFileSync(join(dir, file), 'utf8'));
            if (isExternal(record) && `${record.name}.json` === file) {
                found.push({
                    name: record.name,
                    port: record.port,
                    url: typeof record.url === 'string' ? record.url : '',
                });
            }
        } catch {
            // readRecords reports it
        }
    }
    return found;
}

export function readRecord(state, name) {
    try {
        const record = JSON.parse(readFileSync(join(recordsDir(state), `${name}.json`), 'utf8'));
        return isRecord(record) && record.name === name ? record : undefined;
    } catch {
        return undefined;
    }
}

/** Writes a record whole (a temporary file renamed over it), so a reader never sees half of one. */
export function writeRecord(state, record) {
    const dir = recordsDir(state);
    mkdirSync(dir, { recursive: true });
    const path = join(dir, `${record.name}.json`);
    const temporary = `${path}.${process.pid}.tmp`;
    writeFileSync(temporary, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o644 });
    renameSync(temporary, path);
    return path;
}

export function removeRecord(state, name) {
    rmSync(join(recordsDir(state), `${name}.json`), { force: true });
}

/**
 * The previews `prune` removes, with why: older than the TTL (from when
 * they were made), or their PR merged or closed (`prStates`: PR number to
 * GitHub's state, OPEN, MERGED or CLOSED; a PR missing from it is kept).
 */
export function selectPrunable(records, { now, ttlMs, prStates = new Map() }) {
    // prStates: by prKey (the PR's repository and number).
    const chosen = [];
    for (const record of records) {
        const age = now - Date.parse(record.created);
        const state = record.pr === null ? undefined : prStates.get(prKey(record));
        if (state === 'MERGED' || state === 'CLOSED') {
            chosen.push({ record, reason: `PR #${record.pr} is ${state.toLowerCase()}` });
        } else if (age > ttlMs) {
            chosen.push({ record, reason: `older than ${formatAge(ttlMs)}` });
        }
    }
    return chosen;
}

/** `3d 4h`, `5h 12m`, `7m`. */
export function formatAge(ms) {
    const minutes = Math.max(0, Math.floor(ms / 60_000));
    const days = Math.floor(minutes / 1440);
    const hours = Math.floor((minutes % 1440) / 60);
    if (days) {
        return hours ? `${days}d ${hours}h` : `${days}d`;
    }
    if (hours) {
        return `${hours}h ${minutes % 60}m`;
    }
    return `${minutes}m`;
}

/**
 * The container, data volume and build container a preview uses. Each kind
 * has its own fixed prefix ahead of the name, so no preview name (whatever
 * branch it came from) makes one kind's name equal another's or another
 * preview's.
 */
export const containerName = (name) => `socio-preview-run-${name}`;
export const volumeName = (name) => `socio-preview-data-${name}`;
export const buildContainerName = (name) => `socio-preview-build-${name}`;
/** The tool-preparation container, named by its tools key (hex), so a cancelled command can find it. */
export const toolsContainerName = (key) => `socio-preview-tools-${key}`;
export const TOOLS_LABEL = 'sh.socio.preview.tools';
/** The label a preview's container and volume carry, with the preview's name. */
export const LABEL = 'sh.socio.preview';
/** The label a preview's build container carries, with the preview's name. */
export const BUILD_LABEL = 'sh.socio.preview.build';

/**
 * Whether a Docker object is this preview's, from `docker inspect` of its
 * label: `absent` (Docker says there's no such object), `ours` (the label
 * names this preview), `foreign` (it exists without that label: never
 * removed) or `failed` (Docker couldn't say).
 */
export function ownership(status, stderr, label, name) {
    if (status !== 0) {
        return NOT_FOUND.test(stderr ?? '') ? 'absent' : 'failed';
    }
    return String(label ?? '').trim() === name ? 'ours' : 'foreign';
}

/**
 * The Node images builds and previews may run in: the one this tooling
 * pins (the Dockerfile's build stage when this was written; a test keeps
 * them equal), and any more digests the machine's settings allow. A
 * branch's Dockerfile can pick one of these, never anything else.
 */
export const NODE_IMAGE =
    'node:26.13.0-bookworm-slim@sha256:bc0a2afd3b74ce12222fc8bab99271e66257f021078f5f4a5d687a77d280c1d9';

/**
 * The image to use for a tree: what its Dockerfile asks for when that is
 * allowed (pinned by digest and on the list), else the tooling's own.
 * Returns `{ image, asked, allowed }` so the caller can say what it did.
 */
export function chooseImage(asked, extra = []) {
    const allowed = new Set([NODE_IMAGE, ...extra]);
    const pinned = typeof asked === 'string' && /^[\w./:-]+@sha256:[0-9a-f]{64}$/.test(asked);
    return pinned && allowed.has(asked)
        ? { image: asked, asked, allowed: true }
        : { image: NODE_IMAGE, asked, allowed: false };
}

/** Text from a branch's build or app, safe to print: no escape or control characters but tabs and line breaks. */
// oxlint-disable-next-line no-control-regex -- stripping control characters is the point
export const printable = (text) => String(text).replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '');

/**
 * The Node image the Dockerfile's build stage uses (pinned by digest), so a
 * preview builds and runs on the Node its branch asks for.
 */
export function buildImageFrom(dockerfile) {
    const match = /^FROM\s+(\S+)\s+AS\s+build\s*$/im.exec(dockerfile);
    if (!match) {
        throw new Error('The Dockerfile has no `FROM <image> AS build` line to take the Node image from.');
    }
    return match[1];
}

/**
 * What the preview sets itself and a model env file may not change: the
 * sign-in, the data, the origin, the port and the telemetry switches.
 */
const RESERVED = new Set([
    'APP_ORIGIN',
    'AUTH_PROVIDER',
    'DATABASE_PATH',
    'DATA_ENCRYPTION_KEY',
    'DO_NOT_TRACK',
    'HOME',
    'HOST',
    'NODE_ENV',
    'PATH',
    'PORT',
    'SESSION_SECRET',
    'TMPDIR',
]);

/** Why the model env file's keys can't be used, or [] (names only, never values). */
export function modelEnvProblems(values) {
    const problems = [];
    for (const key of Object.keys(values)) {
        if (RESERVED.has(key) || key.endsWith('_FILE') || key.startsWith('COPILOTKIT_TELEMETRY')) {
            problems.push(`${key} is set by the preview itself (or names a file the container can't see).`);
        }
    }
    if (!Object.keys(values).length) {
        problems.push('The file sets nothing.');
    }
    return problems;
}

/** The corepack release that prepares pnpm for builds. */
export const COREPACK_VERSION = '0.36.0';

const PNPM_SPEC = /^pnpm@(\d+\.\d+\.\d+)(\+sha(?:1|224|256|512)\.[0-9a-f]{40,128})?$/;

/**
 * The pnpm a tree asks for, from package.json's packageManager: `{ spec,
 * version }`. Checked strictly, since the spec comes from the branch being
 * built and goes to the step that prepares the build's tools.
 */
export function pnpmSpec(packageJson) {
    let manager;
    try {
        manager = JSON.parse(packageJson).packageManager;
    } catch {
        throw new Error("The tree's package.json isn't JSON.");
    }
    const match = typeof manager === 'string' ? PNPM_SPEC.exec(manager) : null;
    if (!match) {
        throw new Error('package.json must name pnpm in packageManager, like pnpm@10.15.0+sha512.<hash>.');
    }
    return { spec: manager, version: match[1] };
}

/** The folder name of the prepared tools for a Node image and a pnpm spec. */
export const toolsKey = (image, spec) =>
    createHash('sha256').update(`${image}\n${spec}\ncorepack@${COREPACK_VERSION}`).digest('hex').slice(0, 20);

/**
 * The build container's mounts. Only the preview's own folders are
 * writable; the tools and the build script are read-only, and nothing is
 * shared with another preview's build except those read-only tools.
 */
export function buildMounts({ src, app, tmp, store, tools, script }) {
    return [
        ['-v', `${src}:/work/src:ro`],
        ['-v', `${app}:/work/app`],
        ['-v', `${tmp}:/work/tmp`],
        ['-v', `${store}:/work/store`],
        ['-v', `${tools}:/work/tools:ro`],
        ['-v', `${script}:/work/build.sh:ro`],
    ].flat();
}

/** Docker's ways of saying an object doesn't exist ("No such container: x", "volume x not found"). */
const NOT_FOUND = /no such (object|container|volume)|\bvolume \S+ not found/i;

/**
 * What a `docker rm -f` or `docker volume rm -f` came to: `removed`, `absent`
 * (Docker said there is no such thing, which is what removing wanted) or
 * `failed` (anything else: Docker down, a permission error, a volume in use).
 */
export function removalOutcome(status, stderr = '') {
    if (status === 0) {
        return 'removed';
    }
    return NOT_FOUND.test(stderr) ? 'absent' : 'failed';
}

/**
 * The previews that count against the cap: those with a record, and any
 * container carrying the preview label whose record is gone.
 */
export const activePreviews = (recordNames, labelNames) =>
    [...new Set([...recordNames, ...labelNames.filter(Boolean)])].sort();

/**
 * Values as Docker's --env-file reads them: KEY=VALUE per line, taken
 * literally (no quotes, no `export`). A value Docker can't carry (a line
 * break or a NUL) is refused, by key name only.
 */
export function dockerEnvFile(values) {
    const lines = [];
    for (const [key, value] of Object.entries(values)) {
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
            throw new UsageError(`${key} isn't a variable name.`);
        }
        if (/[\r\n\0]/.test(value)) {
            throw new UsageError(`${key}'s value has a line break, which an env file can't carry.`);
        }
        lines.push(`${key}=${value}`);
    }
    return `${lines.join('\n')}\n`;
}

/**
 * Creates a file that must not exist yet, never through a symlink
 * (O_EXCL and O_NOFOLLOW): for files the host writes into folders a
 * container wrote to.
 */
export function writeNew(path, data, mode = 0o644) {
    const fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, mode);
    try {
        writeFileSync(fd, data);
    } finally {
        closeSync(fd);
    }
}

/**
 * Checks a tree a container wrote before the host uses it: only folders and
 * regular files. Links are refused outright, whatever they point at (the
 * tools layout has none), so no target is ever interpreted. Throws naming
 * the first offending path.
 */
export function checkTree(root) {
    const top = resolve(root);
    const walk = (dir) => {
        for (const entry of readdirSync(dir)) {
            const path = join(dir, entry);
            const stat = lstatSync(path);
            if (stat.isDirectory()) {
                walk(path);
            } else if (stat.isSymbolicLink()) {
                throw new Error(`${relative(top, path)} is a link; the tools folder may hold none.`);
            } else if (!stat.isFile()) {
                throw new Error(`${relative(top, path)} isn't a file or folder.`);
            }
        }
    };
    walk(top);
}

/**
 * A file from a branch's tree, read as text only when it is a regular file
 * (a symlink in the branch could point anywhere on this machine) and not
 * larger than `max` bytes.
 */
export function readTreeFile(root, name, max = 1024 * 1024) {
    const path = join(root, name);
    let fd;
    try {
        fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    } catch (error) {
        throw new Error(
            error.code === 'ELOOP'
                ? `${name} in the tree is a link; it must be a file.`
                : `${name} is missing from the tree.`,
        );
    }
    try {
        const stat = fstatSync(fd);
        if (!stat.isFile() || stat.size > max) {
            throw new Error(`${name} in the tree isn't a file of at most ${max} bytes.`);
        }
        return readFileSync(fd, 'utf8');
    } finally {
        closeSync(fd);
    }
}

/**
 * Limits and hardening every container the command starts gets: its user,
 * no capabilities, no new privileges, CPU, memory (swap included), a
 * process limit (a fork bomb in a branch's scripts stops there, not at the
 * host's process table) and capped Docker logs.
 */
export function hardening({ user, cpus, memory, pids }) {
    for (const [key, value] of Object.entries({ user, cpus, memory, pids })) {
        if (value === undefined || value === null || String(value) === '' || String(value) === '0') {
            throw new Error(`A container needs a ${key} limit.`);
        }
    }
    return [
        '--user',
        user,
        '--cap-drop',
        'ALL',
        '--security-opt',
        'no-new-privileges',
        '--cpus',
        String(cpus),
        '--memory',
        String(memory),
        '--memory-swap',
        String(memory),
        '--pids-limit',
        String(pids),
        '--log-opt',
        'max-size=10m',
        '--log-opt',
        'max-file=2',
    ];
}

/** The tool-preparation container: the trusted image, pnpm's spec, the staging folder; nothing else. */
export function toolsArgs({ key, preview, user, image, staging, spec, corepack = COREPACK_VERSION }) {
    return [
        'run',
        '--rm',
        '--name',
        toolsContainerName(key),
        '--label',
        `${TOOLS_LABEL}=${key}`,
        // The preview it prepares for: ls, the cap and down see it as that preview's.
        '--label',
        `${LABEL}=${preview}`,
        ...hardening({ user, cpus: '1', memory: '1g', pids: 512 }),
        '-e',
        'HOME=/tools/tmp',
        '-e',
        'npm_config_cache=/tools/tmp/npm-cache',
        '-e',
        'npm_config_update_notifier=false',
        '-e',
        'COREPACK_HOME=/tools/corepack',
        '-e',
        'COREPACK_ENABLE_DOWNLOAD_PROMPT=0',
        '-e',
        `PNPM_SPEC=${spec}`,
        '-v',
        `${staging}:/tools`,
        image,
        'sh',
        '-c',
        `npm install -g --prefix /tools/tmp/npm-global --no-fund --no-audit --ignore-scripts corepack@${corepack} >/dev/null && /tools/tmp/npm-global/bin/corepack install -g "$PNPM_SPEC"`,
    ];
}

/** The build container: the branch's install and build scripts run here. */
export function buildArgs({ name, user, image, settings, commit, mounts }) {
    return [
        'run',
        '--rm',
        '--name',
        buildContainerName(name),
        '--label',
        `${BUILD_LABEL}=${name}`,
        '--label',
        `${LABEL}=${name}`,
        ...hardening({ user, cpus: settings.buildCpus, memory: settings.buildMemory, pids: settings.buildPids }),
        '-e',
        `APP_COMMIT=${commit}`,
        ...mounts,
        image,
        'sh',
        '/work/build.sh',
    ];
}

/** The preview's own container: the built app read-only, its labeled volume, its port. */
export function runArgs({ name, image, settings, port, app, envFiles, env }) {
    return [
        'run',
        '--detach',
        '--name',
        containerName(name),
        '--label',
        `${LABEL}=${name}`,
        '--restart',
        'unless-stopped',
        ...hardening({ user: '1000:1000', cpus: settings.cpus, memory: settings.memory, pids: settings.pids }),
        '--publish',
        `${settings.bind}:${port}:4310`,
        '--volume',
        `${volumeName(name)}:/home/node`,
        '--volume',
        `${app}:/app:ro`,
        '--workdir',
        '/app',
        ...envFiles.flatMap((file) => ['--env-file', file]),
        ...Object.entries(env).flatMap(([key, value]) => ['--env', `${key}=${value}`]),
        image,
        'node',
        'dist/server/server/index.js',
    ];
}

/**
 * Whether a preview `prune` chose is still the same preview, and still due,
 * right before it is removed (under the lock): another command, or a
 * hand-edited record, may have replaced it since. Returns `{ reason }` to go
 * ahead, or `{ skip }` with why not.
 */
export function recheckPrunable(chosen, current, options) {
    if (!isRecord(current)) {
        return { skip: 'its record is gone or is no longer one this command made' };
    }
    if ((current.id ?? null) !== (chosen.id ?? null) || current.created !== chosen.created) {
        return { skip: 'it was replaced by another preview of the same name' };
    }
    const [again] = selectPrunable([current], options);
    return again ? { reason: again.reason } : { skip: 'it is no longer due' };
}

/** Appends at most `max` bytes in all to a file descriptor; says once when the rest is dropped. */
export function cappedWriter(write, max, note = '\n[preview: output cut here; the rest was not kept]\n') {
    let written = 0;
    let cut = false;
    return (chunk) => {
        if (cut) {
            return;
        }
        const room = max - written;
        if (chunk.length <= room) {
            written += chunk.length;
            write(chunk);
            return;
        }
        write(chunk.subarray(0, room));
        write(Buffer.from(note));
        written = max;
        cut = true;
    };
}

/**
 * Each preview's state for `ls`, from `docker ps` lines `label\tnames\tstate`:
 * its own container's state, `busy (build)`, `busy (tools)` or `busy (other)`
 * when a build, tool-preparation or any other container carries its label,
 * both when there are both, and `missing` for neither (left to the caller).
 */
export function previewStates(text) {
    const found = new Map();
    for (const line of String(text).split('\n')) {
        const [name, container = '', state = ''] = line.trim().split('\t');
        if (!name) {
            continue;
        }
        const entry = found.get(name) ?? { run: undefined, busy: [] };
        if (container.startsWith('socio-preview-build-')) {
            entry.busy.push('build');
        } else if (container.startsWith('socio-preview-tools-')) {
            entry.busy.push('tools');
        } else if (container.startsWith('socio-preview-run-')) {
            entry.run = state || 'unknown';
        } else {
            // Anything else carrying the label: shown, so down's removing it is no surprise.
            entry.busy.push('other');
        }
        found.set(name, entry);
    }
    return new Map(
        [...found].map(([name, { run, busy }]) => [
            name,
            [run, ...[...new Set(busy)].map((kind) => `busy (${kind})`)].filter(Boolean).join(', '),
        ]),
    );
}

/** Where a preview writes: its data volume. The app at /app is read-only. */
export const PREVIEW_HOME = '/home/node';

/**
 * The preview container's environment. Every place the server writes gets a
 * path on the data volume: the server's own defaults for some (BACKUP_DIR's
 * `data/backups`) are relative to /app, which is mounted read-only, and a
 * migration's pre-update backup would fail there. A test checks every
 * relative *_DIR or *_PATH default the server reads is set here.
 */
export function previewEnv(appOrigin) {
    const at = (path) => `${PREVIEW_HOME}/${path}`;
    return {
        NODE_ENV: 'production',
        HOST: '0.0.0.0',
        PORT: '4310',
        HOME: PREVIEW_HOME,
        TMPDIR: at('tmp'),
        DATABASE_PATH: at('socio.sqlite'),
        BACKUP_DIR: at('backups'),
        USER_DATA_DIR: at('userdata'),
        OPS_ANALYTICS_DIR: at('analytics'),
        REPORT_DIR: at('reports'),
        AUTH_PROVIDER: 'betterauth',
        APP_ORIGIN: appOrigin,
        ROOMS_ENABLED: 'true',
        UPDATES_CHECK_HOURS: '0',
        DO_NOT_TRACK: '1',
        SCARF_ANALYTICS: 'false',
        COPILOTKIT_TELEMETRY_DISABLED: 'true',
        COPILOTKIT_TELEMETRY_SAMPLE_RATE: '0',
    };
}

/**
 * Makes a tree a container built readable and traversable by everyone (the
 * preview runs as uid 1000, the build as the caller, whose umask may be 077):
 * folders get a+rx, files a+r (and a+x when the owner may run them). Links
 * are never followed: each entry is opened with O_NOFOLLOW and changed
 * through its descriptor.
 */
export function makeReadable(root) {
    const fix = (path, isDir) => {
        let fd;
        try {
            fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | (isDir ? constants.O_DIRECTORY : 0));
        } catch (error) {
            if (error.code === 'ELOOP') {
                return; // a link: leave it and what it points to alone
            }
            throw error;
        }
        try {
            const { mode } = fstatSync(fd);
            const wanted = isDir ? mode | 0o555 : mode | 0o444 | (mode & 0o100 ? 0o111 : 0);
            if ((wanted & 0o7777) !== (mode & 0o7777)) {
                fchmodSync(fd, wanted & 0o7777);
            }
        } finally {
            closeSync(fd);
        }
    };
    const walk = (dir) => {
        fix(dir, true);
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
            const path = join(dir, entry.name);
            if (entry.isDirectory()) {
                walk(path);
            } else if (entry.isFile()) {
                fix(path, false);
            }
        }
    };
    walk(root);
}

/** A PR preview's key in prune's PR states: its repository and number (`owner/name#7`, or `#7` without one). */
export const prKey = (record) => `${record.repo ?? ''}#${record.pr}`;

/**
 * The GitHub repository (`owner/name`) a git remote URL points at, or
 * undefined when it isn't a GitHub URL. Stored in each record, so gh is
 * always told which repository (never GH_REPO or the current checkout).
 */
export function githubRepo(url) {
    const match =
        /^(?:https:\/\/(?:[^@/]+@)?github\.com\/|ssh:\/\/git@github\.com\/|git@github\.com:)([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/.exec(
            String(url).trim(),
        );
    return match && !['.', '..'].includes(match[1]) && !['.', '..'].includes(match[2])
        ? `${match[1]}/${match[2]}`
        : undefined;
}
