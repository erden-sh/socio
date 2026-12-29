/**
 * The line for the analytics process (`./process.ts`), which runs a job or two
 * at a time for the whole workspace. Whoever waits is served in turn, a person
 * at a time, so ten people opening a dashboard each get figures as they come,
 * and one with a large dashboard holds up nobody else.
 *
 * - People come first, then what agents and socios read by themselves. Socio's
 *   own work on a schedule never waits: with no place free it is refused, and
 *   tries again later.
 * - A person's own views and queries come before their dashboards.
 * - Writes share one turn among people's, and wait as long as it takes: nothing
 *   here sends a refused append again. At most `LINE_MAX` of them wait, however
 *   many people do.
 * - A dashboard's read (`patient`) waits until its run gives up. Anything else
 *   is refused at once when `LINE_MAX` of its kind wait, people's or agents',
 *   and after `WAIT_MS` in the line: whoever asked for one thing is told to try
 *   again, rather than left waiting.
 */
import { engineBusy } from '../contract.js';

/** Jobs of a kind that wait, dashboards' reads aside, past which a new one is refused. */
export const LINE_MAX = 16;
/** How long such a one waits at most, a write aside. */
export const WAIT_MS = 30_000;

/** A place in the line. */
export interface Turn {
    /** Whose job it is: each is served in turn. */
    of: string;
    asks: 'person' | 'agent' | 'schedule' | 'write';
    /** A dashboard's read: it waits as long as `signal` lets it. */
    patient?: true;
    /** Takes it out of the line, with the signal's reason; a query that has begun is told to stop. */
    signal?: AbortSignal;
    /** Told that it waits, and that it begins. */
    onWait?(): void;
    onStart?(): void;
}

interface Waiting extends Turn {
    go(): void;
    fail(reason: unknown): void;
}

export class Line {
    private active = 0;
    private places = 1;
    private waiting: Waiting[] = [];
    /** When each was last served, as a count: the lowest is next. Forgotten once nobody waits. */
    private served = new Map<string, number>();
    private turns = 0;

    get running() {
        return this.active;
    }
    get queued() {
        return this.waiting.length;
    }

    /** Resolves when it is this job's turn; `leave` when it is done. `places`: how many run at once, now. */
    async enter(turn: Turn, places: number): Promise<void> {
        turn.signal?.throwIfAborted();
        this.places = places;
        if (this.active < places) {
            this.begin(turn);
            return;
        }
        const like = this.waiting.filter((one) => !one.patient && one.asks === turn.asks);
        if (turn.asks === 'schedule' || (!turn.patient && like.length >= LINE_MAX)) {
            throw engineBusy();
        }
        await new Promise<void>((resolve, reject) => {
            const gone = () => {
                this.waiting = this.waiting.filter((one) => one !== waiting);
                waiting.fail(turn.signal?.aborted ? turn.signal.reason : engineBusy());
            };
            const settled = () => {
                clearTimeout(timer);
                turn.signal?.removeEventListener('abort', gone);
            };
            const waiting: Waiting = {
                ...turn,
                go: () => {
                    settled();
                    resolve();
                },
                fail: (reason) => {
                    settled();
                    reject(reason as Error);
                },
            };
            const timer = turn.patient || turn.asks === 'write' ? undefined : setTimeout(gone, WAIT_MS);
            this.waiting.push(waiting);
            turn.signal?.addEventListener('abort', gone, { once: true });
            turn.onWait?.();
        });
    }

    /** A job ended: its place goes straight to the next, so none asked meanwhile slips in. */
    leave() {
        this.active--;
        while (this.active < this.places && this.waiting.length) {
            const next = this.next();
            this.waiting = this.waiting.filter((one) => one !== next);
            this.begin(next);
            next.go();
        }
        if (!this.waiting.length) {
            this.served.clear();
        }
    }

    /** Everyone who waits is told why they won't be served. */
    close(reason: () => Error) {
        for (const waiting of this.waiting.splice(0)) {
            waiting.fail(reason());
        }
    }

    private begin(turn: Turn) {
        this.active++;
        this.served.set(turn.of, ++this.turns);
        turn.onStart?.();
    }

    private next(): Waiting {
        /** Lowest first: the rank, whose turn it is, and a person's dashboards last; the longest waiting of equals. */
        const place = (one: Waiting) => [
            one.asks === 'agent' ? 1 : 0,
            this.served.get(one.of) ?? 0,
            one.patient ? 1 : 0,
        ];
        return this.waiting.reduce((best, one) => {
            const [a, b] = [place(one), place(best)];
            const differs = a.findIndex((value, i) => value !== b[i]);
            return differs >= 0 && a[differs]! < b[differs]! ? one : best;
        });
    }
}
