/**
 * Dataset queries' timings (CB-452, build step 7): what the spec runner
 * reports for SQLite and DuckDB, failures with their codes, the cache's
 * per-minute tally, `data_query_runs`, the `data_queries` ETL step with
 * its rollups and retention, and Health's Data sources answer, the same
 * from the store and from memory.
 */
import { DuckDBInstance, type DuckDBConnection } from '@duckdb/node-api';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { DataError } from '@socio/foundation/dataspace/data-error';
import { analyticsDefaults } from '@socio/shared/operations/operations-analytics';
import type { DataQueryRun } from '@socio/shared/operations/operations-data-sources';

import { SpecRunner } from '../src/server/dataspace/query-spec/run.js';
import { ETL_STEPS } from '../src/server/operations/analytics/steps.js';
import { DataQueryRecorder } from '../src/server/operations/data-query-timings.js';
import type { OpsScope } from '../src/server/operations/domain/reader.js';
import { dataQueriesStep } from '../src/server/operations/etl/data-queries-step.js';
import { retentionStep } from '../src/server/operations/etl/retention-step.js';
import type { EtlStep } from '../src/server/operations/infra/duckdb/etl.js';
import { rows } from '../src/server/operations/infra/duckdb/open.js';
import { duckOpsQueries } from '../src/server/operations/infra/duckdb/ops-queries.js';
import { createSchema } from '../src/server/operations/infra/duckdb/schema.js';
import { MemoryOpsReader } from '../src/server/operations/infra/memory/reader.js';
import { SqliteDataQueryRuns, type DataQueryRunRow } from '../src/server/operations/infra/sqlite/data-query-runs.js';

import { specFixture, type SpecTable } from './helpers/spec-fixture.js';
import { testDatabase } from './helpers/test-database.js';

const NOW = Date.UTC(2026, 10, 20, 15);
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

const TABLE = (): SpecTable => ({
    name: 'payments',
    columns: [
        { name: 'id', type: 'INTEGER' },
        { name: 'amount', type: 'INTEGER' },
        { name: 'payer', type: 'TEXT' },
    ],
    rows: [
        { id: 1, amount: 120, payer: 'u_ana' },
        { id: 2, amount: 75, payer: 'u_ben' },
        { id: 3, amount: 9041, payer: 'u_ana' },
    ],
});

/** A store that keeps what the recorder writes. */
function memoryStore() {
    const written: DataQueryRunRow[] = [];
    return { written, append: (list: readonly DataQueryRunRow[]) => void written.push(...list) };
}

const SPEC = (dataset: string) => ({
    source: { dataset, table: 'payments' },
    filter: { field: 'payer', op: 'is', value: 'u_ana' },
    measures: [{ name: 'gross', op: 'sum', field: 'amount' }],
});

