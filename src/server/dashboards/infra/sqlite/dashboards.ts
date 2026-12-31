import { and, asc, count, desc, eq, inArray, isNotNull, isNull, lte, or, sql, type SQL } from 'drizzle-orm';

import type { SqliteData } from '@socio/data/open';
import { DASHBOARD_EVENTS, type DashboardEvent, type DashboardState } from '@socio/shared/dashboards/api';
import { withoutSchemaRef } from '@socio/shared/dashboards/definition';

import type { LostMetric } from '../../../metrics/contract.js';
import {
    viaOf,
    type DashboardMove,
    type DashboardRepository,
    type SavedMetric,
    type StoredDashboard,
    type StoredDashboardListing,
} from '../../domain/repositories.js';

import { dashboardMetrics, dashboards, dashboardState, dashboardVersions } from './schema.js';

const d = dashboards;
const live = (id: string) => and(eq(d.id, id), isNull(d.deletedAt));
const { definition: _definition, ...summaryColumns } = {
    id: d.id,
    ownerUserId: d.ownerUserId,
    spaceId: d.spaceId,
    createdFor: d.createdFor,
    title: d.title,
    definition: d.definition,
    version: d.version,
    status: d.status,
    createdAt: d.createdAt,
    updatedAt: d.updatedAt,
    updatedBy: d.updatedBy,
    updatedVia: d.updatedVia,
    publishedAt: d.publishedAt,
};
/** The stored definition without a `$schema` (`withoutSchemaRef`). */
const withoutRef = sql`json_remove(${d.definition}, ${'$."$schema"'})`;
const columns = {
    ...summaryColumns,
    definition: d.definition,
    // In the definition's own read, so they are always of the same save.
    metrics: sql<string>`(SELECT json_group_array(json_object('metric', m.metric, 'version', m.version, 'versionId', m.versionId,
        'lostLabel', m.lostLabel))
        FROM dashboard_metrics AS m WHERE m.dashboardId = ${d.id})`,
};
/**
 * What a list shows of each definition, taken out by SQLite's JSON
 * functions in the list's query: the definition itself (up to 256 KB)
 * never leaves the database for a list.
 */
const outlineColumns = {
    description: sql<unknown>`json_extract(${d.definition}, '$.description')`,
    usesMetrics: sql<unknown>`json_type(${d.definition}, '$.metrics') IS NOT NULL`,
    layout: sql<unknown>`json_extract(${d.definition}, '$.layout.rows')`,
    // A block or source that isn't an object (a string, a number) has no type or dataset: json_each
    // answers it as its raw value, which isn't JSON text, so only an object's value is read.
    blockTypes: sql<unknown>`(SELECT json_group_object(b.key, CASE WHEN b.type = 'object' THEN json_extract(b.value, '$.type') END)
        FROM json_each(${d.definition}, '$.blocks') AS b WHERE json_type(${d.definition}, '$.blocks') = 'object')`,
    datasets: sql<unknown>`(SELECT json_group_array(DISTINCT dataset) FROM (
        SELECT CASE WHEN s.type = 'object' AND json_type(CASE WHEN s.type = 'object' THEN s.value END, '$.dataset') = 'text'
            THEN json_extract(CASE WHEN s.type = 'object' THEN s.value END, '$.dataset') END AS dataset
        FROM json_each(${d.definition}, '$.sources') AS s WHERE json_type(${d.definition}, '$.sources') = 'object'
    ) WHERE dataset IS NOT NULL)`,
};

/**
 * Dashboards on the connection's data layer (CB-110): reads on the open
 * unit of work's handle, each write a unit of its own (or joining the
 * open one).
 */
export class SqliteDashboards implements DashboardRepository {
    constructor(private data: SqliteData) {}

    private get db() {
        return this.data.uow.executor();
    }

    private write<T>(label: string, work: () => Promise<T>) {
        return this.data.uow.run(work, { label });
    }

