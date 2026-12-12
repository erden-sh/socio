import { BrokerError, type BrokerConnection, call } from './waiting';

// The factory app's Machines client: the broker's own machine and the machines that run work for it
// (rog today), read from Factory Live's snapshot (`GET /api/live`, BROKER.md "Factory Live"). The broker
// has no machines route of its own yet. Live is shown to every paired client while some profile in
// profiles.yaml lists `live` in `remote:`; with none (or no snapshot yet) it answers 404, which
// `loadMachines` reports as `shown: false`, never as an error.
// Node-only, like waiting.ts. Live's snapshot changes every 30 s and carries no signal on
// `/api/events`, so the app reads it on a timer (`MACHINES_REFRESH_MS`) rather than holding a second stream.

/** Live's own tick: a reading never changes faster than this. */
export const MACHINES_REFRESH_MS = 30_000;

/** The broker's own machine: Live's snapshot gives it no id or name. */
export const LOCAL_MACHINE_ID = 'local';

export type MachineState = 'ok' | 'unreachable' | 'unknown';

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

export function readMachines(raw: unknown): MachinesAnswer {
    if (!isRecord(raw)) {
        throw new TypeError("Live's snapshot isn't an object.");
    }
    const at = numOrNull(raw.at);
    if (at === null) {
        throw new TypeError("Live's snapshot has no time.");
    }
    const remote = Array.isArray(raw.remoteHosts) ? raw.remoteHosts.map(readRemote) : [];
    return { shown: true, machines: [readLocal(raw.host, at), ...remote], at };
}

export async function loadMachines(connection: BrokerConnection, signal?: AbortSignal): Promise<MachinesAnswer> {
    try {
        return readMachines(await call(connection, 'GET', '/api/live', undefined, signal));
    } catch (error) {
        if (error instanceof BrokerError && error.status === 404) {
            return { shown: false };
        }
        throw error;
    }
}
