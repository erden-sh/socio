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
    mkdtempSync,
    openSync,
    readFileSync,
    renameSync,
    rmSync,
    statSync,
    writeFileSync,
    writeSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { availableParallelism, loadavg } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { fileURLToPath } from 'node:url';

import {
    activePreviews,
    buildContainerName,
    buildImageFrom,
    buildArgs,
    buildMounts,
    BUILD_LABEL,
    cappedWriter,
    checkTree,
    chooseImage,
    COREPACK_VERSION,
    dockerEnvFile,
    containerName,
    formatAge,
    LABEL,
    loadSettings,
    makeReadable,
    makeRecord,
    modelEnvProblems,
    parseArgs,
    parseDuration,
    parseEnvFile,
    pickPort,
    previewName,
    ownership,
    pnpmSpec,
    githubRepo,
    prKey,
    previewEnv,
    previewStates,
    printable,
    previewOrigins,
    publicUrlFor,
    removalOutcome,
    readRecord,
    readExternal,
    readRecords,
    readTreeFile,
    recheckPrunable,
    recordsDir,
    runArgs,
    removeRecord,
    secret,
    selectPrunable,
    stateDir,
    toolsArgs,
    toolsContainerName,
    toolsKey,
    TOOLS_LABEL,
    USAGE,
    UsageError,
    volumeName,
    writeNew,
    writeRecord,
} from './lib.mjs';
import { acquireLock } from './lock.mjs';
import { seed, signIn } from './seed.mjs';

const here = dirname(fileURLToPath(import.meta.url));
// The checkout previews are built from: this one, or SOCIO_PREVIEW_REPO (another clone of the repo).
const repoRoot = process.env.SOCIO_PREVIEW_REPO ? resolve(process.env.SOCIO_PREVIEW_REPO) : resolve(here, '..', '..');
const OWNER_EMAIL = 'owner@preview.example.com';
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const log = (line) => console.log(line);

/**
 * Every external command goes through here, and always with a time limit
 * (SIGKILL when it runs out): a hung git, gh, Docker or tar fails instead of
 * holding the lock. Returns `{ status, stdout, stderr, timedOut }`, never
 * throws; `status` is -1 when the command couldn't run or was killed.
 */
function exec(
    command,
    args,
    { input, cwd = repoRoot, timeoutMs = 15 * 60_000, stdio = 'pipe', env = process.env } = {},
) {
    const result = spawnSync(command, args, {
        cwd,
        env,
        input,
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
        stdio: stdio === 'inherit' ? 'inherit' : ['pipe', 'pipe', 'pipe'],
        timeout: timeoutMs,
        killSignal: 'SIGKILL',
    });
    const timedOut = result.error?.code === 'ETIMEDOUT' || (result.signal === 'SIGKILL' && !result.error);
    return {
        status: result.error || result.status === null ? -1 : result.status,
        stdout: result.stdout ?? '',
        stderr: result.error
            ? `${command} ${timedOut ? `took over ${Math.round(timeoutMs / 1000)} s` : `could not run: ${result.error.message}`}`
            : (result.stderr ?? ''),
        timedOut,
    };
}

/** Runs a command; returns its stdout, or throws with its stderr's last lines (or undefined with allowFail). */
function run(command, args, { input, cwd, quiet = false, allowFail = false, timeoutMs, env } = {}) {
    const result = exec(command, args, { input, cwd, timeoutMs, env });
    if (result.status !== 0) {
        if (allowFail) {
            return undefined;
        }
        const tail = (result.stderr || result.stdout || '').trim().split('\n').slice(-8).join('\n');
        throw new Error(
            `${command} ${args[0]} failed (${result.timedOut ? 'timed out' : `exit ${result.status}`})${quiet ? '' : `:\n${tail}`}`,
        );
    }
    return result.stdout;
}
const docker = (args, options) => run('docker', args, options);
const git = (args, options) => run('git', args, options);

/**
 * gh, always told the repository (`--repo owner/name`) and never reading
 * GH_REPO or the current checkout's remotes for it. Undefined when there is
 * no repository or gh can't answer.
 */
function gh(repo, args) {
    if (!repo || !has('gh')) {
        return undefined;
    }
    const { GH_REPO: _ignored, ...env } = process.env;
    return run('gh', [...args, '--repo', repo], { allowFail: true, timeoutMs: 60_000, env });
}

/** The GitHub repository the configured remote points at (`owner/name`), or undefined. */
const remoteRepo = (ctx) => githubRepo(git(['remote', 'get-url', ctx.settings.remote], { allowFail: true }) ?? '');
const has = (command) => exec(command, ['--version'], { timeoutMs: 30_000 }).status === 0;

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

/**
 * Where a preview's files live. Every name-derived path has a fixed folder
 * or suffix around the name, apart from the command's own (`<work>/tools`,
 * `<state>/lock`), and names are only lowercase letters, digits and dashes,
 * so no name reaches another preview's files or the shared ones.
 */
