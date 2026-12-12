import { type BrokerConnection, call } from './waiting';

// The factory app's Accounts client: usage per account, and what is parked and why
// (`GET /api/accounts`, BROKER.md). Node-only, like waiting.ts. Names are the owner's aliases
// (or the generated labels), never a login or profile name.

export interface ParkedSession {
    readonly task: string;
    readonly reason: string;
    /** When it may resume, in seconds since the epoch, or null. */
    readonly until: number | null;
}

export interface AccountUsage {
    /** The display name. */
    readonly account: string;
    /** The harness the account is for ("claude", "codex"). */
    readonly harness: string;
    /** Usage of the 5-hour and weekly windows in percent, null when unknown. */
    readonly pct5h: number | null;
    readonly pct7d: number | null;
    /** When each window resets, in seconds since the epoch, or null. */
    readonly resets5h: number | null;
    readonly resets7d: number | null;
    readonly status: string;
    /** Using it could cost money beyond the plan. */
    readonly paidRisk: boolean;
    readonly parked: readonly ParkedSession[];
}

/** The usage at which a session parks (`park.five_hour`, `park.weekly` in BROKER.md), in percent; null when unknown. */
export interface ParkThresholds {
    readonly fiveHour: number | null;
    readonly weekly: number | null;
}

export interface AccountsList {
    readonly accounts: readonly AccountUsage[];
    readonly thresholds: ParkThresholds;
    /** The broker's clock, in milliseconds since the epoch. */
    readonly now: number;
}

type Json = Readonly<Record<string, unknown>>;
const isRecord = (value: unknown): value is Json =>
    typeof value === 'object' && value !== null && !Array.isArray(value);
const str = (value: unknown, name: string): string => {
    if (typeof value !== 'string') {
        throw new TypeError(`The broker's ${name} isn't text.`);
    }
    return value;
};
const numOrNull = (value: unknown): number | null =>
    typeof value === 'number' && Number.isFinite(value) ? value : null;

function readParked(raw: unknown): ParkedSession {
    if (!isRecord(raw)) {
        throw new TypeError("A parked session isn't an object.");
    }
    return {
        task: str(raw.task, 'task'),
        reason: typeof raw.reason === 'string' ? raw.reason : 'unknown',
        until: numOrNull(raw.until),
    };
}

function readAccount(raw: unknown): AccountUsage {
    if (!isRecord(raw)) {
        throw new TypeError("An account isn't an object.");
    }
    if (!Array.isArray(raw.parked)) {
        throw new TypeError("An account's parked list isn't a list.");
    }
    return {
        account: str(raw.account, 'account'),
        harness: str(raw.harness, 'harness'),
        pct5h: numOrNull(raw.pct_5h),
        pct7d: numOrNull(raw.pct_7d),
        resets5h: numOrNull(raw.resets_5h),
        resets7d: numOrNull(raw.resets_7d),
        status: str(raw.status, 'status'),
        paidRisk: raw.paid_risk === true,
        parked: raw.parked.map(readParked),
    };
}

const percentOrNull = (value: unknown): number | null => {
    const read = numOrNull(value);
    return read !== null && read > 0 && read <= 100 ? read : null;
};

/** Read leniently: a broker without thresholds, or with odd ones, still shows its accounts. */
function readThresholds(raw: unknown): ParkThresholds {
    return isRecord(raw)
        ? { fiveHour: percentOrNull(raw.five_hour), weekly: percentOrNull(raw.weekly) }
        : { fiveHour: null, weekly: null };
}

export function readAccounts(raw: unknown): AccountsList {
    if (!isRecord(raw) || !Array.isArray(raw.accounts)) {
        throw new TypeError("The broker's accounts aren't a list.");
    }
    const now = numOrNull(raw.now);
    if (now === null) {
        throw new TypeError("The broker's clock isn't a number.");
    }
    return { accounts: raw.accounts.map(readAccount), thresholds: readThresholds(raw.thresholds), now };
}

export async function loadAccounts(connection: BrokerConnection, signal?: AbortSignal): Promise<AccountsList> {
    return readAccounts(await call(connection, 'GET', '/api/accounts', undefined, signal));
}
