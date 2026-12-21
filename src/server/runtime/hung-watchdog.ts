/**
 * A main thread that never runs JavaScript again (ING production,
 * 2026-12-21): the healthcheck's capture could not pause it, SIGTERM's
 * drain never started (its handler is JavaScript), and the task sat until
 * Swarm's SIGKILL at the end of the 330 s grace period.
 *
 * Two parts, in one file that imports only Node's own modules, so the
 * worker below can load it as it is (built JS, or the source in tests):
 *
 * - Native-side facts about a thread, read from /proc inside the container:
 *   its state over time (R running, D waiting on the disk, S sleeping on a
 *   lock or a wait), its CPU ticks, `wchan` and `syscall` where readable,
 *   the process's memory and the pressure files. They tell GC or a
 *   CPU-bound native call (R, ticks climbing) from a disk or lock wait (D
 *   or S, ticks flat). The healthcheck's capture records them when the
 *   pause fails; the watchdog, before it ends the process. Nothing leaves
 *   the container.
 * - The hung-process watchdog: a worker thread that watches a heartbeat the
 *   main thread writes into shared memory once a second. When the main
 *   thread hasn't written it for `HUNG_EXIT_SECONDS`, the worker writes
 *   `hung-<time>.json` with those facts to REPORT_DIR, logs one line and
 *   sends the process SIGKILL, so the task is replaced in about two
 *   minutes rather than at the end of the grace period.
 *
 * Why the heartbeat and not SIGTERM: a blocked main thread never runs its
 * signal handlers, and a worker thread is told of no signal (Node delivers
 * them to the main thread only), so nothing in the process can know that
 * SIGTERM came. A slow drain (turns finishing, backups, the Litestream
 * handoff) is asynchronous: the loop keeps turning and the heartbeat keeps
 * coming, so only a loop that has stopped altogether is ended.
 *
 * PID 1: the kernel drops a SIGKILL a namespace's init sends itself, so the
 * image runs Node under tini (Dockerfile) and the watchdog's SIGKILL reaches
 * it. Run as PID 1 anyway (an `entrypoint` override), it still writes the
 * report and the line, and says it can't exit.
 */
import { readdirSync, readFileSync, write } from 'node:fs';
import { mkdir, readdir, readFile, stat, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isMainThread, Worker, workerData } from 'node:worker_threads';

/** How the facts are read: tests pass a fake /proc. */
export interface ProcReader {
    read(path: string): string;
    list(path: string): string[];
}

const proc: ProcReader = {
    read: (path) => readFileSync(path, 'utf8'),
    list: (path) => readdirSync(path),
};

/** One look at a thread, from /proc/<pid>/task/<tid>/. */
export interface ThreadSample {
    at: string;
    /** R running, S sleeping (a lock, a wait), D uninterruptible (the disk), Z, T… */
    state?: string;
    /** CPU time in clock ticks (USER_HZ, 100 a second on Linux). */
    utime?: number;
    stime?: number;
    /** Major page faults: pages read back from the disk. */
    majflt?: number;
    /** Ticks spent waiting on block I/O (0 without delay accounting). */
    blkioTicks?: number;
    /** The kernel function it sleeps in, when the kernel tells (`0` when running). */
    wchan?: string;
    /** The system call it is in (its number on this arch), `running`, or `-1` (none). */
    syscall?: string;
    error?: string;
}

export interface ThreadState {
    tid: number;
    name: string;
    state: string;
    utime?: number;
    stime?: number;
}

/** What the facts hold: the main thread over a window, and the process at its end. */
export interface NativeFacts {
    pid: number;
    /** For `syscall` numbers, which differ by architecture. */
    arch: string;
    /** The main thread (tid = pid), oldest first. */
    samples: ThreadSample[];
    /** VmRSS, VmHWM and Threads from /proc/<pid>/status, as Linux prints them. */
    status?: Record<string, string>;
    /** /proc/pressure/{cpu,io,memory}: the host's (or the container's, with cgroup namespaces). */
    pressure?: Record<string, string>;
    /** The container's own cgroup v2 pressure and memory, when mounted. */
    cgroup?: Record<string, string>;
    /** Every thread at the end: which ones run (GC helpers, the libuv pool) while the main one is stuck. */
    threads?: ThreadState[];
}

