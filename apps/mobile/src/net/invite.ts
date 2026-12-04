import { parseAppLink } from '@socio/shared/device-sign-in';

import { gettingIn, type Words } from '../i18n/words';

import type { DeviceLinkConfig } from './add-device';
import { createAuthedFetch } from './authed-fetch';
import { memoryJarStore, openCookieJar } from './cookie-jar';
import { AbortedError, NetworkError } from './errors';
import type { FetchFunction } from './fetch-function';
import { readJson, readText } from './read-body';
import { SERVER_ERROR, tooManyTries, UNREACHABLE } from './sign-in-copy';

// Invites when the app is installed first, the parts
// with no React Native: the link read back, the new password checked as the web
// checks it, the password set, and the words. src/data/invite.ts runs the steps.
//
// - With the admin's "Invites open the Socio app" on, an invite or password link is
//   `https://<link host>/<variant path>/i/<workspace host>#t=<token>`, read with @socio/shared's
//   `parseAppLink` on this build's link host and taken only for this build's variant. Its workspace
//   host is checked as a typed address is (add-device.ts's `deviceLinkAddress`).
// - The token rides in the fragment, which no request carries. It goes into one request's body,
//   `POST /api/auth/reset-password {newPassword, token}` (the web's `setPasswordFromLink`,
//   packages/client/src/shell/auth-client.ts), through a fresh jar in memory that holds no cookie
//   before or after: Better Auth signs nobody in there. The password sign-in comes after, as every
//   sign-in (src/data/sign-in-flow.ts).
// - Nothing here logs, and no problem, error or view holds the token or the password.

/** Better Auth's reset-password route: it sets the password a one-time token names. */
export const RESET_PASSWORD_PATH = '/api/auth/reset-password';

/**
 * The shortest password the server takes (src/server/auth/better-auth.ts's MIN_PASSWORD, and the web's
 * set-password form's `minLength`). @socio/shared has no constant for it yet, so it is kept in step
 * here; `tests/invite.test.ts` reads the server's.
 */
export const MIN_PASSWORD_LENGTH = 10;
/** The longest (Better Auth's default `maxPasswordLength`, the web form's `maxLength`). */
export const MAX_PASSWORD_LENGTH = 128;

/** An invite link read back: the one-time token and the workspace host it is for. */
export interface InviteLink {
    /** `URL.host` of the workspace that made it (a port kept). */
    readonly host: string;
    readonly token: string;
}

/** The server's tokens are 24 random bytes in base64url (32 characters); anything near that shape is let through. */
const TOKEN = /^[A-Za-z0-9_-]{16,256}$/;

/**
 * The invite link in `url`, or null when it isn't this build's: another host, kind or variant, a
 * query, a missing or extra field, or a value that isn't a token.
 */
export function readInviteLink(url: string, config: DeviceLinkConfig): InviteLink | null {
    const link = parseAppLink(url, config.linkHost);
    if (link === null || link.kind !== 'i' || link.variant !== config.variant) {
        return null;
    }
    const token = (link.fields as { t: string }).t;
    return TOKEN.test(token) ? { host: link.host, token } : null;
}

/** Why a new password can't be sent yet: the web form's rules. */
export type PasswordRule = 'too-short' | 'too-long' | 'differ';

/** The new password and its repeat, checked as the web's form checks them; null when they pass. */
export function checkNewPassword(password: string, repeat: string): PasswordRule | null {
    if (password.length < MIN_PASSWORD_LENGTH) {
        return 'too-short';
    }
    if (password.length > MAX_PASSWORD_LENGTH) {
        return 'too-long';
    }
    return password === repeat ? null : 'differ';
}

/** Why setting the password didn't work. Only kinds and the status, never the token or the password. */
export type SetPasswordProblem =
    /** 400 INVALID_TOKEN: the invite was used already, or ran out (three days); the server can't tell which. */
    | { readonly kind: 'invite-used'; readonly status: number }
    /** 400 PASSWORD_TOO_SHORT or PASSWORD_TOO_LONG: the server's own length rule. */
    | { readonly kind: 'weak-password'; readonly status: number; readonly rule: 'too-short' | 'too-long' }
    /** 400 USER_NOT_FOUND: the account the invite was for is gone. */
    | { readonly kind: 'no-account'; readonly status: number }
    /** A 429: 10 a minute from this address. */
    | { readonly kind: 'rate-limited'; readonly status: number; readonly retryAfterSeconds: number | null }
    | { readonly kind: 'unreachable'; readonly status: null }
    | { readonly kind: 'server-error'; readonly status: number }
    /** Anything else (a 404 where passwords are off, an answer that can't be read). */
    | { readonly kind: 'unknown'; readonly status: number | null };

export type SetPasswordResult = { readonly ok: true } | { readonly ok: false; readonly problem: SetPasswordProblem };

export interface SetPasswordOptions {
    readonly origin: string;
    readonly token: string;
    readonly password: string;
    readonly fetch: FetchFunction;
    readonly userAgent: string;
    readonly signal?: AbortSignal;
}

const SECONDS = /^\d{1,9}$/;
const CODE = /^[A-Za-z0-9_.-]{1,64}$/;

/**
 * Sets the invite's password at `origin`: one request, no cookie sent or kept (a fresh jar in memory,
 * discarded after). Resolves with whether it took; rejects only with AbortedError. The token and the
 * password go into the request's body and nowhere else.
 */
