import { type NeedsYouCard, sessionAskKind } from './inbox-view';
import type { RowGroup, SessionRow } from './sessions-view';

// The words and filters of the Factory tabs' bars (tab-bar.tsx). A filter only narrows what a tab already
// read: nothing is read again, and the tab's badge still counts everything. Under Node, like the views.

/**
 * The workspace's logo (or its letter tile) at a tab root's bar start: 32 pt, its own squircle with no glass circle
 * behind it, the size Socio's tab roots draw it (WorkspaceBarButton).
 */
export const TAB_AVATAR_PT = 32;
/** The tile's fill, the board's teal gradient (140°), and its letter's color: the same in light and dark. */
export const WORKSPACE_TILE = { from: '#4f9d90', to: '#2b6b62', letter: '#ffffff' } as const;
/** The board's other tiles (U1): orange and purple, so the workspaces in a list tell apart. */
const TILES = [
    { from: '#e3a446', to: '#c27a1f', letter: '#ffffff' },
    WORKSPACE_TILE,
    { from: '#8c74f0', to: '#6448d6', letter: '#ffffff' },
] as const;

/** A workspace's tile, picked by its letter, so it is the same in the bar and the Workspaces sheet. */
export function workspaceTile(name: string): (typeof TILES)[number] {
    return TILES[(workspaceLetter(name).codePointAt(0) ?? 0) % TILES.length]!;
}
/** The name the tile's letter comes from where no workspace is open (the fixture build only). */
export const NO_WORKSPACE_NAME = 'Factory';

/** The tile's letter: the workspace name's first letter or digit, upper-cased ("ING" → "I"); "?" for none. */
export function workspaceLetter(name: string): string {
    const first = Array.from(name).find((char) => /[\p{L}\p{N}]/u.test(char));
    return first === undefined ? '?' : first.toLocaleUpperCase();
}

export const FILTER_SYMBOL = 'line.3.horizontal.decrease';
/** The filter button while a choice other than Everything is on: the filled circle, as Mail and Files show it. */
export const FILTER_ON_SYMBOL = 'line.3.horizontal.decrease.circle.fill';
export const WORKSPACE_MENU_HINT = 'Opens your workspaces, with Sign out.';
export const workspaceMenuLabel = (name: string) => `${name}, workspace`;

export interface TabFilter<T extends string> {
    readonly id: string;
    /** The button's words and the menu's title. */
    readonly label: string;
    /** The first is Everything: the filter is off while it is chosen. */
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
            // A session's own ask is a question when it asks questions or a form (its card says Question), else an approval.
            return card.interactive && sessionAskKind(card) !== 'permission' ? 'questions' : 'approvals';
    }
}

/** Needs you's cards the filter shows. */
export const showCards = (cards: readonly NeedsYouCard[], show: InboxShow) =>
    show === 'all' ? cards : cards.filter((card) => cardShow(card) === show);

export type SessionsShow = 'all' | Exclude<RowGroup, 'other'>;

export const SESSIONS_SHOW: readonly { readonly value: SessionsShow; readonly label: string }[] = [
    { value: 'all', label: 'Everything' },
    { value: 'attention', label: 'Waiting on you' },
    { value: 'working', label: 'Working' },
    { value: 'held', label: 'Parked or queued' },
    { value: 'failed', label: 'Failed' },
    { value: 'done', label: 'Idle or done' },
];

/** Sessions' rows the filter shows, by what each is (a state the app doesn't know only under Everything). */
export const showRows = (rows: readonly SessionRow[], show: SessionsShow) =>
    show === 'all' ? rows : rows.filter((row) => row.group === show);

/** What a filtered tab says when nothing matches. */
export const NOTHING_SHOWN = 'Nothing matches this filter.';

/** The choice that is on, or null while the filter shows everything (its first choice). */
export function filterOn<T extends string>(
    filter: Pick<TabFilter<T>, 'choices' | 'value'>,
): { readonly value: T; readonly label: string } | null {
    const choice = filter.choices.find((candidate) => candidate.value === filter.value);
    return choice === undefined || choice === filter.choices[0] ? null : choice;
}

/** What the filter button says to a screen reader: "Show", or "Show: Waiting on you" while a choice is on. */
export function filterButtonLabel<T extends string>(filter: Pick<TabFilter<T>, 'label' | 'choices' | 'value'>): string {
    const on = filterOn(filter);
    return on === null ? filter.label : `${filter.label}: ${on.label}`;
}

/** The list's heading while a filter is on, with how many it shows: "Waiting on you · 3"; null while it is off. */
export function filterHeading<T extends string>(
    filter: Pick<TabFilter<T>, 'choices' | 'value'>,
    shown: number,
): string | null {
    const on = filterOn(filter);
    return on === null ? null : `${on.label} · ${shown}`;
}

/** The heading's one tap back to the whole list. */
export const SHOW_EVERYTHING = 'Show everything';
export const SHOW_EVERYTHING_HINT = 'Turns the filter off.';
