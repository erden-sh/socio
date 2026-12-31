import type { DatabaseSync } from 'node:sqlite';

import { transactionSync } from '@socio/data/open';

import type { MetricOwnershipShape } from '../../contract.js';

const PUBLISHED = 'name IN (SELECT metric FROM metric_versions WHERE publishedAt IS NOT NULL)';

/**
 * Only a metric's owner changes it, so a published one goes to whoever takes
 * over the person's data, with the draft of its next version if there is one:
 * left behind, that draft would stand in the new owner's way unseen. A metric
 * never published stays the person's. The revision moves on, past where
 * a metric of this name that the new owner discarded ended too, so a change made
 * from before the transfer, or for that one, conflicts. The database gives its
 * draft a new id (`../../migrations.ts`).
 */
export function metricOwnership(db: DatabaseSync): MetricOwnershipShape {
    return {
        owned(userId) {
            const rows = db
                .prepare(`SELECT name, archivedAt FROM metrics WHERE ownerUserId=? AND ${PUBLISHED} ORDER BY name`)
                .all(userId) as { name: string; archivedAt: number | null }[];
            return rows.map((row) => ({
                id: row.name,
                name: row.name,
                type: 'metric',
                deleted: row.archivedAt !== null,
            }));
        },
        transfer({ from, to }) {
            return transactionSync(db, 'transfer metrics', () => {
                // The one who gives it away may make another of its name once this one is removed.
                db.prepare(
                    `INSERT INTO metric_freed_names (name, ownerUserId, revision)
                    SELECT name, ownerUserId, revision FROM metrics WHERE ownerUserId=? AND ${PUBLISHED}
                    ON CONFLICT(name, ownerUserId) DO UPDATE SET revision=max(revision, excluded.revision)`,
                ).run(from);
                const { changes } = db
                    .prepare(
                        `UPDATE metrics SET ownerUserId=?, updatedAt=?, revision=1+max(revision, coalesce((SELECT freed.revision
                        FROM metric_freed_names AS freed WHERE freed.name=metrics.name AND freed.ownerUserId=?), 0))
                        WHERE ownerUserId=? AND ${PUBLISHED}`,
                    )
                    .run(to, Date.now(), to, from);
                const moved: Record<string, number> = Number(changes) ? { metrics: Number(changes) } : {};
                return { moved, notes: [] };
            });
        },
    };
}
