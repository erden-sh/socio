#!/usr/bin/env node
// `pnpm preview`: a throwaway Socio for a pull request, a ref or the local
// working tree, on this machine (Linux or macOS with Docker, amd64 or arm64).
//
//   pnpm preview up [--pr N | --ref R | .]   build and start one
//   pnpm preview ls | update | reset | down | logs | prune
//
// No image is built and nothing is pushed: the ref's files are copied out
// with `git archive`, installed and built inside the Dockerfile's pinned Node
// image (a shared pnpm store keeps reinstalls short), and run in that same
// image with the built tree mounted read-only. Each preview has its own data
// volume, throwaway keys, a generated owner whose password goes to a mode-600
// file (never printed), no Docker socket, no home folder and no capabilities.
// docs/SETUP.md, "Preview environments", has the settings.
import { spawn, spawnSync } from 'node:child_process';
import {
    chmodSync,
    closeSync,
    existsSync,
    lstatSync,
    mkdirSync,
    openSync,
    readFileSync,
    renameSync,
    rmSync,
    statSync,
    writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { availableParallelism, loadavg } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
    activePreviews,
    buildContainerName,
    buildImageFrom,
    buildMounts,
    COREPACK_VERSION,
    dockerEnvFile,
    containerName,
    formatAge,
    LABEL,
    loadSettings,
    makeRecord,
    modelEnvProblems,
    parseArgs,
    parseDuration,
    parseEnvFile,
    pickPort,
    previewName,
    pnpmSpec,
    previewOrigins,
    publicUrlFor,
    removalOutcome,
    readRecord,
    readRecords,
    removeRecord,
    secret,
    selectPrunable,
    stateDir,
    toolsKey,
    USAGE,
    UsageError,
    volumeName,
    writeRecord,
} from './lib.mjs';
import { seed, signIn } from './seed.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..');
const OWNER_EMAIL = 'owner@preview.example.com';
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const log = (line) => console.log(line);

/** Runs a command; returns its stdout, or throws with its stderr's last lines. */
function run(command, args, { input, cwd = repoRoot, quiet = false, allowFail = false } = {}) {
    const result = spawnSync(command, args, {
        cwd,
        input,
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
        stdio: ['pipe', 'pipe', 'pipe'],
    });
    if (result.error) {
        if (allowFail) {
            return undefined;
        }
        throw new Error(`${command} could not run: ${result.error.message}`);
    }
    if (result.status !== 0) {
        if (allowFail) {
            return undefined;
        }
        const tail = (result.stderr || result.stdout || '').trim().split('\n').slice(-8).join('\n');
        throw new Error(`${command} ${args[0]} failed (exit ${result.status})${quiet ? '' : `:\n${tail}`}`);
    }
    return result.stdout;
}
const docker = (args, options) => run('docker', args, options);
const git = (args, options) => run('git', args, options);
const has = (command) => spawnSync(command, ['--version'], { stdio: 'ignore' }).status === 0;

function context() {
    const state = stateDir();
    const configFile = process.env.SOCIO_PREVIEW_CONFIG || join(state, 'config.env');
    let fileValues = {};
    if (existsSync(configFile)) {
        try {
            fileValues = parseEnvFile(readFileSync(configFile, 'utf8'));
        } catch (error) {
            throw new UsageError(`${configFile}: ${error.message}`);
        }
    }
    const settings = loadSettings(process.env, fileValues, availableParallelism());
    const work = settings.workDir || join(state, 'work');
    for (const dir of [state, join(state, 'previews'), join(state, 'secrets'), join(state, 'credentials'), work]) {
        mkdirSync(dir, { recursive: true });
    }
    chmodSync(join(state, 'secrets'), 0o700);
    chmodSync(join(state, 'credentials'), 0o700);
    return { state, settings, work };
}

const paths = (ctx, name) => ({
    dir: join(ctx.work, name),
    app: join(ctx.work, name, 'app'),
    buildLog: join(ctx.work, name, 'build.log'),
    // This preview's own pnpm store (kept across update, gone with down):
    // never shared with another preview, whose build could write into it.
    store: join(ctx.work, name, 'pnpm-store'),
    modelEnv: join(ctx.state, 'secrets', `${name}.model.env`),
    secrets: join(ctx.state, 'secrets', `${name}.env`),
    credentials: join(ctx.state, 'credentials', `${name}.json`),
});

