import { and, asc, desc, eq, gte, lt, or, sql } from 'drizzle-orm';

import type { SqliteData } from '@socio/data/open';
import type { SpecProblem } from '@socio/shared/dataset-query/spec';
import type { ErdenProjectSave, ErdenSavedFile } from '@socio/shared/erden/api';

import type {
    ErdenCheckToKeep,
    ErdenProjectChange,
    ErdenProjectRepository,
    StoredErdenProject,
} from '../../domain/repositories.js';

import {
    erdenProjectChecks as c,
    erdenProjectFiles as f,
    erdenProjects as p,
    erdenProjectSaves as s,
} from './schema.js';

const ofSave = and(eq(s.project, c.project), eq(s.revision, c.revision));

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
            .select({ revision: s.revision, savedBy: s.savedBy, savedAt: s.savedAt, did: s.did })
            .from(s)
            .where(eq(s.project, id))
            .orderBy(desc(s.revision))
            .limit(limit)
            .all();
        // The list has no gaps: every change is one revision on.
        const changed = await this.db
            .select({
                revision: f.revision,
                name: f.path,
                // Whether it was there before and is there now: no text is read for that.
                change: sql<ErdenSavedFile['change']>`CASE
                    WHEN erden_project_files.text IS NULL THEN 'removed'
                    WHEN (SELECT older.text IS NOT NULL FROM erden_project_files AS older
                        WHERE older.project = erden_project_files.project AND older.path = erden_project_files.path
                            AND older.revision < erden_project_files.revision
                        ORDER BY older.revision DESC LIMIT 1) THEN 'changed'
                    ELSE 'added' END`,
            })
            .from(f)
            .where(and(eq(f.project, id), gte(f.revision, saves.at(-1)?.revision ?? 1)))
            .orderBy(asc(f.path))
            .all();
        const files = new Map(saves.map(({ revision }): [number, ErdenSavedFile[]] => [revision, []]));
        for (const { revision, ...file } of changed) {
            files.get(revision)?.push(file);
        }
        return saves.map((save) => ({ ...save, files: files.get(save.revision)! }));
    }

    async lastChecks(id?: string) {
        const rows = await this.db
            .select({
                project: c.project,
                revision: c.revision,
                savedAt: s.savedAt,
                checkedAt: c.checkedAt,
                status: c.status,
                problems: sql<number>`json_array_length(${c.problems})`,
            })
            .from(c)
            .innerJoin(s, ofSave)
            .where(id === undefined ? undefined : eq(c.project, id))
            .all();
        return new Map(rows.map(({ project, ...check }) => [project, check]));
    }

    async checkOf(id: string, revision: number) {
        const row = await this.db
            .select({
                revision: c.revision,
                savedAt: s.savedAt,
                checkedAt: c.checkedAt,
                status: c.status,
                problems: c.problems,
                notes: c.notes,
            })
            .from(c)
            .innerJoin(s, ofSave)
            .where(and(eq(c.project, id), eq(c.revision, revision)))
            .get();
        return (
            row && {
                ...row,
                problems: JSON.parse(row.problems) as SpecProblem[],
                notes: JSON.parse(row.notes) as SpecProblem[],
            }
        );
    }

    async keepCheck(project: string, { revision, status, checkedAt, problems, notes }: ErdenCheckToKeep) {
        const kept = {
            revision,
            status,
            checkedAt,
            problems: JSON.stringify(problems),
            notes: JSON.stringify(notes),
        };
        // A unit of its own: without one it would join whichever is open, and go when that fails.
        await this.data.uow.run(
            async () =>
                this.db
                    .insert(c)
                    .values({ project, ...kept })
                    .onConflictDoUpdate({
                        target: c.project,
                        set: kept,
                        // In the one statement: two checks may end at the same time.
                        setWhere: or(
                            lt(c.revision, revision),
                            and(eq(c.revision, revision), status === 'unfinished' ? eq(c.status, status) : undefined),
                        ),
                    })
                    .run(),
            { label: 'keep Erden check' },
        );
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
            const did = archivedAt === undefined ? 'renamed' : archivedAt === null ? 'restored' : 'archived';
            await this.saved(id, revision, files, by, at, Object.keys(files).length ? undefined : did);
            return true;
        });
    }

    private async saved(
        project: string,
        revision: number,
        files: Record<string, string | null>,
        by: string,
        at: number,
        did?: ErdenProjectSave['did'],
    ) {
        await this.db.insert(s).values({ project, revision, savedBy: by, savedAt: at, did }).run();
        for (const [path, text] of Object.entries(files)) {
            await this.db.insert(f).values({ project, path, revision, text }).run();
        }
    }
}
