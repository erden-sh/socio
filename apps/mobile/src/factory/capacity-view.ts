import type { AccountsList, AccountUsage, ParkThresholds } from '../net/factory/accounts';
import { LOCAL_MACHINE_ID, type Machine } from '../net/factory/machines';
import type { ResourceState } from '../net/factory/resource';
import type { FactorySession } from '../net/factory/sessions';
import type { SessionsList } from '../net/factory/sessions';
import { taskMachine } from '../net/factory/task-ids';
import type { WaitingList } from '../net/factory/waiting';
import type { WorkList, WorkTask } from '../net/factory/work';
import type { ToneName } from '../theme/theme';
import type { SymbolName } from '../ui/symbols';

import { inWords, percent } from './accounts-view';
import { type SessionRow, sessionRows } from './sessions-view';
import { ago } from './waiting-view';

// What the Capacity tab and its pages say (board C1–C3), without React Native, so Node tests hold it.
// Only what the broker records: each account's two windows against the broker's own park thresholds,
// and the machines in Factory Live's snapshot. A meter turns amber at 80% and red at the threshold
// where sessions on the account park (BROKER.md), or at 100% when the broker doesn't say.

export const NEAR_PCT = 80;
const FULL_PCT = 100;

export type MeterTone = 'normal' | 'near' | 'full' | 'unknown';
export type WindowName = '5-hour' | 'Weekly';

export interface MeterReading {
    readonly name: WindowName;
    readonly pct: number | null;
    readonly tone: MeterTone;
    /** The usage at which it turns red: the park threshold, or 100. */
    readonly limit: number;
    /** When the window resets, in seconds since the epoch, or null. */
    readonly resets: number | null;
}

/** Normal under 80%, near from 80% (or never, when the limit is lower), full at the limit. */
export function meterTone(pct: number | null, limit: number): MeterTone {
    if (pct === null) {
        return 'unknown';
    }
    if (pct >= limit) {
        return 'full';
    }
    return pct >= NEAR_PCT ? 'near' : 'normal';
}

export function meters(account: AccountUsage, thresholds: ParkThresholds): readonly [MeterReading, MeterReading] {
    const reading = (name: WindowName, pct: number | null, threshold: number | null, resets: number | null) => {
        const limit = threshold ?? FULL_PCT;
        return { name, pct, tone: meterTone(pct, limit), limit, resets };
    };
    return [
        reading('5-hour', account.pct5h, thresholds.fiveHour, account.resets5h),
        reading('Weekly', account.pct7d, thresholds.weekly, account.resets7d),
    ];
}

/**
 * What an account shows for its 5-hour window when the usage read carries only the weekly one: Claude's answer
 * has no 5-hour window for some accounts (Claude main's, 2026-12-25). "Unknown" stays for an account with no
 * reading at all, and a failed read shows its own banner.
 */
export const NO_FIVE_HOUR = 'No 5-hour limit reported';

/** Whether the read reported a weekly window and no 5-hour one: no meter, `NO_FIVE_HOUR` in its place. */
export const fiveHourUnreported = (account: AccountUsage) => account.pct5h === null && account.pct7d !== null;

/** What a tone means, in the words a meter shows beside its value and says aloud. */
export interface ToneWords {
    readonly near: string;
    readonly full: string;
}
export const LIMIT_WORDS: ToneWords = { near: 'near its limit', full: 'at its limit' };
export const LOAD_WORDS: ToneWords = { near: 'busy', full: 'overloaded' };
export const MEMORY_WORDS: ToneWords = { near: 'high', full: 'full' };

/** The tone's word, or null for a plain one: shown beside the value, so color is never alone. */
export function toneWord(tone: MeterTone, words: ToneWords): string | null {
    return tone === 'near' ? words.near : tone === 'full' ? words.full : null;
}

/** "84% · near its limit": a value with its tone's word. */
export function withTone(value: string, tone: MeterTone, words: ToneWords): string {
    const word = toneWord(tone, words);
    return word === null ? value : `${value} · ${word}`;
}

/** A meter's words, which say all its color does: "Weekly: 87%, near its limit". */
export function meterWords(meter: MeterReading): string {
    const base = `${meter.name}: ${percent(meter.pct)}`;
    switch (meter.tone) {
        case 'full':
            return `${base}, at its limit`;
        case 'near':
            return `${base}, near its limit`;
        default:
            return base;
    }
}

/** The value a meter shows on Capacity: "84% · near its limit". */
export const meterValue = (meter: MeterReading) => withTone(percent(meter.pct), meter.tone, LIMIT_WORDS);