/**
 * One build or change at a time per machine: a lock file with the holder's
 * pid. A holder that died leaves a stale file, which is taken over.
 */
async function withLock(ctx, what, work) {
    const file = join(ctx.state, 'lock');
    const started = Date.now();
    let said = false;
    for (;;) {
        try {
            const fd = openSync(file, 'wx', 0o600);
            writeFileSync(fd, `${process.pid} ${what}\n`);
            closeSync(fd);
            break;
        } catch (error) {
            if (error.code !== 'EEXIST') {
                throw error;
            }
            const [pid] = readFileSync(file, 'utf8').split(' ');
            if (!alive(Number(pid))) {
                rmSync(file, { force: true });
                continue;
            }
            if (Date.now() - started > 60 * 60_000) {
                throw new Error(`Another preview command (pid ${pid}) has held ${file} for an hour.`);
            }
            if (!said) {
                log(`Waiting for another preview command (pid ${pid}) to finish…`);
                said = true;
            }
            await sleep(2000);
        }
    }
    const release = () => rmSync(file, { force: true });
    process.once('SIGINT', () => {
        release();
        process.exit(130);
    });
    try {
        return await work();
    } finally {
        release();
    }
}
function alive(pid) {
    if (!Number.isInteger(pid) || pid <= 0) {
        return false;
    }
    try {
        process.kill(pid, 0);
        return true;
    } catch (error) {
        return error.code === 'EPERM';
    }
}

/** Waits until the 5-minute load average is under the limit (SOCIO_PREVIEW_MAX_LOAD). */
async function waitForLoad({ maxLoad, loadWaitMs }) {
    const started = Date.now();
    let said = 0;
    while (loadavg()[1] >= maxLoad) {
        if (Date.now() - started > loadWaitMs) {
            throw new Error(
                `The load stayed at ${loadavg()[1].toFixed(1)} (limit ${maxLoad}) for ${formatAge(loadWaitMs)}: try again later.`,
            );
        }
        if (Date.now() - said > 60_000) {
            log(`Waiting for the load (${loadavg()[1].toFixed(1)}) to drop under ${maxLoad} before building…`);
            said = Date.now();
        }
        await sleep(15_000);
    }
}

/** Whether nothing listens on the port at the bind address. */
const portFree = (bind) => (port) =>
    new Promise((done) => {
        const server = createServer();
        server.once('error', () => done(false));
        server.listen({ port, host: bind, exclusive: true }, () => server.close(() => done(true)));
    });

/** The commit `ls-remote` shows for a ref on the remote, or undefined. */
function remoteSha(remote, ref) {
    const out = git(['ls-remote', remote, ref, `${ref}^{}`], { allowFail: true }) ?? '';
    const lines = out
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((line) => line.split('\t'));
    const peeled = lines.find(([, name]) => name.endsWith('^{}'));
    const exact = lines.find(([, name]) => name === `refs/heads/${ref}` || name === ref);
    return (peeled ?? exact ?? lines[0])?.[0];
}

/**
 * What to build: `{ kind, ref, sha, pr }`. A PR builds on its head commit
 * (forks included, through refs/pull/N/head); a ref builds on the remote's
 * commit when the remote has it, else on the local one; `.` is the working
 * tree as it is, uncommitted changes and untracked files included.
 */
function resolveSource(ctx, target) {
    const { remote } = ctx.settings;
    if (target.pr !== undefined) {
        let ref = `pull/${target.pr}/head`;
        if (has('gh')) {
            const view = run('gh', ['pr', 'view', String(target.pr), '--json', 'headRefName,state'], {
                allowFail: true,
            });
            if (view) {
                ref = JSON.parse(view).headRefName || ref;
            }
        }
        const sha = remoteSha(remote, `refs/pull/${target.pr}/head`);
        if (!sha) {
            throw new UsageError(`${remote} has no pull request #${target.pr}.`);
        }
        git(['fetch', '--quiet', '--no-write-fetch-head', remote, `refs/pull/${target.pr}/head`]);
        return { kind: 'pr', ref, sha, pr: target.pr };
    }
    if (target.ref !== undefined) {
        const sha = remoteSha(remote, target.ref);
        if (sha) {
            git(['fetch', '--quiet', '--no-write-fetch-head', remote, target.ref]);
            const commit = git(['rev-parse', '--verify', `${sha}^{commit}`]).trim();
            return { kind: 'ref', ref: target.ref, sha: commit, pr: null };
        }
        const local = git(['rev-parse', '--verify', '--quiet', `${target.ref}^{commit}`], { allowFail: true });
        if (!local) {
            throw new UsageError(`No ref "${target.ref}" here or on ${remote}.`);
        }
        return { kind: 'ref', ref: target.ref, sha: local.trim(), pr: null };
    }
    const head = git(['rev-parse', 'HEAD']).trim();
    const dirty = git(['status', '--porcelain']).trim() !== '';
    const branch = git(['rev-parse', '--abbrev-ref', 'HEAD']).trim();
    return {
        kind: 'local',
        ref: branch === 'HEAD' ? head.slice(0, 12) : branch,
        sha: dirty ? `${head}-dirty` : head,
        pr: null,
    };
}

