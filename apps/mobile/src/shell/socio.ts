import { characterOf, type LocalId } from '@socio/shared/mascot';
import { MODULE_IDS } from '@socio/shared/modules';
import type { GoalView, ScheduleView } from '@socio/shared/schedule-types';
import type { Conversation, Dot, DotRun, State } from '@socio/shared/types';

import { type Line, socio, socioPlans, webSocioHome, type Words } from '../i18n/words';

import { byNewest, isRoom, roomsOn, UNTITLED_CHAT_LINE } from './chat-list';
import { NO_INSTRUCTIONS_LINE, SOCIO_STATE_LINE, type SocioState, socioState } from './home';
import { moduleEntry, moduleNavLine } from './modules';

// A socio's page (CB-431; the web's DotHome, `/dots/:dotId`, CB-89), as an
// inset grouped list (Settings', Contacts'): its avatar, name, what it is doing
// now and its description, then Start a chat and the shortcuts the web's
// dashboard has: Now (its turns running, its tasks running), its chats (active,
// then archived), Scheduled (its goals and schedules, soonest first, with their
// next runs) and Recent turns. Everything comes from what the phone holds (the
// shell, the chats, the `schedules` kind), except the turns: the web's own
// `GET /api/dots/:id/runs` (the person's own chats' latest 10), read online as
// the page opens (src/sync/socio-runs.ts). No React Native, so tests/shell
// runs it under Node. Never "Dot" in copy (10.2). Its words are lines (words.ts):
// `app.socio` keys, and the web's own where the web's DotHome says the same
// (`chat.dot-home`, `schedules.plans`, `shell.dot-state`, `shell.home`); a
// socio's name and instructions, and a chat's, task's, goal's or schedule's
// title, are data, as they are, and so is a schedule's cadence (the server's).

/** Rows a chats section shows before its "Show all". */
export const SOCIO_CHATS_SHOWN = 3;
/** Recent turns shown, as the web's panel. */
export const SOCIO_RECENT_RUNS = 5;

export const SOCIO_START_CHAT = socio('start-chat');
/** The Start a chat row's spoken label: "Start a chat with Sebas". */
export const socioStartChatLabel = (name: string): Words => socio('start-chat-with', { name });
/** The web's archived banner (`chat.dot-home:archived.banner`). */
export const SOCIO_ARCHIVED = webSocioHome('archived.banner');
export const SOCIO_RUNS_OFFLINE = socio('turns.offline');
export const SOCIO_RUNS_FAILED = socio('turns.failed');
export const SOCIO_RUNS_LOADING = socio('turns.loading');
/** What the page says for a socio the phone doesn't hold. */
export const SOCIO_MISSING = socio('missing');
/**
 * The footers' pages' labels, as More's rows say them (`modules:nav.schedules`, `modules:title.runs`);
 * neither module has a member title, so the role doesn't matter.
 */
export const SOCIO_SCHEDULES_NAV: Words = moduleNavLine(moduleEntry(MODULE_IDS.schedules), true);
export const SOCIO_RUNS_NAV: Words = moduleNavLine(moduleEntry(MODULE_IDS.runs), true);

export interface SocioPageRow {
    readonly key: string;
    /** Its title (data), or a line for a chat or task with none. */
    readonly title: Line;
    readonly detail: Line | null;
    readonly target:
        | { readonly kind: 'chat'; readonly id: string; readonly room: boolean }
        | { readonly kind: 'schedule'; readonly id: string }
        | { readonly kind: 'task'; readonly id: string }
        | { readonly kind: 'schedules' }
        | { readonly kind: 'runs' }
        | null;
    /** What a screen reader says for the row, its parts joined by ", ". */
    readonly accessibilityLabel: readonly Line[];
}

export interface SocioPageSection {
    readonly id: 'now' | 'chats' | 'archived' | 'scheduled' | 'recent';
    readonly title: Words;
    readonly rows: readonly SocioPageRow[];
    /** What the section says with no rows. */
    readonly empty: Words;
    /** Rows past what it shows ("Show all 7"), for a chats section; 0 otherwise. */
    readonly more: number;
    /** A last row to the module's own page (All schedules, All runs), or null. */
    readonly footer: SocioPageRow | null;
}

