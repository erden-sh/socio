/**
 * The health check's snapshot (CB-318): what `/healthz` reports beyond
 * liveness, loaded off the request path and served from memory.
 *
 * `/healthz` is the container's liveness check. It used to read the
 * database on every call; while a new version backed up and migrated the
 * shared file at an upgrade, those reads waited on its lock on the main
 * thread, the check timed out, and Docker stopped the old task before the
 * new one listened. Now a call only reads this snapshot. A call that finds
 * it older than `refreshMs` schedules a reload after it answers; one runs
 * at a time, and none while `free` says the database would make it wait.
 * A reload runs through `run`, which gives its statements no busy wait,
 * so a lock taken after `free` answered fails it at once rather than
 * blocking the thread; one that ends with the database busy is dropped,
 * since its sources may have hidden a failed read. Either way the old
 * details stay. Past `staleMs` the snapshot is not served at all: the
 * check still answers, without the details.
 *
 * What a reload scans (tables that can be large, the dataset files, the
 * Litestream replica) is read first, off the main thread, by `prepare`
 * (CB-318: the reload's synchronous scans stalled the server for seconds);
 * `load` then reads what is left, from memory and point reads.
 */

/** How often a call to `/healthz` reloads the details. */
export const HEALTH_REFRESH_MS = 10_000;
/** How old the details may be and still be served. */
export const HEALTH_STALE_MS = 60_000;

/**
 * The snapshot as a call finds it: `fresh` with the details, `stale` once
 * they are older than the bound, `pending` before the first load.
 */
export type SnapshotRead<T> = { state: 'fresh'; value: T } | { state: 'stale' | 'pending' };

export interface HealthSnapshotOptions<T, P = void> {
    /**
     * Reads what the details need off the main thread (workers, async file
     * reads), before `load`, and outside `run`: it takes real time, which
     * `run`'s short busy timeout must not span.
     */
    prepare?: () => Promise<P>;
    /** Loads the details from what `prepare` read; may read the database. */
    load: (prepared: P) => Promise<T>;
    /** Whether a load may run now without waiting on a lock (`readsWithoutWaiting`); always by default. */
    free?: () => boolean;
    /** How a load runs (`withBusyTimeout` at 0 on the shared connection); as it is by default. */
    run?: <R>(load: () => Promise<R>) => Promise<R>;
    refreshMs?: number;
    staleMs?: number;
    now?: () => number;
    /** Runs a reload after the current call (tests: by hand). */
    defer?: (run: () => void) => void;
    log?: (line: string) => void;
}

/** After the call that asked: off its path, and never holding the process open. */
const later = (run: () => void) => {
    setTimeout(run, 0).unref();
};

export class HealthSnapshot<T, P = void> {
    private value: T | undefined;
    /** When the details served were read (the start of their load). */
    private at: number | undefined;
    private running: Promise<boolean> | undefined;
    private scheduled = false;
    private failing = false;

    constructor(private readonly options: HealthSnapshotOptions<T, P>) {}

    private now() {
        return this.options.now?.() ?? Date.now();
    }

    /** The details if fresh; schedules a reload when they are due. Memory only. */
    read(): SnapshotRead<T> {
        const age = this.at === undefined ? Infinity : this.now() - this.at;
        if (age >= (this.options.refreshMs ?? HEALTH_REFRESH_MS) && !this.running && !this.scheduled) {
            this.scheduled = true;
            (this.options.defer ?? later)(() => {
                this.scheduled = false;
                void this.refresh();
            });
        }
        if (this.at === undefined) {
            return { state: 'pending' };
        }
        if (age > (this.options.staleMs ?? HEALTH_STALE_MS)) {
            return { state: 'stale' };
        }
        return { state: 'fresh', value: this.value as T };
    }

    /**
     * Reloads the details unless one is running (that one's promise) or the
     * database is busy; whether they were reloaded. A failed load keeps the
     * old details, which go stale.
     */
    refresh(): Promise<boolean> {
        return (this.running ??= this.load().finally(() => {
            this.running = undefined;
        }));
    }

    private async load(): Promise<boolean> {
        if (this.options.free && !this.options.free()) {
            return false;
        }
        const started = this.now();
        try {
            const { load, prepare, run } = this.options;
            const prepared = (prepare ? await prepare() : undefined) as P;
            const value = await (run ? run(() => load(prepared)) : load(prepared));
            // Busy again by the end: a source may have swallowed a failed read.
            if (this.options.free && !this.options.free()) {
                return false;
            }
            this.value = value;
            this.at = started;
            this.failing = false;
            return true;
        } catch (error) {
            if (!this.failing) {
                (this.options.log ?? console.warn)(
                    `Health: could not read the status details (${error instanceof Error ? error.message : String(error)}); /healthz answers without them once they are stale.`,
                );
            }
            this.failing = true;
            return false;
        }
    }
}
