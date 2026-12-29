/**
 * Runs `erden check` on a project's files, in a process of its own with no
 * network (confine.ts), none of the server's environment, and limits on time,
 * memory and output. Its files are in a temporary folder that is removed
 * whatever happens. One check runs at a time.
 *
 * What fits in its 10 seconds: 1,000 metrics under Socio's rules, a fifth of
 * them ratios, take 2 to 3, and 2,000 a little longer. It is the rules that
 * decide it, not the size alone: one badly written query takes longer than that
 * on 500 metrics.
 *
 * For whoever adds layers from a registry: Erden runs as the server's own user,
 * so it can read what the server can. That is accepted only while Socio
 * writes the manifest and nothing here is fetched, linked or imported. Give it
 * a user or a container of its own before a file from outside reaches it.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { findPackageJSON } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { confined, NO_PROGRAM, UNCONFINED } from './confine.js';
import { metricsProject, type ProjectFiles } from './project.js';

export interface ErdenProblem {
    /** What it is about, as an IRI; absent when it is the whole project. */
    about?: string;
    /** The property it is about, and the rule it breaks, as IRIs. */
    path?: string;
    rule?: string;
    message: string;
}
export type Unavailable = 'missing' | 'unconfined' | 'broken';

/**
 * What a check says, and the one rule for whoever waits on it to publish:
 * - `passed`: go on.
 * - `failed`: refuse, with the problems. Also for a project Erden gave no answer
 *   on (too slow, too big, a crash) while it passes one known to be good: Erden
 *   works, so the files are at fault.
 * - `busy`: too many wait, or the server is stopping. Refuse, and ask the person
 *   to try again: anyone can fill a queue.
 * - `unavailable`: Erden isn't here, can't be shut in, or fails the known good
 *   project too. Go on without it: Socio's own checks stand, and a broken extra
 *   program must not stop a workspace. Nothing in a project can lead here.
 */
export type ErdenAnswer =
    | { status: 'passed' }
    | { status: 'failed'; problems: ErdenProblem[] }
    | { status: 'busy' }
    | { status: 'unavailable'; reason: Unavailable };

export interface RunnerOptions {
    /** The `erden` program; by default the installed package's. */
    bin?: string;
    /** For the project, with its lock. */
    timeoutMs?: number;
    /** For the known good project after it, whatever the first one used: the two together are the longest a turn takes. */
    goodTimeoutMs?: number;
    /** What it may print. */
    maxOutput?: number;
    /** Checks that may wait, and for how long. */
    maxWaiting?: number;
    waitMs?: number;
    /** Where the temporary folders go. */
    tmp?: string;
    /** For whoever runs the server: why checks can't run. */
    log?: (line: string) => void;
}

const FOLDER = 'socio-erden-';
/** A folder this old is a dead server's: another release may be running beside this one. */
const STALE_MS = 3_600_000;
const LIMITS = { memory: 1 << 30, cpuSeconds: 30, fileBytes: 32 << 20 };
const MAX_FILES_BYTES = 4 << 20;
const MAX_PROBLEMS = 100;

/** The package with this machine's build: Erden has one for each of Linux's two C libraries. */
export const erdenPackage = (platform: string, arch: string, glibc: boolean) =>
    `@erden-sh/cli-${platform}-${arch}${platform === 'linux' && !glibc ? '-musl' : ''}`;

/** Whether this Node runs on glibc, as `@erden-sh/cli` itself tells. */
const onGlibc = () =>
    (process.report.getReport() as { header?: { glibcVersionRuntime?: string } }).header?.glibcVersionRuntime !==
    undefined;

/** The installed package's program for this machine, found from `@erden-sh/cli`, whose own dependency it is. */
let found: string | undefined;
export function erdenBin(): string | undefined {
    if (found) {
        return found;
    }
    try {
        // The platform's package is beside `@erden-sh/cli` itself, wherever a package manager put that.
        const cli = realpathSync(findPackageJSON('@erden-sh/cli', import.meta.url)!);
        const platform = findPackageJSON(erdenPackage(process.platform, process.arch, onGlibc()), cli);
        return (found = platform && join(dirname(platform), 'bin', 'erden'));
    } catch {
        return undefined;
    }
}

/** How a run ended: its exit status, null when it was stopped, and what it printed. */
interface Ran {
    code: number | null;
    stdout: string;
}

