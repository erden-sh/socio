import type { DatabaseSync } from 'node:sqlite';

import { nonPersonOwnerId } from '@socio/shared/data-types';
import type { SocialProvider } from '@socio/shared/device-sign-in';

/**
 * The one rule for linking Google or Apple to an existing account by its
 * email, at sign-in, when no account has linked that provider's subject
 * yet. The app's sign-in and the website's both reach it through
 * `SocialSignIn.signInChecked`, so they can't drift. It never makes an
 * account. Every condition must hold:
 *
 * 1. The cloud's statement says the email is verified, and it equals the
 *    account's, ignoring case only (no dot or `+tag` folding).
 * 2. The account's own email is verified (`auth_user.emailVerified`: an
 *    admin made the account for that address, or its owner confirmed it).
 * 3. The provider is the authority for the address: Google for gmail.com
 *    and googlemail.com, or a Google Workspace account whose `hd` is the
 *    address's domain; Apple for icloud.com, me.com and mac.com. For any
 *    other domain the person proves the address instead, with a code
 *    emailed to it (`SocialSignIn`'s email code), where the client can
 *    take one. An Apple private relay address never qualifies.
 * 4. Exactly one account has that email, active and a person's, with no
 *    other subject of this provider linked.
 * 5. The workspace can email the person a notice (the caller sends it,
 *    and makes the link only once it was sent).
 *
 * Neither the subject nor the account may have a pending automatic link
 * (`auth_social_pending_link`, one waiting on its notice) meanwhile.
 *
 * The access policy's per-provider switch is the caller's to check.
 */

const GOOGLE_DOMAINS = new Set(['gmail.com', 'googlemail.com']);
const APPLE_DOMAINS = new Set(['icloud.com', 'me.com', 'mac.com']);
const APPLE_RELAY = 'privaterelay.appleid.com';
/** Printable ASCII, one `@`: what SQLite's `lower()` and JavaScript fold alike. */
const PLAIN_ADDRESS = /^[\x21-\x3f\x41-\x7e]+@[\x21-\x3f\x41-\x7e]+$/;

/** What the cloud's statement says about the address. */
export interface StatedEmail {
    email?: string;
    emailVerified?: boolean;
    hostedDomain?: string;
}

/**
 * The address, lowercased, when the statement verifies it, with whether
 * the provider is its authority (rule 3); undefined for an unverified,
 * unusual or private relay address, which never links.
 */
export function statedAddress(
    provider: SocialProvider,
    stated: StatedEmail,
): { email: string; authoritative: boolean } | undefined {
    if (stated.emailVerified !== true || typeof stated.email !== 'string' || !PLAIN_ADDRESS.test(stated.email)) {
        return undefined;
    }
    const email = stated.email.toLowerCase();
    const domain = email.slice(email.lastIndexOf('@') + 1);
    if (domain === APPLE_RELAY || domain.endsWith(`.${APPLE_RELAY}`)) {
        return undefined;
    }
    const authoritative =
        provider === 'apple'
            ? APPLE_DOMAINS.has(domain)
            : GOOGLE_DOMAINS.has(domain) ||
              (typeof stated.hostedDomain === 'string' && stated.hostedDomain.toLowerCase() === domain);
    return { email, authoritative };
}

/** The address, lowercased, when the statement verifies it and the provider is its authority; else undefined. */
export function vouchedEmail(provider: SocialProvider, stated: StatedEmail): string | undefined {
    const address = statedAddress(provider, stated);
    return address?.authoritative ? address.email : undefined;
}

/** An address as a screen shows it: its first character and its domain (`a•••@example.com`). */
export const redactedEmail = (email: string) => {
    const at = email.lastIndexOf('@');
    return at > 0 ? `${email[0]}•••${email.slice(at)}` : '•••';
};

/** Why no account was found to link, for the operational log (never the address). */
export type AutoLinkMiss =
    | 'not vouched'
    | 'no account'
    | 'several accounts'
    | 'account email unverified'
    | 'account inactive'
    | 'not a person'
    | 'another subject linked'
    | 'subject linked'
    | 'pending';

/**
 * The one account `email` (already vouched for) may link to, or why none.
 * Read inside the sign-in's unit of work, so what it found still holds
 * when the link is written.
 */
export function autoLinkAccount(
    db: DatabaseSync,
    providerId: string,
    email: string,
    /** The provider's subject to link. */
    sub: string,
): { ok: true; accountId: string } | { ok: false; why: AutoLinkMiss } {
    if (db.prepare('SELECT 1 FROM auth_account WHERE providerId = ? AND accountId = ?').get(providerId, sub)) {
        return { ok: false, why: 'subject linked' };
    }
    if (
        db.prepare('SELECT 1 FROM auth_social_pending_link WHERE providerId = ? AND accountId = ?').get(providerId, sub)
    ) {
        return { ok: false, why: 'pending' };
    }
    const rows = db
        .prepare('SELECT id, appUserId, emailVerified, banned FROM auth_user WHERE lower(email) = ? LIMIT 2')
        .all(email) as { id: string; appUserId: string | null; emailVerified: unknown; banned: unknown }[];
    if (rows.length === 0) {
        return { ok: false, why: 'no account' };
    }
    if (rows.length > 1) {
        return { ok: false, why: 'several accounts' };
    }
    const [row] = rows;
    if (!row.emailVerified) {
        return { ok: false, why: 'account email unverified' };
    }
    if (row.banned) {
        return { ok: false, why: 'account inactive' };
    }
    if (!row.appUserId || nonPersonOwnerId(row.appUserId) || serviceAccount(db, row.appUserId)) {
        return { ok: false, why: 'not a person' };
    }
    if (db.prepare('SELECT 1 FROM auth_account WHERE userId = ? AND providerId = ?').get(row.id, providerId)) {
        return { ok: false, why: 'another subject linked' };
    }
    if (
        db.prepare('SELECT 1 FROM auth_social_pending_link WHERE userId = ? AND providerId = ?').get(row.id, providerId)
    ) {
        return { ok: false, why: 'pending' };
    }
    return { ok: true, accountId: row.id };
}

/** Whether the app user is a service account (a database without that table has none). */
function serviceAccount(db: DatabaseSync, appUserId: string) {
    const table = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'service_accounts'").get();
    return !!table && !!db.prepare('SELECT 1 FROM service_accounts WHERE userId = ?').get(appUserId);
}

const NAMES: Record<SocialProvider, string> = { google: 'Google', apple: 'Apple' };

/** The email the person gets after an automatic link: what happened, where to undo it, whom to tell. */
export function autoLinkNotice(provider: SocialProvider, origin: string) {
    const name = NAMES[provider];
    return {
        subject: `${name} sign-in was added to your Socio account`,
        text: [
            `${name} sign-in was added to your Socio account at ${origin}.`,
            `Someone signed in with a ${name} account that uses this email address, and ${name} confirmed the address, so it was linked to your account.`,
            `You can remove it under Settings → Account: ${origin}/settings/account#sign-in-methods`,
            `If this wasn't you, contact an admin of your workspace.`,
        ].join('\n\n'),
    };
}

/** The email with a code to add the provider to the account: it is the notice too. */
export function autoLinkCodeEmail(provider: SocialProvider, origin: string, code: string, minutes: number) {
    const name = NAMES[provider];
    return {
        subject: `Your code to add ${name} sign-in to Socio`,
        text: [
            `Enter this code to add ${name} sign-in to your Socio account at ${origin}:`,
            `${code.slice(0, 3)} ${code.slice(3)}`,
            `It works for ${minutes} minutes. If this wasn't you, ignore this email.`,
        ].join('\n\n'),
    };
}
