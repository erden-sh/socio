/**
 * Runs `erden check` on a project's files, in a process of its own with no
 * network (confine.ts), none of the server's environment, and limits on time,
 * memory and output. Its files are in a temporary folder that is removed
 * whatever happens. One check runs at a time.
 *
 * It answers one of four:
 * - `passed` and `failed`: Erden read the project and said so.
 * - `busy`: too many wait. Try again.
 * - `unavailable`: Erden isn't here or doesn't work here, whoever asks.
 *
 * A project must not be able to pass for the last: a caller may let someone go
 * on without a check then. So when a run ends in any way but an answer (too
 * slow, too big, a crash), a project known to be good is checked. If that one
 * passes, Erden works, the files are at fault, and the answer is `failed`.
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
    message: string;
}
export type Unavailable = 'missing' | 'unconfined' | 'broken' | 'closed';
export type ErdenAnswer =
    | { status: 'passed' }
    | { status: 'failed'; problems: ErdenProblem[] }
    | { status: 'busy' }
    | { status: 'unavailable'; reason: Unavailable };

export interface RunnerOptions {
    /** The `erden` program; by default the installed package's. */
    bin?: string;
    /** For one check, with its lock. */
    timeoutMs?: number;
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

/** The installed package's program for this machine, found from `@erden-sh/cli`, whose own dependency it is. */
export function erdenBin(): string | undefined {
    try {
        // The platform's package is beside `@erden-sh/cli` itself, wherever a package manager put that.
        const cli = realpathSync(findPackageJSON('@erden-sh/cli', import.meta.url)!);
        const platform = findPackageJSON(`@erden-sh/cli-${process.platform}-${process.arch}`, cli);
        return platform && join(dirname(platform), 'bin', 'erden');
    } catch {
        return undefined;
    }
}

/** How one run ended: its exit status and what it printed, or why there is none. */
type Ran = { code: number | null; stdout: string } | 'timeout' | 'output';

export class ErdenRunner {
    private running = false;
    private waiting: Array<(go: boolean) => void> = [];
    private child?: ChildProcess;
    private closed = false;
    private swept?: Promise<void>;
    private logged?: { reason: Unavailable; at: number };

    constructor(private options: RunnerOptions = {}) {}

    async check(files: ProjectFiles): Promise<ErdenAnswer> {
        if (!(await this.slot())) {
            return this.closed ? this.unavailable('closed') : { status: 'busy' };
        }
        try {
            const answer = await this.once(files);
            if (answer !== 'none') {
                return answer;
            }
            const good = await this.once(
                metricsProject([], { prefix: 'known', metrics: 'https://example.invalid/known#' }),
            );
            if (good !== 'none' && good.status === 'passed') {
                return { status: 'failed', problems: [{ message: 'Erden couldn’t read this project.' }] };
            }
            return good !== 'none' && good.status === 'unavailable' ? good : this.unavailable('broken');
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
        if (reason !== 'closed' && (this.logged?.reason !== reason || now - this.logged.at > STALE_MS)) {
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
    private async once(files: ProjectFiles): Promise<ErdenAnswer | 'none'> {
        const bin = this.options.bin ?? erdenBin();
        if (!bin) {
            return this.unavailable('missing');
        }
        const entries = Object.entries(files);
        if (entries.some(([name]) => !/^[a-z0-9][a-z0-9._-]{0,99}$/.test(name))) {
            throw new Error('A project’s files are in one folder, under plain names.');
        }
        if (entries.reduce((sum, [, text]) => sum + Buffer.byteLength(text), 0) > MAX_FILES_BYTES) {
            return { status: 'failed', problems: [{ message: 'This project is too big to check.' }] };
        }
        // Erden refuses a folder behind a link, and a manifest whose mode isn't exactly 0644, whatever the server's umask.
        const tmp = await realpath(this.options.tmp ?? tmpdir());
        await (this.swept ??= this.sweep(tmp));
        const dir = await mkdtemp(join(tmp, FOLDER));
        try {
            const [home, project] = [join(dir, 'home'), join(dir, 'project')];
            await mkdir(home);
            await mkdir(project);
            for (const [name, text] of entries) {
                await writeFile(join(project, name), text);
                await chmod(join(project, name), 0o644);
            }
            const deadline = performance.now() + (this.options.timeoutMs ?? 15_000);
            // The lock a check needs. The project names no dependency, so nothing is looked for.
            for (const command of ['install', 'check']) {
                const ran = await this.run([bin, command, project, '--offline', '--json'], home, deadline);
                if (this.closed) {
                    return this.unavailable('closed');
                }
                if (typeof ran === 'object' && (ran.code === UNCONFINED || ran.code === NO_PROGRAM)) {
                    return this.unavailable(ran.code === UNCONFINED ? 'unconfined' : 'missing');
                }
                const answer = command === 'check' && typeof ran === 'object' ? answerOf(ran) : undefined;
                if (answer) {
                    return answer;
                }
                if (typeof ran !== 'object' || ran.code !== 0) {
                    return 'none';
                }
            }
            return 'none';
        } finally {
            await rm(dir, { recursive: true, force: true }).catch(() => undefined);
        }
    }

    private run(command: string[], home: string, deadline: number): Promise<Ran> {
        const start = confined(command, LIMITS);
        if (!start) {
            return Promise.resolve({ code: UNCONFINED, stdout: '' });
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
            let ended: Ran | undefined;
            const end = (how: Ran) => {
                ended ??= how;
                this.stop();
            };
            const timer = setTimeout(() => end('timeout'), Math.max(0, deadline - performance.now()));
            child.stdout.on('data', (chunk: Buffer) => {
                size += chunk.length;
                if (size > (this.options.maxOutput ?? 4 << 20)) {
                    end('output');
                } else {
                    chunks.push(chunk);
                }
            });
            // Anything it left running goes with it, before `close` waits for its output to end.
            child.once('exit', () => this.stop());
            child.once('error', () => {
                clearTimeout(timer);
                this.child = undefined;
                // No `prlimit` here: nothing to hold it with.
                resolve({ code: UNCONFINED, stdout: '' });
            });
            child.once('close', (code) => {
                clearTimeout(timer);
                this.child = undefined;
                resolve(ended ?? { code, stdout: Buffer.concat(chunks).toString('utf8') });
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

interface Report {
    outcome?: unknown;
    stages?: Record<
        string,
        { status?: unknown; details?: { findings?: Array<{ focus?: unknown; message?: unknown }> } | null }
    >;
}

/** What a finished check says; undefined when it isn't Erden's report. */
function answerOf({ code, stdout }: { code: number | null; stdout: string }): ErdenAnswer | undefined {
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
        ...(typeof finding.focus === 'string' ? { about: finding.focus.slice(0, 500) } : {}),
        message: String(finding.message).slice(0, 500),
    }));
    for (const [stage, { status }] of Object.entries(report.stages ?? {})) {
        if (status === 'failed' && !(stage === 'shacl' && problems.length)) {
            problems.push({ message: `Erden’s ${stage} check failed.` });
        }
    }
    return { status: 'failed', problems };
}
