import { DATA_QUERY_SLOW_MS, type DataQueryRun } from '@socio/shared/operations/operations-data-sources';

import type { DataQueryRunRow } from './infra/sqlite/data-query-runs.js';

const MINUTE = 60_000;

/**
 * Where the rows go: `SqliteDataQueryRuns` on the app's connection. A
 * promise it returns settles when the rows are written (or failed); until
 * then they count against the recorder's queue.
 */
export interface DataQueryRunStore {
    append(rows: readonly DataQueryRunRow[]): void | Promise<unknown>;
}

export interface DataQueryRecorderOptions {
    /** Operational lines: the source's ref and numbers only. */
    log?: (line: string) => void;
    /** How long runs wait in memory before they are written (ms). */
    flushMs?: number;
    /** Rows held before a write starts at once. */
    batch?: number;
    /** Rows held at most, queued here or handed to the store and not yet written; more are dropped and counted. */
    maxQueued?: number;
    /** The clock that says when a minute's cache tally is complete. */
    now?: () => number;
}

/**
 * Dataset queries' timings for Operations (CB-452, decision 6), kept off
 * the query's path: `record` only queues the run in memory, and a timer
 * writes the queue to `data_query_runs` a moment later in one queued
 * write, so a slow or failing write never holds up or fails a query. A
 * full batch only brings the timer forward: no write runs inside `record`.
 * Rows the store hasn't finished writing still count against `maxQueued`,
 * so a busy database can't make them pile up. A query that ran is one
 * row; answers from the cache are added up per minute and source into one
 * row with `runs` (doc 8.5: a per-minute tally, not one row each), kept in
 * memory until that minute is over so every write of it adds to the same
 * row. Only a process that stops mid-minute writes a minute in two rows;
 * the rollups add `runs`, so the totals are the same. A query over 5 s is logged as it happens,
 * `data slow query source=<ref> ms=<n> rows=<n> bytes=<n>`.
 */
export class DataQueryRecorder {
    private rows: DataQueryRunRow[] = [];
    private tallies = new Map<string, DataQueryRunRow>();
    private timer: ReturnType<typeof setTimeout> | undefined;
    /** The timer is the batch's: due at once, not after `flushMs`. */
    private soon = false;
    /** Rows handed to the store whose write hasn't settled. */
    private pending = 0;
    private dropped = 0;
    private readonly log: (line: string) => void;
    private readonly flushMs: number;
    private readonly batch: number;
    private readonly maxQueued: number;
    private readonly now: () => number;

    constructor(
        private store: DataQueryRunStore,
        options: DataQueryRecorderOptions = {},
    ) {
        this.log = options.log ?? (() => undefined);
        this.flushMs = options.flushMs ?? 2_000;
        this.batch = options.batch ?? 500;
        this.maxQueued = options.maxQueued ?? 10_000;
        this.now = options.now ?? Date.now;
    }

    /** Never throws: a timing that can't be kept is dropped, never the query. */
    record(run: DataQueryRun) {
        try {
            if (run.cached) {
                this.tally(run);
            } else {
                if (this.held() >= this.maxQueued) {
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
            // Tallies of the running minute wait for it to end, so only runs fill a batch.
            this.schedule(this.rows.length >= this.batch);
        } catch {
            this.dropped += 1;
        }
    }

    /** Hands what is queued to the store now: the runs, and the tallies of minutes that are over. */
    flush() {
        this.write(false);
    }

    /** Stops the timer, writing everything queued, the running minute's tallies too. */
    close() {
        this.write(true);
    }

    private write(all: boolean) {
        if (this.timer) {
            clearTimeout(this.timer);
            this.timer = undefined;
        }
        this.soon = false;
        const open = Math.floor(this.now() / MINUTE) * MINUTE;
        const done: DataQueryRunRow[] = [];
        for (const [key, tally] of this.tallies) {
            if (all || tally.startedAt < open) {
                done.push(tally);
                this.tallies.delete(key);
            }
        }
        const rows = [...this.rows, ...done];
        this.rows = [];
        if (this.tallies.size) {
            this.schedule(false);
        }
        if (this.dropped) {
            this.log(`data query timings: dropped ${this.dropped} while writes fell behind`);
            this.dropped = 0;
        }
        if (!rows.length) {
            return;
        }
        const failed = (error: unknown) =>
            this.log(
                `data query timings: writing ${rows.length} failed (${error instanceof Error ? error.name : 'unknown'})`,
            );
        this.pending += rows.length;
        const settled = () => {
            this.pending -= rows.length;
        };
        let written: void | Promise<unknown>;
        try {
            written = this.store.append(rows);
        } catch (error) {
            settled();
            failed(error);
            return;
        }
        if (written instanceof Promise) {
            written.then(settled, (error: unknown) => {
                settled();
                failed(error);
            });
        } else {
            settled();
        }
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
        if (this.held() >= this.maxQueued) {
            this.dropped += 1;
            return;
        }
        // The cache's answer took no engine time: none is kept, so it never flatters the percentiles.
        const { errorCode: _none, ...rest } = run;
        this.tallies.set(key, { ...rest, startedAt: minute, readMs: 0, totalMs: 0, outcome: 'ok', runs: 1 });
    }

    private held() {
        return this.rows.length + this.tallies.size + this.pending;
    }

    /** `now`: the batch is full, so the write comes on the next turn of the event loop. */
    private schedule(now: boolean) {
        if (this.timer && (this.soon || !now)) {
            return;
        }
        if (this.timer) {
            clearTimeout(this.timer);
        }
        this.soon = now;
        this.timer = setTimeout(
            () => {
                this.timer = undefined;
                this.flush();
            },
            now ? 0 : this.flushMs,
        );
        this.timer.unref?.();
    }
}
