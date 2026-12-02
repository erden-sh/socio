import type { DatabaseSync, StatementSync } from 'node:sqlite';

import type { DataQuerySourceReader, SourceDataQuery } from '../../etl/data-query-source.js';

const readers = new WeakMap<DatabaseSync, DataQuerySourceReader>();

/** The columns the step reads (`ETL_SOURCE_MAP.data_query_runs`). */
const SELECT = `SELECT seq, startedAt, sourceKind, sourceRef, surface, asker, engine, readMs,
    totalMs, rows, bytes, outcome, errorCode, cached, truncated, runs
  FROM data_query_runs`;

/** `data_query_runs` on the analytics process's read-only connection (CB-452); one per connection. */
export function sqliteDataQuerySource(db: DatabaseSync): DataQuerySourceReader {
    let reader = readers.get(db);
    if (!reader) {
        const statements = new Map<string, StatementSync>();
        const statement = (sql: string) => {
            let found = statements.get(sql);
            if (!found) {
                statements.set(sql, (found = db.prepare(sql)));
            }
            return found;
        };
        const has = () =>
            !!statement("SELECT 1 FROM sqlite_master WHERE type='table' AND name='data_query_runs'").get();
        reader = {
            hasDataQueries: has,
            dataQueriesAfter(seq: number, limit: number) {
                if (!has()) {
                    return [];
                }
                // By the primary key: the order rows were written in.
                return statement(`${SELECT} WHERE seq > ? ORDER BY seq LIMIT ?`).all(
                    seq,
                    limit,
                ) as unknown as SourceDataQuery[];
            },
        };
        readers.set(db, reader);
    }
    return reader;
}
