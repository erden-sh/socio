import type { SchemaSet } from '@socio/data/migrate';
import { MODULE_IDS } from '@socio/shared/modules';

/**
 * Erden projects, in the app database, so its backups hold them. The
 * workspace's metrics aren't here: their project is written afresh from the
 * metrics tables (`project.ts`).
 *
 * - `erden_projects`: one row per project. `revision` counts every change.
 * - `erden_project_saves`: who made each revision, and when.
 * - `erden_project_files`: a file as one save left it, `text` null when that
 *   save took it out. A project at a revision has each file's newest row up to
 *   it, so a save stores only what it changed, and nothing is overwritten.
 */
export const erdenSchema: SchemaSet = {
    id: MODULE_IDS.erden,
    migrations: [
        {
            version: 1,
            name: 'Erden projects, their files and every save',
            up: `CREATE TABLE erden_projects(
        id TEXT NOT NULL PRIMARY KEY,
        name TEXT NOT NULL,
        namespace TEXT NOT NULL,
        revision INTEGER NOT NULL CHECK(revision > 0),
        createdBy TEXT NOT NULL,
        createdAt INTEGER NOT NULL,
        updatedAt INTEGER NOT NULL,
        archivedAt INTEGER,
        archivedBy TEXT
      );
      CREATE TABLE erden_project_saves(
        project TEXT NOT NULL,
        revision INTEGER NOT NULL CHECK(revision > 0),
        savedBy TEXT NOT NULL,
        savedAt INTEGER NOT NULL,
        PRIMARY KEY(project, revision)
      );
      CREATE TABLE erden_project_files(
        project TEXT NOT NULL,
        path TEXT NOT NULL,
        revision INTEGER NOT NULL CHECK(revision > 0),
        text TEXT,
        PRIMARY KEY(project, path, revision)
      );`,
        },
    ],
};
