import { listValue } from '@duckdb/node-api';

import type { EtlStep } from '../infra/duckdb/etl.js';
import { sqliteDataQuerySource } from '../infra/sqlite/data-query-source.js';

import { append, type Cell } from './append.js';
import type { SourceDataQuery } from './data-query-source.js';
import { readKeysetWatermark, type KeysetWatermark } from './health-steps.js';
import { syncRollups } from './rollups.js';
import { ETL_BATCH } from './source-reader.js';

const DAY = 86_400_000;

/**
 * Dataset queries' timings (CB-452): `f_data_query`, one row per query
 * that ran or per minute's answers from the cache (`runs`), and its hourly
 * and daily rollups per source and engine (`r_data_query_hourly`,
 * `r_data_query_daily`), cut in the reporting time zone with the turns'.
 * `dataset_id` and `table_name` are a dataset source's ref, split; null
 * for a plugin's. Never the spec's values, rows or who asked.
 */
export const DATA_QUERY_DDL = [
    `CREATE TABLE f_data_query (
  id VARCHAR NOT NULL,
  started_at BIGINT NOT NULL,
  source_kind VARCHAR NOT NULL,
  source_ref VARCHAR NOT NULL,
  dataset_id VARCHAR,
  table_name VARCHAR,
  surface VARCHAR NOT NULL,
  asker VARCHAR NOT NULL,
  engine VARCHAR NOT NULL,
  read_ms BIGINT NOT NULL,
  total_ms BIGINT NOT NULL,
  rows BIGINT NOT NULL,
  bytes BIGINT,
  outcome VARCHAR NOT NULL,
  error_code VARCHAR,
  cached BOOLEAN NOT NULL,
  truncated BOOLEAN NOT NULL,
  runs INTEGER NOT NULL
)`,
    `CREATE TABLE r_data_query_hourly (hour_at BIGINT NOT NULL, source_ref VARCHAR NOT NULL, engine VARCHAR NOT NULL, queries INTEGER NOT NULL, cached INTEGER NOT NULL, errors INTEGER NOT NULL, timeouts INTEGER NOT NULL, p50_ms BIGINT, p95_ms BIGINT, max_rows BIGINT, max_bytes BIGINT)`,
    `CREATE TABLE r_data_query_daily (day_at BIGINT NOT NULL, week_at BIGINT NOT NULL, month_at BIGINT NOT NULL, source_ref VARCHAR NOT NULL, engine VARCHAR NOT NULL, queries INTEGER NOT NULL, cached INTEGER NOT NULL, errors INTEGER NOT NULL, timeouts INTEGER NOT NULL, p50_ms BIGINT, p95_ms BIGINT, max_rows BIGINT, max_bytes BIGINT)`,
];

/** A dataset source's ref, `<datasetId>/<table>`, split at its first slash. */
export function datasetRef(kind: string, ref: string): { datasetId: string | null; table: string | null } {
    const slash = ref.indexOf('/');
    return kind === 'dataset' && slash > 0
        ? { datasetId: ref.slice(0, slash), table: ref.slice(slash + 1) }
        : { datasetId: null, table: null };
}

function cells(run: SourceDataQuery): Cell[] {
    const { datasetId, table } = datasetRef(run.sourceKind, run.sourceRef);
    return [
        run.id,
        run.startedAt,
        run.sourceKind,
        run.sourceRef,
        datasetId,
        table,
        run.surface,
        run.asker,
        run.engine,
        run.readMs,
        run.totalMs,
        run.rows,
        run.bytes,
        run.outcome,
        run.errorCode,
        !!run.cached,
        !!run.truncated,
        run.runs,
    ];
}

/**
 * `data_query_runs` by `(startedAt, id)` (CB-452). Rows are final when
 * written, so none is read again; each batch deletes the ids it read and
 * appends them (idempotent), then recomputes the rollup buckets it touched.
 */
export const dataQueriesStep: EtlStep = {
    source: 'data_queries',
    ddl: DATA_QUERY_DDL,
    async batch({ sqlite, duck, watermark, context }) {
        const reader = sqliteDataQuerySource(sqlite);
        if (!reader.hasDataQueries()) {
            return { caughtUp: true };
        }
        const state = readKeysetWatermark(watermark);
        const read = reader.dataQueriesAfter(state, ETL_BATCH);
        const last = read.at(-1);
        if (!last) {
            return { caughtUp: true };
        }
        const cutoff = context.settings.factDays ? context.now - context.settings.factDays * DAY : -Infinity;
        await duck.run('DELETE FROM f_data_query WHERE id IN (SELECT unnest($1))', [listValue(read.map((r) => r.id))]);
        const kept = read.filter((run) => run.startedAt >= cutoff);
        await append(duck, 'f_data_query', kept.map(cells));
        if (kept.length) {
            await syncRollups(
                duck,
                { timeZone: context.timeZone, hourlyDays: context.settings.hourlyDays, now: context.now },
                {
                    lo: Math.min(...kept.map((run) => run.startedAt)),
                    hi: Math.max(...kept.map((run) => run.startedAt)),
                },
                ['data_queries'],
            );
        }
        const next: KeysetWatermark = { at: last.startedAt, id: last.id, open: [] };
        return { watermark: JSON.stringify(next), caughtUp: read.length < ETL_BATCH };
    },
};
