import { primaryKey, sqliteTable } from 'drizzle-orm/sqlite-core';

import { int, ms, str } from '@socio/data/columns.sqlite';
import type { ErdenLastCheck, ErdenProjectSave } from '@socio/shared/erden/api';

/** The projects' tables, as `../../migrations.ts` makes them; tests/erden-store.test.ts holds these to it. */
export const erdenProjects = sqliteTable('erden_projects', {
    id: str().primaryKey(),
    name: str().notNull(),
    namespace: str().notNull(),
    revision: int().notNull(),
    createdBy: str().notNull(),
    createdAt: ms().notNull(),
    updatedAt: ms().notNull(),
    archivedAt: ms(),
    archivedBy: str(),
});

export const erdenProjectSaves = sqliteTable(
    'erden_project_saves',
    {
        project: str().notNull(),
        revision: int().notNull(),
        savedBy: str().notNull(),
        savedAt: ms().notNull(),
        did: str().$type<NonNullable<ErdenProjectSave['did']>>(),
    },
    (table) => [primaryKey({ columns: [table.project, table.revision] })],
);

export const erdenProjectFiles = sqliteTable(
    'erden_project_files',
    { project: str().notNull(), path: str().notNull(), revision: int().notNull(), text: str() },
    (table) => [primaryKey({ columns: [table.project, table.path, table.revision] })],
);

/** `problems` and `notes` are JSON lists of what the check route answers. */
export const erdenProjectChecks = sqliteTable('erden_project_checks', {
    project: str().primaryKey(),
    revision: int().notNull(),
    status: str().$type<ErdenLastCheck['status']>().notNull(),
    checkedAt: ms().notNull(),
    problems: str().notNull(),
    notes: str().notNull(),
});

export const erdenTables = [erdenProjects, erdenProjectSaves, erdenProjectFiles, erdenProjectChecks] as const;
