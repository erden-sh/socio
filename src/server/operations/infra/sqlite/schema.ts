import { sqliteTable, primaryKey } from 'drizzle-orm/sqlite-core';

import { enumText, flag, id, int, json, ms, str } from '@socio/data/columns.sqlite';
import { ACCESS_SUBJECT_KINDS } from '@socio/shared/operations/operations-access';
import {
    DATA_QUERY_ASKERS,
    DATA_QUERY_ENGINES,
    DATA_QUERY_OUTCOMES,
    DATA_QUERY_SURFACES,
    DATA_SOURCE_KINDS,
} from '@socio/shared/operations/operations-data-sources';

/**
 * Operations' tables (CB-110), as `operations/migrations.ts` makes them:
 * the typed mirror the repositories query. The migrations stay the source
 * of truth; tests/operations-access.test.ts holds these to them.
 */

export const accessLog = sqliteTable('access_log', {
    id: id().primaryKey(),
    at: ms().notNull(),
    viewerId: str().notNull(),
    surface: str().notNull(),
    subjectKind: enumText(ACCESS_SUBJECT_KINDS).notNull(),
    subjectId: str(),
    content: flag().notNull(),
    filters: json<Record<string, string>>().notNull(),
    requestId: str().notNull(),
});

/** Every table Operations owns in SQLite, for the drift test. */
export const opsSamples = sqliteTable(
    'ops_samples',
    {
        scopeId: str().notNull(),
        at: ms().notNull(),
        data: json<Record<string, number | null>>().notNull(),
    },
    (table) => [primaryKey({ columns: [table.scopeId, table.at] })],
);
export const opsSamplesHourly = sqliteTable(
    'ops_samples_hourly',
    {
        scopeId: str().notNull(),
        at: ms().notNull(),
        samples: int().notNull(),
        data: json<Record<string, number | null>>().notNull(),
        observedAt: json<Record<string, number | null>>().notNull(),
    },
    (table) => [primaryKey({ columns: [table.scopeId, table.at] })],
);
/**
 * Dataset queries' timings (CB-452): one row per query that ran, or per
 * minute's answers from the cache (`runs`). Never values, rows or who asked.
 */
export const dataQueryRuns = sqliteTable('data_query_runs', {
    /** The order rows were written in: what the ETL reads by. */
    seq: int().primaryKey({ autoIncrement: true }),
    startedAt: ms().notNull(),
    sourceKind: enumText(DATA_SOURCE_KINDS).notNull(),
    sourceRef: str().notNull(),
    surface: enumText(DATA_QUERY_SURFACES).notNull(),
    asker: enumText(DATA_QUERY_ASKERS).notNull(),
    engine: enumText(DATA_QUERY_ENGINES).notNull(),
    readMs: int().notNull(),
    totalMs: int().notNull(),
    rows: int().notNull(),
    bytes: int(),
    outcome: enumText(DATA_QUERY_OUTCOMES).notNull(),
    errorCode: str(),
    cached: flag().notNull(),
    truncated: flag().notNull(),
    runs: int().notNull().default(1),
});

export const operationsTables = [accessLog, opsSamples, opsSamplesHourly, dataQueryRuns] as const;
