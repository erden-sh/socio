import { existsSync, statSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

import { datasetBusy } from '@socio/foundation/dataspace/dataset-busy';

import { ALONE_MS, type AloneResult, type DatasetDoors } from './doors.js';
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
     * The most that is ever brought in while the door is shut: about 50 ms.
     * More than this is left while a read that began before it goes on, and
     * then the door stays open, or opens again.
     */
    restBytes: number;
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
    restBytes: 16 * MB,
    lastBytes: 256 * MB,
    lastWaitMs: 10_000,
    pauseMs: 1_000,
};

export type JournalMode = 'wal' | 'delete';

/** The bytes of a dataset's `-wal`; 0 without one. */
export const walBytes = (path: string) => statSync(`${path}-wal`, { throwIfNoEntry: false })?.size ?? 0;

/** For the lock the last connection out of a file in WAL mode holds for a moment as it closes. */
export const LOCK_MS = 250;
/** How long someone who needs a dataset in one file waits for that, their turn and the door included. */
const LEAVE_MS = 60_000;
/** Between two tries to switch a dataset someone was in: at first, and at most. */
const PAUSE_MS = { first: 60_000, most: 60 * 60_000 };

export const journalModeOf = (db: DatabaseSync) =>
    (db.prepare('PRAGMA journal_mode').get() as { journal_mode: string }).journal_mode as JournalMode;

/**
 * Has a dataset's file use WAL from now on, if that can be done at this
 * moment: nobody else may be in the file. Never waits, and leaves the
 * connection without a busy timeout. The mode it is in now. The way back is
 * for another process only (`WalKeeper.leave`): it brings the `-wal` in.
 *
 * A file with two names (a transfer links it, for a moment) stays with its
 * rollback journal: each name would get a `-wal` of its own, and the two
 * would damage the dataset.
 */