/** Copies the source's files into `dir`: `git archive` of the commit, or the working tree's files. */
function exportSource(source, dir) {
    mkdirSync(dir, { recursive: true });
    if (source.kind !== 'local') {
        run('sh', [
            '-c',
            'git -C "$1" archive --format=tar "$2" | tar -x -f - -C "$3"',
            'sh',
            repoRoot,
            source.sha,
            dir,
        ]);
        return;
    }
    // Tracked and untracked files, not the ignored ones (node_modules, dist, .env).
    const files = git(['ls-files', '-z', '--cached', '--others', '--exclude-standard'])
        .split('\0')
        .filter((file) => {
            try {
                return !!file && !lstatSync(join(repoRoot, file)).isDirectory();
            } catch {
                return false; // deleted in the working tree
            }
        });
    const list = join(dir, '..', 'files.list');
    writeFileSync(list, [...new Set(files)].join('\0'));
    run('sh', ['-c', 'tar -C "$1" --null -T "$2" -cf - | tar -x -f - -C "$3"', 'sh', repoRoot, list, dir]);
    rmSync(list, { force: true });
}

/**
 * The build's pnpm, prepared once per Node image and pnpm version in
 * `<work>/tools/<key>` and mounted read-only into builds. The step that
 * prepares it runs none of the tree's code: it installs a pinned corepack
 * with npm's install scripts off, and corepack fetches the pnpm the tree's
 * packageManager names (checking its hash when the spec has one). Builds
 * can't write here, so one preview's build can't plant a tool another runs.
 */
async function prepareTools(ctx, image, pnpm) {
    const dir = join(ctx.work, 'tools', toolsKey(image, pnpm.spec));
    if (existsSync(join(dir, '.ready'))) {
        return dir;
    }
    const staging = `${dir}.staging-${process.pid}`;
    rmSync(staging, { recursive: true, force: true });
    mkdirSync(join(staging, 'tmp'), { recursive: true });
    log(`Preparing pnpm ${pnpm.version} for builds (once per version)…`);
    const uid = process.getuid?.() ?? 1000;
    const gid = process.getgid?.() ?? 1000;
    docker([
        'run',
        '--rm',
        '--user',
        `${uid}:${gid}`,
        '--cap-drop',
        'ALL',
        '--security-opt',
        'no-new-privileges',
        '--cpus',
        '1',
        '--memory',
        '1g',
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
        `PNPM_SPEC=${pnpm.spec}`,
        '-v',
        `${staging}:/tools`,
        image,
        'sh',
        '-c',
        `npm install -g --prefix /tools/tmp/npm-global --no-fund --no-audit --ignore-scripts corepack@${COREPACK_VERSION} >/dev/null && /tools/tmp/npm-global/bin/corepack install -g "$PNPM_SPEC"`,
    ]);
    const cli = `corepack/v1/pnpm/${pnpm.version}/bin`;
    if (!existsSync(join(staging, cli, 'pnpm.cjs'))) {
        rmSync(staging, { recursive: true, force: true });
        throw new Error(`Preparing pnpm ${pnpm.version} left no ${cli}/pnpm.cjs.`);
    }
    rmSync(join(staging, 'tmp'), { recursive: true, force: true });
    mkdirSync(join(staging, 'bin'));
    for (const tool of ['pnpm', 'pnpx']) {
        writeFileSync(join(staging, 'bin', tool), `#!/bin/sh\nexec node /work/tools/${cli}/${tool}.cjs "$@"\n`, {
            mode: 0o755,
        });
    }
    writeFileSync(join(staging, '.ready'), `${pnpm.spec}\n${image}\ncorepack@${COREPACK_VERSION}\n`);
    mkdirSync(dirname(dir), { recursive: true });
    rmSync(dir, { recursive: true, force: true });
    renameSync(staging, dir);
    return dir;
}

