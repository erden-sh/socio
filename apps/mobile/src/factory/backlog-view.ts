import {
    type BacklogAnswer,
    type BacklogItem,
    type BacklogStream,
    itemsByCategory,
    type PullRequestInfo,
} from '../net/factory/backlog';
import type { FactorySession } from '../net/factory/sessions';

import { ago } from './waiting-view';

// The words of Projects backed by the factory's backlog (board P1, P2 and P4): a project is one of the
// backlog's streams. The backlog has no goals yet, so P2 groups the items by their state where the board shows
// goals (the lead's decision, scope: /mnt/fast/tmp/factory-projects-backlog). Under Node, like the views it reads.

export const BACKLOG_UNAVAILABLE = "This workspace's Factory doesn't share its backlog yet.";
/** A member when the plugin keeps the backlog to admins (403, BACKLOG_MEMBERS off). */
export const BACKLOG_ADMINS_ONLY =
    "Only the workspace's admins see the factory's projects here. An admin can share them with every member in the Factory settings.";
/** The read stopped short: too many projects or items to read whole. */
export const BACKLOG_CUT = "The backlog is too big to read whole here, so some projects or items aren't shown.";
export const NO_BACKLOG_PROJECTS = 'No projects yet.';
/** What the Projects list is (board P1's line under the list; owner, socio-224): the backlog's streams, added by the lead. */
export const PROJECTS_EXPLAINED = "Projects are the factory's backlog streams. Ask the lead to add one.";
export const PROJECT_GONE = "This project isn't in the backlog anymore.";
export const ITEM_GONE = "This item isn't in the backlog anymore.";
export const NO_ITEMS = 'Nothing in this project yet.';
/**
 * Why what shows may be short: items the backlog sent that couldn't be read (no id, title or project), or a read
 * that stopped before the end (too many projects or items). Null when it is whole. Wherever this shows, a page
 * never says a project is empty or an item is gone.
 */
export function unreadableNote(answer: BacklogAnswer | null): string | null {
    if (answer === null || !answer.available) {
        return null;
    }
    const n = answer.unreadable;
    if (n > 0) {
        return `${n} ${n === 1 ? 'item' : 'items'} in the backlog couldn't be read, so what shows here may be short.`;
    }
    return answer.cut ? BACKLOG_CUT : null;
}
export const NOT_IN_WHAT_WAS_READ = "This isn't in the part of the backlog that could be read.";
export const IN_PROGRESS = 'In progress';
export const TO_DO = 'To do';
export const DONE = 'Done';
export const WHAT_TO_DO = 'What to do';
/** Under a cut statement when reading it whole failed. */
export const STATEMENT_CUT = "The rest of this couldn't be read. Pull down to try again.";
export const PULL_REQUESTS = 'Pull requests';
export const PULL_REQUEST = 'Pull request';
/** How many rows each of a project page's sections shows before its "N more" row, which opens the whole section. */
export const SECTION_SHOWN = 5;

// Sessions on a project (factory-372, the lead's decision): who holds its in-progress items. A holder is the plugin's
// `holder`, the agent name of the session in the item's worker seat (`work.agent` or a dispatch worker's agent, as
// its key was issued: lowercase letters, digits, `.`, `_`, `-`). It links to a live session from the phone push only
// when that session's name is the holder's exactly; nothing else is guessed.
export const SESSIONS = 'Sessions';
export const SESSION = 'Session';
export const NOBODY_YET = 'Nobody yet';

/** P1's count of a project's sessions: "1 session working", "2 sessions working". */
export const sessionsWorkingLine = (n: number) => `${n} ${n === 1 ? 'session' : 'sessions'} working`;

/** Who holds some of these items, each once, in the items' order. */
function holdersOf(items: readonly BacklogItem[]): readonly string[] {
    return [...new Set(items.flatMap((item) => (item.holder === null ? [] : [item.holder])))];
}

/** One of a project's sessions (P2): a holder of its in-progress items, and the items it holds. */
export interface HolderRow {
    readonly holder: string;
    readonly items: readonly BacklogItem[];
}

/** A project's sessions (P2): the distinct holders of its in-progress items, in the backlog's order. */
export function projectHolders(answer: BacklogAnswer | null, stream: string): readonly HolderRow[] {
    if (answer === null || !answer.available) {
        return [];
    }
    const working = itemsByCategory(answer.items, stream).inProgress;
    return holdersOf(working).map((holder) => ({ holder, items: working.filter((item) => item.holder === holder) }));
}

