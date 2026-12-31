import { useTranslation } from '@socio/i18n/react';
import type { AuthSession } from '@socio/shared/auth';
import type { SocialLink, SocialProvider } from '@socio/shared/device-sign-in';
import {
    LEAVE_WORKSPACE_PATH,
    type LeaveWorkspaceCheck,
    type LeaveWorkspaceRequest,
} from '@socio/shared/leave-workspace';
import {
    WEB_SOCIAL_START_PATH,
    WEB_SOCIAL_CODE_PARAM,
    WEB_SOCIAL_CODE_PATH,
    WEB_SOCIAL_CODE_RESEND_PATH,
    webSocialSignInError,
    type WebSocialCodeInfo,
    type WebSocialPurpose,
    type WebSocialSignInError,
    type WebSocialStartAnswer,
} from '@socio/shared/web-social';

import { api } from '../lib/api';

import { importOrReload } from './chunk-reload';

/**
 * Better Auth's endpoints (`/api/auth/*`) as the sign-in screen and the
 * account dialog use them. The WebAuthn browser code loads only when a
 * passkey is used.
 */
export const authSession = () => api<AuthSession>('/auth/session');

export async function signInWithPasskey() {
    const { startAuthentication } = await importOrReload(() => import('@simplewebauthn/browser'));
    const options = await api<Parameters<typeof startAuthentication>[0]['optionsJSON']>(
        '/auth/passkey/generate-authenticate-options',
    );
    const response = await startAuthentication({ optionsJSON: options });
    await api('/auth/passkey/verify-authentication', 'POST', { response });
}

export async function addPasskey(name: string) {
    const { startRegistration } = await importOrReload(() => import('@simplewebauthn/browser'));
    const options = await api<Parameters<typeof startRegistration>[0]['optionsJSON']>(
        `/auth/passkey/generate-register-options?name=${encodeURIComponent(name)}`,
    );
    const response = await startRegistration({ optionsJSON: options });
    await api('/auth/passkey/verify-registration', 'POST', { response, name });
    passkeyCheck.set(null);
}

export interface Passkey {
    id: string;
    name?: string | null;
    createdAt?: string | null;
}
export const listPasskeys = () => api<Passkey[]>('/auth/passkey/list-user-passkeys');
export const deletePasskey = (id: string) => api('/auth/passkey/delete-passkey', 'POST', { id });

/** `sessionStorage` key: whether the sidebar should suggest a passkey. */
export const PASSKEY_CHECK_KEY = 'socio-passkey-check';
/**
 * The passkey suggestion, kept for this tab (CB-68): `pending` after a
 * sign-in without a passkey, then `show:<user id>` once the list came back
 * empty, so reloads neither ask again nor lose it. Nothing otherwise: an
 * ordinary page load doesn't ask for the list (Better Auth rate-limits it).
 */
export const passkeyCheck = {
    get(): string | null {
        try {
            return sessionStorage.getItem(PASSKEY_CHECK_KEY);
        } catch {
            return null;
        }
    },
    set(value: string | null) {
        try {
            if (value) {
                sessionStorage.setItem(PASSKEY_CHECK_KEY, value);
            } else {
                sessionStorage.removeItem(PASSKEY_CHECK_KEY);
            }
        } catch {
            // Storage is blocked: no suggestion.
        }
    },
};
const signedInWithoutPasskey = () => passkeyCheck.set('pending');

/** Your display name (Better Auth's own endpoint; role and links can't be set through it). */
export const updateName = (name: string) => api('/auth/update-user', 'POST', { name });

export const signInWithPassword = (email: string, password: string) =>
    api('/auth/sign-in/email', 'POST', { email, password }).then(signedInWithoutPasskey);
export const signUp = (name: string, email: string, password: string) =>
    api('/auth/sign-up/email', 'POST', { name, email, password }).then(signedInWithoutPasskey);

/**
 * The page a provider's sign-in comes back to: the one that asked, without
 * what an earlier attempt left in its address. `/` for a one-time link's
 * page, and for any address the server might refuse to come back to: it
 * would refuse the whole sign-in with it.
 */
export function pageToReturnTo({ pathname, search, hash }: Pick<Location, 'pathname' | 'search' | 'hash'>): string {
    const query = new URLSearchParams(search);
    const left = ['error', 'error_description', WEB_SOCIAL_CODE_PARAM].filter((name) => query.has(name));
    for (const name of left) {
        query.delete(name);
    }
    // Untouched when nothing goes: an agent's request is signed (CB-90).
    const page = `${pathname}${left.length ? (query.size ? `?${query}` : '') : search}${hash}`;
    const oneTimeLink = /^\/(reset-password|sign-in-link)(\/|$)/.test(pathname);
    const refusable =
        !/^\/(?!\/)/.test(page) || /%2f|%5c/i.test(pathname) || /[\\\p{Cc}]/u.test(page) || page.length > 2000;
    return oneTimeLink || refusable ? '/' : page;
}

/** Off to the provider; it comes back to the page that asked, with `?error=…` when it failed. */
export async function signInWithProvider(provider: string) {
    const back = pageToReturnTo(globalThis.location);
    const { url } = await api<{ url: string }>('/auth/sign-in/social', 'POST', {
        provider,
        callbackURL: back,
        // A failure comes back to the same page, which says why.
        errorCallbackURL: back,
    });
    signedInWithoutPasskey();
    globalThis.location.assign(url);
}

