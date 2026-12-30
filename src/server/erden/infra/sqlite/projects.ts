import { and, asc, desc, eq, gte, sql } from 'drizzle-orm';

import type { SqliteData } from '@socio/data/open';

import type { ErdenProjectChange, ErdenProjectRepository, StoredErdenProject } from '../../domain/repositories.js';

import { erdenProjectFiles as f, erdenProjects as p, erdenProjectSaves as s } from './schema.js';

/** Projects on the connection's data layer: each write a unit of its own, or joining the open one. */
export class SqliteErdenProjects implements ErdenProjectRepository {
    constructor(private data: SqliteData) {}

    private get db() {
        return this.data.uow.executor();
    }

    together<T>(work: () => Promise<T>) {
        return this.data.uow.run(work, { label: 'save Erden project' });
    }

    async all() {
        return this.db.select().from(p).orderBy(asc(p.createdAt), asc(p.id)).all();
    }

    async get(id: string) {
        return this.db.select().from(p).where(eq(p.id, id)).get();
    }

    async files(id: string, revision: number) {
        const rows = await this.db
            .select({ path: f.path, text: f.text })
            .from(f)
            .where(
                and(
                    eq(f.project, id),
                    sql`${f.revision} = (SELECT max(newer.revision) FROM erden_project_files AS newer
                        WHERE newer.project = ${f.project} AND newer.path = ${f.path} AND newer.revision <= ${revision})`,
                ),
            )
            .orderBy(asc(f.path))
            .all();
        return Object.fromEntries(rows.flatMap(({ path, text }) => (text === null ? [] : [[path, text]])));
    }

    async saves(id: string, limit: number) {
        const saves = await this.db
            .select({ revision: s.revision, savedBy: s.savedBy, savedAt: s.savedAt })
            .from(s)
            .where(eq(s.project, id))
            .orderBy(desc(s.revision))
            .limit(limit)
            .all();
        // The list has no gaps: every change is one revision on.
        const changed = await this.db
            .select({ revision: f.revision, path: f.path })
            .from(f)
            .where(and(eq(f.project, id), gte(f.revision, saves.at(-1)?.revision ?? 1)))
            .orderBy(asc(f.path))
            .all();
        const files = new Map(saves.map(({ revision }): [number, string[]] => [revision, []]));
        for (const { revision, path } of changed) {
            files.get(revision)?.push(path);
        }
        return saves.map((save) => ({ ...save, files: files.get(save.revision)! }));
    }

    insert(
        {
            files,
            ...project
        }: Pick<StoredErdenProject, 'id' | 'name' | 'namespace'> & { files: Record<string, string> },
        by: string,
        at: number,
    ) {
        return this.together(async () => {
            await this.db
                .insert(p)
                .values({ ...project, revision: 1, createdBy: by, createdAt: at, updatedAt: at })
                .run();
            await this.saved(project.id, 1, files, by, at);
        });
    }

    change(id: string, baseRevision: number, change: ErdenProjectChange, by: string, at: number) {
        return this.together(async () => {
            const { files = {}, archivedAt, ...rest } = change;
            const revision = baseRevision + 1;
            const { changes } = await this.db
                .update(p)
                .set({
                    ...rest,
                    ...(archivedAt === undefined ? {} : { archivedAt, archivedBy: archivedAt === null ? null : by }),
                    revision,
                    updatedAt: at,
                })
                .where(and(eq(p.id, id), eq(p.revision, baseRevision)))
                .run();
            if (!Number(changes)) {
                return false;
            }
            await this.saved(id, revision, files, by, at);
            return true;
        });
    }

    private async saved(
        project: string,
        revision: number,
        files: Record<string, string | null>,
        by: string,
        at: number,
    ) {
        await this.db.insert(s).values({ project, revision, savedBy: by, savedAt: at }).run();
        for (const [path, text] of Object.entries(files)) {
            await this.db.insert(f).values({ project, path, revision, text }).run();
        }
    }
}