/** The right side of a meter's line on an account's page: "84% · near its limit · resets in 2 h". */
export function meterRight(meter: MeterReading, nowMs: number): string {
    const value = meterValue(meter);
    return meter.pct === null || meter.resets === null ? value : `${value} · resets ${inWords(meter.resets, nowMs)}`;
}

/** Statuses the broker gives an account it can't use or can't read: never "with room". */
const NO_ROOM_STATUS: ReadonlySet<string> = new Set(['refused', 'unreadable', 'unknown']);

/** Whether new work could run on it now: a usable status, a reading, and every reading under its limit. */
export function hasRoom(account: AccountUsage, thresholds: ParkThresholds): boolean {
    if (NO_ROOM_STATUS.has(account.status)) {
        return false;
    }
    const read = meters(account, thresholds).filter((meter) => meter.pct !== null);
    return read.length > 0 && read.every((meter) => meter.tone !== 'full');
}

/** "2 of 3": accounts with room, of every account the phone is shown. */
export function roomCount(list: AccountsList): string {
    const room = list.accounts.filter((account) => hasRoom(account, list.thresholds)).length;
    return `${room} of ${list.accounts.length}`;
}

/**
 * An account row's tile (board C1): the harness it is for, as a generic glyph in a tone, never a
 * provider's logo (no trademark assets in the app): Claude a sparkle in orange, Codex a terminal in
 * sky (the board's, and the session avatar's Codex badge), any other harness a neutral bot in slate. The row's name and its screen-reader label carry the
 * harness's name.
 */
export function harnessLook(harness: string): { readonly tone: ToneName; readonly icon: SymbolName } {
    switch (harness) {
        case 'claude':
            return { tone: 'orange', icon: 'sparkles' };
        case 'codex':
            return { tone: 'sky', icon: 'terminal' };
        default:
            return { tone: 'slate', icon: 'bot' };
    }
}

/** The working tile's words (board C1): "session running" for one, else "sessions running" (0, 2, or none read). */
export function workingLabel(count: number | null): string {
    return count === 1 ? 'session running' : 'sessions running';
}

/** The room tile's words: "account with room" when the phone is shown one account ("1 of 1"), else plural. */
export function roomLabel(list: AccountsList | null): string {
    return list?.accounts.length === 1 ? 'account with room' : 'accounts with room';
}

/** The Sessions tab's rows that are working now: what "working" counts, so both tabs agree. */
export function workingCount(rows: readonly SessionRow[]): number {
    return rows.filter((row) => row.tone === 'working').length;
}

/** A read that answered this time: a failed one's last list may be stale, so no total rests on it. */
const fresh = <T>(state: ResourceState<T>): T | null => (state.kind === 'ready' ? state.list : null);

/** What waits on you, when it answered this time and whole: else a task that asks would read as working. */
function wholeWaiting(waiting: ResourceState<WaitingList>): WaitingList | null {
    const list = fresh(waiting);
    return list !== null && list.unreadable === 0 ? list : null;
}

/**
 * How many sessions are working, or null when it can't be told: the tasks, the interactive sessions
 * and what waits on you must all have answered this time, whole (Sol r1 and r2 on #249).
 */
export function workingTotal(
    work: ResourceState<WorkList>,
    sessions: ResourceState<SessionsList>,
    waiting: ResourceState<WaitingList>,
): number | null {
    const tasks = fresh(work);
    const live = fresh(sessions);
    const asks = wholeWaiting(waiting);
    return tasks === null || live === null || asks === null
        ? null
        : workingCount(sessionRows(tasks.tasks, live.sessions, asks));
}

/** An account row's line on its right: the reset of its fuller window, "Weekly resets in 36 h". */
export function resetLine(account: AccountUsage, thresholds: ParkThresholds, nowMs: number): string | null {
    const [five, week] = meters(account, thresholds);
    const fuller = (week.pct ?? -1) > (five.pct ?? -1) ? week : five;
    return fuller.pct === null || fuller.resets === null
        ? null
        : `${fuller.name} resets ${inWords(fuller.resets, nowMs)}`;
}

/**
 * The account's page note: what the broker does at its limit (BROKER.md: a session at or over a
 * park threshold parks after its turn, and resumes on the same account once under it again).
 */
