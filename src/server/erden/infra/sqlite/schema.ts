import { primaryKey, sqliteTable } from 'drizzle-orm/sqlite-core';

import { int, ms, str } from '@socio/data/columns.sqlite';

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
    { project: str().notNull(), revision: int().notNull(), savedBy: str().notNull(), savedAt: ms().notNull() },
    (table) => [primaryKey({ columns: [table.project, table.revision] })],
);

export const erdenProjectFiles = sqliteTable(
    'erden_project_files',
    { project: str().notNull(), path: str().notNull(), revision: int().notNull(), text: str() },
    (table) => [primaryKey({ columns: [table.project, table.path, table.revision] })],
);

export const erdenTables = [erdenProjects, erdenProjectSaves, erdenProjectFiles] as const;
