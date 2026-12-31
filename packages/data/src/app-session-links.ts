import type { DatabaseSync } from 'node:sqlite';

import { transaction } from './open.js';

/** How long a session with no link lives: one an earlier release made (`AppSessionLinks`). */
export const UNLINKED_SESSION_MS = 12 * 60 * 60_000;

/**
 * A link is kept this much longer than what it belongs to. A session whose
 * link went first would pass for an earlier release's.
 */
export const LINK_KEPT_MS = 24 * 60 * 60_000;

/**
 * Which Socio session each session on the apps host was opened from, for
 * mini apps and service plugins alike: `app_session_links`, by the SHA-256
 * hash of the launch code, then of the session the code became. A session
 * ends with the one it was opened from, whatever ends that: the link is
 * looked up on every request, and nothing has to be told.
 *
 * A session with no link was made by an earlier release, which may still
 * run beside this one during an upgrade. It runs out by itself, after
 * twelve hours at most.
 */
export class AppSessionLinks {
    /** Whether a Socio session is live: the composition's, over the sign-in provider. Until then none is. */
    private live: (sessionId: string) => boolean = () => false;

    constructor(private db: DatabaseSync) {}

    useSessions(live: (sessionId: string) => boolean) {
        this.live = live;
    }

    /** Links a code or session that lives until `expiresAt`, and forgets the links of those long expired. */
    add(hash: string, sessionId: string, expiresAt: number, now = Date.now()): Promise<void> {
        return transaction(this.db, 'link app session', () => {
            this.db.prepare('DELETE FROM app_session_links WHERE expiresAt<=?').run(now - LINK_KEPT_MS);
            this.db
                .prepare('INSERT INTO app_session_links(hash, sessionId, expiresAt) VALUES (?, ?, ?)')
                .run(hash, sessionId, expiresAt);
        });
    }

    /** The Socio session behind a code or session, if it has a link. */
    sessionOf(hash: string): string | undefined {
        const row = this.db.prepare('SELECT sessionId FROM app_session_links WHERE hash=?').get(hash) as
            | { sessionId: string }
            | undefined;
        return row?.sessionId;
    }

    /**
     * Whether a session made at `createdAt` may still be used, as far as the
     * one it was opened from goes. Throws when the database can't be read:
     * that is no answer, and never a sign-out.
     */
    holds(hash: string, createdAt: number, now = Date.now()): boolean {
        const sessionId = this.sessionOf(hash);
        return sessionId === undefined ? createdAt + UNLINKED_SESSION_MS > now : this.live(sessionId);
    }

    /** The same person's session was replaced by a new one: what was opened from it goes on under that. */
    move(from: string, to: string): Promise<void> {
        return transaction(this.db, 'move app session links', () => {
            this.db.prepare('UPDATE app_session_links SET sessionId=? WHERE sessionId=?').run(to, from);
        });
    }
}
