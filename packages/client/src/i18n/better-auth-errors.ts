/**
 * Better Auth's own error codes (docs/I18N.md, "Better Auth's codes").
 * `/api/auth/*` passes them on as Better Auth sent them, with its English as
 * `error`. These are the ones the sign-in screens and Settings › Profile can
 * get, each with the `errors` key that translates it. `errorText` translates
 * only these; any other Better Auth code shows its English, as before.
 *
 * Each key says no more than the code's English. Where Better Auth answers
 * one code for situations it deliberately doesn't tell apart (no such account
 * and a wrong password), the key is that one code's, so a translation can't
 * tell them apart either (EXISTENCE_HIDING).
 *
 * A key is `auth.ba.<code in lowercase>`, or an existing key that means the
 * same: `auth.email_invalid` for INVALID_EMAIL, `BANNED_USER` (the alias the
 * server's own deactivated answers have), and one key for the two codes that
 * say a session couldn't be made.
 */
export const BETTER_AUTH_ERROR_KEYS: Readonly<Record<string, string>> = {
    // Password sign-in and sign-up (sign-in/email, sign-up/email).
    INVALID_EMAIL_OR_PASSWORD: 'auth.ba.invalid_email_or_password',
    INVALID_EMAIL: 'auth.email_invalid',
    PASSWORD_TOO_SHORT: 'auth.ba.password_too_short',
    PASSWORD_TOO_LONG: 'auth.ba.password_too_long',
    EMAIL_NOT_VERIFIED: 'auth.ba.email_not_verified',
    USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL: 'auth.ba.user_already_exists_use_another_email',
    FAILED_TO_CREATE_USER: 'auth.ba.failed_to_create_user',
    FAILED_TO_CREATE_SESSION: 'auth.ba.failed_to_create_session',
    BANNED_USER: 'BANNED_USER',
    // Setting a password from an invite or reset link (reset-password).
    INVALID_TOKEN: 'auth.ba.invalid_token',
    // Changing the password in Settings › Profile (change-password).
    INVALID_PASSWORD: 'auth.ba.invalid_password',
    CREDENTIAL_ACCOUNT_NOT_FOUND: 'auth.ba.credential_account_not_found',
    // Passkeys: signing in, and adding or removing one in Settings › Profile.
    CHALLENGE_NOT_FOUND: 'auth.ba.challenge_not_found',
    PASSKEY_NOT_FOUND: 'auth.ba.passkey_not_found',
    AUTHENTICATION_FAILED: 'auth.ba.authentication_failed',
    UNABLE_TO_CREATE_SESSION: 'auth.ba.failed_to_create_session',
    FAILED_TO_VERIFY_REGISTRATION: 'auth.ba.failed_to_verify_registration',
    YOU_ARE_NOT_ALLOWED_TO_REGISTER_THIS_PASSKEY: 'auth.ba.you_are_not_allowed_to_register_this_passkey',
};

/**
 * Better Auth's codes whose English deliberately doesn't say whether an
 * account (or a link) exists, by where they're answered. Each group is one
 * code for every situation it covers, so it has one key and one message.
 */
export const EXISTENCE_HIDING: readonly { readonly where: string; readonly codes: readonly string[] }[] = [
    // No such account, an account without a password, and a wrong password.
    { where: 'sign-in/email', codes: ['INVALID_EMAIL_OR_PASSWORD'] },
    // A link nobody made, an expired one and a used one.
    { where: 'reset-password', codes: ['INVALID_TOKEN'] },
];

/** The `errors` key for one of Better Auth's codes, if it is on the list. */
export const betterAuthErrorKey = (code: string): string | undefined =>
    Object.hasOwn(BETTER_AUTH_ERROR_KEYS, code) ? BETTER_AUTH_ERROR_KEYS[code] : undefined;
