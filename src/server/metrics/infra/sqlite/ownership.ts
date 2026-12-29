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
        recorded(userId, now = Date.now()) {
            // Two days back, whatever the workspace's zone: tonight's isn't there yet, and one night may fail.
            const since = new Date(now - 3 * 86_400_000).toISOString().slice(0, 10);
            const { n } = db
                .prepare(
                    `SELECT count(DISTINCT m.name) AS n FROM metric_samples AS s
                    JOIN metric_versions AS v ON v.id=s.versionId JOIN metrics AS m ON m.name=v.metric
                    WHERE m.ownerUserId=? AND s.split='' AND s.state='taken' AND s.day>=?`,
                )
                .get(userId, since) as { n: number };
            return n;
        },
        transfer({ from, to }) {
            return transactionSync(db, 'transfer metrics', () => {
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
