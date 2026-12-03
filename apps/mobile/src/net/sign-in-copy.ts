import { DEACTIVATED_KEY, type SignInMethods } from '@socio/shared/auth';

import { gettingIn, waitValues, type Words } from '../i18n/words';

import type { SignInProblem } from './sign-in';

// The words a person sees when signing in doesn't work: keyed by the
// problem, which comes from the answer's status and code (sign-in.ts), never
// from the server's text. Socio's people are mostly not technical, so each
// line says what happened and what to do, with no code or jargon in it;
// Advanced mode may add the raw code beside the line, never in its
// place. The web's `signInError` (packages/client/src/shell/auth-client.ts)
// is the model; its lines are reused where they fit. Each line is a key of
// `app.getting-in` (words.ts), which the screen says in the person's language.

/** The getting-in screens' Cancel. */
export const CANCEL = gettingIn('actions.cancel');

/** What the screen offers with the line. */
export type SignInAction =
    /** The form stays, to try again (after the wait, for `rate-limited`). */
    | 'retry'
    /** The workspace takes no password here: a button opens its sign-in page in the browser. */
    | 'open-web';

export interface SignInCopy {
    readonly message: Words;
    readonly action: SignInAction;
}

/**
 * The SignIn screen's headline, the web's (packages/client's SignIn): "Welcome back." under
 * a large Local, and the workspace's name under it. The ways in under them stay the app's
 * own.
 */
export const WELCOME_HEADLINE = gettingIn('sign-in.welcome');

/** The line under the headline, as the web words it: "Sign in to Workspace A." */
export function welcomeLine(name: string): Words {
    return gettingIn('sign-in.welcome-line', { name });
}

/** The sheet's button when the workspace has passkeys on: the web's own words (shell.sign-in's `passkey`). */
export const SHEET_PASSKEY_LABEL = gettingIn('sign-in.passkey');
/** The sheet's button when only a sign-in provider (SSO, OIDC) opens it: the manifest carries no provider name. */
export const SHEET_SSO_LABEL = gettingIn('sign-in.sso');

/**
 * The words on the sheet's button (CB-589), the web's way of naming it: a passkey when the
 * workspace has passkeys on, else its sign-in provider. The sheet opens the web's sign-in, which
 * offers both when both are on, so one button says the first, as the web lists it first.
 */
export function sheetButtonLabel(methods: { readonly passkey: boolean } | null | undefined): Words {
    return methods?.passkey === true ? SHEET_PASSKEY_LABEL : SHEET_SSO_LABEL;
}

/**
 * INVALID_EMAIL_OR_PASSWORD. The server gives the same
 * answer for a wrong password, an unknown email, an email that isn't invited
 * (`not_invited` never comes from password sign-in) and an invited account
 * that has no password yet. The line says only what is true of all of them:
 * what a newcomer does is the screen's own line (`NEWCOMER_LINE`), shown
 * beside this one, so naming it here would say it twice.
 */
export const WRONG_CREDENTIALS = gettingIn('sign-in.problems.wrong-credentials');

/**
 * The SignIn screen's line for someone with no account yet. Accounts come only
 * from an admin's invite (for Google Play's account-deletion rule), so the app
 * never offers to create one, not even by a link to the web, whatever the
 * workspace's `methods.signUp` says.
 */
export const NEWCOMER_LINE = gettingIn('sign-in.newcomer');

/** What the SignIn screen shows under its form. */
export interface SignInFooter {
    /** "Forgot password?" (an existing account's reset on the web): the password form with `methods.emailReset`. */
    readonly forgot: boolean;
    /** The newcomer's line: always the invite one, never a sign-up offer. */
    readonly newcomer: Words;
}

/** The SignIn screen's footer. `methods.signUp` is read by nothing here: sign-up is never offered. */
export function signInFooter(methods: SignInMethods | null | undefined, password: boolean): SignInFooter {
    return { forgot: password && methods?.emailReset === true, newcomer: NEWCOMER_LINE };
}

/** Password sign-in is off, by the access policy or the server's settings: the app can't sign in with a password, so the web it is. */
export const PASSWORD_OFF = gettingIn('sign-in.problems.password-off');

export const INVALID_EMAIL = gettingIn('sign-in.problems.invalid-email');

export const EMAIL_NOT_VERIFIED = gettingIn('sign-in.problems.email-not-verified');

/** No answer: offline, or a connection that couldn't be made safe (TLS). */
export const UNREACHABLE = gettingIn('sign-in.problems.unreachable');

export const SERVER_ERROR = gettingIn('sign-in.problems.server-error');

export const NOT_SIGNED_IN = gettingIn('sign-in.problems.not-signed-in');

/**
 * The address now answers as another workspace than the one on the phone
 * (its manifest names another id), so nothing was sent to it.
 */
export const WORKSPACE_CHANGED = gettingIn('sign-in.problems.workspace-changed');

/**
 * The sheet's code wasn't taken: unknown or used (`code_invalid`), or its 5 minutes
 * passed (`code_expired`). Either way the person starts the sheet again.
 */
export const SHEET_CODE_DEAD = gettingIn('sign-in.problems.sheet-code-dead');

/** `wrong_variant`: another of Socio's builds on this device started the sign-in (a test build beside the store's). */
export const SHEET_WRONG_APP = gettingIn('sign-in.problems.sheet-wrong-app');

/** `not_authorized`: the browser that approved the sign-in signed out before the app finished. */
export const SHEET_APPROVER_GONE = gettingIn('sign-in.problems.sheet-approver-gone');

