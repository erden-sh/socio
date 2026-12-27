// One read at a time (Sol r2 on #524): a call while a read is out joins it instead of starting another, so an older
// read can never land, or time out, over a newer one. The next call after it settles starts a new read.

/** `read`, made to run once at a time: callers while it runs share its outcome. */
export function oneRead<T>(read: () => Promise<T>): () => Promise<T> {
    let out: Promise<T> | null = null;
    return () => {
        if (out === null) {
            const mine = read().finally(() => {
                if (out === mine) {
                    out = null;
                }
            });
            out = mine;
        }
        return out;
    };
}
