import type { WaitingApproval, WaitingItem, WaitingList, WaitingQuestion, WaitingResult } from '../net/factory/waiting';

import { ago } from './waiting-view';

// What the Inbox says about the broker's waiting list (board I1–I3), without React Native, so Node
// tests hold it. Needs you first (questions and approvals, newest first), then Finished (results,
// newest first). Names only, never an id.

export const INBOX_EMPTY = 'Nothing needs you.';
export const INBOX_EMPTY_NEXT = 'Questions and approvals from your sessions show up here.';

export type NeedsYou = WaitingQuestion | WaitingApproval;

export interface InboxSections {
    readonly needsYou: readonly NeedsYou[];
    readonly finished: readonly WaitingResult[];
}

const newestFirst = (a: WaitingItem, b: WaitingItem) => b.at - a.at;

export function inboxSections(list: WaitingList): InboxSections {
    return {
        needsYou: list.items.filter((item): item is NeedsYou => item.type !== 'result').sort(newestFirst),
        finished: list.items.filter((item): item is WaitingResult => item.type === 'result').sort(newestFirst),
    };
}

/** The tab's badge: how many need you, or none at zero. */
export function inboxBadge(sections: InboxSections): string | undefined {
    return sections.needsYou.length === 0 ? undefined : String(sections.needsYou.length);
}

/** A card's kind, in its word. */
export const KIND_WORD: Readonly<Record<NeedsYou['type'], string>> = { question: 'Question', approval: 'Approval' };

/** How long ago, as a card's corner says it: "4 min", "3 h", "now". */
export function shortAge(at: number, now: number): string {
    const words = ago(at, now);
    return words === 'just now' ? 'now' : words.replace(/ ago$/, '');
}

/** A sheet's line under its title: "Question · 4 min ago". */
export function sheetSubtitle(item: NeedsYou, now: number): string {
    return `${KIND_WORD[item.type]} · ${ago(item.at, now)}`;
}

/** A finished row's second line: how it ended and where. */
export function finishedLine(item: WaitingResult): string {
    return `${item.state === 'failed' ? 'Failed' : 'Done'} · ${item.label}`;
}

/** A question's key in the list: the same question answered twice is one card. */
export const questionKey = (item: Pick<WaitingQuestion, 'task' | 'question'>) => `${item.task}:${item.question}`;

/** The item a sheet was opened for, if the list still has it (it leaves the list once answered). */
export function findQuestion(list: WaitingList | null, task: string, question: string): WaitingQuestion | null {
    const found = list?.items.find(
        (item): item is WaitingQuestion => item.type === 'question' && item.task === task && item.question === question,
    );
    return found ?? null;
}

export function findApproval(list: WaitingList | null, id: number): WaitingApproval | null {
    const found = list?.items.find((item): item is WaitingApproval => item.type === 'approval' && item.id === id);
    return found ?? null;
}

/** What a sheet says once its item has left the list: someone answered it, or it ran out. */
export const ANSWERED = 'This was already answered.';

/** The slice of a sheet's navigation an action needs: whether it is still showing, and how to close it. */
export interface Closable {
    isFocused(): boolean;
    goBack(): void;
}

/**
 * Runs a sheet's action (an answer, a decision). When it succeeds, the sheet closes, but only while it
 * is still the screen showing: a person may have swiped it away or opened the session while the
 * request was out, and an untargeted Back would then close that instead. Resolves to the failure's
 * words, or null.
 */
export async function submitThenClose(
    action: () => Promise<void>,
    sheet: Closable,
    after?: () => void,
): Promise<string | null> {
    const failure = await action().then(
        () => null,
        (error: unknown) => (error instanceof Error ? error.message : 'That did not go through.'),
    );
    if (failure === null) {
        after?.();
        if (sheet.isFocused()) {
            sheet.goBack();
        }
    }
    return failure;
}
