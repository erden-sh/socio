import { nextTurn } from '@socio/data/events';
import type { ApprovalView } from '@socio/shared/approvals';
import { dotAvatarPath } from '@socio/shared/mascot';

import type { ApprovalsShape } from '../approvals/contract.js';

import type { NotificationsWorkspaceShape, NotifierShape, PersonNotice } from './contract.js';

/**
 * Tags of approval pushes: `approval:<id>`. The phone keeps this prefix
 * for them (apps/mobile/src/push/inbox.ts, `APPROVAL_TOPIC`).
 */
export const APPROVAL_PUSH_TAG = 'approval:';

/** The page of one approval, as the web and the phone open it. */
export const approvalPath = (id: string) => `/approvals/${encodeURIComponent(id)}`;

export interface ApprovalPushSources {
    readonly approvals: Pick<ApprovalsShape, 'onPending'>;
    readonly notifier: Pick<NotifierShape, 'notifyPerson'>;
    readonly workspace: Pick<NotificationsWorkspaceShape, 'isDeactivated' | 'dot'>;
    /**
     * Whether the workspace lets notifications show message text (its app
     * policy's `notificationText`), read at each send.
     */
    readonly textShown: () => boolean;
    readonly log: (line: string) => void;
}

/** The notice for an approval waiting for its person. */
export function approvalPush(
    view: Pick<ApprovalView, 'id' | 'dotId' | 'dotName' | 'summary'>,
    origin: { userId: string; threadId: string | null },
    sources: Pick<ApprovalPushSources, 'workspace' | 'textShown'>,
): PersonNotice {
    const dot = sources.workspace.dot(view.dotId);
    const socio = dot?.name ?? view.dotName;
    return {
        userId: origin.userId,
        // Looking at the chat that asked shows its card: nothing is sent then.
        ...(origin.threadId ? { threadId: origin.threadId } : {}),
        dotId: view.dotId,
        trigger: 'approval_requested',
        causeId: view.id,
        from: socio,
        title: (t) => t('notifications:approval.title', { socio }),
        titleOnly: true,
        // The request's one line, written for the person who decides it.
        message: view.summary,
        path: approvalPath(view.id),
        ...(dot ? { icon: dotAvatarPath(dot) } : {}),
        tag: `${APPROVAL_PUSH_TAG}${view.id}`,
        // Telegram has its own approval message, with Approve and Deny buttons
        // (approvals/notices.ts).
        channels: ['push'],
        ...(sources.textShown() ? {} : { hideText: true }),
    };
}

/**
 * A push to the person an approval waits for, so they can decide it away
 * from the computer. Only that person decides a request (nobody else,
 * admins included, sees it), so only they are told; never the socio that
 * asked. `onPending` hears each new request once: a request answered by a
 * bypass or an auto review never waits, and one a socio asks again is
 * answered with the waiting request (`findPending`, `requestBound`), so
 * each approval sends at most one push. Its tag replaces an earlier push
 * of the same approval on the device. The words follow `notifyPerson`:
 * nothing while the person looks at the chat that asked, a toast while
 * they use Socio elsewhere, else their push devices, private when they
 * chose so or the workspace's policy keeps text out of notifications.
 *
 * It is sent after the request is stored, on a later turn of the event
 * loop, and never fails or delays it: a failure is logged without
 * anything that identifies the person or the request.
 */
export function approvalPushes(sources: ApprovalPushSources) {
    sources.approvals.onPending((view, origin) => {
        void (async () => {
            await nextTurn();
            if (sources.workspace.isDeactivated(origin.userId)) {
                return;
            }
            await sources.notifier.notifyPerson(approvalPush(view, origin, sources));
        })().catch(() => sources.log('Approvals: the push for a waiting request could not be sent.'));
    });
}