/**
 * Builds the source in a scratch folder and returns it with the image it
 * was built in. The build container gets the source read-only, a folder to
 * build in, this preview's own pnpm store, the prepared tools read-only, and
 * nothing else of this machine.
 */
async function build(ctx, name, source) {
    const p = paths(ctx, name);
    const scratch = join(p.dir, `build-${Date.now()}`);
    const src = join(scratch, 'src');
    const app = join(scratch, 'app');
    const tmp = join(scratch, 'tmp');
    for (const dir of [app, tmp, p.store]) {
        mkdirSync(dir, { recursive: true });
    }
    log(`Copying ${source.kind === 'local' ? 'the working tree' : `${source.ref} (${source.sha.slice(0, 9)})`}…`);
    exportSource(source, src);
    const image = buildImageFrom(readFileSync(join(src, 'Dockerfile'), 'utf8'));
    const pnpm = pnpmSpec(readFileSync(join(src, 'package.json'), 'utf8'));
    await waitForLoad(ctx.settings);
    const tools = await prepareTools(ctx, image, pnpm);
    log(`Installing and building in ${image.split('@')[0]} (log: ${p.buildLog})…`);
    const uid = process.getuid?.() ?? 1000;
    const gid = process.getgid?.() ?? 1000;
    docker(['rm', '-f', buildContainerName(name)], { allowFail: true });
    const started = Date.now();
    const code = await new Promise((done) => {
        const out = openSync(p.buildLog, 'w');
        const child = spawn(
            'docker',
            [
                'run',
                '--rm',
                '--name',
                buildContainerName(name),
                '--label',
                `${LABEL}.build=${name}`,
                '--user',
                `${uid}:${gid}`,
                '--cap-drop',
                'ALL',
                '--security-opt',
                'no-new-privileges',
                '--cpus',
                ctx.settings.buildCpus,
                '--memory',
                ctx.settings.buildMemory,
                '-e',
                `APP_COMMIT=${source.sha.slice(0, 9)}`,
                ...buildMounts({
                    src,
                    app,
                    tmp,
                    store: p.store,
                    tools,
                    script: join(here, 'build-in-container.sh'),
                }),
                image,
                'sh',
                '/work/build.sh',
            ],
            { stdio: ['ignore', out, out] },
        );
        child.on('error', () => done(1));
        child.on('close', (status) => {
            closeSync(out);
            done(status ?? 1);
        });
    });
    rmSync(src, { recursive: true, force: true });
    rmSync(tmp, { recursive: true, force: true });
    if (code !== 0) {
        rmSync(scratch, { recursive: true, force: true });
        const tail = readFileSync(p.buildLog, 'utf8').trim().split('\n').slice(-15).join('\n');
        throw new Error(`The build failed (exit ${code}). The end of ${p.buildLog}:\n${tail}`);
    }
    log(`Built in ${Math.round((Date.now() - started) / 1000)} s.`);
    return { app, image, scratch };
}

/** Puts a new build in place of the preview's app folder. */
function swapApp(ctx, name, built) {
    const p = paths(ctx, name);
    const old = `${p.app}.old`;
    rmSync(old, { recursive: true, force: true });
    if (existsSync(p.app)) {
        renameSync(p.app, old);
    }
    renameSync(built.app, p.app);
    rmSync(built.scratch, { recursive: true, force: true });
    rmSync(old, { recursive: true, force: true });
}

function writeSecrets(ctx, name) {
    const file = paths(ctx, name).secrets;
    writeFileSync(file, `SESSION_SECRET=${secret()}\nDATA_ENCRYPTION_KEY=${secret()}\n`, { mode: 0o600 });
    chmodSync(file, 0o600);
}

/** Reads and checks a model env file; returns its absolute path and values. */
function checkModelEnv(file) {
    const path = resolve(file);
    let values;
    try {
        values = parseEnvFile(readFileSync(path, 'utf8'));
    } catch (error) {
        throw new UsageError(`--model-env ${path}: ${error.message}`);
    }
    const problems = modelEnvProblems(values);
    if (problems.length) {
        throw new UsageError(`--model-env ${path}:\n- ${problems.join('\n- ')}`);
    }
    if (process.platform !== 'win32' && (statSync(path).mode & 0o077) !== 0) {
        log(`Note: ${path} can be read by others; it holds a key, so chmod 600 it.`);
    }
    return { path, values };
}