/**
 * Google or Apple on the website, through Socio's sign-in page: the
 * server starts the flow and answers the page's address. It comes back to
 * `next` (this page by default), or with `?error=social_…` to sign-in.
 */
export async function startWebSocial(provider: SocialProvider, purpose: WebSocialPurpose, next?: string) {
    const here = globalThis.location;
    const { url } = await api<WebSocialStartAnswer>(WEB_SOCIAL_START_PATH.replace(/^\/api/, ''), 'POST', {
        provider,
        purpose,
        next: next ?? `${here.pathname}${here.search}${here.hash}`,
    });
    if (purpose === 'signin') {
        signedInWithoutPasskey();
    }
    globalThis.location.assign(url);
}

/**
 * The email code after a website Google or Apple sign-in at a domain the
 * provider isn't the authority for: what the screen shows, the code
 * (signs in; answers where to go) and a new code. This browser's code
 * cookie comes along; `api` adds the `/api`.
 */
const CODE_PATH = WEB_SOCIAL_CODE_PATH.replace(/^\/api/, '');
export const socialCodeInfo = (challenge: string) =>
    api<WebSocialCodeInfo>(`${CODE_PATH}?${new URLSearchParams({ challenge })}`);
export const verifySocialCode = (challenge: string, code: string) =>
    api<{ next: string }>(CODE_PATH, 'POST', { challenge, code }).then((answer) => {
        signedInWithoutPasskey();
        return answer;
    });
export const resendSocialCode = (challenge: string) =>
    api<WebSocialCodeInfo>(WEB_SOCIAL_CODE_RESEND_PATH.replace(/^\/api/, ''), 'POST', { challenge });

/** The account's Google and Apple links, and unlinking one (the app's routes, CB-570). */
export const listSocialLinks = () => api<SocialLink[]>('/auth/social/links');
export const unlinkSocial = (provider: SocialProvider) => api(`/auth/social/link/${provider}`, 'DELETE');

/** "Send me a sign-in link": the answer is the same for every address. */
export const requestSignInLink = (email: string) => api('/auth/sign-in-link', 'POST', { email });
/**
 * Uses a one-time sign-in link: the server signs in and sends the browser
 * to `/` (or `/?error=…` when the link is used up or expired).
 */
export function completeSignInLink(token: string) {
    const query = new URLSearchParams({
        token,
        callbackURL: '/',
        errorCallbackURL: '/',
    });
    signedInWithoutPasskey();
    globalThis.location.assign(`/api/auth/magic-link/verify?${query}`);
}

/** Sets a password from a one-time link (an invite or a reset). */
export const setPasswordFromLink = (token: string, newPassword: string) =>
    api('/auth/reset-password', 'POST', { token, newPassword });
export const requestPasswordReset = (email: string) =>
    api('/auth/request-password-reset', 'POST', {
        email,
        redirectTo: '/reset-password',
    });
export const changePassword = (currentPassword: string, newPassword: string) =>
    api('/auth/change-password', 'POST', {
        currentPassword,
        newPassword,
        revokeOtherSessions: true,
    });
/** Ends every session of this account, this one included. */
export const signOutEverywhere = () => api('/auth/revoke-sessions', 'POST', {});

/** Leaving the workspace (CB-383): whether one may, then leaving. `api` adds the `/api`. */
const LEAVE_PATH = LEAVE_WORKSPACE_PATH.replace(/^\/api/, '');
export const leaveWorkspaceCheck = () => api<LeaveWorkspaceCheck>(LEAVE_PATH);
export const leaveWorkspace = () =>
    api<{ ok: true }>(LEAVE_PATH, 'POST', { confirm: 'leave' } satisfies LeaveWorkspaceRequest);

const SOCIAL_ERROR_KEYS = {
    canceled: 'canceled',
    expired: 'expired',
    provider_unavailable: 'provider-unavailable',
    nonce_invalid: 'nonce-invalid',
    not_linked: 'not-linked',
    method_off: 'method-off',
    deactivated: 'deactivated',
    too_many: 'too-many',
    failed: 'failed',
} as const satisfies Record<WebSocialSignInError, string>;

/**
 * Messages for the `?error=` codes an OAuth sign-in comes back with
 * (`shell.sign-in`). BANNED_USER isn't one: the sign-in screen words it as
 * a request's refusal (`useErrorText`).
 */
export function useSignInError() {
    const { t } = useTranslation(['shell.sign-in']);
    return (code: string | null, description?: string | null) => {
        if (!code) {
            return '';
        }
        if (code === 'not_invited') {
            return t('shell.sign-in:errors.not-invited');
        }
        if (code === 'state_mismatch' || code === 'state_not_found') {
            return t('shell.sign-in:errors.state');
        }
        if (code === 'INVALID_TOKEN' || code === 'new_user_signup_disabled') {
            return t('shell.sign-in:errors.link-used');
        }
        if (code === 'METHOD_OFF') {
            return t('shell.sign-in:errors.method-off');
        }
        if (code === 'account_not_linked') {
            return t('shell.sign-in:errors.not-linked');
        }
        // Google or Apple on the website: a closed list, never the code's own text.
        const social = webSocialSignInError(code);
        if (social) {
            return t(`shell.sign-in:social-errors.${SOCIAL_ERROR_KEYS[social]}`);
        }
        return description || t('shell.sign-in:errors.failed');
    };
}
