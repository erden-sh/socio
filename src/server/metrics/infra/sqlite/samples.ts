import { and, asc, desc, eq, gte, lt, lte, ne, sql } from 'drizzle-orm';

import type { SqliteData } from '@socio/data/open';

import type { SampleKey, SampleRepository, StoredSample } from '../../domain/samples.js';

import { metricSamples } from './schema.js';

const s = metricSamples;

/** Samples on the connection's data layer. */
export class SqliteMetricSamples implements SampleRepository {
    constructor(private data: SqliteData) {}

    private get db() {
        return this.data.uow.executor();
    }

    record(sample: StoredSample) {
        return this.data.uow.run(
            async () => {
                const { changes } = await this.db
                    .insert(s)
                    .values(sample)
                    .onConflictDoUpdate({
                        target: [s.versionId, s.day, s.split],
                        set: {
                            datasetId: sql`excluded.datasetId`,
                            takenAt: sql`excluded.takenAt`,
                            timeZone: sql`excluded.timeZone`,
                            state: sql`excluded.state`,
                            figure: sql`excluded.figure`,
                            groups: sql`excluded.groups`,
                        },
                        setWhere: ne(s.state, 'taken'),
                    })
                    .run();
                return Number(changes) > 0;
            },
            { label: 'keep metric sample' },
        );
    }

    async ofDay(day: string) {
        const rows = await this.db.select().from(s).where(eq(s.day, day)).orderBy(asc(s.versionId), asc(s.split)).all();
        return rows as StoredSample[];
    }

    async statesBefore({ versionId, split, day }: SampleKey) {
        const rows = await this.db
            .select({ state: s.state })
            .from(s)
            .where(and(eq(s.versionId, versionId), eq(s.split, split), lt(s.day, day)))
            .orderBy(desc(s.day))
            .all();
        return rows.map(({ state }) => state);
    }

    async span({ versionId, split }: Pick<SampleKey, 'versionId' | 'split'>) {
        const of = and(eq(s.versionId, versionId), eq(s.split, split));
        const end = (order: typeof asc | typeof desc, kept?: 'taken') =>
            this.db
                .select({ day: s.day, state: s.state })
                .from(s)
                .where(kept ? and(of, eq(s.state, kept)) : of)
                .orderBy(order(s.day))
                .limit(1)
                .get();
        const [first, taken, from, latest] = [
            await end(asc, 'taken'),
            await end(desc, 'taken'),
            await end(asc),
            await end(desc),
        ];
        return {
            ...(first && taken ? { first: first.day, taken: taken.day } : {}),
            ...(from && latest ? { latest: { from: from.day, ...latest } } : {}),
        };
    }

    async between({ versionId, split }: Pick<SampleKey, 'versionId' | 'split'>, from: string, to: string) {
        const rows = await this.db
            .select()
            .from(s)
            .where(and(eq(s.versionId, versionId), eq(s.split, split), gte(s.day, from), lte(s.day, to)))
            .orderBy(asc(s.day))
            .all();
        return rows as StoredSample[];
    }
}