/**
 * Docker reads --env-file literally (no quotes, no `export`), unlike the
 * parser that checked the file. So the container gets the checked values,
 * rewritten in Docker's format to a mode-600 file of the preview's own,
 * read again from the source at every start.
 */
function writeModelEnv(ctx, name, source) {
    const { values } = checkModelEnv(source);
    const file = paths(ctx, name).modelEnv;
    writeFileSync(file, dockerEnvFile(values), { mode: 0o600 });
    chmodSync(file, 0o600);
    return file;
}

/** Starts the preview's container on its build, data volume and port. */
function startContainer(ctx, record) {
    const p = paths(ctx, record.name);
    const { appOrigin } = previewOrigins({ host: ctx.settings.host, port: record.port, publicUrl: record.publicUrl });
    const env = {
        NODE_ENV: 'production',
        HOST: '0.0.0.0',
        PORT: '4310',
        HOME: '/home/node',
        TMPDIR: '/home/node/tmp',
        DATABASE_PATH: '/home/node/socio.sqlite',
        REPORT_DIR: '/home/node/reports',
        AUTH_PROVIDER: 'betterauth',
        APP_ORIGIN: appOrigin,
        ROOMS_ENABLED: 'true',
        UPDATES_CHECK_HOURS: '0',
        DO_NOT_TRACK: '1',
        SCARF_ANALYTICS: 'false',
        COPILOTKIT_TELEMETRY_DISABLED: 'true',
        COPILOTKIT_TELEMETRY_SAMPLE_RATE: '0',
    };
    docker(['rm', '-f', containerName(record.name)], { allowFail: true });
    docker([
        'run',
        '--detach',
        '--name',
        containerName(record.name),
        '--label',
        `${LABEL}=${record.name}`,
        '--restart',
        'unless-stopped',
        '--user',
        '1000:1000',
        '--cap-drop',
        'ALL',
        '--security-opt',
        'no-new-privileges',
        '--cpus',
        ctx.settings.cpus,
        '--memory',
        ctx.settings.memory,
        '--pids-limit',
        '2048',
        '--publish',
        `${ctx.settings.bind}:${record.port}:4310`,
        '--volume',
        `${volumeName(record.name)}:/home/node`,
        '--volume',
        `${p.app}:/app:ro`,
        '--workdir',
        '/app',
        '--env-file',
        p.secrets,
        ...(record.modelEnv ? ['--env-file', writeModelEnv(ctx, record.name, record.modelEnv)] : []),
        ...Object.entries(env).flatMap(([key, value]) => ['--env', `${key}=${value}`]),
        record.image,
        'node',
        'dist/server/server/index.js',
    ]);
}

const localBase = (ctx, port) =>
    `http://${['0.0.0.0', '::', ''].includes(ctx.settings.bind) ? '127.0.0.1' : ctx.settings.bind}:${port}`;

async function waitHealthy(ctx, record, timeoutMs = 180_000) {
    const base = localBase(ctx, record.port);
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
        try {
            const response = await fetch(`${base}/healthz`, { signal: AbortSignal.timeout(5000) });
            if (response.ok) {
                return;
            }
        } catch {
            // not up yet
        }
        const running = docker(['inspect', '--format', '{{.State.Running}}', containerName(record.name)], {
            allowFail: true,
        });
        if (running?.trim() === 'false') {
            break;
        }
        await sleep(2000);
    }
    // The app logs to stderr too, which `docker logs` replays on its stderr.
    const logs = spawnSync('docker', ['logs', '--tail', '20', containerName(record.name)], { encoding: 'utf8' });
    const tail = `${logs.stdout ?? ''}${logs.stderr ?? ''}`;
    const state =
        docker(
            [
                'inspect',
                '--format',
                '{{.State.Status}}, exit code {{.State.ExitCode}}, out of memory {{.State.OOMKilled}} {{.State.Error}}',
                containerName(record.name),
            ],
            { allowFail: true },
        )?.trim() ?? 'no container';
    throw new Error(`The preview didn't become healthy (${state}). Its last log lines:\n${tail.trim()}`);
}

