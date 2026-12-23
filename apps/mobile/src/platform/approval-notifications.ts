import { dismissNotificationAsync, getPresentedNotificationsAsync } from 'expo-notifications';

import { cancelTag, deliveredTags } from '../../modules/socio-push';
import { APPROVAL_TOPIC, approvalIdOf, type DeliveredApproval, notificationTarget } from '../push';

// The delivered approval notifications, listed and cleared natively, for the
// cleanup in src/push/approval-cleanup.ts (bound in push-taps.ts):
// - iOS: expo-notifications' presented notifications, each one's workspace and
//   tag read from `userInfo.socio` (the extension's, `notificationTarget`);
//   clearing one approval dismisses every notification presented with its
//   workspace and tag, the waiting and the settled push alike.
// - Android: socio-push's `deliveredTags` and `cancelTag`: the messaging
//   service keeps an approval's notification under one key per workspace and
//   tag (PushNotifier.kt), which expo-notifications can't see.

/** How the delivered approval notifications are listed and cleared on one platform. */
export interface ApprovalNotifications {
    list(): Promise<DeliveredApproval[]>;
    dismiss(workspaceId: string, approvalId: string): Promise<void>;
}

type Presented = Awaited<ReturnType<typeof getPresentedNotificationsAsync>>[number];

const approvalOf = (presented: Presented) => {
    const target = notificationTarget(presented.request);
    const approvalId = approvalIdOf(target?.tag);
    return target === null || approvalId === null ? null : { workspaceId: target.workspaceId, approvalId };
};

export const iosApprovalNotifications: ApprovalNotifications = {
    async list() {
        return (await getPresentedNotificationsAsync()).flatMap((presented) => approvalOf(presented) ?? []);
    },
    async dismiss(workspaceId, approvalId) {
        const presented = await getPresentedNotificationsAsync();
        await Promise.all(
            presented
                .filter((each) => {
                    const approval = approvalOf(each);
                    return approval?.workspaceId === workspaceId && approval.approvalId === approvalId;
                })
                .map((each) => dismissNotificationAsync(each.request.identifier)),
        );
    },
};

export const androidApprovalNotifications: ApprovalNotifications = {
    async list() {
        return (await deliveredTags()).flatMap(({ workspaceId, tag }) => {
            const approvalId = approvalIdOf(tag);
            return approvalId === null ? [] : [{ workspaceId, approvalId }];
        });
    },
    dismiss: (workspaceId, approvalId) => cancelTag(workspaceId, `${APPROVAL_TOPIC}${approvalId}`),
};

/** None at all: a build without socio-push lists nothing and clears nothing. */
export const noApprovalNotifications: ApprovalNotifications = {
    list: async () => [],
    dismiss: async () => {},
};
