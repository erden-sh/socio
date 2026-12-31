import { useCallback, useEffect, useRef } from 'react';

import type { DashboardResponse } from '@socio/shared/dashboards/api';

import { api, ApiError } from '../../lib/api';
import { useLiveTopic } from '../../lib/change-channel';
import { useShell } from '../../shell/shell-context';

/** How often a page in view asks whether the person may still see it: figures taken back are gone within half a minute. */
export const STILL_SHARED_MS = 25_000;

/** Whether the person can't read the dashboard any more: signed out, no access, or it (or Dashboards) is gone. */
export const lostAccess = (error: unknown) => error instanceof ApiError && [401, 403, 404].includes(error.status);

/**
 * Asks by itself whether the person may still see a dashboard, for a page beside the dashboard's own: every so often
 * while it is in view, and at once when its tab comes back. Only the dashboard is read, and nothing is run.
 */
export function useStillShared(
    path: string,
    page: {
        /** It shows something, or says why it can't. */
        state: 'open' | 'failed' | 'loading';
        /** Another whenever the page is read anew: an answer to a question from before that says nothing of it. */
        reads: () => number;
        load: () => unknown;
        lost: (refused: unknown) => void;
        heard: (now: DashboardResponse['dashboard']) => void;
    },
) {
    const { refresh } = useShell();
    const latest = useRef({ ...page, refresh });
    latest.current = { ...page, refresh };
    const last = useRef(0);
    /** The next question's number; whatever was asked before says nothing any more. */
    const next = useCallback(() => ++last.current, []);
    const ask = async () => {
        const n = next();
        const reads = page.reads();
        const stands = () => n === last.current && reads === latest.current.reads();
        try {
            const { dashboard } = await api<DashboardResponse>(path);
            if (stands()) {
                latest.current.heard(dashboard);
            }
        } catch (refused) {
            if (!stands() || !lostAccess(refused)) {
                return;
            }
            latest.current.lost(refused);
            // A session that ended isn't a dashboard taken back: the shell's own read goes to the sign-in page.
            if (refused instanceof ApiError && refused.status === 401) {
                void latest.current.refresh();
            }
        }
    };
    const asking = useRef(ask);
    asking.current = ask;
    const isOpen = page.state === 'open';
    useEffect(() => {
        if (!isOpen) {
            return;
        }
        const timer = setInterval(() => {
            if (document.visibilityState !== 'hidden') {
                void asking.current();
            }
        }, STILL_SHARED_MS);
        return () => {
            clearInterval(timer);
            next();
        };
    }, [isOpen, next]);
    // One that couldn't be read may be there by then.
    useLiveTopic('dashboards', () => (isOpen ? ask() : page.state === 'failed' ? page.load() : undefined));
}
