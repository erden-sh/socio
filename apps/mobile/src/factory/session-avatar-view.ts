import type { FactorySession } from '../net/factory/sessions';
import type { SymbolName } from '../ui/symbols';

import { projectTone } from './backlog-view';

// A session's avatar (board S1, P4): its project's letter in the project's tone, and a badge for the agent it runs.
// The tone is the one the project's tile has on P1 (by the repository folder's name, the backlog's project id for
// Socio and Erden). Under Node, like the views it serves.

export type AvatarTone = ReturnType<typeof projectTone>;

/** The agent badge's look, by harness (board S1: Claude's star on orange, Codex's prompt on sky). */
export interface HarnessBadge {
    readonly icon: SymbolName;
    readonly tone: 'orange' | 'sky';
    /** Drawn filled, as the board's star is. */
    readonly filled: boolean;
    /** Its words for a screen reader. */
    readonly name: string;
}

const HARNESS_BADGES: Readonly<Record<string, HarnessBadge>> = {
    claude: { icon: 'sparkle', tone: 'orange', filled: true, name: 'Claude' },
    codex: { icon: 'terminal', tone: 'sky', filled: false, name: 'Codex' },
};

export interface AvatarLook {
    readonly letter: string;
    readonly tone: AvatarTone;
    /** Null when the harness is missing or one this app doesn't know: the avatar shows no badge. */
    readonly badge: HarnessBadge | null;
}

/** The first letter or digit of a name, in capitals; "?" when it has none. */
function firstLetter(name: string): string {
    return (/[\p{L}\p{N}]/u.exec(name)?.[0] ?? '?').toUpperCase();
}

/**
 * An avatar's look from what is known of its session: the project's badge when the push has one (its letter, and
 * its folder name for the tone), else the name's own first letter and tone; the harness's badge when it is known.
 */
export function avatarLook(
    project: FactorySession['project'] | undefined,
    name: string,
    harness: FactorySession['harness'] | undefined,
): AvatarLook {
    // Missing (undefined, a list kept from before this read) counts as not known, as null does.
    return {
        letter: project == null ? firstLetter(name) : firstLetter(project.letter),
        tone: projectTone(project == null ? name : project.name),
        // Its own keys only: a harness named like an object's property ("constructor") is one this app doesn't know.
        badge: harness != null && Object.hasOwn(HARNESS_BADGES, harness) ? (HARNESS_BADGES[harness] ?? null) : null,
    };
}

/** The agent's name for a row's spoken label ("Codex"), or null when the avatar has no badge. */
export const agentWords = (look: AvatarLook): string | null => look.badge?.name ?? null;

/** A live session's avatar. */
export const sessionAvatar = (session: FactorySession): AvatarLook =>
    avatarLook(session.project, session.name, session.harness);
