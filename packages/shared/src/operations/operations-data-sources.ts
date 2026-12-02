import type { Spread } from './operations-health.js';
/**
 * Operations → Health → Data sources (CB-452, decision 6): how long
 * dataset queries (and, later, plugin data sources) take, how often they
 * fail, and which sources are slowest, per engine. Recorded by the data
 * space as `data_query_runs` (source, engine, times, rows, bytes and
 * outcome; never the spec's values, rows or who asked), copied into the
 * analytics store by the `data_queries` step as `f_data_query`.
 */
import type { OpsAnswer } from './operations.js';

/** Where a query ran: SQLite (transactional tables) or DuckDB (analytical tables). */
export const DATA_QUERY_ENGINES = ['sqlite', 'duckdb'] as const;
export type DataQueryEngine = (typeof DATA_QUERY_ENGINES)[number];

/** A Socio dataset's table, or a plugin's data source (build step 16). */
export const DATA_SOURCE_KINDS = ['dataset', 'plugin'] as const;
export type DataSourceKind = (typeof DATA_SOURCE_KINDS)[number];

/** What showed the answer. */
export const DATA_QUERY_SURFACES = ['view', 'dashboard', 'agent', 'plugin_page'] as const;
export type DataQuerySurface = (typeof DATA_QUERY_SURFACES)[number];

/** Who asked, as a kind only: a person, a socio acting for one, or a plugin's token. */
export const DATA_QUERY_ASKERS = ['person', 'socio', 'plugin'] as const;
export type DataQueryAsker = (typeof DATA_QUERY_ASKERS)[number];

/** How it ended. `shape`: a plugin source's answer didn't match its declared columns. */
export const DATA_QUERY_OUTCOMES = ['ok', 'error', 'timeout', 'too_large', 'shape', 'no_access'] as const;
export type DataQueryOutcome = (typeof DATA_QUERY_OUTCOMES)[number];

/**
 * One source query as the data space reports it and `data_query_runs`
 * keeps it: what ran and how long, never the spec's values, its rows or
 * who asked (only the kind of asker).
 */
export interface DataQueryRun {
    startedAt: number;
    sourceKind: DataSourceKind;
    /** `<datasetId>/<table>` or `plugin:<id>/<source>`. */
    sourceRef: string;
    surface: DataQuerySurface;
    asker: DataQueryAsker;
    engine: DataQueryEngine;
    /** The engine's own time for the statement (0 from the cache). */
    readMs: number;
    /** Checking, compiling, running and shaping. */
    totalMs: number;
    rows: number;
    /** The answer's size, when known. */
    bytes: number | null;
    outcome: DataQueryOutcome;
    /** The error's code (`dataspace.query_timeout`), or its HTTP status without one. */
    errorCode?: string;
    /** Answered from the cache. */
    cached: boolean;
    /** Cut at the row or byte cap. */
    truncated: boolean;
}

/** A source whose p95 is over this is marked slow (ms). */
export const DATA_SOURCE_P95_BUDGET_MS = 5_000;
/** A source with more than this share of failed queries in the window's last hour is marked failing. */
export const DATA_SOURCE_ERROR_SHARE = 0.05;
/** A query over this is logged as it happens (ms). */
export const DATA_QUERY_SLOW_MS = 5_000;
/** How long `data_query_runs` keeps rows in SQLite: the ETL has read them by then. */
export const DATA_QUERY_RUNS_DAYS = 30;

/**
 * Times are of queries that ran; answers from the cache are counted in
 * `cached` and left out of the times, which they would only flatter.
 */
export interface DataQueryNumbers extends Spread {
    /** Answered from the cache. */
    cached: number;
    /** Ended other than `ok` (timeouts included). */
    errors: number;
    timeouts: number;
    /** The largest answer, in rows and bytes; null with none. */
    maxRows: number | null;
    maxBytes: number | null;
}

export interface DataEngineRow extends DataQueryNumbers {
    engine: DataQueryEngine;
}

export interface DataSourceRow extends DataQueryNumbers {
    /** `<datasetId>/<table>` or `plugin:<id>/<source>`. */
    key: string;
    kind: DataSourceKind;
    engine: DataQueryEngine;
    /** The dataset's name and table, as the store knows them; null for plugin sources or a dataset gone. */
    dataset: string | null;
    table: string | null;
    /** `slow`: p95 over the budget; `failing`: over the error share in the window's last hour. */
    mark: 'slow' | 'failing' | null;
}

export interface DataSourcesFacts {
    /** Every engine, in `DATA_QUERY_ENGINES` order. */
    engines: DataEngineRow[];
    /** The slowest sources by p95, then the most queried; at most `HEALTH_TOP`. */
    sources: DataSourceRow[];
}

export interface OpsDataSources extends OpsAnswer {
    /** Null while the store has no data (never zeros). The whole workspace's, whatever the filters. */
    facts: DataSourcesFacts | null;
}

/** Which mark a source gets, from its numbers and its last hour. */
export function dataSourceMark(
    p95: number | null,
    lastHour: { queries: number; errors: number },
): DataSourceRow['mark'] {
    if (lastHour.queries > 0 && lastHour.errors / lastHour.queries > DATA_SOURCE_ERROR_SHARE) {
        return 'failing';
    }
    return p95 !== null && p95 > DATA_SOURCE_P95_BUDGET_MS ? 'slow' : null;
}
