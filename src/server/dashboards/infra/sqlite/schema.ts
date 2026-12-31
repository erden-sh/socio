import { primaryKey, sqliteTable } from 'drizzle-orm/sqlite-core';

import { enumText, id, int, json, ms, str } from '@socio/data/columns.sqlite';
import type { DashboardState } from '@socio/shared/dashboards/api';

/**
 * Dashboards' tables on the data layer (CB-110), as `../../migrations.ts`
 * makes them: the typed mirror the repository queries. The migrations stay
 * the source of truth; tests/dashboards-routes.test.ts holds these to them.
 */
export const dashboards = sqliteTable('dashboards', {
    id: id().primaryKey(),
    ownerUserId: str().notNull(),
    spaceId: str(),
    createdFor: str(),
    title: str().notNull(),
    definition: json<unknown>().notNull(),
    version: int().notNull(),
    status: enumText(['draft', 'published']).notNull(),
    createdAt: ms().notNull(),
    updatedAt: ms().notNull(),
    updatedBy: str().notNull(),
    updatedVia: str(),
    publishedAt: ms(),
    deletedAt: ms(),
    deletedBy: str(),
});

export const dashboardVersions = sqliteTable(
    'dashboard_versions',
    {
        dashboardId: id().notNull(),
        version: int().notNull(),
        title: str().notNull(),
        definition: json<unknown>().notNull(),
        savedBy: str().notNull(),
        savedAt: ms().notNull(),
        savedVia: str(),
        savedEvent: str(),
    },
    (table) => [primaryKey({ columns: [table.dashboardId, table.version] })],
);

export const dashboardState = sqliteTable(
    'dashboard_state',
    {
        dashboardId: id().notNull(),
        userId: str().notNull(),
        parameters: json<DashboardState['params']>().notNull(),
        open: json<DashboardState['open']>().notNull(),
        updatedAt: ms().notNull(),
        keptFrom: json<Record<string, number>>(),
    },
    (table) => [primaryKey({ columns: [table.dashboardId, table.userId] })],
);

export const dashboardMetrics = sqliteTable(
    'dashboard_metrics',
    {
        dashboardId: id().notNull(),
        metric: str().notNull(),
        version: int().notNull(),
        versionId: str().notNull(),
        lostLabel: str(),
    },
    (table) => [primaryKey({ columns: [table.dashboardId, table.metric] })],
);

export const dashboardTables = [dashboards, dashboardVersions, dashboardState, dashboardMetrics] as const;
