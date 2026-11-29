import { and, desc, eq, isNull, lte, or, sql } from 'drizzle-orm';

import type { IntakeCardRow, IntakeTokenRepository, IntakeTokenRow } from '../../domain/repositories.js';

import { SqliteRepository } from './base.js';
import { dataIntakeCards, dataIntakeTokens } from './schema.js';

const t = dataIntakeTokens;
const c = dataIntakeCards;

/** Admins' intake tokens, by hash only (a revoke keeps the row), and their cards' outbox. */
export class SqliteIntakeTokens extends SqliteRepository implements IntakeTokenRepository {
    insertNow(row: IntakeTokenRow) {
        this.db.insert(t).values(row).run();
    }

    byHash(hash: string): IntakeTokenRow | undefined {
        return this.db.select().from(t).where(eq(t.hash, hash)).get();
    }

    byId(id: string): IntakeTokenRow | undefined {
        return this.db.select().from(t).where(eq(t.id, id)).get();
    }

    all(): IntakeTokenRow[] {
        return this.db.select().from(t).orderBy(desc(t.createdAt), t.id).all();
    }

    revokeNow(id: string, at: number, by: string) {
        return (
            Number(
                this.db
                    .update(t)
                    .set({ revokedAt: at, revokedBy: by })
                    .where(and(eq(t.id, id), isNull(t.revokedAt)))
                    .run().changes,
            ) > 0
        );
    }

    revokeMadeByNow(createdBy: string, at: number, by: string) {
        const live = this.db
            .select()
            .from(t)
            .where(and(eq(t.createdBy, createdBy), isNull(t.revokedAt)))
            .all();
        return live.filter((row) => this.revokeNow(row.id, at, by));
    }

    recordUse(id: string, at: number, requests: number, rows: number) {
        this.soon('intake token use', () => {
            this.db
                .update(t)
                .set({ lastUsedAt: at, uses: sql`${t.uses} + ${requests}`, rowsAdded: sql`${t.rowsAdded} + ${rows}` })
                .where(eq(t.id, id))
                .run();
        });
    }

    queueCardsNow(rows: IntakeCardRow[]) {
        if (!rows.length) {
            return 0;
        }
        return Number(this.db.insert(c).values(rows).onConflictDoNothing({ target: c.id }).run().changes);
    }

    nextCardAt(leaseMs: number): number | undefined {
        const next = this.db
            .select({
                at: sql<number | null>`min(max(${c.nextAt}, coalesce(${c.claimedAt} + ${leaseMs}, 0)))`,
            })
            .from(c)
            .where(and(isNull(c.doneAt), isNull(c.failedAt)))
            .get();
        return next?.at ?? undefined;
    }

    claimDueCardsNow(at: number, leaseMs: number, limit: number): IntakeCardRow[] {
        const due = this.db
            .select({ id: c.id })
            .from(c)
            .where(
                and(
                    isNull(c.doneAt),
                    isNull(c.failedAt),
                    lte(c.nextAt, at),
                    or(isNull(c.claimedAt), lte(c.claimedAt, at - leaseMs)),
                ),
            )
            .orderBy(c.nextAt, c.id)
            .limit(limit)
            .all();
        // Each claimed in its own statement: of two runtimes, one gets it.
        return due.flatMap(({ id }) =>
            this.db
                .update(c)
                .set({ claimedAt: at })
                .where(and(eq(c.id, id), or(isNull(c.claimedAt), lte(c.claimedAt, at - leaseMs))))
                .returning()
                .all(),
        );
    }

    cardFiledNow(id: string, at: number, issueId: string) {
        this.db
            .update(c)
            .set({ doneAt: at, filedIssueId: issueId, claimedAt: null, lastError: null })
            .where(eq(c.id, id))
            .run();
    }

    cardFailedNow(id: string, attempts: number, error: string, next: { at: number } | 'failed', now: number) {
        this.db
            .update(c)
            .set({
                attempts,
                lastError: error.slice(0, 200),
                claimedAt: null,
                ...(next === 'failed' ? { failedAt: now } : { nextAt: next.at }),
            })
            .where(eq(c.id, id))
            .run();
    }

    cardsOf(tokenId: string): IntakeCardRow[] {
        return this.db.select().from(c).where(eq(c.tokenId, tokenId)).orderBy(c.createdAt, c.id).all();
    }
}
