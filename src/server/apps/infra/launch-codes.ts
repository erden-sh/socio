import type { DatabaseSync } from 'node:sqlite';

import { transaction, writeSoon } from '@socio/data/open';

/** What a launch code opens: one app, for one person, at one path. */
export interface LaunchCode {
    appId: string;
    userId: string;
    next: string;
    expiresAt: number;
}

/**
 * Mini apps' one-time launch codes in `app_launch_codes`, by SHA-256
 * hash only (CB-108): made on the main origin, redeemed on the app's,
 * which may be served by another runtime on the same database.
 */
export class SqliteLaunchCodes {
    constructor(private db: DatabaseSync) {}

    /**
     * Keeps a new code, and forgets expired ones; resolves once it is
     * stored, so a code is handed out only when every runtime can redeem
     * it. Waits off the thread while another process holds the write lock,
     * and fails (nothing kept) past the wait (`WriteLockBusyError`).
     */
    add(hash: string, code: LaunchCode, now: number): Promise<void> {
        return transaction(this.db, 'app launch code', () => {
            this.db.prepare('DELETE FROM app_launch_codes WHERE expiresAt<=?').run(now);
            this.db
                .prepare('INSERT INTO app_launch_codes VALUES (?, ?, ?, ?, ?)')
                .run(hash, code.appId, code.userId, code.next, code.expiresAt);
        });
    }

    /**
     * Takes a code, expired or not: single use on every runtime, since one
     * statement both reads and deletes it.
     */
    async take(hash: string): Promise<LaunchCode | undefined> {
        // Awaited, off the thread while another process holds the write lock.
        const row = await transaction(this.db, 'redeem app launch code', () =>
            this.db
                .prepare('DELETE FROM app_launch_codes WHERE hash=? RETURNING appId, userId, next, expiresAt')
                .get(hash),
        );
        return row
            ? {
                  appId: String(row.appId),
                  userId: String(row.userId),
                  next: String(row.next),
                  expiresAt: Number(row.expiresAt),
              }
            : undefined;
    }

    /** An app's unredeemed codes go (unpublished, unregistered). */
    forgetApp(appId: string) {
        writeSoon(this.db, 'forget app launch codes', () => {
            this.db.prepare('DELETE FROM app_launch_codes WHERE appId=?').run(appId);
        });
    }

    /** A person's unredeemed codes go (deactivated). */
    forgetUser(userId: string) {
        writeSoon(this.db, 'forget app launch codes', () => {
            this.db.prepare('DELETE FROM app_launch_codes WHERE userId=?').run(userId);
        });
    }
}
