import { spawn } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, expect, it } from 'vitest';

import {
    escalate,
    hungExitMsFromEnv,
    nativeSummary,
    parseStat,
    processFacts,
    threadSample,
    watchStep,
    writeHungReport,
    type EscalateDeps,
    type ProcReader,
} from '../src/server/runtime/hung-watchdog.js';

// The hung-process watchdog (ING outage, 2026-12-21): a main thread that
// stops running for good ends the process well before the stack's 330 s
// grace period, after writing what /proc says about it; a slow loop that
// keeps turning (a drain) is never ended.

const dirs: string[] = [];
afterEach(() => {
    for (const dir of dirs.splice(0)) {
        rmSync(dir, { recursive: true, force: true });
    }
});
const scratch = () => {
    const dir = mkdtempSync(join(tmpdir(), 'cb-hung-'));
    dirs.push(dir);
    return dir;
};

const stat = (state: string, utime: number, name = 'node') =>
    `1 (${name}) ${state} 0 1 1 0 -1 4194560 100 0 3 0 ${utime} 5 0 0 20 0 11 0 50 1000 200 ${'0 '.repeat(17)}7 0 0`;

/** A fake /proc for PID 1 with two threads. */
function fakeProc(files: Record<string, string>): ProcReader {
    return {
        read: (path) => {
            const content = files[path];
            if (content === undefined) {
                throw new Error(`EACCES ${path}`);
            }
            return content;
        },
        list: (path) => (path === '/proc/1/task' ? ['1', '12', 'x'] : []),
    };
}

it('reads a stat line, whatever the thread name holds', () => {
    expect(parseStat(stat('D', 42, 'a) (b'))).toEqual({
        name: 'a) (b',
        state: 'D',
        ppid: 0,
        majflt: 3,
        utime: 42,
        stime: 5,
        blkioTicks: 7,
    });
    expect(parseStat('garbage')).toBe(undefined);
});

it('samples a thread and the process, leaving out what it may not read', () => {
    const reader = fakeProc({
        '/proc/1/task/1/stat': stat('S', 40),
        '/proc/1/task/1/wchan': 'futex_wait_queue\n',
        '/proc/1/task/12/stat': stat('R', 900, 'V8 DefaultWorke'),
        '/proc/1/status': 'Name:\tnode\nVmHWM:\t  901234 kB\nVmRSS:\t  812345 kB\nThreads:\t12\n',
        '/proc/pressure/io':
            'some avg10=40.00 avg60=10.00 avg300=2.00 total=1\nfull avg10=30.00 avg60=8.00 avg300=1.00 total=1\n',
        '/sys/fs/cgroup/memory.max': 'max\n',
    });
    expect(threadSample(1, 1, reader, new Date('2026-12-21T06:16:00.000Z'))).toEqual({
        at: '2026-12-21T06:16:00.000Z',
        state: 'S',
        utime: 40,
        stime: 5,
        majflt: 3,
        blkioTicks: 7,
        wchan: 'futex_wait_queue',
    });
    expect(processFacts(1, reader)).toEqual({
        status: { VmHWM: '901234 kB', VmRSS: '812345 kB', Threads: '12' },
        pressure: {
            io: 'some avg10=40.00 avg60=10.00 avg300=2.00 total=1\nfull avg10=30.00 avg60=8.00 avg300=1.00 total=1',
        },
        cgroup: { 'memory.max': 'max' },
        threads: [
            { tid: 1, name: 'node', state: 'S', utime: 40, stime: 5 },
            { tid: 12, name: 'V8 DefaultWorke', state: 'R', utime: 900, stime: 5 },
        ],
    });
    expect(threadSample(2, 2, reader).error).toMatch(/EACCES/);
});

it('sums up the samples for the log line', () => {
    expect(
        nativeSummary({
            samples: [
                { at: 'a', state: 'R', utime: 10, stime: 1 },
                { at: 'b', state: 'R', utime: 60, stime: 1, wchan: '0' },
            ],
        }),
    ).toBe('states RR, 50 CPU ticks');
    expect(
        nativeSummary({
            samples: [
                { at: 'a', state: 'D', utime: 1, stime: 1, wchan: 'io_schedule' },
                { at: 'b', state: 'D', utime: 1, stime: 1, wchan: 'io_schedule', syscall: '17' },
            ],
        }),
    ).toBe('states DD, 0 CPU ticks, wchan io_schedule, syscall 17');
    expect(nativeSummary({ samples: [{ at: 'a', error: 'EACCES' }] })).toBe('thread state unreadable');
});

