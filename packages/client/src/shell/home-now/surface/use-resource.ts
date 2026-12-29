import { useCallback, useEffect, useSyncExternalStore } from 'react';

import { api, ApiError } from '../../../lib/api';
import { useShell } from '../../shell-context';

/** `gone`: deleted or no longer theirs to read. `failed`: not read just now. */
export type Resource<T> =
    | { status: 'loading' | 'gone' | 'failed'; value?: undefined; retry: () => void }
    | { status: 'ready'; value: T; retry: () => void };

/** How often a shown page, chat or Space is read again. */
const REFRESH_MS = 30_000;

interface Entry {
    status: 'loading' | 'gone' | 'failed' | 'ready';
    /** The last read that worked: shown while it is read again, dropped once it is gone. */
    value?: unknown;
}

/** Every block of one thing, per person, shows the same: the newest read's answer. */
const entries = new Map<string, Entry>();
/** Reads started, and the last one whose answer (or whose being overtaken) is settled. */
const started = new Map<string, number>();
const settled = new Map<string, number>();
const listeners = new Map<string, Set<() => void>>();

function put(key: string, entry: Entry) {
    entries.set(key, entry);
    listeners.get(key)?.forEach((listener) => listener());
}

/** Drops what was read, for every block showing it: it is no longer theirs to see. */
function forget(key: string) {
    // Nothing asked for before this may bring it back.
    settled.set(key, started.get(key) ?? 0);
    put(key, { status: 'gone' });
}

async function read(key: string, path: string) {
    const turn = (started.get(key) ?? 0) + 1;
    started.set(key, turn);
    let entry: Entry;
    try {
        entry = { status: 'ready', value: await api<unknown>(path) };
    } catch (error) {
        const gone = error instanceof ApiError && (error.status === 403 || error.status === 404);
        entry = gone ? { status: 'gone' } : { status: 'failed', value: entries.get(key)?.value };
    }
    if (entry.status === 'gone') {
        // A refusal holds in whatever order it arrives: nothing asked for by now may show it
        // again. Only a later read can bring it back.
        forget(key);
        return;
    }
    // An answer that a later one, or a refusal, has overtaken counts for nothing.
    if (turn <= (settled.get(key) ?? 0)) {
        return;
    }
    settled.set(key, turn);
    put(key, entry);
}

/**
 * One thing a block shows, read when it appears, then again with the
 * workspace, on focus and on a timer. `reachable` is what the workspace
 * itself says: false, and nothing read before is kept.
 */
export function useResource<T>(path: string, reachable: boolean): Resource<T> {
    const { workspace } = useShell();
    const key = `${workspace.user.id} ${path}`;
    const subscribe = useCallback(
        (listener: () => void) => {
            const set = listeners.get(key) ?? new Set();
            listeners.set(key, set.add(listener));
            return () => void set.delete(listener);
        },
        [key],
    );
    const entry = useSyncExternalStore(
        subscribe,
        () => entries.get(key),
        () => undefined,
    );
    useEffect(() => {
        if (!reachable) {
            forget(key);
            return undefined;
        }
        const again = () => void read(key, path);
        again();
        const timer = setInterval(again, REFRESH_MS);
        window.addEventListener('focus', again);
        return () => {
            clearInterval(timer);
            window.removeEventListener('focus', again);
        };
    }, [key, path, reachable, workspace]);
    const retry = () => {
        put(key, { status: 'loading' });
        void read(key, path);
    };
    if (!reachable) {
        return { status: 'gone', retry };
    }
    if (entry?.status === 'ready') {
        return { status: 'ready', value: entry.value as T, retry };
    }
    return { status: entry?.status ?? 'loading', retry };
}