/** `denied`: the sign-in was refused on the web before the app finished it. */
export const SHEET_DENIED = gettingIn('sign-in.problems.sheet-denied');

/** `method_off`: the way the person signed in on the web is turned off for this workspace now. */
export const SHEET_METHOD_OFF = gettingIn('sign-in.problems.sheet-method-off');

/** A sign-in code's 5 tries are used up (`too_many`): the request is dead. */
export const CODE_TRIES_USED = gettingIn('sign-in.problems.code-tries-used');

/**
 * Google or Apple (CB-570) without the provider's name: social-copy.ts words each with it, and the
 * SignIn screen shows those. These stand in where no provider is known.
 */
export const SOCIAL_NOT_LINKED_ANY = gettingIn('sign-in.problems.social-not-linked');
export const SOCIAL_INVALID_TOKEN_ANY = gettingIn('sign-in.problems.social-invalid-token');
export const SOCIAL_NONCE_INVALID = gettingIn('sign-in.problems.social-nonce-invalid');
export const SOCIAL_OFF_ANY = gettingIn('sign-in.problems.social-off');
export const SOCIAL_UNAVAILABLE_ANY = gettingIn('sign-in.problems.social-unavailable');

/** Any answer the table doesn't know: never the server's text. */
export const GENERIC = gettingIn('sign-in.problems.generic');

/** DEACTIVATED_MESSAGE in the person's language: @socio/shared's own key (`common`), translated once. */
export const DEACTIVATED: Words = { key: DEACTIVATED_KEY };

/** "Too many tries. Wait 42 seconds, then try again." ("a minute" when the server didn't say how long). */
export const tooManyTries = (seconds: number | null): Words =>
    gettingIn('sign-in.problems.too-many', waitValues(seconds));

/** The line and the action for a sign-in problem. */
export function signInCopy(problem: SignInProblem): SignInCopy {
    switch (problem.kind) {
        case 'wrong-credentials':
            return { message: WRONG_CREDENTIALS, action: 'retry' };
        case 'deactivated':
            return { message: DEACTIVATED, action: 'retry' };
        case 'method-off':
        case 'password-disabled':
            return { message: PASSWORD_OFF, action: 'open-web' };
        case 'rate-limited':
            return { message: tooManyTries(problem.retryAfterSeconds), action: 'retry' };
        case 'invalid-email':
            return { message: INVALID_EMAIL, action: 'retry' };
        case 'email-not-verified':
            return { message: EMAIL_NOT_VERIFIED, action: 'retry' };
        case 'unreachable':
            return { message: UNREACHABLE, action: 'retry' };
        case 'server-error':
            return { message: SERVER_ERROR, action: 'retry' };
        case 'not-signed-in':
            return { message: NOT_SIGNED_IN, action: 'retry' };
        case 'workspace-changed':
            return { message: WORKSPACE_CHANGED, action: 'retry' };
        case 'code-invalid':
        case 'code-expired':
            return { message: SHEET_CODE_DEAD, action: 'retry' };
        case 'wrong-variant':
            return { message: SHEET_WRONG_APP, action: 'retry' };
        case 'not-authorized':
            return { message: SHEET_APPROVER_GONE, action: 'retry' };
        case 'sheet-off':
            return { message: SHEET_METHOD_OFF, action: 'retry' };
        case 'sheet-denied':
            return { message: SHEET_DENIED, action: 'retry' };
        case 'not-allowed-yet':
            // Add a device polls past it; a screen never shows it as a refusal.
            return { message: NOT_SIGNED_IN, action: 'retry' };
        case 'too-many-tries':
            return { message: CODE_TRIES_USED, action: 'retry' };
        case 'not-linked':
            return { message: SOCIAL_NOT_LINKED_ANY, action: 'retry' };
        case 'invalid-token':
            return { message: SOCIAL_INVALID_TOKEN_ANY, action: 'retry' };
        case 'nonce-invalid':
            return { message: SOCIAL_NONCE_INVALID, action: 'retry' };
        case 'social-off':
            return { message: SOCIAL_OFF_ANY, action: 'retry' };
        case 'provider-unavailable':
            return { message: SOCIAL_UNAVAILABLE_ANY, action: 'retry' };
        case 'unknown':
            return { message: GENERIC, action: 'retry' };
    }
}

/** The another-person confirmation, before the previous person's copy is wiped. Cancel is the default. */
export interface OtherPersonCopy {
    readonly title: Words;
    readonly message: Words;
    readonly confirm: Words;
    readonly cancel: Words;
}

/**
 * The confirmation when someone else's copy of the workspace is on the phone
 * ("N unsent items from the previous person will be deleted"). `unsent`
 * is their outbox and unsent rows together, or
 * null when they couldn't be counted, which is never taken as none.
 */
export function otherPersonCopy(unsent: number | null): OtherPersonCopy {
    const message =
        unsent === null
            ? gettingIn('sign-in.other-person.uncounted')
            : unsent === 0
              ? gettingIn('sign-in.other-person.none')
              : gettingIn('sign-in.other-person.unsent', { count: unsent });
    return {
        title: gettingIn('sign-in.other-person.title'),
        message,
        confirm: gettingIn('sign-in.other-person.confirm'),
        cancel: CANCEL,
    };
}

/** A copy of this workspace for this person is still being removed (a wipe that hasn't finished). */
export const UNFINISHED = gettingIn('sign-in.unfinished');
