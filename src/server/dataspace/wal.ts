import { statSync } from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';

/*
 * Datasets in SQLite's WAL mode (analytics-85). A write goes into a `-wal`
 * file beside the dataset, so it never waits for a read. Sooner or later
 * those pages go into the dataset itself, and whoever does that waits for the
 * disk: about 3 ms a megabyte. The server's own thread must not, so past a
 * small size a process of its own does it.
 */

const MB = 1024 * 1024;

/** When the `-wal` is brought in, and how. */
export interface WalLimits {
    /** From here on by another process, beside reads and writes. Below, the last connection to close does it: 12 to 15 ms at most. */
    softBytes: number;
    /**
     * From here on it is started afresh, which SQLite can do only when no
     * read uses it: new reads wait until those under way have ended.
     */
    firmBytes: number;
    /**
     * The last resort, when long reads (never waited for) keep it in use:
     * from here on new writes are refused as busy, at once, until it is
     * started afresh. The server looks at the size itself before each write,
     * so it never grows past this by more than one write or batch.
     */
    lastBytes: number;
    /** How long one try then waits for those reads. */
    lastWaitMs: number;
    /** Between two tries, while reads keep it in use. */
    pauseMs: number;
}
export const WAL_LIMITS: WalLimits = {
    softBytes: 4 * MB,
    firmBytes: 64 * MB,
    lastBytes: 256 * MB,
    lastWaitMs: 10_000,
    pauseMs: 1_000,
};

export type JournalMode = 'wal' | 'delete';

const bytes = (path: string) => statSync(path, { throwIfNoEntry: false })?.size ?? 0;
/** The bytes of a dataset's `-wal`; 0 without one. */
export const walBytes = (path: string) => bytes(`${path}-wal`);

/** For the locks someone else holds only for a moment: a file's last connection closing it, or its journal being switched. */
export const LOCK_MS = 250;

export const journalModeOf = (db: DatabaseSync) =>
    (db.prepare('PRAGMA journal_mode').get() as { journal_mode: string }).journal_mode as JournalMode;

/**
 * Switches a dataset's file between WAL and a rollback journal, if that can
 * be done at this moment: nobody else may be in the file. Never waits; the
 * next write tries again. The mode it is in now.
 *
 * A file with two names (a transfer links it, for a moment) stays with its
 * rollback journal: each name would get a `-wal` of its own, and the two
 * would damage the dataset.
 */
export function switchJournal(db: DatabaseSync, path: string, want: JournalMode): JournalMode {
    const oneName = () => statSync(path).nlink === 1;
    const now = journalModeOf(db);
    if (now === want || (want === 'wal' && !oneName())) {
        return now;
    }
    try {
        db.exec(`PRAGMA busy_timeout=0; PRAGMA journal_mode=${want.toUpperCase()}`);
        if (want === 'wal' && !oneName()) {
            db.exec('PRAGMA journal_mode=DELETE');
        }
    } catch {
        // Someone is in it.
    }
    db.exec(`PRAGMA busy_timeout=${LOCK_MS}`);
    return journalModeOf(db);
}

/** A job that may take longer than this is never waited for. */
const LONG_JOB_MS = 15_000;
/** Beside the time limit of the jobs waited for. */
const SPARE_MS = 1_000;
/** For someone in the dataset who isn't one of the jobs here: a backup, an export, an analytical query. */
const OTHERS_MS = 500;
/** Between two tries to switch a dataset: at first, and at most. */
const PAUSE_MS = { first: 60_000, most: 60 * 60_000 };

/** How a try to switch a dataset ended: done, or put off because of a job that may take long, or someone else in it. */
export type SwitchResult = 'switched' | 'long' | 'inUse';

/**
 * The jobs the server has running in each dataset (queries and batches, in
 * processes of their own). A dataset can be switched only while nobody is in
 * it, and on a busy one reads overlap without a gap: `alone` makes that
 * moment, by letting new jobs wait until those under way have ended.
 */
export class DatasetJobs {
    /** Each job's time limit, by dataset. */
    private readonly running = new Map<string, Set<{ limitMs: number }>>();
    private readonly held = new Map<string, Promise<void>>();
    private readonly pauses = new Map<string, { until: number; ms: number }>();

