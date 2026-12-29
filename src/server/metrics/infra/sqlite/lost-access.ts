import { and, eq, inArray, max, sql } from 'drizzle-orm';

import type { SqliteData } from '@socio/data/open';

import type { ToldRepository } from '../../domain/samples.js';

import { metricLostAccess as t, metricSamples as s } from './schema.js';

/** `ToldRepository` on the workspace's connection. */
export class SqliteLostAccess implements ToldRepository {
    constructor(private data: SqliteData) {}

    tell(ownerUserId: string, versionIds: readonly string[], day: string) {
        return this.data.uow.run(
            async () => {
                const db = this.data.uow.executor();
                const ids = [...versionIds];
                const told = await db
                    .select({ versionId: t.versionId, day: t.day })
                    .from(t)
                    .where(and(eq(t.ownerUserId, ownerUserId), inArray(t.versionId, ids)))
                    .all();
                // From the samples themselves, so that no night is missed while the server was down.
                const recorded = await db
                    .select({ versionId: s.versionId, day: max(s.day) })
                    .from(s)
                    .where(and(inArray(s.versionId, ids), eq(s.split, ''), eq(s.state, 'taken')))
                    .groupBy(s.versionId)
                    .all();
                const last = new Map(recorded.map((one) => [one.versionId, one.day ?? '']));
                const known = new Set(
                    told.filter((one) => one.day >= (last.get(one.versionId) ?? '')).map(({ versionId }) => versionId),
                );
                const news = ids.filter((id) => !known.has(id));
                if (news.length) {
                    await db
                        .insert(t)
                        .values(news.map((versionId) => ({ versionId, ownerUserId, day })))
                        .onConflictDoUpdate({ target: [t.versionId, t.ownerUserId], set: { day: sql`excluded.day` } })
                        .run();
                }
                return news;
            },
            { label: 'keep who is told of lost access' },
        );
    }
}
