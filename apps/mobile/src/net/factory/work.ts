import { type BrokerConnection, call } from './waiting';

// The factory app's Work client: tasks and sessions across the accounts the phone may show, starting
// a task and stopping one (`GET /api/work`, `POST /api/start`, `POST /api/cancel`, BROKER.md). Node-only,
// like waiting.ts. A start names a folder the profile has already used (`cwd`), or a project (`project`, a backlog
// stream id): the broker then makes a new worktree of that project's repo (socio-plugins#321, socio-228).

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

/** A backlog stream the broker maps to a repo (`projects` in `GET /api/work`): ids only, never a path. */
export interface WorkProject {
    readonly id: string;
    /** Whether a task can be started for it here: false for a repo the broker can't use. */
    readonly repo: boolean;
}

export interface WorkList {
    readonly tasks: readonly WorkTask[];
    readonly profiles: readonly WorkProfile[];
    /**
     * The projects a start may name, or null from a broker older than socio-plugins#321, which starts only in a
     * folder. A stream that isn't listed has no repo yet.
     */
    readonly projects?: readonly WorkProject[] | null;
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

/**
 * The broker's projects, one per id: through the plugin each machine lists its own, so a project any machine can
 * start counts as one with a repo. An entry this app can't read is left out.
 */
function readProjects(value: unknown): readonly WorkProject[] | null {
    if (!Array.isArray(value)) {
        return null;
    }
    const byId = new Map<string, boolean>();
    for (const raw of value) {
        if (isRecord(raw) && typeof raw.id === 'string' && raw.id !== '') {
            byId.set(raw.id, byId.get(raw.id) === true || raw.repo === true);
        }
    }
    return [...byId].map(([id, repo]) => ({ id, repo }));
}

export function readWork(raw: unknown): WorkList {
    if (!isRecord(raw)) {
        throw new TypeError("The broker's work list isn't an object.");
    }
    return {
        tasks: list(raw.tasks, 'tasks').map(readTask),
        profiles: list(raw.profiles, 'profiles').map(readProfile),
        projects: readProjects(raw.projects),
        kinds: list(raw.kinds, 'kinds').map((kind) => str(kind, 'kind')),
        now: num(raw.now, 'clock'),
    };
}

export async function loadWork(connection: BrokerConnection, signal?: AbortSignal): Promise<WorkList> {
    return readWork(await call(connection, 'GET', '/api/work', undefined, signal));
}

/** Where a start goes: a folder the profile has used, or a project's new worktree (exactly one, BROKER.md). */
export type StartRequest = {
    readonly profile: string;
    readonly goal: string;
    readonly kind?: string;
} & ({ readonly cwd: string; readonly project?: never } | { readonly project: string; readonly cwd?: never });

/**
 * The start was sent and is still under way: the plugin answered 202 `{ pending }` past its wait (a new worktree can
 * take a while). The task shows in the work list once the broker has added it; nothing failed.
 */
export class StartPendingError extends Error {
    constructor() {
        super('Factory is still starting it.');
        this.name = 'StartPendingError';
    }
}

/** Starts a task; the broker places it on the account with room and answers its id. */
export async function startTask(connection: BrokerConnection, request: StartRequest): Promise<string> {
    const answer = await call(connection, 'POST', '/api/start', {
        profile: request.profile,
        ...(request.project === undefined ? { cwd: request.cwd } : { project: request.project }),
        goal: request.goal,
        ...(request.kind === undefined ? {} : { kind: request.kind }),
    });
    if (isRecord(answer) && answer.task === undefined && answer.pending !== undefined) {
        throw new StartPendingError();
    }
    return str(isRecord(answer) ? answer.task : undefined, 'new task id');
}

export async function cancelTask(connection: BrokerConnection, task: WorkTask): Promise<void> {
    await call(connection, 'POST', '/api/cancel', { task: task.id });
}
