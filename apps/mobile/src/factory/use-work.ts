import { useCallback, useEffect, useRef, useState } from 'react';

import type { BrokerConnection } from '../net/factory/waiting';
import { loadWork, type WorkList } from '../net/factory/work';

import { useRefreshOnChange } from './use-changes';
import { REFRESH_MS } from './use-waiting';

export type WorkState =
    | { readonly kind: 'loading' }
    | { readonly kind: 'ready'; readonly list: WorkList }
    | { readonly kind: 'failed'; readonly message: string; readonly list: WorkList | null };

/** The broker's work list, read on mount, every minute and when `refresh` is called. */
export function useWork(connection: BrokerConnection) {
    const [state, setState] = useState<WorkState>({ kind: 'loading' });
    const last = useRef<WorkList | null>(null);
    const refresh = useCallback(async () => {
        const next = await loadWork(connection).then(
            (list) => ({ list, message: null }),
            (error: unknown) => ({
                list: null,
                message: error instanceof Error ? error.message : 'The factory could not be reached.',
            }),
        );
        if (next.list === null) {
            setState({ kind: 'failed', message: next.message ?? '', list: last.current });
        } else {
            last.current = next.list;
            setState({ kind: 'ready', list: next.list });
        }
    }, [connection]);
    useEffect(() => {
        void refresh();
        const timer = setInterval(() => void refresh(), REFRESH_MS);
        return () => clearInterval(timer);
    }, [refresh]);
    useRefreshOnChange(connection, refresh);
    return { state, refresh };
}
