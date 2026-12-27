import type { InboxFile } from '../push/inbox';
import { notificationTarget, type NotificationRequestLike } from '../push/taps';

// iOS's inbox (src/push/inbox.ts), read from the notifications themselves. The
// build has no app group (socio-225: automatic signing with the App Store
// Connect API key can't register one), so the extension writes no inbox files;
// it puts each push's target under `userInfo.socio` instead, which the app
// reads here:
//
// - the delivered notifications (expo-notifications' presented ones), so
//   pushes that came while the app was away pull on launch and on each return;
// - a notification that comes while the app is in front (`receive`, from the
//   received listener), which may never be presented (the chat on screen).
//
// An entry's id is the notification's request id. `remove` marks ids handled
// for this launch, since the notification itself stays in Notification Center
// until the person clears it: a relaunch reads the ones still delivered once
// more, which only pulls again.

/** A notification as expo-notifications hands it over: its request and when it came (ms). */
export interface NotificationLike {
    readonly date: number;
    readonly request: NotificationRequestLike & { readonly identifier: string };
}

export interface PresentedInboxDeps {
    /** expo-notifications' `getPresentedNotificationsAsync`. */
    readonly presented: () => Promise<readonly NotificationLike[]>;
}

export interface PresentedInbox {
    /** The entries not handled yet, oldest first, as socio-push's `readInbox` hands them. */
    read(): Promise<{ entries: InboxFile[]; unreadable: string[] }>;
    /** Marks entries handled: they are not read again in this launch. */
    remove(ids: readonly string[]): Promise<void>;
    /** A notification that came while the app is in front. */
    receive(notification: NotificationLike): void;
}

function entryOf(notification: NotificationLike): InboxFile | null {
    const target = notificationTarget(notification.request);
    if (target === null) {
        return null;
    }
    return {
        id: notification.request.identifier,
        workspaceId: target.workspaceId,
        link: target.link,
        tag: target.tag ?? null,
        receivedAt: notification.date,
    };
}

export function createPresentedInbox(deps: PresentedInboxDeps): PresentedInbox {
    const handled = new Set<string>();
    const received = new Map<string, InboxFile>();

    return {
        async read() {
            const entries = new Map<string, InboxFile>();
            for (const notification of await deps.presented()) {
                const entry = entryOf(notification);
                if (entry !== null && !handled.has(entry.id)) {
                    entries.set(entry.id, entry);
                }
            }
            for (const [id, entry] of received) {
                if (!handled.has(id) && !entries.has(id)) {
                    entries.set(id, entry);
                }
            }
            return {
                entries: [...entries.values()].sort((a, b) => a.receivedAt - b.receivedAt),
                unreadable: [],
            };
        },
        async remove(ids) {
            for (const id of ids) {
                handled.add(id);
                received.delete(id);
            }
        },
        receive(notification) {
            const entry = entryOf(notification);
            if (entry !== null && !handled.has(entry.id)) {
                received.set(entry.id, entry);
            }
        },
    };
}
