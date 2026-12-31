import type { SchemaSet } from '@socio/data/migrate';
import { MODULE_IDS } from '@socio/shared/modules';

/**
 * Dashboards (CB-452, build step 12): definitions in the app database,
 * beside grants, never in a dataset (decision 1).
 *
 * - `dashboards`: one row per dashboard, personal (`spaceId` NULL) or in a
 *   Space, a `draft` seen only by the person it is for (`createdFor`, or
 *   its owner) until they publish it, its definition at `version`, and a
 *   soft delete.
 * - `dashboard_versions`: every saved version's definition, for the history.
 * - `dashboard_state`: each person's remembered parameters and open table
 *   rows, restored on any device, and the newer versions of its metrics they
 *   chose not to move to.
 * - `dashboard_metrics`: which version of each metric the current definition
 *   names it was saved over. The definition says what it uses: a row it
 *   doesn't bear out means nothing (an older release saves without them).
 *   Once the version is gone, what it was called.
 */
export const dashboardsSchema: SchemaSet = {
    id: MODULE_IDS.dashboards,
    migrations: [
        {
            version: 1,
            name: 'dashboards, their versions and each person’s state',
            up: `CREATE TABLE dashboards(
        id TEXT PRIMARY KEY CHECK(length(id) > 0),
        ownerUserId TEXT NOT NULL,
        spaceId TEXT,
        createdFor TEXT,
        title TEXT NOT NULL,
        definition TEXT NOT NULL,
        version INTEGER NOT NULL CHECK(version > 0),
        status TEXT NOT NULL CHECK(status IN ('draft','published')),
        createdAt INTEGER NOT NULL,
        updatedAt INTEGER NOT NULL,
        updatedBy TEXT NOT NULL,
        publishedAt INTEGER,
        deletedAt INTEGER,
        deletedBy TEXT
      );
      CREATE INDEX dashboards_space ON dashboards(spaceId) WHERE deletedAt IS NULL;
      CREATE INDEX dashboards_owner ON dashboards(ownerUserId) WHERE deletedAt IS NULL;
      CREATE TABLE dashboard_versions(
        dashboardId TEXT NOT NULL,
        version INTEGER NOT NULL CHECK(version > 0),
        title TEXT NOT NULL,
        definition TEXT NOT NULL,
        savedBy TEXT NOT NULL,
        savedAt INTEGER NOT NULL,
        PRIMARY KEY(dashboardId, version)
      );
      CREATE TABLE dashboard_state(
        dashboardId TEXT NOT NULL,
        userId TEXT NOT NULL,
        parameters TEXT NOT NULL,
        open TEXT NOT NULL,
        updatedAt INTEGER NOT NULL,
        PRIMARY KEY(dashboardId, userId)
      );`,
        },
        {
            version: 2,
            name: 'the agent or socio a dashboard save came through',
            // Step 14: `agent:<grantId>` or `socio:<dotId>`; NULL for a person's own save.
            up: `ALTER TABLE dashboards ADD COLUMN updatedVia TEXT;
      ALTER TABLE dashboard_versions ADD COLUMN savedVia TEXT;`,
        },
        {
            version: 3,
            name: 'publishing a draft is a history entry',
            // `published` for the version a person's publish made; NULL for a save.
            up: `ALTER TABLE dashboard_versions ADD COLUMN savedEvent TEXT;`,
        },
        {
            version: 4,
            name: 'the metric versions a dashboard was saved over',
            up: `CREATE TABLE dashboard_metrics(
        dashboardId TEXT NOT NULL,
        metric TEXT NOT NULL,
        version INTEGER NOT NULL CHECK(version > 0),
        versionId TEXT NOT NULL,
        PRIMARY KEY(dashboardId, metric)
      );`,
        },
        {
            version: 5,
            name: 'the newer metric versions a person isn’t told of again',
            // By metric, the newest one they chose not to move to; NULL for none. An older release never reads or writes it.
            up: `ALTER TABLE dashboard_state ADD COLUMN keptFrom TEXT;`,
        },
        {
            version: 6,
            name: 'what a dashboard’s metric was called when it went',
            // NULL while it is there. An older release never reads or writes it: it shows the metric's name, as before.
            up: `ALTER TABLE dashboard_metrics ADD COLUMN lostLabel TEXT;`,
        },
    ],
};
