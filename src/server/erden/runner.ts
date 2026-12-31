/**
 * Runs `erden check` on a project's files, in a process of its own with no
 * network (confine.ts), none of the server's environment, and limits on time,
 * memory and output. Its files are in a temporary folder that is removed
 * whatever happens. One check runs at a time.
 *
 * What fits in its 10 seconds: 1,000 metrics under Socio's rules, a fifth of
 * them ratios, take 2 to 3, and 2,000 a little longer. It is the rules that
 * decide it, not the size alone: one badly written query takes longer than that
 * on 500 metrics. Of a project people write, 8,000 simple things (500 KB) take 4,
 * and Erden itself refuses 10,000: with its memory setting below, it takes no
 * bigger request. A chain of 300 classes, each under the one before, takes too long.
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
import type { ErdenAnswer, ErdenProblem, Unavailable } from './contract.js';
import { lastName } from './names.js';
import { metricsProject, type ProjectFiles } from './project.js';
import { filesNames } from './reader.js';

export interface RunnerOptions {
    /** The `erden` program; by default the installed package's. */
    bin?: string;
    /** For the project, with its lock. */
    timeoutMs?: number;
    /** For the known good project after it, whatever the first one used: the two together are the longest a turn takes. */
    goodTimeoutMs?: number;
    /** What it may print. */
    maxOutput?: number;
    /** Checks that may wait, how many of those places only urgent ones take, and for how long. */
    maxWaiting?: number;
    keptForUrgent?: number;
    waitMs?: number;
    /** Where the temporary folders go. */
    tmp?: string;
    /** Which of some names a project's files know; nothing when nobody can say in time. */
    names?: (files: ProjectFiles, names: readonly string[]) => Promise<ReadonlySet<string> | undefined>;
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
    stderr: string;
}
/** With what Erden said, for the notes. */
type Answered = ErdenAnswer & { report?: Report };
type Names = NonNullable<RunnerOptions['names']>;

interface NoAnswer {
    status: 'none';
    problem?: ErdenProblem;
}
const UNFINISHED: ErdenAnswer = {
    status: 'failed',
    unfinished: true,
    problems: [{ message: 'Erden couldn’t finish checking this project.' }],
};

interface Waiting {
    urgent: boolean;
    go: (mine: boolean) => void;
}

export class ErdenRunner {
    private running = false;
    private waiting: Waiting[] = [];
    private child?: ChildProcess;
    private closed = false;
    private swept?: Promise<void>;
    private logged?: { reason: Unavailable; at: number };

    constructor(private options: RunnerOptions = {}) {}

    /**
     * `urgent` is for a publish: short, with a person waiting for it. It goes
     * before every check that isn't, but for the one that runs. Such a check may
     * lose its place, and is then `busy`. With `notes`, also what Erden passed over.
     */
    async check(files: ProjectFiles, { urgent = false, notes = false } = {}): Promise<ErdenAnswer> {
        if (Object.keys(files).some((name) => !/^[a-z0-9][a-z0-9._-]{0,99}$/.test(name))) {
            throw new Error('A project’s files are in one folder, under plain names.');
        }
        if (Object.values(files).reduce((sum, text) => sum + Buffer.byteLength(text), 0) > MAX_FILES_BYTES) {
            return UNFINISHED;
        }
        const { report, ...answer } = await this.turn(files, urgent);
        // The next check needn't wait for the notes: other readings may come before theirs.
        if (!notes || !report || (answer.status !== 'passed' && answer.status !== 'failed')) {
            return answer;
        }
        const names = this.options.names ?? filesNames;
        const all = await notesOf(report, files, names, answer.status === 'failed' ? answer.problems : []);
        return all.length ? { ...answer, notes: all } : answer;
    }

    private async turn(files: ProjectFiles, urgent: boolean): Promise<Answered> {
        if (!(await this.slot(urgent))) {
            return { status: 'busy' };
        }
        try {
            let answer = await this.once(files, this.options.timeoutMs ?? 10_000);
            if (answer.status === 'none' && !this.closed) {
                const known = metricsProject([], { prefix: 'known', metrics: 'https://example.invalid/known#' });
                const good = await this.once(known, this.options.goodTimeoutMs ?? 10_000);
                if (good.status === 'none' || good.status === 'failed') {
                    answer = this.unavailable('broken');
                } else if (good.status === 'passed') {
                    answer = answer.problem ? { status: 'failed', problems: [answer.problem] } : UNFINISHED;
                } else {
                    answer = good;
                }
            }
            if (this.closed || answer.status === 'none') {
                return { status: 'busy' };
            }
            return answer;
        } finally {
            this.running = false;
            this.waiting.shift()?.go(true);
        }
    }

