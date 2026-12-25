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

/** Whether the sign-in has run out by the broker's clock (`now`): never when the broker gave no time. */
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
 * from the sign-in page (owner, CB-567: a code field sends itself, no Send button). Typing a letter at
 * a time sends nothing; null then.
 */
export function pastedCode(before: string, after: string): string | null {
    const code = after.trim();
    return code !== '' && after.length - before.length >= PASTE_LENGTH ? code : null;
}

/** A change this long at once is a paste: no code the page shows is shorter. */
export const PASTE_LENGTH = 8;
