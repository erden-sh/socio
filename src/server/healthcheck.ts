/**
 * The app container's healthcheck (CB-318): `/healthz` within the timeout,
 * or a failure. A timeout (the server is listening but doesn't answer in
 * time) also captures what the main thread is doing, so a stall that fails
 * the check (and gets the task replaced) names its function. Only timeouts:
 * a refused or failed connection means nothing is listening (booting or
 * exiting), and attaching the debugger to a booting app caused a 2.6 s
 * stall of its own (a v0.37.0 upgrade, 2026-11-11).
 *
 *
 * - The check starts a detached helper and exits at once (Docker's check
 *   has a 5 s timeout of its own).
 * - The helper sends PID 1 SIGUSR1, which opens Node's inspector on the
 *   container's own loopback at INSPECT_PORT (the image's NODE_OPTIONS
 *   `--inspect-port`). The inspector answers even while JavaScript runs.
 * - It pauses, writes the call stack to REPORT_DIR/stall-<time>.json,
 *   resumes, and closes the inspector again.
 * - A placeholder (`stall-<time>-pending.json`) is written before the
 *   helper starts and removed only once the result is written, so the next
 *   failing check sees a capture under way and doesn't start a second one.
 * - When the pause fails (a thread stuck in native code runs no JavaScript,
 *   and the inspector's pause is a JavaScript interrupt), the file holds the
 *   thread's native-side facts instead: its state over the window (R, D or
 *   S), CPU ticks, `wchan` and `syscall` where readable, memory and the
 *   pressure files (runtime/hung-watchdog.ts). The inspector then stays open
 *   until the thread runs JavaScript again (see `captureStack`).
 *
 * Node's own `--report-on-signal` can't do this: it writes the report only
 * once the loop is free again, with an empty JavaScript stack.
 *
 * PID 1 is tini in the image (Dockerfile), and the server its child; run
 * without it, the server is PID 1 (`serverPid`).
 *
 * At most one capture per `CAPTURE_EVERY_MS`, and the newest `KEEP` files,
 * so a long outage can't fill the volume. Nothing leaves the container.
 *
 *   node dist/server/server/healthcheck.js
 */
import { spawn } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';

import { startSampling, type NativeFacts, type ProcReader } from './runtime/hung-watchdog.js';

const port = process.env.PORT || '4310';
const dir = process.env.REPORT_DIR || '/data/reports';
export const CAPTURE_EVERY_MS = 10 * 60_000;
export const KEEP = 5;

/** Stall captures, newest first. */
export function captures(directory: string) {
    try {
        return readdirSync(directory)
            .filter((name) => name.startsWith('stall-') && name.endsWith('.json'))
            .map((name) => {
                const path = join(directory, name);
                return { path, mtime: statSync(path).mtimeMs };
            })
            .sort((a, b) => b.mtime - a.mtime);
    } catch {
        return [];
    }
}

/** Whether to capture now, and which old captures to delete. */
export function capturePlan(existing: { path: string; mtime: number }[], now: number) {
    const fresh = existing.some((file) => now - file.mtime < CAPTURE_EVERY_MS);
    return {
        capture: !fresh,
        // Room for the one about to be written.
        remove: existing.slice(fresh ? KEEP : KEEP - 1),
    };
}

const readText = (path: string) => readFileSync(path, 'utf8');
const proc: ProcReader = { read: readText, list: (path) => readdirSync(path) };

const isNode = (cmdline: string) => /^node(?:js)?\d*$/.test(basename(cmdline.split('\0')[0] ?? ''));

const args = (cmdline: string) => cmdline.split('\0').filter(Boolean);

/**
 * The server's PID, read from /proc so it holds under any init: PID 1 when
 * the server is, else the lowest-numbered Node process running the
 * server's entry (`…/server/index.js`) under tini, Docker's `init`, or
 * both. Never a healthcheck's own Node (this one, or a capture helper that
 * tini inherited when its parent exited), and never this process. 1 when
 * nothing matches.
 */
