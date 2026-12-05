import type { ApprovalView } from '@socio/shared/approvals';
import type { InAppNotice } from '@socio/shared/notifications';
import { pageTitle } from '@socio/shared/pages/page-draft';
import type { Conversation, Dot, State } from '@socio/shared/types';

import { inbox, type Line, settings, type Words } from '../i18n/words';
import type { PageConflict } from '../sync/page-conflicts';

import { type InboxApprovals, inboxApprovals } from './approvals';
import { byNewest, type ChatRow, chatList } from './chat-list';
import { UNTITLED_PAGE_LINE } from './space-library';

// What needs the person's attention, at the top of Chats (CB-455; it was the
// Inbox tab until the owner dropped it, 2026-11-19). Until the server keeps a
// notification history, the app builds it from what the scope holds, in this
// order (`sections`):
// 1. the approvals waiting for the person (approvals.ts: the newest few, then
//    See all);
// 2. the in-app notices, the server's mentions among them, newest first: with
//    `now`, only the last day's (the server's 24 h), since the device keeps up
//    to 200 and each already showed as a banner: older ones would hold the
//    section open at the top of Chats for good;
// 3. the room invites (room-invites.ts's `inviteRows`: none while rooms are off);
// 4. the rooms with unread, from the chat list's own rows (so the same rules:
//    no archived chat, rooms only while they're on, unread capped);
// 5. the row saying notifications are off (the phone's permission is denied).
// A part with nothing in it isn't a section. The Chats tab's badge
// (`attentionCount`) counts what waits on the person: each approval waiting,
// room invite and room with unread; not the notices, which showed as banners,
// nor the notifications row, a setting.
// What the Inbox held about Spaces is at the top of the Spaces tab's list
// instead (the owner, 2026-11-20; `spacesAttentionView`): the pages changed
// elsewhere while the person's edits waited (one row per page with a
// conflict, oldest first, each opening the page under the conflict banner),
// which the Spaces tab's badge counts (`spacesAttention`). No React Native,
// so tests/shell runs it under Node.
// Every word of the app's own is a key of `app.inbox` (a section's heading, a
// notice with no title, a page's line), said by the screen; a notice's title
// and words, a room's, a page's and a Space's names are data, as they are.

/** The sections' headings; the approvals' is the module's name (`modules:title.approvals`). */
export const SECTION_TITLES = {
    notices: inbox('sections.notices'),
    invites: inbox('sections.invites'),
    rooms: inbox('sections.rooms'),
    notifications: inbox('sections.notifications'),
} as const satisfies Record<Exclude<InboxSection, 'approvals'>, Words>;

/** A notice the server sent with no title. */
export const UNTITLED_NOTICE = inbox('notices.untitled');

export interface NoticeRow {
    readonly id: string;
    /** The notice's title, as the server wrote it, else UNTITLED_NOTICE. */
    readonly title: Line;
    /** The notice's words, or null when it has none. */
    readonly body: string | null;
    /** The web path it opens (opening it comes later). */
    readonly link: string;
    /** What a screen reader says for the row: its title and words, joined by ", " as a row's label parts are. */
    readonly label: readonly Line[];
}

/** A room invite, from the scope's `roomInvites` (room-invites.ts's `inviteRows`). */
export interface InviteRow {
    readonly id: string;
    /** The room's name. */
    readonly title: string;
    /** Who invited the person and how many are in it (room-invites.ts's `invitedLine`). */
    readonly subtitle: Words | null;
    readonly accessibilityLabel: Words;
}

/** A page changed elsewhere while the person's edits to it waited: it opens the page, under the conflict banner. */
export interface PageConflictRow {
    /** The page's id: one row per page. */
    readonly id: string;
    readonly spaceId: string;
    /** The page's title, else "Untitled page". */
    readonly title: Line;
    /** The Space's name, with how many versions of the person's wait when more than one. */
    readonly subtitle: Line;
    readonly accessibilityLabel: Words;
}

/** The heading over the pages with conflicts, at the top of the Spaces list. */
export const PAGES_CHANGED = inbox('pages.title');
/** A Space the phone doesn't list. */
const SOME_SPACE = inbox('pages.some-space');
/** What a screen reader adds to a page's row: tapping it opens the page. */
export const OPENS_PAGE = inbox('pages.opens');

/**
 * One row per page with conflicts (`allPageConflicts`, oldest first), in the
 * order of each page's oldest: the page's title as it is now (theirs), else as
 * the person wrote it. `spaceName` is the Space's name, or null when the phone
 * doesn't list it.
 */
