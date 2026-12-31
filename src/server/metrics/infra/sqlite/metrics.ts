import { randomUUID } from 'node:crypto';

import {
    and,
    asc,
    count,
    desc,
    eq,
    exists,
    gte,
    inArray,
    isNotNull,
    isNull,
    max,
    ne,
    notExists,
    or,
    sql,
} from 'drizzle-orm';

import type { SqliteData } from '@socio/data/open';
import { canonicalJson } from '@socio/shared/metrics/definition';

import {
    MetricMoved,
    type MetricParts,
    type MetricPublish,
    type MetricRepository,
    type MetricSave,
    type StoredMetric,
    type StoredMetricWithVersions,
} from '../../domain/repositories.js';

import {
    metricFreedNames,
    metricKeptParts,
    metricLostAccess,
    metricLostVersions,
    metricRevisions,
    metrics,
    metricSamples,
    metricVersions,
} from './schema.js';

const m = metrics;
const v = metricVersions;
const r = metricRevisions;
const freed = metricFreedNames;
const kept = metricKeptParts;
/** A version reads as its newest save. */
const newest = sql`${r.revision} = (SELECT max(newer.revision) FROM metric_revisions AS newer
    WHERE newer.metric = ${r.metric} AND newer.version = ${r.version})`;
/** The metric of exactly this name. The key ignores case, which keeps names apart; reads and writes don't. */
const named = (name: string) => and(eq(m.name, name), sql`${m.name} = ${name} COLLATE BINARY`);
const versionColumns = {
    version: v.version,
    id: v.id,
    publishedAt: v.publishedAt,
    publishedBy: v.publishedBy,
    publishedRevision: v.publishedRevision,
    revision: r.revision,
    definition: r.definition,
    formula: r.formula,
    unit: r.unit,
    savedBy: r.savedBy,
    savedAt: r.savedAt,
    savedVia: r.savedVia,
    parts: r.parts,
    leavesOut: sql<string[]>`(SELECT json_group_array(json_extract(value, '$.label') ORDER BY key)
        FROM json_each(${r.definition}, '$.exclude'))`.mapWith(
        (labels: unknown) => JSON.parse(String(labels)) as string[],
    ),
};

/** Metrics on the connection's data layer: each write a unit of its own, or joining the open one. */
export class SqliteMetrics implements MetricRepository {
    constructor(private data: SqliteData) {}

    private get db() {
        return this.data.uow.executor();
    }

    private write<T>(label: string, work: () => Promise<T>) {
        return this.data.uow.run(work, { label });
    }

    together<T>(work: () => Promise<T>) {
        return this.write('check and save metric', work);
    }

    async get(name: string) {
        const metric = await this.db.select().from(m).where(named(name)).get();
        if (!metric) {
            return undefined;
        }
        const versions = await this.db
            .select(versionColumns)
            .from(v)
            .innerJoin(r, and(eq(r.metric, v.metric), eq(r.version, v.version), newest))
            .where(eq(v.metric, name))
            .orderBy(desc(v.version))
            .all();
        return { ...metric, versions };
    }

    async all() {
        const rows = await this.db
            .select({
                metric: m,
                version: {
                    ...versionColumns,
                    // The query part (up to 64 KB) never leaves the database for a list.
                    definition: sql<unknown>`json_remove(${r.definition}, '$.measures', '$.value', '$.exclude',
                        '$.dimensions', '$.source.verified')`.mapWith(r.definition),
                },
            })
            .from(m)
            .innerJoin(v, eq(v.metric, m.name))
            .innerJoin(r, and(eq(r.metric, v.metric), eq(r.version, v.version), newest))
            .orderBy(asc(m.name), desc(v.version))
            .all();
        const all = new Map<string, StoredMetricWithVersions>();
        for (const { metric, version } of rows) {
            const known = all.get(metric.name) ?? { ...metric, versions: [] };
            known.versions.push(version);
            all.set(metric.name, known);
        }
        return [...all.values()];
    }

    async wordings(name: string, version: number, from: number, limit: number) {
        return this.db
            .select({
                label: sql<unknown>`json_extract(${r.definition}, '$.label')`,
                meaning: sql<unknown>`json_extract(${r.definition}, '$.meaning')`,
                definition: r.definition,
                parts: r.parts,
                savedBy: r.savedBy,
                savedAt: r.savedAt,
                savedVia: r.savedVia,
            })
            .from(r)
            .where(and(eq(r.metric, name), eq(r.version, version), gte(r.revision, from)))
            .orderBy(desc(r.revision))
            .limit(limit)
            .all();
    }