export function serverPid(reader: ProcReader = proc, self = process.pid): number {
    let fallback: number | undefined;
    try {
        const pids = reader
            .list('/proc')
            .filter((entry) => /^\d+$/.test(entry))
            .map(Number)
            .filter((pid) => pid !== self)
            .sort((a, b) => a - b);
        for (const pid of pids) {
            let argv: string[];
            try {
                argv = args(reader.read(`/proc/${pid}/cmdline`));
            } catch {
                continue; // Gone meanwhile, or not ours to read.
            }
            if (!isNode(argv.join('\0')) || argv.some((arg) => arg.endsWith('healthcheck.js'))) {
                continue;
            }
            if (argv.some((arg) => /(?:^|\/)server\/index\.js$/.test(arg))) {
                return pid;
            }
            fallback ??= pid;
        }
    } catch {
        // No /proc listing: fall through.
    }
    return fallback ?? 1;
}

/** Whether a capture helper (`healthcheck.js --capture`) is running now: from /proc, not the report volume. */
export function captureRunning(reader: ProcReader = proc, self = process.pid): boolean {
    try {
        return reader.list('/proc').some((entry) => {
            if (!/^\d+$/.test(entry) || Number(entry) === self) {
                return false;
            }
            try {
                const argv = args(reader.read(`/proc/${entry}/cmdline`));
                return argv.some((arg) => arg.endsWith('healthcheck.js')) && argv.includes('--capture');
            } catch {
                return false;
            }
        });
    } catch {
        return false;
    }
}

/**
 * The inspector port the server was started with (`--inspect-port`, in its
 * arguments or NODE_OPTIONS), or undefined: without it, SIGUSR1 would open
 * the default port, which the check doesn't assume.
 */
export function inspectPort(read: (path: string) => string = readText, pid = 1): number | undefined {
    try {
        const flags = `${read(`/proc/${pid}/cmdline`)}\0${read(`/proc/${pid}/environ`)}`;
        const match = flags.match(/--inspect-port=(?:127\.0\.0\.1:)?(\d{2,5})\b/);
        return match ? Number(match[1]) : undefined;
    } catch {
        return undefined;
    }
}

/** Connection-level timeouts: the server accepted the connection, then hung. */
const HUNG_CODES = new Set(['UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT']);

/**
 * Whether a failed `/healthz` fetch is a stall worth capturing: only a
 * timeout. A refused or reset connection (nothing listening yet, or any
 * more) is a plain failure.
 */
export function shouldCapture(error: unknown): boolean {
    const name = (error as { name?: unknown } | null)?.name;
    if (name === 'TimeoutError' || name === 'AbortError') {
        return true;
    }
    const code = (error as { cause?: { code?: unknown } } | null)?.cause?.code;
    return typeof code === 'string' && HUNG_CODES.has(code);
}

interface Frame {
    function: string;
    url: string;
    line: number;
    column: number;
}

/** The message of a pause that never came. */
export const NO_PAUSE = 'No pause within';

/**
 * Pauses the server through its inspector, reads the stack, resumes, closes.
 *
 * Closing: the inspector can only be closed from the server's own thread
 * (`inspector.close()`, sent as `Runtime.evaluate`), and a thread stuck in
 * native code runs nothing. The protocol has no command its I/O thread
 * answers alone, and the port is no process of its own to stop, so nothing
 * closes it while the thread is stuck. Nor do the commands queued here
 * help: they are dropped with the session when the socket closes, and a
 * SIGUSR1 the stuck thread hadn't taken yet opens the inspector again once
 * it runs (tests/healthcheck-capture.test.ts shows both against a blocked
 * process). So the first passing check after a capture closes it
 * (`closeInspector`); until then the port stays open on the container's
 * loopback, which nothing outside reaches.
 */