    /** Whether the program is here, on a system it can be shut in on. Only a check says whether it works. */
    installed(): boolean {
        return !!(this.options.bin ?? erdenBin()) && !!confined([], LIMITS);
    }

    /** Stops the check that runs and refuses the rest. */
    close() {
        this.closed = true;
        this.stop();
        for (const { go } of this.waiting.splice(0)) {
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
                unknown: `erden’s report isn’t ${REPORT}, the one this server reads`,
            }[reason];
            this.options.log?.(`Erden checks can't run: ${why}.`);
        }
        return { status: 'unavailable', reason };
    }

    /** This check's turn; false when too many wait, or it waited too long. */
    private slot(urgent: boolean): Promise<boolean> {
        if (this.closed) {
            return Promise.resolve(false);
        }
        if (!this.running) {
            this.running = true;
            return Promise.resolve(true);
        }
        const { maxWaiting = 8, keptForUrgent = 3 } = this.options;
        // The urgent ones wait first, so the others are the last ones.
        const others = this.waiting.filter((one) => !one.urgent).length;
        const full = this.waiting.length >= maxWaiting;
        if (urgent ? full && !others : full || others >= maxWaiting - keptForUrgent) {
            return Promise.resolve(false);
        }
        if (full) {
            this.waiting.pop()!.go(false);
        }
        return new Promise((resolve) => {
            const go = (mine: boolean) => {
                clearTimeout(timer);
                this.running ||= mine;
                resolve(mine);
            };
            const timer = setTimeout(() => {
                this.waiting.splice(this.waiting.indexOf(one), 1);
                resolve(false);
            }, this.options.waitMs ?? 20_000);
            const one = { urgent, go };
            const before = this.waiting.filter((waits) => waits.urgent).length;
            this.waiting.splice(urgent ? before : this.waiting.length, 0, one);
        });
    }

    /** One check in a folder of its own; `none` when Erden gave no answer, with what it couldn't read if it said. */
    private async once(files: ProjectFiles, timeoutMs: number): Promise<Answered | NoAnswer> {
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
                // Never taken for a fault in the files: a newer Erden may say it another way.
                if (isUnknownReport(ran)) {
                    return this.unavailable('unknown');
                }
                const answer = answerOf(ran);
                if (answer) {
                    return answer;
                }
            }
            return ran.code === UNCONFINED || ran.code === NO_PROGRAM
                ? this.unavailable(ran.code === UNCONFINED ? 'unconfined' : 'missing')
                : { status: 'none', ...refusalOf(ran) };
        } catch {
            // No room for the files, say: the known good project tells whose trouble it is.
            return { status: 'none' };
        } finally {
            if (dir) {
                await rm(dir, { recursive: true, force: true }).catch(() => undefined);
            }
        }
    }

    private run(command: string[], home: string, deadline: number): Promise<Ran> {
        const start = confined(command, LIMITS);
        if (!start) {
            return Promise.resolve({ code: UNCONFINED, stdout: '', stderr: '' });
        }
        if (this.closed) {
            return Promise.resolve({ code: null, stdout: '', stderr: '' });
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
                stdio: ['ignore', 'pipe', 'pipe'],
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
            // Why it gave up: one short report. The rest is read, so that it never waits, and dropped.
            let stderr = '';
            child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
                stderr = (stderr + chunk).slice(0, 64_000);
            });
            // Anything it left running goes with it, before `close` waits for its output to end.
            child.once('exit', () => this.stop());
            child.once('error', (error: NodeJS.ErrnoException) => {
                clearTimeout(timer);
                this.child = undefined;
                // No `prlimit` here: nothing to hold it with.
                resolve({ code: error.code === 'ENOENT' ? UNCONFINED : null, stdout: '', stderr });
            });
            child.once('close', (code) => {
                clearTimeout(timer);
                this.child = undefined;
                resolve({ code: stopped ? null : code, stdout: Buffer.concat(chunks).toString('utf8'), stderr });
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

type Finding = Partial<Record<'focus' | 'path' | 'shape' | 'message' | 'value', unknown>>;
/** One rule, what it is about, and how much of that there is. */
type Target = Partial<Record<'shape' | 'targetKind' | 'targetTerm' | 'targetCount', unknown>>;
interface Stage {
    status?: unknown;
    failureCodes?: unknown[];
}
/** The form of Erden's report that is read here. */
const REPORT = 'erden.check-report/v1';
interface Report {
    schema?: unknown;
    outcome?: unknown;
    undeclaredAnnotationProperties?: Array<{ property?: unknown; firstUse?: { file?: unknown; line?: unknown } }>;
    stages?: Record<string, Stage> & {
        shacl?: Stage & {
            details?: {
                findings?: Finding[];
                selfTest?: Array<{ fired?: unknown; shape?: unknown }>;
                shapes?: Target[];
            } | null;
        };
        core?: Stage & {
            borrowedTerms?: { missing?: unknown[]; declared?: unknown[] };
            propertyDomainRange?: { findings?: Array<{ property?: unknown; missing?: unknown }> };
        };
    };
}

const text = (key: 'about' | 'path' | 'rule', value: unknown) =>
    typeof value === 'string' ? { [key]: value.slice(0, 500) } : {};
/** The most of a value that is shown, and that is looked for in the files. */
const [SHOWN, SOUGHT] = [200, 20_000];
const ESCAPES: Record<string, string> = { t: '\t', b: '\b', n: '\n', r: '\r', f: '\f' };
/** The value Erden found. A rule about the thing itself, not one of its properties, has that thing there. */
function valueOf({ value, path, focus }: Finding): Pick<ErdenProblem, 'value'> {
    if (typeof value !== 'string' || (!path && value === `<${String(focus)}>`)) {
        return {};
    }
    const [, iri, quoted] = /^(?:<([^>]*)>|"((?:[^"\\]|\\.)*)")/s.exec(value) ?? [];
    const whole =
        iri === undefined
            ? quoted?.replace(/\\(?:u([\dA-F]{4})|U([\dA-F]{8})|(.))/gis, (_, short, long, one: string) =>
                  one ? (ESCAPES[one] ?? one) : String.fromCodePoint(Number.parseInt(short ?? long, 16)),
              )
            : lastName(iri) || iri;
    if (whole === undefined) {
        return {};
    }
    const text = whole.length > SHOWN ? `${whole.slice(0, SHOWN).replace(/[\uD800-\uDBFF]$/, '')}…` : whole;
    return { value: { text, ...(value.length > SOUGHT ? {} : { term: value }) } };
}
/** What Erden says of a broken rule that has no words of its own. */
const NO_MESSAGE = 'the shape reported a result without a message';