    private stored({ metrics, ...dashboard }: { metrics: string; definition: unknown }) {
        const saved = JSON.parse(metrics) as SavedMetric[];
        return {
            ...dashboard,
            definition: withoutSchemaRef(dashboard.definition),
            ...(saved.length ? { metrics: saved } : {}),
        } as StoredDashboard;
    }

    async get(id: string) {
        const row = await this.db.select(columns).from(d).where(live(id)).get();
        return row && this.stored(row);
    }

    async all(ids: readonly string[]) {
        const which = and(isNull(d.deletedAt), inArray(d.id, [...ids]));
        return ids.length ? (await this.db.select(columns).from(d).where(which).all()).map(this.stored) : [];
    }

    /** The metrics the definition saved in this unit names, in place of those of the one before. */
    private async keepMetrics(dashboardId: string, metrics: readonly SavedMetric[] = []) {
        await this.db.delete(dashboardMetrics).where(eq(dashboardMetrics.dashboardId, dashboardId)).run();
        if (metrics.length) {
            await this.db
                .insert(dashboardMetrics)
                .values(metrics.map((metric) => ({ dashboardId, ...metric })))
                .run();
        }
    }

    async candidates(userId: string, spaceIds: readonly string[]) {
        const mine = or(
            and(isNull(d.spaceId), eq(d.ownerUserId, userId)),
            eq(d.createdFor, userId),
            ...(spaceIds.length ? [inArray(d.spaceId, [...spaceIds])] : []),
        );
        // Without the definition: a list needs the summary columns and the outline taken out of it.
        return (await this.db
            .select({ ...summaryColumns, outline: outlineColumns })
            .from(d)
            .where(and(isNull(d.deletedAt), mine))
            .orderBy(asc(d.title), asc(d.id))
            .all()) as StoredDashboardListing[];
    }

    async countAgentDrafts(userId: string) {
        const row = await this.db
            .select({ n: count() })
            .from(d)
            // One the person published and returned to draft is theirs, no longer an agent's.
            .where(and(isNull(d.deletedAt), eq(d.status, 'draft'), eq(d.createdFor, userId), isNull(d.publishedAt)))
            .get();
        return Number(row?.n ?? 0);
    }

    insert({ metrics, ...dashboard }: StoredDashboard, { agentDraftLimit }: { agentDraftLimit?: number } = {}) {
        return this.write('insert dashboard', async () => {
            if (
                agentDraftLimit !== undefined &&
                dashboard.createdFor !== null &&
                (await this.countAgentDrafts(dashboard.createdFor)) >= agentDraftLimit
            ) {
                return false;
            }
            await this.db.insert(d).values(dashboard).run();
            await this.keepMetrics(dashboard.id, metrics);
            await this.db
                .insert(dashboardVersions)
                .values({
                    dashboardId: dashboard.id,
                    version: dashboard.version,
                    title: dashboard.title,
                    definition: dashboard.definition,
                    savedBy: dashboard.updatedBy,
                    savedAt: dashboard.updatedAt,
                    savedVia: dashboard.updatedVia,
                })
                .run();
            return true;
        });
    }

    save(
        id: string,
        {
            metrics,
            ...change
        }: Pick<StoredDashboard, 'title' | 'definition' | 'metrics' | 'updatedBy' | 'updatedAt' | 'updatedVia'>,
        baseVersion: number,
        {
            draftOnly = false,
            unchanged = false,
            otherRows = [],
        }: { draftOnly?: boolean; unchanged?: boolean; otherRows?: readonly string[] } = {},
    ) {
        return this.write('save dashboard', async () => {
            const version = baseVersion + 1;
            const { changes } = await this.db
                .update(d)
                .set(unchanged ? { definition: change.definition } : { ...change, version })
                .where(
                    and(live(id), eq(d.version, baseVersion), ...(draftOnly ? [eq(d.status, 'draft' as const)] : [])),
                )
                .run();
            if (Number(changes) === 0) {
                return false;
            }
            if (unchanged) {
                return true;
            }
            await this.keepMetrics(id, metrics);
            if (otherRows.length) {
                // A block's name is letters, digits and `_`.
                const paths = otherRows.map((name) => sql`${`$."${name}"`}`);
                await this.db
                    .update(dashboardState)
                    .set({ open: sql`json_remove(${dashboardState.open}, ${sql.join(paths, sql`, `)})` })
                    .where(eq(dashboardState.dashboardId, id))
                    .run();
            }
            await this.db
                .insert(dashboardVersions)
                .values({
                    dashboardId: id,
                    version,
                    title: change.title,
                    definition: change.definition,
                    savedBy: change.updatedBy,
                    savedAt: change.updatedAt,
                    savedVia: change.updatedVia,
                })
                .run();
            return true;
        });
    }

