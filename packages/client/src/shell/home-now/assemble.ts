import type { ApprovalView } from '@socio/shared/approvals';
import { ISSUE_PRIORITIES, type IssueSummary } from '@socio/shared/issues/issue-types';
import type { RecentPage } from '@socio/shared/pages/page-library';
import { isRoom } from '@socio/shared/rooms/room-view';
import type { RoomInvite } from '@socio/shared/rooms/rooms';
import type { Conversation, Task } from '@socio/shared/types';

const FINISHED = new Set<IssueSummary['status']>(['done', 'wont_fix']);
export interface HomeSources {
    /** The person's own requests still pending (`GET /api/approvals`). */
    approvals: readonly ApprovalView[];
    /** Room invitations waiting for their answer. */
    invites: readonly RoomInvite[];
    /** Issues assigned to them, finished ones included (`GET /api/issues?assignee=`). */
    issues: readonly IssueSummary[];
    /** Their live chats and Rooms, as the sidebar has them. */
    conversations: readonly Conversation[];
    /**
     * When each chat last had a turn (`GET /api/runs/latest`); 0 for one
     * only schedules have run in.
     */
    latestTurns: Readonly<Record<string, number>>;
    /** Pages they last worked with (`GET /api/pages/recent`). */
    pages: readonly RecentPage[];
    /** Their own scheduled tasks (`/api/state`). */
    tasks: readonly Task[];
    /** The workspace's socios are paused: nothing is coming up. */
    paused: boolean;
    /** "Waiting on you" is on the page: a chat it lists isn't listed again. */
    waitingShown: boolean;
}

export type ResumeItem =
    | { kind: 'chat'; chat: Conversation; at: number; unread: number }
    | { kind: 'page'; page: RecentPage; at: number };

export interface HomeSections {
    /** Blocked until the person acts: nothing else goes here. */
    waiting: { approvals: ApprovalView[]; invites: RoomInvite[] };
    assigned: IssueSummary[];
    resume: ResumeItem[];
    upcoming: Task[];
}

/**
 * The first `count` rows of a list, and how many it leaves out: every list
 * says how many, so a low count never hides anything without a word.
 */
export const take = <T>(list: readonly T[], count: number) => ({
    shown: list.slice(0, count),
    more: Math.max(0, list.length - count),
});

/**
 * What the new Home's widgets show, by rule (socio-196): no model, only
 * what the person may already see. Each list is whole, in order; a widget
 * shows as many rows as it is set to.
 *
 * Waiting on you: pending approvals (soonest to expire first) and Room
 * invitations. Assigned to you: their open issues by priority, then latest
 * change. Pick up: Rooms with unread turns first (private chats have no
 * read state), then chats and pages by when they were last used; a chat
 * only schedules have run in isn't listed, nor one with a pending approval
 * while "Waiting on you" is there to say so. Coming up: scheduled tasks by
 * next run, none while socios are paused.
 */
export function assembleHome(sources: HomeSources): HomeSections {
    const approvals = sources.approvals
        .filter((approval) => approval.status === 'pending')
        .toSorted((a, b) => a.expiresAt - b.expiresAt);
    // `ISSUE_PRIORITIES` runs from the most pressing down.
    const rank = (issue: IssueSummary) => ISSUE_PRIORITIES.indexOf(issue.priority);
    const assigned = sources.issues
        .filter((issue) => !FINISHED.has(issue.status))
        .toSorted((a, b) => rank(a) - rank(b) || b.updatedAt - a.updatedAt);

    const asking = new Set(
        sources.waitingShown ? approvals.flatMap((approval) => (approval.threadId ? [approval.threadId] : [])) : [],
    );
    const chats = sources.conversations
        .filter((chat) => !chat.archivedAt && !asking.has(chat.id))
        .map((chat) => ({
            kind: 'chat' as const,
            chat,
            at: sources.latestTurns[chat.id] ?? chat.createdAt,
            unread: isRoom(chat) ? (chat.unread ?? 0) : 0,
        }));
    const latestFirst = (a: ResumeItem, b: ResumeItem) => b.at - a.at;
    const unread = chats.filter((item) => item.unread > 0).toSorted(latestFirst);
    const recent: ResumeItem[] = [
        ...chats.filter((item) => !item.unread && item.at > 0),
        ...sources.pages.map((page) => ({ kind: 'page' as const, page, at: page.at })),
    ].toSorted(latestFirst);

    const upcoming = sources.paused
        ? []
        : sources.tasks
              .filter((task) => task.status === 'scheduled' && task.nextRunAt !== null)
              .toSorted((a, b) => a.nextRunAt! - b.nextRunAt!);

    return {
        waiting: { approvals, invites: [...sources.invites] },
        assigned,
        resume: [...unread, ...recent],
        upcoming,
    };
}