    async run<T>(path: string, limitMs: number, job: () => Promise<T>): Promise<T> {
        while (this.held.has(path)) {
            await this.held.get(path);
        }
        const jobs = this.running.get(path) ?? new Set();
        const entry = { limitMs };
        this.running.set(path, jobs.add(entry));
        try {
            return await job();
        } finally {
            jobs.delete(entry);
            if (!jobs.size) {
                this.running.delete(path);
            }
        }
    }

    /**
     * Does `work` (true: done) with no job in the dataset. New ones wait
     * meanwhile, for no longer than the time limit of those under way and a
     * little; a job that may take long, or someone else, puts it off instead.
     */
    async alone(path: string, work: () => boolean | Promise<boolean>): Promise<SwitchResult> {
        const limits = () => [...(this.running.get(path) ?? [])].map(({ limitMs }) => limitMs);
        const longest = Math.max(0, ...limits());
        if (longest > LONG_JOB_MS) {
            return 'long';
        }
        let open = () => {};
        this.held.set(path, new Promise((resolve) => (open = resolve)));
        try {
            const pause = () => new Promise((resolve) => setTimeout(resolve, 10));
            for (const until = performance.now() + longest + SPARE_MS; this.running.has(path); await pause()) {
                if (performance.now() >= until) {
                    return 'inUse';
                }
            }
            for (const until = performance.now() + OTHERS_MS; !(await work()); await pause()) {
                if (performance.now() >= until) {
                    return 'inUse';
                }
            }
            return 'switched';
        } finally {
            this.held.delete(path);
            open();
        }
    }

    /** `alone`, unless a try is under way or was put off a short while ago; each pause is twice the last. */
    async soon(path: string, work: () => boolean): Promise<SwitchResult | undefined> {
        const last = this.pauses.get(path);
        if (this.held.has(path) || (last && last.until > Date.now())) {
            return undefined;
        }
        const result = await this.alone(path, work);
        if (result === 'switched') {
            this.pauses.delete(path);
        } else {
            const ms = last ? Math.min(last.ms * 2, PAUSE_MS.most) : PAUSE_MS.first;
            this.pauses.set(path, { until: Date.now() + ms, ms });
        }
        return result;
    }
}

/**
 * Closes the server's own writing connections. SQLite brings the whole
 * `-wal` in when the last connection to a dataset closes. When it is large,
 * the connection stays open instead, so none is the last, until another
 * process has done that (`checkpoint`).
 */
export class WalKeeper {
    private readonly kept = new Map<string, DatabaseSync>();
    private closed = false;

    constructor(
        private readonly checkpoint: (path: string, waitMs: number) => Promise<void>,
        private readonly jobs: DatasetJobs,
        private readonly limits: WalLimits = WAL_LIMITS,
    ) {}

    /** Whether a dataset's `-wal` is too large for one more write (`lastBytes`). */
    full(path: string) {
        return walBytes(path) >= this.limits.lastBytes;
    }

    close(db: DatabaseSync, path: string) {
        if (this.closed || this.kept.has(path) || walBytes(path) < this.limits.softBytes) {
            db.close();
            return;
        }
        this.kept.set(path, db);
        void this.bringIn(path);
    }

    /** Lets a dataset's connection go now: its file is about to move or be deleted. */
    release(path: string) {
        const kept = this.kept.get(path);
        this.kept.delete(path);
        kept?.close();
    }

    /** Nothing more runs; what is left in a `-wal` is brought in by a later write. */
    stop() {
        this.closed = true;
        for (const path of [...this.kept.keys()]) {
            this.release(path);
        }
    }

    private async bringIn(path: string) {
        const kept = this.kept.get(path);
        while (kept && this.kept.get(path) === kept && walBytes(path) >= this.limits.softBytes) {
            const size = walBytes(path);
            const small = async (waitMs: number) => {
                await this.checkpoint(path, waitMs);
                return walBytes(path) < this.limits.softBytes;
            };
            let done = false;
            // A put-off try made new reads wait for nothing: longer until the next one.
            let pause = this.limits.pauseMs;
            try {
                if (size >= this.limits.lastBytes) {
                    done = await small(this.limits.lastWaitMs);
                } else if (size >= this.limits.firmBytes) {
                    done = (await this.jobs.alone(path, () => small(100))) === 'switched';
                    pause *= 5;
                } else {
                    done = await small(0);
                }
            } catch {
                // Tried again below; writes go on meanwhile.
            }
            if (!done) {
                await new Promise((resolve) => setTimeout(resolve, pause).unref());
            }
        }
        if (kept && this.kept.get(path) === kept) {
            this.release(path);
        }
    }
}
