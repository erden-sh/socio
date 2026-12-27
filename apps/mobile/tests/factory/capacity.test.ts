import { describe, expect, it } from 'vitest';

import {
    accountRunning,
    findAccount,
    gatesLine,
    hasRoom,
    limitNote,
    loadPct,
    loadWords,
    memoryWords,
    machineIcon,
    machineLine,
    machineName,
    meterRight,
    meters,
    meterTone,
    meterWords,
    resetLine,
    roomCount,
    roomLabel,
    statusNote,
    workingCount,
    workingLabel,
    harnessLook,
    workingTotal,
} from '../../src/factory/capacity-view';
import { createFixtureBroker } from '../../src/factory/dev/fixture-broker';
import { avatarLook } from '../../src/factory/session-avatar-view';
import { sessionRows } from '../../src/factory/sessions-view';
import { type AccountsList, type AccountUsage, readAccounts } from '../../src/net/factory/accounts';
import type { Machine } from '../../src/net/factory/machines';
import { loadMachines } from '../../src/net/factory/machines';
import { readSessions } from '../../src/net/factory/sessions';
import { readWaiting } from '../../src/net/factory/waiting';
import { readWork } from '../../src/net/factory/work';

// Capacity (board C1–C3): meters against the broker's park thresholds, which accounts have room, what
// counts as working (as the Sessions tab does), and the machines in Live's snapshot.

const NOW = Date.UTC(2026, 11, 11, 12, 0);
const SECONDS = NOW / 1000;
const PARK = { fiveHour: 90, weekly: 90 } as const;
/** What waits on you, answered and whole. */
const ANSWERED = {
    kind: 'ready',
    list: { items: [], sessions: [], sessionApprovals: [], signins: [], unreadable: 0, now: NOW },
} as const;
const NONE = { fiveHour: null, weekly: null } as const;

const usage = (over: Partial<AccountUsage> = {}): AccountUsage => ({
    account: 'Claude main',
    harness: 'claude',
    pct5h: 40,
    pct7d: 60,
    resets5h: SECONDS + 20 * 60,
    resets7d: SECONDS + 36 * 3600,
    status: 'ok',
    paidRisk: false,
    parked: [],
    ...over,
});

describe('a meter', () => {
    it('is amber from 80%, red at the park threshold, and unknown without a reading', () => {
        expect(meterTone(79, 90)).toBe('normal');
        expect(meterTone(80, 90)).toBe('near');
        expect(meterTone(89.9, 90)).toBe('near');
        expect(meterTone(90, 90)).toBe('full');
        expect(meterTone(100, 90)).toBe('full');
        expect(meterTone(null, 90)).toBe('unknown');
    });

    it('turns red at 100% when the broker gives no threshold, and skips amber under a low threshold', () => {
        const [five, week] = meters(usage({ pct5h: 95, pct7d: 100 }), NONE);
        expect([five.tone, five.limit, week.tone]).toEqual(['near', 100, 'full']);
        expect(meterTone(70, 75)).toBe('normal');
        expect(meterTone(78, 75)).toBe('full');
    });

    it('says in words what its color says', () => {
        const [five, week] = meters(usage({ pct5h: 84, pct7d: 92 }), PARK);
        expect(meterWords(five)).toBe('5-hour: 84%, near its limit');
        expect(meterWords(week)).toBe('Weekly: 92%, at its limit');
        expect(meterWords(meters(usage({ pct5h: null }), PARK)[0])).toBe('5-hour: unknown');
        expect(meterRight(five, NOW)).toBe('84% · near its limit · resets in 20 min');
        expect(meterRight(week, NOW)).toBe('92% · at its limit · resets in 36 h');
        expect(meterRight(meters(usage({ resets5h: null }), PARK)[0], NOW)).toBe('40%');
    });
});