/** Creates the owner (an admin) with a new password, saved to the mode-600 credentials file. */
function createOwner(ctx, record) {
    const password = secret(18);
    docker(
        [
            'exec',
            '--interactive',
            containerName(record.name),
            'node',
            'dist/server/server/auth/auth-cli.js',
            'create-user',
            '--email',
            OWNER_EMAIL,
            '--name',
            'Preview Owner',
            '--role',
            'admin',
            '--password-file',
            '/dev/stdin',
        ],
        { input: `${password}\n`, quiet: true },
    );
    const file = paths(ctx, record.name).credentials;
    const { local } = previewOrigins({ host: ctx.settings.host, port: record.port, publicUrl: record.publicUrl });
    writeFileSync(
        file,
        `${JSON.stringify({ name: record.name, url: record.url, localUrl: local, email: OWNER_EMAIL, password }, null, 2)}\n`,
        { mode: 0o600 },
    );
    chmodSync(file, 0o600);
    return { email: OWNER_EMAIL, password };
}

async function seedPreview(ctx, record, owner) {
    const { appOrigin } = previewOrigins({ host: ctx.settings.host, port: record.port, publicUrl: record.publicUrl });
    const call = await signIn(localBase(ctx, record.port), appOrigin, owner);
    const made = await seed(call, log);
    log(`Seeded ${made.spaces} Spaces, ${made.pages} pages${made.room ? ` and the room "${made.room}"` : ''}.`);
}

/**
 * Removes a preview: its containers and volume first, then its files and
 * record. Docker saying a container or volume doesn't exist counts as
 * removed; any other failure (Docker down, a volume in use) keeps the
 * record and files, so `down` can try again, and throws.
 */
function removeEverything(ctx, name) {
    const p = paths(ctx, name);
    const failures = [];
    for (const args of [
        ['rm', '-f', buildContainerName(name)],
        ['rm', '-f', containerName(name)],
        ['volume', 'rm', '-f', volumeName(name)],
    ]) {
        const result = spawnSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
        const stderr = result.error ? result.error.message : (result.stderr ?? '');
        if (removalOutcome(result.error ? -1 : result.status, stderr) === 'failed') {
            failures.push(`docker ${args.join(' ')}: ${stderr.trim().split('\n').at(-1) || `exit ${result.status}`}`);
        }
    }
    if (failures.length) {
        throw new Error(
            `Could not remove preview ${name}; its record and files are kept, so \`pnpm preview down ${name}\` can try again:\n- ${failures.join('\n- ')}`,
        );
    }
    rmSync(p.dir, { recursive: true, force: true });
    rmSync(p.secrets, { force: true });
    rmSync(p.modelEnv, { force: true });
    rmSync(p.credentials, { force: true });
    removeRecord(ctx.state, name);
}

/** The names on containers carrying the preview label; throws when Docker can't list them. */
function labeledPreviews() {
    return docker(['ps', '-a', '--filter', `label=${LABEL}`, '--format', `{{.Label "${LABEL}"}}`])
        .trim()
        .split('\n')
        .filter(Boolean);
}

function requireDocker() {
    if (run('docker', ['version', '--format', '{{.Server.Version}}'], { allowFail: true }) === undefined) {
        throw new UsageError('Docker is not running (or this user may not use it).');
    }
}

function requireRecord(ctx, name) {
    const record = readRecord(ctx.state, name);
    if (!record) {
        throw new UsageError(`No preview "${name}" here: \`pnpm preview ls\` lists them.`);
    }
    return record;
}

function printReady(ctx, record) {
    log('');
    log(`Preview ${record.name} is up: ${record.url}`);
    if (record.publicUrl) {
        log(`  (sign-in works only there; port ${record.port} serves it on this machine)`);
    }
    log(`  sign-in: ${paths(ctx, record.name).credentials} (mode 600)`);
}

