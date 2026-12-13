import { Worker } from 'node:worker_threads';

/**
 * Reads of SQLite files in a worker thread (CB-318), for status the server
 * gathers in the background (the `/healthz` details): a scan of a large
 * table, or of many small database files, would otherwise hold the main
 * thread for as long as it takes. Each read opens its file read-only with
 * no busy timeout, so one that meets a lock fails at once rather than
 * waiting, then closes it.
 *
 * One worker for the process, started at the first read and stopped when
 * idle (it never keeps the process alive); reads run one at a time, in
 * order. Answers must be small: they are copied back to the main thread.
 */

/** The worker's code: `node:sqlite` only, nothing of the server. */
const READ_WORKER = `
const { parentPort } = require('node:worker_threads');
const { DatabaseSync } = require('node:sqlite');
parentPort.on('message', ({ id, path, sql, params }) => {
  let db;
  try {
    db = new DatabaseSync(path, { readOnly: true, timeout: 0 });
    parentPort.postMessage({ id, rows: db.prepare(sql).all(...params) });
  } catch (error) {
    parentPort.postMessage({ id, error: { message: String(error && error.message || error), errcode: error && error.errcode } });
  } finally {
    try { db && db.close(); } catch {}
  }
});`;

/** A read that failed in the worker: SQLite's message and code, when it had one. */
export class ReadApartError extends Error {
    constructor(
        message: string,
        readonly errcode?: number,
    ) {
        super(message);
        this.name = 'ReadApartError';
    }
}

interface Pending {
    resolve: (rows: Array<Record<string, unknown>>) => void;
    reject: (error: Error) => void;
}

let worker: Worker | undefined;
let nextId = 0;
const pending = new Map<number, Pending>();

function failAll(error: Error) {
    for (const waiting of pending.values()) {
        waiting.reject(error);
    }
    pending.clear();
}

function spawn() {
    const started = new Worker(READ_WORKER, { eval: true, execArgv: [], env: {} });
    started.unref();
    started.on(
        'message',
        (answer: {
            id: number;
            rows?: Array<Record<string, unknown>>;
            error?: { message: string; errcode?: number };
        }) => {
            const waiting = pending.get(answer.id);
            pending.delete(answer.id);
            if (!pending.size) {
                started.unref();
            }
            if (!waiting) {
                return;
            }
            if (answer.error) {
                waiting.reject(new ReadApartError(answer.error.message, answer.error.errcode));
            } else {
                waiting.resolve(answer.rows ?? []);
            }
        },
    );
    const lost = (reason: string) => {
        // A worker already replaced or stopped has no reads of its own left.
        if (worker === started) {
            worker = undefined;
            failAll(new ReadApartError(reason));
        }
    };
    started.on('error', (error: Error) => lost(`The read worker failed: ${error.message}`));
    started.on('exit', (code) => lost(`The read worker stopped (exit code ${code}).`));
    return started;
}

/**
 * The rows `sql` answers on the database file at `path`, read in the
 * worker. Rejects with `ReadApartError` when the file can't be opened or
 * read (a lock included: there is no busy wait).
 */
export function readApart<Row = Record<string, unknown>>(
    path: string,
    sql: string,
    params: ReadonlyArray<string | number | null> = [],
): Promise<Row[]> {
    worker ??= spawn();
    const id = nextId++;
    const current = worker;
    return new Promise<Row[]>((resolve, reject) => {
        pending.set(id, { resolve: resolve as Pending['resolve'], reject });
        // Waiting on an answer keeps the process alive, as any I/O does.
        current.ref();
        current.postMessage({ id, path, sql, params });
    });
}

/** Stops the worker (tests, shutdown); reads waiting fail. */
export async function stopReadApart() {
    const stopping = worker;
    worker = undefined;
    failAll(new ReadApartError('The read worker was stopped.'));
    await stopping?.terminate();
}