export function limitNote(account: AccountUsage, thresholds: ParkThresholds, nowMs: number): string | null {
    const all = meters(account, thresholds);
    const full = all.find((meter) => meter.tone === 'full');
    if (full !== undefined) {
        const when = full.resets === null ? '' : `, which resets ${inWords(full.resets, nowMs)}`;
        return `At its ${full.name.toLowerCase()} limit. Sessions on it park after their turn and resume under the limit${when}.`;
    }
    const near = all.find((meter) => meter.tone === 'near');
    if (near !== undefined) {
        const at = near.name === '5-hour' ? thresholds.fiveHour : thresholds.weekly;
        return at === null
            ? `Near its ${near.name.toLowerCase()} limit.`
            : `Near its ${near.name.toLowerCase()} limit. Sessions on it park at ${at}%.`;
    }
    return null;
}

/** The account's status in words, when it isn't plainly usable: "Refused by the factory". */
export function statusNote(account: AccountUsage): string | null {
    switch (account.status) {
        case 'refused':
            return "The factory won't run work on it.";
        case 'unreadable':
            return "Its usage couldn't be read.";
        case 'unknown':
            return 'No usage reading yet.';
        default:
            return null;
    }
}

/** The account a page is about: by harness and display name, since one name can serve two harnesses. */
export function findAccount(list: AccountsList | null, harness: string, name: string): AccountUsage | null {
    return list?.accounts.find((account) => account.harness === harness && account.account === name) ?? null;
}

export interface AccountRunning {
    readonly rows: readonly SessionRow[];
    /**
     * Another account shown has the same name (under another harness). A task names its account by
     * name alone, so its tasks can't be told apart and none are listed; the page says so.
     */
    readonly ambiguous: boolean;
    /** Both lists answered this time, so an empty list means nothing runs on it. */
    readonly complete: boolean;
    /**
     * Tasks aren't listed yet: what waits on you hasn't answered, and without it a task that asks
     * would read as working. (When it failed or is partial, the tasks show under `attentionNote`.)
     */
    readonly tasksPending: boolean;
}

/** Interactive sessions are Claude Code's (`/api/sessions`), so only a Claude account has them. */
const INTERACTIVE_HARNESS = 'claude';

/**
 * What runs on an account: its open tasks, and the interactive sessions signed in to it. Tasks and
 * sessions name their account by display name, so a name two harnesses share lists no tasks.
 */
export function accountRunning(
    account: AccountUsage,
    accounts: readonly AccountUsage[],
    work: ResourceState<WorkList>,
    sessions: ResourceState<SessionsList>,
    waiting: ResourceState<WaitingList>,
): AccountRunning {
    const ambiguous = accounts.some((other) => other.account === account.account && other.harness !== account.harness);
    const tasksPending = waiting.kind === 'loading';
    const tasks: readonly WorkTask[] | null =
        work.kind === 'loading' || tasksPending ? null : (work.list?.tasks ?? null);
    const live: readonly FactorySession[] | null =
        sessions.kind === 'loading' ? null : (sessions.list?.sessions ?? null);
    const rows = sessionRows(
        tasks === null || ambiguous ? null : tasks.filter((task) => task.open && task.account === account.account),
        live === null || account.harness !== INTERACTIVE_HARNESS
            ? null
            : live.filter((session) => session.account === account.account),
        waiting.kind === 'loading' ? null : waiting.list,
    );
    return {
        rows,
        ambiguous,
        complete: work.kind === 'ready' && sessions.kind === 'ready' && !tasksPending,
        tasksPending,
    };
}

/** "Another account is also named Main, …": why an ambiguous account lists no tasks. */
export const ambiguousNote = (name: string) =>
    `Another account is also named ${name}, and tasks name their account by name alone, so its tasks aren't listed here.`;

export const LOCAL_MACHINE_NAME = 'This machine';

/** Live names the broker's own machine nothing; the others by their label, else their id. */
export function machineName(machine: Machine): string {
    return machine.label ?? (machine.id === LOCAL_MACHINE_ID ? LOCAL_MACHINE_NAME : machine.id);
}

export type MachineTone = 'ok' | 'down' | 'unknown';

export function machineTone(machine: Machine): MachineTone {
    return machine.state === 'ok'
        ? 'ok'
        : machine.state === 'unreachable' || machine.state === 'offline'
          ? 'down'
          : 'unknown';
}

/** "Load 2.8 of 32": the 5-minute load average against the cores, or null when unknown. */
export function loadLine(machine: Machine): string | null {
    if (machine.load5 === null) {
        return null;
    }
    const load = machine.load5.toFixed(1);
    return machine.cores === null ? `Load ${load}` : `Load ${load} of ${machine.cores}`;
}

