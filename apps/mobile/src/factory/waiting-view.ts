import type { WaitingItem, WaitingList } from '../net/factory/waiting';

// What the Waiting screen says about the broker's list, without React Native, so Node tests hold it.
// The broker sorts approvals first, then oldest first; this keeps that order and adds the words.

export const NOTHING_WAITING = 'Nothing is waiting on you.';
export const SIGN_IN_NEEDED = 'Sign in to the factory to see what is waiting on you.';

/** The group a row sits in, in the order the screen shows them. */
export const KIND_ORDER = ['approval', 'question', 'result'] as const;

export const KIND_TITLES: Readonly<Record<WaitingItem['type'], string>> = {
    approval: 'Approvals',
    question: 'Questions',
    result: 'Finished',
};

export interface WaitingGroup {
    readonly kind: WaitingItem['type'];
    readonly title: string;
    readonly items: readonly WaitingItem[];
}

/** The list in groups, each oldest first, empty groups left out. */
export function groupWaiting(list: WaitingList): readonly WaitingGroup[] {
    return KIND_ORDER.map((kind) => ({
        kind,
        title: KIND_TITLES[kind],
        items: list.items.filter((item) => item.type === kind).sort((a, b) => a.at - b.at),
    })).filter((group) => group.items.length > 0);
}

/** "Work · Main": the account, then the profile's label, as the broker names them. */
export function sourceLine(item: WaitingItem): string {
    return item.account === null ? item.label : `${item.account} · ${item.label}`;
}

/** A row's meta line: who it came from, when, and the time left to decide. Names only, never the task's id. */
export function metaLine(item: WaitingItem, now: number, left: string | null): string {
    return [sourceLine(item), ago(item.at, now), ...(left === null ? [] : [left])].join(' · ');
}

/** How long ago, in the short words a list uses: "just now", "5 min ago", "3 h ago", "2 d ago". */
export function ago(at: number, now: number): string {
    const minutes = Math.max(0, Math.floor((now - at) / 60_000));
    if (minutes < 1) {
        return 'just now';
    }
    if (minutes < 60) {
        return `${minutes} min ago`;
    }
    const hours = Math.floor(minutes / 60);
    return hours < 24 ? `${hours} h ago` : `${Math.floor(hours / 24)} d ago`;
}

/** The time left to decide an approval, or null once it is over: "2 min left". */
export function timeLeft(secondsLeft: number): string | null {
    if (secondsLeft <= 0) {
        return null;
    }
    return secondsLeft < 60 ? `${secondsLeft} s left` : `${Math.ceil(secondsLeft / 60)} min left`;
}
