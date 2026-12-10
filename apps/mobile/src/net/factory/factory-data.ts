import { type AccountsList, loadAccounts } from './accounts';
import type { Change } from './bridge';
import { loadMachines, MACHINES_REFRESH_MS, type MachinesAnswer } from './machines';
import { loadProjects, type ProjectsAnswer } from './projects';
import { createResource, type Resource } from './resource';
import { loadSessions, type SessionsList } from './sessions';
import { type BrokerConnection, loadWaiting, type WaitingList } from './waiting';
import { loadWork, type WorkList } from './work';

// The factory app's data client: every broker read the screens show, one live resource each, shared
// by every screen of one connection. Which change signals each resource follows mirrors the broker's
// own groups (socio-plugins factory/broker/src/http.mjs: SIGNALS, ACCOUNT_SIGNALS, SESSION_SIGNALS).
// `reconnected` is the page's own: the stream came back and may have missed signals, so it reads all.
//
// Projects answer `available: false` until their route lands (the shape is agreed with Factory). Not
// here yet: the id-to-name map for the delivery mod's opaque ids (memos/factory-ux/FOUNDATION-PLAN.md),
// one more resource when its route lands; nothing is derived from folders or profiles meanwhile.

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
}

export function createFactoryData(connection: BrokerConnection): FactoryData {
    const changes = connection.changes;
    const options = <T>(
        load: (connection: BrokerConnection, signal: AbortSignal) => Promise<T>,
        relevant: ((change: Change) => boolean) | null,
        refreshMs = REFRESH_MS,
    ) => ({
        load: (signal: AbortSignal) => load(connection, signal),
        refreshMs,
        relevant,
        ...(changes === undefined ? {} : { changes }),
    });
    return {
        waiting: createResource(options(loadWaiting, RELEVANT.waiting)),
        work: createResource(options(loadWork, RELEVANT.work)),
        accounts: createResource(options(loadAccounts, RELEVANT.accounts)),
        sessions: createResource(options(loadSessions, RELEVANT.sessions)),
        machines: createResource(options(loadMachines, null, MACHINES_REFRESH_MS)),
        projects: createResource(options(loadProjects, RELEVANT.projects)),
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