/** "1 gate running · 2 queued", or null when the machine doesn't report gates. */
export function gatesLine(machine: Machine): string | null {
    if (machine.gatesRunning === null) {
        return null;
    }
    const running = `${machine.gatesRunning} ${machine.gatesRunning === 1 ? 'gate' : 'gates'} running`;
    return machine.gatesQueued === null || machine.gatesQueued === 0
        ? running
        : `${running} · ${machine.gatesQueued} queued`;
}

/** A machine row's line: "Online · Load 2.8 of 32 · 1 gate running", or when it was last seen. */
export function machineLine(machine: Machine, nowMs: number): string {
    switch (machineTone(machine)) {
        case 'ok':
            return ['Online', loadLine(machine), gatesLine(machine)].filter((part) => part !== null).join(' · ');
        case 'down': {
            const word = machine.state === 'offline' ? 'Offline' : 'Unreachable';
            return machine.readAt === null ? word : `${word} · last seen ${ago(machine.readAt, nowMs)}`;
        }
        case 'unknown':
            return 'State unknown';
    }
}

/** Memory in use as a percent, or null. */
export const memoryPct = (machine: Machine): number | null =>
    machine.memoryUsed === null ? null : Math.round(machine.memoryUsed * 100);

/** Load as a share of the cores, in percent, over 100 when overloaded (the meter caps its fill); null when unknown. */
export function loadPct(machine: Machine): number | null {
    if (machine.load5 === null || machine.cores === null || machine.cores <= 0) {
        return null;
    }
    return Math.round((machine.load5 / machine.cores) * 100);
}

/** "Load 41.0 of 24, 171% of its cores, overloaded": what the load meter says aloud. */
export function loadWords(machine: Machine): string | null {
    const line = loadLine(machine);
    const pct = loadPct(machine);
    if (line === null) {
        return null;
    }
    if (pct === null) {
        return line;
    }
    const word = toneWord(meterTone(pct, 100), LOAD_WORDS);
    return `${line}, ${pct}% of its cores${word === null ? '' : `, ${word}`}`;
}

/** "Memory: 92% in use, high". */
export function memoryWords(machine: Machine): string | null {
    const pct = memoryPct(machine);
    if (pct === null) {
        return null;
    }
    const word = toneWord(meterTone(pct, 100), MEMORY_WORDS);
    return `Memory: ${pct}% in use${word === null ? '' : `, ${word}`}`;
}

export const NO_MACHINES = 'Machines show here while Factory Live is on for this phone.';
export const ACCOUNT_GONE = "This account isn't in the factory's list anymore.";
export const MACHINE_GONE = "This machine isn't in Factory Live's snapshot anymore.";
export const NO_ACCOUNT_SESSIONS = 'Nothing runs on it now.';

/** Task states that hold a session on a machine now (a queued task has none yet). */
const ON_A_MACHINE: ReadonlySet<string> = new Set(['running', 'waiting']);

/**
 * How many sessions a machine runs (board C1's "3 sessions"): the tasks running or waiting there, by the machine
 * their id names (a task id with none is the broker's own machine's); null while the tasks aren't read.
 */
export function machineSessions(machine: Machine, work: WorkList | null): number | null {
    if (work === null) {
        return null;
    }
    return work.tasks.filter(
        (task) => ON_A_MACHINE.has(task.state) && (taskMachine(task.id) ?? LOCAL_MACHINE_ID) === machine.id,
    ).length;
}

/** "load OK", "load busy" or "overloaded", by the load against the cores; null when either is unknown. */
export function loadWord(machine: Machine): string | null {
    const pct = loadPct(machine);
    if (pct === null) {
        return null;
    }
    const tone = meterTone(pct, 100);
    return tone === 'full' ? LOAD_WORDS.full : tone === 'near' ? `load ${LOAD_WORDS.near}` : 'load OK';
}

/**
 * A machine's row line on Capacity (board C1): "3 sessions · load OK" when it answers; why not when it doesn't.
 * Its page (C3) keeps the whole reading.
 */
export function machineRowLine(machine: Machine, sessions: number | null, nowMs: number): string {
    if (machineTone(machine) !== 'ok') {
        return machineLine(machine, nowMs);
    }
    const parts = [
        sessions === null ? null : `${sessions} ${sessions === 1 ? 'session' : 'sessions'}`,
        loadWord(machine) ?? loadLine(machine),
    ].filter((part) => part !== null);
    return parts.length === 0 ? 'Online' : parts.join(' · ');
}

/** A machine row's tile (board C1): a laptop for a laptop, a rack for a server or a machine of unknown kind. */
export const machineIcon = (machine: Machine): SymbolName => (machine.kind === 'laptop' ? 'laptop' : 'server-cog');