export class ErdenRunner {
    private running = false;
    private waiting: Array<(go: boolean) => void> = [];
    private child?: ChildProcess;
    private closed = false;
    private swept?: Promise<void>;
    private logged?: { reason: Unavailable; at: number };

    constructor(private options: RunnerOptions = {}) {}

    async check(files: ProjectFiles): Promise<ErdenAnswer> {
        if (Object.keys(files).some((name) => !/^[a-z0-9][a-z0-9._-]{0,99}$/.test(name))) {
            throw new Error('A project’s files are in one folder, under plain names.');
        }
        if (Object.values(files).reduce((sum, text) => sum + Buffer.byteLength(text), 0) > MAX_FILES_BYTES) {
            return { status: 'failed', problems: [{ message: 'This project is too big to check.' }] };
        }
        if (!(await this.slot())) {
            return { status: 'busy' };
        }
        try {
            let answer = await this.once(files, this.options.timeoutMs ?? 10_000);
            if (answer === 'none' && !this.closed) {
                const known = metricsProject([], { prefix: 'known', metrics: 'https://example.invalid/known#' });
                const good = await this.once(known, this.options.goodTimeoutMs ?? 10_000);
                if (good === 'none' || good.status === 'failed') {
                    answer = this.unavailable('broken');
                } else if (good.status === 'passed') {
                    answer = { status: 'failed', problems: [{ message: 'Erden couldn’t read this project.' }] };
                } else {
                    answer = good;
                }
            }
            return this.closed || answer === 'none' ? { status: 'busy' } : answer;
        } finally {
            this.running = false;
            this.waiting.shift()?.(true);
        }
    }

    /** Stops the check that runs and refuses the rest. */
    close() {
        this.closed = true;
        this.stop();
        for (const go of this.waiting.splice(0)) {
            go(false);
        }
    }

    private unavailable(reason: Unavailable): ErdenAnswer {
        const now = Date.now();
        if (this.logged?.reason !== reason || now - this.logged.at > STALE_MS) {
            this.logged = { reason, at: now };
            const why = {
                missing: 'the erden program isn’t installed on this server',
                unconfined: 'its network couldn’t be shut off on this server',
                broken: 'erden doesn’t work on this server',
            }[reason];
            this.options.log?.(`Erden checks can't run: ${why}.`);
        }
        return { status: 'unavailable', reason };
    }

    /** This check's turn; false when too many wait, or it waited too long. */
    private slot(): Promise<boolean> {
        if (this.closed || (this.running && this.waiting.length >= (this.options.maxWaiting ?? 8))) {
            return Promise.resolve(false);
        }
        if (!this.running) {
            this.running = true;
            return Promise.resolve(true);
        }
        return new Promise((resolve) => {
            const go = (mine: boolean) => {
                clearTimeout(timer);
                this.running ||= mine;
                resolve(mine);
            };
            const timer = setTimeout(() => {
                this.waiting.splice(this.waiting.indexOf(go), 1);
                resolve(false);
            }, this.options.waitMs ?? 20_000);
            this.waiting.push(go);
        });
    }

    /** One check in a folder of its own; `none` when Erden gave no answer. */
    private async once(files: ProjectFiles, timeoutMs: number): Promise<ErdenAnswer | 'none'> {
        const bin = this.options.bin ?? erdenBin();
        if (!bin) {
            return this.unavailable('missing');
        }
        const deadline = performance.now() + timeoutMs;
        let dir: string | undefined;
        try {
            // Erden refuses a folder behind a link, and a manifest whose mode isn't exactly 0644, whatever the server's umask.
            const tmp = await realpath(this.options.tmp ?? tmpdir());
            await (this.swept ??= this.sweep(tmp));
            dir = await mkdtemp(join(tmp, FOLDER));
            const [home, project] = [join(dir, 'home'), join(dir, 'project')];
            await mkdir(home);
            await mkdir(project);
            for (const [name, text] of Object.entries(files)) {
                await writeFile(join(project, name), text);
                await chmod(join(project, name), 0o644);
            }
            const run = (command: string) => this.run([bin, command, project, '--offline', '--json'], home, deadline);
            // It writes the lock a check needs. The project names no dependency, so nothing is looked for.
            let ran = await run('install');
            if (ran.code === 0) {
                ran = await run('check');
                const answer = answerOf(ran);
                if (answer) {
                    return answer;
                }
            }
            return ran.code === UNCONFINED || ran.code === NO_PROGRAM
                ? this.unavailable(ran.code === UNCONFINED ? 'unconfined' : 'missing')
                : 'none';
        } catch {
            // No room for the files, say: the known good project tells whose trouble it is.
            return 'none';
        } finally {
            if (dir) {
                await rm(dir, { recursive: true, force: true }).catch(() => undefined);
            }
        }
    }

