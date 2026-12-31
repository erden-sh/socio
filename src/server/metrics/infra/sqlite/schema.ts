import { primaryKey, sqliteTable } from 'drizzle-orm/sqlite-core';

import { int, json, ms, str } from '@socio/data/columns.sqlite';
import type { Figure } from '@socio/shared/metrics/figure';
import type { MetricSampleState, SampleGroup } from '@socio/shared/metrics/samples';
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
    unseenTo: int(),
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

export const metricSamples = sqliteTable(
    'metric_samples',
    {
        versionId: str().notNull(),
        day: str().notNull(),
        split: str().notNull(),
        datasetId: str().notNull(),
        takenAt: ms().notNull(),
        timeZone: str().notNull(),
        state: str().$type<MetricSampleState>().notNull(),
        figure: json<Figure>(),
        groups: json<SampleGroup[]>(),
    },
    (table) => [primaryKey({ columns: [table.versionId, table.day, table.split] })],
);

export const metricLostAccess = sqliteTable(
    'metric_lost_access',
    { versionId: str().notNull(), ownerUserId: str().notNull(), day: str().notNull() },
    (table) => [primaryKey({ columns: [table.versionId, table.ownerUserId] })],
);

export const metricKeptParts = sqliteTable(
    'metric_kept_parts',
    { metric: str().notNull(), ownerUserId: str().notNull(), part: str().notNull(), version: int().notNull() },
    (table) => [primaryKey({ columns: [table.metric, table.ownerUserId, table.part] })],
);

export const metricLostVersions = sqliteTable('metric_lost_versions', { id: str().primaryKey(), datasetId: str() });

export const metricTables = [
    metrics,
    metricVersions,
    metricRevisions,
    metricFreedNames,
    metricSamples,
    metricLostAccess,
    metricLostVersions,
    metricKeptParts,
] as const;
