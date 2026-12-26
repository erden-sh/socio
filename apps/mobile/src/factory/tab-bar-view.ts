import type { NeedsYouCard } from './inbox-view';
import type { RowTone, SessionRow } from './sessions-view';

// The words and filters of the Factory tabs' bars (tab-bar.tsx). A filter only narrows what a tab already
// read: nothing is read again, and the tab's badge still counts everything. Under Node, like the views.

export const TAB_AVATAR_PT = 32;
export const FILTER_SYMBOL = 'line.3.horizontal.decrease';
export const SIGN_OUT = 'Sign out';
export const WORKSPACE_MENU_HINT = 'Opens the workspace menu, with Sign out.';
export const workspaceMenuLabel = (name: string) => `${name}, workspace`;

export interface TabFilter<T extends string> {
    readonly id: string;
    /** The button's words and the menu's title. */
    readonly label: string;
    readonly choices: readonly { readonly value: T; readonly label: string }[];
    readonly value: T;
    readonly onChange: (value: T) => void;
}

export type InboxShow = 'all' | 'questions' | 'approvals' | 'sessions' | 'signins';

export const INBOX_SHOW: readonly { readonly value: InboxShow; readonly label: string }[] = [
    { value: 'all', label: 'Everything' },
    { value: 'questions', label: 'Questions' },
    { value: 'approvals', label: 'Approvals' },
    { value: 'sessions', label: 'Sessions' },
    { value: 'signins', label: 'Sign-ins' },
];

/** What a Needs you card is, for the filter: a task's or a session's question or approval, a session, a sign-in. */
function cardShow(card: NeedsYouCard): Exclude<InboxShow, 'all'> {
    switch (card.type) {
        case 'question':
            return 'questions';
        case 'signin':
            return 'signins';
        case 'session':
            return 'sessions';
        case 'approval':
            // A session's own ask that asks questions (AskUserQuestion) is a question; any other ask an approval.
            return 'questions' in card && card.questions !== null ? 'questions' : 'approvals';
    }
}

/** Needs you's cards the filter shows. */
export const showCards = (cards: readonly NeedsYouCard[], show: InboxShow) =>
    show === 'all' ? cards : cards.filter((card) => cardShow(card) === show);

export type SessionsShow = 'all' | RowTone;

export const SESSIONS_SHOW: readonly { readonly value: SessionsShow; readonly label: string }[] = [
    { value: 'all', label: 'Everything' },
    { value: 'waiting', label: 'Waiting on you' },
    { value: 'working', label: 'Working' },
    { value: 'failed', label: 'Failed' },
    { value: 'quiet', label: 'Idle or done' },
];

/** Sessions' rows the filter shows. */
export const showRows = (rows: readonly SessionRow[], show: SessionsShow) =>
    show === 'all' ? rows : rows.filter((row) => row.tone === show);

/** What a filtered tab says when nothing matches. */
export const NOTHING_SHOWN = 'Nothing matches this filter.';
