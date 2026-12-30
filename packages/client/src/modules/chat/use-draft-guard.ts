import { useCallback, useEffect, useRef } from 'react';
import { useBlocker, type Location } from 'react-router';

import { useTranslation } from '@socio/i18n/react';

/** How a page with unsaved changes asks in its own words, instead of the browser's plain question. */
export interface AskToLeave {
    /** Whether this address, on the same path, leaves the page's changes behind too. */
    leaves: (next: Location) => boolean;
    /** Asks, and then calls one of the two. */
    ask: (answers: { leave: () => void; stay: () => void }) => void;
}

/**
 * The unsaved-draft guard, on the router: while a page draft has unsaved
 * changes, leaving it (a link, the sidebar, back/forward) asks first, and a
 * reload or closing the tab gets the browser's own prompt. Moving within
 * the same path (a hash, the same page) never asks, unless the page says so
 * (`AskToLeave`). Returns the setter the
 * page editor reports its state to, and a reader of it.
 */
export function useDraftGuard() {
    // Its words load as the shell mounts (chat.drafts is in no route's
    // entry); the question is asked only once someone leaves a draft.
    const { t } = useTranslation(['chat.drafts']);
    const dirty = useRef(false);
    const asks = useRef<AskToLeave>(undefined);
    const blocker = useBlocker(
        ({ currentLocation, nextLocation }) =>
            dirty.current &&
            (currentLocation.pathname !== nextLocation.pathname || !!asks.current?.leaves(nextLocation)),
    );
    useEffect(() => {
        if (blocker.state !== 'blocked') {
            return;
        }
        const leave = () => {
            dirty.current = false;
            blocker.proceed();
        };
        if (asks.current) {
            asks.current.ask({ leave, stay: () => blocker.reset() });
        } else if (window.confirm(t('chat.drafts:leave-page-draft'))) {
            leave();
        } else {
            blocker.reset();
        }
    }, [blocker, t]);
    useEffect(() => {
        const leave = (event: BeforeUnloadEvent) => {
            if (dirty.current) {
                event.preventDefault();
            }
        };
        window.addEventListener('beforeunload', leave);
        return () => window.removeEventListener('beforeunload', leave);
    }, []);
    const setDirty = useCallback((value: boolean, ask?: AskToLeave) => {
        dirty.current = value;
        asks.current = value ? ask : undefined;
    }, []);
    const isDirty = useCallback(() => dirty.current, []);
    return { setDirty, isDirty };
}