it('reads HUNG_EXIT_SECONDS: 120 s in production, off elsewhere, 0 turns it off', () => {
    expect(hungExitMsFromEnv({ NODE_ENV: 'production' })).toBe(120_000);
    expect(hungExitMsFromEnv({})).toBe(0);
    expect(hungExitMsFromEnv({ NODE_ENV: 'development', HUNG_EXIT_SECONDS: '60' })).toBe(60_000);
    expect(hungExitMsFromEnv({ NODE_ENV: 'production', HUNG_EXIT_SECONDS: '0' })).toBe(0);
    expect(hungExitMsFromEnv({ HUNG_EXIT_SECONDS: ' 3600 ' })).toBe(3_600_000);
    for (const bad of ['10', '29', '3601', '1.5', 'soon', '-1']) {
        expect(() => hungExitMsFromEnv({ HUNG_EXIT_SECONDS: bad })).toThrow(/HUNG_EXIT_SECONDS/);
    }
});

it('counts silence only while the heartbeat stops, and starts over after the whole process was frozen', () => {
    let state = { beats: 0, changedAt: 0, polledAt: 0 };
    // Ticking: never hung.
    for (let at = 1000; at <= 10_000; at += 1000) {
        const step = watchStep(state, at / 1000, at, 3000);
        expect(step.hungMs).toBe(undefined);
        state = step.state;
    }
    // Silent from 10 s: hung once 3 s have passed.
    expect(watchStep(state, 10, 11_000, 3000).hungMs).toBe(undefined);
    state = watchStep(state, 10, 11_000, 3000).state;
    state = watchStep(state, 10, 12_000, 3000).state;
    expect(watchStep(state, 10, 13_000, 3000).hungMs).toBe(3000);
    // The worker itself polled 60 s late (SIGSTOP, a paused container): the wait starts over.
    const frozen = watchStep({ beats: 5, changedAt: 0, polledAt: 1000 }, 5, 61_000, 3000);
    expect(frozen.hungMs).toBe(undefined);
    expect(frozen.state.changedAt).toBe(61_000);
});

function deps(overrides: Partial<EscalateDeps> = {}, files: Record<string, string> = {}) {
    const lines: string[] = [];
    const kills: [number, string][] = [];
    const reports: object[] = [];
    const reader = fakeProc({ '/proc/42/task/42/stat': stat('D', 7), ...files });
    const all: EscalateDeps = {
        log: async (line) => {
            lines.push(line);
        },
        kill: (pid, signal) => kills.push([pid, signal]),
        sleep: (ms) => new Promise((resolve) => setTimeout(resolve, Math.min(ms, 50))),
        readFile: async (path) => reader.read(path),
        readDir: async (path) => reader.list(path),
        writeReport: async (dir, report, at) => {
            reports.push(report);
            return writeHungReport(dir, report, at);
        },
        beats: () => 9,
        ...overrides,
    };
    return { lines, kills, reports, deps: all };
}

const data = { pid: 42, samples: 3, sampleMs: 1, reportMs: 3000 };

it('writes the report, logs the line and ends the process with SIGKILL', async () => {
    const dir = scratch();
    const { lines, kills, deps: all } = deps();
    expect(await escalate({ ...data, reportDir: dir }, 121_000, all)).toBe(true);
    expect(kills).toEqual([[42, 'SIGKILL']]);
    const [name] = readdirSync(dir);
    expect(name).toMatch(/^hung-.*\.json$/);
    const report = JSON.parse(readFileSync(join(dir, name!), 'utf8'));
    expect(report.silentMs).toBe(121_000);
    expect(report.native.pid).toBe(42);
    expect(report.native.samples.map((sample: { state: string }) => sample.state)).toEqual(['D', 'D', 'D']);
    expect(lines).toEqual([
        `Hung: the main thread has not run for 121 s (states DDD, 0 CPU ticks); report ${join(dir, name!)}; exiting with SIGKILL.`,
    ]);
});

it('reads the whole process through the same async reads', async () => {
    const { reports, deps: all } = deps(
        {},
        {
            '/proc/1/task/1/stat': stat('S', 40),
            '/proc/1/task/12/stat': stat('R', 900, 'V8 DefaultWorke'),
            '/proc/1/status': 'VmRSS:\t  812345 kB\n',
        },
    );
    await escalate({ ...data, pid: 1, reportDir: scratch() }, 120_000, all);
    expect(reports[0]).toMatchObject({
        native: {
            status: { VmRSS: '812345 kB' },
            threads: [
                { tid: 1, state: 'S' },
                { tid: 12, name: 'V8 DefaultWorke', state: 'R' },
            ],
        },
    });
});