describe('recording dataset queries', () => {
    let sqlite: Awaited<ReturnType<typeof specFixture>>;
    let duck: Awaited<ReturnType<typeof specFixture>>;
    const store = memoryStore();
    const recorder = new DataQueryRecorder(store, { flushMs: 60_000 });
    beforeAll(async () => {
        const onQuery = (run: DataQueryRun) => recorder.record(run);
        sqlite = await specFixture([TABLE()], { now: () => NOW, onQuery });
        duck = await specFixture(
            [TABLE()],
            { now: () => NOW, onQuery, analyticalPerMinute: 1_000 },
            {},
            { engine: 'duckdb' },
        );
    }, 120_000);
    afterAll(() => {
        sqlite?.close();
        duck?.close();
    });

    it('keeps one row per query that ran on each engine, and tallies the cache per minute', async () => {
        for (const f of [sqlite, duck]) {
            await f.runner.run('u_ana', { spec: SPEC(f.dataset.id) });
            // Twice from the cache: one tally row.
            await f.runner.run('u_ana', { spec: SPEC(f.dataset.id) });
            await f.runner.run('u_ana', { spec: SPEC(f.dataset.id) });
        }
        recorder.flush();
        const ran = store.written.filter((row) => !row.cached);
        expect(ran.map((row) => [row.engine, row.sourceRef, row.outcome, row.runs])).toEqual([
            ['sqlite', `${sqlite.dataset.id}/payments`, 'ok', 1],
            ['duckdb', `${duck.dataset.id}/payments`, 'ok', 1],
        ]);
        for (const row of ran) {
            expect(row).toMatchObject({ sourceKind: 'dataset', surface: 'view', asker: 'person', truncated: false });
            expect(row.rows).toBeGreaterThan(0);
            expect(row.bytes).toBeGreaterThan(0);
            // The fixture's clock stands still: only the engine's own time moves.
            expect(row.readMs).toBeGreaterThanOrEqual(0);
        }
        const cached = store.written.filter((row) => row.cached);
        expect(cached.map((row) => [row.engine, row.runs, row.totalMs, row.startedAt % 60_000])).toEqual([
            ['sqlite', 2, 0, 0],
            ['duckdb', 2, 0, 0],
        ]);
    });

    it('never keeps the spec, its values, its rows or who asked', () => {
        // The table's id is random and the times are measured: they may hold any digits.
        const text = JSON.stringify(store.written.map(({ sourceRef: _, readMs: _r, totalMs: _t, ...row }) => row));
        expect(text).not.toMatch(/u_ana|u_ben|gross|amount|9041/);
    });

    it('records a failing query with its outcome and error code, and still fails it', async () => {
        const failing = memoryStore();
        const failed = new DataQueryRecorder(failing, { flushMs: 60_000 });
        const runner = new SpecRunner(
            {
                ...sqlite.sources,
                query: () => Promise.reject(new DataError('Too slow.', 504, 'dataspace.query_timeout')),
            },
            { now: () => NOW, onQuery: (run) => failed.record(run) },
        );
        await expect(runner.run('u_ana', { spec: SPEC(sqlite.dataset.id) })).rejects.toThrow('Too slow.');
        const denied = new SpecRunner(
            { ...sqlite.sources, query: () => Promise.reject(new DataError('No.', 403)) },
            { now: () => NOW, onQuery: (run) => failed.record(run) },
        );
        await expect(denied.run('u_ana', { spec: SPEC(sqlite.dataset.id) })).rejects.toThrow('No.');
        failed.flush();
        expect(failing.written.map((row) => [row.outcome, row.errorCode, row.rows, row.cached])).toEqual([
            ['timeout', 'dataspace.query_timeout', 0, false],
            ['no_access', '403', 0, false],
        ]);
    });
});

