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
 *   stopped changing, `publishedRevision` the save that went live then. `id` is
 *   its own and never used again, while a discarded draft's name and number are.
 * - `metric_revisions`: every save, never updated. Only a draft its owner
 *   discards is deleted, and a metric nobody published when its owner is purged. A version reads
 *   as its newest one, so a wording edit to a published version is one more
 *   row here and the words it replaced stay. `unit` is what its figures were
 *   in when it was saved: a column's settings can change under it. `parts` has
 *   the ids of the versions a ratio was saved over: another one that took the
 *   name and number of its part since isn't its part.
 * - `metric_freed_names`: the last revision of a metric its owner discarded
 *   whole. Their next one of that name goes on from it, so a request meant for
 *   the old one can't change the new. Nobody else's does: that would tell them
 *   the name was used before.
 * - `metric_lost_versions`: the ids that name no version any more: of a metric removed for good, as its
 *   data was deleted (no `datasetId`), and of a draft that was discarded or changed hands, with the dataset it
 *   read. A ratio over one is told apart by them: whether its part's data is gone too.
 * - `metric_samples`: what a level was on a day, by its version's `id`, whole
 *   (`split` empty) or by one field; or why that day has no value (`state`).
 *   A value never changes. Its days count in `timeZone`, the workspace's then.
 *   Kept for good, and gone with its dataset (`datasetId`) when that is purged.
 *   It is in the app database's backup: after a restore, the days since that
 *   backup have no samples, and none are made up for them.
 * - `metric_lost_access`: who was told that a version of a metric of theirs isn't
 *   recorded any more, as they can't read its data, and of which `day`. A value of a
 *   later day means they could again: losing it after that is told again.
 * - `metric_kept_parts`: the newer version of a ratio's `part` that the ratio's
 *   owner was told of and doesn't take now. Whoever owns it next is told anew.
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
        {
            version: 3,
            name: 'an id for each version, and the ones a ratio was saved over',
            up: `ALTER TABLE metric_versions ADD COLUMN id TEXT;
      UPDATE metric_versions SET id = lower(hex(randomblob(16)));
      -- A draft that changes owner may come to mean something else: what was saved over it meant the one before.
      CREATE TRIGGER metric_versions_new_owner AFTER UPDATE OF ownerUserId ON metrics
      WHEN NEW.ownerUserId <> OLD.ownerUserId
      BEGIN
        UPDATE metric_versions SET id = lower(hex(randomblob(16))) WHERE metric = NEW.name AND publishedAt IS NULL;
      END;
      -- The release before this one writes neither ids nor parts, while both run.
      CREATE TRIGGER metric_versions_make_id AFTER INSERT ON metric_versions WHEN NEW.id IS NULL
      BEGIN
        UPDATE metric_versions SET id = lower(hex(randomblob(16))) WHERE rowid = NEW.rowid;
      END;
      ALTER TABLE metric_revisions ADD COLUMN parts TEXT;
      UPDATE metric_revisions SET parts = json_object('numerator', (SELECT part.id FROM metric_versions AS part
          WHERE part.metric = json_extract(definition, '$.numerator.metric') COLLATE BINARY
            AND part.version = json_extract(definition, '$.numerator.version')
            AND (SELECT min(first.savedAt) FROM metric_revisions AS first
              WHERE first.metric = part.metric AND first.version = part.version) <= metric_revisions.savedAt),
        'denominator', (SELECT part.id FROM metric_versions AS part
          WHERE part.metric = json_extract(definition, '$.denominator.metric') COLLATE BINARY
            AND part.version = json_extract(definition, '$.denominator.version')
            AND (SELECT min(first.savedAt) FROM metric_revisions AS first
              WHERE first.metric = part.metric AND first.version = part.version) <= metric_revisions.savedAt))
      WHERE json_extract(definition, '$.kind') = 'ratio';
      -- A part it leaves as it was stays the version it was, there or not.
      CREATE TRIGGER metric_revisions_keep_parts AFTER INSERT ON metric_revisions
      WHEN NEW.parts IS NULL AND json_extract(NEW.definition, '$.kind') = 'ratio'
      BEGIN
        UPDATE metric_revisions SET parts = json_object('numerator', (SELECT CASE
            WHEN json_extract(before.definition, '$.numerator.metric') = json_extract(NEW.definition, '$.numerator.metric')
              AND json_extract(before.definition, '$.numerator.version') = json_extract(NEW.definition, '$.numerator.version')
            THEN json_extract(before.parts, '$.numerator')
            ELSE (SELECT part.id FROM metric_versions AS part
              WHERE part.metric = json_extract(NEW.definition, '$.numerator.metric') COLLATE BINARY
                AND part.version = json_extract(NEW.definition, '$.numerator.version')) END
          FROM (SELECT 1) LEFT JOIN metric_revisions AS before ON before.metric = NEW.metric AND before.version = NEW.version
            AND before.revision = (SELECT max(older.revision) FROM metric_revisions AS older
              WHERE older.metric = NEW.metric AND older.version = NEW.version AND older.revision < NEW.revision)),
          'denominator', (SELECT CASE
            WHEN json_extract(before.definition, '$.denominator.metric') = json_extract(NEW.definition, '$.denominator.metric')
              AND json_extract(before.definition, '$.denominator.version') = json_extract(NEW.definition, '$.denominator.version')
            THEN json_extract(before.parts, '$.denominator')
            ELSE (SELECT part.id FROM metric_versions AS part
              WHERE part.metric = json_extract(NEW.definition, '$.denominator.metric') COLLATE BINARY
                AND part.version = json_extract(NEW.definition, '$.denominator.version')) END
          FROM (SELECT 1) LEFT JOIN metric_revisions AS before ON before.metric = NEW.metric AND before.version = NEW.version
            AND before.revision = (SELECT max(older.revision) FROM metric_revisions AS older
              WHERE older.metric = NEW.metric AND older.version = NEW.version AND older.revision < NEW.revision)))
        WHERE metric = NEW.metric AND revision = NEW.revision;
      END;`,
        },
        {
            version: 4,
            name: 'what a level was, day by day',
            up: `CREATE TABLE metric_samples(
        versionId TEXT NOT NULL CHECK(length(versionId) > 0),
        day TEXT NOT NULL CHECK(day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
        split TEXT NOT NULL,
        datasetId TEXT NOT NULL,
        takenAt INTEGER NOT NULL,
        timeZone TEXT NOT NULL,
        state TEXT NOT NULL,
        figure TEXT,
        groups TEXT,
        PRIMARY KEY(versionId, day, split),
        CHECK((figure IS NOT NULL) + (groups IS NOT NULL) = (state = 'taken'))
      );
      CREATE INDEX metric_samples_day ON metric_samples(day);`,
        },
        {
            // Who was told that a metric of theirs isn't recorded any more, as they
            // can't read its data: once, until it is recorded again. Expand only.
            version: 5,
            name: 'who was told of a metric they lost',
            up: `CREATE TABLE metric_lost_access(
        versionId TEXT NOT NULL,
        ownerUserId TEXT NOT NULL,
        day TEXT NOT NULL,
        PRIMARY KEY(versionId, ownerUserId)
      );`,
        },
        {
            // Which newer versions of a ratio's parts its owner stays without. Expand only.
            version: 6,
            name: 'newer parts a ratio’s owner doesn’t take',
            up: `CREATE TABLE metric_kept_parts(
        metric TEXT NOT NULL COLLATE NOCASE,
        ownerUserId TEXT NOT NULL,
        part TEXT NOT NULL COLLATE NOCASE,
        version INTEGER NOT NULL CHECK(version > 0),
        PRIMARY KEY(metric, ownerUserId, part)
      );`,
        },
        {
            // A metric removed for good once its dataset was deleted, and one taken over then: which
            // versions a ratio lost that way, and the saves its new owner never sees. Expand only.
            version: 7,
            name: 'metrics whose dataset was deleted',
            up: `CREATE TABLE metric_lost_versions(id TEXT PRIMARY KEY NOT NULL, datasetId TEXT);
      ALTER TABLE metrics ADD COLUMN unseenTo INTEGER;
      -- Before metric_versions_new_owner gives its draft another id.
      CREATE TRIGGER metric_versions_old_ids BEFORE UPDATE OF ownerUserId ON metrics
      WHEN NEW.ownerUserId <> OLD.ownerUserId
      BEGIN
        INSERT OR IGNORE INTO metric_lost_versions(id, datasetId)
          SELECT v.id, json_extract(r.definition, '$.source.dataset') FROM metric_versions AS v
          JOIN metric_revisions AS r ON r.metric = v.metric AND r.revision = (SELECT max(last.revision)
            FROM metric_revisions AS last WHERE last.metric = v.metric AND last.version = v.version)
          WHERE v.metric = OLD.name AND v.publishedAt IS NULL AND v.id IS NOT NULL
            AND json_extract(r.definition, '$.source.dataset') IS NOT NULL;
      END;`,
        },
    ],
};