export async function captureStack(
    inspector: number,
    options: { pid?: number; pauseMs?: number } = {},
): Promise<Frame[]> {
    const pid = options.pid ?? 1;
    const pauseMs = options.pauseMs ?? 10_000;
    process.kill(pid, 'SIGUSR1');
    let list: { webSocketDebuggerUrl: string }[] | undefined;
    for (let attempt = 0; attempt < 20 && !list; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 250));
        list = await fetch(`http://127.0.0.1:${inspector}/json/list`)
            .then((response) => response.json() as Promise<typeof list>)
            .catch(() => undefined);
    }
    if (!list?.[0]) {
        throw new Error('The inspector did not open.');
    }
    const socket = new WebSocket(list[0].webSocketDebuggerUrl);
    let id = 0;
    const send = (method: string, params: object = {}) => socket.send(JSON.stringify({ id: ++id, method, params }));
    try {
        return await new Promise<Frame[]>((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error(`${NO_PAUSE} ${Math.round(pauseMs / 1000)} s.`)), pauseMs);
            socket.onerror = () => reject(new Error('Inspector socket failed.'));
            socket.onopen = () => {
                send('Debugger.enable');
                send('Debugger.pause');
            };
            // Debugger.enable announces every script: frames carry only its id.
            const scripts = new Map<string, string>();
            socket.onmessage = (message) => {
                const data = JSON.parse(String(message.data)) as {
                    method?: string;
                    params?: {
                        scriptId?: string;
                        url?: string;
                        callFrames?: {
                            functionName: string;
                            url: string;
                            location: {
                                scriptId: string;
                                lineNumber: number;
                                columnNumber: number;
                            };
                        }[];
                    };
                };
                if (data.method === 'Debugger.scriptParsed' && data.params?.scriptId) {
                    scripts.set(data.params.scriptId, data.params.url ?? '');
                }
                if (data.method !== 'Debugger.paused' || !data.params?.callFrames) {
                    return;
                }
                clearTimeout(timer);
                resolve(
                    data.params.callFrames.slice(0, 40).map((frame) => ({
                        function: frame.functionName || '(anonymous)',
                        url: frame.url || scripts.get(frame.location.scriptId) || '',
                        line: frame.location.lineNumber + 1,
                        column: frame.location.columnNumber + 1,
                    })),
                );
            };
        });
    } finally {
        if (socket.readyState === WebSocket.OPEN) {
            send('Debugger.resume');
            send('Debugger.disable');
            // Closes the inspector port again (the command line API's require).
            send('Runtime.evaluate', {
                expression: "require('node:inspector').close()",
                includeCommandLineAPI: true,
            });
            await new Promise((resolve) => setTimeout(resolve, 300));
            socket.close();
        }
    }
}

/**
 * Closes the server's inspector if it is open, from its own thread (it
 * answers again: the check just passed). Bounded by `waitMs`; false when
 * nothing was listening.
 */
export async function closeInspector(inspector: number, waitMs = 1500): Promise<boolean> {
    const signal = AbortSignal.timeout(waitMs);
    const list = await fetch(`http://127.0.0.1:${inspector}/json/list`, { signal })
        .then((response) => response.json() as Promise<{ webSocketDebuggerUrl: string }[]>)
        .catch(() => undefined);
    if (!list?.[0]) {
        return false;
    }
    const socket = new WebSocket(list[0].webSocketDebuggerUrl);
    await new Promise<void>((resolve) => {
        const done = () => resolve();
        signal.addEventListener('abort', done);
        socket.onerror = done;
        // The server closes the inspector, and with it this socket.
        socket.onclose = done;
        socket.onmessage = done;
        socket.onopen = () =>
            socket.send(
                JSON.stringify({
                    id: 1,
                    method: 'Runtime.evaluate',
                    params: { expression: "require('node:inspector').close()", includeCommandLineAPI: true },
                }),
            );
    });
    try {
        socket.close();
    } catch {
        // Already closed.
    }
    return true;
}

const stamp = (at: Date) => at.toISOString().replace(/[:.]/g, '-');

/**
 * The capture helper: the stack, or the error and the thread's native-side
 * facts over the attempt, in `stall-<time>.json`. The check's placeholder
 * (`pending`) stays until that file is written, so no second capture starts
 * meanwhile, and is removed only once it is: if the result can't be written
 * (a full volume), the placeholder stays and its ten minutes govern the
 * next attempt.
 */
