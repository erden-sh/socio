import { inArray } from 'drizzle-orm';

import type { SqliteData } from '@socio/data/open';

import type { ToldRepository } from '../../domain/samples.js';

import { metricLostAccess as t } from './schema.js';

/** `ToldRepository` on the workspace's connection. */
export class SqliteLostAccess implements ToldRepository {
    constructor(private data: SqliteData) {}

    tell(ownerUserId: string, metrics: readonly string[], at: number) {
        return this.data.uow.run(
            async () => {
                const rows = await this.data.uow
                    .executor()
                    .insert(t)
                    .values(metrics.map((metric) => ({ metric, ownerUserId, toldAt: at })))
                    .onConflictDoNothing()
                    .returning({ metric: t.metric })
                    .all();
                return rows.map(({ metric }) => metric);
            },
            { label: 'keep who is told of lost access' },
        );
    }

    async recordedAgain(metrics: readonly string[]) {
        if (metrics.length) {
            await this.data.uow.run(
                async () => {
                    await this.data.uow
                        .executor()
                        .delete(t)
                        .where(inArray(t.metric, [...metrics]))
                        .run();
                },
                { label: 'forget who was told of lost access' },
            );
        }
    }
}
