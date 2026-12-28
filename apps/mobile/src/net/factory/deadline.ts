import { ReadTimeoutError } from './waiting';

// One deadline for every read a screen waits on (owner, build 6023: a read that hangs times out to Retry): the
// resources (resource.ts), a chat's and a transcript's pages, an approval's whole request, a backlog item. Past
// READ_TIMEOUT_MS the read is aborted and fails as a ReadTimeoutError (temporary); whatever it answers later is
// dropped. A read its caller cancels fails at once, with the caller's abort, and leaves no timer behind.

/** A read still out after this long is given up as temporary (a Retry), so no screen waits on it forever. */
export const READ_TIMEOUT_MS = 20_000;

/** `read` with the app's deadline, canceled with `signal` too; never settles twice, never answers late. */
export function withDeadline<T>(
    read: (signal: AbortSignal) => Promise<T>,
    signal?: AbortSignal,
    ms: number = READ_TIMEOUT_MS,
): Promise<T> {
    const inner = new AbortController();
    return new Promise<T>((resolve, reject) => {
        let settled = false;
        const finish = (done: () => void) => {
            if (settled) {
                return;
            }
            settled = true;
            clearTimeout(timer);
            signal?.removeEventListener('abort', canceled);
            done();
        };
        const canceled = () => {
            inner.abort(signal?.reason);
            finish(() => reject(signal?.reason ?? new DOMException('Aborted', 'AbortError')));
        };
        const timer = setTimeout(() => {
            inner.abort();
            finish(() => reject(new ReadTimeoutError()));
        }, ms);
        if (signal?.aborted === true) {
            canceled();
            return;
        }
        signal?.addEventListener('abort', canceled, { once: true });
        read(inner.signal).then(
            (value) => finish(() => resolve(value)),
            (error: unknown) => finish(() => reject(error)),
        );
    });
}