export interface SocioPageView {
    readonly id: string;
    readonly name: string;
    readonly character: LocalId;
    /** Its instructions (data), or NO_INSTRUCTIONS_LINE. */
    readonly description: Line;
    readonly state: SocioState;
    readonly stateLine: Words;
    /** What it is doing while it works (a task's or a turn's title, or "New chat" for a turn's untitled chat), else null. */
    readonly doing: Line | null;
    readonly archived: boolean;
    readonly sections: readonly SocioPageSection[];
    readonly accessibilityLabel: Words;
}

/** The turns' read: not yet answered, answered, or failed (offline or refused). */
export type SocioRuns =
    | { readonly kind: 'loading' }
    | { readonly kind: 'ok'; readonly runs: readonly DotRun[] }
    | { readonly kind: 'offline' }
    | { readonly kind: 'failed' };

const text = (value: unknown) => (typeof value === 'string' && value.trim() !== '' ? value.trim() : null);

const chatTitle = (chat: Conversation): Line => text(chat.title) ?? UNTITLED_CHAT_LINE;

/** How long ago, in the web's task row's steps: under a minute, minutes, hours, else the date. */
type Ago =
    | { readonly step: 'now' }
    | { readonly step: 'minutes' | 'hours'; readonly count: number }
    | { readonly step: 'date'; readonly date: number };

function agoOf(at: number, now: number): Ago {
    const minutes = Math.floor((now - at) / 60_000);
    if (minutes < 1) {
        return { step: 'now' };
    }
    if (minutes < 60) {
        return { step: 'minutes', count: minutes };
    }
    if (minutes < 1440) {
        return { step: 'hours', count: Math.floor(minutes / 60) };
    }
    return { step: 'date', date: at };
}

/** A line of `ago` keys ("Just now", "5m ago", "3h ago", the date) or `now.started-*`'s. */
function agoLine(prefix: 'ago.' | 'now.started-', at: number, now: number): Words {
    const ago = agoOf(at, now);
    switch (ago.step) {
        case 'now':
            return socio(`${prefix}now`);
        case 'minutes':
        case 'hours':
            return socio(`${prefix}${ago.step}`, { count: ago.count });
        default:
            return socio(`${prefix}date`, { date: ago.date });
    }
}

/** "Just now", "5m ago", "3h ago", else the date: when a chat began or a turn started. */
export const socioAgo = (at: number, now: number): Words => agoLine('ago.', at, now);

function chatRow(chat: Conversation, now: number): SocioPageRow {
    const room = isRoom(chat);
    const title = chatTitle(chat);
    const detail: Words = chat.team
        ? webSocioHome('team')
        : room
          ? webSocioHome('room')
          : socioAgo(chat.archivedAt ?? chat.createdAt, now);
    return {
        key: `chat-${chat.id}`,
        title,
        detail,
        target: { kind: 'chat', id: chat.id, room },
        accessibilityLabel: [title, detail],
    };
}

const runTitle = (run: Pick<DotRun, 'title'>): Line => text(run.title) ?? UNTITLED_CHAT_LINE;

/**
 * The page, from the socio, the shell's state, the shown chats, the turns'
 * read, and the `schedules` kind's goals and schedules. `expanded` names the
 * chat sections opened past their first rows. Null for a socio the phone
 * doesn't hold.
 */