describe("the tiles' words (board C1)", () => {
    it('say one session and one account in the singular, any other count in the plural', () => {
        expect(workingLabel(1)).toBe('session open');
        for (const count of [0, 2, 12, null]) {
            expect(workingLabel(count)).toBe('sessions open');
        }
        const list = (n: number) => ({ accounts: Array.from({ length: n }, () => usage()), thresholds: PARK }) as never;
        expect(roomLabel(list(1))).toBe('account with room');
        expect(roomLabel(list(3))).toBe('accounts with room');
        expect(roomLabel(list(0))).toBe('accounts with room');
        expect(roomLabel(null)).toBe('accounts with room');
    });

    it("give each account's harness a generic glyph, and any other harness a neutral one", () => {
        expect(harnessLook('claude')).toEqual({ tone: 'orange', icon: 'sparkles' });
        expect(harnessLook('codex')).toEqual({ tone: 'sky', icon: 'terminal' });
        // The same tone as the session avatar's harness badge, so one harness reads in one color everywhere.
        expect(harnessLook('codex').tone).toBe(avatarLook(undefined, 'a', 'codex').badge?.tone);
        expect(harnessLook('claude').tone).toBe(avatarLook(undefined, 'a', 'claude').badge?.tone);
        expect(harnessLook('gemini')).toEqual({ tone: 'slate', icon: 'bot' });
        expect(harnessLook('')).toEqual({ tone: 'slate', icon: 'bot' });
    });
});

describe('accounts with room', () => {
    it('are usable, read, and under every threshold', () => {
        expect(hasRoom(usage(), PARK)).toBe(true);
        expect(hasRoom(usage({ pct7d: 90 }), PARK)).toBe(false);
        expect(hasRoom(usage({ pct7d: 89 }), PARK)).toBe(true);
        expect(hasRoom(usage({ pct5h: null }), PARK)).toBe(true);
        expect(hasRoom(usage({ pct5h: null, pct7d: null }), PARK)).toBe(false);
        for (const status of ['refused', 'unreadable', 'unknown']) {
            expect(hasRoom(usage({ status }), PARK)).toBe(false);
        }
        // Without thresholds, only a full window takes the room.
        expect(hasRoom(usage({ pct7d: 95 }), NONE)).toBe(true);
        expect(hasRoom(usage({ pct7d: 100 }), NONE)).toBe(false);
    });

    it('count every account shown, the refused ones too', () => {
        const list: AccountsList = {
            now: NOW,
            thresholds: PARK,
            accounts: [usage(), usage({ account: 'Team', pct5h: 100 }), usage({ account: 'Old', status: 'refused' })],
        };
        expect(roomCount(list)).toBe('1 of 3');
    });
});

describe('an account', () => {
    it('shows the reset of its fuller window', () => {
        expect(resetLine(usage(), PARK, NOW)).toBe('Weekly resets in 36 h');
        expect(resetLine(usage({ pct5h: 70 }), PARK, NOW)).toBe('5-hour resets in 20 min');
        expect(resetLine(usage({ pct5h: null, pct7d: null }), PARK, NOW)).toBe(null);
    });

    it('says what its park threshold means, and only what the broker does', () => {
        expect(limitNote(usage(), PARK, NOW)).toBe(null);
        expect(limitNote(usage({ pct7d: 84 }), PARK, NOW)).toBe('Near its weekly limit. Sessions on it park at 90%.');
        expect(limitNote(usage({ pct7d: 84 }), NONE, NOW)).toBe('Near its weekly limit.');
        expect(limitNote(usage({ pct5h: 100 }), PARK, NOW)).toBe(
            'At its 5-hour limit. Sessions on it park after their turn and resume under the limit, which resets in 20 min.',
        );
    });

    it("says when the broker won't use it or can't read it", () => {
        expect(statusNote(usage())).toBe(null);
        expect(statusNote(usage({ status: 'limited' }))).toBe(null);
        expect(statusNote(usage({ status: 'refused' }))).toBe("The factory won't run work on it.");
        expect(statusNote(usage({ status: 'unreadable' }))).toBe("Its usage couldn't be read.");
    });

    it('is found by harness and name, as one name can serve two harnesses', () => {
        const list: AccountsList = {
            now: NOW,
            thresholds: PARK,
            accounts: [
                usage({ account: 'Main', harness: 'claude' }),
                usage({ account: 'Main', harness: 'codex', pct5h: 5 }),
            ],
        };
        expect(findAccount(list, 'codex', 'Main')?.pct5h).toBe(5);
        expect(findAccount(list, 'claude', 'Spare')).toBe(null);
        expect(findAccount(null, 'claude', 'Main')).toBe(null);
    });
});

