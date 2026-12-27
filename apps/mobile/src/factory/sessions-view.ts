import type { MenuAction } from '../chat/long-press';
import type { ResourceState } from '../net/factory/resource';
import type { FactorySession } from '../net/factory/sessions';
import type { SessionApproval, WaitingList } from '../net/factory/waiting';
import type { WorkTask } from '../net/factory/work';

import { inboxSections, sessionAskText, shortAge } from './inbox-view';
import { profileName, whoWords } from './profile-words';
import { taskRequest } from './request-view';
import { agentWords, avatarLook, type AvatarLook, sessionAvatar } from './session-avatar-view';
import { waitAsk, YOUR_TURN } from './session-wait-view';
import { whoLine } from './work-view';

// What the Sessions tab (board S1) says, without React Native, so Node tests hold it. The tab lists
// two kinds of running work as one list: the broker's tasks (`/api/work`), which have a chat, and the
// owner's interactive Claude Code sessions (`/api/sessions`), which have their last message and a
// reply. Whether a task needs you comes from the waiting list, the Inbox's own source, so the two
// tabs never disagree.

export const NO_SESSIONS = 'Nothing is running.';
export const NO_SESSIONS_NEXT = 'Start a session with + at the top.';

/** How a row's state reads: waiting on you or parked, working, failed, or at rest. */
export type RowTone = 'waiting' | 'working' | 'failed' | 'quiet';

/**
 * What a row is, for Sessions' filter (tab-bar-view.ts): it waits on you, works, is held (parked on a limit,
 * queued, or waiting on something other than you), failed, or is idle or done; `other` for a state the app
 * doesn't know, shown only under Everything. Its tone is how it looks; this is what it is.
 */
export type RowGroup = 'attention' | 'working' | 'held' | 'failed' | 'done' | 'other';

/** Where a row leads: a task's chat, an interactive session's page, or nowhere (a chat the phone may not open). */
export type RowTarget =
    | { readonly kind: 'task'; readonly task: string }
    | { readonly kind: 'session'; readonly id: string }
    | null;

export interface SessionRow {
    /** Unique across both kinds: a task's and a session's ids may be alike. */
    readonly key: string;
    readonly title: string;
    /** The account and the profile: "Claude main · Ada · Web". */
    readonly who: string;
    readonly state: string;
    readonly tone: RowTone;
    /** The last thing said, or null when the broker has none for it. */
    readonly preview: string | null;
    /** When it last changed, in milliseconds since the epoch, or null. */
    readonly at: number | null;
    readonly target: RowTarget;
    /**
     * An open task whose chat the phone may not open: Stop goes on its row, since the chat's ⋯ (where
     * Stop lives otherwise) can't be reached. Null for everything else.
     */
    readonly stop: WorkTask | null;
    /** 0 needs you, 1 working or parked, 2 the rest. */
    readonly rank: 0 | 1 | 2;
    readonly group: RowGroup;
    /**
     * Its avatar (board S1): a session's project letter and agent badge from the push; a task, which the work list
     * doesn't give a project or agent, its goal's letter and no badge.
     */
    readonly avatar: AvatarLook;
}

export const WAITING_ON_YOU = 'Waiting on you';

/**
 * A task in one of these states has ended: a question or approval it left open can't be answered, so it
 * never reads as waiting on you (the broker kept a done task's question open, 2026-12-11).
 */
export const ENDED_STATES: ReadonlySet<string> = new Set(['done', 'failed', 'canceled']);
export const taskEnded = (state: string) => ENDED_STATES.has(state);
export const ENDED_NOT_ANSWERED = 'Task ended, not answered';
export const ENDED_NOT_DECIDED = 'Task ended, not decided';

const words = (text: string) => text.replaceAll('_', ' ');

/** Text compared loosely: case, runs of space and an end's punctuation or clipping ellipsis don't count. */
const loose = (text: string) =>
    text
        .toLowerCase()
        .replace(/\s+/g, ' ')
        .trim()
        .replace(/[\s.?!:…]+$/, '');

/**
 * Whether a name says the same as the line under it: equal when compared loosely, or one the other clipped
 * (the broker clips a goal at 160 and a name at 80, ending it with …). A row then names itself by its question,
 * and the question would show twice (lead, 5972 side-by-sides).
 */
