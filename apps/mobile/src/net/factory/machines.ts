import { BrokerError, type BrokerConnection, call } from './waiting';

// The factory app's Machines client: the broker's own machine and the machines that run work for it
// (rog today), read from Factory Live's snapshot (`GET /api/live`, BROKER.md "Factory Live"). The broker
// has no machines route of its own yet. Live is shown to every paired client while some profile in
// profiles.yaml lists `live` in `remote:`; with none (or no snapshot yet) it answers 404, which
// `loadMachines` reports as `shown: false`, never as an error.
// Through the Factory plugin (`GET /api/live` on the plugin's origin, its README "Live") the answer is the plugin's
// board instead: every linked machine's latest reading, `{ now, machines: [{ host, at, load, slots, stale }] }`, with
// no memory and no remote runners. `readMachines` takes either; a plugin machine's id is its name there.
// The plugin's own machines read (`GET /api/app/machines`, socio-plugins#293) lists every machine this person keeps
// from the plugin's records, not only those that push to the phone: its host name, its kind (null until the plugin
// knows it), whether it is online, when it was last seen (ISO), and its last reading's load, gates and sessions (null
// while offline, or without a current reading); `loadMachines` asks it first and goes on to Live while it isn't there.
// Node-only, like waiting.ts. Live's snapshot changes every 30 s and carries no signal on
// `/api/events`, so the app reads it on a timer (`MACHINES_REFRESH_MS`) rather than holding a second stream.

/** Live's own tick: a reading never changes faster than this. */
export const MACHINES_REFRESH_MS = 30_000;

/** The broker's own machine: Live's snapshot gives it no id or name. */
export const LOCAL_MACHINE_ID = 'local';

/** `offline`: the plugin's machines read says no reading came lately (the machine may just be off, unlike a runner
 * the broker can't reach). */
export type MachineState = 'ok' | 'unreachable' | 'offline' | 'unknown';

/** What the machine is, from its hardware record (the plugin's machines read only); null when unknown. */
export type MachineKind = 'server' | 'laptop';

export interface Machine {
    /** `local` for the broker's own machine, else the broker's id for it (`rog`). */
    readonly id: string;
    /** The broker's label for it, or null when it gives none (the local machine). */
    readonly label: string | null;
    readonly state: MachineState;
    /** The 5-minute load average, or null when unknown. */
    readonly load5: number | null;
    readonly cores: number | null;
    /** Memory in use, 0 to 1, or null when unknown. */
    readonly memoryUsed: number | null;
    /** Gates running or waiting for load, and gates queued; null when the machine doesn't report gates. */
    readonly gatesRunning: number | null;
    readonly gatesQueued: number | null;
    /** When it was last read well, in milliseconds since the epoch, or null. */
    readonly readAt: number | null;
    /** Server or laptop, when the plugin's machines read knows it; absent or null otherwise. */
    readonly kind?: MachineKind | null;
    /** The sessions its last reading counted (the plugin's machines read); absent or null when it doesn't say. */
    readonly sessions?: number | null;
}

export type MachinesAnswer =
    | { readonly shown: true; readonly machines: readonly Machine[]; readonly at: number }
    | { readonly shown: false };

type Json = Readonly<Record<string, unknown>>;
const isRecord = (value: unknown): value is Json =>
    typeof value === 'object' && value !== null && !Array.isArray(value);
const numOrNull = (value: unknown): number | null =>
    typeof value === 'number' && Number.isFinite(value) ? value : null;

/** Live's load is `[1, 5, 15]`-minute averages, sometimes shorter. */
function load5(value: unknown): number | null {
    if (!Array.isArray(value)) {
        return numOrNull(value);
    }
    return numOrNull(value[1]) ?? numOrNull(value[0]);
}

function memoryUsed(raw: Json): number | null {
    const total = numOrNull(raw.memTotal);
    const available = numOrNull(raw.memAvailable);
    if (total === null || available === null || total <= 0) {
        return null;
    }
    return Math.min(1, Math.max(0, (total - available) / total));
}

function readLocal(raw: unknown, at: number): Machine {
    if (!isRecord(raw)) {
        throw new TypeError("Live's host isn't an object.");
    }
    return {
        id: LOCAL_MACHINE_ID,
        label: null,
        state: 'ok',
        load5: load5(raw.load),
        cores: numOrNull(raw.cores),
        memoryUsed: memoryUsed(raw),
        gatesRunning: numOrNull(raw.gatesRunning),
        gatesQueued: numOrNull(raw.gateQueue),
        readAt: at,
    };
}

function readRemote(raw: unknown): Machine {
    if (!isRecord(raw) || typeof raw.id !== 'string') {
        throw new TypeError('A remote machine in Live has no id.');
    }
    const state: MachineState = raw.state === 'ok' || raw.state === 'unreachable' ? raw.state : 'unknown';
    const ok = state === 'ok';
    return {
        id: raw.id,
        label: typeof raw.label === 'string' && raw.label.trim() !== '' ? raw.label : null,
        state,
        load5: ok ? load5(raw.load) : null,
        cores: ok ? numOrNull(raw.nproc) : null,
        memoryUsed: ok ? memoryUsed(raw) : null,
        // A remote machine reports the runs it holds, not slots: running is how many, nothing queues there.
        gatesRunning: ok && Array.isArray(raw.runs) ? raw.runs.length : null,
        gatesQueued: null,
        readAt: ok ? numOrNull(raw.at) : numOrNull(raw.lastOkAt),
    };
}