export async function runCapture(options: {
    dir: string;
    pending?: string;
    pid?: number;
    inspector?: number;
    now?: () => Date;
    stack?: (inspector: number, pid: number) => Promise<Frame[]>;
    sample?: (pid: number) => { stop(): NativeFacts };
    write?: (path: string, text: string) => void;
}): Promise<string> {
    const now = options.now ?? (() => new Date());
    const pid = options.pid ?? serverPid();
    const inspector = options.inspector ?? inspectPort(readText, pid);
    const at = now();
    let result: object;
    try {
        if (!inspector) {
            throw new Error('No --inspect-port on the server.');
        }
        const sampling = (options.sample ?? ((target) => startSampling(target)))(pid);
        try {
            result = {
                at: at.toISOString(),
                stack: await (options.stack ?? ((port, target) => captureStack(port, { pid: target })))(inspector, pid),
            };
            sampling.stop();
        } catch (error) {
            result = { at: at.toISOString(), error: String(error), native: sampling.stop() };
        }
    } catch (error) {
        result = { at: at.toISOString(), error: String(error) };
    }
    const path = join(options.dir, `stall-${stamp(at)}.json`);
    (options.write ?? ((target, text) => writeFileSync(target, text)))(path, `${JSON.stringify(result, null, 2)}\n`);
    if (options.pending) {
        try {
            unlinkSync(options.pending);
        } catch {
            // Rotated away meanwhile.
        }
    }
    return path;
}

/** What `check` does to the world; tests pass fakes. */
export interface CheckDeps {
    health: (signal: AbortSignal) => Promise<Response>;
    now: () => number;
    /** The server's inspector port, if it has one. */
    inspector: () => number | undefined;
    captureRunning: () => boolean;
    closeInspector: (inspector: number, waitMs: number) => Promise<boolean>;
    /** A timed-out check: the placeholder and the detached helper. */
    startCapture: () => void;
}

/** Docker's check gives 5 s: the request and the inspector's close share this much of it. */
export const CHECK_BUDGET_MS = 4300;
const HEALTH_MS = 4000;
/** Less than this left after the answer: the inspector waits for the next passing check. */
const CLOSE_MIN_MS = 300;

/**
 * One check: 0 when `/healthz` answers in time with 2xx, else 1. A pass
 * also closes the inspector a failed pause left open (see `captureStack`),
 * within what is left of `CHECK_BUDGET_MS` and only while no capture helper
 * runs; whether one runs comes from /proc, so a slow report volume can't
 * fail a passing check. A timeout starts a capture.
 */
export async function check(deps: CheckDeps): Promise<number> {
    const started = deps.now();
    let response: Response;
    try {
        response = await deps.health(AbortSignal.timeout(HEALTH_MS));
    } catch (error) {
        if (shouldCapture(error)) {
            try {
                deps.startCapture();
            } catch {
                // The capture is a bonus; the check's answer is the failure.
            }
        }
        return 1;
    }
    if (!response.ok) {
        return 1;
    }
    const left = CHECK_BUDGET_MS - (deps.now() - started);
    if (left >= CLOSE_MIN_MS) {
        try {
            const inspector = deps.inspector();
            if (inspector && !deps.captureRunning()) {
                await deps.closeInspector(inspector, left);
            }
        } catch {
            // The check's answer is the pass.
        }
    }
    return 0;
}

function startCapture() {
    mkdirSync(dir, { recursive: true });
    const plan = capturePlan(captures(dir), Date.now());
    for (const file of plan.remove) {
        unlinkSync(file.path);
    }
    if (plan.capture && inspectPort(readText, serverPid())) {
        // A placeholder now, so the next failed check doesn't start
        // another; the helper removes it once its result is written.
        const pending = join(dir, `stall-${stamp(new Date())}-pending.json`);
        writeFileSync(pending, '{}\n');
        spawn(process.execPath, [process.argv[1]!, '--capture', pending], {
            detached: true,
            stdio: 'ignore',
        }).unref();
    }
}

if (process.argv[1]?.endsWith('healthcheck.js')) {
    const flag = process.argv.indexOf('--capture');
    if (flag >= 0) {
        void runCapture({ dir, pending: process.argv[flag + 1] }).catch(() => undefined);
    } else {
        void check({
            health: (signal) => fetch(`http://127.0.0.1:${port}/healthz`, { signal }),
            now: Date.now,
            inspector: () => inspectPort(readText, serverPid()),
            captureRunning: () => captureRunning(),
            closeInspector,
            startCapture,
        }).then((code) => process.exit(code));
    }
}