export function sameWords(name: string, line: string | null): boolean {
    if (line === null) {
        return false;
    }
    const [a, b] = [loose(name), loose(line)];
    if (a === '' || b === '') {
        return false;
    }
    const clipped = (text: string) => text.trim().endsWith('…');
    return a === b || (clipped(name) && b.startsWith(a)) || (clipped(line) && a.startsWith(b));
}

/**
 * A row's title (board S1: the session's or task's name, "Erden registry"): its own name, unless that only repeats
 * the line under it (a task whose goal is the question it asks, a session named by its last words); then the
 * profile's label, so the question shows once, as the line under it.
 */
export const rowTitle = (name: string, line: string | null, label: string): string =>
    sameWords(name, line) ? (profileName(label) ?? name) : name;

/**
 * A session request's card title: its session's name, unless that repeats anything the card says under it: the
 * card's text, any of its questions (a card of several shows the first and counts the rest), or the form's message.
 */
export function sessionAskTitle(item: SessionApproval): string {
    const said = [
        sessionAskText(item),
        item.text,
        ...(item.questions ?? []).map((question) => question.question),
        item.form?.message ?? null,
    ];
    return said.some((line) => sameWords(item.name, line)) ? (profileName(item.label) ?? item.name) : item.name;
}
const capital = (text: string) => (text === '' ? text : text[0]!.toUpperCase() + text.slice(1));

/**
 * The newest question or approval waiting on each task, as the Inbox card says it: a question's words,
 * an approval's request in words ("Push 3 commits to main"), never the tool's JSON (5832 feedback).
 */
function waitingByTask(waiting: WaitingList | null): ReadonlyMap<string, string> {
    const byTask = new Map<string, string>();
    for (const item of waiting === null ? [] : inboxSections(waiting).needsYou) {
        if (!byTask.has(item.task)) {
            byTask.set(item.task, item.type === 'approval' ? taskRequest(item.text, null).title : item.text);
        }
    }
    return byTask;
}

/** Each ended task's newest result, from the waiting list's Finished (board S1: "Done", then what it said). */
function resultByTask(waiting: WaitingList | null): ReadonlyMap<string, string> {
    const byTask = new Map<string, string>();
    for (const item of waiting === null ? [] : inboxSections(waiting).finished) {
        if (!byTask.has(item.task) && item.text.trim() !== '') {
            byTask.set(item.task, item.text);
        }
    }
    return byTask;
}

/** The task states the broker had when the filter's groups were written; any other is `other`. */
const KNOWN_TASK_STATES: ReadonlySet<string> = new Set([
    'queued',
    'waiting',
    'running',
    'parked',
    'done',
    'canceled',
    'failed',
]);

function taskRow(task: WorkTask, asked: string | undefined, result: string | undefined): SessionRow {
    const base = {
        key: `task:${task.id}`,
        title: task.goal,
        who: whoLine(task),
        avatar: avatarLook(null, task.goal, null),
        at: task.updated,
        target: task.chat ? ({ kind: 'task', task: task.id } as const) : null,
        stop: task.open && !task.chat ? task : null,
    };
    if (asked !== undefined && !taskEnded(task.state)) {
        const group = KNOWN_TASK_STATES.has(task.state) ? 'attention' : 'other';
        return {
            ...base,
            title: rowTitle(task.goal, asked, task.label),
            state: WAITING_ON_YOU,
            tone: 'waiting',
            preview: asked,
            rank: 0,
            group,
        };
    }
    if (!task.open) {
        const failed = task.state === 'failed';
        return {
            ...base,
            title: rowTitle(task.goal, result ?? null, task.label),
            state: capital(words(task.state)),
            tone: failed ? 'failed' : 'quiet',
            preview: result ?? null,
            rank: 2,
            // The broker's closed states: done, canceled and failed; any other only under Everything.
            group: failed ? 'failed' : task.state === 'done' || task.state === 'canceled' ? 'done' : 'other',
        };
    }
    if (task.state === 'parked') {
        const why = task.parkReason === null ? '' : `: ${words(task.parkReason)}`;
        return { ...base, state: `Parked${why}`, tone: 'waiting', preview: null, rank: 1, group: 'held' };
    }
    if (task.state === 'running') {
        return { ...base, state: 'Working', tone: 'working', preview: null, rank: 1, group: 'working' };
    }
    const why = task.waitReason ?? task.sessionState;
    return {
        ...base,
        state: capital(words(why === null ? task.state : `${task.state}: ${why}`)),
        tone: 'quiet',
        preview: null,
        rank: 1,
        // Queued, or waiting with no ask of yours in view, is held; an open state the broker didn't
        // have when this was written shows only under Everything.
        group: task.state === 'queued' || task.state === 'waiting' ? 'held' : 'other',
    };
}