export function pageConflictRows(
    conflicts: readonly PageConflict[],
    spaceName: (spaceId: string) => string | null,
): PageConflictRow[] {
    const byPage = new Map<string, PageConflict[]>();
    for (const conflict of conflicts) {
        const list = byPage.get(conflict.pageId);
        if (list === undefined) {
            byPage.set(conflict.pageId, [conflict]);
        } else {
            list.push(conflict);
        }
    }
    return [...byPage.values()].map((list) => {
        const [oldest] = list as [PageConflict, ...PageConflict[]];
        const title: Line = pageTitle(oldest.theirs?.title ?? oldest.mine.title) || UNTITLED_PAGE_LINE;
        const spaceId = oldest.theirs?.spaceId ?? oldest.spaceId;
        const space: Line = spaceName(spaceId) ?? SOME_SPACE;
        // More than one version of the person's waits: the line says how many, as a plural.
        const many = list.length > 1;
        return {
            id: oldest.pageId,
            spaceId,
            title,
            subtitle: many ? inbox('pages.line', { space, count: list.length }) : space,
            accessibilityLabel: inbox(
                'pages.label',
                many ? { title, space, context: 'versions', count: list.length } : { title, space },
            ),
        };
    });
}

/** What the attention section at the top of Chats shows, in order. */
export type InboxSection = 'approvals' | 'notices' | 'invites' | 'rooms' | 'notifications';

/** What the attention section takes beyond the scope's collections: room invites and the notification permission. */
export interface InboxExtras {
    readonly invites?: readonly InviteRow[];
    /** The phone's notifications are denied for Socio (the notification ask's `notificationsDenied`). */
    readonly notificationsDenied?: boolean;
    /** The clock, in ms: given, only the notices of the last day (`NOTICE_DAY_MS`) show. */
    readonly now?: number;
}

/** How long a notice stays in the attention section: the server's day. */
export const NOTICE_DAY_MS = 24 * 60 * 60_000;

/** The denied row's words: Settings' own (its Notifications row says them too, src/push/permission-ask.ts). */
export const NOTIFICATIONS_OFF = settings('notifications.off');
export const NOTIFICATIONS_OFF_HINT = settings('notifications.off-note');

export interface InboxView {
    /** The sections that have something, in the Inbox's order. */
    readonly sections: readonly InboxSection[];
    readonly approvals: InboxApprovals;
    /** Newest first. */
    readonly notices: readonly NoticeRow[];
    /** Rooms with unread, in the chat list's order. */
    readonly rooms: readonly ChatRow[];
    readonly invites: readonly InviteRow[];
    readonly notificationsDenied: boolean;
    /** Nothing to show. */
    readonly empty: boolean;
}

export function inboxView(
    approvals: readonly ApprovalView[],
    notices: readonly InAppNotice[],
    conversations: readonly Conversation[],
    dots: readonly Dot[],
    state: Pick<State, 'settings'> | null | undefined,
    extras: InboxExtras = {},
): InboxView {
    const waiting = inboxApprovals(approvals);
    const now = extras.now;
    const recent = now === undefined ? notices : notices.filter((notice) => now - notice.createdAt < NOTICE_DAY_MS);
    const noticeRows = [...recent].sort(byNewest).map((notice) => {
        const title: Line = notice.title.trim() === '' ? UNTITLED_NOTICE : notice.title;
        const body = notice.body.trim() === '' ? null : notice.body;
        return {
            id: notice.id,
            title,
            body,
            link: notice.link,
            label: body === null ? [title] : [title, body],
        };
    });
    const rooms = chatList(conversations, dots, state).filter((row) => row.room && row.unread !== null);
    const invites = extras.invites ?? [];
    const notificationsDenied = extras.notificationsDenied === true;
    const sections: InboxSection[] = [];
    if (waiting.waiting > 0) {
        sections.push('approvals');
    }
    if (noticeRows.length > 0) {
        sections.push('notices');
    }
    if (invites.length > 0) {
        sections.push('invites');
    }
    if (rooms.length > 0) {
        sections.push('rooms');
    }
    if (notificationsDenied) {
        sections.push('notifications');
    }
    return {
        sections,
        approvals: waiting,
        notices: noticeRows,
        rooms,
        invites,
        notificationsDenied,
        empty: sections.length === 0,
    };
}

/** What the top of the Spaces list shows (the owner, 2026-11-20): the pages changed elsewhere, by their oldest conflict. */
export interface SpacesAttentionView {
    readonly pageConflicts: readonly PageConflictRow[];
    /** Nothing to show: no section. */
    readonly empty: boolean;
}

export function spacesAttentionView(pageConflicts: readonly PageConflictRow[]): SpacesAttentionView {
    return { pageConflicts, empty: pageConflicts.length === 0 };
}

/**
 * What the Spaces tab's badge counts (CB-459): the pages changed elsewhere while the person's edits
 * waited, one per page however many of its saves met the change (as the rows group them).
 */
export function spacesAttention(conflicts: readonly PageConflict[]): number {
    return new Set(conflicts.map((conflict) => conflict.pageId)).size;
}

/** What the Chats tab's badge counts: each approval waiting, room invite and room with unread (the pages are Spaces'). */
export function attentionCount(view: InboxView): number {
    return view.approvals.waiting + view.invites.length + view.rooms.length;
}