/** One machine of the plugin's board: its load as the machine read it, and its gate slots summed. */
function readPluginMachine(raw: unknown): Machine {
    if (!isRecord(raw) || typeof raw.host !== 'string' || raw.host === '') {
        throw new TypeError("A machine on the plugin's Live board has no name.");
    }
    const load = isRecord(raw.load) ? raw.load : {};
    // No slots, or an empty list: the machine doesn't report gates, which is unknown rather than none running.
    const slots = Array.isArray(raw.slots) && raw.slots.length > 0 ? raw.slots.filter(isRecord) : null;
    const sum = (key: string) => (slots ? slots.reduce((n, slot) => n + (numOrNull(slot[key]) ?? 0), 0) : null);
    const running = sum('running');
    const loadWait = sum('loadWait');
    // A machine whose readings stopped coming (the plugin's `stale`, over 2 minutes) is out of reach for now: like a
    // remote runner that doesn't answer, its old numbers aren't shown, only when it was last read.
    const ok = raw.stale !== true;
    return {
        id: raw.host,
        label: raw.host,
        state: ok ? 'ok' : 'unreachable',
        load5: ok ? (numOrNull(load.five) ?? numOrNull(load.one)) : null,
        cores: ok ? numOrNull(load.cores) : null,
        memoryUsed: null,
        // As the broker counts them: running or waiting for load, and queued.
        gatesRunning: ok && running !== null && loadWait !== null ? running + loadWait : null,
        gatesQueued: ok ? sum('queued') : null,
        readAt: numOrNull(raw.at),
    };
}

export function readMachines(raw: unknown): MachinesAnswer {
    if (!isRecord(raw)) {
        throw new TypeError("Live's snapshot isn't an object.");
    }
    if (Array.isArray(raw.machines) && raw.host === undefined) {
        const now = numOrNull(raw.now);
        if (now === null) {
            throw new TypeError("The plugin's Live board has no time.");
        }
        return { shown: true, machines: raw.machines.map(readPluginMachine), at: now };
    }
    const at = numOrNull(raw.at);
    if (at === null) {
        throw new TypeError("Live's snapshot has no time.");
    }
    const remote = Array.isArray(raw.remoteHosts) ? raw.remoteHosts.map(readRemote) : [];
    return { shown: true, machines: [readLocal(raw.host, at), ...remote], at };
}

/** A time as the plugin sends it: milliseconds since the epoch, or an ISO date; null when neither. */
function timeOrNull(value: unknown): number | null {
    if (typeof value === 'string') {
        const ms = Date.parse(value);
        return Number.isNaN(ms) ? null : ms;
    }
    return numOrNull(value);
}

/** A count the plugin sends, or null: never negative, never a fraction. */
const countOrNull = (value: unknown): number | null => {
    const n = numOrNull(value);
    return n === null || n < 0 ? null : Math.floor(n);
};

/** One row of the plugin's machines read: a machine this person keeps, online or not, with its last reading. */
function readAppMachine(raw: unknown): Machine {
    if (!isRecord(raw) || typeof raw.id !== 'string' || raw.id === '') {
        throw new TypeError("A machine in the plugin's machines read has no id.");
    }
    const name = typeof raw.name === 'string' && raw.name.trim() !== '' ? raw.name : raw.id;
    const online = raw.online === true;
    return {
        id: raw.id,
        label: name,
        state: online ? 'ok' : 'offline',
        // An offline machine's old numbers aren't shown, only when it was last read (as Live's stale ones).
        load5: online ? numOrNull(raw.load5) : null,
        cores: online ? numOrNull(raw.cores) : null,
        memoryUsed: null,
        gatesRunning: online ? countOrNull(raw.gatesRunning) : null,
        gatesQueued: online ? countOrNull(raw.gatesQueued) : null,
        readAt: timeOrNull(raw.seenAt),
        kind: raw.kind === 'server' || raw.kind === 'laptop' ? raw.kind : null,
        sessions: online ? countOrNull(raw.sessions) : null,
    };
}

/** The plugin's machines read (`{ machines: [...] }`, no clock of its own: read at the phone's time); a row it can't
 * read is left out. */
export function readAppMachines(raw: unknown, nowMs: number = Date.now()): MachinesAnswer {
    if (!isRecord(raw) || !Array.isArray(raw.machines)) {
        throw new TypeError("The plugin's machines read isn't a list of machines.");
    }
    const machines: Machine[] = [];
    for (const row of raw.machines) {
        try {
            machines.push(readAppMachine(row));
        } catch {
            // One unreadable row doesn't hide the rest.
        }
    }
    return { shown: true, machines, at: nowMs };
}

export async function loadMachines(connection: BrokerConnection, signal?: AbortSignal): Promise<MachinesAnswer> {
    // The plugin's machines read first: every machine kept, from its records. Without it (a 404: an older plugin, or
    // a broker reached directly), Live's snapshot, as before.
    try {
        return readAppMachines(await call(connection, 'GET', '/api/machines', undefined, signal));
    } catch (error) {
        if (!(error instanceof BrokerError && error.status === 404)) {
            throw error;
        }
    }
    try {
        return readMachines(await call(connection, 'GET', '/api/live', undefined, signal));
    } catch (error) {
        if (error instanceof BrokerError && error.status === 404) {
            return { shown: false };
        }
        throw error;
    }
}