export function enterWal(db: DatabaseSync, path: string): JournalMode {
    const oneName = () => statSync(path).nlink === 1;
    db.exec('PRAGMA busy_timeout=0');
    const now = journalModeOf(db);
    if (now === 'wal' || !oneName()) {
        return now;
    }
    try {
        db.exec('PRAGMA journal_mode=WAL');
        if (!oneName()) {
            // Got its second name in between: back at once, with nothing written yet.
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

/** What another process is to do with a dataset's `-wal` (`QueryRunner.checkpoint`). */
export interface CheckpointJob {
    path: string;
    /** How long it may try the last step, which needs others out of the way. */
    waitMs: number;
    /** That step is only tried once no more than this is left to bring in: nobody can write during it. */
    restBytes: number;
    /** The door is shut: with more than `restBytes` left it does nothing at all, and says so. */
    shut?: boolean;
    /** Takes the file out of WAL mode as its last step, instead of starting the `-wal` afresh. */
    leave?: boolean;
}
/** How that went: the bytes not yet in the dataset (`Infinity`: not known), and whether it left WAL. */
export interface CheckpointResult {
    left: number;
    single: boolean;
}
/** Another process does it; a signal that aborts stops it. */
type Checkpoint = (job: CheckpointJob, signal: AbortSignal) => Promise<CheckpointResult>;

/** Resolves after a while, or at once when the signal aborts. */
const pause = (ms: number, signal: AbortSignal) =>
    new Promise<void>((resolve) => {
        const end = () => {
            clearTimeout(timer);
            signal.removeEventListener('abort', end);
            resolve();
        };
        const timer = setTimeout(end, signal.aborted ? 0 : ms).unref();
        signal.addEventListener('abort', end, { once: true });
    });

/**
 * Everything that brings a `-wal` in or changes how a dataset is written.
 *
 * SQLite brings the whole `-wal` in when the last connection to a dataset
 * closes, on that thread. So the server's writing connections close here:
 * while the `-wal` is large a read-only one stays open, until another process
 * has brought it in. No other is the last then, and SQLite never brings
 * anything in for a read-only one, whenever it closes.
 *
 * Nor does it ever take a file out of WAL, which brings everything in too,
 * whatever its size was a moment before: another process does (`leave`).
 *
 * One such job runs at a time on the server, beside the query processes, and
 * shuts the dataset's door (`DatasetDoors.alone`) only once it has its turn.
 */
export class WalKeeper {
    private readonly kept = new Map<string, { guard: DatabaseSync; stop: AbortController }>();
    private readonly pauses = new Map<string, { until: number; ms: number }>();
    private readonly switching = new Set<string>();
    private last: Promise<unknown> = Promise.resolve();
    private process: Promise<unknown> = Promise.resolve();
    /** The datasets someone needs in one file now, and how many do. */
    private readonly out = new Map<string, number>();
    private readonly ended = new AbortController();
    /** Told once when a `-wal` reached `lastBytes`: whoever holds it keeps others from writing. */
    onFull?: (path: string) => void;

    constructor(
        private readonly doors: DatasetDoors,
        private readonly checkpoint: Checkpoint,
        readonly limits: WalLimits = WAL_LIMITS,
    ) {}

    private get closed() {
        return this.ended.signal.aborted;
    }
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
        this.ended.abort();
        for (const path of [...this.kept.keys()]) {
            this.release(path);
        }
    }

    /** Has the other process do it; remembers it until it is gone. */
    private elsewhere(job: CheckpointJob, signal: AbortSignal) {
        const result = this.checkpoint(job, signal);
        this.process = result.catch(() => undefined);
        return result;
    }
    /**
     * `work`, once every job of this kind before it has ended. A caller whose
     * signal aborts waits no longer, and work that hasn't started never does.
     */
    private inTurn<T>(work: () => Promise<T>, signal: AbortSignal): Promise<T | undefined> {
        const turn = this.last.then(() => (signal.aborted ? undefined : work()));
        // The next one waits for the work itself, not for its caller, and for a process that was only told to stop.
        this.last = turn.catch(() => undefined).then(() => this.process);
        return new Promise((resolve, reject) => {
            const over = () => resolve(undefined);
            signal.addEventListener('abort', over, { once: true });
            void turn.then(resolve, reject).finally(() => signal.removeEventListener('abort', over));
        });
    }
    private async bringIn(path: string) {
        const kept = this.kept.get(path)!;
        const { signal } = kept.stop;
        const { firmBytes, restBytes, lastWaitMs, pauseMs } = this.limits;
        let told = false;
        while (!signal.aborted && this.large(path)) {
            // A put-off try made new reads wait for nothing: longer until the next one.
            let rest = pauseMs;
            await this.inTurn(async () => {
                // A process that moves tables has it: later.
                if (this.doors.has(path)) {
                    return;
                }
                if (this.full(path)) {
                    if (!told) {
                        told = true;
                        this.onFull?.(path);
                    }
                    // Nobody writes to it anyway: then it may bring everything in as its last step.
                    const all = { path, waitMs: lastWaitMs, restBytes: Number.MAX_SAFE_INTEGER };
                    await this.elsewhere(all, signal);
                }
                if (walBytes(path) < firmBytes) {
                    await this.elsewhere({ path, waitMs: 0, restBytes }, signal);
                } else if (await this.lastStep(path, false, signal)) {
                    rest *= 5;
                }
            }, signal).catch(() => undefined);
            if (!signal.aborted && this.large(path)) {
                await pause(rest, signal);
            }
        }
        if (this.kept.get(path) === kept) {
            this.release(path);
        }
    }

    /**
     * The one way to a last step that needs the dataset for itself: starts
     * the `-wal` afresh, or takes the file out of WAL (`leave`). Beside reads
     * and writes first, which may be all it takes. The door is shut only when
     * no more than `restBytes` is left then, and as writes go on until the
     * last job inside has ended, the process looks again before it brings
     * anything in: if it is more by now, the door opens at once. Undefined
     * when it was never shut.
     */
    private async lastStep(path: string, leave: boolean, signal: AbortSignal): Promise<AloneResult | undefined> {
        const { restBytes } = this.limits;
        const go = async (how: { waitMs: number; shut?: boolean }, over: AbortSignal) => {
            if (leave) {
                // The connection that keeps the server from bringing a `-wal` in is in the file too.
                this.release(path);
            }
            const { left, single } = await this.elsewhere({ path, restBytes, leave, ...how }, over);
            if (leave && !single) {
                this.tend(path);
            }
            return { left, done: leave ? single : !this.large(path) };
        };
        const beside = await go({ waitMs: 0 }, signal);
        if (beside.done) {
            return 'done';
        }
        if (signal.aborted || beside.left > restBytes) {
            return undefined;
        }
        const grown = new AbortController();
        const work = async (over: AbortSignal) => {
            const { left, done } = await go({ waitMs: leave ? ALONE_MS : 100, shut: true }, over);
            // Infinity: it couldn't tell, as somebody was in the way for a moment.
            if (left > restBytes && left !== Infinity) {
                grown.abort();
            }
            return done;
        };
        return this.doors.alone(path, work, AbortSignal.any([signal, grown.signal]));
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
        // Someone needs it in one file: they see to it themselves. Asked again when the reads before it have ended.
        let kept = false;
        const enter = () => {
            kept = this.out.has(path);
            if (kept) {
                return true;
            }
            const db = openToWrite(path);
            try {
                return enterWal(db, path) === 'wal';
            } finally {
                this.close(db, path);
            }
        };
        const { signal } = this.ended;
        try {
            const result = await this.inTurn(async () => {
                if (this.out.has(path)) {
                    kept = true;
                    return 'inUse';
                }
                return to === 'wal'
                    ? this.doors.alone(path, enter, signal)
                    : ((await this.lastStep(path, true, signal)) ?? 'inUse');
            }, signal);
            if (!result || kept) {
                return undefined;
            }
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
     * Whether a dataset's file is in WAL mode, which says nothing of whether
     * it has a `-wal` now. Undefined while someone has the whole file.
     */
    inWal(path: string) {
        // One that was deleted or moved has nothing to leave.
        if (!existsSync(path)) {
            return false;
        }
        const db = new DatabaseSync(path, { readOnly: true, allowExtension: false });
        try {
            return journalModeOf(db) === 'wal';
        } catch (error) {
            if (busy(error)) {
                return undefined;
            }
            throw error;
        } finally {
            db.close();
        }
    }
    /** Whether someone needs a dataset in one file now, so this server's writes leave it out of WAL. */
    keptOut(path: string) {
        return this.out.has(path);
    }
    private keepOut(path: string) {
        this.out.set(path, (this.out.get(path) ?? 0) + 1);
        let mine = true;
        return () => {
            if (mine) {
                mine = false;
                const others = this.out.get(path)! - 1;
                if (others) {
                    this.out.set(path, others);
                } else {
                    this.out.delete(path);
                }
            }
        };
    }
    /**
     * Takes a dataset out of WAL mode, whatever the setting, and asks the file
     * afterward, with a new connection. It goes on trying until the signal
     * aborts, which covers its turn, the door and the work: then `inUse`.
     */
    async leave(path: string, signal = AbortSignal.timeout(LEAVE_MS)): Promise<'single' | 'switched' | 'inUse'> {
        const over = AbortSignal.any([signal, this.ended.signal]);
        const letGo = this.keepOut(path);
        let was = false;
        try {
            for (;;) {
                const now = this.inWal(path);
                if (now === false) {
                    return was ? 'switched' : 'single';
                }
                was ||= now === true;
                if (over.aborted) {
                    return 'inUse';
                }
                if (now) {
                    await this.inTurn(async () => {
                        // Not while a process that moves tables has it.
                        if (!this.doors.has(path) && existsSync(path)) {
                            await this.lastStep(path, true, over);
                        }
                    }, over);
                }
                if (this.inWal(path) !== false) {
                    await pause(this.limits.pauseMs, over);
                }
            }
        } finally {
            letGo();
        }
    }
    /**
     * A dataset in one file, for a caller that moves or links it next: out of
     * WAL (`leave`), and this server's writes keep it out until the caller
     * lets go. Refused as busy when that takes longer than the signal allows.
     */
    async single(path: string, signal?: AbortSignal): Promise<() => void> {
        const letGo = this.keepOut(path);
        try {
            if ((await this.leave(path, signal)) === 'inUse') {
                throw datasetBusy();
            }
            return letGo;
        } catch (error) {
            letGo();
            throw error;
        }
    }
}
