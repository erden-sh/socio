import type { WaitingSignin } from '../net/factory/waiting';

// An account's Claude sign-in in the Inbox (factory-316): what the card says, how long the page stays
// good, and when a code is in the field. Pure, so it runs under Node.

/** The card's title: whose sign-in it is. */
export const signinTitle = (item: Pick<WaitingSignin, 'account'>) => `${item.account} needs a Claude sign-in`;

export const SIGNIN_WORD = 'Sign-in';
export const OPEN_SIGNIN = 'Open the sign-in page';
export const SIGNIN_CODE_LABEL = 'Code from the sign-in page';
export const SIGNIN_EXPIRED = 'This sign-in ran out. Start it again on the computer.';
export const SIGNIN_NO_PAGE = 'The sign-in page can’t open from the phone. Finish it on the computer.';

/** Whether the sign-in has run out by the steady clock (`now`, `steadyNow()`): never when the broker gave no time. */
export const signinExpired = (item: Pick<WaitingSignin, 'expiresAt'>, now: number) =>
    item.expiresAt !== null && item.expiresAt <= now;

/** "10 min left", "Less than a minute left", "Ran out", or null when the broker gave no time. */
export function signinTimeLeft(item: Pick<WaitingSignin, 'expiresAt'>, now: number): string | null {
    if (item.expiresAt === null) {
        return null;
    }
    const left = item.expiresAt - now;
    if (left <= 0) {
        return 'Ran out';
    }
    const minutes = Math.floor(left / 60_000);
    return minutes < 1 ? 'Less than a minute left' : `${minutes} min left`;
}

/** The card's words for a screen reader. */
export function signinWords(item: WaitingSignin, now: number): string {
    return [signinTitle(item), item.goal, item.text, signinTimeLeft(item, now)]
        .filter((part): part is string => part !== null && part.trim() !== '')
        .map((part) => (/[.?!]$/.test(part.trim()) ? part.trim() : `${part.trim()}.`))
        .join(' ');
}

/**
 * The code to send when the field changes: the whole code once it's pasted, which is how it arrives
 * from the sign-in page (owner, CB-567: a code field sends itself, no Send button). A paste is a run
 * of at least `PASTE_LENGTH` characters put in at once, over a selection too. Typing a letter at a time
 * sends nothing: null. The card empties the field after a refusal, so pasting the code again, or a
 * corrected one, always starts from empty and sends (Sol r1 and r2 on #471).
 */
export function pastedCode(before: string, after: string): string | null {
    const code = after.trim();
    return code !== '' && insertedLength(before, after) >= PASTE_LENGTH ? code : null;
}

/** How many characters a change put in: what's left of `after` once the text kept before and after it is taken off. */
function insertedLength(before: string, after: string): number {
    let start = 0;
    while (start < before.length && start < after.length && before[start] === after[start]) {
        start += 1;
    }
    let end = 0;
    while (
        end < before.length - start &&
        end < after.length - start &&
        before[before.length - 1 - end] === after[after.length - 1 - end]
    ) {
        end += 1;
    }
    return after.length - start - end;
}

/** A change this long at once is a paste: no code the page shows is shorter. */
export const PASTE_LENGTH = 8;

/** When the card should look again: as the minutes left change, the end included; null once it has run out. */
export function nextTick(item: Pick<WaitingSignin, 'expiresAt'>, now: number): number | null {
    if (item.expiresAt === null || item.expiresAt <= now) {
        return null;
    }
    // Just past the next whole minute, where the words change ("1 min left" holds at exactly 60 s).
    return ((item.expiresAt - now) % 60_000) + 1;
}
