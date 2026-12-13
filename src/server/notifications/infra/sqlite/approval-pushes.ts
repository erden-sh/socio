import { and, eq, isNull, lt, sql } from 'drizzle-orm';

import type { ApprovalPushRepository, ApprovalResolution } from '../../domain/repositories.js';

import { SqliteRepository } from './base.js';
import { notificationApprovalPushes as pushes } from './schema.js';

/** Each approval's pushes, claimed once: one statement per step. */
export class SqliteApprovalPushes extends SqliteRepository implements ApprovalPushRepository {
    claim(approvalId: string, userId: string, now: number) {
        return this.write('claim approval push', async () => {
            const inserted = await this.db
                .insert(pushes)
                .values({ approvalId, userId, createdAt: now })
                .onConflictDoNothing()
                .returning({ approvalId: pushes.approvalId })
                .all();
            return inserted.length > 0;
        });
    }

    pushed(approvalId: string, now: number) {
        return this.write('record approval push', async () => {
            const row = await this.db
                .update(pushes)
                .set({ pushedAt: now })
                .where(and(eq(pushes.approvalId, approvalId), isNull(pushes.pushedAt)))
                .returning({ resolution: pushes.resolution })
                .get();
            return { resolution: row?.resolution ?? null };
        });
    }

    resolve(approvalId: string, userId: string, resolution: ApprovalResolution, now: number) {
        return this.write('resolve approval push', async () => {
            // A new row when the waiting push was never claimed: a claim after
            // this finds it and sends nothing.
            const row = await this.db
                .insert(pushes)
                .values({ approvalId, userId, createdAt: now, resolution, resolvedAt: now })
                .onConflictDoUpdate({
                    target: pushes.approvalId,
                    set: { resolution, resolvedAt: now },
                    setWhere: sql`${pushes.resolvedAt} IS NULL`,
                })
                .returning({ pushedAt: pushes.pushedAt })
                .get();
            return row ? { pushed: row.pushedAt !== null } : undefined;
        });
    }

    removeBefore(before: number) {
        return this.write('prune approval pushes', async () => {
            await this.db.delete(pushes).where(lt(pushes.createdAt, before));
        });
    }
}