export function socioPage(input: {
    readonly socioId: string;
    readonly dots: readonly Dot[];
    readonly state: Pick<State, 'settings' | 'tasks'> | null | undefined;
    readonly chats: readonly Conversation[];
    readonly runs: SocioRuns;
    readonly schedules: readonly ScheduleView[];
    readonly goals: readonly GoalView[];
    readonly expanded?: ReadonlySet<'chats' | 'archived'>;
    readonly now: number;
}): SocioPageView | null {
    const dot = input.dots.find((one) => one.id === input.socioId);
    if (dot === undefined) {
        return null;
    }
    const { now } = input;
    const runs = input.runs.kind === 'ok' ? input.runs.runs : [];
    const runningRuns = runs.filter((run) => run.status === 'running');
    const runningTasks = (input.state?.tasks ?? []).filter(
        (task) => task.dotId === dot.id && task.status === 'running',
    );
    // The web's dotState with its turns: Working while a turn of its runs too.
    const base = socioState(dot.id, input.state);
    const state: SocioState = base === 'idle' && runningRuns.length > 0 ? 'working' : base;
    const firstTask = runningTasks[0];
    const firstRun = runningRuns[0];
    const doing: Line | null =
        state !== 'working'
            ? null
            : firstTask !== undefined
              ? (text(firstTask.title) ?? text(firstTask.prompt))
              : firstRun !== undefined
                ? runTitle(firstRun)
                : null;
    const rooms = roomsOn(input.state);
    const mine = input.chats
        .filter((chat) => chat.dotId === dot.id && (!isRoom(chat) || rooms))
        .slice()
        .sort(byNewest);
    const active = mine.filter((chat) => chat.archivedAt === undefined || chat.archivedAt === null);
    const archived = mine
        .filter((chat) => chat.archivedAt !== undefined && chat.archivedAt !== null)
        .sort((a, b) => (b.archivedAt ?? 0) - (a.archivedAt ?? 0));
    const shown = (id: 'chats' | 'archived', list: readonly Conversation[]) =>
        input.expanded?.has(id) === true ? list : list.slice(0, SOCIO_CHATS_SHOWN);
    const now_: SocioPageRow[] = [
        ...runningTasks.map((task) => {
            const title = taskTitle(task);
            return {
                key: `task-${task.id}`,
                title,
                detail: socio('now.task-detail'),
                target: { kind: 'task' as const, id: task.id },
                accessibilityLabel: [title, socio('now.task-spoken')],
            };
        }),
        ...runningRuns.map((run) => {
            const title = runTitle(run);
            const detail = agoLine('now.started-', run.startedAt, now);
            return {
                key: `run-${run.runId}`,
                title,
                detail,
                target: { kind: 'chat' as const, id: run.threadId, room: false },
                accessibilityLabel: [title, detail],
            };
        }),
    ];
    // Its goals still going, then its schedules that will run again (not a goal's own), soonest first: the web's DotPlans.
    const goals = input.goals.filter(
        (goal) => goal.dotId === dot.id && goal.status !== 'cancelled' && goal.status !== 'done',
    );
    const goalSchedules = new Set(input.goals.map((goal) => goal.scheduleId));
    const schedules = input.schedules
        .filter(
            (item) =>
                item.dotId === dot.id &&
                !goalSchedules.has(item.id) &&
                item.status !== 'cancelled' &&
                item.status !== 'completed',
        )
        .slice()
        .sort((a, b) => (a.nextRunAt ?? Number.MAX_SAFE_INTEGER) - (b.nextRunAt ?? Number.MAX_SAFE_INTEGER));
    const nextRun = (at: number | null, status: string): Words =>
        status === 'paused'
            ? socioPlans('scheduled.paused')
            : at === null
              ? socio('scheduled.none')
              : socio('scheduled.next', { date: at });
    const scheduled: SocioPageRow[] = [
        ...goals.map((goal) => {
            const detail = socio('scheduled.goal', { next: nextRun(goal.nextRunAt, goal.status) });
            return {
                key: `goal-${goal.id}`,
                title: goal.title,
                detail,
                target: { kind: 'schedule' as const, id: goal.scheduleId },
                accessibilityLabel: [goal.title, detail],
            };
        }),
        ...schedules.map((item) => {
            const detail = repeating(item.cadence, nextRun(item.nextRunAt, item.status));
            return {
                key: `schedule-${item.id}`,
                title: item.title,
                detail,
                target: { kind: 'schedule' as const, id: item.id },
                accessibilityLabel: [item.title, detail],
            };
        }),
    ];
    // Its scheduled tasks the shell holds (`State.tasks`, Scheduled & activity's) that no schedule
    // row above names: a task that will run again, soonest first.
    const named = new Set([...schedules.map((item) => item.id), ...goalSchedules]);
    const tasks = (input.state?.tasks ?? [])
        .filter(
            (task) =>
                task.dotId === dot.id &&
                !named.has(task.id) &&
                task.status !== 'running' &&
                task.status !== 'cancelled' &&
                (task.status !== 'completed' || task.nextRunAt !== null),
        )
        .slice()
        .sort((a, b) => (a.nextRunAt ?? Number.MAX_SAFE_INTEGER) - (b.nextRunAt ?? Number.MAX_SAFE_INTEGER));
    for (const task of tasks) {
        const title = taskTitle(task);
        const detail = repeating(text(task.cadence), nextRun(task.nextRunAt, task.status));
        scheduled.push({
            key: `task-${task.id}`,
            title,
            detail,
            target: { kind: 'task', id: task.id },
            accessibilityLabel: [title, detail],
        });
    }
    const recent: SocioPageRow[] = runs
        .filter((run) => run.status !== 'running')
        .slice(0, SOCIO_RECENT_RUNS)
        .map((run) => {
            const title = runTitle(run);
            const when = socioAgo(run.startedAt, now);
            const detail =
                run.status === 'finished'
                    ? when
                    : socio('recent.detail', { status: webSocioHome(`run.${run.status}`), time: when });
            return {
                key: `recent-${run.runId}`,
                title,
                detail,
                target: { kind: 'chat' as const, id: run.threadId, room: false },
                accessibilityLabel: [title, detail],
            };
        });
    const runsEmpty =
        input.runs.kind === 'loading'
            ? SOCIO_RUNS_LOADING
            : input.runs.kind === 'offline'
              ? SOCIO_RUNS_OFFLINE
              : input.runs.kind === 'failed'
                ? SOCIO_RUNS_FAILED
                : null;
    const archivedSocio = dot.archivedAt !== undefined && dot.archivedAt !== null;
    const sections: SocioPageSection[] = [
        {
            id: 'now',
            title: webSocioHome('columns.now'),
            rows: now_,
            empty: runsEmpty ?? socio('now.empty'),
            more: 0,
            footer: null,
        },
        {
            id: 'chats',
            title: webSocioHome('chats.title'),
            rows: shown('chats', active).map((chat) => chatRow(chat, now)),
            empty: archivedSocio
                ? socio('chats.empty', { context: 'archived' })
                : socio('chats.empty', { name: dot.name }),
            more: active.length - shown('chats', active).length,
            footer: null,
        },
        {
            id: 'archived',
            title: webSocioHome('panels.archived'),
            rows: shown('archived', archived).map((chat) => chatRow(chat, now)),
            empty: socio('archived.empty'),
            more: archived.length - shown('archived', archived).length,
            footer: null,
        },
        {
            id: 'scheduled',
            title: socioPlans('scheduled.title'),
            rows: scheduled,
            empty: socio('scheduled.empty'),
            more: 0,
            footer: {
                key: 'all-schedules',
                title: socio('scheduled.all'),
                detail: null,
                target: { kind: 'schedules' },
                accessibilityLabel: [socio('scheduled.all')],
            },
        },
        {
            id: 'recent',
            title: webSocioHome('panels.recent'),
            rows: recent,
            empty: runsEmpty ?? socio('recent.empty'),
            more: 0,
            footer: {
                key: 'all-runs',
                title: socio('recent.all'),
                detail: null,
                target: { kind: 'runs' },
                accessibilityLabel: [socio('recent.all')],
            },
        },
    ];
    const stateLine = SOCIO_STATE_LINE[state];
    const description = text(dot.instructions) ?? NO_INSTRUCTIONS_LINE;
    return {
        id: dot.id,
        name: dot.name,
        character: characterOf(dot),
        description,
        state,
        stateLine,
        doing,
        archived: archivedSocio,
        sections,
        accessibilityLabel:
            doing === null
                ? socio('head', { name: dot.name, state: stateLine })
                : socio('head', { name: dot.name, state: stateLine, doing, context: 'doing' }),
    };
}

