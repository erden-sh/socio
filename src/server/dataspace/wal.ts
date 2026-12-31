import { existsSync, statSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

import type { DatasetDoors } from './doors.js';
import { busy, openToWrite } from './one-file.js';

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
     * read uses it: the dataset's door is shut for that last step.
     */
    firmBytes: number;
    /**
     * The last resort, when long reads (never waited for) keep it in use:
     * from here on new writes are refused as busy, at once, until it is
     * started afresh. Each write and batch looks at the size once it holds the
     * file's write lock, so it never grows past this by more than one of them.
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

/** The bytes of a dataset's `-wal`; 0 without one. */
export const walBytes = (path: string) => statSync(`${path}-wal`, { throwIfNoEntry: false })?.size ?? 0;

/** For the lock the last connection out of a file in WAL mode holds for a moment as it closes. */
export const LOCK_MS = 250;
/** How long someone who needs a dataset in one file waits for its `-wal`, the wait for its turn included. */
const LEAVE_MS = 60_000;
/** Between two tries to switch a dataset someone was in: at first, and at most. */
const PAUSE_MS = { first: 60_000, most: 60 * 60_000 };

export const journalModeOf = (db: DatabaseSync) =>
    (db.prepare('PRAGMA journal_mode').get() as { journal_mode: string }).journal_mode as JournalMode;

/**
 * Switches a dataset's file between WAL and a rollback journal, if that can
 * be done at this moment: nobody else may be in the file. Never waits, and
 * leaves the connection without a busy timeout. The mode it is in now.
 *
 * A file with two names (a transfer links it, for a moment) stays with its
 * rollback journal: each name would get a `-wal` of its own, and the two
 * would damage the dataset.
 */
export function switchJournal(db: DatabaseSync, path: string, want: JournalMode): JournalMode {
    const oneName = () => statSync(path).nlink === 1;
    db.exec('PRAGMA busy_timeout=0');
    const now = journalModeOf(db);
    if (now === want || (want === 'wal' && !oneName())) {
        return now;
    }
    try {
        db.exec(`PRAGMA journal_mode=${want.toUpperCase()}`);
        if (want === 'wal' && !oneName()) {
            db.exec('PRAGMA journal_mode=DELETE');
        }
        return journalModeOf(db);
    } catch (error) {
        if (busy(error)) {
            return now;
        }
        throw error;
    }
}

/** How a try to switch a dataset ended: done, or put off because of a job that may take long, or someone else in it. */
export type SwitchResult = 'switched' | 'long' | 'inUse';

/** Another process brings a `-wal` in (`QueryRunner.checkpoint`); a signal that aborts stops it. */
type Checkpoint = (path: string, waitMs: number, signal: AbortSignal) => Promise<void>;

/**
 * Everything that brings a `-wal` in or changes how a dataset is written.
 *
 * SQLite brings the whole `-wal` in when the last connection to a dataset
 * closes, on that thread. So the server's writing connections close here:
 * while the `-wal` is large a read-only one stays open, until another process
 * has brought it in. No other is the last then, and SQLite never brings
 * anything in for a read-only one, whenever it closes.
 *
 * One such job runs at a time on the server, beside the query processes, and
 * shuts the dataset's door (`DatasetDoors.alone`) only once it has its turn.
 */
export class WalKeeper {
    private readonly kept = new Map<string, { guard: DatabaseSync; stop: AbortController }>();
    private readonly pauses = new Map<string, { until: number; ms: number }>();
    private readonly switching = new Set<string>();
    private last: Promise<unknown> = Promise.resolve();
    private closed = false;
    /** Told once when a `-wal` reached `lastBytes`: whoever holds it keeps others from writing. */
    onFull?: (path: string) => void;

    constructor(
        private readonly doors: DatasetDoors,
        private readonly checkpoint: Checkpoint,
        readonly limits: WalLimits = WAL_LIMITS,
    ) {}

    /** Whether a dataset's `-wal` is too large for one more write. */
    full(path: string) {
        return walBytes(path) >= this.limits.lastBytes;
    }
    /** Whether it is too large to be brought in on the server's own thread. */
    large(path: string) {
        return walBytes(path) >= this.limits.softBytes;
    }

    /** Closes a connection of the server's that may have written. */
    close(db: DatabaseSync, path: string) {
        try {
            this.tend(path);
        } finally {
            db.close();
            if (this.closed) {
                this.release(path);
            }
        }
    }
    /** Has a large `-wal` brought in by another process: after a write here, or in a process of its own. */
    tend(path: string) {
        if (this.kept.has(path) || !this.large(path)) {
            return;
        }
        const guard = new DatabaseSync(path, { readOnly: true, allowExtension: false });
        try {
            guard.exec(`PRAGMA busy_timeout=${LOCK_MS}`);
            // Only from its first read on is it in the file.
            guard.prepare('SELECT count(*) FROM sqlite_master').get();
        } catch {
            // The next write tries again.
            guard.close();
            return;
        }
        this.kept.set(path, { guard, stop: new AbortController() });
        if (!this.closed) {
            void this.bringIn(path);
        }
    }
    /** Leaves a dataset's file at once, and stops what brings its `-wal` in: it is about to move, switch or go. */
    release(path: string) {
        const kept = this.kept.get(path);
        this.kept.delete(path);
        kept?.stop.abort();
        kept?.guard.close();
    }
    /** Nothing more runs; what is left in a `-wal` stays there until a later write has it brought in. */
    stop() {
        this.closed = true;
        for (const path of [...this.kept.keys()]) {
            this.release(path);
        }
    }

    /** `work`, once every job of this kind before it has ended. */
    private inTurn<T>(work: () => Promise<T>): Promise<T> {
        const turn = this.last.then(work);
        this.last = turn.catch(() => undefined);
        return turn;
    }
    private async bringIn(path: string) {
        const kept = this.kept.get(path)!;
        const { signal } = kept.stop;
        let told = false;
        while (!signal.aborted && this.large(path)) {
            // A put-off try made new reads wait for nothing: longer until the next one.
            let pause = this.limits.pauseMs;
            await this.inTurn(async () => {
                // A process that moves tables has it: later.
                if (signal.aborted || this.doors.has(path)) {
                    return;
                }
                if (this.full(path) && !told) {
                    told = true;
                    this.onFull?.(path);
                }
                await this.checkpoint(path, this.full(path) ? this.limits.lastWaitMs : 0, signal);
                // Its pages are in the dataset now, or most: only the rest is left to do while the door is shut.
                if (!signal.aborted && walBytes(path) >= this.limits.firmBytes) {
                    pause *= 5;
                    await this.doors.alone(path, async (over) => {
                        await this.checkpoint(path, 100, AbortSignal.any([over, signal]));
                        return !this.large(path);
                    });
                }
            }).catch(() => undefined);
            if (!signal.aborted && this.large(path)) {
                await new Promise((resolve) => setTimeout(resolve, pause).unref());
            }
        }
        if (this.kept.get(path) === kept) {
            this.release(path);
        }
    }

    /** Brings a large `-wal` in, or tries to, for a caller that needs the dataset in one file next. */
    async shrink(path: string, signal = AbortSignal.timeout(LEAVE_MS)) {
        if (this.large(path)) {
            await this.inTurn(async () => {
                if (!signal.aborted && this.large(path)) {
                    await this.checkpoint(path, 0, signal);
                }
            }).catch(() => undefined);
        }
    }
    /**
     * Whether a dataset's file has the journal `to`; switches it if nobody is
     * in it now. Never with a large `-wal`, which this thread would bring in.
     */
    private switched(path: string, to: JournalMode) {
        if (this.large(path)) {
            this.tend(path);
            return false;
        }
        this.release(path);
        const db = openToWrite(path);
        try {
            return switchJournal(db, path, to) === to;
        } catch (error) {
            if (busy(error)) {
                return false;
            }
            throw error;
        } finally {
            db.close();
        }
    }
    /**
     * Switches a dataset someone was in at its last write, when its turn comes.
     * Undefined when that is under way or was put off a short while ago: each
     * pause is twice the last.
     */
    async switchSoon(path: string, to: JournalMode): Promise<SwitchResult | undefined> {
        const last = this.pauses.get(path);
        // A large `-wal` first; a later write comes back to this.
        if (this.switching.has(path) || (last && last.until > Date.now()) || this.large(path) || this.closed) {
            return undefined;
        }
        this.switching.add(path);
        try {
            const result = await this.inTurn(() => this.doors.alone(path, () => this.switched(path, to)));
            if (result === 'done') {
                this.pauses.delete(path);
                return 'switched';
            }
            const ms = last ? Math.min(last.ms * 2, PAUSE_MS.most) : PAUSE_MS.first;
            this.pauses.set(path, { until: Date.now() + ms, ms });
            return result;
        } finally {
            this.switching.delete(path);
        }
    }
    /** Forgets a dataset that is gone. */
    forget(path: string) {
        this.release(path);
        this.pauses.delete(path);
    }
    /**
     * Takes a dataset out of WAL mode, whatever the setting, and asks the file
     * afterward, with a new connection. `inUse`: someone stayed in it too long.
     */
    async leave(path: string): Promise<'single' | 'switched' | 'inUse'> {
        const inWal = () => {
            // One that was deleted or moved meanwhile has nothing to leave.
            if (!existsSync(path)) {
                return false;
            }
            const db = new DatabaseSync(path, { readOnly: true, allowExtension: false });
            try {
                db.exec(`PRAGMA busy_timeout=${LOCK_MS}`);
                return journalModeOf(db) === 'wal';
            } catch (error) {
                // Someone has the whole file: not known, so not left.
                if (busy(error)) {
                    return undefined;
                }
                throw error;
            } finally {
                db.close();
            }
        };
        if (inWal() === false) {
            return 'single';
        }
        await this.shrink(path);
        return this.inTurn(async () => {
            const leave = () => !existsSync(path) || this.switched(path, 'delete');
            if (!leave()) {
                await this.doors.alone(path, leave);
            }
            return inWal() === false ? 'switched' : 'inUse';
        });
    }
}
