import { describe, expect, it } from 'vitest';

import {
    accountRows,
    findAccount,
    gatesLine,
    hasRoom,
    limitNote,
    loadPct,
    machineLine,
    machineName,
    meterRight,
    meters,
    meterTone,
    meterWords,
    resetLine,
    roomCount,
    statusNote,
    workingCount,
} from '../../src/factory/capacity-view';
import { createFixtureBroker } from '../../src/factory/dev/fixture-broker';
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
        expect(meterRight(five, NOW)).toBe('84% · resets in 20 min');
        expect(meterRight(meters(usage({ resets5h: null }), PARK)[0], NOW)).toBe('40%');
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
        const rows = accountRows(main, work.tasks, sessions.sessions, null);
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

    it('goes by its id when Live gives a remote machine no label', () => {
        expect(machineName(machine())).toBe('m-1');
    });

    it('shows its load against its cores, capped, and nothing it does not know', () => {
        expect(loadPct(machine())).toBe(25);
        expect(loadPct(machine({ load5: 40 }))).toBe(100);
        expect(loadPct(machine({ cores: null }))).toBe(null);
        expect(machineLine(machine({ cores: null, gatesRunning: null }), NOW)).toBe('Online · Load 6.0');
        expect(gatesLine(machine({ gatesRunning: 2, gatesQueued: 0 }))).toBe('2 gates running');
        expect(machineLine(machine({ state: 'unknown' }), NOW)).toBe('State unknown');
        expect(machineLine(machine({ state: 'unreachable', readAt: null }), NOW)).toBe('Unreachable');
    });
});