async function up(ctx, target, options) {
    requireDocker();
    const branch = target.local ? git(['rev-parse', '--abbrev-ref', 'HEAD']).trim() : undefined;
    const name = previewName(target, { name: options.name, branch });
    const modelEnv = options['model-env'] ? checkModelEnv(options['model-env']).path : undefined;
    await withLock(ctx, `up ${name}`, async () => {
        if (readRecord(ctx.state, name)) {
            throw new UsageError(`Preview ${name} exists: update, reset or down it.`);
        }
        const records = readRecords(ctx.state, log);
        // Leftover containers whose record is gone count too.
        const active = activePreviews(
            records.map((record) => record.name),
            labeledPreviews(),
        );
        if (active.length >= ctx.settings.max) {
            throw new UsageError(
                `${active.length} previews are on this machine (${active.join(', ')}), the most it runs (SOCIO_PREVIEW_MAX): down or prune one first.`,
            );
        }
        const source = resolveSource(ctx, target);
        const port = await pickPort(
            ctx.settings.ports,
            records.map((record) => record.port),
            portFree(ctx.settings.bind),
        );
        if (!port) {
            throw new UsageError(`No free port in ${ctx.settings.ports.join('-')} (SOCIO_PREVIEW_PORTS).`);
        }
        const publicUrl = options['public-url']
            ? new URL(options['public-url']).origin
            : publicUrlFor(ctx.settings.publicUrl, name);
        const built = await build(ctx, name, source);
        try {
            swapApp(ctx, name, built);
            writeSecrets(ctx, name);
            const now = new Date().toISOString();
            const record = makeRecord({
                name,
                ref: source.ref,
                sha: source.sha,
                port,
                url: previewOrigins({ host: ctx.settings.host, port, publicUrl }).url,
                created: now,
                pr: source.pr,
                kind: source.kind,
                updated: now,
                image: built.image,
                container: containerName(name),
                ...(publicUrl ? { publicUrl } : {}),
                ...(modelEnv ? { modelEnv } : {}),
            });
            writeRecord(ctx.state, record);
            log(`Starting ${containerName(name)} on port ${port}…`);
            startContainer(ctx, record);
            await waitHealthy(ctx, record);
            const owner = createOwner(ctx, record);
            if (!options['no-seed']) {
                await seedPreview(ctx, record, owner);
            }
            printReady(ctx, record);
        } catch (error) {
            if (process.env.SOCIO_PREVIEW_KEEP_FAILED === '1') {
                log(
                    `Kept the half-made preview ${name} (SOCIO_PREVIEW_KEEP_FAILED=1): \`pnpm preview down ${name}\` removes it.`,
                );
                throw error;
            }
            log(`Removing the half-made preview ${name}…`);
            try {
                removeEverything(ctx, name);
            } catch (cleanup) {
                throw new Error(`${error.message}\n\nThen cleaning up failed too: ${cleanup.message}`);
            }
            throw error;
        }
    });
}

async function update(ctx, name) {
    requireDocker();
    await withLock(ctx, `update ${name}`, async () => {
        const record = requireRecord(ctx, name);
        const target =
            record.pr !== null ? { pr: record.pr } : record.kind === 'local' ? { local: true } : { ref: record.ref };
        const source = resolveSource(ctx, target);
        if (source.sha === record.sha && source.kind !== 'local') {
            log(`${name} is already on ${source.sha.slice(0, 9)}: rebuilding anyway.`);
        }
        const built = await build(ctx, name, source);
        docker(['rm', '-f', containerName(name)], { allowFail: true });
        swapApp(ctx, name, built);
        const next = makeRecord({
            ...record,
            ref: source.ref,
            sha: source.sha,
            image: built.image,
            updated: new Date().toISOString(),
        });
        writeRecord(ctx.state, next);
        startContainer(ctx, next);
        await waitHealthy(ctx, next);
        log(`Preview ${name} is on ${source.sha.slice(0, 9)}, with its data: ${next.url}`);
    });
}

async function reset(ctx, name, options) {
    requireDocker();
    await withLock(ctx, `reset ${name}`, async () => {
        const record = requireRecord(ctx, name);
        docker(['rm', '-f', containerName(name)], { allowFail: true });
        docker(['volume', 'rm', '-f', volumeName(name)], { allowFail: true });
        writeSecrets(ctx, name);
        const next = makeRecord({ ...record, updated: new Date().toISOString() });
        writeRecord(ctx.state, next);
        startContainer(ctx, next);
        await waitHealthy(ctx, next);
        const owner = createOwner(ctx, next);
        if (!options['no-seed']) {
            await seedPreview(ctx, next, owner);
        }
        printReady(ctx, next);
    });
}

async function down(ctx, name) {
    await withLock(ctx, `down ${name}`, async () => {
        const known = !!readRecord(ctx.state, name);
        const container = docker(['ps', '-aq', '--filter', `name=^${containerName(name)}$`], {
            allowFail: true,
        })?.trim();
        if (!known && !container) {
            throw new UsageError(`No preview "${name}" here: \`pnpm preview ls\` lists them.`);
        }
        removeEverything(ctx, name);
        log(`Removed preview ${name}: its container, data and files.`);
    });
}