    async taken(name: string) {
        return !!(await this.db.select({ name: m.name }).from(m).where(eq(m.name, name)).get());
    }

    async withFormula(formula: string, except: string, parts?: MetricParts | null) {
        const over = (side: keyof MetricParts) => sql`json_extract(${r.parts}, ${`$.${side}`}) = ${parts?.[side]}`;
        const published = this.db
            .select({ version: max(v.version) })
            .from(v)
            .where(and(eq(v.metric, m.name), isNotNull(v.publishedAt)));
        return this.db
            .select({
                metric: m.name,
                version: v.version,
                published: sql<number>`${v.publishedAt} IS NOT NULL`.mapWith(Boolean),
            })
            .from(r)
            .innerJoin(m, eq(m.name, r.metric))
            .innerJoin(v, and(eq(v.metric, r.metric), eq(v.version, r.version)))
            .where(
                and(
                    eq(r.formula, formula),
                    parts?.numerator && parts.denominator
                        ? sql`(${r.parts} IS NULL OR (${over('numerator')} AND ${over('denominator')}))`
                        : undefined,
                    ne(m.name, except),
                    isNull(m.archivedAt),
                    newest,
                    sql`(${v.publishedAt} IS NULL OR ${v.version} = (${published}))`,
                ),
            )
            .orderBy(m.name, v.version)
            .all();
    }

    insert(
        metric: Pick<StoredMetric, 'name' | 'ownerUserId' | 'createdFor'>,
        save: MetricSave,
        { agentDraftLimit }: { agentDraftLimit?: number } = {},
    ) {
        return this.write('insert metric', async () => {
            if (await this.taken(metric.name)) {
                return 'taken' as const;
            }
            if (agentDraftLimit !== undefined && metric.createdFor !== null) {
                const published = this.db
                    .select({ one: sql`1` })
                    .from(v)
                    .where(and(eq(v.metric, m.name), isNotNull(v.publishedAt)));
                const drafts = await this.db
                    .select({ n: count() })
                    .from(m)
                    .where(and(eq(m.createdFor, metric.createdFor), isNull(m.archivedAt), notExists(published)))
                    .get();
                if (Number(drafts?.n ?? 0) >= agentDraftLimit) {
                    return 'draft_limit' as const;
                }
            }
            const revision = (await this.freedAt(metric.name, metric.ownerUserId)) + 1;
            await this.db
                .insert(m)
                .values({ ...metric, revision, createdAt: save.savedAt, updatedAt: save.savedAt })
                .run();
            await this.db.insert(v).values({ metric: metric.name, version: 1, id: randomUUID() }).run();
            await this.db
                .insert(r)
                .values({ ...save, metric: metric.name, version: 1, revision })
                .run();
            return 'made' as const;
        });
    }

    /** The last revision of a metric of this name that the person discarded; 0 when they didn't. */
    private async freedAt(name: string, ownerUserId: string) {
        const row = await this.db
            .select({ revision: freed.revision })
            .from(freed)
            .where(and(eq(freed.name, name), eq(freed.ownerUserId, ownerUserId)))
            .get();
        return row?.revision ?? 0;
    }

    private version(name: string, version: number) {
        return this.db
            .select(versionColumns)
            .from(v)
            .innerJoin(r, and(eq(r.metric, v.metric), eq(r.version, v.version), newest))
            .where(and(eq(v.metric, name), eq(v.version, version)))
            .get();
    }

    /** Another published metric with this formula, whose version now it is. */
    private async holder({ formula, parts }: Pick<MetricSave, 'formula' | 'parts'>, except: string) {
        return (await this.withFormula(formula, except, parts)).find((same) => same.published)?.metric;
    }

    /** The live metric one revision on; false when it isn't at `baseRevision`. */
    private async moveOn(name: string, baseRevision: number, at: number) {
        const { changes } = await this.db
            .update(m)
            .set({ revision: baseRevision + 1, updatedAt: at })
            .where(and(named(name), eq(m.revision, baseRevision), isNull(m.archivedAt)))
            .run();
        return Number(changes) > 0;
    }

    save(name: string, version: number, save: MetricSave, baseRevision: number) {
        return this.write('save metric', async () => {
            if (!(await this.moveOn(name, baseRevision, save.savedAt))) {
                return false;
            }
            const before = await this.version(name, version);
            if (before && before.publishedAt !== null && before.formula !== save.formula) {
                throw new Error(`Version ${version} of "${name}" is published: what it counts can't change.`);
            }
            await this.db.insert(v).values({ metric: name, version, id: randomUUID() }).onConflictDoNothing().run();
            await this.db
                .insert(r)
                .values({ ...save, metric: name, version, revision: baseRevision + 1 })
                .run();
            return true;
        });
    }

