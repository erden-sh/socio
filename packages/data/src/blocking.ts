/**
 * Synchronous work on the main thread that may take long (a wait for
 * SQLite's write lock, say), for the stall line (CB-318): the stall
 * monitor names what blocked the thread, not only the requests that were
 * open then. Cheap: a clock read before and after, and a record only when
 * the work took `RECORD_MS` or more.
 */

/** Work shorter than this is not recorded: it can't explain a stall. */
const RECORD_MS = 50;
/** How many records are kept. */
const KEEP = 20;

interface Blocked {
    label: string;
    start: number;
    end: number;
}

let records: Blocked[] = [];
let clock: () => number = () => Date.now();

/**
 * Runs `work` and, when it held the thread for `RECORD_MS` or more,
 * records it under `label` (for example `write lock wait: claim leader
 * lease`). Returns what `work` returned, and throws what it threw.
 */
export function blocking<T>(label: string, work: () => T): T {
    const start = clock();
    try {
        return work();
    } finally {
        const end = clock();
        if (end - start >= RECORD_MS) {
            records.push({ label, start, end });
            if (records.length > KEEP) {
                records = records.slice(-KEEP);
            }
        }
    }
}

/**
 * The recorded work that overlapped [from, to], oldest first, each as
 * `label (1.2 s)`.
 */
export function blockedDuring(from: number, to: number): string[] {
    return records
        .filter((record) => record.start <= to && record.end >= from)
        .map((record) => `${record.label} (${((record.end - record.start) / 1000).toFixed(1)} s)`);
}

/** Tests: a clock of their own, and no records. */
export function resetBlocking(now: () => number = () => Date.now()) {
    records = [];
    clock = now;
}
