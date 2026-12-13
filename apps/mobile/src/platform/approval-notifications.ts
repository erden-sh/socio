import { dismissNotificationAsync, getPresentedNotificationsAsync } from 'expo-notifications';
import { Platform } from 'react-native';

import { staleApprovalNotifications } from '../push';

// Settled approvals' notifications. An approval's waiting and settled pushes
// share the tag `approval:<id>`, so once the approvals API says the request is
// no longer pending (src/push/inbox.ts) the older notification for it is
// stale: every one in the tray for that tag is dismissed but the newest, which
// is the settled push itself (it comes after the waiting one).
//
// iOS only: the extension keeps the tag in the notification's `userInfo.socio`,
// which expo-notifications lists. Android's messaging service posts each push
// under an id from its message id and keeps no tag-to-id map, so clearing there
// needs a socio-push change (a cancel-by-tag call); until then the waiting
// notification stays in the tray after the request is settled.

/** Clears the older notifications of a settled approval. Never rejects. */
export async function clearSettledApproval(approvalId: string, onError: (error: unknown) => void): Promise<void> {
    if (Platform.OS !== 'ios') {
        return;
    }
    try {
        const presented = await getPresentedNotificationsAsync();
        await Promise.all(staleApprovalNotifications(presented, approvalId).map((id) => dismissNotificationAsync(id)));
    } catch (error) {
        onError(error);
    }
}