function states() {
    const out =
        docker(['ps', '-a', '--filter', `label=${LABEL}`, '--format', `{{.Label "${LABEL}"}}\t{{.State}}`], {
            allowFail: true,
        }) ?? '';
    return new Map(
        out
            .trim()
            .split('\n')
            .filter(Boolean)
            .map((line) => line.split('\t')),
    );
}

function ls(ctx, options) {
    const records = readRecords(ctx.state, log);
    const running = states();
    const rows = records.map((record) => ({ ...record, state: running.get(record.name) ?? 'missing' }));
    const orphans = [...running.keys()].filter((name) => !records.some((record) => record.name === name));
    if (orphans.length) {
        // On stderr, so `ls --json` stays JSON. They count against SOCIO_PREVIEW_MAX.
        console.error(`Containers without a record (\`pnpm preview down <name>\` removes them): ${orphans.join(', ')}`);
    }
    if (options.json) {
        log(JSON.stringify(rows, null, 2));
        return;
    }
    if (!rows.length) {
        log('No previews. `pnpm preview up --pr N` makes one.');
        return;
    }
    const now = Date.now();
    const table = [
        ['NAME', 'PR', 'COMMIT', 'STATE', 'AGE', 'URL'],
        ...rows.map((row) => [
            row.name,
            row.pr === null ? '-' : `#${row.pr}`,
            row.sha.slice(0, 9),
            row.state,
            formatAge(now - Date.parse(row.created)),
            row.url,
        ]),
    ];
    const widths = table[0].map((_, column) => Math.max(...table.map((row) => row[column].length)));
    for (const row of table) {
        log(
            row
                .map((cell, column) => cell.padEnd(widths[column]))
                .join('  ')
                .trimEnd(),
        );
    }
}

function logs(name, options) {
    requireDocker();
    const args = ['logs', ...(options.follow ? ['--follow'] : []), ...(options.tail ? ['--tail', options.tail] : [])];
    const result = spawnSync('docker', [...args, containerName(name)], { stdio: 'inherit' });
    process.exitCode = result.status ?? 1;
}

/** GitHub's state of each PR (OPEN, MERGED, CLOSED); PRs gh can't read are left out. */
function prStates(numbers) {
    const result = new Map();
    for (const pr of new Set(numbers)) {
        const out = run('gh', ['pr', 'view', String(pr), '--json', 'state', '--jq', '.state'], { allowFail: true });
        if (out?.trim()) {
            result.set(pr, out.trim());
        }
    }
    return result;
}

async function prune(ctx, options) {
    const ttlMs = options.ttl ? parseDuration(options.ttl) : ctx.settings.ttlMs;
    const records = readRecords(ctx.state, log);
    const prs = records.filter((record) => record.pr !== null).map((record) => record.pr);
    let states = new Map();
    if (prs.length && !options['no-gh']) {
        if (has('gh')) {
            states = prStates(prs);
        } else {
            log('gh is not installed: PR previews are pruned by age only.');
        }
    }
    const chosen = selectPrunable(records, { now: Date.now(), ttlMs, prStates: states });
    if (!chosen.length) {
        log('Nothing to prune.');
        return;
    }
    for (const { record, reason } of chosen) {
        if (options['dry-run']) {
            log(`Would remove ${record.name}: ${reason}.`);
            continue;
        }
        try {
            await withLock(ctx, `prune ${record.name}`, async () => removeEverything(ctx, record.name));
            log(`Removed ${record.name}: ${reason}.`);
        } catch (error) {
            console.error(error.message);
            process.exitCode = 1;
        }
    }
}

async function main() {
    const { command, target, options } = parseArgs(process.argv.slice(2));
    if (command === 'help') {
        log(USAGE);
        return;
    }
    const ctx = context();
    switch (command) {
        case 'up':
            return up(ctx, target, options);
        case 'ls':
            return ls(ctx, options);
        case 'update':
            return update(ctx, target);
        case 'reset':
            return reset(ctx, target, options);
        case 'down':
            return down(ctx, target);
        case 'logs':
            return logs(target, options);
        case 'prune':
            return prune(ctx, options);
    }
}

main().catch((error) => {
    console.error(
        error instanceof UsageError ? `${error.message}\n(pnpm preview help shows the commands.)` : error.message,
    );
    process.exit(error instanceof UsageError ? 2 : 1);
});
