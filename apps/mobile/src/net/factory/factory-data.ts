import { type AccountsList, loadAccounts } from './accounts';
import { type BacklogAnswer, loadBacklog } from './backlog';
import { LOCAL_MACHINE_ID, loadMachines, MACHINES_REFRESH_MS, type MachinesAnswer } from './machines';
import { createNameBook, type NameBook, taskName, THIS_MACHINE } from './names';
import { loadProjects, type ProjectsAnswer } from './projects';
import { createResource, type Resource } from './resource';
import { loadSessions, type SessionsList } from './sessions';
import { type BrokerConnection, type Change, loadWaiting, type WaitingList } from './waiting';
import { loadWork, type WorkList } from './work';

// The factory app's data client: every broker read the screens show, one live resource each, shared
// by every screen of one connection. Which change signals each resource follows mirrors the broker's
// own groups (socio-plugins factory/broker/src/http.mjs: SIGNALS, ACCOUNT_SIGNALS, SESSION_SIGNALS).
// `reconnected` is the page's own: the stream came back and may have missed signals, so it reads all.
//
// Every answer also teaches the connection's name book (`names.ts`) the names it carries: tasks by
// their goal, sessions by their name, machines by their label, projects and goals by name and title.
// Projects answer `available: false` until their route lands (the shape is agreed with Factory). The
// broker's own id-to-name map (asked for: memos/factory-ux/FOUNDATION-PLAN.md) will feed the same book
// when its route lands; nothing is derived from folders or profiles in the meantime.

/** How often a list is read again on its own, as the broker's own page does (it also listens for events). */
export const REFRESH_MS = 60_000;

/** Interactive sessions' own signals (no task). */
const SESSION_SIGNALS: ReadonlySet<string> = new Set(['sessions-changed', 'session-reply']);
/** Account-wide signals: usage readings and limits (no task). */
const ACCOUNT_SIGNALS: ReadonlySet<string> = new Set(['usage', 'usage-error', 'usage-retry', 'thresholds']);
/** Task signals that move an account's sessions (placed, parked, resumed, moved, ended). */
const ACCOUNT_TASK_SIGNALS: ReadonlySet<string> = new Set([
    'placed',
    'parked',
    'resuming',
    'session-started',
    'session-resumed',
    'session-ended',
    'task-done',
    'task-failed',
    'task-canceled',
    'moved',
    'reopened',
]);

const reconnected = (change: Change) => change.type === 'reconnected';

/** Which signals each resource reads again on. */
export const RELEVANT = {
    // Sessions that need the person, and idle ones, show in Waiting too.
    waiting: (_change: Change) => true,
    work: (change: Change) => !SESSION_SIGNALS.has(change.type),
    accounts: (change: Change) =>
        reconnected(change) || ACCOUNT_SIGNALS.has(change.type) || ACCOUNT_TASK_SIGNALS.has(change.type),
    sessions: (change: Change) => reconnected(change) || SESSION_SIGNALS.has(change.type),
    projects: (change: Change) => reconnected(change) || change.type === 'projects-changed',
    // The plugin sends no signal for backlog writes yet: read again on a reconnect, a pull and the timer.
    backlog: (change: Change) => reconnected(change),
} as const;

export interface FactoryData {
    readonly waiting: Resource<WaitingList>;
    readonly work: Resource<WorkList>;
    readonly accounts: Resource<AccountsList>;
    readonly sessions: Resource<SessionsList>;
    /** Machines come from Factory Live's snapshot, on a timer: Live sends no change signal. */
    readonly machines: Resource<MachinesAnswer>;
    /** Projects, their goals and task ids; `available: false` until the broker has the route. */
    readonly projects: Resource<ProjectsAnswer>;
    /** The factory's backlog (its projects and work items), through the plugin; `available: false` without the read. */
    readonly backlog: Resource<BacklogAnswer>;
    /** The names every answer so far carried, for the ids other answers give alone. */
    readonly names: NameBook;
}

/** Teaches `names` what one answer carries, and hands the answer on. */
export const LEARN = {
    waiting: (names: NameBook, list: WaitingList) => {
        for (const item of list.items) {
            names.learn('task', item.task, taskName(item.goal));
        }
    },
    work: (names: NameBook, list: WorkList) => {
        for (const task of list.tasks) {
            names.learn('task', task.id, taskName(task.goal));
        }
    },
    accounts: (_names: NameBook, _list: AccountsList) => {},
    sessions: (names: NameBook, list: SessionsList) => {
        for (const session of list.sessions) {
            names.learn('session', session.id, session.name);
        }
    },
    machines: (names: NameBook, answer: MachinesAnswer) => {
        if (!answer.shown) {
            return;
        }
        for (const machine of answer.machines) {
            names.learn('machine', machine.id, machine.id === LOCAL_MACHINE_ID ? THIS_MACHINE : machine.label);
        }
    },
    backlog: (names: NameBook, answer: BacklogAnswer) => {
        if (!answer.available) {
            return;
        }
        for (const stream of answer.streams) {
            names.learn('project', stream.id, stream.name);
        }
    },
    projects: (names: NameBook, answer: ProjectsAnswer) => {
        if (!answer.available) {
            return;
        }
        for (const project of answer.projects) {
            names.learn('project', project.id, project.name);
            for (const goal of project.goals) {
                names.learn('goal', goal.id, goal.title);
            }
        }
    },
} as const;

export function createFactoryData(connection: BrokerConnection): FactoryData {
    const changes = connection.changes;
    const names = createNameBook();
    const options = <T>(
        load: (connection: BrokerConnection, signal: AbortSignal) => Promise<T>,
        learn: (names: NameBook, answer: T) => void,
        relevant: ((change: Change) => boolean) | null,
        refreshMs = REFRESH_MS,
    ) => ({
        load: async (signal: AbortSignal) => {
            const answer = await load(connection, signal);
            // An answer to a read that was dropped (its watcher left) is never shown, so it teaches nothing:
            // it may be older than a newer answer already learned.
            if (!signal.aborted) {
                learn(names, answer);
            }
            return answer;
        },
        refreshMs,
        relevant,
        ...(changes === undefined ? {} : { changes }),
    });
    return {
        waiting: createResource(options(loadWaiting, LEARN.waiting, RELEVANT.waiting)),
        work: createResource(options(loadWork, LEARN.work, RELEVANT.work)),
        accounts: createResource(options(loadAccounts, LEARN.accounts, RELEVANT.accounts)),
        sessions: createResource(options(loadSessions, LEARN.sessions, RELEVANT.sessions)),
        machines: createResource(options(loadMachines, LEARN.machines, null, MACHINES_REFRESH_MS)),
        projects: createResource(options(loadProjects, LEARN.projects, RELEVANT.projects)),
        backlog: createResource(options(loadBacklog, LEARN.backlog, RELEVANT.backlog)),
        names,
    };
}

const byConnection = new WeakMap<BrokerConnection, FactoryData>();

/** The one data client of a connection: every screen under it shares its resources. */
export function factoryDataFor(connection: BrokerConnection): FactoryData {
    let data = byConnection.get(connection);
    if (data === undefined) {
        data = createFactoryData(connection);
        byConnection.set(connection, data);
    }
    return data;
}
