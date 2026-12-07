import { useCallback, useEffect, useRef, useState } from 'react';

import { type BrokerConnection, loadWaiting, type WaitingList } from '../net/factory/waiting';

import { useRefreshOnChange } from './use-changes';

/** How often the list is read again on its own, as the broker's own page does (it also listens for events). */
export const REFRESH_MS = 60_000;

export type WaitingState =
    | { readonly kind: 'loading' }
    | { readonly kind: 'ready'; readonly list: WaitingList }
    | { readonly kind: 'failed'; readonly message: string; readonly list: WaitingList | null };

/** The broker's waiting list, read on mount, every minute and when `refresh` is called. */
export function useWaiting(connection: BrokerConnection | null) {
    const [state, setState] = useState<WaitingState>({ kind: 'loading' });
    const last = useRef<WaitingList | null>(null);
    const refresh = useCallback(async () => {
        if (connection === null) {
            return;
        }
        try {
            const list = await loadWaiting(connection);
            last.current = list;
            setState({ kind: 'ready', list });
        } catch (error) {
            setState({
                kind: 'failed',
                message: error instanceof Error ? error.message : 'The factory could not be reached.',
                list: last.current,
            });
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
