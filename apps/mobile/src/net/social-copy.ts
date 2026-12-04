import type { SocialProvider } from '@socio/shared/device-sign-in';

import { gettingIn, settings, type Words } from '../i18n/words';

import type { SignInProblem } from './sign-in';
import { DEACTIVATED, SERVER_ERROR, signInCopy, SOCIAL_NONCE_INVALID, tooManyTries, UNREACHABLE } from './sign-in-copy';
import { PROVIDER_NAMES, SOCIAL_CODE_TRIES, type SocialProblem } from './social-sign-in';

// The words for Google and Apple sign-in and linking (CB-570), by the problem's kind and the
// provider, never the server's text. The SignIn screen and Settings → Account show them; test
// builds add the status and code under them. The lines are keys of `app.getting-in` (words.ts), the
// provider's name a value, never translated; Settings' own labels below are keys of `app.settings`.

/** A line naming the provider ("Google", "Apple"). */
const named = (key: string, provider: SocialProvider) => gettingIn(key, { provider: PROVIDER_NAMES[provider] });

/** The buttons' words. Apple's own button says its words itself on iOS ("Continue with Apple"). */
export const continueWith = (provider: SocialProvider) => named('social.continue-with', provider);

export const notLinkedLine = (provider: SocialProvider) => named('social.not-linked', provider);

export const unavailableLine = (provider: SocialProvider) => named('social.unavailable', provider);

export const invalidTokenLine = (provider: SocialProvider) => named('social.invalid-token', provider);

export const NONCE_LINE = SOCIAL_NONCE_INVALID;

export const START_AGAIN_LINE = gettingIn('sign-in.not-finished');

export const methodOffLine = (provider: SocialProvider) => named('social.method-off', provider);

export const tooManyLine = (seconds: number | null = null) => tooManyTries(seconds);

/** Android: Credential Manager found no Google account to choose. */
export const NO_GOOGLE_ACCOUNT = gettingIn('social.no-google-account');

export const nativeUnavailableLine = (provider: SocialProvider) => named('social.native-unavailable', provider);

export const nativeFailedLine = (provider: SocialProvider) => named('social.native-failed', provider);

/** The SignIn screen's line for a redeem that didn't sign in. */
export function socialSignInLine(provider: SocialProvider, problem: SignInProblem): Words {
    switch (problem.kind) {
        case 'not-linked':
            return notLinkedLine(provider);
        case 'invalid-token':
            return invalidTokenLine(provider);
        case 'nonce-invalid':
            return NONCE_LINE;
        case 'not-authorized':
            return START_AGAIN_LINE;
        case 'social-off':
            return methodOffLine(provider);
        case 'provider-unavailable':
            return unavailableLine(provider);
        case 'deactivated':
            return DEACTIVATED;
        default:
            return signInCopy(problem).message;
    }
}

/** What a start, a link or the links' read said, for the SignIn screen and Settings. */
export function socialProblemLine(
    provider: SocialProvider,
    problem: SocialProblem,
    during: 'signin' | 'link' | 'unlink' | 'links',
): Words {
    switch (problem.kind) {
        case 'not-authorized':
            return during === 'signin' ? START_AGAIN_LINE : LINK_SIGNED_OUT;
        case 'method-off':
            return during === 'signin' ? methodOffLine(provider) : linkOffLine(provider);
        case 'deactivated':
            return DEACTIVATED;
        case 'invalid-token':
            return invalidTokenLine(provider);
        case 'nonce-invalid':
            return NONCE_LINE;
        case 'not-linked':
            return during === 'signin' ? notLinkedLine(provider) : LINKS_CHANGED;
        case 'already-linked-other':
            return alreadyLinkedOtherLine(provider);
        case 'last-method':
            return LAST_METHOD;
        case 'rate-limited':
            return tooManyLine();
        case 'provider-unavailable':
            return during === 'signin' ? unavailableLine(provider) : linkUnavailableLine(provider);
        case 'unreachable':
            return UNREACHABLE;
        case 'server-error':
            return SERVER_ERROR;
        case 'unknown':
            return during === 'signin' ? START_AGAIN_LINE : LINK_GENERIC;
    }
}