/**
 * The fields of a `stat` line that matter here. The name is in parentheses
 * and may itself hold spaces or parentheses, so the fields are counted from
 * the last `)`.
 */
export function parseStat(line: string) {
    const open = line.indexOf('(');
    const close = line.lastIndexOf(')');
    if (open < 0 || close < open) {
        return undefined;
    }
    // Field 3 (state) is index 0 from here: majflt is field 12, utime 14,
    // stime 15, delayacct_blkio_ticks 42 (proc(5)).
    const fields = line
        .slice(close + 1)
        .trim()
        .split(/\s+/);
    const number = (index: number) => {
        const value = Number(fields[index]);
        return fields[index] !== undefined && Number.isFinite(value) ? value : undefined;
    };
    return {
        name: line.slice(open + 1, close),
        state: fields[0] ?? '?',
        ppid: number(1),
        majflt: number(9),
        utime: number(11),
        stime: number(12),
        blkioTicks: number(39),
    };
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** One sample of a thread's state; what can't be read is left out. */
export function threadSample(pid: number, tid = pid, reader: ProcReader = proc, now = new Date()): ThreadSample {
    const base = `/proc/${pid}/task/${tid}`;
    const sample: ThreadSample = { at: now.toISOString() };
    try {
        const stat = parseStat(reader.read(`${base}/stat`));
        if (stat) {
            sample.state = stat.state;
            sample.utime = stat.utime;
            sample.stime = stat.stime;
            sample.majflt = stat.majflt;
            sample.blkioTicks = stat.blkioTicks;
        }
    } catch (error) {
        sample.error = message(error);
    }
    try {
        const wchan = reader.read(`${base}/wchan`).trim();
        if (wchan) {
            sample.wchan = wchan;
        }
    } catch {
        // Hidden without ptrace access: left out.
    }
    try {
        // Only the number: the arguments are addresses, of no use here.
        const syscall = reader.read(`${base}/syscall`).trim().split(/\s+/)[0];
        if (syscall) {
            sample.syscall = syscall;
        }
    } catch {
        // Needs ptrace access, which a container's other processes rarely have.
    }
    return sample;
}

const STATUS_KEYS = ['VmRSS', 'VmHWM', 'Threads'];
const PRESSURE = ['cpu', 'io', 'memory'];

/** The process's memory, the pressure files and every thread's state, now. */
export function processFacts(pid: number, reader: ProcReader = proc): Omit<NativeFacts, 'pid' | 'arch' | 'samples'> {
    const facts: Omit<NativeFacts, 'pid' | 'arch' | 'samples'> = {};
    try {
        const status: Record<string, string> = {};
        for (const line of reader.read(`/proc/${pid}/status`).split('\n')) {
            const [key, ...rest] = line.split(':');
            if (key && STATUS_KEYS.includes(key)) {
                status[key] = rest.join(':').trim();
            }
        }
        facts.status = status;
    } catch {
        // Left out.
    }
    const pressure: Record<string, string> = {};
    const cgroup: Record<string, string> = {};
    for (const kind of PRESSURE) {
        try {
            pressure[kind] = reader.read(`/proc/pressure/${kind}`).trim();
        } catch {
            // No PSI in this kernel.
        }
        try {
            cgroup[`${kind}.pressure`] = reader.read(`/sys/fs/cgroup/${kind}.pressure`).trim();
        } catch {
            // No cgroup v2 here.
        }
    }
    for (const file of ['memory.current', 'memory.max']) {
        try {
            cgroup[file] = reader.read(`/sys/fs/cgroup/${file}`).trim();
        } catch {
            // Left out.
        }
    }
    if (Object.keys(pressure).length) {
        facts.pressure = pressure;
    }
    if (Object.keys(cgroup).length) {
        facts.cgroup = cgroup;
    }
    try {
        const threads: ThreadState[] = [];
        for (const entry of reader.list(`/proc/${pid}/task`)) {
            const tid = Number(entry);
            if (!Number.isInteger(tid)) {
                continue;
            }
            try {
                const stat = parseStat(reader.read(`/proc/${pid}/task/${tid}/stat`));
                if (stat) {
                    threads.push({ tid, name: stat.name, state: stat.state, utime: stat.utime, stime: stat.stime });
                }
            } catch {
                // The thread ended meanwhile.
            }
        }
        facts.threads = threads;
    } catch {
        // Left out.
    }
    return facts;
}

/**
 * Samples a thread every `everyMs` until `stop()`, which adds the process's
 * facts at that moment. The first sample is taken at once.
 */
export function startSampling(
    pid: number,
    options: { everyMs?: number; max?: number; reader?: ProcReader } = {},
): { stop(): NativeFacts } {
    const reader = options.reader ?? proc;
    const max = options.max ?? 60;
    const samples: ThreadSample[] = [];
    const take = () => {
        if (samples.length < max) {
            samples.push(threadSample(pid, pid, reader));
        }
    };
    take();
    const timer = setInterval(take, options.everyMs ?? 500);
    timer.unref?.();
    return {
        stop() {
            clearInterval(timer);
            take();
            return { pid, arch: process.arch, samples, ...processFacts(pid, reader) };
        },
    };
}

/**
 * One phrase for the log line: the main thread's states over the samples,
 * the CPU it used meanwhile, and where it sleeps, if the kernel said.
 */
export function nativeSummary(facts: Pick<NativeFacts, 'samples'>): string {
    const read = facts.samples.filter((sample) => sample.state);
    if (!read.length) {
        return 'thread state unreadable';
    }
    const states = read.map((sample) => sample.state).join('');
    const first = read[0]!;
    const last = read[read.length - 1]!;
    const ticks = (sample: ThreadSample) => (sample.utime ?? 0) + (sample.stime ?? 0);
    const wchan = [...new Set(read.map((sample) => sample.wchan).filter((name) => name && name !== '0'))];
    return [
        `states ${states}`,
        `${ticks(last) - ticks(first)} CPU ticks`,
        wchan.length ? `wchan ${wchan.join(', ')}` : '',
        last.syscall ? `syscall ${last.syscall}` : '',
    ]
        .filter(Boolean)
        .join(', ');
}

/** The default threshold in production; elsewhere the watchdog is off unless set. */
export const HUNG_EXIT_DEFAULT_SECONDS = 120;

/**
 * `HUNG_EXIT_SECONDS`: how long the main thread may go without running
 * before the watchdog ends the process, in ms; 0 turns it off. By default
 * 120 s with NODE_ENV=production (the image) and off otherwise, so a
 * debugger stopped at a breakpoint in development isn't killed. 0, or 30 to
 * 3600: a shorter wait could end a process over a long but finite stall.
 */
export function hungExitMsFromEnv(env: Record<string, string | undefined>): number {
    const raw = env.HUNG_EXIT_SECONDS?.trim();
    if (!raw) {
        return env.NODE_ENV === 'production' ? HUNG_EXIT_DEFAULT_SECONDS * 1000 : 0;
    }
    const seconds = Number(raw);
    if (!Number.isInteger(seconds) || (seconds !== 0 && (seconds < 30 || seconds > 3600))) {
        throw new Error('HUNG_EXIT_SECONDS must be 0 (off) or a whole number of seconds from 30 to 3600.');
    }
    return seconds * 1000;
}

/** How often the main thread writes its heartbeat, and the worker reads it. */
const BEAT_MS = 1000;
/**
 * A poll this late means the whole process was stopped (SIGSTOP, a paused
 * container, a suspended host), not just the main thread: the wait starts
 * over instead of counting the gap.
 */
const FROZEN_MS = 5000;

export interface WatchState {
    /** The heartbeat counter at the last change. */
    beats: number;
    /** When the counter last changed (or the wait started over), in ms. */
    changedAt: number;
    /** When the worker last polled, in ms. */
    polledAt: number;
}

/**
 * One poll: the new state, and how long the main thread has gone without a
 * heartbeat when that reached `thresholdMs`. `now` is a monotonic clock.
 */
export function watchStep(
    state: WatchState,
    beats: number,
    now: number,
    thresholdMs: number,
    pollMs = BEAT_MS,
): { state: WatchState; hungMs?: number } {
    let changedAt = state.changedAt;
    if (beats !== state.beats || now - state.polledAt > pollMs + FROZEN_MS) {
        changedAt = now;
    }
    const next = { beats, changedAt, polledAt: now };
    const silent = now - changedAt;
    return silent >= thresholdMs ? { state: next, hungMs: silent } : { state: next };
}

const KEEP = 5;

/**
 * Writes `hung-<time>.json` and keeps the newest `KEEP`; the path, or
 * undefined. Asynchronous: the disk may be what holds the main thread, and
 * the watchdog's own loop must stay free to end the process on time.
 */
export async function writeHungReport(dir: string, report: object, now = new Date()): Promise<string | undefined> {
    try {
        await mkdir(dir, { recursive: true });
        const path = join(dir, `hung-${now.toISOString().replace(/[:.]/g, '-')}.json`);
        await writeFile(path, `${JSON.stringify(report, null, 2)}\n`);
        const named = (await readdir(dir)).filter((name) => name.startsWith('hung-') && name.endsWith('.json'));
        const dated = await Promise.all(
            named.map(async (name) => ({ path: join(dir, name), mtime: (await stat(join(dir, name))).mtimeMs })),
        );
        for (const file of dated.sort((a, b) => b.mtime - a.mtime).slice(KEEP)) {
            await unlink(file.path);
        }
        return path;
    } catch {
        return undefined;
    }
}

interface WatchData {
    shared: SharedArrayBuffer;
    pid: number;
    thresholdMs: number;
    pollMs: number;
    reportDir?: string;
    /** Samples before acting, `sampleMs` apart. */
    samples: number;
    sampleMs: number;
    /** How long reading /proc, the report and the line may take in all before the kill goes ahead without them. */
    reportMs: number;
}

/** What `escalate` does to the world; the worker's are real, tests pass fakes. */
export interface EscalateDeps {
    log: (line: string) => Promise<void>;
    kill: (pid: number, signal: NodeJS.Signals) => void;
    sleep: (ms: number) => Promise<void>;
    readFile: (path: string) => Promise<string>;
    readDir: (path: string) => Promise<string[]>;
    writeReport: (dir: string, report: object, at: Date) => Promise<string | undefined>;
    /** The heartbeat counter now: a change means the thread came back. */
    beats: () => number;
}

const seconds = (ms: number) => `${Math.round(ms / 1000)} s`;

const THREAD_FILES = ['stat', 'wchan', 'syscall'];
const PROCESS_FILES = [
    ...PRESSURE.map((kind) => `/proc/pressure/${kind}`),
    ...PRESSURE.map((kind) => `/sys/fs/cgroup/${kind}.pressure`),
    '/sys/fs/cgroup/memory.current',
    '/sys/fs/cgroup/memory.max',
];

/**
 * Reads the given files (and directories) without blocking the caller's
 * loop, each bounded by `deadline`, into a `ProcReader` over what came back:
 * the facts' functions then run on it as on /proc itself.
 */
async function snapshot(
    deps: Pick<EscalateDeps, 'readFile' | 'readDir'>,
    files: string[],
    dirs: string[],
    deadline: Promise<void>,
): Promise<ProcReader> {
    const texts = new Map<string, string>();
    const lists = new Map<string, string[]>();
    const missed = Symbol('missed');
    const bounded = <T>(work: Promise<T>) =>
        Promise.race([work.catch(() => missed), deadline.then(() => missed)]) as Promise<T | typeof missed>;
    await Promise.all([
        ...files.map(async (path) => {
            const text = await bounded(deps.readFile(path));
            if (text !== missed) {
                texts.set(path, text);
            }
        }),
        ...dirs.map(async (path) => {
            const names = await bounded(deps.readDir(path));
            if (names !== missed) {
                lists.set(path, names);
            }
        }),
    ]);
    const known = <T>(map: Map<string, T>, path: string) => {
        if (!map.has(path)) {
            throw new Error(`unread ${path}`);
        }
        return map.get(path)!;
    };
    return { read: (path) => known(texts, path), list: (path) => known(lists, path) };
}

/**
 * Samples the main thread, writes the report and the log line, then ends
 * the process with SIGKILL (the drain can't run: the thread that would run
 * it is the one stuck). Every read and write is asynchronous and the whole
 * of them is bounded by `reportMs`, so a stuck disk delays the kill by that
 * much at most. The heartbeat is checked last, right before the kill: when
 * the thread came back meanwhile it returns false, ending nothing, and
 * watching goes on.
 */
export async function escalate(
    data: Pick<WatchData, 'pid' | 'reportDir' | 'samples' | 'sampleMs' | 'reportMs'>,
    hungMs: number,
    deps: EscalateDeps,
): Promise<boolean> {
    const before = deps.beats();
    const deadline = deps.sleep(data.reportMs);
    let late = false;
    void deadline.then(() => (late = true));
    const base = `/proc/${data.pid}/task/${data.pid}`;
    const samples: ThreadSample[] = [];
    for (let index = 0; index < data.samples && !late; index++) {
        if (index) {
            await Promise.race([deps.sleep(data.sampleMs), deadline]);
        }
        const reader = await snapshot(
            deps,
            THREAD_FILES.map((file) => `${base}/${file}`),
            [],
            deadline,
        );
        samples.push(threadSample(data.pid, data.pid, reader));
    }
    let facts: NativeFacts = { pid: data.pid, arch: process.arch, samples };
    if (!late) {
        const tasks = await snapshot(deps, [], [`/proc/${data.pid}/task`], deadline);
        let tids: string[] = [];
        try {
            tids = tasks.list(`/proc/${data.pid}/task`);
        } catch {
            // Left out.
        }
        const reader = await snapshot(
            deps,
            [
                `/proc/${data.pid}/status`,
                ...PROCESS_FILES,
                ...tids.filter((tid) => /^\d+$/.test(tid)).map((tid) => `/proc/${data.pid}/task/${tid}/stat`),
            ],
            [],
            deadline,
        );
        facts = {
            ...facts,
            ...processFacts(data.pid, { read: reader.read, list: (path) => tasks.list(path) }),
        };
    }
    const at = new Date();
    const path = data.reportDir
        ? join(data.reportDir, `hung-${at.toISOString().replace(/[:.]/g, '-')}.json`)
        : undefined;
    const pid1 = data.pid === 1;
    const line =
        `Hung: the main thread has not run for ${seconds(hungMs)} (${nativeSummary(facts)})` +
        (path ? `; report ${path}` : '') +
        (pid1
            ? '; this process is PID 1, which the kernel lets no one inside the container kill: run it under an init (the image has tini).'
            : '; exiting with SIGKILL.');
    await Promise.race([
        Promise.allSettled([
            data.reportDir
                ? deps.writeReport(data.reportDir, { at: at.toISOString(), silentMs: hungMs, native: facts }, at)
                : undefined,
            deps.log(line),
        ]),
        deadline,
    ]);
    // Right before the kill: the thread may have come back while all that ran.
    if (deps.beats() !== before) {
        void deps
            .log(`Hung: the main thread ran again after ${seconds(hungMs)}; the watchdog keeps watching.`)
            .catch(() => undefined);
        return false;
    }
    if (!pid1) {
        deps.kill(data.pid, 'SIGKILL');
    }
    return true;
}

/** The worker's loop. */
function watch(data: WatchData) {
    const counter = new Int32Array(data.shared);
    const beats = () => Atomics.load(counter, 0);
    const start = performance.now();
    let state: WatchState = { beats: beats(), changedAt: start, polledAt: start };
    let busy = false;
    const deps: EscalateDeps = {
        // Straight to stderr, off this thread (a full pipe can't hold the
        // kill): a worker's console goes through the main thread, which is stuck.
        log: (line) =>
            new Promise((resolve) => {
                write(2, `${line}\n`, () => resolve());
            }),
        kill: (pid, signal) => process.kill(pid, signal),
        sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
        readFile: (path) => readFile(path, 'utf8'),
        readDir: (path) => readdir(path),
        writeReport: writeHungReport,
        beats,
    };
    setInterval(() => {
        if (busy) {
            return;
        }
        const step = watchStep(state, beats(), performance.now(), data.thresholdMs, data.pollMs);
        state = step.state;
        if (step.hungMs === undefined) {
            return;
        }
        busy = true;
        void escalate(data, step.hungMs, deps).then(
            (ended) => {
                // Still here: the thread came back (watch on), or PID 1 (said once, then quiet).
                if (!ended) {
                    const now = performance.now();
                    state = { beats: beats(), changedAt: now, polledAt: now };
                    busy = false;
                }
            },
            () => {
                busy = false;
            },
        );
    }, data.pollMs);
}

export interface HungWatchdog {
    stop(): void;
}

/**
 * Starts the watchdog: the main thread's heartbeat (an unref'd timer) and
 * the worker that reads it. Neither keeps the process alive. Start it once
 * the server listens: a long boot (migrations) is no hang.
 */
export function startHungWatchdog(options: {
    thresholdMs: number;
    reportDir?: string;
    /** Tests: faster polls and fewer samples. */
    pollMs?: number;
    samples?: number;
    sampleMs?: number;
    reportMs?: number;
    onError?: (error: Error) => void;
}): HungWatchdog | undefined {
    if (!(options.thresholdMs > 0)) {
        return undefined;
    }
    const shared = new SharedArrayBuffer(4);
    const counter = new Int32Array(shared);
    const beat = setInterval(() => Atomics.add(counter, 0, 1), Math.min(BEAT_MS, options.pollMs ?? BEAT_MS));
    beat.unref();
    const data: WatchData = {
        shared,
        pid: process.pid,
        thresholdMs: options.thresholdMs,
        pollMs: options.pollMs ?? BEAT_MS,
        reportDir: options.reportDir,
        samples: options.samples ?? 5,
        sampleMs: options.sampleMs ?? 200,
        reportMs: options.reportMs ?? 3000,
    };
    // This same file, as the worker (built JS, or the source where Node strips its types).
    const worker = new Worker(new URL(import.meta.url), {
        workerData: { hungWatchdog: data },
        execArgv: [],
        env: {},
        stdout: true,
        stderr: false,
    });
    worker.unref();
    worker.on('error', (error: unknown) =>
        options.onError?.(error instanceof Error ? error : new Error(String(error))),
    );
    return {
        stop() {
            clearInterval(beat);
            void worker.terminate();
        },
    };
}

const started = !isMainThread ? (workerData as { hungWatchdog?: WatchData } | null)?.hungWatchdog : undefined;
if (started) {
    watch(started);
}