    publish(id: string, by: string, at: number, baseVersion: number) {
        return this.happened('published', id, by, at, baseVersion);
    }

    move(id: string, move: DashboardMove, by: string, at: number, baseVersion: number, spaceId?: string) {
        return this.happened(move, id, by, at, baseVersion, spaceId);
    }

    /** A change of status or place, not of the definition: a version of its own, named by its event. */
    private happened(event: DashboardEvent, id: string, by: string, at: number, baseVersion: number, spaceId?: string) {
        const [change, from] = {
            published: [{ status: 'published', publishedAt: at }, eq(d.status, 'draft')],
            returned_to_draft: [{ status: 'draft' }, eq(d.status, 'published')],
            unshared: [{ spaceId: null }, isNotNull(d.spaceId)],
            shared: [{ spaceId: spaceId! }, isNull(d.spaceId)],
        }[event] as [Partial<typeof d.$inferInsert>, SQL];
        return this.write(`dashboard ${event}`, async () => {
            const version = baseVersion + 1;
            const { changes } = await this.db
                .update(d)
                .set({ ...change, definition: withoutRef, updatedAt: at, updatedBy: by, updatedVia: null, version })
                .where(and(live(id), from, eq(d.version, baseVersion)))
                .run();
            if (Number(changes) === 0) {
                return false;
            }
            const row = await this.db.select().from(d).where(eq(d.id, id)).get();
            await this.db
                .insert(dashboardVersions)
                .values({
                    dashboardId: id,
                    version,
                    title: row!.title,
                    definition: row!.definition,
                    savedBy: by,
                    savedAt: at,
                    savedVia: null,
                    savedEvent: event,
                })
                .run();
            return true;
        });
    }

    remove(id: string, by: string, at: number) {
        return this.write('delete dashboard', async () => {
            const { changes } = await this.db.update(d).set({ deletedAt: at, deletedBy: by }).where(live(id)).run();
            return Number(changes) > 0;
        });
    }

    async pinnedVersions() {
        const rows = await this.db
            .selectDistinct({ versionId: dashboardMetrics.versionId })
            .from(dashboardMetrics)
            .innerJoin(d, eq(d.id, dashboardMetrics.dashboardId))
            .where(and(eq(d.status, 'published'), isNull(d.deletedAt)))
            .all();
        return rows.map(({ versionId }) => versionId);
    }

    async savedOver(versionId: string) {
        return this.db
            .selectDistinct(summaryColumns)
            .from(d)
            .innerJoin(dashboardMetrics, eq(d.id, dashboardMetrics.dashboardId))
            .where(and(eq(dashboardMetrics.versionId, versionId), isNull(d.deletedAt)))
            .all();
    }

    async versions(id: string) {
        const rows = await this.db
            .select({
                version: dashboardVersions.version,
                title: dashboardVersions.title,
                savedAt: dashboardVersions.savedAt,
                savedBy: dashboardVersions.savedBy,
                savedVia: dashboardVersions.savedVia,
                savedEvent: dashboardVersions.savedEvent,
            })
            .from(dashboardVersions)
            .where(eq(dashboardVersions.dashboardId, id))
            .orderBy(desc(dashboardVersions.version))
            .all();
        return rows.map(({ savedVia, savedEvent, ...row }) => {
            const via = viaOf(savedVia);
            const event = DASHBOARD_EVENTS.find((known) => known === savedEvent);
            return {
                ...row,
                ...(via ? { via } : {}),
                ...(event ? { event } : {}),
            };
        });
    }

