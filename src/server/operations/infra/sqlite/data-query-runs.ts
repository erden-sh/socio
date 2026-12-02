import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

import { lt } from 'drizzle-orm';

import { sqliteData, writeSoon } from '@socio/data/open';
import type { DataQueryRun } from '@socio/shared/operations/operations-data-sources';

import { dataQueryRuns } from './schema.js';

/** A row to keep: a query that ran, or a minute's answers from the cache (`runs` of them). */
export type DataQueryRunRow = DataQueryRun & { runs: number };

/** Rows a statement inserts: well under SQLite's bound parameters. */
const CHUNK = 200;

/** `data_query_runs` on the app's connection (CB-452). */
export class SqliteDataQueryRuns {
    constructor(private db: DatabaseSync) {}

    /** Queued behind another chain's unit of work if one is open; a failure is logged there, never thrown. */
    append(rows: readonly DataQueryRunRow[]) {
        if (!rows.length) {
            return;
        }
        writeSoon(this.db, 'data query runs', () => {
            const db = sqliteData(this.db).uow.executor();
            for (let i = 0; i < rows.length; i += CHUNK) {
                db.insert(dataQueryRuns)
                    .values(
                        rows.slice(i, i + CHUNK).map((row) => ({
                            id: randomUUID(),
                            startedAt: Math.trunc(row.startedAt),
                            sourceKind: row.sourceKind,
                            sourceRef: row.sourceRef.slice(0, 300),
                            surface: row.surface,
                            asker: row.asker,
                            engine: row.engine,
                            readMs: Math.max(0, Math.round(row.readMs)),
                            totalMs: Math.max(0, Math.round(row.totalMs)),
                            rows: Math.max(0, Math.trunc(row.rows)),
                            bytes: row.bytes === null ? null : Math.max(0, Math.trunc(row.bytes)),
                            outcome: row.outcome,
                            errorCode: row.errorCode ? row.errorCode.slice(0, 80) : null,
                            cached: row.cached,
                            truncated: row.truncated,
                            runs: Math.max(1, Math.trunc(row.runs)),
                        })),
                    )
                    .run();
            }
        });
    }

    /** Drops rows started before `before`: the ETL read them long ago. */
    prune(before: number) {
        return sqliteData(this.db)
            .uow.run(async () => {
                await sqliteData(this.db)
                    .uow.executor()
                    .delete(dataQueryRuns)
                    .where(lt(dataQueryRuns.startedAt, before));
            })
            .then(() => undefined);
    }
}
