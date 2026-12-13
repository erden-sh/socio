import { dismissNotificationAsync, getPresentedNotificationsAsync } from 'expo-notifications';
import { Platform } from 'react-native';

import { type ApprovalReconciler, createApprovalReconciler } from '../push';

import { activeScope } from './active-scope';

// Settled approvals' notifications (src/push/approval-reconcile.ts). An
// approval's waiting and settled pushes share the tag `approval:<id>`; once the
// approvals API says the request is no longer pending (or gone), every
// delivered notification with that tag is dismissed: nothing the system lists
// tells the settled one from the waiting one, and a stale "needs your
// approval" is worse than a settled push not yet seen. Nothing is stored: a
// failed read or dismissal leaves the notification delivered, so the next run
// (each return to the foreground and each drain) finds it again, also after a
// restart.
//
// iOS only: the extension keeps the tag in the notification's `userInfo.socio`,
// which expo-notifications lists. Android's messaging service posts each push
// under an id from its message id and keeps no tag-to-id map, so clearing there
// needs a socio-push change (a cancel-by-tag call); until then the waiting
// notification stays in the tray after the request is settled.

/** The reconciler for the open workspace's approvals, or null off iOS. */
export function createPlatformApprovalReconciler(onError: (error: unknown) => void): ApprovalReconciler | null {
    if (Platform.OS !== 'ios') {
        return null;
    }
    return createApprovalReconciler({
        list: () => getPresentedNotificationsAsync(),
        read: async (id) => {
            const state = activeScope.get();
            // No workspace open: nothing is read, so nothing is dismissed (the notification stays for later).
            return state.kind === 'open' ? state.scope.approvals.refresh(id) : undefined;
        },
        dismiss: (identifier) => dismissNotificationAsync(identifier),
        onError,
    });
}