const SESSION_STATE: Readonly<Record<FactorySession['state'], Pick<SessionRow, 'state' | 'tone' | 'rank' | 'group'>>> =
    {
        'needs-you': { state: WAITING_ON_YOU, tone: 'waiting', rank: 0, group: 'attention' },
        working: { state: 'Working', tone: 'working', rank: 1, group: 'working' },
        // At its prompt with nothing asked: the person's turn, quiet, never Waiting on you (socio-230).
        idle: { state: YOUR_TURN, tone: 'quiet', rank: 2, group: 'done' },
        unknown: { state: 'State unknown', tone: 'quiet', rank: 2, group: 'other' },
    };

/**
 * What waits on each interactive session in the waiting list, newest first, as the Inbox's Needs you shows it: a
 * request the broker holds for it (a permission, a question or a form, from the factory-agent ask hook) in its words,
 * or a session the waiting list says needs you, with its last words.
 *
 * On a live broker a session whose request the broker holds reads `working` in the sessions list: Claude Code is busy
 * while the ask hook waits (sessions.ts stateOf), so only the waiting list says it waits on you (socio-222: the
 * fixture had such sessions as `needs-you`, so Waiting on you matched there and missed them on real data).
 */
function waitingBySession(waiting: WaitingList | null): ReadonlyMap<string, string> {
    const bySession = new Map<string, string>();
    if (waiting === null) {
        return bySession;
    }
    const sections = inboxSections(waiting);
    const asks = [
        ...sections.sessionApprovals.map((item) => ({
            session: item.session,
            at: item.at,
            text: sessionAskText(item),
        })),
        // What it asks when the broker says (socio-231), else its last words.
        ...sections.sessions.map((item) => ({
            session: item.session,
            at: item.at,
            text: waitAsk(item)?.text ?? item.text,
        })),
    ].sort((a, b) => b.at - a.at);
    for (const ask of asks) {
        if (!bySession.has(ask.session)) {
            bySession.set(ask.session, ask.text);
        }
    }
    return bySession;
}

function sessionRow(session: FactorySession, asked?: string): SessionRow {
    const said = session.text === '' ? null : session.text;
    if (asked !== undefined && session.state !== 'unknown') {
        // Waiting on you as the Inbox has it, whatever state the list read last; the ask is its line under the title.
        const preview = asked.trim() === '' ? said : asked;
        return {
            key: `session:${session.id}`,
            title: rowTitle(session.name, preview, session.label),
            who: whoWords(session.account, session.label),
            ...SESSION_STATE['needs-you'],
            preview,
            at: session.since,
            target: { kind: 'session', id: session.id },
            stop: null,
            avatar: sessionAvatar(session),
        };
    }
    // Waiting on you with what it asks, though the waiting list doesn't hold it (acknowledged, or not shown there).
    const reason = waitAsk(session)?.text;
    if (reason !== undefined) {
        return {
            key: `session:${session.id}`,
            title: rowTitle(session.name, reason, session.label),
            who: whoWords(session.account, session.label),
            ...SESSION_STATE['needs-you'],
            preview: reason,
            at: session.since,
            target: { kind: 'session', id: session.id },
            stop: null,
            avatar: sessionAvatar(session),
        };
    }
    return {
        key: `session:${session.id}`,
        title: rowTitle(session.name, said, session.label),
        who: whoWords(session.account, session.label),
        ...SESSION_STATE[session.state],
        preview: said,
        at: session.since,
        target: { kind: 'session', id: session.id },
        stop: null,
        avatar: sessionAvatar(session),
    };
}