describe('the recorder', () => {
    const run = (over: Partial<DataQueryRun> = {}): DataQueryRun => ({
        startedAt: NOW,
        sourceKind: 'dataset',
        sourceRef: 'ds_1/payments',
        surface: 'view',
        asker: 'person',
        engine: 'sqlite',
        readMs: 4,
        totalMs: 9,
        rows: 3,
        bytes: 120,
        outcome: 'ok',
        cached: false,
        truncated: false,
        ...over,
    });

    it('logs a slow query by its source and numbers only', () => {
        const lines: string[] = [];
        const recorder = new DataQueryRecorder(memoryStore(), { log: (line) => lines.push(line) });
        recorder.record(run({ totalMs: 6_200, readMs: 6_100 }));
        recorder.record(run({ totalMs: 6_200, cached: true }));
        recorder.close();
        expect(lines).toEqual(['data slow query source=ds_1/payments ms=6200 rows=3 bytes=120']);
    });

    it('never throws when writing fails, and drops what is over its queue', () => {
        const lines: string[] = [];
        const recorder = new DataQueryRecorder(
            {
                append: () => {
                    throw new TypeError('disk');
                },
            },
            { log: (line) => lines.push(line), maxQueued: 2, batch: 10 },
        );
        for (let i = 0; i < 4; i += 1) {
            expect(() => recorder.record(run())).not.toThrow();
        }
        expect(() => recorder.flush()).not.toThrow();
        expect(lines).toEqual([
            'data query timings: dropped 2 while writes fell behind',
            'data query timings: writing 2 failed (TypeError)',
        ]);
    });

    it('writes on the next turn when its batch is full, never inside record', async () => {
        const store = memoryStore();
        const recorder = new DataQueryRecorder(store, { batch: 2, flushMs: 60_000 });
        recorder.record(run());
        recorder.record(run({ engine: 'duckdb' }));
        expect(store.written).toHaveLength(0);
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(store.written).toHaveLength(2);
    });

    it('keeps a minute of cache answers in one row across writes, and writes it once the minute is over', () => {
        const store = memoryStore();
        let clock = NOW + 10_000;
        const recorder = new DataQueryRecorder(store, { flushMs: 60_000, now: () => clock });
        recorder.record(run({ startedAt: NOW + 5_000, cached: true }));
        recorder.flush();
        recorder.record(run({ startedAt: NOW + 20_000, cached: true }));
        recorder.record(run({ startedAt: NOW + 30_000 }));
        recorder.flush();
        // The query that ran is written; the running minute's tally waits.
        expect(store.written.map((r) => [r.cached, r.runs])).toEqual([[false, 1]]);
        clock = NOW + 61_000;
        recorder.record(run({ startedAt: NOW + 61_000, cached: true }));
        recorder.flush();
        expect(store.written.map((r) => [r.cached, r.startedAt, r.runs])).toEqual([
            [false, NOW + 30_000, 1],
            [true, NOW, 2],
        ]);
        // Closing writes the running minute's tally too.
        recorder.close();
        expect(store.written.map((r) => [r.cached, r.startedAt, r.runs]).at(-1)).toEqual([true, NOW + 60_000, 1]);
    });

    it('counts rows whose write is still waiting against its queue', async () => {
        const lines: string[] = [];
        let release = () => undefined as void;
        const held = new Promise<void>((resolve) => {
            release = resolve;
        });
        const batches: number[] = [];
        const recorder = new DataQueryRecorder(
            {
                append: (list) => {
                    batches.push(list.length);
                    return held;
                },
            },
            { log: (line) => lines.push(line), batch: 2, maxQueued: 4, flushMs: 60_000 },
        );
        const turn = () => new Promise((resolve) => setTimeout(resolve, 0));
        for (let i = 0; i < 100; i += 1) {
            recorder.record(run());
            await turn();
        }
        // The writer is blocked: two batches of two wait, and the rest are dropped.
        expect(batches).toEqual([2, 2]);
        release();
        await held;
        await turn();
        recorder.record(run());
        recorder.record(run());
        await turn();
        expect(batches).toEqual([2, 2, 2]);
        expect(lines).toEqual(['data query timings: dropped 96 while writes fell behind']);
    });

    it('writes to SQLite only after record returns', async () => {
        const db = testDatabase();
        cleanup.push(() => db.close());
        const store = new SqliteDataQueryRuns(db);
        const recorder = new DataQueryRecorder(store, { batch: 1, flushMs: 60_000 });
        const count = () => (db.prepare('SELECT count(*) AS n FROM data_query_runs').get() as { n: number }).n;
        recorder.record(run());
        expect(count()).toBe(0);
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(count()).toBe(1);
    });
});

// ── SQLite, the ETL step, its rollups and Health's answer ──────────────────

const cleanup: Array<() => void> = [];
afterEach(() => {
    for (const close of cleanup.splice(0)) {
        close();
    }
});

async function duckStore() {
    const instance = await DuckDBInstance.create(':memory:');
    const connection = await instance.connect();
    cleanup.push(() => {
        connection.closeSync();
        instance.closeSync();
    });
    await createSchema(connection, ETL_STEPS, 'test');
    return connection;
}

async function etl(
    db: ReturnType<typeof testDatabase>,
    connection: DuckDBConnection,
    now: number,
    steps: readonly EtlStep[],
    factDays = 0,
) {
    const context = { settings: { ...analyticsDefaults({}), factDays }, timeZone: 'UTC', now };
    for (const step of steps) {
        for (;;) {
            const [state] = await rows<{ watermark: string | null }>(
                connection,
                'SELECT watermark FROM etl_state WHERE source = $1',
                [step.source],
            );
            const batch = await step.batch({
                sqlite: db,
                duck: connection,
                watermark: state?.watermark ?? null,
                rebuilding: false,
                context,
            });
            await connection.run(
                `INSERT INTO etl_state VALUES ($1, $2, $3) ON CONFLICT (source) DO UPDATE SET watermark = excluded.watermark, "at" = excluded."at"`,
                [step.source, batch.watermark ?? state?.watermark ?? null, BigInt(now)],
            );
            if (batch.caughtUp) {
                break;
            }
        }
    }
}

