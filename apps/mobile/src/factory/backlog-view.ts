import { type BacklogAnswer, type BacklogItem, type BacklogStream, itemsByCategory } from '../net/factory/backlog';

import { ago } from './waiting-view';

// The words of Projects backed by the factory's backlog (board P1, P2 and P4): a project is one of the
// backlog's streams, its work items grouped by what their state means. The backlog has no goals yet, so P2
// shows the items by state where the board shows goals (scope: /mnt/fast/tmp/factory-projects-backlog).
// Under Node, like the views it reads.

export const BACKLOG_UNAVAILABLE = "This workspace's Factory doesn't share its backlog yet.";
export const NO_BACKLOG_PROJECTS = 'No projects yet.';
export const PROJECT_GONE = "This project isn't in the backlog anymore.";
export const ITEM_GONE = "This item isn't in the backlog anymore.";
export const NO_ITEMS = 'Nothing in this project yet.';
/** Items the backlog sent that couldn't be read (no id, title or project): counts and lists may be short. */
export function unreadableNote(answer: BacklogAnswer | null): string | null {
    if (answer === null || !answer.available || answer.unreadable === 0) {
        return null;
    }
    const n = answer.unreadable;
    return `${n} ${n === 1 ? 'item' : 'items'} in the backlog couldn't be read, so what shows here may be short.`;
}
export const NOT_IN_WHAT_WAS_READ = "This isn't in the part of the backlog that could be read.";
export const IN_PROGRESS = 'In progress';
export const TO_DO = 'To do';
export const DONE = 'Done';
export const WHAT_TO_DO = 'What to do';
export const PULL_REQUESTS = 'Pull requests';
/** How many done items a project page shows before "N more done". */
export const DONE_SHOWN = 5;

/** One project row (P1): its name, and what's in progress and to do, and what waits on you. */
export interface ProjectRow {
    readonly id: string;
    readonly name: string;
    /** What's in progress and to do: "1 in progress · 2 to do". */
    readonly line: string;
    readonly waiting: number;
    /** "1 waiting on you", its own amber line (board P1), or null when nothing waits. */
    readonly waitingLine: string | null;
}

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The projects, in the backlog's order, each with its counts. */
export function projectRows(answer: BacklogAnswer | null): readonly ProjectRow[] | null {
    if (answer === null || !answer.available) {
        return null;
    }
    return answer.streams.map((stream) => {
        const groups = itemsByCategory(answer.items, stream.id);
        const waiting = [...groups.inProgress, ...groups.notStarted].filter((item) => item.needsOwner).length;
        const line = `${groups.inProgress.length} in progress · ${groups.notStarted.length} to do`;
        const waitingLine = waiting === 0 ? null : count(waiting, 'waiting on you', 'waiting on you');
        return { id: stream.id, name: stream.name, line, waiting, waitingLine };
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

/** A project row's words for screen readers: its name, counts and what waits on you. */
export const projectRowLabel = (row: ProjectRow) =>
    `${row.name}, ${row.waitingLine === null ? row.line : `${row.line} · ${row.waitingLine}`}`;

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

/** A project page's sections (P2): in progress, to do, and the latest done ones with how many more. */
export function projectSections(
    answer: BacklogAnswer | null,
    stream: string,
): {
    readonly inProgress: readonly BacklogItem[];
    readonly toDo: readonly BacklogItem[];
    readonly done: readonly BacklogItem[];
    readonly moreDone: number;
} | null {
    if (answer === null || !answer.available) {
        return null;
    }
    const groups = itemsByCategory(answer.items, stream);
    const done = [...groups.closed].sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
    return {
        inProgress: groups.inProgress,
        toDo: groups.notStarted,
        done: done.slice(0, DONE_SHOWN),
        moreDone: Math.max(0, done.length - DONE_SHOWN),
    };
}

export const moreDoneLine = (n: number) => `${n} more done`;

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
        ...(item.needsOwner ? ['Waiting on you'] : []),
        ...(item.holder === null ? [] : [item.holder]),
    ].join(' · ');
}

/** An item page's line under its title (P4): its project and state. */
export function itemPlace(item: BacklogItem, stream: BacklogStream | null): string {
    return `${stream?.name ?? item.stream} · ${stateWord(item.state)}`;
}

/** An item page's facts (P4), each a label and its value; only the ones it has. */
export function itemFacts(
    item: BacklogItem,
    now: number,
): readonly { readonly label: string; readonly value: string }[] {
    return [
        { label: 'State', value: stateWord(item.state) },
        ...(item.priority === null ? [] : [{ label: 'Priority', value: item.priority }]),
        ...(item.kind === null ? [] : [{ label: 'Kind', value: stateWord(item.kind) }]),
        { label: 'Held by', value: item.holder ?? 'Nobody yet' },
        ...(item.needsOwner ? [{ label: 'Waits on', value: 'You' }] : []),
        ...(item.updatedAt === null ? [] : [{ label: 'Changed', value: ago(item.updatedAt, now) }]),
        { label: 'Item', value: item.id },
    ];
}

/** A pull request link's short name: `owner/repo#231`, or the address when it isn't GitHub's. */
export function pullRequestName(url: string): string {
    const match = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)/.exec(url);
    return match === null ? url : `${match[1]}#${match[2]}`;
}