    private run(command: string[], home: string, deadline: number): Promise<Ran> {
        const start = confined(command, LIMITS);
        if (!start) {
            return Promise.resolve({ code: UNCONFINED, stdout: '' });
        }
        if (this.closed) {
            return Promise.resolve({ code: null, stdout: '' });
        }
        return new Promise((resolve) => {
            const child = spawn(...start, {
                cwd: home,
                // Never the server's environment: it holds the platform's secrets.
                env: {
                    PATH: '/usr/bin:/bin',
                    HOME: home,
                    TMPDIR: home,
                    LANG: 'C.UTF-8',
                    DO_NOT_TRACK: '1',
                    ERDEN_TELEMETRY_DISABLED: '1',
                    ERDEN_NO_UPDATE_NOTIFIER: '1',
                    ERDEN_REASONER_MAX_MEMORY_BYTES: String(LIMITS.memory),
                },
                // A group of its own, so that all it started is stopped with it.
                detached: true,
                stdio: ['ignore', 'pipe', 'ignore'],
            });
            this.child = child;
            const chunks: Buffer[] = [];
            let size = 0;
            let stopped = false;
            const end = () => {
                stopped = true;
                this.stop();
            };
            const timer = setTimeout(end, Math.max(0, deadline - performance.now()));
            child.stdout.on('data', (chunk: Buffer) => {
                size += chunk.length;
                if (size > (this.options.maxOutput ?? 4 << 20)) {
                    end();
                } else {
                    chunks.push(chunk);
                }
            });
            // Anything it left running goes with it, before `close` waits for its output to end.
            child.once('exit', () => this.stop());
            child.once('error', (error: NodeJS.ErrnoException) => {
                clearTimeout(timer);
                this.child = undefined;
                // No `prlimit` here: nothing to hold it with.
                resolve({ code: error.code === 'ENOENT' ? UNCONFINED : null, stdout: '' });
            });
            child.once('close', (code) => {
                clearTimeout(timer);
                this.child = undefined;
                resolve({ code: stopped ? null : code, stdout: Buffer.concat(chunks).toString('utf8') });
            });
        });
    }

    /** Kills the running check and all it started. */
    private stop() {
        const pid = this.child?.pid;
        if (pid !== undefined) {
            try {
                process.kill(-pid, 'SIGKILL');
            } catch {
                // All gone already.
            }
        }
    }

    /** Removes the folders a server that died left behind. */
    private async sweep(tmp: string) {
        const names = await readdir(tmp).catch(() => []);
        for (const name of names.filter((n) => n.startsWith(FOLDER))) {
            const path = join(tmp, name);
            const made = await stat(path).catch(() => undefined);
            if (made && Date.now() - made.mtimeMs > STALE_MS) {
                await rm(path, { recursive: true, force: true }).catch(() => undefined);
            }
        }
    }
}

type Finding = Partial<Record<'focus' | 'path' | 'shape' | 'message', unknown>>;
interface Report {
    outcome?: unknown;
    stages?: Record<string, { status?: unknown; details?: { findings?: Finding[] } | null }>;
}

const text = (key: 'about' | 'path' | 'rule', value: unknown) =>
    typeof value === 'string' ? { [key]: value.slice(0, 500) } : {};

/** What a finished check says; undefined when it isn't Erden's report. */
function answerOf({ code, stdout }: Ran): ErdenAnswer | undefined {
    let report: Report;
    try {
        report = JSON.parse(stdout) as Report;
    } catch {
        return undefined;
    }
    if (code === 0 && report?.outcome === 'passed') {
        return { status: 'passed' };
    }
    if (code !== 1 || report?.outcome !== 'failed') {
        return undefined;
    }
    const problems = (report.stages?.shacl?.details?.findings ?? []).slice(0, MAX_PROBLEMS).map((finding) => ({
        ...text('about', finding.focus),
        ...text('path', finding.path),
        ...text('rule', finding.shape),
        message: String(finding.message).slice(0, 500),
    }));
    for (const [stage, { status }] of Object.entries(report.stages ?? {})) {
        if (status === 'failed' && !(stage === 'shacl' && problems.length)) {
            problems.push({ message: `Erden’s ${stage} check failed.` });
        }
    }
    return { status: 'failed', problems };
}
