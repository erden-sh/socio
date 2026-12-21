import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, expect, it } from 'vitest';

import {
    captures,
    captureStack,
    captureUnderWay,
    capturePlan,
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
    expect(captureUnderWay(captures(dir), Date.now())).toBe(true);
    finish([]);
    const path = await running;
    expect(existsSync(pending)).toBe(false);
    expect(readdirSync(dir)).toEqual(['stall-2026-12-21T06-15-46-500Z.json']);
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({ at: '2026-12-21T06:15:46.500Z', stack: [] });
    // The result still counts as fresh: no capture for ten minutes.
    expect(capturePlan(captures(dir), Date.now()).capture).toBe(false);
    expect(captureUnderWay(captures(dir), Date.now())).toBe(false);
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

/** A fake /proc: cmdline and stat by PID. */
function fakeProc(processes: Record<number, { cmdline: string; ppid: number }>): ProcReader {
    return {
        list: () => [...Object.keys(processes), 'self', 'stat'],
        read: (path) => {
            const match = path.match(/^\/proc\/(\d+)\/(cmdline|stat|environ)$/);
            const entry = match ? processes[Number(match[1])] : undefined;
            if (!entry) {
                throw new Error(`ENOENT ${path}`);
            }
            if (match![2] === 'cmdline') {
                return entry.cmdline;
            }
            if (match![2] === 'environ') {
                return 'NODE_OPTIONS=--inspect-port=127.0.0.1:9339\0';
            }
            return `${match![1]} (x) S ${entry.ppid} 1 1 0 -1`;
        },
    };
}

it('finds the server: PID 1 when Node is, else its Node child under tini', () => {
    expect(serverPid(fakeProc({ 1: { cmdline: 'node\0dist/server/server/index.js\0', ppid: 0 } }))).toBe(1);
    expect(
        serverPid(
            fakeProc({
                1: { cmdline: '/usr/bin/tini\0-s\0--\0node\0dist/server/server/index.js\0', ppid: 0 },
                // A healthcheck's own Node: started by Docker, not by tini.
                30: { cmdline: 'node\0dist/server/server/healthcheck.js\0', ppid: 0 },
                7: { cmdline: 'node\0dist/server/server/index.js\0', ppid: 1 },
            }),
        ),
    ).toBe(7);
    // Docker's own init in front of tini: no Node child of PID 1, so 1.
    expect(serverPid(fakeProc({ 1: { cmdline: '/sbin/docker-init\0--\0/usr/bin/tini\0', ppid: 0 } }))).toBe(1);
    expect(
        serverPid({
            read: () => {
                throw new Error('no /proc');
            },
            list: () => [],
        }),
    ).toBe(1);
    const reader = fakeProc({ 7: { cmdline: 'node\0index.js\0', ppid: 1 } });
    expect(inspectPort(reader.read, 7)).toBe(9339);
});

const freePort = () =>
    new Promise<number>((resolve, reject) => {
        const server = createServer();
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => {
            const address = server.address();
            server.close(() => resolve(typeof address === 'object' && address ? address.port : 0));
        });
    });

const listening = (port: number) =>
    fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(1000) }).then(
        () => true,
        () => false,
    );

// What the outage showed, on a real process: the inspector is open, the
// thread is stuck in native code (a synchronous child process here), the
// pause never comes and the queued close is lost; once the thread runs
// again the inspector is still open, and closeInspector closes it.
it.skipIf(process.platform !== 'linux')(
    'leaves the inspector open after a failed pause, and the next passing check closes it',
    async () => {
        const port = await freePort();
        const script = [
            `require('node:inspector').open(${port}, '127.0.0.1');`,
            "setTimeout(() => { process.stdout.write('blocking\\n');",
            "require('node:child_process').execFileSync('sleep', ['3']);",
            "process.stdout.write('woke\\n'); }, 200);",
            'setTimeout(() => {}, 20000);',
        ].join('\n');
        const child = spawn(process.execPath, ['-e', script], { stdio: ['ignore', 'pipe', 'ignore'] });
        let out = '';
        child.stdout.on('data', (chunk) => (out += String(chunk)));
        try {
            await expect.poll(() => out, { timeout: 5000 }).toContain('blocking');
            await expect(captureStack(port, { pid: child.pid, pauseMs: 1000 })).rejects.toThrow('No pause within 1 s.');
            await expect.poll(() => out, { timeout: 8000 }).toContain('woke');
            // Not left paused: it runs, and the inspector is open.
            expect(await listening(port)).toBe(true);
            expect(await closeInspector(port)).toBe(true);
            await expect.poll(() => listening(port), { timeout: 3000 }).toBe(false);
            // Nothing listening: false at once.
            expect(await closeInspector(port)).toBe(false);
        } finally {
            child.kill('SIGKILL');
        }
    },
    20_000,
);