const paths = (ctx, name) => ({
    dir: join(ctx.work, 'previews', name),
    app: join(ctx.work, 'previews', name, 'app'),
    buildLog: join(ctx.work, 'previews', name, 'build.log'),
    // This preview's own pnpm store (kept across update, gone with down):
    // never shared with another preview, whose build could write into it.
    store: join(ctx.work, 'previews', name, 'pnpm-store'),
    modelEnv: join(ctx.state, 'secrets', `${name}.model.env`),
    secrets: join(ctx.state, 'secrets', `${name}.env`),
    credentials: join(ctx.state, 'credentials', `${name}.json`),
});

/**
 * The containers this command created, from the moment each is registered
 * (before its docker client starts) until its removal is confirmed by name
 * and label, or the command ends successfully with it meant to run on (a
 * preview's container, marked `persist`). One invariant, kept here:
 *
 *   nothing is deleted from disk for a container, and the lock is never
 *   released, while a container this command created may still exist
 *   without being meant to.
 *
 * runContainer confirms a finished tool-preparation or build container is
 * gone whatever its docker client did (exit 0, nonzero, killed, lost
 * connection); settleContainers does the same for everything left before
 * the lock goes, on success, failure and signals alike.
 */
const active = new Map(); // `${kind}:${name}` -> { kind, name, child?, persist?, kept? }
let cancelling = false;

/**
 * Runs a container without blocking, so a signal can stop it. Resolves once
 * its docker client has ended and, unless `keep` (a preview's detached
 * container), the container is confirmed gone: `{ code, timedOut, leftover }`,
 * `leftover` saying why it couldn't be confirmed gone (it then stays tracked).
 */
function runContainer({ kind, name, args, timeoutMs, write = () => {}, keep = false }) {
    return new Promise((done) => {
        const key = `${kind}:${name}`;
        const entry = { kind, name };
        active.set(key, entry);
        const child = spawn('docker', args, { stdio: ['ignore', 'pipe', 'pipe'] });
        entry.child = child;
        child.stdout.on('data', write);
        child.stderr.on('data', write);
        let timedOut = false;
        const timer = setTimeout(() => {
            timedOut = true;
            child.kill('SIGKILL');
        }, timeoutMs);
        let settled = false;
        const finish = (code) => {
            if (settled) {
                return;
            }
            settled = true;
            clearTimeout(timer);
            entry.child = undefined;
            if (keep && code === 0 && !timedOut) {
                // Launched: it runs on, still ours to remove if the command fails or is stopped.
                entry.persist = true;
                done({ code, timedOut, leftover: undefined });
                return;
            }
            // Ended (or failed to launch): it must be gone, whatever the client said.
            const leftover = removeConfirmed(name, kind, { settle: timedOut || code !== 0 });
            if (!leftover) {
                active.delete(key);
            }
            done({ code, timedOut, leftover });
        };
        child.on('error', () => finish(1));
        child.on('close', (status) => finish(status ?? 1));
    });
}

/** A pause that blocks (for the signal path, which can't await). */
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/**
 * Removes one of the preview's objects and confirms it is gone by name and
 * label. With `settle` (its docker client was killed or failed, and might
 * still have it created), it checks three times, a second apart. Returns
 * undefined when gone, else why not.
 */
function removeConfirmed(name, kind, { settle = false } = {}) {
    const rounds = settle ? 3 : 1;
    for (let round = 0; round < rounds; round++) {
        if (round) {
            pause(1000);
        }
        const failure = removeOwned(name, kind);
        if (failure) {
            return failure;
        }
        const { who, result } = owner(name, kind);
        if (who !== 'absent') {
            return who === 'failed'
                ? `docker could not confirm ${KINDS[kind].object(name)} is gone: ${lastLine(result.stderr, result.status)}`
                : `${KINDS[kind].object(name)} is still there`;
        }
    }
    return undefined;
}

/**
 * Before the lock goes: every tracked container is removed and confirmed
 * gone, except, after a success, the preview containers meant to run on.
 * Returns what couldn't be confirmed gone (each reported, exit code 1); those
 * keep the preview's label, so `ls`, the cap and `down` see them.
 */
function settleContainers({ succeeded, say = () => {} }) {
    const left = [];
    for (const [key, entry] of active) {
        if ((succeeded && entry.persist) || (entry.kept && !cancelling)) {
            active.delete(key);
            continue;
        }
        entry.child?.kill('SIGKILL');
        const failure = removeConfirmed(entry.name, entry.kind, { settle: true });
        if (failure) {
            left.push(failure);
            console.error(`Could not confirm ${KINDS[entry.kind].object(entry.name)} is gone: ${printable(failure)}.`);
        } else {
            say(`Stopped and removed ${KINDS[entry.kind].object(entry.name)}.`);
            active.delete(key);
        }
    }
    if (left.length) {
        console.error(
            'It keeps the preview label: `pnpm preview ls` shows it as busy, and `pnpm preview down <name>` removes it.',
        );
        process.exitCode = 1;
    }
    return left;
}

/**
 * One change at a time per machine: a kernel lock (scripts/preview/lock.mjs)
 * the OS drops when this process ends, however it ends. If the lock's helper
 * dies while we hold it, the lock is gone, so the command stops at once,
 * cleaning up the containers it started.
 */
