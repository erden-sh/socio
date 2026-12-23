import { nextTurn } from '@socio/data/events';
import { approvalSummary } from '@socio/shared/approval-words';
import type { ApprovalView } from '@socio/shared/approvals';
import { dotAvatarPath } from '@socio/shared/mascot';

import type { ApprovalsShape } from '../approvals/contract.js';

import type { NotificationsWorkspaceShape, NotifierShape, PersonNotice } from './contract.js';
import type { ApprovalPushRepository, ApprovalResolution } from './domain/repositories.js';

/**
 * Tags of approval pushes: `approval:<id>`. The phone keeps this prefix
 * for them (apps/mobile/src/push/inbox.ts, `APPROVAL_TOPIC`).
 */
export const APPROVAL_PUSH_TAG = 'approval:';

/** The page of one approval, as the web and the phone open it. */
export const approvalPath = (id: string) => `/approvals/${encodeURIComponent(id)}`;

export interface ApprovalPushSources {
    readonly approvals: Pick<ApprovalsShape, 'onPending' | 'onResolved' | 'get'>;
    readonly notifier: Pick<NotifierShape, 'notifyPerson'>;
    readonly workspace: Pick<NotificationsWorkspaceShape, 'isDeactivated' | 'dot'>;
    /** Each approval's pushes, claimed once (`notification_approval_pushes`). */
    readonly ledger: ApprovalPushRepository;
    /**
     * Whether the workspace lets notifications show message text (its app
     * policy's `notificationText`), read at each send.
     */
    readonly textShown: () => boolean;
    readonly log: (line: string) => void;
    readonly now?: () => number;
}

/** What both pushes of an approval name. */
type ApprovalSubject = Pick<ApprovalView, 'id' | 'dotId' | 'summary'> &
    Partial<Pick<ApprovalView, 'words'>> & { dotName?: string };

/** The fields both pushes of one approval share: its tag, link, socio and text. */
function approvalNotice(
    view: ApprovalSubject,
    userId: string,
    sources: Pick<ApprovalPushSources, 'workspace' | 'textShown'>,
) {
    const dot = sources.workspace.dot(view.dotId);
    const socio = dot?.name ?? view.dotName;
    return {
        socio,
        notice: {
            userId,
            dotId: view.dotId,
            causeId: view.id,
            // The request's one line, written for the person who decides it,
            // in their language when it has words (else as stored).
            message: view.words ? (t) => approvalSummary(view, t) : view.summary,
            path: approvalPath(view.id),
            ...(dot ? { icon: dotAvatarPath(dot) } : {}),
            tag: `${APPROVAL_PUSH_TAG}${view.id}`,
            titleOnly: true,
            // Telegram has its own approval message, with Approve and Deny
            // buttons (approvals/notices.ts).
            channels: ['push'],
            ...(sources.textShown() ? {} : { hideText: true }),
        } satisfies Partial<PersonNotice>,
    };
}

/** The notice for an approval waiting for its person. */
export function approvalPush(
    view: Pick<ApprovalView, 'id' | 'dotId' | 'dotName' | 'summary'> & Partial<Pick<ApprovalView, 'words'>>,
    origin: { userId: string; threadId: string | null },
    sources: Pick<ApprovalPushSources, 'workspace' | 'textShown'>,
): PersonNotice {
    const { socio, notice } = approvalNotice(view, origin.userId, sources);
    return {
        ...notice,
        // Looking at the chat that asked shows its card: nothing is sent then.
        ...(origin.threadId ? { threadId: origin.threadId } : {}),
        trigger: 'approval_requested',
        from: socio ?? view.dotName,
        title: (t) => t('notifications:approval.title', { socio: socio ?? view.dotName }),
    };
}

/**
 * The notice that replaces an approval's push once it is settled: the same
 * tag and link, its title says how. It goes out whatever the person is
 * doing (they may have decided on another device), and its title holds no
 * request text, so private mode shows it too, without the summary.
 */
