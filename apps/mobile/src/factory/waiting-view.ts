import type { WaitingItem, WaitingList } from '../net/factory/waiting';

import { whoWords } from './profile-words';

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

/** "Work · Main": the account, then the profile's name, as the broker names them (never a made-up label). */
export function sourceLine(item: WaitingItem): string {
    return whoWords(item.account, item.label);
}

/** A row's meta line: who it came from and when. Names only, never the task's id. */
export function metaLine(item: WaitingItem, now: number): string {
    return [sourceLine(item), ago(item.at, now)].join(' · ');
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

/** The reason field's label and hint: the broker keeps a reason beside every decision. */
export const REASON_LABEL = 'Why?';
export const REASON_HINT = 'Kept on record with your decision.';

/** The button that sends a decision once its reason is typed. */
export function confirmLabel(decision: 'allow' | 'deny'): string {
    return decision === 'allow' ? 'Approve' : 'Deny';
}