/** A scheduled task's title: its own, else its prompt, else "Scheduled task". */
const taskTitle = (task: { readonly title?: unknown; readonly prompt?: unknown }): Line =>
    text(task.title) ?? text(task.prompt) ?? socio('now.task');

/** A schedule's detail: its cadence (the server's words, capitalized) before its next run, or the next run alone. */
const repeating = (cadence: string | null, next: Words): Words =>
    cadence === null ? next : socio('scheduled.repeats', { cadence: capital(cadence), next });

const capital = (value: string) => value.charAt(0).toUpperCase() + value.slice(1);

/**
 * The status line under the name: "Working on “Weekly digest”" while it works on something, else its
 * state's word ("Idle", "Paused"). Only a working socio has something it is doing.
 */
export const socioStatusLine = (view: Pick<SocioPageView, 'stateLine' | 'doing'>): Words =>
    view.doing === null ? view.stateLine : socio('working-on', { doing: view.doing });

/** The Show all row under a chats section: "Show all (2 more)". */
export const socioShowAll = (section: Pick<SocioPageSection, 'more'>): Words => socio('more', { count: section.more });

/** The Show all row's spoken label: "Show all chats, 2 more", "Show all archived chats, 2 more". */
export const socioShowAllLabel = (section: Pick<SocioPageSection, 'id' | 'more'>): Words =>
    socio(section.id === 'archived' ? 'archived.show-all' : 'chats.show-all', { count: section.more });
