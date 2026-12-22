import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, expect, it } from 'vitest';

import {
    captures,
    captureStack,
    capturePlan,
    captureRunning,
    check,
    CHECK_BUDGET_MS,
    type CheckDeps,
    closeInspector,
    inspectPort,
    runCapture,
    serverPid,
} from '../src/server/healthcheck.js';
import type { NativeFacts, ProcReader } from '../src/server/runtime/hung-watchdog.js';

// The healthcheck's stall capture (CB-318) after the 2026-12-21 ING outage:
// the placeholder holds off a second capture until the result is written, a
// failed pause records the thread's native-side facts, the capture finds the
// server under tini, and the inspector a failed pause leaves open is closed
// by the next passing check.

const dirs: string[] = [];
afterEach(() => {
    for (const dir of dirs.splice(0)) {
        rmSync(dir, { recursive: true, force: true });
    }
});
const scratch = () => {
    const dir = mkdtempSync(join(tmpdir(), 'cb-stall-'));
    dirs.push(dir);
    return dir;
};

const facts: NativeFacts = {
    pid: 7,
    arch: 'x64',
    samples: [{ at: '2026-12-21T06:15:50.000Z', state: 'D', utime: 10, stime: 2, wchan: 'io_schedule' }],
    status: { VmRSS: '812345 kB', VmHWM: '901234 kB' },
};
const stopped = () => ({ stop: () => facts });

