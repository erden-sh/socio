import { dismissNotificationAsync, getPresentedNotificationsAsync } from 'expo-notifications';
import { Platform } from 'react-native';

import { staleApprovalNotifications } from '../push';

// Settled approvals' notifications. An approval's waiting and settled pushes
// share the tag `approval:<id>`, so once the approvals API says the request is
// no longer pending (src/push/inbox.ts) every delivered notification with that
// tag is dismissed: nothing the system lists tells the settled one from the
// waiting one, and a stale "needs your approval" is worse than a settled push
// not yet seen.
//
// iOS only: the extension keeps the tag in the notification's `userInfo.socio`,
// which expo-notifications lists. Android's messaging service posts each push
// under an id from its message id and keeps no tag-to-id map, so clearing there
// needs a socio-push change (a cancel-by-tag call); until then the waiting
// notification stays in the tray after the request is settled.

/** Clears a settled approval's notifications; false when listing or dismissing failed (the caller retries). */
export async function clearSettledApproval(approvalId: string, onError: (error: unknown) => void): Promise<boolean> {
    if (Platform.OS !== 'ios') {
        return true;
    }
    try {
        const presented = await getPresentedNotificationsAsync();
        await Promise.all(staleApprovalNotifications(presented, approvalId).map((id) => dismissNotificationAsync(id)));
        return true;
    } catch (error) {
        onError(error);
        return false;
    }
}
