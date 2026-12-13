import { notificationTarget, type PresentedLike, staleApprovalNotifications } from './taps';

// Clearing a settled approval's notifications, by reconciliation. Nothing is
// kept between runs: each run lists the notifications the phone still shows,
// reads each named approval, and dismisses the ones for a request that is no
// longer pending (or gone). A read that fails (offline, a timeout) or a
// dismissal that fails leaves the notification in the tray, so the next run
// (a return to the foreground, a push) does the work again, also after a
// restart: the delivered notification is the record of what is left to do.

const APPROVAL_TAG = /^approval:(.+)$/;

export interface ApprovalReconcileDeps {
    /** The delivered notifications (iOS: expo-notifications' `getPresentedNotificationsAsync`). */
    readonly list: () => Promise<readonly PresentedLike[]>;
    /** A request's view: null when gone, undefined when the read failed. */
    readonly read: (id: string) => Promise<{ readonly status: string } | null | undefined>;
    readonly dismiss: (identifier: string) => Promise<void>;
    readonly onError?: (error: unknown) => void;
}

export interface ApprovalReconciler {
    /** One reconciliation; a call while one runs shares it. Never rejects. */
    run(): Promise<void>;
}

/** The approval ids the delivered notifications name, each once. */
export function deliveredApprovalIds(presented: readonly PresentedLike[]): string[] {
    const ids = new Set<string>();
    for (const item of presented) {
        const tag = notificationTarget(item.request)?.tag;
        const id = tag === null || tag === undefined ? undefined : APPROVAL_TAG.exec(tag)?.[1];
        if (id !== undefined) {
            ids.add(id);
        }
    }
    return [...ids];
}

export function createApprovalReconciler(deps: ApprovalReconcileDeps): ApprovalReconciler {
    const { onError = () => {} } = deps;
    let running: Promise<void> | null = null;

    const once = async () => {
        const presented = await deps.list();
        for (const id of deliveredApprovalIds(presented)) {
            try {
                const view = await deps.read(id);
                if (view === undefined || (view !== null && view.status === 'pending')) {
                    continue;
                }
                await Promise.all(staleApprovalNotifications(presented, id).map((one) => deps.dismiss(one)));
            } catch (error) {
                onError(error);
            }
        }
    };

    return {
        run() {
            running ??= once()
                .catch(onError)
                .finally(() => {
                    running = null;
                });
            return running;
        },
    };
}
