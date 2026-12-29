import { primaryKey, sqliteTable } from 'drizzle-orm/sqlite-core';

import { int, json, ms, str } from '@socio/data/columns.sqlite';
import type { MetricUnit } from '@socio/shared/metrics/units';

import type { MetricParts } from '../../domain/repositories.js';

/**
 * Metrics' tables on the data layer (CB-110), as `../../migrations.ts` makes
 * them: the typed mirror the repository queries. tests/metrics-store.test.ts
 * holds these to the migrations.
 */
export const metrics = sqliteTable('metrics', {
    name: str().primaryKey(),
    ownerUserId: str().notNull(),
    createdFor: str(),
    revision: int().notNull(),
    createdAt: ms().notNull(),
    updatedAt: ms().notNull(),
    archivedAt: ms(),
    archivedBy: str(),
});

export const metricVersions = sqliteTable(
    'metric_versions',
    {
        metric: str().notNull(),
        version: int().notNull(),
        publishedAt: ms(),
        publishedBy: str(),
        publishedRevision: int(),
        id: str(),
    },
    (table) => [primaryKey({ columns: [table.metric, table.version] })],
);

export const metricRevisions = sqliteTable(
    'metric_revisions',
    {
        metric: str().notNull(),
        revision: int().notNull(),
        version: int().notNull(),
        definition: json<unknown>().notNull(),
        formula: str().notNull(),
        unit: json<MetricUnit>().notNull(),
        savedBy: str().notNull(),
        savedAt: ms().notNull(),
        savedVia: str(),
        parts: json<MetricParts>(),
    },
    (table) => [primaryKey({ columns: [table.metric, table.revision] })],
);

export const metricFreedNames = sqliteTable(
    'metric_freed_names',
    {
        name: str().notNull(),
        ownerUserId: str().notNull(),
        revision: int().notNull(),
    },
    (table) => [primaryKey({ columns: [table.name, table.ownerUserId] })],
);

export const metricTables = [metrics, metricVersions, metricRevisions, metricFreedNames] as const;