/** What a property doesn't say, of the two things each has to: Erden says `domain`, `range` or `domain+range`. */
function lacking(missing: unknown): Pick<ErdenProblem, 'kind' | 'message'> {
    const [domain, range] = ['what it’s said of (rdfs:domain)', 'what it holds (rdfs:range)'];
    if (missing === 'domain') {
        return { kind: 'property_no_domain', message: `This property doesn’t say ${domain}.` };
    }
    if (missing === 'range') {
        return { kind: 'property_no_range', message: `This property doesn’t say ${range}.` };
    }
    return { kind: 'property_incomplete', message: `This property doesn’t say ${domain} or ${range}.` };
}

/** What each check that failed found, in words for whoever wrote the files. */
function problemsOf(stages: NonNullable<Report['stages']>): ErdenProblem[] {
    const { shacl, core, reasoning } = stages;
    const of: Record<string, ErdenProblem[]> = {
        shacl: [
            ...(shacl?.details?.findings ?? []).map(({ focus, path, shape, message, value }) => ({
                kind: 'rule_broken' as const,
                ...text('about', focus),
                ...text('path', path),
                ...text('rule', shape),
                ...valueOf({ value, path, focus }),
                message: message === NO_MESSAGE ? 'This breaks a rule.' : String(message).slice(0, 500),
            })),
            ...(shacl?.details?.selfTest ?? [])
                .filter(({ fired }) => fired === false)
                .map(({ shape }) => ({
                    kind: 'rule_untested' as const,
                    ...text('rule', shape),
                    message:
                        'Erden found no example that breaks this rule, so it can’t tell that the rule works. Add one with sx:selftestFixture.',
                })),
        ],
        core: [
            ...(core?.propertyDomainRange?.findings ?? []).map(({ property, missing }) => ({
                ...lacking(missing),
                ...text('about', property),
            })),
            ...(core?.borrowedTerms?.missing ?? []).map((term) => ({
                kind: 'term_unknown' as const,
                ...text('about', term),
                message: 'This project uses this word and doesn’t say what it is.',
            })),
        ],
        reasoning: [
            reasoning?.failureCodes?.includes('global-inconsistency')
                ? {
                      kind: 'contradiction',
                      message: 'This project contradicts itself: something in it can’t be true with the rest.',
                  }
                : {
                      kind: 'unresolved',
                      message:
                          'Erden couldn’t follow all of this project through. Look for a value of another kind than it says, such as text for a number.',
                  },
        ],
    };
    return Object.entries(stages)
        .filter(([, stage]) => stage?.status === 'failed')
        .flatMap(([stage]) => (of[stage]?.length ? of[stage] : [{ message: `Erden’s ${stage} check failed.` }]))
        .slice(0, MAX_PROBLEMS);
}

