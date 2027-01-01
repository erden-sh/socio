import { existsSync } from 'node:fs';

import { DataError } from '@socio/foundation/dataspace/data-error';
import { datasetBusy } from '@socio/foundation/dataspace/dataset-busy';

/**
 * A registered dataset whose file isn't on disk (CB-340: a volume move left
 * the files behind, and writes made empty ones in their place). Nothing is
 * read or written; the message doesn't show the server's path.
 */
export class DatasetFileMissingError extends DataError {
    readonly code = 'dataspace.dataset_file_missing';
    constructor(readonly path: string) {
        super(
            "This dataset's file is missing on the server, so it can't be read or written. Ask an admin to restore it.",
            503,
        );
        this.name = 'DatasetFileMissingError';
    }
}

/** What a job in a process of its own does with which dataset, and until when it may take (a `performance.now()` time). */
export interface Visit {
    path: string;
    writes: boolean;
    until: number;
}

/** A job inside that may take longer than this is never waited for. */
export const LONG_VISIT_MS = 15_000;
/** What work that needs a dataset for itself has, once the jobs inside have ended. */
export const ALONE_MS = 1_000;
/** Between two tries, while someone who doesn't ask here (a backup, an export) is still in the file. */
const RETRY_MS = 10;

/** How `alone` ended: done, or put off because of a job inside that may take long, or someone else. */
export type AloneResult = 'done' | 'long' | 'inUse';

interface Door {
    inside: Set<Visit>;
    shut: boolean;
    holds: number;
    /** Holds that wait for it to open. */
    next: Array<() => void>;
    /** Told when somebody leaves. */
    left: () => void;
}

/**
 * One door per dataset (analytics-85). Every job the server runs in a process
 * of its own asks here at the moment it starts (`QueryRunner.take`), in the
 * same step that gives it a free process, so the door knows who is inside and
 * until when at most. While it is shut, for work that needs the dataset for
 * itself (`alone`), jobs wait outside, within their own time limit.
 *
 * A process that moves tables holds a dataset (`hold`, analytics-90): nobody
 * else writes to it meanwhile, and reads go on. A hold and `alone` never go
 * together, whichever comes first.
 */
export class DatasetDoors {
    private readonly doors = new Map<string, Door>();
    /** `opened`: a dataset can be entered again. */
    constructor(private readonly opened: () => void = () => {}) {}

    private door(path: string): Door {
        let door = this.doors.get(path);
        if (!door) {
            door = { inside: new Set(), shut: false, holds: 0, next: [], left: () => {} };
            this.doors.set(path, door);
        }
        return door;
    }
    /** Forgets a door nobody uses. */
    private tidy(path: string, door: Door) {
        if (!door.inside.size && !door.shut && !door.holds) {
            this.doors.delete(path);
        }
    }

    /** Whether a job may start now; false while the door is shut. Throws when it can't start at all: the file is gone, or held. */
    admits({ path, writes }: Visit) {
        if (!existsSync(path)) {
            throw new DatasetFileMissingError(path);
        }
        if (writes && this.has(path)) {
            throw datasetBusy();
        }
        return !this.shut(path);
    }
    shut(path: string) {
        return !!this.doors.get(path)?.shut;
    }
    /** Lets a job in that `admits` allowed in this same step; what it returns lets it out, once. */
    enter(visit: Visit): () => void {
        const door = this.door(visit.path);
        door.inside.add(visit);
        return () => {
            if (door.inside.delete(visit)) {
                door.left();
                this.tidy(visit.path, door);
            }
        };
    }

    /** Whether a process holds a dataset: nothing else writes to it. */
    has(path: string) {
        return !!this.doors.get(path)?.holds;
    }
    /**
     * Holds a dataset, at once unless the door is shut. Then it does as soon as
     * that opens, before anybody else gets in: after `LONG_VISIT_MS` and
     * `ALONE_MS` at most. What it returns lets go of it, once.
     */
    async hold(path: string): Promise<() => void> {
        const door = this.door(path);
        if (door.shut) {
            // Whoever opens the door counts it, in that same step.
            await new Promise<void>((resolve) => door.next.push(resolve));
        } else {
            door.holds++;
        }
        let mine = true;
        return () => {
            if (mine) {
                mine = false;
                door.holds--;
                this.tidy(path, door);
            }
        };
    }

    /**
     * Does `work` (true: done) with no job in the dataset. The door is shut
     * for no longer than the jobs inside may still take and `ALONE_MS`: past
     * that the signal aborts, and nobody waits for `work` any more. It isn't
     * shut at all for a job inside that may take long. `stop`: it opens at once.
     */
    async alone(
        path: string,
        work: (signal: AbortSignal) => boolean | Promise<boolean>,
        stop?: AbortSignal,
    ): Promise<AloneResult> {
        const door = this.door(path);
        if (door.shut || door.holds || stop?.aborted) {
            this.tidy(path, door);
            return 'inUse';
        }
        const now = performance.now();
        const last = Math.max(now, ...[...door.inside].map(({ until }) => until));
        if (last - now > LONG_VISIT_MS) {
            return 'long';
        }
        door.shut = true;
        const end = new AbortController();
        const { signal } = end;
        const over = new Promise<false>((resolve) => signal.addEventListener('abort', () => resolve(false)));
        const cut = () => end.abort();
        stop?.addEventListener('abort', cut, { once: true });
        let timer = setTimeout(cut, last - now + ALONE_MS);
        try {
            while (door.inside.size && !signal.aborted) {
                await Promise.race([new Promise<void>((resolve) => (door.left = resolve)), over]);
            }
            // Those inside ended sooner than they had to: the work still has no longer than its own time.
            clearTimeout(timer);
            timer = setTimeout(cut, Math.min(ALONE_MS, last + ALONE_MS - performance.now()));
            while (!signal.aborted) {
                if (await Promise.race([work(signal), over])) {
                    return 'done';
                }
                await Promise.race([new Promise((resolve) => setTimeout(resolve, RETRY_MS)), over]);
            }
            return 'inUse';
        } finally {
            clearTimeout(timer);
            stop?.removeEventListener('abort', cut);
            end.abort();
            door.left = () => {};
            door.shut = false;
            door.holds += door.next.length;
            door.next.splice(0).forEach((held) => held());
            this.tidy(path, door);
            this.opened();
        }
    }
}
