import { type ReactNode, useEffect, useRef } from 'react';

import { askForNotifications } from '../platform/notification-ask';
import { NotificationAskSheet, NotificationAskWatcher } from '../screens/notification-ask';

import { useConnection } from './connection';
import { FACTORY_ASK_COPY, waitsOnYou } from './notification-ask-view';
import { useWaiting } from './use-waiting';

// The Factory app's notification ask (src/push/permission-ask.ts' rules: never on the launch that
// made the store, the explanation before the system prompt, Not now for 30 days). It asks the first
// time this run that something waits on the person, the moment a notification would have helped:
// the Factory plugin then tells this phone when an agent needs them (socio-78).

export function FactoryNotificationAskSheet() {
    return <NotificationAskSheet copy={FACTORY_ASK_COPY} />;
}

/** Asks once something waits on the person, and opens the explanation when the rules say so. */
function FactoryNotificationAsk() {
    const { state } = useWaiting(useConnection());
    const asked = useRef(false);
    const waiting = state.kind === 'ready' && waitsOnYou(state.list);
    useEffect(() => {
        if (waiting && !asked.current) {
            asked.current = true;
            void askForNotifications('factory-waiting');
        }
    }, [waiting]);
    return <NotificationAskWatcher />;
}

/** The home screen's layout (tabs or the one page): the screen, with the ask beside it. */
export function NotificationAskLayout({ children }: { readonly children: ReactNode }) {
    return (
        <>
            {children}
            <FactoryNotificationAsk />
        </>
    );
}
