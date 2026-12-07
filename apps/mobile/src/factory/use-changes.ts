import { useEffect } from 'react';

import { debounced } from '../net/factory/debounce';
import type { BrokerConnection } from '../net/factory/waiting';

/** A burst of signals (a task's events come in dozens) reads once, this long after the last. */
export const CHANGE_DELAY_MS = 600;

/**
 * Reads again when the broker says something changed (its event stream, through the sign-in's web
 * view), for `task` only when one is given (signals about no task count for all). The screens'
 * timers still read every minute, so a dropped stream costs a delay, never the list.
 */
export function useRefreshOnChange(connection: BrokerConnection | null, refresh: () => Promise<void>, task?: string) {
    useEffect(() => {
        if (connection?.changes === undefined) {
            return;
        }
        const later = debounced(() => void refresh(), CHANGE_DELAY_MS);
        const stop = connection.changes((change) => {
            if (task === undefined || change.task === null || change.task === task) {
                later.call();
            }
        });
        return () => {
            stop();
            later.cancel();
        };
    }, [connection, refresh, task]);
}