/**
 * A live session as a backlog item's Session row (board P4): the Sessions row, its state line naming the account as
 * the board's does ("Working · Claude main").
 */
export function holderSessionRow(session: FactorySession): SessionRow {
    const row = sessionRow(session);
    // The account moves into the state line, so the who part (read out in its label) keeps only the profile.
    return session.account === null
        ? row
        : { ...row, state: `${row.state} · ${session.account}`, who: whoWords(null, session.label) };
}

/** Newest first; a row with no time goes last. */
const newestFirst = (a: SessionRow, b: SessionRow) => (b.at ?? -Infinity) - (a.at ?? -Infinity);

/**
 * The Sessions list: what needs you first, then what is working or parked, then the rest, each part
 * newest first. Either list may be missing (not read yet, or its profile doesn't show it).
 */
export function sessionRows(
    tasks: readonly WorkTask[] | null,
    sessions: readonly FactorySession[] | null,
    waiting: WaitingList | null,
): readonly SessionRow[] {
    const asked = waitingByTask(waiting);
    const results = resultByTask(waiting);
    const askedSessions = waitingBySession(waiting);
    const rows = [
        ...(tasks ?? []).map((task) => taskRow(task, asked.get(task.id), results.get(task.id))),
        ...(sessions ?? []).map((session) => sessionRow(session, askedSessions.get(session.id))),
    ];
    return rows.sort((a, b) => a.rank - b.rank || newestFirst(a, b));
}

/** A row's time on its right: "4 min", "now", or nothing. */
export function rowTime(row: SessionRow, now: number): string {
    return row.at === null ? '' : shortAge(row.at, now);
}

/** What a screen reader says for a row: its title, state, who and the last thing said. */
export function rowLabel(row: SessionRow, now: number): string {
    const time = rowTime(row, now);
    // The agent the avatar's badge shows, which screen readers don't see there.
    return [row.title, row.state, row.who, agentWords(row.avatar), time === '' ? null : time, row.preview]
        .filter((part) => part !== null)
        .join('. ');
}

/** The chat's line under its title: "Working · Claude main", or "Waiting on you" while it asks. */
export function chatSubtitle(task: WorkTask | null, state: string, waitingOnYou: boolean): string {
    const shown = waitingOnYou
        ? WAITING_ON_YOU
        : task === null
          ? capital(words(state))
          : taskRow(task, undefined, undefined).state;
    return task?.account == null ? shown : `${shown} · ${task.account}`;
}

/**
 * What the list says when it can't tell which tasks wait on you: the waiting list failed to read, or
 * left items out. Without it, a task with a question would read as Working.
 */
export function attentionNote(waiting: ResourceState<WaitingList>): string | null {
    if (waiting.kind === 'failed' && waiting.list === null) {
        return "What waits on you couldn't be read, so a task here may be waiting on you without saying so.";
    }
    // A failed read again: the last list may miss a question asked since (Sol r3 on #249).
    if (waiting.kind === 'failed') {
        return "What waits on you couldn't be read again, so a task here may have asked since without saying so.";
    }
    const list = waiting.kind === 'loading' ? null : waiting.list;
    if (list !== null && list.unreadable > 0) {
        return "Some of what waits on you couldn't be read, so a task here may be waiting on you without saying so.";
    }
    return null;
}

/** New session's sheet on its way out: go, ask first (a draft), or wait (a start is out). */
export function newSessionLeave(form: { readonly draft: boolean; readonly busy: boolean }): 'go' | 'ask' | 'wait' {
    return form.busy ? 'wait' : form.draft ? 'ask' : 'go';
}

export const DISCARD_SESSION_QUESTION = 'Discard this session before it starts?';
export const DISCARD_SESSION: MenuAction = { name: 'discard', label: 'Discard', destructive: true };

/** A task's state as its Sessions row says it: "Waiting on you" while the Inbox has its question. */
export function taskStateWord(task: WorkTask, waiting: WaitingList | null): string {
    return taskRow(task, waitingByTask(waiting).get(task.id), undefined).state;
}
