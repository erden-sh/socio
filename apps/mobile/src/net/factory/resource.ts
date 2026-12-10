import type { Change } from './bridge';
import { debounced } from './debounce';
import type { BrokerConnection } from './waiting';

// One broker read the app keeps live: loaded when something starts watching it, read again on a timer
// and when the broker's change signal names a type this resource cares about, and stopped when the last
// watcher leaves (its last answer stays, so a tab shown again draws at once and reads again).
// Framework-free, so Node tests drive it with fake timers; `use-resource.ts` is the React side.
// Every screen that shows the same resource shares one controller (`factory-data.ts`), so two tabs
// never read the same list twice.

export type ResourceState<T> =
    | { readonly kind: 'loading' }
    | { readonly kind: 'ready'; readonly list: T }
    /** The last read failed; `list` is the last one that didn't, or null. */
    | { readonly kind: 'failed'; readonly message: string; readonly list: T | null };

/** A burst of signals (a task's events come in dozens) reads once, this long after the last. */
export const CHANGE_DELAY_MS = 600;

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
    /** Reads now, or once more right after the read still out; resolves when that read has landed. */
    readonly refresh: () => Promise<void>;
}

export function createResource<T>(options: ResourceOptions<T>): Resource<T> {
    let state: ResourceState<T> = { kind: 'loading' };
    let last: T | null = null;
    const listeners = new Set<() => void>();
    let current: AbortController | null = null;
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
    let reading: Promise<void> | null = null;
    let trailing: Promise<void> | null = null;
    // Bumped when the last watcher leaves: a trailing read asked before then doesn't go.
    let generation = 0;

    const readOnce = async () => {
        const controller = new AbortController();
        current = controller;
        try {
            const value = await options.load(controller.signal);
            if (current !== controller) {
                return;
            }
            last = value;
            set({ kind: 'ready', list: value });
        } catch (error) {
            if (current !== controller) {
                return;
            }
            set({ kind: 'failed', message: error instanceof Error ? error.message : UNREACHABLE, list: last });
        } finally {
            if (current === controller) {
                current = null;
            }
        }
    };

    const refresh = (): Promise<void> => {
        if (reading === null) {
            reading = readOnce().finally(() => {
                reading = null;
            });
            return reading;
        }
        if (trailing === null) {
            const asked = generation;
            trailing = reading.then(() => {
                trailing = null;
                return asked === generation ? refresh() : undefined;
            });
        }
        return trailing;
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
            current?.abort();
            current = null;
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
