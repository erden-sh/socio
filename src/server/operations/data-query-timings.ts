import { DATA_QUERY_SLOW_MS, type DataQueryRun } from '@socio/shared/operations/operations-data-sources';

import type { DataQueryRunRow } from './infra/sqlite/data-query-runs.js';

const MINUTE = 60_000;

/** Where the rows go: `SqliteDataQueryRuns` on the app's connection. */
export interface DataQueryRunStore {
    append(rows: readonly DataQueryRunRow[]): void;
}

export interface DataQueryRecorderOptions {
    /** Operational lines: the source's ref and numbers only. */
    log?: (line: string) => void;
    /** How long runs wait in memory before they are written (ms). */
    flushMs?: number;
    /** Rows held before a write starts at once. */
    batch?: number;
    /** Rows held at most while writes fall behind; more are dropped and counted. */
    maxQueued?: number;
}

/**
 * Dataset queries' timings for Operations (CB-452, decision 6), kept off
 * the query's path: `record` only queues the run in memory, and a timer
 * writes the queue to `data_query_runs` a moment later in one queued write
 * (`writeSoon`), so a slow or failing write never holds up or fails a
 * query. A query that ran is one row; answers from the cache are added up
 * per minute and source into one row with `runs` (doc 8.5: a per-minute
 * tally, not one row each). A query over 5 s is logged as it happens,
 * `data slow query source=<ref> ms=<n> rows=<n> bytes=<n>`.
 */
export class DataQueryRecorder {
    private rows: DataQueryRunRow[] = [];
    private tallies = new Map<string, DataQueryRunRow>();
    private timer: ReturnType<typeof setTimeout> | undefined;
    private dropped = 0;
    private readonly log: (line: string) => void;
    private readonly flushMs: number;
    private readonly batch: number;
    private readonly maxQueued: number;

    constructor(
        private store: DataQueryRunStore,
        options: DataQueryRecorderOptions = {},
    ) {
        this.log = options.log ?? (() => undefined);
        this.flushMs = options.flushMs ?? 2_000;
        this.batch = options.batch ?? 500;
        this.maxQueued = options.maxQueued ?? 10_000;
    }

    /** Never throws: a timing that can't be kept is dropped, never the query. */
    record(run: DataQueryRun) {
        try {
            if (run.cached) {
                this.tally(run);
            } else {
                if (this.rows.length + this.tallies.size >= this.maxQueued) {
                    this.dropped += 1;
                    return;
                }
                this.rows.push({ ...run, runs: 1 });
                if (run.totalMs > DATA_QUERY_SLOW_MS) {
                    this.log(
                        `data slow query source=${run.sourceRef} ms=${Math.round(run.totalMs)} rows=${run.rows} bytes=${run.bytes ?? 'unknown'}`,
                    );
                }
            }
            if (this.rows.length + this.tallies.size >= this.batch) {
                this.flush();
            } else {
                this.schedule();
            }
        } catch {
            this.dropped += 1;
        }
    }

    /** Writes what is queued now. */
    flush() {
        if (this.timer) {
            clearTimeout(this.timer);
            this.timer = undefined;
        }
        const rows = [...this.rows, ...this.tallies.values()];
        this.rows = [];
        this.tallies.clear();
        if (this.dropped) {
            this.log(`data query timings: dropped ${this.dropped} while writes fell behind`);
            this.dropped = 0;
        }
        if (!rows.length) {
            return;
        }
        try {
            this.store.append(rows);
        } catch (error) {
            this.log(
                `data query timings: writing ${rows.length} failed (${error instanceof Error ? error.name : 'unknown'})`,
            );
        }
    }

    /** Stops the timer, writing what is queued. */
    close() {
        this.flush();
    }

    private tally(run: DataQueryRun) {
        const minute = Math.floor(run.startedAt / MINUTE) * MINUTE;
        const key = JSON.stringify([minute, run.sourceKind, run.sourceRef, run.surface, run.asker, run.engine]);
        const kept = this.tallies.get(key);
        if (kept) {
            kept.runs += 1;
            kept.rows = Math.max(kept.rows, run.rows);
            kept.bytes = run.bytes === null ? kept.bytes : Math.max(kept.bytes ?? 0, run.bytes);
            kept.truncated ||= run.truncated;
            return;
        }
        if (this.rows.length + this.tallies.size >= this.maxQueued) {
            this.dropped += 1;
            return;
        }
        // The cache's answer took no engine time: none is kept, so it never flatters the percentiles.
        const { errorCode: _none, ...rest } = run;
        this.tallies.set(key, { ...rest, startedAt: minute, readMs: 0, totalMs: 0, outcome: 'ok', runs: 1 });
    }

    private schedule() {
        if (this.timer) {
            return;
        }
        this.timer = setTimeout(() => {
            this.timer = undefined;
            this.flush();
        }, this.flushMs);
        this.timer.unref?.();
    }
}
