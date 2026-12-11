import { BrokerError, type BrokerConnection, call } from './waiting';

// The factory app's Projects client: projects, their goals and each goal's tasks (`GET /api/projects`,
// agreed with Factory 2026-12-10: memos/factory-backlog/factory-mobile-app.md). The owner's decision
// (2026-12-09): they live in a durable factory-only store, read through the Socio server's factory
// plugin; the shape is the same from the broker. Until the route exists it answers 404, which
// `loadProjects` reports as `available: false`, never as an error. Node-only, like waiting.ts.
// Ids are opaque and names are aliases. A state this app doesn't know is kept as the broker wrote it.

export type ProjectState = 'active' | 'paused' | 'done';
export type GoalState = 'open' | 'doing' | 'done' | 'dropped';

export interface Goal {
    readonly id: string;
    readonly title: string;
    /** `open`, `doing`, `done`, `dropped`, or a newer value as the broker wrote it. */
    readonly state: GoalState | (string & {});
    /** Broker task ids the phone may see, in link order. */
    readonly taskIds: readonly string[];
    /** How many more tasks the goal holds that the phone may not see (BROKER.md `hidden_tasks`; 0 when absent). */
    readonly hiddenTasks: number;
    /**
     * The broker's own count of the goal's tasks, done and in all, hidden ones included: optional
     * fields a later broker adds (Factory, 2026-12-11). Null when absent or not a sane pair.
     */
    readonly counts: { readonly done: number; readonly total: number } | null;
}

export interface Project {
    readonly id: string;
    readonly name: string;
    /** `active`, `paused`, `done`, or a newer value as the broker wrote it. */
    readonly state: ProjectState | (string & {});
    readonly goals: readonly Goal[];
}

export type ProjectsAnswer =
    | {
          readonly available: true;
          /** Goes up with every change. */
          readonly rev: number;
          /** The broker's clock, in milliseconds since the epoch. */
          readonly now: number;
          readonly projects: readonly Project[];
      }
    | { readonly available: false };

type Json = Readonly<Record<string, unknown>>;
const isRecord = (value: unknown): value is Json =>
    typeof value === 'object' && value !== null && !Array.isArray(value);
const str = (value: unknown, name: string): string => {
    if (typeof value !== 'string') {
        throw new TypeError(`The broker's ${name} isn't text.`);
    }
    return value;
};
const num = (value: unknown, name: string): number => {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw new TypeError(`The broker's ${name} isn't a number.`);
    }
    return value;
};
const list = (value: unknown, name: string): readonly unknown[] => {
    if (!Array.isArray(value)) {
        throw new TypeError(`The broker's ${name} isn't a list.`);
    }
    return value;
};

const count = (value: unknown): number | null =>
    typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null;

/** Both counts as whole numbers, done no more than in all; anything else is no count. */
function readCounts(rawDone: unknown, rawTotal: unknown): Goal['counts'] {
    const done = count(rawDone);
    const total = count(rawTotal);
    return done === null || total === null || done > total ? null : { done, total };
}

function readGoal(raw: unknown): Goal {
    if (!isRecord(raw)) {
        throw new TypeError("A goal isn't an object.");
    }
    return {
        id: str(raw.id, 'goal id'),
        title: str(raw.title, 'goal title'),
        state: str(raw.state, 'goal state'),
        taskIds: list(raw.task_ids, 'task ids').map((id) => str(id, 'task id')),
        // A count the broker didn't send (an older broker), or one that isn't a whole number, is 0.
        hiddenTasks:
            typeof raw.hidden_tasks === 'number' && Number.isInteger(raw.hidden_tasks) && raw.hidden_tasks > 0
                ? raw.hidden_tasks
                : 0,
        counts: readCounts(raw.done, raw.total),
    };
}

function readProject(raw: unknown): Project {
    if (!isRecord(raw)) {
        throw new TypeError("A project isn't an object.");
    }
    return {
        id: str(raw.id, 'project id'),
        name: str(raw.name, 'project name'),
        state: str(raw.state, 'project state'),
        goals: list(raw.goals, 'goals').map(readGoal),
    };
}

export function readProjects(raw: unknown): ProjectsAnswer {
    if (!isRecord(raw)) {
        throw new TypeError("The broker's projects aren't an object.");
    }
    return {
        available: true,
        rev: num(raw.rev, 'projects revision'),
        now: num(raw.now, 'clock'),
        projects: list(raw.projects, 'projects').map(readProject),
    };
}

/** A goal's tasks split into the ones the phone can show and how many it can't. */
export function taskCounts(
    goal: Goal,
    visible: ReadonlySet<string>,
): { readonly shown: readonly string[]; readonly hidden: number } {
    const shown = goal.taskIds.filter((id) => visible.has(id));
    return { shown, hidden: goal.taskIds.length - shown.length + goal.hiddenTasks };
}

export async function loadProjects(connection: BrokerConnection, signal?: AbortSignal): Promise<ProjectsAnswer> {
    try {
        return readProjects(await call(connection, 'GET', '/api/projects', undefined, signal));
    } catch (error) {
        if (error instanceof BrokerError && error.status === 404) {
            return { available: false };
        }
        throw error;
    }
}
