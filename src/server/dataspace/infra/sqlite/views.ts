import { and, asc, count, eq, isNotNull, isNull } from 'drizzle-orm';

import type { DeletedStamp } from '../../contract.js';
import type { DeclaredViewRecord, StoredDraft, StoredView, ViewRepository } from '../../domain/repositories.js';

import { SqliteRepository } from './base.js';
import { dataDatasets, dataPluginViews, dataViewDrafts, dataViewRecent, dataViews } from './schema.js';

const v = dataViews;
const d = dataViewDrafts;
const r = dataViewRecent;
const p = dataPluginViews;

/** Table names compare as SQLite's do: without regard to case (the columns are NOCASE). */
const liveOn = (datasetId: string, table: string) =>
    and(eq(v.datasetId, datasetId), eq(v.tableName, table), isNull(v.deletedAt));

/** Dataset views (CB-451): saved by version, soft-deleted with their dataset; drafts and last use per person. */
export class SqliteViews extends SqliteRepository implements ViewRepository {
    forTable(datasetId: string, table: string): StoredView[] {
        return this.db
            .select({
                id: v.id,
                datasetId: v.datasetId,
                tableName: v.tableName,
                ownerUserId: v.ownerUserId,
                visibility: v.visibility,
                definition: v.definition,
                version: v.version,
                updatedBy: v.updatedBy,
                createdAt: v.createdAt,
                updatedAt: v.updatedAt,
                createdVia: v.createdVia,
            })
            .from(v)
            .where(liveOn(datasetId, table))
            .orderBy(asc(v.createdAt), asc(v.id))
            .all();
    }

    get(datasetId: string, table: string, id: string): StoredView | undefined {
        return this.forTable(datasetId, table).find((view) => view.id === id);
    }

    insertNow(view: StoredView) {
        this.db.insert(v).values(view).run();
    }

    insertCappedNow(view: StoredView, limit: number) {
        return this.data.uow.transactSync(
            () => {
                if (this.countAgentMade(view.ownerUserId) >= limit) {
                    return false;
                }
                this.insertNow(view);
                return true;
            },
            { label: 'insert agent view' },
        );
    }

    saveNow(
        id: string,
        change: Pick<StoredView, 'definition' | 'visibility' | 'updatedBy' | 'updatedAt'>,
        baseVersion: number,
    ) {
        const { changes } = this.db
            .update(v)
            .set({ ...change, version: baseVersion + 1 })
            .where(and(eq(v.id, id), eq(v.version, baseVersion), isNull(v.deletedAt)))
            .run();
        return Number(changes) > 0;
    }

    deleteForDatasetNow(datasetId: string, stamp: DeletedStamp) {
        this.db
            .update(v)
            .set({ deletedAt: stamp.at, deletedBy: stamp.by, deletedWith: `dataset:${datasetId}` })
            .where(and(eq(v.datasetId, datasetId), isNull(v.deletedAt)))
            .run();
    }

    countAgentMade(userId: string) {
        const live = isNull(dataDatasets.deletedAt);
        const views = this.db
            .select({ n: count() })
            .from(v)
            .innerJoin(dataDatasets, eq(dataDatasets.id, v.datasetId))
            .where(and(live, isNull(v.deletedAt), eq(v.ownerUserId, userId), isNotNull(v.createdVia)))
            .get();
        const drafts = this.db
            .select({ n: count() })
            .from(d)
            .innerJoin(dataDatasets, eq(dataDatasets.id, d.datasetId))
            .where(and(live, eq(d.userId, userId), isNotNull(d.via)))
            .get();
        return Number(views?.n ?? 0) + Number(drafts?.n ?? 0);
    }

    draftsOf(datasetId: string, table: string, userId: string): StoredDraft[] {
        return this.db
            .select()
            .from(d)
            .where(and(eq(d.datasetId, datasetId), eq(d.tableName, table), eq(d.userId, userId)))
            .all();
    }

    saveDraftNow(draft: StoredDraft) {
        this.db
            .insert(d)
            .values(draft)
            .onConflictDoUpdate({
                target: [d.datasetId, d.tableName, d.viewId, d.userId],
                set: {
                    definition: draft.definition,
                    baseVersion: draft.baseVersion,
                    updatedAt: draft.updatedAt,
                    via: draft.via ?? null,
                },
            })
            .run();
    }

    saveDraftCappedNow(draft: StoredDraft, limit: number) {
        return this.data.uow.transactSync(
            () => {
                const counted =
                    this.db
                        .select({ via: d.via })
                        .from(d)
                        .where(
                            and(
                                eq(d.datasetId, draft.datasetId),
                                eq(d.tableName, draft.tableName),
                                eq(d.viewId, draft.viewId),
                                eq(d.userId, draft.userId),
                            ),
                        )
                        .get()?.via != null;
                if (!counted && this.countAgentMade(draft.userId) >= limit) {
                    return false;
                }
                this.saveDraftNow(draft);
                return true;
            },
            { label: 'save agent view draft' },
        );
    }

    deleteDraftNow(datasetId: string, table: string, viewId: string, userId: string) {
        const { changes } = this.db
            .delete(dataViewDrafts)
            .where(and(eq(d.datasetId, datasetId), eq(d.tableName, table), eq(d.viewId, viewId), eq(d.userId, userId)))
            .run();
        return Number(changes) > 0;
    }

    lastUsed(userId: string, datasetId: string, table: string) {
        return this.db
            .select({ viewId: r.viewId })
            .from(r)
            .where(and(eq(r.userId, userId), eq(r.datasetId, datasetId), eq(r.tableName, table)))
            .get()?.viewId;
    }

    usedSoon(userId: string, datasetId: string, table: string, viewId: string, at: number) {
        this.soon('data view used', () => {
            this.db
                .insert(r)
                .values({ userId, datasetId, tableName: table, viewId, usedAt: at })
                .onConflictDoUpdate({
                    target: [r.userId, r.datasetId, r.tableName],
                    set: { viewId, usedAt: at },
                })
                .run();
        });
    }

    declaredKeys(pluginId: string, datasetId: string, table: string) {
        const rows = this.db
            .select({ viewKey: p.viewKey })
            .from(p)
            .where(and(eq(p.pluginId, pluginId), eq(p.datasetId, datasetId), eq(p.tableName, table)))
            .all();
        return new Set(rows.map((row) => row.viewKey.toLowerCase()));
    }

    declaredViewId(pluginId: string, datasetId: string, table: string, key: string) {
        const rows = this.db
            .select({ viewKey: p.viewKey, viewId: p.viewId })
            .from(p)
            .where(and(eq(p.pluginId, pluginId), eq(p.datasetId, datasetId), eq(p.tableName, table)))
            .all();
        return rows.find((row) => row.viewKey.toLowerCase() === key.toLowerCase())?.viewId;
    }

    claimDeclaredNow(record: DeclaredViewRecord) {
        const { changes } = this.db.insert(p).values(record).onConflictDoNothing().run();
        return Number(changes) > 0;
    }
}
