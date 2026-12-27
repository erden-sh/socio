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
//   received listener), which may never be presented (the chat on screen), and
//   a tapped one (the response's), which iOS takes out of the list.
//
// An entry's id is the notification's request id. Every entry seen is kept
// until `remove` handles it, so another workspace's waits for it to open even
// after its notification leaves Notification Center. Handled ids are kept for
// this launch, since a notification stays delivered until the person clears
// it: a relaunch reads the ones still delivered once more, which only pulls
// again.

/** A notification as expo-notifications hands it over: its request and when it came (iOS: seconds since the epoch). */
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
    /** A notification that came while the app is in front, or was tapped. */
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
        // expo-notifications' iOS record is `timeIntervalSince1970`, in seconds; the inbox counts ms.
        receivedAt: notification.date * 1000,
    };
}

export function createPresentedInbox(deps: PresentedInboxDeps): PresentedInbox {
    const handled = new Set<string>();
    /** Every entry seen and not handled yet, its notification still delivered or not. */
    const pending = new Map<string, InboxFile>();
    const keep = (notification: NotificationLike) => {
        const entry = entryOf(notification);
        if (entry !== null && !handled.has(entry.id) && !pending.has(entry.id)) {
            pending.set(entry.id, entry);
        }
    };

    return {
        async read() {
            for (const notification of await deps.presented()) {
                keep(notification);
            }
            return {
                entries: [...pending.values()].sort((a, b) => a.receivedAt - b.receivedAt),
                unreadable: [],
            };
        },
        async remove(ids) {
            for (const id of ids) {
                handled.add(id);
                pending.delete(id);
            }
        },
        receive: keep,
    };
}