/**
 * A holder row's second line: its state, then what it holds ("Working · Rulo icon", "Idle · Rulo icon and 1 more").
 * The state is its live session's when it has one, else "Working" (it holds in-progress work).
 */
export function holderLine(row: HolderRow, session: FactorySession | null): string {
    const first = row.items[0]?.title ?? '';
    const more = row.items.length - 1;
    const state = session === null ? 'Working' : liveStateWord(session);
    return more > 0 ? `${state} · ${first} and ${more} more` : `${state} · ${first}`;
}

/** The live session a holder names: the phone push's session whose name is exactly the holder's, else null. */
export function holderSession(
    holder: string | null,
    sessions: readonly FactorySession[] | null,
): FactorySession | null {
    if (holder === null || sessions === null) {
        return null;
    }
    return sessions.find((session) => session.name === holder) ?? null;
}

const SESSION_STATE_WORDS: Readonly<Record<string, string>> = {
    'needs-you': 'Needs you',
    working: 'Working',
    idle: 'Idle',
};

/** A live session's state in words, for the row that opens it. */
export const liveStateWord = (session: FactorySession) => SESSION_STATE_WORDS[session.state] ?? 'Live';

/** One project row (P1): its name, and what's in progress and to do. */
export interface ProjectRow {
    readonly id: string;
    readonly name: string;
    /** What's in progress, to do, and its sessions: "1 in progress · 2 to do · 1 session working". */
    readonly line: string;
}

/** The projects, in the backlog's order, each with its counts. */
export function projectRows(answer: BacklogAnswer | null): readonly ProjectRow[] | null {
    if (answer === null || !answer.available) {
        return null;
    }
    return answer.streams.map((stream) => {
        const groups = itemsByCategory(answer.items, stream.id);
        const working = holdersOf(groups.inProgress).length;
        const parts = [
            `${groups.inProgress.length} in progress`,
            `${groups.notStarted.length} to do`,
            ...(working === 0 ? [] : [sessionsWorkingLine(working)]),
        ];
        return { id: stream.id, name: stream.name, line: parts.join(' · ') };
    });
}

/** The tones a project's tile takes, by its id: the same project keeps its tone wherever the list puts it. */
const PROJECT_TONES = ['emerald', 'amber', 'indigo', 'sky', 'rose', 'violet', 'orange', 'mint', 'slate'] as const;

export function projectTone(id: string): (typeof PROJECT_TONES)[number] {
    let hash = 0;
    for (const char of id) {
        hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
    }
    return PROJECT_TONES[hash % PROJECT_TONES.length] ?? 'slate';
}

/** A project row's words for screen readers: its name and counts. */
export const projectRowLabel = (row: ProjectRow) => `${row.name}, ${row.line}`;

/** A work item's state as a chip (board P4): its words and its tone, by what its state means. */
export function stateChip(item: BacklogItem): { readonly words: string; readonly tone: 'working' | 'quiet' | 'done' } {
    return {
        words: stateWord(item.state),
        tone: item.category === 'in_progress' ? 'working' : item.category === 'closed' ? 'done' : 'quiet',
    };
}

export function findStream(answer: BacklogAnswer | null, id: string): BacklogStream | null {
    return answer?.available ? (answer.streams.find((stream) => stream.id === id) ?? null) : null;
}

export function findItem(answer: BacklogAnswer | null, id: string): BacklogItem | null {
    return answer?.available ? (answer.items.find((item) => item.id === id) ?? null) : null;
}

/** One of a project page's open groups (P2): the items in one state, in the backlog's order. */
export interface StateGroup {
    readonly state: string;
    readonly title: string;
    readonly items: readonly BacklogItem[];
}

/** The open items by state, a group per state: the in-progress states first, then the rest, each where it first comes. */
function stateGroups(items: readonly BacklogItem[]): readonly StateGroup[] {
    const byState = new Map<string, BacklogItem[]>();
    for (const item of items) {
        byState.set(item.state, [...(byState.get(item.state) ?? []), item]);
    }
    return [...byState].map(([state, list]) => ({ state, title: stateWord(state), items: list }));
}

/**
 * A project page's sections (P2), whole: its open items grouped by state (the lead's decision, in place of goals until
 * the backlog has them), the in-progress states first; then its closed ones, the latest first. The page shows the first
 * `SECTION_SHOWN` of each, and a section's own page (`projectSection`) shows all of it.
 */
