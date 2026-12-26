import type { BacklogAnswer } from '../net/factory/backlog';
import type { FactorySession } from '../net/factory/sessions';

// An Inbox card's header for a session (board I1: "Factory Mobile · Factory"): the session, then its project. The
// project is the backlog's for the item the session holds (factory-372: a holder's name is the push session's
// name), else the push's own project (the repo folder the session runs in), else none. Under Node, like the views.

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
    if (backlog?.available === true) {
        const held = backlog.items.find((item) => item.holder === name);
        const stream = held === undefined ? undefined : backlog.streams.find((one) => one.id === held.stream);
        if (stream !== undefined && stream.name.trim() !== '') {
            return projectWord(stream.name);
        }
    }
    const pushed = live?.project?.name ?? '';
    return pushed.trim() === '' ? null : projectWord(pushed);
}

/** A card header's words: the session, then " · " and its project when it has one. */
export function withProject(who: string, project: string | null): string {
    return project === null ? who : `${who} · ${project}`;
}