    publish(drafts: readonly MetricPublish[], by: string, at: number) {
        return this.write('publish metrics', async () => {
            for (const { metric, version, revision, formula, unit } of drafts) {
                if (!(await this.moveOn(metric, revision, at))) {
                    throw new MetricMoved('revision', metric);
                }
                const saved = await this.version(metric, version);
                if (!saved) {
                    throw new MetricMoved('revision', metric);
                }
                if (canonicalJson(saved.unit) !== canonicalJson(unit)) {
                    const { definition, parts } = saved;
                    await this.db
                        .insert(r)
                        .values({
                            metric,
                            version,
                            revision: revision + 1,
                            definition,
                            formula,
                            unit,
                            savedBy: by,
                            savedAt: at,
                            parts,
                        })
                        .run();
                }
                const { changes } = await this.db
                    .update(v)
                    .set({
                        publishedAt: at,
                        publishedBy: by,
                        publishedRevision: sql`(SELECT max(saved.revision) FROM metric_revisions AS saved
                            WHERE saved.metric = ${metric} AND saved.version = ${version})`,
                    })
                    .where(and(eq(v.metric, metric), eq(v.version, version), isNull(v.publishedAt)))
                    .run();
                if (Number(changes) === 0) {
                    throw new MetricMoved('revision', metric);
                }
                // Another draft may share it: whichever is published first has the formula.
                const other = await this.holder({ formula, parts: saved.parts }, metric);
                if (other !== undefined) {
                    throw new MetricMoved('formula', metric, other);
                }
            }
        });
    }

    discard(name: string, version: number, baseRevision: number) {
        return this.write('discard metric draft', async () => {
            const at = and(eq(v.metric, name), eq(v.version, version), isNull(v.publishedAt));
            // Archived ones too: that is how a name nobody uses is freed.
            const moved = await this.db
                .update(m)
                .set({ revision: baseRevision + 1 })
                .where(and(named(name), eq(m.revision, baseRevision), exists(this.db.select().from(v).where(at))))
                .run();
            if (Number(moved.changes) === 0) {
                return false as const;
            }
            // A ratio over it may ask later whether the data it counted is still there.
            const datasetId = sql<string | null>`json_extract(${r.definition}, '$.source.dataset')`;
            const lost = await this.db
                .select({ id: v.id, datasetId })
                .from(v)
                .innerJoin(r, and(eq(r.metric, v.metric), eq(r.version, v.version), newest))
                .where(at)
                .get();
            if (lost?.id && lost.datasetId) {
                await this.db
                    .insert(metricLostVersions)
                    .values({ id: lost.id, datasetId: lost.datasetId })
                    .onConflictDoNothing()
                    .run();
            }
            await this.db
                .delete(r)
                .where(and(eq(r.metric, name), eq(r.version, version)))
                .run();
            await this.db.delete(v).where(at).run();
            const left = this.db.select().from(v).where(eq(v.metric, name));
            const gone = await this.db
                .delete(m)
                .where(and(eq(m.name, name), notExists(left)))
                .returning({ ownerUserId: m.ownerUserId, revision: m.revision })
                .all();
            for (const metric of gone) {
                await this.endedAt(name, metric.ownerUserId, metric.revision);
            }
            return gone.length ? 'metric' : 'version';
        });
    }

    /** Where a metric of this name ended for someone: their next one goes on from there. */
    private async endedAt(name: string, ownerUserId: string, revision: number) {
        await this.db
            .insert(freed)
            .values({ name, ownerUserId, revision })
            .onConflictDoUpdate({
                target: [freed.name, freed.ownerUserId],
                set: { revision: sql`max(${freed.revision}, excluded.revision)` },
            })
            .run();
    }

    remove(name: string, baseRevision: number, by: string) {
        return this.write('remove metric', async () => {
            const [gone] = await this.db
                .delete(metrics)
                .where(and(named(name), eq(m.revision, baseRevision)))
                .returning({ ownerUserId: m.ownerUserId, revision: m.revision })
                .all();
            if (!gone) {
                return false;
            }
            const ids = this.db.select({ id: v.id }).from(v).where(eq(v.metric, name));
            const known = (await ids.all()).flatMap(({ id }) => (id === null ? [] : [{ id }]));
            if (known.length) {
                await this.db.insert(metricLostVersions).values(known).onConflictDoNothing().run();
            }
            await this.db.delete(metricSamples).where(inArray(metricSamples.versionId, ids)).run();
            await this.db.delete(metricLostAccess).where(inArray(metricLostAccess.versionId, ids)).run();
            await this.db
                .delete(metricKeptParts)
                .where(or(eq(kept.metric, name), eq(kept.part, name)))
                .run();
            await this.db.delete(metricRevisions).where(eq(r.metric, name)).run();
            await this.db.delete(metricVersions).where(eq(v.metric, name)).run();
            const before = await this.db
                .select({ ownerUserId: freed.ownerUserId })
                .from(freed)
                .where(eq(freed.name, name))
                .all();
            for (const person of new Set([gone.ownerUserId, by, ...before.map((one) => one.ownerUserId)])) {
                await this.endedAt(name, person, gone.revision + 1);
            }
            return true;
        });
    }

