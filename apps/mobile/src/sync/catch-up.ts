// A screen whose last read got no answer reads again by itself once the server
// answers something else (the scheduler's `onAnswered`: any source's pull, the
// shell's every few seconds in view), so its "Offline" goes without a pull to
// refresh. One read at a time. A read that still gets none, though the server
// answers the rest (a run that always times out, say), waits longer each time:
// CATCH_UP_GAP_MS, doubling up to CATCH_UP_MAX_GAP_MS, until that outage is
// over, however it ended (a pull to refresh too). While nothing answers,
// nothing is read. No React Native: tests/sync runs it under Node.

export const CATCH_UP_GAP_MS = 15_000;
export const CATCH_UP_MAX_GAP_MS = 60_000;

/** What a screen shows, as catching it up needs it. */
export interface CatchUpSource {
    /** Its last read got no answer, and none is out now. */
    behind(): boolean;
    /** Another number once it was caught up, by any read: the waits are of one outage only. */
    outage(): number;
    /** Reads again; resolves with whether it is behind still. */
    read(): Promise<boolean>;
}

export interface CatchUp {
    /** The server answered something: reads when behind. */
    answered(source: CatchUpSource): void;
}

/** One read at a time: asked for while one is out, gives that one's answer. */
export function createSharedRead<T>(): (read: () => Promise<T>) => Promise<T> {
    let out: Promise<T> | null = null;
    return (read) => {
        out ??= read().finally(() => {
            out = null;
        });
        return out;
    };
}

export function createCatchUp({ now = Date.now }: { readonly now?: () => number } = {}): CatchUp {
    let reading = false;
    let gap = 0;
    let notBefore = 0;
    let last: number | null = null;
    const settle = (still: boolean) => {
        reading = false;
        gap = still ? Math.min(Math.max(gap * 2, CATCH_UP_GAP_MS), CATCH_UP_MAX_GAP_MS) : 0;
        notBefore = still ? now() + gap : 0;
    };
    return {
        answered(source) {
            if (reading) {
                return;
            }
            const outage = source.outage();
            if (outage !== last) {
                last = outage;
                gap = 0;
                notBefore = 0;
            }
            if (now() < notBefore || !source.behind()) {
                return;
            }
            reading = true;
            source.read().then(settle, () => settle(true));
        },
    };
}
