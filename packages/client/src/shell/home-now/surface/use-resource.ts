import { useEffect, useState } from 'react';

import { api, ApiError } from '../../../lib/api';
import { useShell } from '../../shell-context';

/** `gone`: deleted or no longer theirs to read. `failed`: not read just now. */
export type Resource<T> =
    | { status: 'loading' | 'gone' | 'failed'; value?: undefined; retry: () => void }
    | { status: 'ready'; value: T; retry: () => void };

/** The last read of each, per person: a block shows it while it reads again. */
const cache = new Map<string, unknown>();

export function useResource<T>(path: string): Resource<T> {
    const { workspace } = useShell();
    const key = `${workspace.user.id} ${path}`;
    const [round, setRound] = useState(0);
    const [read, setRead] = useState<{ key: string; status: 'gone' | 'failed' | 'ready'; value?: T }>();
    useEffect(() => {
        let live = true;
        api<T>(path).then(
            (value) => {
                cache.set(key, value);
                if (live) {
                    setRead({ key, status: 'ready', value });
                }
            },
            (error: unknown) => {
                const gone = error instanceof ApiError && (error.status === 403 || error.status === 404);
                // What they may no longer read is not kept, or shown again.
                if (gone) {
                    cache.delete(key);
                }
                if (live) {
                    setRead({ key, status: gone ? 'gone' : 'failed' });
                }
            },
        );
        return () => {
            live = false;
        };
    }, [key, path, round]);
    const retry = () => {
        setRead(undefined);
        setRound((value) => value + 1);
    };
    const current = read?.key === key ? read : undefined;
    if (current?.status === 'gone') {
        return { status: 'gone', retry };
    }
    if (current?.status === 'ready') {
        return { status: 'ready', value: current.value!, retry };
    }
    const known = cache.get(key) as T | undefined;
    return known === undefined
        ? { status: current?.status ?? 'loading', retry }
        : { status: 'ready', value: known, retry };
}
