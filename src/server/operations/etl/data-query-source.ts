import type { KeysetMark } from './health-source.js';

/**
 * A dataset query's timing as stored (`data_query_runs`, CB-452): the
 * source, engine, times, rows, bytes and outcome; never values or who asked.
 */
export interface SourceDataQuery {
    id: string;
    startedAt: number;
    sourceKind: string;
    sourceRef: string;
    surface: string;
    asker: string;
    engine: string;
    readMs: number;
    totalMs: number;
    rows: number;
    bytes: number | null;
    outcome: string;
    errorCode: string | null;
    cached: number;
    truncated: number;
    runs: number;
}

/** The `data_queries` step's reads of the app's database. */
export interface DataQuerySourceReader {
    /** Operations' migration 5 has made the table. */
    hasDataQueries(): boolean;
    /** Runs after `(at, id)` by `(startedAt, id)`, at most `limit`. */
    dataQueriesAfter(mark: KeysetMark, limit: number): SourceDataQuery[];
}
