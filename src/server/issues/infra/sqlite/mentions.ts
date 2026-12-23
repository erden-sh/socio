import { and, asc, eq, isNull } from 'drizzle-orm';

import type { CommentMentionRepository, CommentMentionRow, MentionOutboxRow } from '../../domain/repositories.js';

import { SqliteRepository } from './base.js';
import { issueCommentMentions as mentions, issueMentionOutbox as outbox } from './schema.js';

/** Comments' @mentions and their notices (CB-542). */
export class SqliteCommentMentions extends SqliteRepository implements CommentMentionRepository {
    async forComment(commentId: string): Promise<CommentMentionRow[]> {
        return this.db
            .select()
            .from(mentions)
            .where(eq(mentions.commentId, commentId))
            .orderBy(asc(mentions.createdAt), asc(mentions.userId));
    }
    async current(issueId: string): Promise<CommentMentionRow[]> {
        return this.db
            .select()
            .from(mentions)
            .where(and(eq(mentions.issueId, issueId), isNull(mentions.removedAt)))
            .orderBy(asc(mentions.createdAt), asc(mentions.userId));
    }
    add(row: CommentMentionRow, notice: MentionOutboxRow) {
        return this.write('add comment mention', async () => {
            await this.db.insert(mentions).values(row);
            await this.db.insert(outbox).values(notice).onConflictDoNothing();
        });
    }
    restore(commentId: string, userId: string, label: string) {
        return this.write('restore comment mention', async () => {
            await this.db
                .update(mentions)
                .set({ removedAt: null, label })
                .where(and(eq(mentions.commentId, commentId), eq(mentions.userId, userId)));
        });
    }
    remove(commentId: string, userId: string, now: number) {
        return this.write('remove comment mention', async () => {
            await this.db
                .update(mentions)
                .set({ removedAt: now })
                .where(and(eq(mentions.commentId, commentId), eq(mentions.userId, userId), isNull(mentions.removedAt)));
        });
    }
    async get(commentId: string, userId: string) {
        return this.db
            .select()
            .from(mentions)
            .where(and(eq(mentions.commentId, commentId), eq(mentions.userId, userId)))
            .get();
    }
    async pending(limit: number): Promise<MentionOutboxRow[]> {
        return this.db
            .select()
            .from(outbox)
            .where(isNull(outbox.claimedAt))
            .orderBy(asc(outbox.createdAt), asc(outbox.id))
            .limit(limit);
    }
    claim(id: string, now: number) {
        return this.write('claim comment mention notice', async () =>
            this.db
                .update(outbox)
                .set({ claimedAt: now })
                .where(and(eq(outbox.id, id), isNull(outbox.claimedAt)))
                .returning()
                .get(),
        );
    }
}
