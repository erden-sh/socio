import { useEffect, useMemo, useRef } from 'react';

import { showsUnread, type DashboardResponse, type FiguresShown } from '@socio/shared/dashboards/api';

import { api, ApiError } from '../../lib/api';
import { useLiveTopic } from '../../lib/change-channel';
import { useShell } from '../../shell/shell-context';

/** How often a page in view asks whether the person may still see it: figures taken back are gone within half a minute. */
export const STILL_SHARED_MS = 25_000;

/** Whether the person can't read the dashboard any more: signed out, no access, or it (or Dashboards) is gone. */
export const lostAccess = (error: unknown) => error instanceof ApiError && [401, 403, 404].includes(error.status);

type Dashboard = DashboardResponse['dashboard'];

/**
 * The one order of everything a page asks for about a dashboard, and what the newest answer about access allows.
 *
 * Every request that can change or clear the page takes the next number: a load, a run, a publish, a question about
 * access. An answer to anything asked for before the page was cleared changes nothing, whatever it says and however
 * late it comes. A question still out makes no earlier one old, only an answer to a later one does: with a slow
 * connection there may always be one out.
 */
export function useAccessOrder() {
    /**
     * `from`: the number the page was last loaded or cleared at. `allowed`: the newest that was answered as only who
     * may see the dashboard is. A refusal of anything asked before it may be from before the dashboard was shared
     * again, or not: that is asked once more.
     */
    const order = useRef({ last: 0, from: 0, allowed: 0 });
    /** The newest answer about what the person can't read the data of. */
    const newest = useRef<{ n: number; dashboard?: Dashboard }>({ n: 0 });
    const left = useRef(false);
    useEffect(() => {
        left.current = false;
        return () => {
            left.current = true;
        };
    }, []);
    return useMemo(() => {
        const allow = (n: number) => {
            order.current.allowed = Math.max(order.current.allowed, n);
        };
        const isDoubtful = (n: number) => n < order.current.allowed;
        /** Whether figures are of data the newest answer says the person can't read. */
        const isUnread = (figures: FiguresShown) =>
            !!newest.current.dashboard && showsUnread(newest.current.dashboard, figures);
        return {
            next: () => ++order.current.last,
            allow,
            isDoubtful,
            isUnread,
            /** Whether the page was cleared, loaded anew or left since `n` was asked. */
            isCleared: (n: number) => left.current || n <= order.current.from,
            /** The page is as loaded at `n`. */
            loaded: (n: number) => {
                order.current.from = n;
            },
            /** Whatever is still out was asked for before now, and brings nothing back. */
            clear: () => {
                order.current.from = order.current.last;
            },
            /** Keeps what a dashboard asked for at `n` says, unless a newer answer has: tells whether any of `figures` has to go. */
            heard: (n: number, dashboard: Dashboard, figures: FiguresShown) => {
                allow(n);
                // A run or a review answered meanwhile says only that they may see the dashboard, not whose data.
                if (n < newest.current.n) {
                    return false;
                }
                newest.current = { n, dashboard };
                return isUnread(figures);
            },
            /** Whether figures asked for at `n` are of data the person was since told not to read. */
            isOutdated: (n: number, figures: FiguresShown) => n < newest.current.n && isUnread(figures),
        };
    }, []);
}
export type AccessOrder = ReturnType<typeof useAccessOrder>;

/**
 * Asks whether the person may still see the dashboard on a page, which nothing tells it: every so often while the page
 * is in view, and at once when its tab comes back. Only the dashboard is read, and nothing is run.
 */
export function useStillShared(
    path: string,
    access: AccessOrder,
    page: {
        /** It shows something, or says why it can't. */
        state: 'open' | 'failed' | 'loading';
        shows: () => FiguresShown;
        load: () => unknown;
        /** Takes every figure off (`AccessOrder.clear`), and the page stays. */
        clear: () => void;
        /** The page is as if opened without access. */
        lose: (refused: unknown) => void;
    },
) {
    const { refresh } = useShell();
    const latest = useRef({ ...page, refresh });
    latest.current = { ...page, refresh };
    const asks = useMemo(() => {
        const ask = async (): Promise<void> => {
            const n = access.next();
            let dashboard;
            try {
                ({ dashboard } = await api<DashboardResponse>(path));
            } catch (refused) {
                return refusal(n, refused);
            }
            if (hear(n, dashboard)) {
                void latest.current.load();
            }
        };
        /**
         * The dashboard as answered at `n`, whoever asked: whether figures had to go. Of its data, some may have been
         * taken back alone: whoever asked has what is left worked out anew.
         */
        const hear = (n: number, dashboard: Dashboard): boolean => {
            const isGone = !access.isCleared(n) && access.heard(n, dashboard, latest.current.shows());
            if (isGone) {
                latest.current.clear();
            }
            return isGone;
        };
        /** Of anything asked for at `n`: the page goes when the person may not see the dashboard any more. No other failure changes it. */
        const refusal = async (n: number, refused: unknown): Promise<void> => {
            if (access.isCleared(n) || !lostAccess(refused)) {
                return;
            }
            if (access.isDoubtful(n)) {
                return ask();
            }
            latest.current.lose(refused);
            // A session that ended isn't a dashboard taken back: the shell's own read goes to the sign-in page.
            if (refused instanceof ApiError && refused.status === 401) {
                void latest.current.refresh?.();
            }
        };
        return { ask, hear, refusal };
    }, [access, path]);
    const isOpen = page.state === 'open';
    useEffect(() => {
        if (!isOpen) {
            return;
        }
        const timer = setInterval(() => {
            if (document.visibilityState !== 'hidden') {
                void asks.ask();
            }
        }, STILL_SHARED_MS);
        return () => clearInterval(timer);
    }, [isOpen, asks]);
    // One that couldn't be read may be there by then.
    useLiveTopic('dashboards', () => (isOpen ? asks.ask() : page.state === 'failed' ? page.load() : undefined));
    return asks;
}
