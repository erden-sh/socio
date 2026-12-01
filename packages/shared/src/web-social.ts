import { z } from 'zod';

import { socialProviderSchema, type SocialProvider } from './device-sign-in.js';

/**
 * Google and Apple sign-in on the website, through Socio's sign-in page
 * (auth.socio.sh). The page's own browser code POSTs `start`, goes to the
 * `url` it answers, and comes back to `callback`, which redirects to the
 * page that asked with a closed code (below). The workspace never holds a
 * Google or Apple client id; the cloud redeems the result for the same
 * signed statement the app's sign-in gets.
 */

export const WEB_SOCIAL_START_PATH = '/api/auth/web/social/start';
export const WEB_SOCIAL_CALLBACK_PATH = '/api/auth/web/social/callback';

/** A start's purpose: a sign-in binds no session; a link binds the signed-in session that asked. */
export const WEB_SOCIAL_PURPOSES = ['signin', 'link'] as const;
export type WebSocialPurpose = (typeof WEB_SOCIAL_PURPOSES)[number];

/** `POST /api/auth/web/social/start`. `next` is where to go after: a same-origin path, else `/`. */
export const webSocialStartBodySchema = z
    .object({
        provider: socialProviderSchema,
        purpose: z.enum(WEB_SOCIAL_PURPOSES),
        next: z.string().max(2048).optional(),
    })
    .strict();
export type WebSocialStartBody = z.input<typeof webSocialStartBodySchema>;

/** The start's answer: the sign-in page to navigate to. */
export interface WebSocialStartAnswer {
    url: string;
}

/**
 * Why a website sign-in came back without signing in: the sign-in page
 * gets `?error=social_<code>` and shows it in words. A closed list: any
 * other code is shown as a generic failure.
 */
export const WEB_SOCIAL_SIGN_IN_ERRORS = [
    'canceled',
    'expired',
    'provider_unavailable',
    'nonce_invalid',
    'not_linked',
    'method_off',
    'deactivated',
    'too_many',
    'failed',
] as const;
export type WebSocialSignInError = (typeof WEB_SOCIAL_SIGN_IN_ERRORS)[number];
export const WEB_SOCIAL_ERROR_PREFIX = 'social_';

/**
 * How a website link came back: Settings gets `?social_link=<code>`,
 * `linked` or why not. A closed list, as for sign-in.
 */
export const WEB_SOCIAL_LINK_RESULTS = [
    'linked',
    'canceled',
    'expired',
    'provider_unavailable',
    'nonce_invalid',
    'not_authorized',
    'already_linked_other',
    'method_off',
    'deactivated',
    'too_many',
    'failed',
] as const;
export type WebSocialLinkResult = (typeof WEB_SOCIAL_LINK_RESULTS)[number];
export const WEB_SOCIAL_LINK_PARAM = 'social_link';
/** Where a link from Settings comes back by default: Account, its Google and Apple card. */
export const WEB_SOCIAL_LINK_HOME = '/settings/account#sign-in-methods';

/** The code as one of the list, or undefined (shown as a generic failure). */
export const webSocialSignInError = (code: string | null | undefined): WebSocialSignInError | undefined =>
    code?.startsWith(WEB_SOCIAL_ERROR_PREFIX)
        ? (WEB_SOCIAL_SIGN_IN_ERRORS as readonly string[]).includes(code.slice(WEB_SOCIAL_ERROR_PREFIX.length))
            ? (code.slice(WEB_SOCIAL_ERROR_PREFIX.length) as WebSocialSignInError)
            : 'failed'
        : undefined;
export const webSocialLinkResult = (code: string | null | undefined): WebSocialLinkResult | undefined =>
    code == null
        ? undefined
        : (WEB_SOCIAL_LINK_RESULTS as readonly string[]).includes(code)
          ? (code as WebSocialLinkResult)
          : 'failed';

/**
 * A website sign-in whose address the provider isn't the authority for
 * comes back with `?social_code=<challenge>` instead: a code went to the
 * account's address. The sign-in page asks for it (`code`), bound to this
 * browser by an HttpOnly cookie the return set: the challenge alone works
 * in no other browser.
 */
export const WEB_SOCIAL_CODE_PARAM = 'social_code';
export const WEB_SOCIAL_CODE_PATH = '/api/auth/web/social/code';
export const WEB_SOCIAL_CODE_RESEND_PATH = '/api/auth/web/social/code/resend';
export const webSocialChallengeSchema = z
    .string()
    .length(43)
    .regex(/^[A-Za-z0-9_-]+$/);
/** `GET code?challenge=`: what the code screen shows. */
export interface WebSocialCodeInfo {
    provider: SocialProvider;
    /** The account's address, redacted: `a•••@example.com`. */
    email: string;
    expiresAt: string;
}
/** `POST code`: the six digits; answers `{ next }` with the session cookie. */
export const webSocialCodeBodySchema = z
    .object({ challenge: webSocialChallengeSchema, code: z.string().regex(/^\d{6}$/) })
    .strict();
/** `POST code/resend`: a new code by email; answers `WebSocialCodeInfo`. */
export const webSocialCodeResendBodySchema = z.object({ challenge: webSocialChallengeSchema }).strict();
/** Why a code didn't sign in, as `{ error, code }`: a closed list the page words itself. */
export const WEB_SOCIAL_CODE_ERRORS = [
    'code_invalid',
    'code_expired',
    'too_many',
    'method_off',
    'not_linked',
    'deactivated',
    'provider_unavailable',
    'failed',
] as const;
export type WebSocialCodeError = (typeof WEB_SOCIAL_CODE_ERRORS)[number];
export const webSocialCodeError = (code: unknown): WebSocialCodeError =>
    (WEB_SOCIAL_CODE_ERRORS as readonly unknown[]).includes(code) ? (code as WebSocialCodeError) : 'failed';

/** The provider's name as people know it: brand names, not copy. */
export const SOCIAL_PROVIDER_NAMES: Readonly<Record<SocialProvider, string>> = { google: 'Google', apple: 'Apple' };