it('keeps the placeholder until the result is written, so no second capture starts meanwhile', async () => {
    const dir = scratch();
    const pending = join(dir, 'stall-2026-12-21T06-15-46-000Z-pending.json');
    writeFileSync(pending, '{}\n');
    let finish!: (frames: never[]) => void;
    const running = runCapture({
        dir,
        pending,
        pid: 7,
        inspector: 9339,
        now: () => new Date('2026-12-21T06:15:46.500Z'),
        stack: () => new Promise((resolve) => (finish = resolve)),
        sample: stopped,
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    // The next failing check (06:15:55 in the outage) sees a capture under way.
    expect(existsSync(pending)).toBe(true);
    expect(capturePlan(captures(dir), Date.now()).capture).toBe(false);
    finish([]);
    const path = await running;
    expect(existsSync(pending)).toBe(false);
    expect(readdirSync(dir)).toEqual(['stall-2026-12-21T06-15-46-500Z.json']);
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({ at: '2026-12-21T06:15:46.500Z', stack: [] });
    // The result still counts as fresh: no capture for ten minutes.
    expect(capturePlan(captures(dir), Date.now()).capture).toBe(false);
});

it('keeps the placeholder when the result cannot be written, so its ten minutes govern the next attempt', async () => {
    const dir = scratch();
    const pending = join(dir, 'stall-z-pending.json');
    writeFileSync(pending, '{}\n');
    await expect(
        runCapture({
            dir,
            pending,
            pid: 7,
            inspector: 9339,
            stack: () => Promise.reject(new Error('No pause within 10 s.')),
            sample: stopped,
            write: () => {
                throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
            },
        }),
    ).rejects.toThrow('ENOSPC');
    expect(existsSync(pending)).toBe(true);
    expect(capturePlan(captures(dir), Date.now()).capture).toBe(false);
});

it('records the native-side facts when the pause fails, and removes the placeholder', async () => {
    const dir = scratch();
    const pending = join(dir, 'stall-x-pending.json');
    writeFileSync(pending, '{}\n');
    const path = await runCapture({
        dir,
        pending,
        pid: 7,
        inspector: 9339,
        now: () => new Date('2026-12-21T06:15:46.000Z'),
        stack: () => Promise.reject(new Error('No pause within 10 s.')),
        sample: stopped,
    });
    expect(existsSync(pending)).toBe(false);
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({
        at: '2026-12-21T06:15:46.000Z',
        error: 'Error: No pause within 10 s.',
        native: facts,
    });
});

it('writes an error and removes the placeholder when the server has no inspector port', async () => {
    const dir = scratch();
    const pending = join(dir, 'stall-y-pending.json');
    writeFileSync(pending, '{}\n');
    const path = await runCapture({ dir, pending, pid: 7, inspector: 0, sample: stopped });
    expect(existsSync(pending)).toBe(false);
    expect(JSON.parse(readFileSync(path, 'utf8')).error).toMatch(/No --inspect-port/);
});

/** A fake /proc: each PID's command line (its environ names the inspector port). */
function fakeProc(cmdlines: Record<number, string>): ProcReader {
    return {
        // Lexicographic, as readdir returns it: 100 before 7.
        list: () => [...Object.keys(cmdlines).sort(), 'self', 'stat'],
        read: (path) => {
            const match = path.match(/^\/proc\/(\d+)\/(cmdline|environ)$/);
            const cmdline = match ? cmdlines[Number(match[1])] : undefined;
            if (cmdline === undefined) {
                throw new Error(`ENOENT ${path}`);
            }
            return match![2] === 'cmdline' ? cmdline : 'NODE_OPTIONS=--inspect-port=127.0.0.1:9339\0';
        },
    };
}

const SERVER = 'node\0dist/server/server/index.js\0';
const TINI = '/usr/bin/tini\0-s\0--\0node\0dist/server/server/index.js\0';
const HELPER =
    '/usr/local/bin/node\0/app/dist/server/server/healthcheck.js\0--capture\0/data/reports/stall-x-pending.json\0';

it('finds the server under any init, never a healthcheck helper', () => {
    // Node as PID 1.
    expect(serverPid(fakeProc({ 1: SERVER }), 50)).toBe(1);
    // tini, with a capture helper tini inherited (PID 100, listed before 7) and this check (30).
    expect(
        serverPid(fakeProc({ 1: TINI, 7: SERVER, 30: 'node\0dist/server/server/healthcheck.js\0', 100: HELPER }), 30),
    ).toBe(7);
    // Docker's init, then tini, then the server.
    expect(
        serverPid(fakeProc({ 1: '/sbin/docker-init\0--\0/usr/bin/tini\0-s\0--\0node\0', 7: TINI, 8: SERVER }), 50),
    ).toBe(8);
    // Another entry than the server's: the lowest Node process that isn't a healthcheck.
    expect(serverPid(fakeProc({ 1: TINI, 9: 'node\0other.js\0', 12: 'node\0more.js\0' }), 50)).toBe(9);
    expect(
        serverPid({
            read: () => {
                throw new Error('no /proc');
            },
            list: () => {
                throw new Error('no /proc');
            },
        }),
    ).toBe(1);
    expect(inspectPort(fakeProc({ 8: SERVER }).read, 8)).toBe(9339);
});

it('tells from /proc whether a capture helper is running', () => {
    expect(captureRunning(fakeProc({ 1: TINI, 7: SERVER, 100: HELPER }), 30)).toBe(true);
    expect(captureRunning(fakeProc({ 1: TINI, 7: SERVER, 30: 'node\0dist/server/server/healthcheck.js\0' }), 30)).toBe(
        false,
    );
});

function checkDeps(overrides: Partial<CheckDeps> & { answerAt?: number; status?: number }) {
    let clock = 1000;
    const closes: [number, number][] = [];
    let captures = 0;
    const deps: CheckDeps = {
        health: async () => {
            clock = 1000 + (overrides.answerAt ?? 50);
            return new Response('ok', { status: overrides.status ?? 200 });
        },
        now: () => clock,
        inspector: () => 9339,
        captureRunning: () => false,
        closeInspector: async (inspector, waitMs) => {
            closes.push([inspector, waitMs]);
            return true;
        },
        startCapture: () => captures++,
        ...overrides,
    };
    return { deps, closes, captures: () => captures };
}

it('closes a leftover inspector after a pass, within what is left of the 5 s check', async () => {
    const quick = checkDeps({});
    expect(await check(quick.deps)).toBe(0);
    expect(quick.closes).toEqual([[9339, CHECK_BUDGET_MS - 50]]);
    // A 200 after 3.8 s: only the rest of the budget, never past Docker's 5 s.
    const slow = checkDeps({ answerAt: 3800 });
    expect(await check(slow.deps)).toBe(0);
    expect(slow.closes).toEqual([[9339, CHECK_BUDGET_MS - 3800]]);
    // Too little left: the next passing check closes it.
    const late = checkDeps({ answerAt: CHECK_BUDGET_MS - 100 });
    expect(await check(late.deps)).toBe(0);
    expect(late.closes).toEqual([]);
    // A capture under way uses the inspector: left alone.
    const busy = checkDeps({ captureRunning: () => true });
    expect(await check(busy.deps)).toBe(0);
    expect(busy.closes).toEqual([]);
    // A failing close or lookup never fails the pass.
    const broken = checkDeps({
        inspector: () => {
            throw new Error('EACCES');
        },
    });
    expect(await check(broken.deps)).toBe(0);
});

it('fails on an error answer, and captures only on a timeout', async () => {
    const error = checkDeps({ status: 503 });
    expect(await check(error.deps)).toBe(1);
    expect(error.closes).toEqual([]);
    expect(error.captures()).toBe(0);
    const timeout = checkDeps({
        health: () => Promise.reject(new DOMException('The operation timed out.', 'TimeoutError')),
    });
    expect(await check(timeout.deps)).toBe(1);
    expect(timeout.captures()).toBe(1);
    const refused = checkDeps({
        health: () => Promise.reject(Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } })),
    });
    expect(await check(refused.deps)).toBe(1);
    expect(refused.captures()).toBe(0);
});