/** Rules that are about nothing: Erden passes them, and they checked nothing. */
async function idleRules(
    { shacl, core }: NonNullable<Report['stages']>,
    files: ProjectFiles,
    names: Names,
): Promise<ErdenProblem[]> {
    const declared = new Set(core?.borrowedTerms?.declared);
    // It tells of one target for each rule, whatever others the rule has, and of a node or none as `none`.
    const idle = (shacl?.details?.shapes ?? []).filter((one) => one.targetCount === 0 && one.targetKind !== 'none');
    const undeclared = idle.filter(
        ({ targetKind, targetTerm }) =>
            targetKind === 'targetClass' &&
            typeof targetTerm === 'string' &&
            !declared.has(targetTerm) &&
            !targetTerm.startsWith('http://www.w3.org/'),
    );
    const wanted = [...new Set(undeclared.map(({ targetTerm }) => lastName(String(targetTerm))))];
    const turtle = Object.fromEntries(Object.entries(files).filter(([name]) => name.endsWith('.ttl')));
    const known = wanted.length ? await names(turtle, wanted) : undefined;
    // When nobody can say, none is called a mistake.
    const typos = known ? undeclared.filter(({ targetTerm }) => !known.has(lastName(String(targetTerm)))) : [];
    return [
        ...typos.map(({ shape, targetTerm }): ErdenProblem => ({
            kind: 'class_undeclared',
            ...text('about', targetTerm),
            ...text('rule', shape),
            message: `This rule is about “${lastName(String(targetTerm)).slice(0, 100)}”, which nothing here declares.`,
        })),
        // One line for them all: normal for a project that only says what words mean.
        ...(idle.length > typos.length
            ? [
                  {
                      kind: 'rule_idle' as const,
                      message:
                          'Some rules are about things this project has none of yet, so there was nothing to check them on.',
                  },
              ]
            : []),
    ];
}

/** What Erden passed over, but for what is a problem already. */
async function notesOf(report: Report, files: ProjectFiles, names: Names, problems: readonly ErdenProblem[]) {
    const undeclared = (report.undeclaredAnnotationProperties ?? [])
        .filter(({ property }) => !problems.some(({ about }) => about === property))
        .map(({ property, firstUse: { file, line } = {} }): ErdenProblem => ({
            kind: 'property_undeclared',
            ...text('about', property),
            ...(typeof file === 'string' && typeof line === 'number' ? { file, line } : {}),
            message:
                'Nothing here says what this property is, so what is said with it isn’t checked. Is it misspelled?',
        }));
    return [...(await idleRules(report.stages ?? {}, files, names)), ...undeclared].slice(0, MAX_PROBLEMS);
}

/** Whether a check came to its end and its report is of another form. */
function isUnknownReport({ code, stdout }: Ran) {
    if (code !== 0 && code !== 1) {
        return false;
    }
    try {
        return (JSON.parse(stdout) as Report | null)?.schema !== REPORT;
    } catch {
        return false;
    }
}

/** What a finished check says; undefined when it isn't Erden's report. */
function answerOf({ code, stdout }: Ran): Answered | undefined {
    let report: Report;
    try {
        report = JSON.parse(stdout) as Report;
    } catch {
        return undefined;
    }
    if (code === 0 && report?.outcome === 'passed') {
        return { status: 'passed', report };
    }
    if (code !== 1 || report?.outcome !== 'failed') {
        return undefined;
    }
    return { status: 'failed', problems: problemsOf(report.stages ?? {}), report };
}

/** What Erden couldn't read, when it stopped for that and says so; anything else it stops for tells nothing of the files. */
function refusalOf({ stderr }: Ran): { problem?: ErdenProblem } {
    try {
        const { diagnostics } = JSON.parse(stderr) as { diagnostics?: Array<Record<string, unknown>> };
        for (const { code, file, line, message } of diagnostics ?? []) {
            if (code === 'TURTLE_SOURCE_PARSE_ERROR' && typeof file === 'string' && typeof line === 'number') {
                const words = `Line ${line} of ${file} isn’t Turtle that Erden can read.`;
                return { problem: { kind: 'not_turtle', file, line, message: words } };
            }
            const why = code === 'SHACL_REFUSED' && String(message).split('(shapes-invalid): ')[1];
            if (why) {
                const said = why.slice(0, 500);
                return { problem: { kind: 'rule_invalid', why: said, message: `A rule can’t be read: ${said}` } };
            }
        }
    } catch {
        // Not its report.
    }
    return {};
}
