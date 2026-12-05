import type { ApprovalView } from '@socio/shared/approvals';
import { inertText } from '@socio/shared/text/inert-text';

import { asksTo } from '../chat/approval-card';
import { approvals, approvalsPage, inbox, type Words } from '../i18n/words';

// The approvals list and the Inbox's approval rows, under Node. The rows are
// the scope's `approvals` collection: the person's own requests, waiting and
// recently decided, at most the server's 100 most recent. Each card on the
// list and the request's own page is the chat's approval card
// (src/chat/approval-card.ts); this says which show, in what order.
// - **The list** (`/approvals`, the web's page): the requests waiting first,
//   then the recent decisions, each newest first, the decisions at most the
//   server's 50 (src/server/approvals/views.ts).
// - **The Inbox:** the requests waiting come first, the newest few as rows
//   that open the request's page, then "See all" with the count, which opens
//   the list.

/** How many recent decisions the list shows: the web's (the server's `recent`). */
export const RECENT_SHOWN = 50;

/** How many waiting requests the Inbox shows as rows before "See all". */
export const INBOX_APPROVALS_SHOWN = 3;

/** The list's first line, the web ApprovalsPage's description; its section titles are the web page's too. */
export const APPROVALS_INTRO = approvalsPage('description');
export const WAITING_TITLE = approvalsPage('waiting.title');
export const RECENT_TITLE = approvalsPage('recent.title');
export const NOTHING_WAITING = approvalsPage('waiting.none');
export const NO_DECISIONS = approvalsPage('recent.none');
/** The Inbox's row under its approvals, which opens the list (`app.inbox`). */
export const SEE_ALL = inbox('approvals.see-all');
/** What a screen reader adds to an Inbox approval row: tapping it opens the request. */
export const OPENS_REQUEST = inbox('approvals.opens');
export const REQUEST_TITLE = approvals('request.title');
export const READING_REQUEST = approvals('request.reading');
export const READ_WHEN_ONLINE = approvals('request.read-when-online');

/** The web's path for the list, and for one request (Telegram's notices link there too). */
export const APPROVALS_PATH = '/approvals';
export const approvalPath = (id: string) => `${APPROVALS_PATH}/${encodeURIComponent(id)}`;

export interface ApprovalsListView {
    /** Waiting, newest first. */
    readonly waiting: readonly ApprovalView[];
    /** Decided, newest decision first, at most RECENT_SHOWN. */
    readonly recent: readonly ApprovalView[];
    /** "Waiting for you", with "· 3 waiting" when something waits: the section's heading. */
    readonly waitingTitle: Words;
}

const decidedAt = (view: ApprovalView) => view.decidedAt ?? view.createdAt;

export function approvalsList(views: readonly ApprovalView[]): ApprovalsListView {
    const waiting = views.filter((view) => view.status === 'pending').sort((a, b) => b.createdAt - a.createdAt);
    const recent = views
        .filter((view) => view.status !== 'pending')
        .sort((a, b) => decidedAt(b) - decidedAt(a) || b.createdAt - a.createdAt)
        .slice(0, RECENT_SHOWN);
    return {
        waiting,
        recent,
        waitingTitle: waiting.length === 0 ? WAITING_TITLE : approvals('list.waiting-count', { count: waiting.length }),
    };
}

/**
 * One waiting request as an Inbox row, in the approval card's words (chat/approval-card.ts, which
 * the chat's card, its bar and the Approvals page share).
 */
export interface ApprovalRow {
    readonly id: string;
    /** "Ada asks to create datasets". */
    readonly title: Words;
    /** The module's one line, as inert text; null when it has none. */
    readonly summary: string | null;
    /** "Ada asks to create datasets. Needs your approval", then the summary. */
    readonly accessibilityLabel: Words;
}

export interface InboxApprovals {
    /** The newest waiting requests, at most INBOX_APPROVALS_SHOWN. */
    readonly rows: readonly ApprovalRow[];
    /** How many wait in all. */
    readonly waiting: number;
    /** "See all approvals" with the count, for a screen reader. */
    readonly seeAllLabel: Words;
}

export function inboxApprovals(views: readonly ApprovalView[]): InboxApprovals {
    const { waiting } = approvalsList(views);
    const rows = waiting.slice(0, INBOX_APPROVALS_SHOWN).map((view) => {
        const title = asksTo(view);
        const summary = view.summary.trim() === '' ? null : inertText(view.summary, { max: 400 });
        return {
            id: view.id,
            title,
            summary,
            accessibilityLabel:
                summary === null
                    ? approvals('inbox.label', { title })
                    : approvals('inbox.label', { context: 'summary', title, summary }),
        };
    });
    return {
        rows,
        waiting: waiting.length,
        seeAllLabel: inbox('approvals.see-all-label', { count: waiting.length }),
    };
}