    async lostVersion(versionId: string) {
        const { id, datasetId } = metricLostVersions;
        return this.db.select({ datasetId }).from(metricLostVersions).where(eq(id, versionId)).get();
    }

    handOver(name: string, from: string, to: string, at: number, { unseen = false }: { unseen?: boolean } = {}) {
        return this.write('hand over metric', async () => {
            // Past where a metric of this name that they discarded ended: a request meant for that one conflicts.
            const before = await this.freedAt(name, to);
            const [given] = await this.db
                .update(m)
                .set({
                    ownerUserId: to,
                    revision: sql`1 + max(${m.revision}, ${before})`,
                    updatedAt: at,
                    ...(unseen ? { unseenTo: sql`1 + max(${m.revision}, ${before})` } : {}),
                })
                .where(and(named(name), eq(m.ownerUserId, from)))
                .returning({ revision: m.revision })
                .all();
            if (given) {
                // They may make another of its name once this one is removed.
                await this.endedAt(name, from, given.revision);
            }
            return !!given;
        });
    }

    async savers(name: string, version: number) {
        const rows = await this.db
            .selectDistinct({ via: r.savedVia })
            .from(r)
            .where(and(eq(r.metric, name), eq(r.version, version)))
            .all();
        return rows.map((row) => row.via);
    }

    async draftsUsing(ownerUserId: string, versionId: string) {
        const part = (side: string) => sql`json_extract(${r.parts}, ${`$.${side}`}) = ${versionId}`;
        return this.db
            .select({ name: m.name, id: v.id })
            .from(m)
            .innerJoin(v, and(eq(v.metric, m.name), isNull(v.publishedAt)))
            .innerJoin(r, and(eq(r.metric, v.metric), eq(r.version, v.version), newest))
            .where(and(eq(m.ownerUserId, ownerUserId), sql`(${part('numerator')} OR ${part('denominator')})`))
            .orderBy(m.name)
            .all();
    }

    async keptParts(ownerUserId: string) {
        return this.db
            .select({ metric: kept.metric, part: kept.part, version: kept.version })
            .from(kept)
            .where(eq(kept.ownerUserId, ownerUserId))
            .all();
    }

    keepParts(metric: string, ownerUserId: string, parts: ReadonlyArray<[string, number | null]>) {
        return this.write('keep a ratio’s parts', async () => {
            for (const [part, version] of parts) {
                if (version === null) {
                    await this.db
                        .delete(kept)
                        .where(and(eq(kept.metric, metric), eq(kept.ownerUserId, ownerUserId), eq(kept.part, part)))
                        .run();
                } else {
                    await this.db
                        .insert(kept)
                        .values({ metric, ownerUserId, part, version })
                        .onConflictDoUpdate({
                            target: [kept.metric, kept.ownerUserId, kept.part],
                            // A late request for an older one takes nothing back.
                            set: { version: sql`max(${kept.version}, excluded.version)` },
                        })
                        .run();
                }
            }
        });
    }

    archive(name: string, archived: boolean, by: string, at: number, baseRevision: number) {
        return this.write(archived ? 'archive metric' : 'restore metric', async () => {
            const { changes } = await this.db
                .update(m)
                .set({
                    archivedAt: archived ? at : null,
                    archivedBy: archived ? by : null,
                    updatedAt: at,
                    revision: baseRevision + 1,
                })
                .where(
                    and(
                        named(name),
                        eq(m.revision, baseRevision),
                        archived ? isNull(m.archivedAt) : isNotNull(m.archivedAt),
                    ),
                )
                .run();
            if (Number(changes) > 0 && !archived) {
                const current = (await this.get(name))?.versions.find((version) => version.publishedAt !== null);
                const other = current && (await this.holder(current, name));
                if (other !== undefined) {
                    throw new MetricMoved('formula', name, other);
                }
            }
            return Number(changes) > 0;
        });
    }
}