const plain = (value: unknown) =>
    JSON.parse(JSON.stringify(value, (_, v: unknown) => (typeof v === 'bigint' ? Number(v) : v))) as unknown;

const T0 = Date.UTC(2026, 10, 19);
const row = (at: number, over: Partial<DataQueryRunRow> = {}): DataQueryRunRow => ({
    startedAt: at,
    sourceKind: 'dataset',
    sourceRef: 'ds_a/payments',
    surface: 'view',
    asker: 'person',
    engine: 'sqlite',
    readMs: 10,
    totalMs: 20,
    rows: 5,
    bytes: 400,
    outcome: 'ok',
    cached: false,
    truncated: false,
    runs: 1,
    ...over,
});

/** A day of queries: two sources on SQLite, one on DuckDB, a slow and a failing one. */
function seed() {
    const db = testDatabase();
    const runs = new SqliteDataQueryRuns(db);
    const list: DataQueryRunRow[] = [];
    for (let i = 0; i < 20; i += 1) {
        list.push(row(T0 + i * HOUR, { totalMs: 10 + i, rows: i }));
    }
    list.push(row(T0 + 2 * HOUR, { cached: true, runs: 7, readMs: 0, totalMs: 0 }));
    for (let i = 0; i < 4; i += 1) {
        list.push(row(T0 + 22 * HOUR + i * 60_000, { sourceRef: 'ds_b/events', engine: 'duckdb', totalMs: 7_000 }));
    }
    list.push(
        row(T0 + 23 * HOUR, {
            sourceRef: 'ds_c/orders',
            outcome: 'timeout',
            errorCode: 'dataspace.query_timeout',
            rows: 0,
            bytes: 0,
        }),
        row(T0 + 23 * HOUR + 60_000, { sourceRef: 'ds_c/orders', totalMs: 30 }),
    );
    runs.append(list);
    return db;
}

const scope = (from = T0, to = T0 + DAY): OpsScope => ({
    window: { from, to, bucket: 'hour', buckets: ['hour'], previous: null, timeZone: 'UTC' },
    filters: {},
});

