import { type BrokerConnection, call } from './waiting';

// The factory app's Work client: tasks and sessions across the accounts the phone may show, starting
// a task and stopping one (`GET /api/work`, `POST /api/start`, `POST /api/cancel`, BROKER.md). Node-only,
// like waiting.ts. The broker refuses a start outside a folder the profile has already used.

export interface WorkTask {
    readonly id: string;
    /** The parent task's id, or null for a top-level one. */
    readonly parent: string | null;
    /** The backlog item the task works on (`--item`, the dispatcher), or null; in the push since socio-plugins #298. */
    readonly item: string | null;
    readonly state: string;
    readonly kind: string | null;
    readonly goal: string;
    /** The profile's display label. */
    readonly label: string;
    readonly account: string | null;
    readonly waitReason: string | null;
    readonly sessionState: string | null;
    readonly parkReason: string | null;
    readonly turns: number;
    /** Usage of the account's 5-hour and weekly windows in percent, null when unknown. */
    readonly pct5h: number | null;
    readonly pct7d: number | null;
    /** The last activity, in milliseconds since the epoch. */
    readonly updated: number;
    readonly open: boolean;
    /** Whether the phone may open this task's chat. */
    readonly chat: boolean;
}

export interface WorkProfile {
    readonly label: string;
    /** Folders this profile's tasks have run in: the only places the phone may start work. */
    readonly cwds: readonly string[];
}

export interface WorkList {
    readonly tasks: readonly WorkTask[];
    readonly profiles: readonly WorkProfile[];
    readonly kinds: readonly string[];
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
const orNull = (value: unknown): string | null => (typeof value === 'string' ? value : null);
const num = (value: unknown, name: string): number => {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw new TypeError(`The broker's ${name} isn't a number.`);
    }
    return value;
};
const numOrNull = (value: unknown): number | null =>
    typeof value === 'number' && Number.isFinite(value) ? value : null;
const list = (value: unknown, name: string): readonly unknown[] => {
    if (!Array.isArray(value)) {
        throw new TypeError(`The broker's ${name} isn't a list.`);
    }
    return value;
};

function readTask(raw: unknown): WorkTask {
    if (!isRecord(raw)) {
        throw new TypeError("A task isn't an object.");
    }
    return {
        id: str(raw.id, 'task id'),
        parent: orNull(raw.parent),
        item: orNull(raw.item),
        state: str(raw.state, 'state'),
        kind: orNull(raw.kind),
        goal: str(raw.goal, 'goal'),
        label: str(raw.label, 'label'),
        account: orNull(raw.account),
        waitReason: orNull(raw.wait_reason),
        sessionState: orNull(raw.session_state),
        parkReason: orNull(raw.park_reason),
        turns: typeof raw.turns === 'number' ? raw.turns : 0,
        pct5h: numOrNull(raw.pct_5h),
        pct7d: numOrNull(raw.pct_7d),
        updated: num(raw.updated, 'time'),
        open: raw.open === true,
        chat: raw.chat === true,
    };
}

function readProfile(raw: unknown): WorkProfile {
    if (!isRecord(raw)) {
        throw new TypeError("A profile isn't an object.");
    }
    return { label: str(raw.label, 'profile label'), cwds: list(raw.cwds, 'folders').map((cwd) => str(cwd, 'folder')) };
}

export function readWork(raw: unknown): WorkList {
    if (!isRecord(raw)) {
        throw new TypeError("The broker's work list isn't an object.");
    }
    return {
        tasks: list(raw.tasks, 'tasks').map(readTask),
        profiles: list(raw.profiles, 'profiles').map(readProfile),
        kinds: list(raw.kinds, 'kinds').map((kind) => str(kind, 'kind')),
        now: num(raw.now, 'clock'),
    };
}

export async function loadWork(connection: BrokerConnection, signal?: AbortSignal): Promise<WorkList> {
    return readWork(await call(connection, 'GET', '/api/work', undefined, signal));
}

export interface StartRequest {
    readonly profile: string;
    readonly cwd: string;
    readonly goal: string;
    readonly kind?: string;
}

/** Starts a task; the broker places it on the account with room and answers its id. */
export async function startTask(connection: BrokerConnection, request: StartRequest): Promise<string> {
    const answer = await call(connection, 'POST', '/api/start', {
        profile: request.profile,
        cwd: request.cwd,
        goal: request.goal,
        ...(request.kind === undefined ? {} : { kind: request.kind }),
    });
    return str(isRecord(answer) ? answer.task : undefined, 'new task id');
}

export async function cancelTask(connection: BrokerConnection, task: WorkTask): Promise<void> {
    await call(connection, 'POST', '/api/cancel', { task: task.id });
}
