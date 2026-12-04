import { and, desc, eq, isNotNull, isNull, lte, or, sql } from 'drizzle-orm';

import type {
    DueIntakeAttachment,
    IntakeAttachmentRow,
    IntakeCardRow,
    IntakeTokenRepository,
    IntakeTokenRow,
} from '../../domain/repositories.js';

import { SqliteRepository } from './base.js';
import { dataIntakeAttachments, dataIntakeCards, dataIntakeTokens } from './schema.js';

const t = dataIntakeTokens;
const c = dataIntakeCards;
const a = dataIntakeAttachments;

/** Admins' intake tokens, by hash only (a revoke keeps the row), their cards' outbox and their images'. */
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

    cardForRow(datasetId: string, tableName: string, rowKey: string, tokenId: string): IntakeCardRow | undefined {
        return this.db
            .select()
            .from(c)
            .where(
                and(
                    eq(c.datasetId, datasetId),
                    eq(c.tableName, tableName),
                    eq(c.rowKey, rowKey),
                    eq(c.tokenId, tokenId),
                ),
            )
            .orderBy(desc(c.createdAt), desc(c.id))
            .limit(1)
            .get();
    }

    attachmentBySha(cardId: string, sha256: string): IntakeAttachmentRow | undefined {
        return this.db
            .select()
            .from(a)
            .where(and(eq(a.cardId, cardId), eq(a.sha256, sha256)))
            .get();
    }

    attachmentCount(cardId: string): number {
        return (
            this.db
                .select({ n: sql<number>`count(*)` })
                .from(a)
                .where(eq(a.cardId, cardId))
                .get()?.n ?? 0
        );
    }

    addAttachmentNow(row: IntakeAttachmentRow, max: number): boolean {
        // One statement: the count and the insert can't be split by another runtime's.
        const result = this.db.run(sql`
            INSERT INTO data_intake_attachments (id, tokenId, datasetId, tableName, rowKey, cardId, sha256, name, mediaType, size, data, answer, createdBy, createdAt, attempts, nextAt, claimedAt, issueAttachmentId, attachedAt, failedAt, lastError)
            SELECT ${row.id}, ${row.tokenId}, ${row.datasetId}, ${row.tableName}, ${row.rowKey}, ${row.cardId}, ${row.sha256}, ${row.name}, ${row.mediaType}, ${row.size}, ${row.data}, ${row.answer}, ${row.createdBy}, ${row.createdAt}, ${row.attempts}, ${row.nextAt}, ${row.claimedAt}, ${row.issueAttachmentId}, ${row.attachedAt}, ${row.failedAt}, ${row.lastError}
            WHERE (SELECT count(*) FROM data_intake_attachments WHERE cardId = ${row.cardId}) < ${max}
            ON CONFLICT DO NOTHING`);
        return Number(result.changes) > 0;
    }

    claimDueAttachmentsNow(at: number, leaseMs: number, limit: number): DueIntakeAttachment[] {
        const due = this.db
            .select({ id: a.id, issueId: c.filedIssueId })
            .from(a)
            .innerJoin(c, eq(c.id, a.cardId))
            .where(
                and(
                    isNull(a.attachedAt),
                    isNull(a.failedAt),
                    isNotNull(c.filedIssueId),
                    lte(a.nextAt, at),
                    or(isNull(a.claimedAt), lte(a.claimedAt, at - leaseMs)),
                ),
            )
            .orderBy(a.nextAt, a.createdAt, a.id)
            .limit(limit)
            .all();
        // Each claimed in its own statement: of two runtimes, one gets it.
        return due.flatMap(({ id, issueId }) =>
            this.db
                .update(a)
                .set({ claimedAt: at })
                .where(and(eq(a.id, id), isNull(a.attachedAt), or(isNull(a.claimedAt), lte(a.claimedAt, at - leaseMs))))
                .returning()
                .all()
                .map((row) => ({ ...row, issueId: issueId! })),
        );
    }

    attachmentDoneNow(id: string, at: number, issueAttachmentId: string) {
        this.db
            .update(a)
            .set({ attachedAt: at, issueAttachmentId, data: null, claimedAt: null, lastError: null })
            .where(eq(a.id, id))
            .run();
    }

    answerNow(id: string, answer: 'attached' | 'pending') {
        // Only the first to set it: one answer, whoever sets it.
        this.db
            .update(a)
            .set({ answer })
            .where(and(eq(a.id, id), isNull(a.answer)))
            .run();
        return this.attachmentById(id)?.answer ?? undefined;
    }

    attachmentById(id: string): IntakeAttachmentRow | undefined {
        return this.db.select().from(a).where(eq(a.id, id)).get();
    }

    attachmentFailedNow(id: string, attempts: number, error: string, next: { at: number } | 'failed', now: number) {
        this.db
            .update(a)
            .set({
                attempts,
                lastError: error.slice(0, 200),
                claimedAt: null,
                ...(next === 'failed' ? { failedAt: now } : { nextAt: next.at }),
            })
            .where(eq(a.id, id))
            .run();
    }

    nextAttachmentAt(leaseMs: number): number | undefined {
        const next = this.db
            .select({
                at: sql<number | null>`min(max(${a.nextAt}, coalesce(${a.claimedAt} + ${leaseMs}, 0)))`,
            })
            .from(a)
            .innerJoin(c, eq(c.id, a.cardId))
            .where(and(isNull(a.attachedAt), isNull(a.failedAt), isNotNull(c.filedIssueId)))
            .get();
        return next?.at ?? undefined;
    }

    attachmentsOf(datasetId: string, tableName: string, rowKey: string): IntakeAttachmentRow[] {
        return this.db
            .select()
            .from(a)
            .where(and(eq(a.datasetId, datasetId), eq(a.tableName, tableName), eq(a.rowKey, rowKey)))
            .orderBy(a.createdAt, a.id)
            .all();
    }
}
