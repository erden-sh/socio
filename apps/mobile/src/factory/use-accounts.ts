import { useCallback, useEffect, useRef, useState } from 'react';

import { type AccountsList, loadAccounts } from '../net/factory/accounts';
import type { BrokerConnection } from '../net/factory/waiting';

import { useRefreshOnChange } from './use-changes';
import { REFRESH_MS } from './use-waiting';

export type AccountsState =
    | { readonly kind: 'loading' }
    | { readonly kind: 'ready'; readonly list: AccountsList }
    | { readonly kind: 'failed'; readonly message: string; readonly list: AccountsList | null };

/** The broker's accounts, read on mount, every minute and when `refresh` is called. */
export function useAccounts(connection: BrokerConnection) {
    const [state, setState] = useState<AccountsState>({ kind: 'loading' });
    const last = useRef<AccountsList | null>(null);
    const refresh = useCallback(async () => {
        const next = await loadAccounts(connection).then(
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
