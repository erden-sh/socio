// One read at a time (Sol r2 on #524): a call while a read is out joins it instead of starting another, so an older
// read can never land, or time out, over a newer one. The next call after it settles starts a new read.

/** A gate for reads that run once at a time: a call while one runs shares its outcome instead of starting `read`. */
export function oneRead<T>(): (read: () => Promise<T>) => Promise<T> {
    let out: Promise<T> | null = null;
    return (read) => {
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