export function projectSections(
    answer: BacklogAnswer | null,
    stream: string,
): {
    readonly groups: readonly StateGroup[];
    readonly done: readonly BacklogItem[];
} | null {
    if (answer === null || !answer.available) {
        return null;
    }
    const groups = itemsByCategory(answer.items, stream);
    return {
        groups: [...stateGroups(groups.inProgress), ...stateGroups(groups.notStarted)],
        done: [...groups.closed].sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0)),
    };
}

/**
 * One section of a project page, whole: the open items in `state`, or with `state` null, the closed ones (Done), the
 * latest first. Null when the backlog isn't read; a section with no items left is empty, not null.
 */
export function projectSection(
    answer: BacklogAnswer | null,
    stream: string,
    state: string | null,
): { readonly title: string; readonly items: readonly BacklogItem[] } | null {
    const sections = projectSections(answer, stream);
    if (sections === null) {
        return null;
    }
    if (state === null) {
        return { title: DONE, items: sections.done };
    }
    return { title: stateWord(state), items: sections.groups.find((group) => group.state === state)?.items ?? [] };
}

/** The row under a section's first rows that opens the rest: "128 more". */
export const moreLine = (n: number) => `${n} more`;
export const SECTION_EMPTY = 'Nothing here anymore.';

/** A state as the backlog's workflow names it, in words: `in_review` → "In review". */
export function stateWord(state: string): string {
    const words = state.replaceAll(/[_-]+/g, ' ').trim();
    return words === '' ? 'Unknown' : words.charAt(0).toUpperCase() + words.slice(1);
}

/** An item row's second line: its priority, its state, and who holds it ("P1 · Doing · Factory Mobile"). */
export function itemLine(item: BacklogItem): string {
    return [
        ...(item.priority === null ? [] : [item.priority]),
        stateWord(item.state),
        ...(item.holder === null ? [] : [item.holder]),
    ].join(' · ');
}

/** An item page's line under its title (P4): its project and state. */
export function itemPlace(item: BacklogItem, stream: BacklogStream | null): string {
    return `${stream?.name ?? item.stream} · ${stateWord(item.state)}`;
}

/**
 * An item page's facts (P4), each a label and its value; only the ones it has. Its state is the chip under its title
 * and who holds it is its Session row, so neither repeats here.
 */
export function itemFacts(
    item: BacklogItem,
    now: number,
): readonly { readonly label: string; readonly value: string }[] {
    return [
        ...(item.priority === null ? [] : [{ label: 'Priority', value: item.priority }]),
        ...(item.updatedAt === null ? [] : [{ label: 'Changed', value: ago(item.updatedAt, now) }]),
        { label: 'Item', value: item.id },
    ];
}

/** A pull request link's short name: `owner/repo#231`, or the address when it isn't GitHub's. */
export function pullRequestName(url: string): string {
    const match = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)/.exec(url);
    return match === null ? url : `${match[1]}#${match[2]}`;
}

const PR_STATES: Readonly<Record<string, string>> = {
    draft: 'Draft',
    open: 'Open',
    merged: 'Merged',
    closed: 'Closed',
};
const PR_CHECKS: Readonly<Record<NonNullable<PullRequestInfo['checks']>, string>> = {
    passing: 'Checks passing',
    failing: 'Checks failing',
    pending: 'Checks running',
    none: 'No checks',
};

/** A pull request row on P4 (board "Pull request"): its address and what the row says. */
export interface PullRequestRow {
    readonly url: string;
    /** "#231 Rulo icon" once the plugin has read it; else its address ("erden-sh/socio#231"). */
    readonly title: string;
    /** Its state and checks ("Draft · Checks running"); null until read. Checks GitHub gave none of are left out. */
    readonly line: string | null;
}

/** An item's pull request rows, in link order: each one the plugin has read says its title, state and checks. */
export function pullRequestRows(item: BacklogItem): readonly PullRequestRow[] {
    return item.pullRequests.map((url) => {
        const read = item.pullRequestsRead.find((pr) => pr.url === url);
        if (read === undefined) {
            return { url, title: pullRequestName(url), line: null };
        }
        const state = PR_STATES[read.state] ?? stateWord(read.state);
        const checks = read.checks === null ? [] : [PR_CHECKS[read.checks]];
        return { url, title: `#${read.number} ${read.title}`, line: [state, ...checks].join(' · ') };
    });
}