export function approvalResolvedPush(
    view: ApprovalSubject,
    userId: string,
    resolution: ApprovalResolution,
    sources: Pick<ApprovalPushSources, 'workspace' | 'textShown'>,
): PersonNotice {
    const { socio, notice } = approvalNotice(view, userId, sources);
    return {
        ...notice,
        trigger: 'approval_resolved',
        // Never shown: the title names the socio (`titleOnly`, `safeTitle`).
        from: socio ?? '',
        title: (t) => t(`notifications:approval.${resolution}`, { socio: socio ?? t('notifications:approval.socio') }),
        safeTitle: true,
        replaces: true,
    };
}

/**
 * Pushes to the person an approval waits for, so they can decide it away
 * from the computer, and the push that replaces it once it is settled.
 *
 * - **Who.** Only that person decides a request (nobody else, admins
 *   included, sees it), so only they are told; never the socio that asked.
 * - **Waiting.** `onPending` hears each new request: one answered by a
 *   bypass or an auto review never waits, and one a socio asks again is
 *   answered with the waiting request (`findPending`, `requestBound`). The
 *   words follow `notifyPerson`: nothing while the person looks at the
 *   chat that asked, a toast while they use Socio elsewhere, else their
 *   push devices, private when they chose so or the workspace's policy
 *   keeps text out of notifications.
 * - **Settled.** `onResolved` hears the person's decision or the expiry. If
 *   the waiting push went out, a second one with the same tag and link
 *   says it was approved, denied or expired, so the device replaces or
 *   clears the first. A request settled while its waiting push is still on
 *   its way gets that push from the waiting side once it went out.
 * - **Once.** Each step is claimed in `notification_approval_pushes`
 *   before it is sent: a retry, a restart or a second runtime never sends
 *   either push twice. The waiting push is sent only if the request is
 *   still pending once claimed, so it never follows its settling.
 *
 * Both are sent after the change is stored, on a later turn of the event
 * loop, and never fail or delay it: a failure is logged without anything
 * that identifies the person or the request.
 */
export function approvalPushes(sources: ApprovalPushSources) {
    const now = sources.now ?? Date.now;
    const fail = (line: string) => () => sources.log(line);

    const pushed = (report: Awaited<ReturnType<NotifierShape['notifyPerson']>>) =>
        report.channels.some((channel) => channel.channel === 'push' && channel.sent > 0);

    const sendResolved = async (view: ApprovalSubject, userId: string, resolution: ApprovalResolution) => {
        if (sources.workspace.isDeactivated(userId)) {
            return;
        }
        await sources.notifier.notifyPerson(approvalResolvedPush(view, userId, resolution, sources));
    };

    sources.approvals.onPending((view, origin) => {
        void (async () => {
            await nextTurn();
            if (sources.workspace.isDeactivated(origin.userId)) {
                return;
            }
            if (!(await sources.ledger.claim(view.id, origin.userId, now()))) {
                return;
            }
            // Read after the claim: a decision committed before this read is
            // seen here, and one after it finds the claim (`resolve`), so a
            // request settled in the turn it was asked never sends its
            // waiting push.
            const current = await sources.approvals.get(view.id, origin.userId).catch(() => undefined);
            if (current?.status !== 'pending') {
                return;
            }
            const report = await sources.notifier.notifyPerson(approvalPush(view, origin, sources));
            if (!pushed(report)) {
                return;
            }
            const { resolution } = await sources.ledger.pushed(view.id, now());
            // Settled while this push was on its way: replace it now.
            if (resolution) {
                await sendResolved(view, origin.userId, resolution);
            }
        })().catch(fail('Approvals: the push for a waiting request could not be sent.'));
    });

    sources.approvals.onResolved((request, event) => {
        void (async () => {
            await nextTurn();
            const claimed = await sources.ledger.resolve(request.id, request.userId, event.status, now());
            if (claimed?.pushed) {
                await sendResolved(request, request.userId, event.status);
            }
        })().catch(fail('Approvals: the push for a settled request could not be sent.'));
    });
}
