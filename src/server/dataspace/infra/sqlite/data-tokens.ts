import type { DatabaseSync } from 'node:sqlite';

import { sqliteData, transaction, WRITE_SOON_WAIT_MS } from '@socio/data/open';
import type { DataTokenScope } from '@socio/foundation/http/app-env';

/**
 * Data tokens every runtime on the database accepts (CB-108), in
 * `runtime_data_tokens` (runtime/ownership.ts makes it and prunes a dead
 * issuer's rows): by SHA-256 hash only, never the token itself. Writes run
 * at once when the connection is free, else queue behind the open unit of
 * work or wait for another process's write lock off the thread. Issuing is
 * awaited (the token is handed out once stored); a revocation, which its
 * synchronous callers can't await, keeps trying until its row is gone.
 */
export class SqliteDataTokenStore {
    constructor(private db: DatabaseSync) {}

    /**
     * Writes the token's row; resolves once it is stored (or not wanted:
     * `claim` says whether it still is, false when it was revoked while
     * queued), so the token is handed out only when every runtime accepts
     * it. Waits off the thread while another process holds the write lock,
     * and fails (nothing written) past the wait (`WriteLockBusyError`).
     */
    insert(hash: string, issuer: string, scope: DataTokenScope, claim: () => boolean): Promise<void> {
        return transaction(this.db, 'issue data token', () => {
            if (!claim()) {
                return;
            }
            this.db
                .prepare(
                    'INSERT INTO runtime_data_tokens(hash, issuer, session, dotId, purpose, scope, expiresAt) VALUES (?, ?, ?, ?, ?, ?, ?)',
                )
                .run(hash, issuer, scope.session, scope.dotId, scope.purpose, JSON.stringify(scope), scope.expiresAt);
        });
    }

    /** The token's scope and issuer, unexpired; the caller checks the issuer. */
    get(hash: string, now: number) {
        if (!this.db.isOpen) {
            return undefined;
        }
        const row = this.db
            .prepare('SELECT issuer, scope FROM runtime_data_tokens WHERE hash=? AND expiresAt>?')
            .get(hash, now) as { issuer: string; scope: string } | undefined;
        return row ? { issuer: row.issuer, scope: JSON.parse(row.scope) as DataTokenScope } : undefined;
    }

    /** `done` runs once the row is gone (or the connection closed). */
    deleteHash(hash: string, done: () => void) {
        this.delete('revoke data token', 'hash=?', [hash], done);
    }

    deleteSession(session: string, done: () => void) {
        this.delete('revoke data token session', 'session=?', [session], done);
    }

    deleteDot(dotId: string, purposes: readonly DataTokenScope['purpose'][] | undefined, done: () => void) {
        if (purposes && !purposes.length) {
            return done();
        }
        this.delete(
            'revoke data tokens of a socio',
            purposes ? `dotId=? AND purpose IN (${purposes.map(() => '?').join(', ')})` : 'dotId=?',
            [dotId, ...(purposes ?? [])],
            done,
        );
    }

    /** Unexpired tokens per issuer; the caller counts the live issuers'. */
    unexpiredByIssuer(now: number) {
        if (!this.db.isOpen) {
            return [];
        }
        return this.db
            .prepare('SELECT issuer, COUNT(*) AS n FROM runtime_data_tokens WHERE expiresAt>? GROUP BY issuer')
            .all(now)
            .map((row) => ({ issuer: String(row.issuer), count: Number(row.n) }));
    }

    private delete(label: string, where: string, values: string[], done: () => void) {
        // A closed connection: the process is ending, and its tokens with it.
        if (!this.db.isOpen) {
            return done();
        }
        const revoke = () => {
            this.db.prepare(`DELETE FROM runtime_data_tokens WHERE ${where}`).run(...values);
        };
        const { uow } = sqliteData(this.db);
        // `done` lifts this runtime's own refusal, so only once the delete
        // has committed: a write that fails (the commit refused, another
        // process holding the write lock past the wait) leaves the token
        // refused here and is tried again, never given up while the process
        // runs, since until the row is gone other runtimes accept the token.
        const retry = (error: unknown) => {
            if (!this.db.isOpen) {
                return done();
            }
            console.error(
                `A data token revocation is still waiting for the database (${label}): ${error instanceof Error ? error.name : 'unknown'}; trying again.`,
            );
            setTimeout(attempt, 1_000).unref();
        };
        const attempt = () => {
            uow.transact(revoke, { label, waitMs: WRITE_SOON_WAIT_MS }).then(landed, retry);
        };
        // Inside a unit of work the delete commits with it.
        const landed = () => (uow.active ? uow.afterCommit(done) : done());
        // At once when the connection is free, as `writeSoon` does; else queued.
        if (!uow.writable) {
            return attempt();
        }
        let now: { value: void } | undefined;
        try {
            now = uow.transactNow(revoke, label);
        } catch (error) {
            return retry(error);
        }
        return now ? landed() : attempt();
    }
}