/** Settings → Account's section: its title and the line under it. */
export const SIGN_IN_METHODS_TITLE = settings('methods.title');
export const SIGN_IN_METHODS_NOTE = settings('methods.note');
export const LINK = settings('methods.link');
export const UNLINK = settings('methods.unlink');
export const NOT_LINKED = settings('methods.not-linked');
/** A link the server listed without an email (Apple may give none). */
export const LINKED = settings('methods.linked');
/** A method's row for screen readers: the provider, then its email or state. */
export const methodLabel = (provider: SocialProvider, line: Words | string) =>
    settings('methods.label', { provider: PROVIDER_NAMES[provider], line });
export const linkHint = (provider: SocialProvider) =>
    settings('methods.link-hint', { provider: PROVIDER_NAMES[provider] });
export const unlinkHint = (provider: SocialProvider) =>
    settings('methods.unlink-hint', { provider: PROVIDER_NAMES[provider] });

export const LINK_SIGNED_OUT = gettingIn('social.link-signed-out');
export const linkOffLine = (provider: SocialProvider) => named('social.link-off', provider);
export const alreadyLinkedOtherLine = (provider: SocialProvider) => named('social.already-linked-other', provider);
export const LAST_METHOD = gettingIn('social.last-method');
export const linkUnavailableLine = (provider: SocialProvider) => named('social.link-unavailable', provider);
export const LINKS_CHANGED = gettingIn('social.links-changed');
export const LINK_GENERIC = gettingIn('social.link-generic');
export const LINKS_UNREAD = settings('methods.unread');

/** Asked before an unlink; Cancel is the default. */
export function unlinkQuestion(provider: SocialProvider) {
    const name = { provider: PROVIDER_NAMES[provider] };
    return {
        title: settings('methods.question.title', name),
        message: settings('methods.question.message', name),
        confirm: settings('methods.question.confirm'),
        cancel: settings('methods.question.cancel'),
    };
}

// The emailed code's screen (SocialCode): its words, and what each refusal does there.

export const SOCIAL_CODE_TITLE = gettingIn('social.code.title');

/** Under the title: the account's address as the server masked it (`a•••@example.com`), shown as given. */
export const socialCodeSentLine = (email: string) => gettingIn('social.code.sent', { email });

/** Why the code is asked for, under the address. */
export const socialCodeWhyLine = (provider: SocialProvider) => named('social.code.why', provider);

export const SOCIAL_CODE_HINT = gettingIn('social.code.hint');

/** "Send a new code", or "Send a new code in 25 s" while it waits. */
export const sendNewCodeLabel = (seconds: number) =>
    seconds > 0 ? gettingIn('social.code.resend-in', { count: seconds }) : gettingIn('social.code.resend');

export const SIGN_IN_ANOTHER_WAY = gettingIn('social.code.another-way');
export const START_OVER = gettingIn('social.code.start-over');

export const NEW_CODE_SENT = gettingIn('social.code.new-code-sent');
export const NO_MORE_CODES = gettingIn('social.code.no-more-codes');

/** A dead challenge: expired, used, its tries spent, or not this phone's. */
export const SOCIAL_CODE_EXPIRED = gettingIn('social.code.expired');

/** The screen's memory of the challenge is gone (the app was closed meanwhile). */
export const SOCIAL_CODE_GONE = gettingIn('social.code.gone');

/** A wrong code with tries left: the boxes empty, and this says how many are left. */
export function socialCodeWrongLine(wrong: number): Words {
    return gettingIn('code.wrong-left', { count: Math.max(1, SOCIAL_CODE_TRIES - wrong) });
}

/** What the code screen does with a refused verify or resend. */
export interface SocialCodeRefusal {
    readonly line: Words;
    /** The challenge can't sign in any more: the screen offers only Start over. */
    readonly dead: boolean;
    /** A 429: seconds to wait before trying again (60 when the server didn't say). */
    readonly waitSeconds: number | null;
}

/** A verify's or a resend's refusal (not `code-invalid`, which the screen says under the boxes). */
export function socialCodeRefusal(provider: SocialProvider, problem: SignInProblem): SocialCodeRefusal {
    switch (problem.kind) {
        case 'code-expired':
            return { line: SOCIAL_CODE_EXPIRED, dead: true, waitSeconds: null };
        case 'rate-limited':
            return {
                line: tooManyLine(problem.retryAfterSeconds),
                dead: false,
                waitSeconds: problem.retryAfterSeconds ?? 60,
            };
        case 'social-off':
        case 'not-linked':
        case 'deactivated':
        case 'not-authorized':
            return { line: socialSignInLine(provider, problem), dead: true, waitSeconds: null };
        default:
            return { line: socialSignInLine(provider, problem), dead: false, waitSeconds: null };
    }
}
