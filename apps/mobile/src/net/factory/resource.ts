import { debounced } from './debounce';
import { type BrokerConnection, BrokerUnreachableError, type Change, isTemporary, ReadTimeoutError } from './waiting';

// One broker read the app keeps live: loaded when something starts watching it, read again on a timer
// and when the broker's change signal names a type this resource cares about, and stopped when the last
// watcher leaves (its last answer stays, so a tab shown again draws at once and reads again).
// Framework-free, so Node tests drive it with fake timers; `use-resource.ts` is the React side.
// Every screen that shows the same resource shares one controller (`factory-data.ts`), so two tabs
// never read the same list twice.

export type ResourceState<T> =
    | { readonly kind: 'loading' }
    | { readonly kind: 'ready'; readonly list: T }
    /**
     * The last read failed; `list` is the last one that didn't, or null, and `readAt` when it was read
     * (this device's clock). `unreachable`: no answer at all, so the phone is offline or the factory down.
     * `temporary`: it may pass by itself (no answer, a 5xx, a timeout), so a screen offers `retry` and keeps
     * what it shows, never a red error (owner, build 6023).
     */
    | {
          readonly kind: 'failed';
          readonly message: string;
          readonly list: T | null;
          readonly readAt?: number | null;
          readonly unreachable?: boolean;
          readonly temporary?: boolean;
          /** Reads again now (the resource's refresh). */
          readonly retry?: () => Promise<void>;
      };

/** A burst of signals (a task's events come in dozens) reads once, this long after the last. */
export const CHANGE_DELAY_MS = 600;

/** A read still out after this long is given up as temporary (a Retry), so no screen waits on it forever. */
export const READ_TIMEOUT_MS = 20_000;

const UNREACHABLE = 'The factory could not be reached.';

export interface ResourceOptions<T> {
    readonly load: (signal: AbortSignal) => Promise<T>;
    /** How often it is read again on its own while watched. */
    readonly refreshMs: number;
    /** The broker's change signals; absent where there is no stream. */
    readonly changes?: BrokerConnection['changes'];
    /** Which signals mean this resource may have changed; null reads on none (timer only). */
    readonly relevant: ((change: Change) => boolean) | null;
}

export interface Resource<T> {
    readonly get: () => ResourceState<T>;
    /** Starts reading with the first watcher and stops after the last; returns the unsubscribe. */
    readonly subscribe: (listener: () => void) => () => void;
    /** Reads now, or once more right after the read still out; resolves when that read has landed. Unwatched, it reads nothing. */
    readonly refresh: () => Promise<void>;
}

export function createResource<T>(options: ResourceOptions<T>): Resource<T> {
    let state: ResourceState<T> = { kind: 'loading' };
    let last: T | null = null;
    let lastAt: number | null = null;
    const listeners = new Set<() => void>();
    let stopWatching: (() => void) | null = null;

    const set = (next: ResourceState<T>) => {
        state = next;
        for (const listener of [...listeners]) {
            listener();
        }
    };

    // One read at a time: a refresh while one is out asks for one more after it (however many asked),
    // never cancels it. Reads cross the sign-in's web view and can take seconds, so canceling would let a
    // steady stream of signals keep a busy list from ever updating.
    // When the last watcher leaves, the read out is aborted and dropped with the one queued after it
    // (its answer, if it still comes, is never shown), and `generation` moves on: a watcher that comes
    // back starts a fresh read at once, never waiting on what the old one queued.
    interface Read {
        readonly controller: AbortController;
        done: Promise<void>;
    }
    interface Queued {
        readonly generation: number;
        done: Promise<void>;
    }
    let reading: Read | null = null;
    let queued: Queued | null = null;
    let generation = 0;

    const fail = (error: unknown) =>
        set({
            kind: 'failed',
            message: error instanceof Error ? error.message : UNREACHABLE,
            list: last,
            readAt: last === null ? null : lastAt,
            unreachable: error instanceof BrokerUnreachableError,
            temporary: isTemporary(error) || !(error instanceof Error),
            retry: refresh,
        });

    // A read that hangs (a request that never answers) is given up after READ_TIMEOUT_MS: aborted, shown as a
    // temporary failure, and whatever it answers later is dropped. The next read may start at once.
    const read = (): Promise<void> => {
        const entry: Read = { controller: new AbortController(), done: Promise.resolve() };
        reading = entry;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const timeout = new Promise<void>((resolve) => {
            timer = setTimeout(() => {
                entry.controller.abort();
                if (reading === entry) {
                    reading = null;
                }
                fail(new ReadTimeoutError());
                resolve();
            }, READ_TIMEOUT_MS);
        });
        const body = (async () => {
            const { signal } = entry.controller;
            try {
                const value = await options.load(signal);
                if (signal.aborted) {
                    return;
                }
                last = value;
                lastAt = Date.now();
                set({ kind: 'ready', list: value });
            } catch (error) {
                if (signal.aborted) {
                    return;
                }
                fail(error);
            } finally {
                clearTimeout(timer);
                if (reading === entry) {
                    reading = null;
                }
            }
        })();
        entry.done = Promise.race([body, timeout]);
        return entry.done;
    };

    const refresh = (): Promise<void> => {
        // Nobody watches: nothing would show the answer, so nothing is read.
        if (listeners.size === 0) {
            return Promise.resolve();
        }
        if (reading === null) {
            return read();
        }
        if (queued !== null && queued.generation === generation) {
            return queued.done;
        }
        const entry: Queued = { generation, done: Promise.resolve() };
        entry.done = reading.done.then(() => {
            if (queued === entry) {
                queued = null;
            }
            return entry.generation === generation ? refresh() : undefined;
        });
        queued = entry;
        return entry.done;
    };

    const start = () => {
        void refresh();
        const timer = setInterval(() => void refresh(), options.refreshMs);
        const later = debounced(() => void refresh(), CHANGE_DELAY_MS);
        const relevant = options.relevant;
        const unlisten =
            options.changes !== undefined && relevant !== null
                ? options.changes((change) => {
                      if (relevant(change)) {
                          later.call();
                      }
                  })
                : () => {};
        stopWatching = () => {
            clearInterval(timer);
            later.cancel();
            unlisten();
            generation += 1;
            reading?.controller.abort();
            reading = null;
            queued = null;
        };
    };

    return {
        get: () => state,
        subscribe: (listener) => {
            listeners.add(listener);
            if (listeners.size === 1) {
                start();
            }
            return () => {
                if (!listeners.delete(listener) || listeners.size > 0) {
                    return;
                }
                stopWatching?.();
                stopWatching = null;
            };
        },
        refresh,
    };
}