export async function setPasswordFromInvite(options: SetPasswordOptions): Promise<SetPasswordResult> {
    const { origin, fetch, userAgent, signal } = options;
    const jar = await openCookieJar({ origin, store: memoryJarStore() });
    const scope = new AbortController();
    const stop = () => scope.abort(signal?.reason);
    if (signal?.aborted) {
        stop();
    } else {
        signal?.addEventListener('abort', stop, { once: true });
    }
    try {
        const request = createAuthedFetch({ origin, jar, fetch, userAgent, signal: scope.signal });
        let answer: Response;
        try {
            answer = await request(RESET_PASSWORD_PATH, {
                method: 'POST',
                json: { newPassword: options.password, token: options.token },
            });
        } catch (error) {
            onlyAbort(error);
            return {
                ok: false,
                problem: error instanceof NetworkError ? { kind: 'unreachable', status: null } : unknown(null),
            };
        }
        const { status } = answer;
        let body: unknown = null;
        try {
            body = await readJson(answer, scope.signal);
        } catch (error) {
            onlyAbort(error);
            await readText(answer, scope.signal).catch(onlyAbort);
        }
        if (answer.ok) {
            const done = typeof body === 'object' && body !== null && (body as { status?: unknown }).status === true;
            return done ? { ok: true } : { ok: false, problem: unknown(status) };
        }
        if (status === 429) {
            const wait = ['x-retry-after', 'retry-after']
                .map((name) => answer.headers.get(name)?.trim())
                .find((value) => value !== undefined && SECONDS.test(value));
            return {
                ok: false,
                problem: { kind: 'rate-limited', status, retryAfterSeconds: wait === undefined ? null : Number(wait) },
            };
        }
        const code =
            typeof body === 'object' && body !== null && typeof (body as { code?: unknown }).code === 'string'
                ? (body as { code: string }).code
                : null;
        if (code !== null && CODE.test(code)) {
            switch (code) {
                case 'INVALID_TOKEN':
                    return { ok: false, problem: { kind: 'invite-used', status } };
                case 'PASSWORD_TOO_SHORT':
                    return { ok: false, problem: { kind: 'weak-password', status, rule: 'too-short' } };
                case 'PASSWORD_TOO_LONG':
                    return { ok: false, problem: { kind: 'weak-password', status, rule: 'too-long' } };
                case 'USER_NOT_FOUND':
                    return { ok: false, problem: { kind: 'no-account', status } };
            }
        }
        return { ok: false, problem: status >= 500 ? { kind: 'server-error', status } : unknown(status) };
    } finally {
        signal?.removeEventListener('abort', stop);
        scope.abort();
        await jar.close().catch(() => undefined);
    }
}

const unknown = (status: number | null): SetPasswordProblem => ({ kind: 'unknown', status });

function onlyAbort(error: unknown): void {
    if (error instanceof AbortedError) {
        throw error;
    }
}

// ---------------------------------------------------------------------------
// The words: plain, for people who aren't technical; "device", never "phone". Keys of
// `app.getting-in` (words.ts), which the screen says.

/** The Join step's question, as a screen reader says it; the screen draws the host with WorkspaceHost. */
export const joinQuestion = (name: string, host: string) => gettingIn('invite.join-question', { name, host });
/** The Join step's title beside the host. */
export const joinTitle = (name: string) => gettingIn('invite.join-title', { name });
export const JOIN_LINE = gettingIn('invite.join-line');

/**
 * A workspace of the same name is already on this device: at another host (a look-alike, or the
 * same company somewhere else), or this very one.
 */
export function sameNameWarning(name: string, otherHost: string | null): Words {
    return otherHost === null
        ? gettingIn('invite.same-name', { name })
        : gettingIn('invite.same-name', { context: 'elsewhere', name, host: otherHost });
}

export const PASSWORD_TITLE = gettingIn('invite.password-title');
export const PASSWORD_LINE = gettingIn('invite.password-line', { count: MIN_PASSWORD_LENGTH });
export const EMAIL_HINT = gettingIn('invite.email-hint');

/** A new password the form won't send, in words. */
export function passwordRuleLine(rule: PasswordRule): Words {
    switch (rule) {
        case 'too-short':
            return gettingIn('invite.too-short', { count: MIN_PASSWORD_LENGTH });
        case 'too-long':
            return gettingIn('invite.too-long', { count: MAX_PASSWORD_LENGTH });
        case 'differ':
            return gettingIn('invite.differ');
    }
}

export const INVITE_USED = gettingIn('invite.used');
export const INVITE_NO_ACCOUNT = gettingIn('invite.no-account');
export const INVITE_PASSWORD_OFF = gettingIn('invite.password-off');
export const INVITE_GENERIC = gettingIn('invite.generic');
/** The link's workspace couldn't be checked (an error on this device, not the server's answer). */
export const CANT_CHECK_INVITE = gettingIn('invite.cant-check');
/** The password is set but signing in with it didn't work: the email is asked again. */
export const PASSWORD_SET_LINE = gettingIn('invite.password-set');

/** The line for a password that wasn't set, and whether the invite is spent (the form goes). */
export function setPasswordLine(problem: SetPasswordProblem): { readonly line: Words; readonly spent: boolean } {
    switch (problem.kind) {
        case 'invite-used':
            return { line: INVITE_USED, spent: true };
        case 'no-account':
            return { line: INVITE_NO_ACCOUNT, spent: true };
        case 'weak-password':
            return { line: passwordRuleLine(problem.rule), spent: false };
        case 'rate-limited':
            return { line: tooManyTries(problem.retryAfterSeconds), spent: false };
        case 'unreachable':
            return { line: UNREACHABLE, spent: false };
        case 'server-error':
            return { line: SERVER_ERROR, spent: false };
        case 'unknown':
            return { line: INVITE_GENERIC, spent: false };
    }
}