it('still kills on time when the disk holds the report, the line and the reads', async () => {
    const never = () => new Promise<never>(() => {});
    const { kills, deps: all } = deps({
        readFile: never,
        readDir: never,
        writeReport: never,
        log: never,
        sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    });
    const started = Date.now();
    expect(await escalate({ ...data, reportDir: '/stuck', reportMs: 200 }, 120_000, all)).toBe(true);
    expect(kills).toEqual([[42, 'SIGKILL']]);
    expect(Date.now() - started).toBeLessThan(2000);
});

it('ends nothing when the thread ran again, while sampling or while reporting', async () => {
    let beats = 0;
    const sampling = deps({ beats: () => beats++ });
    expect(await escalate(data, 120_000, sampling.deps)).toBe(false);
    expect(sampling.kills).toEqual([]);
    expect(sampling.lines.at(-1)).toMatch(/ran again after 120 s/);
    // The heartbeat moves only while the report is written: still no kill.
    let reported = false;
    const reporting = deps({
        beats: () => (reported ? 10 : 9),
        writeReport: async () => {
            reported = true;
            return undefined;
        },
    });
    expect(await escalate({ ...data, reportDir: scratch() }, 120_000, reporting.deps)).toBe(false);
    expect(reporting.kills).toEqual([]);
});

it('as PID 1 it reports and says it cannot exit, since the kernel drops the SIGKILL', async () => {
    const { lines, kills, deps: all } = deps({}, { '/proc/1/task/1/stat': stat('S', 1) });
    expect(await escalate({ ...data, pid: 1, samples: 1 }, 120_000, all)).toBe(true);
    expect(kills).toEqual([]);
    expect(lines[0]).toMatch(/PID 1.*tini/);
});

it('keeps the newest five reports', async () => {
    const dir = scratch();
    for (let index = 0; index < 6; index++) {
        const path = join(dir, `hung-old-${index}.json`);
        writeFileSync(path, '{}');
        utimesSync(path, new Date(1000 * index), new Date(1000 * index));
    }
    await writeHungReport(dir, { at: 'now' }, new Date('2026-12-21T06:17:46.000Z'));
    expect(readdirSync(dir).sort()).toEqual([
        'hung-2026-12-21T06-17-46-000Z.json',
        'hung-old-2.json',
        'hung-old-3.json',
        'hung-old-4.json',
        'hung-old-5.json',
    ]);
});

// The real thing: a child process starts the watchdog (Node loads the
// module's source as it is), then blocks its main thread in native code
// (a synchronous child process) or keeps a slow loop turning.
const module = fileURLToPath(new URL('../src/server/runtime/hung-watchdog.ts', import.meta.url));

function run(body: string, reportDir: string) {
    const script = [
        `import { startHungWatchdog } from ${JSON.stringify(module)};`,
        "import { execFileSync } from 'node:child_process';",
        `startHungWatchdog({ thresholdMs: 1500, pollMs: 100, samples: 3, sampleMs: 50, reportDir: ${JSON.stringify(reportDir)} });`,
        body,
    ].join('\n');
    const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', (chunk) => (stderr += String(chunk)));
    return new Promise<{ code: number | null; signal: NodeJS.Signals | null; stderr: string; ms: number }>(
        (resolve) => {
            const started = Date.now();
            child.on('exit', (code, signal) => resolve({ code, signal, stderr, ms: Date.now() - started }));
        },
    );
}

it.skipIf(process.platform !== 'linux')(
    'ends a process whose main thread is stuck in native code, with what it was doing',
    async () => {
        const dir = scratch();
        const result = await run("setTimeout(() => execFileSync('sleep', ['30']), 300);", dir);
        expect(result.signal).toBe('SIGKILL');
        expect(result.ms).toBeLessThan(15_000);
        expect(result.stderr).toMatch(/Hung: the main thread has not run for 2 s \(states SSS/);
        const [name] = readdirSync(dir);
        const report = JSON.parse(readFileSync(join(dir, name!), 'utf8'));
        // Sleeping in wait4 for its child: S, no CPU.
        expect(report.native.samples[0].state).toBe('S');
        expect(report.native.status.VmRSS).toMatch(/kB$/);
    },
    30_000,
);

it.skipIf(process.platform !== 'linux')(
    'leaves a slow loop that keeps turning alone, like a long drain',
    async () => {
        const dir = scratch();
        // Four seconds of 400 ms native blocks with the loop turning between them.
        const result = await run(
            [
                'const until = Date.now() + 4000;',
                "const step = () => { execFileSync('sleep', ['0.4']); if (Date.now() < until) setTimeout(step, 10); else process.exit(0); };",
                'setTimeout(step, 10);',
            ].join('\n'),
            dir,
        );
        expect(result.code).toBe(0);
        expect(result.stderr).not.toMatch(/Hung:/);
        expect(readdirSync(dir)).toEqual([]);
    },
    30_000,
);