async function withLock(ctx, what, work) {
    const lock = await acquireLock(join(ctx.state, 'lock'), {
        onWait: () => log('Waiting for another preview command to finish…'),
    });
    let done = false;
    void lock.lost.then(() => {
        if (!done) {
            console.error('Lost the preview lock (its helper exited): stopping.');
            cancel('SIGTERM');
        }
    });
    let succeeded = false;
    try {
        const result = await work();
        succeeded = true;
        return result;
    } finally {
        done = true;
        settleContainers({ succeeded, say: (line) => console.error(line) });
        await lock.release();
    }
}

/**
 * SIGINT, SIGTERM, SIGHUP or a lost lock: every container this command
 * created is stopped, removed and confirmed gone, then the command exits
 * (and the kernel lock with it).
 */
function cancel(signal) {
    if (cancelling) {
        return;
    }
    cancelling = true;
    const tracked = active.size;
    const left = settleContainers({ succeeded: false, say: (line) => console.error(line) });
    if (tracked) {
        console.error('`pnpm preview ls` shows what is left; `pnpm preview down <name>` removes a half-made preview.');
    }
    process.exit(left.length ? 1 : ({ SIGINT: 130, SIGHUP: 129 }[signal] ?? 143));
}
process.on('SIGINT', () => cancel('SIGINT'));
process.on('SIGTERM', () => cancel('SIGTERM'));
process.on('SIGHUP', () => cancel('SIGHUP'));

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
    const repo = remoteRepo(ctx);
    if (target.pr !== undefined) {
        let ref = `pull/${target.pr}/head`;
        const view = gh(repo, ['pr', 'view', String(target.pr), '--json', 'headRefName,state']);
        if (view) {
            try {
                ref = JSON.parse(view).headRefName || ref;
            } catch {
                // keep pull/N/head
            }
        }
        const sha = remoteSha(remote, `refs/pull/${target.pr}/head`);
        if (!sha) {
            throw new UsageError(`${remote} has no pull request #${target.pr}.`);
        }
        git(['fetch', '--quiet', '--no-write-fetch-head', remote, `refs/pull/${target.pr}/head`]);
        return { kind: 'pr', ref, sha, pr: target.pr, repo };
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
 * prepares it runs none of the tree's code, in an image this tooling allows
 * (never one a branch names on its own): it installs a pinned corepack with
 * npm's install scripts off, and corepack fetches the pnpm the tree's
 * packageManager names (checking its hash when the spec has one). It writes
 * to a new, empty folder; the host checks that folder holds no links out of
 * it or special files, writes its own files without following links, and
 * only then moves it into place. Builds can't write here, so one preview's
 * build can't plant a tool another runs.
 */
async function prepareTools(ctx, image, pnpm, forPreview) {
    const dir = join(ctx.work, 'tools', toolsKey(image, pnpm.spec));
    if (isReady(dir)) {
        return dir;
    }
    mkdirSync(dirname(dir), { recursive: true });
    const staging = mkdtempSync(join(dirname(dir), '.staging-'));
    mkdirSync(join(staging, 'tmp'));
    log(`Preparing pnpm ${pnpm.version} for builds (once per version)…`);
    const uid = process.getuid?.() ?? 1000;
    const gid = process.getgid?.() ?? 1000;
    const key = basename(dir);
    let output = '';
    const prepared = await runContainer({
        kind: 'tools',
        name: key,
        args: toolsArgs({ key, preview: forPreview, user: `${uid}:${gid}`, image, staging, spec: pnpm.spec }),
        timeoutMs: 10 * 60_000,
        write: (chunk) => (output = `${output}${chunk}`.slice(-4000)),
    });
    if (prepared.leftover) {
        // Its container may still be writing here: keep the folder (the leftover is reported).
        throw new Error(
            `Preparing pnpm ${pnpm.version} left its container behind: ${prepared.leftover}. ${staging} is kept.`,
        );
    }
    if (prepared.code !== 0 || prepared.timedOut) {
        rmSync(staging, { recursive: true, force: true });
        throw new Error(
            `Preparing pnpm ${pnpm.version} failed (${prepared.timedOut ? 'stopped after 10 minutes' : `exit ${prepared.code}`}):\n${printable(output.trim())}`,
        );
    }
    const cli = `corepack/v1/pnpm/${pnpm.version}/bin`;
    try {
        // rm removes links themselves, never what they point to.
        rmSync(join(staging, 'tmp'), { recursive: true, force: true });
        checkTree(staging);
        if (!lstatSync(join(staging, cli, 'pnpm.cjs')).isFile()) {
            throw new Error(`${cli}/pnpm.cjs isn't a file.`);
        }
        // mkdir fails on anything already there, a link included.
        mkdirSync(join(staging, 'bin'));
        for (const tool of ['pnpm', 'pnpx']) {
            writeNew(join(staging, 'bin', tool), `#!/bin/sh\nexec node /work/tools/${cli}/${tool}.cjs "$@"\n`, 0o755);
        }
        writeNew(join(staging, '.ready'), `${pnpm.spec}\n${image}\ncorepack@${COREPACK_VERSION}\n`);
    } catch (error) {
        rmSync(staging, { recursive: true, force: true });
        throw new Error(`Preparing pnpm ${pnpm.version} failed: ${error.message}`);
    }
    rmSync(dir, { recursive: true, force: true });
    renameSync(staging, dir);
    return dir;
}

/** Whether a tools folder was finished by prepareTools: its `.ready` is a file, not a link. */
function isReady(dir) {
    try {
        return lstatSync(join(dir, '.ready')).isFile();
    } catch {
        return false;
    }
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
    log(
        printable(
            `Copying ${source.kind === 'local' ? 'the working tree' : `${source.ref} (${source.sha.slice(0, 9)})`}…`,
        ),
    );
    exportSource(source, src);
    // The tree is the branch's: its Dockerfile may only pick an allowed image,
    // and its files are read only when they are files, not links.
    let asked;
    try {
        asked = buildImageFrom(readTreeFile(src, 'Dockerfile'));
    } catch {
        asked = undefined;
    }
    const { image, allowed } = chooseImage(asked, ctx.settings.images);
    if (!allowed) {
        log(
            `The tree's Dockerfile asks for ${asked ? printable(asked) : 'no usable image'}, which this machine doesn't allow (SOCIO_PREVIEW_NODE_IMAGES): building in ${image}.`,
        );
    }
    const pnpm = pnpmSpec(readTreeFile(src, 'package.json'));
    await waitForLoad(ctx.settings);
    const tools = await prepareTools(ctx, image, pnpm, name);
    log(`Installing and building in ${image.split('@')[0]} (log: ${p.buildLog})…`);
    const uid = process.getuid?.() ?? 1000;
    const gid = process.getgid?.() ?? 1000;
    requireFree(name, 'build');
    const started = Date.now();
    // The branch's scripts run in here: its output is kept up to 64 MB, and a
    // build that runs past SOCIO_PREVIEW_BUILD_TIMEOUT is stopped.
    const out = openSync(p.buildLog, 'w');
    const built = await runContainer({
        kind: 'build',
        name,
        args: buildArgs({
            name,
            user: `${uid}:${gid}`,
            image,
            settings: ctx.settings,
            commit: source.sha.slice(0, 9),
            mounts: buildMounts({ src, app, tmp, store: p.store, tools, script: join(here, 'build-in-container.sh') }),
        }),
        timeoutMs: ctx.settings.buildTimeoutMs,
        write: cappedWriter((chunk) => writeSync(out, chunk), 64 * 1024 * 1024),
    });
    closeSync(out);
    const code = built.code;
    if (built.leftover) {
        // The build may still be running in its folders: nothing is deleted.
        throw new Error(
            `The build container couldn't be confirmed gone (${built.leftover}); ${scratch} is kept. Its log: ${p.buildLog}`,
        );
    }
    if (built.timedOut) {
        rmSync(scratch, { recursive: true, force: true });
        throw new Error(
            `The build ran past ${formatAge(ctx.settings.buildTimeoutMs)} (SOCIO_PREVIEW_BUILD_TIMEOUT) and was stopped and removed. Its log: ${p.buildLog}`,
        );
    }
    rmSync(src, { recursive: true, force: true });
    rmSync(tmp, { recursive: true, force: true });
    if (code !== 0) {
        rmSync(scratch, { recursive: true, force: true });
        const tail = printable(readFileSync(p.buildLog, 'utf8').trim().split('\n').slice(-15).join('\n'));
        throw new Error(`The build failed (exit ${code}). The end of ${p.buildLog}:\n${tail}`);
    }
    // The build ran as this user, whose umask may hide it from the preview's uid 1000.
    makeReadable(app);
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
async function startContainer(ctx, record) {
    const p = paths(ctx, record.name);
    const { appOrigin } = previewOrigins({ host: ctx.settings.host, port: record.port, publicUrl: record.publicUrl });
    const env = previewEnv(appOrigin);
    requireFree(record.name, 'run');
    let output = '';
    const envFiles = [p.secrets, ...(record.modelEnv ? [writeModelEnv(ctx, record.name, record.modelEnv)] : [])];
    // Tracked before it is launched, and launched without blocking: a signal
    // at any point, even before `docker run` returns, finds it by name and
    // label and removes it. It stays tracked until this command is done.
    const launched = await runContainer({
        kind: 'run',
        name: record.name,
        args: runArgs({
            name: record.name,
            image: record.image,
            settings: ctx.settings,
            port: record.port,
            app: p.app,
            envFiles,
            env,
        }),
        timeoutMs: 2 * 60_000,
        keep: true,
        write: (chunk) => (output = `${output}${chunk}`.slice(-2000)),
    });
    if (launched.code !== 0) {
        throw new Error(
            `Starting ${containerName(record.name)} failed (${launched.timedOut ? 'timed out' : `exit ${launched.code}`}): ${printable(output.trim())}`,
        );
    }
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
    const logs = exec('docker', ['logs', '--tail', '20', containerName(record.name)], { timeoutMs: 60_000 });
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
    throw new Error(
        `The preview didn't become healthy (${printable(state)}). Its last log lines:\n${printable(tail.trim())}`,
    );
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
        { input: `${password}\n`, quiet: true, timeoutMs: 2 * 60_000 },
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

async function seedPreview(ctx, record, account) {
    const { appOrigin } = previewOrigins({ host: ctx.settings.host, port: record.port, publicUrl: record.publicUrl });
    const call = await signIn(localBase(ctx, record.port), appOrigin, account);
    const made = await seed(call, (line) => log(printable(line)));
    log(
        printable(
            `Seeded ${made.spaces} Spaces, ${made.pages} pages${made.room ? ` and the room "${made.room}"` : ''}.`,
        ),
    );
}

/** A Docker command's result, never thrown, within two minutes. */
const dockerRaw = (args) => exec('docker', args, { timeoutMs: 2 * 60_000 });
const lastLine = (text, status) => text.trim().split('\n').at(-1) || `exit ${status}`;

/**
 * A preview's Docker objects: its run container, its build container and its
 * data volume, each found by name and owned only when it carries the
 * preview's label.
 */
const KINDS = {
    tools: {
        object: toolsContainerName,
        label: TOOLS_LABEL,
        inspect: (object) => [
            'inspect',
            '--type',
            'container',
            '--format',
            `{{index .Config.Labels "${TOOLS_LABEL}"}}`,
            object,
        ],
        remove: (object) => ['rm', '-f', object],
    },
    run: {
        object: containerName,
        label: LABEL,
        inspect: (object) => [
            'inspect',
            '--type',
            'container',
            '--format',
            `{{index .Config.Labels "${LABEL}"}}`,
            object,
        ],
        remove: (object) => ['rm', '-f', object],
    },
    build: {
        object: buildContainerName,
        label: BUILD_LABEL,
        inspect: (object) => [
            'inspect',
            '--type',
            'container',
            '--format',
            `{{index .Config.Labels "${BUILD_LABEL}"}}`,
            object,
        ],
        remove: (object) => ['rm', '-f', object],
    },
    data: {
        object: volumeName,
        label: LABEL,
        inspect: (object) => ['volume', 'inspect', '--format', `{{index .Labels "${LABEL}"}}`, object],
        remove: (object) => ['volume', 'rm', '-f', object],
    },
};

/** Whose a preview's container or volume is: absent, ours, foreign or failed (see ownership). */
function owner(name, kind) {
    const result = dockerRaw(KINDS[kind].inspect(KINDS[kind].object(name)));
    return { who: ownership(result.status, result.stderr, result.stdout, name), result };
}

/**
 * Removes one of the preview's objects when it is the preview's. Returns
 * undefined when it is gone (or never was), else why it couldn't: Docker
 * failed, or something of that name isn't this preview's and is left alone.
 */
function removeOwned(name, kind) {
    const { object, label, remove } = { ...KINDS[kind], object: KINDS[kind].object(name) };
    const { who, result } = owner(name, kind);
    if (who === 'absent') {
        return undefined;
    }
    if (who === 'foreign') {
        return `${object} exists without the label ${label}=${name}, so it isn't this preview's: not touched`;
    }
    if (who === 'failed') {
        return `docker could not inspect ${object}: ${lastLine(result.stderr, result.status)}`;
    }
    const removed = dockerRaw(remove(object));
    return removalOutcome(removed.status, removed.stderr) === 'failed'
        ? `docker ${remove(object).join(' ')}: ${lastLine(removed.stderr, removed.status)}`
        : undefined;
}

/**
 * Everything that carries the preview's label, found by listing (never by a
 * list of names): `[{ type: 'container' | 'volume', object }]`, containers
 * first. Throws when Docker can't list them, so no state is deleted then.
 */
function labeledObjects(name) {
    const filter = `label=${LABEL}=${name}`;
    const containers = dockerRaw(['ps', '-a', '--filter', filter, '--format', '{{.Names}}']);
    const volumes = dockerRaw(['volume', 'ls', '--filter', filter, '--format', '{{.Name}}']);
    for (const result of [containers, volumes]) {
        if (result.status !== 0) {
            throw new Error(
                `Docker could not list what carries ${LABEL}=${name} (${lastLine(result.stderr, result.status)}); nothing was changed.`,
            );
        }
    }
    const lines = (text) =>
        text
            .split('\n')
            .map((line) => line.trim())
            .filter(Boolean);
    return [
        ...lines(containers.stdout).map((object) => ({ type: 'container', object })),
        ...lines(volumes.stdout).map((object) => ({ type: 'volume', object })),
    ];
}

/** Whose a container or volume is, by its preview label: absent, ours, foreign or failed. */
function objectOwner(type, object, name) {
    const result = dockerRaw(
        type === 'volume'
            ? ['volume', 'inspect', '--format', `{{index .Labels "${LABEL}"}}`, object]
            : ['inspect', '--type', 'container', '--format', `{{index .Config.Labels "${LABEL}"}}`, object],
    );
    return { who: ownership(result.status, result.stderr, result.stdout, name), result };
}

/** Removes one labeled object after checking it is the preview's, and confirms it is gone. Returns why not, or undefined. */
function removeLabeled({ type, object }, name) {
    const before = objectOwner(type, object, name);
    if (before.who === 'absent') {
        return undefined;
    }
    if (before.who !== 'ours') {
        return before.who === 'foreign'
            ? `${object} no longer carries ${LABEL}=${name}: not touched`
            : `docker could not inspect ${object}: ${lastLine(before.result.stderr, before.result.status)}`;
    }
    const args = type === 'volume' ? ['volume', 'rm', '-f', object] : ['rm', '-f', object];
    const removed = dockerRaw(args);
    if (removalOutcome(removed.status, removed.stderr) === 'failed') {
        return `docker ${args.join(' ')}: ${lastLine(removed.stderr, removed.status)}`;
    }
    const after = objectOwner(type, object, name);
    return after.who === 'absent' ? undefined : `${object} is still there after removal (${after.who})`;
}

/**
 * Removes everything carrying the preview's label (containers, then
 * volumes, or only containers), each checked as the preview's and confirmed
 * gone, then lists again to confirm nothing is left. Returns the failures.
 */
function removeAllLabeled(name, { volumes = true, keep = [] } = {}) {
    let objects;
    try {
        objects = labeledObjects(name);
    } catch (error) {
        return [error.message];
    }
    const chosen = objects.filter(({ type, object }) => (volumes || type === 'container') && !keep.includes(object));
    const failures = [];
    for (const type of ['container', 'volume']) {
        for (const item of chosen.filter((entry) => entry.type === type)) {
            const failure = removeLabeled(item, name);
            if (failure) {
                failures.push(failure);
            }
        }
        if (failures.length) {
            return failures; // no volume goes while a container may still use it
        }
    }
    try {
        const left = labeledObjects(name).filter(
            ({ type, object }) => (volumes || type === 'container') && !keep.includes(object),
        );
        return left.map(({ object }) => `${object} still carries ${LABEL}=${name}`);
    } catch (error) {
        return [error.message];
    }
}

/** Throws the failures of a removal, naming the preview and what was kept. */
function throwIfFailed(name, failures, kept) {
    if (failures.length) {
        throw new Error(`Could not remove what carries preview ${name}'s label (${kept}):\n- ${failures.join('\n- ')}`);
    }
}

/**
 * Before creating something under one of the names this command uses: the
 * name must be free. Something there (a preview's leftover, or anything
 * else) stops the command; it is never reused or replaced.
 */
function requireFree(name, kind) {
    const { who, result } = owner(name, kind);
    if (who !== 'absent') {
        throw new Error(
            who === 'failed'
                ? `Docker could not check ${KINDS[kind].object(name)} (${lastLine(result.stderr, result.status)}).`
                : `${KINDS[kind].object(name)} already exists (${who === 'ours' ? 'a leftover of this preview' : "not this preview's"}): \`pnpm preview down ${name}\` removes a leftover.`,
        );
    }
}

/**
 * New keys, written only while the preview has no data volume: a volume
 * that still exists holds data encrypted with the current key, which must
 * never be replaced under it.
 */
function rotateSecrets(ctx, name) {
    // No volume with its label, whatever its name, and its own volume name free.
    if (labeledObjects(name).some(({ type }) => type === 'volume')) {
        throw new Error(`A volume carrying ${LABEL}=${name} still exists, so its keys are kept.`);
    }
    const { who, result } = owner(name, 'data');
    if (who !== 'absent') {
        throw new Error(
            who === 'failed'
                ? `Could not check ${volumeName(name)} (${lastLine(result.stderr, result.status)}); its keys are kept.`
                : `${volumeName(name)} still exists, so its keys are kept: \`pnpm preview down ${name}\` first.`,
        );
    }
    writeSecrets(ctx, name);
}

/** Creates the preview's data volume, labeled as its own; it must not exist yet. */
function createVolume(name) {
    const { who } = owner(name, 'data');
    if (who !== 'absent') {
        throw new Error(`${volumeName(name)} already exists (${who}); not reusing it.`);
    }
    docker(['volume', 'create', '--label', `${LABEL}=${name}`, volumeName(name)]);
}

/**
 * Removes a preview: its containers and volume first, then its files and
 * record. Only what carries the preview's label is removed, and Docker
 * saying something doesn't exist counts as removed. Any other failure
 * (Docker down, a volume in use, an object of that name that isn't the
 * preview's) keeps the record and files, so `down` can try again, and throws.
 */
function removeEverything(ctx, name) {
    const p = paths(ctx, name);
    // Everything carrying its label, whatever its kind or name, confirmed gone before any of its files go.
    const failures = removeAllLabeled(name);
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

/** Refuses a name an external record (a preview this command didn't make) holds. */
function refuseExternal(ctx, name) {
    if (readExternal(ctx.state).some((entry) => entry.name === name)) {
        throw new UsageError(`${name} isn't managed by pnpm preview (its record has no sha or created): left alone.`);
    }
}

function requireRecord(ctx, name) {
    refuseExternal(ctx, name);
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
    // The branch only names a working-tree preview without --name.
    const branch = target.local && !options.name ? git(['rev-parse', '--abbrev-ref', 'HEAD']).trim() : undefined;
    const name = previewName(target, { name: options.name, branch });
    const modelEnv = options['model-env'] ? checkModelEnv(options['model-env']).path : undefined;
    await withLock(ctx, `up ${name}`, async () => {
        refuseExternal(ctx, name);
        if (existsSync(join(recordsDir(ctx.state), `${name}.json`))) {
            throw new UsageError(`Preview ${name} exists: update, reset or down it.`);
        }
        // A container or volume left from an earlier preview of this name may
        // still use its folders: nothing is reused or replaced under it.
        const left = labeledObjects(name);
        if (left.length) {
            throw new UsageError(
                `Preview ${name} left ${left.map(({ object }) => object).join(', ')} behind: \`pnpm preview down ${name}\` first.`,
            );
        }
        // The names it will create must be free too (something without the label may hold one).
        for (const kind of ['run', 'build', 'data']) {
            requireFree(name, kind);
        }
        const records = readRecords(ctx.state, log);
        // Leftover containers whose record is gone count too.
        const onMachine = activePreviews(
            records.map((record) => record.name),
            labeledPreviews(),
        );
        if (onMachine.length >= ctx.settings.max) {
            throw new UsageError(
                `${onMachine.length} previews are on this machine (${onMachine.join(', ')}), the most it runs (SOCIO_PREVIEW_MAX): down or prune one first.`,
            );
        }
        const source = resolveSource(ctx, target);
        const port = await pickPort(
            ctx.settings.ports,
            [...records, ...readExternal(ctx.state)].map((record) => record.port),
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
            rotateSecrets(ctx, name);
            createVolume(name);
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
                // The PR's repository, so prune asks gh about this repository's PR #N and no other.
                ...(source.repo ? { repo: source.repo } : {}),
                updated: now,
                image: built.image,
                container: containerName(name),
                ...(publicUrl ? { publicUrl } : {}),
                ...(modelEnv ? { modelEnv } : {}),
            });
            writeRecord(ctx.state, record);
            log(`Starting ${containerName(name)} on port ${port}…`);
            await startContainer(ctx, record);
            await waitHealthy(ctx, record);
            const account = createOwner(ctx, record);
            if (!options['no-seed']) {
                await seedPreview(ctx, record, account);
            }
            printReady(ctx, record);
        } catch (error) {
            if (process.env.SOCIO_PREVIEW_KEEP_FAILED === '1') {
                // Its started container stays, to look at; build and tool containers still go, and a signal still removes it.
                const run = active.get(`run:${name}`);
                if (run?.persist) {
                    run.kept = true;
                }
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
        // Leftovers of an earlier command (a build or tool container) go first; the preview keeps running.
        throwIfFailed(
            name,
            removeAllLabeled(name, { volumes: false, keep: [containerName(name)] }),
            'Nothing was changed.',
        );
        const built = await build(ctx, name, source);
        // Every container carrying its label is gone before its app folder is replaced; the data stays.
        throwIfFailed(name, removeAllLabeled(name, { volumes: false }), 'Its app folder and data are kept.');
        swapApp(ctx, name, built);
        const next = makeRecord({
            ...record,
            ref: source.ref,
            sha: source.sha,
            image: built.image,
            updated: new Date().toISOString(),
        });
        writeRecord(ctx.state, next);
        await startContainer(ctx, next);
        await waitHealthy(ctx, next);
        log(`Preview ${name} is on ${source.sha.slice(0, 9)}, with its data: ${next.url}`);
    });
}

async function reset(ctx, name, options) {
    requireDocker();
    await withLock(ctx, `reset ${name}`, async () => {
        const record = requireRecord(ctx, name);
        // Before changing anything: the names reset will create again must
        // not be held by something that isn't this preview's.
        for (const kind of ['run', 'data']) {
            const { who, result } = owner(name, kind);
            if (who === 'foreign' || who === 'failed') {
                throw new Error(
                    `Not resetting ${name}: ${KINDS[kind].object(name)} is ${who === 'foreign' ? "not this preview's" : `unreadable (${lastLine(result.stderr, result.status)})`}. Nothing was changed.`,
                );
            }
        }
        // Everything carrying its label: containers first (any kind), then volumes.
        throwIfFailed(name, removeAllLabeled(name, { volumes: false }), 'Its data and keys are kept.');
        throwIfFailed(
            name,
            removeAllLabeled(name),
            `Its data and keys are kept; \`pnpm preview update ${name}\` starts it again on them.`,
        );
        rotateSecrets(ctx, name);
        createVolume(name);
        const next = makeRecord({ ...record, updated: new Date().toISOString() });
        writeRecord(ctx.state, next);
        await startContainer(ctx, next);
        await waitHealthy(ctx, next);
        const account = createOwner(ctx, next);
        if (!options['no-seed']) {
            await seedPreview(ctx, next, account);
        }
        printReady(ctx, next);
    });
}

async function down(ctx, name) {
    await withLock(ctx, `down ${name}`, async () => {
        refuseExternal(ctx, name);
        const known = !!readRecord(ctx.state, name);
        const p = paths(ctx, name);
        const leftovers =
            [p.dir, p.secrets, p.credentials].some((path) => existsSync(path)) || labeledObjects(name).length > 0;
        if (!known && !leftovers) {
            throw new UsageError(`No preview "${name}" here: \`pnpm preview ls\` lists them.`);
        }
        removeEverything(ctx, name);
        log(`Removed preview ${name}: everything carrying its label, and its files.`);
        // Not found by name, never removed by name: say what holds one of its names without its label.
        for (const kind of ['run', 'build', 'data']) {
            if (owner(name, kind).who === 'foreign') {
                console.error(`${KINDS[kind].object(name)} exists without ${LABEL}=${name}: left alone.`);
            }
        }
    });
}

/** Each labeled container's state by preview name, or undefined when Docker can't say. */
function states() {
    const out = docker(
        ['ps', '-a', '--filter', `label=${LABEL}`, '--format', `{{.Label "${LABEL}"}}\t{{.Names}}\t{{.State}}`],
        { allowFail: true },
    );
    return out === undefined ? undefined : previewStates(out);
}

function ls(ctx, options) {
    const records = readRecords(ctx.state, log);
    let running = states();
    if (!running) {
        // Not "missing": Docker didn't answer, so the states are unknown, and ls says so by its exit code.
        console.error('Docker did not answer: container states are unknown.');
        process.exitCode = 1;
        running = new Map();
    }
    const unknown = process.exitCode === 1;
    const rows = records.map((record) => ({
        ...record,
        state: running.get(record.name) ?? (unknown ? 'unknown' : 'missing'),
    }));
    const orphans = [...running.keys()].filter((name) => !records.some((record) => record.name === name));
    if (orphans.length) {
        // On stderr, so `ls --json` stays JSON. They count against SOCIO_PREVIEW_MAX.
        console.error(
            `Containers without a record, a preview being made or one left behind (\`pnpm preview down <name>\` removes leftovers): ${printable(orphans.map((name) => `${name} [${running.get(name)}]`).join(', '))}`,
        );
    }
    // Previews this command didn't make: listed, never counted, changed or removed.
    const external = readExternal(ctx.state);
    if (options.json) {
        log(JSON.stringify([...rows, ...external.map((entry) => ({ ...entry, state: 'external' }))], null, 2));
        return;
    }
    if (!rows.length && !external.length) {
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
        ...external.map((entry) => [entry.name, '-', '-', 'external', '-', printable(entry.url)]),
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

/**
 * The container's output, through printable() (the preview runs the
 * branch's code, which may print escape sequences, OSC 52 clipboard writes
 * included), in follow mode too, within a time limit (a day when following).
 */
async function logs(name, options) {
    requireDocker();
    const args = [
        'logs',
        ...(options.follow ? ['--follow'] : []),
        ...(options.tail ? ['--tail', options.tail] : []),
        containerName(name),
    ];
    const child = spawn('docker', args, { stdio: ['ignore', 'pipe', 'pipe'] });
    for (const [from, to] of [
        [child.stdout, process.stdout],
        [child.stderr, process.stderr],
    ]) {
        const decoder = new StringDecoder('utf8');
        from.on('data', (chunk) => to.write(printable(decoder.write(chunk))));
        from.on('end', () => to.write(printable(decoder.end())));
    }
    const timer = setTimeout(() => child.kill('SIGKILL'), options.follow ? 24 * 3_600_000 : 5 * 60_000);
    const status = await new Promise((done) => {
        child.on('error', () => done(1));
        child.on('close', (code) => done(code ?? 1));
    });
    clearTimeout(timer);
    process.exitCode = status === 0 ? 0 : 1;
}

/**
 * GitHub's state of each PR preview's PR (OPEN, MERGED, CLOSED), by prKey,
 * asked of the repository stored in its record. A record without one (made
 * before records had it, or from a remote that isn't GitHub) is left out,
 * and so pruned by age only.
 */
function prStates(records) {
    const result = new Map();
    for (const record of records) {
        if (record.pr === null || typeof record.repo !== 'string') {
            continue;
        }
        const out = gh(record.repo, ['pr', 'view', String(record.pr), '--json', 'state', '--jq', '.state'])?.trim();
        if (out && /^(OPEN|MERGED|CLOSED)$/.test(out)) {
            result.set(prKey(record), out);
        }
    }
    return result;
}

async function prune(ctx, options) {
    const ttlMs = options.ttl ? parseDuration(options.ttl) : ctx.settings.ttlMs;
    const records = readRecords(ctx.state, log);
    const prPreviews = records.filter((record) => record.pr !== null);
    let states = new Map();
    if (prPreviews.length && !options['no-gh']) {
        if (has('gh')) {
            states = prStates(prPreviews);
            const unknown = prPreviews.filter((record) => typeof record.repo !== 'string');
            if (unknown.length) {
                log(
                    `No repository recorded for ${unknown.map((record) => record.name).join(', ')}: pruned by age only.`,
                );
            }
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
            await withLock(ctx, `prune ${record.name}`, async () => {
                // Again, under the lock: the preview may have changed while prune waited.
                const check = recheckPrunable(record, readRecord(ctx.state, record.name), {
                    now: Date.now(),
                    ttlMs,
                    prStates: states,
                });
                if (check.skip) {
                    log(`Kept ${record.name}: ${check.skip}.`);
                    return;
                }
                removeEverything(ctx, record.name);
                log(`Removed ${record.name}: ${check.reason} (chosen as: ${reason}).`);
            });
        } catch (error) {
            console.error(printable(error.message));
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
    // Messages can carry text from the branch's app or build: printed without control characters.
    const message = printable(error.message);
    console.error(error instanceof UsageError ? `${message}\n(pnpm preview help shows the commands.)` : message);
    process.exit(error instanceof UsageError ? 2 : 1);
});