describe('the fixture broker, as Capacity reads it', () => {
    const fixture = createFixtureBroker();
    const read = async (path: string) => {
        const response = await fixture.fetch(`${fixture.origin}${path}`, { method: 'GET', headers: {} });
        return response.json() as Promise<unknown>;
    };

    it('counts what is working as the Sessions tab does', async () => {
        const rows = sessionRows(
            readWork(await read('/api/work')).tasks,
            readSessions(await read('/api/sessions')).sessions,
            readWaiting(await read('/api/waiting')),
        );
        const working = workingCount(rows);
        expect(working).toBe(rows.filter((row) => row.state === 'Working').length);
        expect(working).toBeGreaterThan(0);
    });

    it("lists an account's open tasks and the sessions signed in to it, nothing else", async () => {
        const accounts = readAccounts(await read('/api/accounts'));
        const work = readWork(await read('/api/work'));
        const sessions = readSessions(await read('/api/sessions'));
        const main = findAccount(accounts, 'claude', 'Claude main')!;
        const ready = <T>(list: T) => ({ kind: 'ready', list }) as const;
        const { rows, ambiguous, complete } = accountRunning(
            main,
            accounts.accounts,
            ready(work),
            ready(sessions),
            ANSWERED,
        );
        expect([ambiguous, complete]).toEqual([false, true]);
        const ids = new Set(rows.map((row) => row.key));
        for (const task of work.tasks) {
            expect(ids.has(`task:${task.id}`)).toBe(task.open && task.account === 'Claude main');
        }
        for (const session of sessions.sessions) {
            expect(ids.has(`session:${session.id}`)).toBe(session.account === 'Claude main');
        }
        expect(roomCount(accounts)).toBe('3 of 5');
    });

    it('names the machines and says what Live knows of each', async () => {
        const answer = await loadMachines(fixture);
        expect(answer.shown).toBe(true);
        const machines = answer.shown ? answer.machines : [];
        expect(machines.map(machineName)).toEqual(['This machine', 'Laptop', 'Mini']);
        const at = answer.shown ? answer.at : 0;
        expect(machineLine(machines[0]!, at)).toBe('Online · Load 2.8 of 32 · 1 gate running · 2 queued');
        expect(machineLine(machines[2]!, at)).toBe('Unreachable · last seen 3 h ago');
    });
});

describe('a machine', () => {
    const machine = (over: Partial<Machine> = {}): Machine => ({
        id: 'm-1',
        label: null,
        state: 'ok',
        load5: 6,
        cores: 24,
        memoryUsed: 0.5,
        gatesRunning: 0,
        gatesQueued: null,
        readAt: NOW,
        ...over,
    });

    it("takes its tile from its kind and says Offline when the plugin's read has no recent reading", () => {
        expect(machineIcon(machine({ kind: 'laptop' }))).toBe('laptop');
        expect(machineIcon(machine({ kind: 'server' }))).toBe('server-cog');
        expect(machineIcon(machine({ kind: null }))).toBe('server-cog');
        expect(machineIcon(machine())).toBe('server-cog');
        expect(machineLine(machine({ state: 'offline', readAt: NOW - 2 * 3_600_000 }), NOW)).toBe(
            'Offline · last seen 2 h ago',
        );
        expect(machineLine(machine({ state: 'offline', readAt: null }), NOW)).toBe('Offline');
    });

    it('goes by its id when Live gives a remote machine no label', () => {
        expect(machineName(machine())).toBe('m-1');
    });

    it('shows its load against its cores, capped, and nothing it does not know', () => {
        expect(loadPct(machine())).toBe(25);
        expect(loadPct(machine({ load5: 40 }))).toBe(167);
        expect(loadWords(machine({ load5: 40 }))).toBe('Load 40.0 of 24, 167% of its cores, overloaded');
        expect(loadWords(machine({ load5: 20 }))).toBe('Load 20.0 of 24, 83% of its cores, busy');
        expect(loadWords(machine())).toBe('Load 6.0 of 24, 25% of its cores');
        expect(memoryWords(machine({ memoryUsed: 1 }))).toBe('Memory: 100% in use, full');
        expect(memoryWords(machine({ memoryUsed: 0.85 }))).toBe('Memory: 85% in use, high');
        expect(loadPct(machine({ cores: null }))).toBe(null);
        expect(machineLine(machine({ cores: null, gatesRunning: null }), NOW)).toBe('Online · Load 6.0');
        expect(gatesLine(machine({ gatesRunning: 2, gatesQueued: 0 }))).toBe('2 gates running');
        expect(machineLine(machine({ state: 'unknown' }), NOW)).toBe('State unknown');
        expect(machineLine(machine({ state: 'unreachable', readAt: null }), NOW)).toBe('Unreachable');
    });
});

