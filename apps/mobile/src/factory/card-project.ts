import type { BacklogAnswer } from '../net/factory/backlog';
import type { FactorySession } from '../net/factory/sessions';
import type { WorkTask } from '../net/factory/work';

import { profileName, UNNAMED_TASK } from './profile-words';

// An Inbox card's header (board I1: "Factory Mobile · Factory"): who it's from, then its project.
// - A session's card: the session, then the backlog's project for the item the session holds (factory-372: a
//   holder's name is the push session's name), else the push's own project (the repo folder it runs in), else none.
// - A broker task's card: its goal (its profile's label when it has none), then the backlog's project for the item
//   the task works on (the work push's `item`, socio-plugins #298); with none, the card keeps its label alone.
// Under Node, like the views.

/** A project's name as the backlog writes them, its first letter capitalized ("socio" → "Socio"). */
export function projectWord(name: string): string {
    const trimmed = name.trim();
    const [first = ''] = Array.from(trimmed);
    return first.toLocaleUpperCase() + trimmed.slice(first.length);
}

/**
 * The project of the session a card is about, or null: the backlog project of the item it holds, by the push
 * session's name (the card's own name when the push doesn't list the session), else the push session's project.
 */
export function sessionProject(
    card: { readonly session: string; readonly name: string },
    sessions: readonly FactorySession[] | null,
    backlog: BacklogAnswer | null,
): string | null {
    const live = sessions?.find((session) => session.id === card.session) ?? null;
    const name = live?.name ?? card.name;
    const held = itemProject(backlog, (item) => item.holder === name);
    if (held !== null) {
        return held;
    }
    const pushed = live?.project?.name ?? '';
    return pushed.trim() === '' ? null : projectWord(pushed);
}

/** The project of the backlog item a broker task works on, or null (no item, no backlog, or no such project). */
export function taskProject(
    task: string,
    tasks: readonly WorkTask[] | null,
    backlog: BacklogAnswer | null,
): string | null {
    const item = tasks?.find((one) => one.id === task)?.item ?? null;
    return item === null ? null : itemProject(backlog, (one) => one.id === item);
}

/**
 * A broker task card's header and its project: its goal then the project, or its label alone without one (its
 * goal for a made-up label, `UNNAMED_TASK` when there is nothing else: profile-words.ts).
 */
export function taskHeader(
    card: { readonly task: string; readonly goal: string; readonly label: string },
    tasks: readonly WorkTask[] | null,
    backlog: BacklogAnswer | null,
): { readonly who: string; readonly project: string | null } {
    const project = taskProject(card.task, tasks, backlog);
    return project === null || card.goal.trim() === ''
        ? { who: profileName(card.label) ?? (card.goal.trim() || UNNAMED_TASK), project }
        : { who: card.goal.trim(), project };
}

/** The project of the first backlog item that matches, by the backlog's own name for it, else null. */
function itemProject(
    backlog: BacklogAnswer | null,
    matches: (item: Extract<BacklogAnswer, { available: true }>['items'][number]) => boolean,
): string | null {
    if (backlog?.available !== true) {
        return null;
    }
    const found = backlog.items.find(matches);
    const stream = found === undefined ? undefined : backlog.streams.find((one) => one.id === found.stream);
    return stream === undefined || stream.name.trim() === '' ? null : projectWord(stream.name);
}

/** A card header's words: the session, then " · " and its project when it has one. */
export function withProject(who: string, project: string | null): string {
    return project === null ? who : `${who} · ${project}`;
}