// Answered at all: a refused connection is false at once. The bound only
// keeps a port that accepts and never answers from hanging the test; it is
// generous because a loaded host can take a second to answer a local fetch.
const listening = (port: number) =>
    fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(10_000) }).then(
        () => true,
        () => false,
    );

// What the outage showed, on a real process: the inspector is open, the
// thread is stuck in native code (a synchronous child process here), the
// pause never comes and the queued close is lost; once the thread runs
// again the inspector is still open, and closeInspector closes it.
//
// No step races the clock. The child opens its inspector on a port of its
// own choosing and reports it: a port picked here and freed for the child
// can be taken by another process meanwhile (more likely the slower the
// host), and inspector.open() only logs that failure, so the capture then
// polled a port with no inspector ("The inspector did not open."). And the
// thread stays stuck until the test lets it go (a byte on its stdin), not
// for a fixed time, so a slow host can't let the pause through.
it.skipIf(process.platform !== 'linux')(
    'leaves the inspector open after a failed pause, and the next passing check closes it',
    async () => {
        const script = [
            "const inspector = require('node:inspector');",
            "inspector.open(0, '127.0.0.1');",
            "process.stdout.write(`inspector ${inspector.url() ?? 'none'}\\n`);",
            "setTimeout(() => { process.stdout.write('blocking\\n');",
            // Waits for one byte on stdin: stuck in native code until then.
            "require('node:child_process').execFileSync('head', ['-c', '1'], { stdio: ['inherit', 'ignore', 'ignore'] });",
            "process.stdout.write('woke\\n'); }, 200);",
            'setTimeout(() => {}, 60_000);',
        ].join('\n');
        const child = spawn(process.execPath, ['-e', script], { stdio: ['pipe', 'pipe', 'ignore'] });
        let out = '';
        child.stdout.on('data', (chunk) => (out += String(chunk)));
        try {
            await expect.poll(() => out, { timeout: 15_000 }).toContain('blocking');
            const port = Number(/^inspector ws:\/\/127\.0\.0\.1:(\d+)\//m.exec(out)?.[1]);
            expect(port, out).toBeGreaterThan(0);
            await expect(captureStack(port, { pid: child.pid, pauseMs: 1000 })).rejects.toThrow('No pause within 1 s.');
            child.stdin.end('x');
            await expect.poll(() => out, { timeout: 15_000 }).toContain('woke');
            // Not left paused: it runs, and the inspector is open.
            expect(await listening(port)).toBe(true);
            expect(await closeInspector(port, 10_000)).toBe(true);
            await expect.poll(() => listening(port), { timeout: 15_000 }).toBe(false);
            // Nothing listening: false at once.
            expect(await closeInspector(port)).toBe(false);
        } finally {
            child.kill('SIGKILL');
        }
    },
    60_000,
);