describe('what Capacity says when a read fails (Sol r1 on #249)', () => {
    const task = (over: Record<string, unknown> = {}) =>
        ({
            id: 't-1',
            parent: null,
            state: 'running',
            kind: null,
            goal: 'Build',
            label: 'Main',
            account: 'Main',
            waitReason: null,
            sessionState: null,
            parkReason: null,
            turns: 1,
            pct5h: null,
            pct7d: null,
            updated: NOW,
            open: true,
            chat: true,
            ...over,
        }) as never;
    const session = (over: Record<string, unknown> = {}) =>
        ({
            id: 's-1',
            name: 'docs',
            label: 'Main',
            account: 'Main',
            state: 'working',
            since: NOW,
            text: '',
            more: false,
            reply: true,
            ...over,
        }) as never;
    const work = { kind: 'ready', list: { tasks: [task()], profiles: [], kinds: [], now: NOW } } as const;
    const sessions = { kind: 'ready', list: { sessions: [session()], now: NOW } } as const;
    const failed = <T>(list: T | null) =>
        ({ kind: 'failed', message: 'The factory could not be reached.', list }) as const;

    const host = (over: Partial<Machine> = {}): Machine => ({
        id: 'm-1',
        label: null,
        state: 'ok',
        load5: 6,
        cores: 24,
        memoryUsed: 0.5,
        gatesRunning: 0,
        gatesQueued: null,
        readAt: NOW,
        ...over,
    });
    const machinesRead = (...machines: Machine[]) =>
        ({ kind: 'ready', list: { shown: true, machines, at: NOW } }) as const;
    const noMachines = { kind: 'ready', list: { shown: false } } as const;

    it("counts the machines' own sessions when each machine that answers says its count, as the rows under it do", () => {
        // factory-393: the host listed 8 while the tile said 2; the rows and the tile now count the same thing.
        const read = machinesRead(
            host({ id: 'm-1', sessions: 5 }),
            host({ id: 'm-2', sessions: 3 }),
            host({ id: 'm-3', state: 'offline', sessions: null }),
        );
        expect(workingTotal(read, work, sessions)).toBe(8);
        // The machines' count stands without the tasks or the sessions read.
        expect(workingTotal(read, failed(null), { kind: 'loading' })).toBe(8);
    });

    it("keeps each machine's own count and counts the lists for one with none, as its row does (Sol r1)", () => {
        // A reports 8; B is online with no reading, so its row and the tile count its task and the interactive session.
        const read = machinesRead(host({ id: 'local', sessions: 8 }), host({ id: 'm-b', sessions: null }));
        const onB = {
            kind: 'ready',
            list: { tasks: [task({ id: 't-1@m-b' })], profiles: [], kinds: [], now: NOW },
        } as const;
        const liveOnB = { kind: 'ready', list: { sessions: [session({ machine: 'm-b' })], now: NOW } } as const;
        expect(workingTotal(read, onB, liveOnB)).toBe(10);
        // Without the lists, B can't be counted, so neither can the tile.
        expect(workingTotal(read, failed(null), liveOnB)).toBe(null);
    });

    it('counts the open tasks and the interactive sessions when no machine is shown, and on a machine with no count', () => {
        const idle = {
            kind: 'ready',
            list: { sessions: [session(), session({ id: 's-2', state: 'idle' })], now: NOW },
        } as const;
        const tasks = {
            kind: 'ready',
            list: {
                tasks: [
                    task(),
                    task({ id: 't-2', state: 'waiting' }),
                    task({ id: 't-3', state: 'queued' }),
                    task({ id: 't-4', state: 'done', open: false }),
                ],
                profiles: [],
                kinds: [],
                now: NOW,
            },
        } as const;
        // Running and waiting hold a session; queued and done don't. Idle interactive sessions are open too.
        // m-2 says no count, and the lists put nothing on it: 4 + 0.
        expect(workingTotal(machinesRead(host({ sessions: 4 }), host({ id: 'm-2' })), tasks, idle)).toBe(4);
        expect(workingTotal(noMachines, tasks, idle)).toBe(4);
        expect(workingTotal({ kind: 'loading' }, work, sessions)).toBe(2);
        expect(workingTotal(failed(null), work, sessions)).toBe(2);
    });

    it('gives no total from its own reads unless the tasks and the sessions both answered this time', () => {
        expect(workingTotal(noMachines, work, failed(null))).toBe(null);
        expect(workingTotal(noMachines, work, failed(sessions.list))).toBe(null);
        expect(workingTotal(noMachines, failed(work.list), sessions)).toBe(null);
        expect(workingTotal(noMachines, { kind: 'loading' }, sessions)).toBe(null);
        // A failed machines read's last list may be stale, so it doesn't count either.
        expect(workingTotal(failed(machinesRead(host({ sessions: 9 })).list), work, failed(null))).toBe(null);
    });

    it("lists an account's tasks only once what waits on you answered", () => {
        const main = usage({ account: 'Main', harness: 'claude' });
        const pending = accountRunning(main, [main], work, sessions, { kind: 'loading' });
        expect(pending).toMatchObject({ tasksPending: true, complete: false });
        expect(pending.rows.map((row) => row.key)).toEqual(['session:s-1']);
        // A failed read still lists them, under the page's warning that one may be waiting on you.
        const failedRead = accountRunning(main, [main], work, sessions, failed(null));
        expect(failedRead.tasksPending).toBe(false);
        expect(failedRead.rows.map((row) => row.key).sort()).toEqual(['session:s-1', 'task:t-1']);
    });

    it("never says nothing runs on an account when a list didn't answer", () => {
        const main = usage({ account: 'Main', harness: 'claude' });
        const none = { kind: 'ready', list: { tasks: [], profiles: [], kinds: [], now: NOW } } as const;
        expect(accountRunning(main, [main], none, failed(null), ANSWERED)).toMatchObject({ rows: [], complete: false });
        expect(accountRunning(main, [main], failed(null), sessions, ANSWERED).complete).toBe(false);
        expect(
            accountRunning(main, [main], none, { kind: 'ready', list: { sessions: [], now: NOW } }, ANSWERED),
        ).toMatchObject({
            rows: [],
            complete: true,
        });
    });

    it('lists no tasks for a name two harnesses share, and interactive sessions only on a Claude account', () => {
        const claude = usage({ account: 'Main', harness: 'claude' });
        const codex = usage({ account: 'Main', harness: 'codex' });
        const both = [claude, codex];
        const onClaude = accountRunning(claude, both, work, sessions, ANSWERED);
        expect(onClaude.ambiguous).toBe(true);
        expect(onClaude.rows.map((row) => row.key)).toEqual(['session:s-1']);
        const onCodex = accountRunning(codex, both, work, sessions, ANSWERED);
        expect(onCodex.ambiguous).toBe(true);
        expect(onCodex.rows).toEqual([]);
        // Alone, a Codex account lists its tasks, but never Claude Code's interactive sessions.
        expect(accountRunning(codex, [codex], work, sessions, ANSWERED).rows.map((row) => row.key)).toEqual([
            'task:t-1',
        ]);
        expect(
            accountRunning(claude, [claude], work, sessions, ANSWERED)
                .rows.map((row) => row.key)
                .sort(),
        ).toEqual(['session:s-1', 'task:t-1']);
    });
});