describe('the data_queries step', () => {
    it('stores runs in data_query_runs as the ETL reads them', () => {
        const db = seed();
        const stored = db
            .prepare('SELECT sourceRef, engine, outcome, errorCode, cached, runs FROM data_query_runs ORDER BY seq')
            .all();
        expect(stored).toHaveLength(27);
        expect(stored.filter((r) => r.cached === 1)).toEqual([
            { sourceRef: 'ds_a/payments', engine: 'sqlite', outcome: 'ok', errorCode: null, cached: 1, runs: 7 },
        ]);
    });

    it('copies the runs and rolls them up per hour and day, source and engine', async () => {
        const db = seed();
        const connection = await duckStore();
        await etl(db, connection, T0 + DAY, [dataQueriesStep]);
        // Again: nothing new, nothing doubled.
        await etl(db, connection, T0 + DAY, [dataQueriesStep]);
        const [facts] = await rows<{ n: number }>(connection, 'SELECT count(*)::INTEGER AS n FROM f_data_query');
        expect(facts?.n).toBe(27);
        expect(
            plain(
                await rows(
                    connection,
                    `SELECT dataset_id, table_name FROM f_data_query GROUP BY ALL ORDER BY dataset_id`,
                ),
            ),
        ).toEqual([
            { dataset_id: 'ds_a', table_name: 'payments' },
            { dataset_id: 'ds_b', table_name: 'events' },
            { dataset_id: 'ds_c', table_name: 'orders' },
        ]);
        expect(
            plain(
                await rows(
                    connection,
                    `SELECT source_ref, engine, queries, cached, errors, timeouts, p50_ms, p95_ms, max_rows, max_bytes
          FROM r_data_query_daily ORDER BY source_ref`,
                ),
            ),
        ).toEqual([
            {
                source_ref: 'ds_a/payments',
                engine: 'sqlite',
                queries: 20,
                cached: 7,
                errors: 0,
                timeouts: 0,
                p50_ms: 19,
                p95_ms: 28,
                max_rows: 19,
                max_bytes: 400,
            },
            {
                source_ref: 'ds_b/events',
                engine: 'duckdb',
                queries: 4,
                cached: 0,
                errors: 0,
                timeouts: 0,
                p50_ms: 7000,
                p95_ms: 7000,
                max_rows: 5,
                max_bytes: 400,
            },
            {
                source_ref: 'ds_c/orders',
                engine: 'sqlite',
                queries: 2,
                cached: 0,
                errors: 1,
                timeouts: 1,
                p50_ms: 20,
                p95_ms: 30,
                max_rows: 5,
                max_bytes: 400,
            },
        ]);
        const hourly = await rows<{ hour_at: number; queries: number; cached: number }>(
            connection,
            `SELECT hour_at, queries, cached FROM r_data_query_hourly WHERE source_ref = 'ds_a/payments' ORDER BY hour_at`,
        );
        expect(hourly).toHaveLength(20);
        expect(plain(hourly[2])).toEqual({ hour_at: T0 + 2 * HOUR, queries: 1, cached: 7 });
    });

    it('copies a run written after a later-started one, as a slow query or a cache tally is', async () => {
        const db = testDatabase();
        const runs = new SqliteDataQueryRuns(db);
        const connection = await duckStore();
        runs.append([row(T0 + 10_000, { sourceRef: 'ds_a/fast' })]);
        await etl(db, connection, T0 + DAY, [dataQueriesStep]);
        // Written after the fast one was copied, though they started before it.
        runs.append([
            row(T0 + 1_000, { sourceRef: 'ds_a/slow', totalMs: 9_000 }),
            row(T0, { sourceRef: 'ds_a/fast', cached: true, runs: 3, readMs: 0, totalMs: 0 }),
        ]);
        await etl(db, connection, T0 + DAY, [dataQueriesStep]);
        expect(
            plain(
                await rows(
                    connection,
                    'SELECT source_ref, cached, runs FROM f_data_query ORDER BY started_at, source_ref',
                ),
            ),
        ).toEqual([
            { source_ref: 'ds_a/fast', cached: true, runs: 3 },
            { source_ref: 'ds_a/slow', cached: false, runs: 1 },
            { source_ref: 'ds_a/fast', cached: false, runs: 1 },
        ]);
        const [daily] = await rows<{ queries: number; cached: number }>(
            connection,
            `SELECT sum(queries)::INTEGER AS queries, sum(cached)::INTEGER AS cached FROM r_data_query_daily`,
        );
        expect(daily).toEqual({ queries: 2, cached: 3 });
    });

    it('answers Health’s Data sources from the store as from memory, marking slow and failing sources', async () => {
        const db = seed();
        const connection = await duckStore();
        await etl(db, connection, T0 + DAY, [dataQueriesStep]);
        const queries = duckOpsQueries(connection);
        const store = await queries.dataSources(scope());
        const facts = await rows<Record<string, unknown>>(connection, 'SELECT * FROM f_data_query');
        const memory = new MemoryOpsReader({
            health: {
                dataQueries: facts.map((f) => ({
                    startedAt: Number(f.started_at),
                    sourceKind: f.source_kind as 'dataset',
                    sourceRef: f.source_ref as string,
                    engine: f.engine as 'sqlite',
                    totalMs: Number(f.total_ms),
                    rows: Number(f.rows),
                    bytes: f.bytes === null ? null : Number(f.bytes),
                    outcome: f.outcome as 'ok',
                    cached: f.cached as boolean,
                    runs: Number(f.runs),
                })),
            },
        });
        expect(plain(await memory.dataSources(scope()))).toEqual(plain(store));
        expect(store!.engines).toEqual([
            {
                engine: 'sqlite',
                n: 22,
                p50: 20,
                p95: 29,
                cached: 7,
                errors: 1,
                timeouts: 1,
                maxRows: 19,
                maxBytes: 400,
            },
            {
                engine: 'duckdb',
                n: 4,
                p50: 7000,
                p95: 7000,
                cached: 0,
                errors: 0,
                timeouts: 0,
                maxRows: 5,
                maxBytes: 400,
            },
        ]);
        expect(store!.sources.map((s) => [s.key, s.engine, s.table, s.mark])).toEqual([
            ['ds_b/events', 'duckdb', 'events', 'slow'],
            ['ds_c/orders', 'sqlite', 'orders', 'failing'],
            ['ds_a/payments', 'sqlite', 'payments', null],
        ]);
        // The latency chart's metric: queries that ran, cache answers left out.
        const series = await queries.healthSeries({ ...scope(), metric: 'data_query' });
        expect(series.find((point) => point.at === T0 + 2 * HOUR)).toEqual({ at: T0 + 2 * HOUR, n: 1, p95: 12 });
        expect(plain(await memory.healthSeries(scope(), 'data_query'))).toEqual(plain(series));
    });

    it('starts "all time" at the first dataset query when it comes before any turn or message', async () => {
        const db = testDatabase();
        new SqliteDataQueryRuns(db).append([
            row(T0 + 3 * HOUR, { totalMs: 40 }),
            row(T0 + 5 * HOUR, { totalMs: 60, engine: 'duckdb' }),
        ]);
        const connection = await duckStore();
        await etl(db, connection, T0 + DAY, [dataQueriesStep]);
        const queries = duckOpsQueries(connection);
        const memory = new MemoryOpsReader({
            health: {
                dataQueries: [T0 + 3 * HOUR, T0 + 5 * HOUR].map((at, i) => ({
                    startedAt: at,
                    sourceKind: 'dataset' as const,
                    sourceRef: 'ds_a/payments',
                    engine: i ? ('duckdb' as const) : ('sqlite' as const),
                    totalMs: i ? 60 : 40,
                    rows: 5,
                    bytes: 400,
                    outcome: 'ok' as const,
                    cached: false,
                    runs: 1,
                })),
            },
        });
        expect((await queries.status({})).earliest).toBe(T0 + 3 * HOUR);
        expect((await memory.status()).earliest).toBe(T0 + 3 * HOUR);
        // All time: no `from`, so the start is the earliest record.
        const allTime = scope(T0 + 3 * HOUR, T0 + 6 * HOUR);
        allTime.window.from = null;
        const series = await queries.healthSeries({ ...allTime, metric: 'data_query' });
        expect(series.filter((point) => point.n > 0).map((point) => [point.at, point.n])).toEqual([
            [T0 + 3 * HOUR, 1],
            [T0 + 5 * HOUR, 1],
        ]);
        expect(plain(await memory.healthSeries(allTime, 'data_query'))).toEqual(plain(series));
        const sources = await queries.dataSources(scope((await queries.status({})).earliest!, T0 + 6 * HOUR));
        expect(sources!.engines.map((engine) => [engine.engine, engine.n])).toEqual([
            ['sqlite', 1],
            ['duckdb', 1],
        ]);
    });

    it('drops facts and rollups past factDays with the others', async () => {
        const db = seed();
        const connection = await duckStore();
        await etl(db, connection, T0 + DAY, [dataQueriesStep]);
        // Ten days on, keeping 10 days: the first 12 hours' runs go.
        await etl(db, connection, T0 + 10 * DAY + 12 * HOUR, [retentionStep], 10);
        const [left] = await rows<{ n: number; lo: number }>(
            connection,
            'SELECT count(*)::INTEGER AS n, min(started_at) AS lo FROM f_data_query',
        );
        expect(left?.n).toBe(14);
        expect(Number(left?.lo)).toBeGreaterThanOrEqual(T0 + 12 * HOUR);
        const [hours] = await rows<{ lo: number }>(connection, 'SELECT min(hour_at) AS lo FROM r_data_query_hourly');
        // No hour before the cutoff's own keeps totals for facts that are gone.
        expect(Number(hours?.lo)).toBeGreaterThanOrEqual(T0 + 12 * HOUR);
        const [totals] = await rows<{ hourly: number; daily: number; facts: number }>(
            connection,
            `SELECT (SELECT sum(queries + cached) FROM r_data_query_hourly)::INTEGER AS hourly,
              (SELECT sum(queries + cached) FROM r_data_query_daily)::INTEGER AS daily,
              (SELECT sum(runs) FROM f_data_query)::INTEGER AS facts`,
        );
        expect(totals).toEqual({ hourly: totals?.facts, daily: totals?.facts, facts: totals?.facts });
        expect(totals?.facts).toBeGreaterThan(0);
        const [day] = await rows<{ queries: number }>(
            connection,
            `SELECT sum(queries)::INTEGER AS queries FROM r_data_query_daily WHERE source_ref = 'ds_a/payments'`,
        );
        // The day the cutoff cuts through is recomputed from what is left.
        expect(day?.queries).toBe(8);
    });
});