    async metricVersions(id: string, metric: string, until: number) {
        // A metric's name has no quotes (`metricName`).
        const path = `$.metrics."${metric}".version`;
        return this.db
            .select({
                savedAt: dashboardVersions.savedAt,
                uses: sql<number | null>`json_extract(${dashboardVersions.definition}, ${path})`,
            })
            .from(dashboardVersions)
            .where(and(eq(dashboardVersions.dashboardId, id), lte(dashboardVersions.version, until)))
            .orderBy(desc(dashboardVersions.version))
            .all();
    }

    async state(id: string, userId: string) {
        const row = await this.db
            .select()
            .from(dashboardState)
            .where(and(eq(dashboardState.dashboardId, id), eq(dashboardState.userId, userId)))
            .get();
        return row ? { params: row.parameters, open: row.open, updatedAt: row.updatedAt } : undefined;
    }

    updateState(
        id: string,
        userId: string,
        merge: (before: DashboardState | undefined, version: number | undefined) => DashboardState,
        at: number,
    ) {
        // Read, merge and write in one unit: the lock orders a person's concurrent saves.
        return this.write('save dashboard state', async () => {
            const before = await this.state(id, userId);
            const now = await this.db.select({ version: d.version }).from(d).where(live(id)).get();
            const state = merge(before && { params: before.params, open: before.open }, now?.version);
            await this.db
                .insert(dashboardState)
                .values({ dashboardId: id, userId, parameters: state.params, open: state.open, updatedAt: at })
                .onConflictDoUpdate({
                    target: [dashboardState.dashboardId, dashboardState.userId],
                    set: { parameters: state.params, open: state.open, updatedAt: at },
                })
                .run();
            return state;
        });
    }

    async keptFrom(id: string, userId: string) {
        const row = await this.db
            .select({ keptFrom: dashboardState.keptFrom })
            .from(dashboardState)
            .where(and(eq(dashboardState.dashboardId, id), eq(dashboardState.userId, userId)))
            .get();
        return row?.keptFrom ?? {};
    }

    together<T>(work: () => Promise<T>) {
        return this.write('check and save a dashboard', work);
    }

    forgetKept(metric: string) {
        return this.write('forget a removed metric', async () => {
            const path = `$."${metric}"`;
            await this.db
                .update(dashboardState)
                .set({ keptFrom: sql`json_remove(${dashboardState.keptFrom}, ${path})` })
                .where(sql`json_extract(${dashboardState.keptFrom}, ${path}) IS NOT NULL`)
                .run();
        });
    }

    keepLabels(lost: readonly LostMetric[]) {
        return this.write('keep what lost metrics were called', async () => {
            for (const { versionId, label } of lost) {
                await this.db
                    .update(dashboardMetrics)
                    .set({ lostLabel: label })
                    .where(eq(dashboardMetrics.versionId, versionId))
                    .run();
            }
        });
    }

    keepFrom(id: string, userId: string, versions: Readonly<Record<string, number | null>>, at: number) {
        return this.write('keep a dashboard’s metric versions', async () => {
            const before = await this.keptFrom(id, userId);
            // A late request for an older one takes nothing back.
            const later = Object.entries(versions).flatMap(([metric, version]) =>
                version === null ? [] : [[metric, Math.max(version, before[metric] ?? 0)] as const],
            );
            const others = Object.entries(before).filter(([metric]) => versions[metric] === undefined);
            const keptFrom = Object.fromEntries([...others, ...later]);
            await this.db
                .insert(dashboardState)
                .values({ dashboardId: id, userId, parameters: {}, open: {}, updatedAt: at, keptFrom })
                .onConflictDoUpdate({
                    target: [dashboardState.dashboardId, dashboardState.userId],
                    set: { keptFrom },
                })
                .run();
        });
    }
}
