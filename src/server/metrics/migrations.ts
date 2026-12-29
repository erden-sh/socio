import type { SchemaSet } from '@socio/data/migrate';
import { MODULE_IDS } from '@socio/shared/modules';

/**
 * Metrics: what a number means, once per workspace, in the app database.
 *
 * - `metrics`: one row per metric. Its name is its key (two names that differ
 *   only in case are one, as they are for a query's columns) and never
 *   changes. `revision` counts every change of it: a save names the one it
 *   started from.
 * - `metric_versions`: a version is one meaning; `publishedAt` is when it
 *   stopped changing, `publishedRevision` the save that went live then.
 * - `metric_revisions`: every save, never updated. Only a draft its owner
 *   discards is deleted, and a metric nobody published when its owner is purged. A version reads
 *   as its newest one, so a wording edit to a published version is one more
 *   row here and the words it replaced stay. `unit` is what its figures were
 *   in when it was saved: a column's settings can change under it.
 * - `metric_freed_names`: the last revision of a metric its owner discarded
 *   whole. Their next one of that name goes on from it, so a request meant for
 *   the old one can't change the new. Nobody else's does: that would tell them
 *   the name was used before.
 */
export const metricsSchema: SchemaSet = {
    id: MODULE_IDS.metrics,
    migrations: [
        {
            version: 1,
            name: 'metrics, their versions and every save',
            up: `CREATE TABLE metrics(
        name TEXT NOT NULL PRIMARY KEY COLLATE NOCASE CHECK(length(name) > 0),
        ownerUserId TEXT NOT NULL,
        createdFor TEXT,
        revision INTEGER NOT NULL CHECK(revision > 0),
        createdAt INTEGER NOT NULL,
        updatedAt INTEGER NOT NULL,
        archivedAt INTEGER,
        archivedBy TEXT
      );
      CREATE TABLE metric_versions(
        metric TEXT NOT NULL COLLATE NOCASE,
        version INTEGER NOT NULL CHECK(version > 0),
        publishedAt INTEGER,
        publishedBy TEXT,
        publishedRevision INTEGER,
        PRIMARY KEY(metric, version)
      );
      CREATE TABLE metric_revisions(
        metric TEXT NOT NULL COLLATE NOCASE,
        revision INTEGER NOT NULL CHECK(revision > 0),
        version INTEGER NOT NULL CHECK(version > 0),
        definition TEXT NOT NULL,
        formula TEXT NOT NULL,
        unit TEXT NOT NULL,
        savedBy TEXT NOT NULL,
        savedAt INTEGER NOT NULL,
        savedVia TEXT,
        PRIMARY KEY(metric, revision)
      );
      CREATE INDEX metric_revisions_version ON metric_revisions(metric, version, revision);
      CREATE INDEX metric_revisions_formula ON metric_revisions(formula);`,
        },
        {
            version: 2,
            name: 'names of discarded metrics, and where their revisions ended',
            up: `CREATE TABLE metric_freed_names(
        name TEXT NOT NULL COLLATE NOCASE,
        ownerUserId TEXT NOT NULL,
        revision INTEGER NOT NULL CHECK(revision > 0),
        PRIMARY KEY(name, ownerUserId)
      );`,
        },
    ],
};
