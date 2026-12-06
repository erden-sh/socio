import { and, asc, eq, isNull } from 'drizzle-orm';

import type { PluginGrant, PluginGrantRepository } from '../../domain/repositories.js';

import { SqliteRepository } from './base.js';
import { dataPluginGrants } from './schema.js';

const g = dataPluginGrants;

/** Datasets people shared with plugins' pages (CB-452, step 15); revoked, never deleted. */
export class SqlitePluginGrants extends SqliteRepository implements PluginGrantRepository {
    // Each write is a unit of work of its own (or the caller's), never part
    // of another request's transaction, whose rollback would undo it.
    grant(row: Omit<PluginGrant, 'revokedAt' | 'revokedBy'>): Promise<PluginGrant> {
        return this.write('grant a dataset to a plugin', async () => {
            this.db
                .insert(g)
                .values({ ...row, revokedAt: null, revokedBy: null })
                .onConflictDoNothing()
                .run();
            return this.liveRow(row.userId, row.pluginId, row.datasetId)!;
        });
    }

    revoke(userId: string, id: string, at: number, by: string) {
        return this.write('revoke a plugin grant', async () => {
            const { changes } = this.db
                .update(g)
                .set({ revokedAt: at, revokedBy: by })
                .where(and(eq(g.id, id), eq(g.userId, userId), isNull(g.revokedAt)))
                .run();
            return Number(changes) > 0;
        });
    }

    revokeForPlugin(pluginId: string, at: number, by: string) {
        return this.write('revoke a plugin’s grants', async () => {
            const { changes } = this.db
                .update(g)
                .set({ revokedAt: at, revokedBy: by })
                .where(and(eq(g.pluginId, pluginId), isNull(g.revokedAt)))
                .run();
            return Number(changes);
        });
    }

    private liveRow(userId: string, pluginId: string, datasetId: string): PluginGrant | undefined {
        return this.db
            .select()
            .from(g)
            .where(and(eq(g.userId, userId), eq(g.pluginId, pluginId), eq(g.datasetId, datasetId), isNull(g.revokedAt)))
            .get();
    }

    live(userId: string, pluginId: string, datasetId: string) {
        return !!this.db
            .select({ id: g.id })
            .from(g)
            .where(and(eq(g.userId, userId), eq(g.pluginId, pluginId), eq(g.datasetId, datasetId), isNull(g.revokedAt)))
            .limit(1)
            .get();
    }

    liveFor(userId: string, pluginId?: string): PluginGrant[] {
        return this.db
            .select()
            .from(g)
            .where(and(eq(g.userId, userId), isNull(g.revokedAt), pluginId ? eq(g.pluginId, pluginId) : undefined))
            .orderBy(asc(g.createdAt), asc(g.id))
            .all();
    }
}
