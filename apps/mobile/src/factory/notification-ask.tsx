import { type ReactNode, useEffect, useState } from 'react';

import { appState } from '../platform/app-state';
import { askForNotifications, useNotificationAsk } from '../platform/notification-ask';
import { NotificationAskSheet, NotificationAskWatcher } from '../screens/notification-ask';

import { useConnection } from './connection';
import { createAskTrigger, endedTasks, FACTORY_ASK_COPY, waitsOnYou } from './notification-ask-view';
import { useFactoryResource } from './use-resource';
import { useWaiting } from './use-waiting';

// The Factory app's notification ask (src/push/permission-ask.ts' rules: the explanation before the
// system prompt). It asks once, ever (lead, 2026-12-26): right after sign-in, which is when this layout
// first shows, even on the launch that made the store; and, as a fallback, when something the person
// can act on waits on them. Not now, or the phone's own No, is final for both: neither asks again, and
// Settings can still turn it on. Allowed, the push manager subscribes this phone (device-store.ts), and
// the Factory plugin then tells it when an agent needs them (socio-78). A skip that can change (the
// app in the background, the permission not read yet, the other trigger's explanation up) tries again
// (notification-ask-view.ts).

export function FactoryNotificationAskSheet() {
    return <NotificationAskSheet copy={FACTORY_ASK_COPY} />;
}

/** Asks right after sign-in, else once something the person can act on waits on them; opens the explanation. */
function FactoryNotificationAsk() {
    const connection = useConnection();
    const waitingState = useWaiting(connection).state;
    const workState = useFactoryResource(connection, 'work').state;
    const askState = useNotificationAsk();
    const [signedIn] = useState(() => createAskTrigger(() => askForNotifications('factory-signin')));
    const [trigger] = useState(() => createAskTrigger(() => askForNotifications('factory-waiting')));
    const [foreground, setForeground] = useState(0);
    useEffect(
        () =>
            appState.subscribe((next) => {
                if (next === 'active') {
                    setForeground((n) => n + 1);
                }
            }),
        [],
    );
    // Only once both lists are read: an ended task's leftover ask never counts.
    const waitingList = waitingState.kind === 'loading' ? null : waitingState.list;
    const workList = workState.kind === 'loading' ? null : workState.list;
    const waiting = waitingList !== null && workList !== null && waitsOnYou(waitingList, endedTasks(workList));
    useEffect(() => {
        signedIn.poke(true);
        trigger.poke(waiting);
    }, [signedIn, trigger, waiting, foreground, askState.availability, askState.permission, askState.showing]);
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
