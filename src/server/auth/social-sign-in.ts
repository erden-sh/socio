import { createHash, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

import type { AuthContext } from 'better-auth';

import { whenWritable } from '@socio/data/lock-probe';
import { RateLimits } from '@socio/foundation/http/rate-limits';
import { sessionAllowed, type SavedAccessPolicy, type SignInMethodId } from '@socio/shared/access-policy';
import {
    socialLinkBodySchema,
    socialNonceSchema,
    socialRedeemBodySchema,
    socialStartBodySchema,
    type AppVariant,
    type DeviceErrorCode,
    type DevicePlatform,
    type SocialLink,
    type SocialProvider,
} from '@socio/shared/device-sign-in';

import type { AccountMail, RenderedMail } from './account-mail.js';
import type { SocialVerifier } from './contract.js';
import type { Mailer } from './mailer.js';
import { autoLinkAccount, redactedEmail, statedAddress, type StatedEmail } from './social-auto-link.js';

/**
 * The Socio app's native Google and Apple sign-in (CB-570). The app asks
 * this server for a nonce (`start`), has the platform make an ID token with
 * it, and sends the token here; a verifier (Socio's cloud services, through
 * `SocialVerifier`) checks the token and names the provider's subject. The
 * server itself holds no Google or Apple client id and calls neither.
 *
 * What makes a token made for one server useless on another: every token
 * must carry a nonce this server issued, for this provider and purpose,
 * unexpired and unused, and the nonce is used up in the one statement that
 * finds it. A sign-in finds its account by the provider's subject in an
 * existing link; when there is none, it may link the one account whose
 * verified email the provider vouches for, and tells its owner by email
 * (social-auto-link.ts has the rule). It never makes an account. Every
 * other link is made by a signed-in person, with a nonce issued to that
 * same session.
 */

/** How long an automatic link's notice may take to send before no link is made. */
export const AUTO_LINK_NOTICE_MS = 15_000;
/** How long a pending automatic link lives: one a crash left behind expires then. */
export const PENDING_LINK_MS = 10 * 60_000;
/** An email code's wrong tries before its challenge is dead. */
export const CODE_TRIES = 5;
/** Emails per challenge (the first and two more), and the wait between two. */
export const CODE_SENDS = 3;
export const CODE_RESEND_MS = 30_000;
/** Code emails per account per hour, and code checks per account per 10 minutes, across challenges. */
export const CODE_SENDS_PER_ACCOUNT = 6;
export const CODE_CHECKS_PER_ACCOUNT = 15;
/**
 * Code emails per client address per 10 minutes: every one, the first of a
 * sign-in and each new one, from the app and the website alike, so one
 * address can't mail many accounts by starting fresh sign-ins.
 */
export const CODE_EMAILS_PER_ADDRESS = 5;
const CODE_ADDRESS_WINDOW_MS = 10 * 60_000;
/** A code email refused for the address's budget: try again once its window is over. */
const tooManyCodes = (): SocialRefusal => ({
    ...socialRefusal('too_many'),
    retryAfterS: CODE_ADDRESS_WINDOW_MS / 1000,
});

/** Which client a code challenge belongs to: the website (its code cookie binds it) or the app (its install id does). */
export type CodeVia = 'web' | 'app';
/** What a sign-in that needs an email code asks for: the client's binding, and what it resumes with. */
export interface CodeRequest {
    via: CodeVia;
    /** The secret only that client holds: the website's code cookie, the app's install id. */
    bind: string;
    /** The client's address (`ip:…`), for the code emails' shared budget. */
    address: string;
    /** The app's device, as its redeem described it. */
    device?: { platform: DevicePlatform; label: string; variant: AppVariant | null };
    /** The website's next path. */
    next?: string;
}
/** A challenge sent: the client's opaque id for it, and what the screen may show. */
export interface CodeSent {
    challenge: string;
    provider: SocialProvider;
    /** The account's address, redacted (`a•••@example.com`). */
    email: string;
    expiresAt: string;
}
/** A code that checked out: the link is made; the caller signs the client in. */
export interface CodeVerified {
    ok: true;
    accountId: string;
    provider: SocialProvider;
    sub: string;
    device: CodeRequest['device'] | null;
    next: string | null;
}

interface CodeRow {
    id: string;
    providerId: string;
    accountId: string;
    userId: string;
    linkEmail: string | null;
    expiresAt: number;
    codeHash: string;
    bindHash: string;
    tries: number;
    sends: number;
    sentAt: number | null;
    device: string | null;
    next: string | null;
}

const sha256 = (value: string) => createHash('sha256').update(value).digest('base64url');
const sameHash = (a: string, b: string) => {
    const x = Buffer.from(a);
    const y = Buffer.from(b);
    return x.length === y.length && timingSafeEqual(x, y);
};
const codeHash = (challenge: string, code: string) => sha256(`${challenge}:${code}`);
const newCode = () => String(randomInt(0, 1_000_000)).padStart(6, '0');

/** How long a nonce waits for its token; and how long used and expired ones are kept. */
export const SOCIAL_NONCE_MS = 5 * 60_000;
const NONCE_KEEP_MS = 24 * 60 * 60_000;

/** The Better Auth account row's `providerId` for each provider's links. */
export const NATIVE_PROVIDER_IDS: Readonly<Record<SocialProvider, string>> = {
    google: 'google-native',
    apple: 'apple-native',
};
const PROVIDER_BY_ID = new Map(Object.entries(NATIVE_PROVIDER_IDS).map(([provider, id]) => [id, provider]));
/** The provider a link's account row is for, if it is one. */
export const nativeProviderOf = (providerId: string) => PROVIDER_BY_ID.get(providerId) as SocialProvider | undefined;

/** What a verdict says about the address, as the auto-link rule reads it. */
export const statedEmail = (verdict: StatedEmail): StatedEmail => ({
    ...(verdict.email ? { email: verdict.email } : {}),
    ...(typeof verdict.emailVerified === 'boolean' ? { emailVerified: verdict.emailVerified } : {}),
    ...(verdict.hostedDomain ? { hostedDomain: verdict.hostedDomain } : {}),
});

export const socialNonceHash = (nonce: string) => createHash('sha256').update(nonce).digest('base64url');

/** The HTTP status of each refusal this file answers. */
const STATUS = {
    code_invalid: 400,
    code_expired: 400,
    not_authorized: 401,
    invalid_token: 401,
    nonce_invalid: 401,
    method_off: 403,
    deactivated: 403,
    not_linked: 404,
    already_linked_other: 409,
    last_method: 409,
    too_many: 429,
    provider_unavailable: 503,
} as const satisfies Partial<Record<DeviceErrorCode, number>>;
export type SocialRefusalCode = keyof typeof STATUS;

const WORDS: Record<SocialRefusalCode, string> = {
    code_invalid: 'This request is not valid.',
    code_expired: 'This code has expired or was tried too often. Sign in again to get a new one.',
    not_authorized: 'Sign in to link an account.',
    invalid_token: 'This sign-in could not be verified. Try again.',
    nonce_invalid: 'This sign-in has expired or was used already. Try again.',
    method_off: 'This way of signing in is turned off here.',
    deactivated: 'This account is deactivated.',
    not_linked: 'No Socio account here is linked to this account. Sign in another way, then link it in Settings.',
    already_linked_other: 'This account is linked to another person here.',
    last_method: 'This is your only way to sign in. Add another before you unlink it.',
    too_many: 'Too many tries. Try again in a minute.',
    provider_unavailable: 'This way of signing in isn’t available on this server right now.',
};

/** A refusal as the app's routes answer it: `{ error, code }` with its status. */
export interface SocialRefusal {
    ok: false;
    status: (typeof STATUS)[SocialRefusalCode];
    body: { error: string; code: SocialRefusalCode };
    /** For a `too_many`: when to try again, as `Retry-After` says it. */
    retryAfterS?: number;
}
export const socialRefusal = (code: SocialRefusalCode, error = WORDS[code]): SocialRefusal => ({
    ok: false,
    status: STATUS[code],
    body: { error, code },
});
const WRONG_CODE = 'That code isn’t right. Check the email and try again.';

const toMs = (value: unknown) => {
    if (typeof value === 'number') {
        return value;
    }
    const text = String(value);
    const ms = /^\d+$/.test(text) ? Number(text) : Date.parse(text);
    return Number.isFinite(ms) ? ms : 0;
};

const toIso = (value: unknown) => {
    const ms =
        typeof value === 'number' ? value : typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : NaN;
    return new Date(Number.isFinite(ms) ? ms : Date.parse(String(value))).toISOString();
};

/**
 * Runs `work` as one unit on Better Auth's own connection, inside Better
 * Auth's transaction when one is open (as devices.ts and groups.ts do):
 * synchronous, so nothing else on the connection runs in between.
 */
export function atomically<T>(db: DatabaseSync, work: () => T): T {
    db.exec('SAVEPOINT socio_social');
    try {
        const result = work();
        db.exec('RELEASE socio_social');
        return result;
    } catch (error) {
        db.exec('ROLLBACK TO socio_social');
        db.exec('RELEASE socio_social');
        throw error;
    }
}

/** Whether the body carries a nonce of the right form: a body without one is refused as `nonce_invalid`. */
const nonceOf = (body: unknown) =>
    socialNonceSchema.safeParse((body as { nonce?: unknown } | null | undefined)?.nonce).success;

/** The nonce is live for this: unused, unexpired, this provider and purpose, a link's for this session. */
const NONCE_MATCH = `nonceHash = ? AND provider = ? AND purpose = ? AND usedAt IS NULL AND expiresAt > ? AND (purpose = 'signin' OR sessionId = ?)`;

/** The nonces, the links and the verifier, over the auth database. */
export class SocialSignIn {
    /** How long an automatic link's notice may take to send (tests shorten it). */
    noticeMs = AUTO_LINK_NOTICE_MS;
    /** Code emails and code checks per account, across challenges and clients. */
    private codeSends = new RateLimits(CODE_SENDS_PER_ACCOUNT, 60 * 60_000);
    private codeChecks = new RateLimits(CODE_CHECKS_PER_ACCOUNT, 10 * 60_000);
    private codeEmailsByAddress = new RateLimits(CODE_EMAILS_PER_ADDRESS, CODE_ADDRESS_WINDOW_MS);

    constructor(
        private readonly deps: {
            db: () => DatabaseSync;
            saved: () => SavedAccessPolicy;
            verifier: () => SocialVerifier | undefined;
            log: (line: string) => void;
            /** The account mailer: without one, no link is made automatically (its notice couldn't go). */
            mailer?: () => Mailer | undefined;
            /** An email to this address in its account's language, looked up as it goes out. */
            render: (to: string, mail: AccountMail) => RenderedMail;
            /** This server's origin, for the notice. */
            origin?: string;
        },
    ) {}

    private get db() {
        return this.deps.db();
    }

    /** The providers the verifier offers now, as it says them (null: none can be verified). */
    async config() {
        const verifier = this.deps.verifier();
        if (!verifier) {
            return null;
        }
        try {
            return await verifier.config();
        } catch {
            return null;
        }
    }

    /**
     * The providers the app may offer: verified now, and on in the access
     * policy. The manifest's `social` list and an unlink's remaining ways in
     * both read this, so they never disagree.
     */
    async offered(): Promise<SocialProvider[]> {
        const config = await this.config();
        const saved = this.deps.saved();
        return (['google', 'apple'] as const).filter(
            (provider) => !!config?.[provider] && sessionAllowed(provider, saved),
        );
    }

    /** A new nonce: for a sign-in, bound to no session; for a link, to the session that asked. */
    async start(
        body: unknown,
        session: { id: string } | null,
    ): Promise<{ ok: true; answer: { nonce: string; expiresAt: string; serverClientId?: string } } | SocialRefusal> {
        const parsed = socialStartBodySchema.safeParse(body);
        if (!parsed.success) {
            return socialRefusal('code_invalid');
        }
        const { provider, purpose } = parsed.data;
        if (!sessionAllowed(provider, this.deps.saved())) {
            return socialRefusal('method_off');
        }
        if (purpose === 'link' && !session) {
            return socialRefusal('not_authorized');
        }
        const config = await this.config();
        const offered = config?.[provider];
        if (!offered) {
            return socialRefusal('provider_unavailable');
        }
        const now = Date.now();
        const nonce = randomBytes(32).toString('base64url');
        atomically(this.db, () => {
            this.db.prepare('DELETE FROM auth_social_nonce WHERE expiresAt < ?').run(now - NONCE_KEEP_MS);
            this.db
                .prepare(
                    'INSERT INTO auth_social_nonce(nonceHash, provider, purpose, sessionId, createdAt, expiresAt) VALUES (?, ?, ?, ?, ?, ?)',
                )
                .run(
                    socialNonceHash(nonce),
                    provider,
                    purpose,
                    purpose === 'link' ? session!.id : null,
                    now,
                    now + SOCIAL_NONCE_MS,
                );
        });
        return {
            ok: true,
            answer: {
                nonce,
                expiresAt: new Date(now + SOCIAL_NONCE_MS).toISOString(),
                ...(provider === 'google' && 'serverClientId' in offered
                    ? { serverClientId: offered.serverClientId }
                    : {}),
            },
        };
    }

    private live(nonce: string, provider: SocialProvider, purpose: 'signin' | 'link', sessionId: string | null) {
        return !!this.db
            .prepare(`SELECT 1 FROM auth_social_nonce WHERE ${NONCE_MATCH}`)
            .get(socialNonceHash(nonce), provider, purpose, Date.now(), sessionId);
    }

    /**
     * Uses the nonce up, in one statement: of two requests with one nonce,
     * one wins. Sync, so a caller's unit of work holds it with what follows.
     */
    private claim(nonce: string, provider: SocialProvider, purpose: 'signin' | 'link', sessionId: string | null) {
        const now = Date.now();
        return !!this.db
            .prepare(`UPDATE auth_social_nonce SET usedAt = ? WHERE ${NONCE_MATCH} RETURNING nonceHash`)
            .get(now, socialNonceHash(nonce), provider, purpose, now, sessionId);
    }

    /**
     * The token checked for this nonce: the nonce first (a cheap refusal
     * for one this server never issued, with no call out), then the
     * verifier, whose answer must name this provider and this nonce.
     */
    private async verified(
        input: { provider: SocialProvider; idToken: string; nonce: string },
        purpose: 'signin' | 'link',
        sessionId: string | null,
    ): Promise<({ ok: true; sub: string; email?: string } & StatedEmail) | SocialRefusal> {
        if (!this.live(input.nonce, input.provider, purpose, sessionId)) {
            this.deps.log('Social sign-in: refused (nonce).');
            return socialRefusal('nonce_invalid');
        }
        const verifier = this.deps.verifier();
        if (!verifier) {
            return socialRefusal('provider_unavailable');
        }
        let verdict: Awaited<ReturnType<SocialVerifier['verify']>>;
        try {
            verdict = await verifier.verify(input);
        } catch {
            return socialRefusal('provider_unavailable');
        }
        if (!verdict.ok) {
            return socialRefusal(verdict.code);
        }
        if (verdict.provider !== input.provider || verdict.nonce !== input.nonce || !verdict.sub) {
            this.deps.log('Social sign-in: refused (the verifier named another provider or nonce).');
            return socialRefusal('invalid_token');
        }
        return { ok: true, sub: verdict.sub, ...statedEmail(verdict) };
    }

    /** The account linked to this subject, by the link alone. */
    linkedAccount(provider: SocialProvider, sub: string): string | undefined {
        return (
            this.db
                .prepare('SELECT userId FROM auth_account WHERE providerId = ? AND accountId = ?')
                .get(NATIVE_PROVIDER_IDS[provider], sub) as { userId: string } | undefined
        )?.userId;
    }

    /**
     * A sign-in's checks up to the account: the policy, the token for a
     * sign-in nonce, the nonce used up, the link. What signs the device in
     * is the caller's (`deviceSignIn`'s), with `stillLinked` as its last check.
     */
    async redeem(
        body: unknown,
        /** The client's address (`ip:…`): an email code counts against its budget. */
        address = 'ip:unknown',
    ): Promise<
        | {
              ok: true;
              accountId: string;
              provider: SocialProvider;
              sub: string;
              installId: string;
              platform: DevicePlatform;
              label: string;
              variant: AppVariant | null;
          }
        | { ok: true; codeSent: CodeSent }
        | SocialRefusal
    > {
        const parsed = socialRedeemBodySchema.safeParse(body);
        if (!parsed.success) {
            return socialRefusal(nonceOf(body) ? 'code_invalid' : 'nonce_invalid');
        }
        const { provider, idToken, nonce, installId, platform, label, variant, emailCode } = parsed.data;
        if (!sessionAllowed(provider, this.deps.saved())) {
            return socialRefusal('method_off');
        }
        const checked = await this.verified({ provider, idToken, nonce }, 'signin', null);
        if (!checked.ok) {
            return checked;
        }
        // Used up whatever follows: a refusal below leaves it used.
        // Only an app that says it takes an email code gets one; older ones get not_linked, as before.
        const found = await this.signInChecked(
            provider,
            checked,
            () => this.claim(nonce, provider, 'signin', null),
            emailCode
                ? {
                      via: 'app',
                      bind: installId,
                      address,
                      device: { platform, label: label ?? 'Socio app', variant: variant ?? null },
                  }
                : undefined,
        );
        if (!found.ok || 'codeSent' in found) {
            return found;
        }
        return {
            ok: true,
            accountId: found.accountId,
            provider,
            sub: checked.sub,
            installId,
            platform,
            label: label ?? 'Socio app',
            variant: variant ?? null,
        };
    }

    /**
     * A sign-in's account, once the cloud vouched for the subject: the
     * nonce used up (`claim`) in one unit of work with the lookup, and the
     * app's sign-in and the website's both come here. An existing link
     * wins. Without one, the one account the statement's email may link
     * to (social-auto-link.ts) gets a pending link, in that same unit, in
     * `auth_social_pending_link`, which no sign-in reads: while its notice
     * email goes out, the same subject signs in nowhere (another sign-in
     * meanwhile is `not_linked`). Once the email was sent, a second unit
     * checks the pending link is still this one's, the method still on and
     * the account still eligible, and only then makes the link. A failed
     * or slow email removes it; one a crash left expires and is cleared by
     * the next attempt. No link without a notice.
     */
    async signInChecked(
        provider: SocialProvider,
        checked: { sub: string } & StatedEmail,
        claim: () => boolean,
        /** The client can take an email code (rule 3's other way): how to bind it. Without it, none is offered. */
        code?: CodeRequest,
    ): Promise<
        { ok: true; accountId: string; autoLinked: boolean } | { ok: true; codeSent: CodeSent } | SocialRefusal
    > {
        const providerId = NATIVE_PROVIDER_IDS[provider];
        const mailer = this.deps.mailer?.();
        type Found =
            | { ok: true; accountId: string; autoLinked: false }
            | { ok: true; accountId: string; autoLinked: true; pendingId: string; to: string }
            | {
                  ok: true;
                  codeFor: { pendingId: string; to: string; challenge: string; code: string; expiresAt: number };
              }
            | SocialRefusal;
        const found = atomically(this.db, (): Found => {
            if (!claim()) {
                this.deps.log('Social sign-in: refused (nonce used meanwhile).');
                return socialRefusal('nonce_invalid');
            }
            const linked = this.linkedAccount(provider, checked.sub);
            if (linked) {
                return { ok: true, accountId: linked, autoLinked: false };
            }
            const address = statedAddress(provider, checked);
            if (!address) {
                return socialRefusal('not_linked');
            }
            const { email } = address;
            if (!address.authoritative && !code) {
                return socialRefusal('not_linked');
            }
            if (!mailer || !this.deps.origin) {
                this.deps.log('Social sign-in: no automatic link (this server sends no email).');
                return socialRefusal('not_linked');
            }
            if (!sessionAllowed(provider, this.deps.saved())) {
                return socialRefusal('method_off');
            }
            const now = Date.now();
            // A pending link a crash left behind never becomes a link: it expires here.
            this.db.prepare('DELETE FROM auth_social_pending_link WHERE expiresAt <= ?').run(now);
            if (!address.authoritative) {
                // Code emails per account, counted before anything changes.
                const candidates = this.db
                    .prepare('SELECT id FROM auth_user WHERE lower(email) = ? LIMIT 2')
                    .all(email) as { id: string }[];
                if (candidates.length === 1) {
                    // The address's budget first, shared with every other code email.
                    if (!this.codeEmailsByAddress.take(code!.address, now)) {
                        this.deps.log('Social sign-in: no email code (too many from this address).');
                        return tooManyCodes();
                    }
                    if (!this.codeSends.take(candidates[0]!.id, now)) {
                        this.deps.log('Social sign-in: no email code (too many for this account).');
                        return socialRefusal('too_many');
                    }
                }
                // A new sign-in replaces this subject's live challenge; a dead one
                // (tried too often) stands until it expires.
                this.db
                    .prepare(
                        'DELETE FROM auth_social_pending_link WHERE providerId = ? AND accountId = ? AND codeHash IS NOT NULL AND tries < ?',
                    )
                    .run(providerId, checked.sub, CODE_TRIES);
            }
            const account = autoLinkAccount(this.db, providerId, email, checked.sub);
            if (!account.ok) {
                this.deps.log(`Social sign-in: no automatic link (${account.why}).`);
                return socialRefusal('not_linked');
            }
            if (!address.authoritative) {
                const pendingId = randomUUID();
                const challenge = randomBytes(32).toString('base64url');
                const secret = newCode();
                const expiresAt = now + PENDING_LINK_MS;
                this.db
                    .prepare(
                        `INSERT INTO auth_social_pending_link(id, providerId, accountId, userId, linkEmail, createdAt, expiresAt,
                            challengeHash, codeHash, bindHash, via, tries, sends, sentAt, device, next)
                         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 1, ?, ?, ?)`,
                    )
                    .run(
                        pendingId,
                        providerId,
                        checked.sub,
                        account.accountId,
                        checked.email ?? null,
                        now,
                        expiresAt,
                        sha256(challenge),
                        codeHash(challenge, secret),
                        sha256(code!.bind),
                        code!.via,
                        now,
                        code!.device ? JSON.stringify(code!.device) : null,
                        code!.next ?? null,
                    );
                return { ok: true, codeFor: { pendingId, to: email, challenge, code: secret, expiresAt } };
            }
            const pendingId = randomUUID();
            this.db
                .prepare(
                    'INSERT INTO auth_social_pending_link(id, providerId, accountId, userId, linkEmail, createdAt, expiresAt) VALUES (?, ?, ?, ?, ?, ?, ?)',
                )
                .run(
                    pendingId,
                    providerId,
                    checked.sub,
                    account.accountId,
                    checked.email ?? null,
                    now,
                    now + PENDING_LINK_MS,
                );
            return { ok: true, accountId: account.accountId, autoLinked: true, pendingId, to: email };
        });
        if (!found.ok) {
            return found;
        }
        if ('codeFor' in found) {
            // The code's email is the notice too: without it, nothing waits.
            const { pendingId, to, challenge, code: secret, expiresAt } = found.codeFor;
            if (!(await this.sendCode(provider, to, secret))) {
                await whenWritable(this.db, () =>
                    atomically(this.db, () =>
                        this.db.prepare('DELETE FROM auth_social_pending_link WHERE id = ?').run(pendingId),
                    ),
                );
                this.deps.log(`Social sign-in: no automatic ${provider} link (its code could not be sent).`);
                return socialRefusal('not_linked');
            }
            this.deps.log(`Social sign-in: an email code was sent for a pending ${provider} link.`);
            return {
                ok: true,
                codeSent: {
                    challenge,
                    provider,
                    email: redactedEmail(to),
                    expiresAt: new Date(expiresAt).toISOString(),
                },
            };
        }
        if (!found.autoLinked) {
            return found;
        }
        const { accountId, pendingId, to } = found;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const sent = await Promise.race([
            // Written as it goes: a failure to write it is a failure to send it.
            Promise.resolve()
                .then(() =>
                    mailer!.send({
                        to,
                        ...this.deps.render(to, { kind: 'socialLinked', provider, origin: this.deps.origin! }),
                    }),
                )
                .then(
                    () => true,
                    () => false,
                ),
            new Promise<false>((resolve) => {
                timer = setTimeout(() => resolve(false), this.noticeMs);
            }),
        ]);
        clearTimeout(timer);
        // The email took its time: wait for the write lock off the thread.
        const made = await whenWritable(this.db, () =>
            atomically(this.db, (): SocialRefusal | null => {
                const pending = this.db
                    .prepare('DELETE FROM auth_social_pending_link WHERE id = ? RETURNING expiresAt, linkEmail')
                    .get(pendingId) as { expiresAt: number; linkEmail: string | null } | undefined;
                if (!sent) {
                    this.deps.log(`Social sign-in: no automatic ${provider} link (its notice could not be sent).`);
                    return socialRefusal('not_linked');
                }
                if (!pending || Number(pending.expiresAt) <= Date.now()) {
                    this.deps.log(
                        `Social sign-in: no automatic ${provider} link (it expired while its notice went out).`,
                    );
                    return socialRefusal('not_linked');
                }
                // What may have changed while the email went out: the policy, the
                // account (deactivated, its email, another link) and the subject.
                if (!sessionAllowed(provider, this.deps.saved())) {
                    return socialRefusal('method_off');
                }
                const still = autoLinkAccount(this.db, providerId, to, checked.sub);
                if (!still.ok || still.accountId !== accountId) {
                    this.deps.log(`Social sign-in: no automatic link (${still.ok ? 'account changed' : still.why}).`);
                    return socialRefusal('not_linked');
                }
                this.insertLink(accountId, providerId, checked.sub, pending.linkEmail ?? undefined);
                return null;
            }),
        );
        if (made) {
            return made;
        }
        this.deps.log(`Auth: account=${accountId} linked ${provider} sign-in automatically (its verified email).`);
        return { ok: true, accountId, autoLinked: true };
    }

    /** Emails a code, within the notice's time; whether it went. */
    private async sendCode(provider: SocialProvider, to: string, code: string) {
        const mailer = this.deps.mailer?.();
        if (!mailer || !this.deps.origin) {
            return false;
        }
        let timer: ReturnType<typeof setTimeout> | undefined;
        const sent = await Promise.race([
            Promise.resolve()
                .then(() =>
                    mailer.send({
                        to,
                        ...this.deps.render(to, {
                            kind: 'socialCode',
                            provider,
                            origin: this.deps.origin!,
                            code,
                            minutes: PENDING_LINK_MS / 60_000,
                        }),
                    }),
                )
                .then(
                    () => true,
                    () => false,
                ),
            new Promise<false>((resolve) => {
                timer = setTimeout(() => resolve(false), this.noticeMs);
            }),
        ]);
        clearTimeout(timer);
        return sent;
    }

    /**
     * The live challenge this client holds: its id and its binding (the
     * website's cookie, the app's install id) must both match, else there is
     * none, whoever asks. Dead ones (expired, tried too often) are none too.
     */
    private codeRow(via: CodeVia, challenge: string, bind: string, now: number): CodeRow | undefined {
        if (typeof challenge !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(challenge) || typeof bind !== 'string') {
            return undefined;
        }
        const row = this.db
            .prepare(
                'SELECT * FROM auth_social_pending_link WHERE challengeHash = ? AND via = ? AND codeHash IS NOT NULL',
            )
            .get(sha256(challenge), via) as CodeRow | undefined;
        if (!row || !sameHash(sha256(bind), row.bindHash)) {
            return undefined;
        }
        return Number(row.expiresAt) > now && Number(row.tries) < CODE_TRIES ? row : undefined;
    }

    /** What the code screen shows for a live challenge: the provider and the redacted address. */
    describeCode(via: CodeVia, challenge: string, bind: string): Omit<CodeSent, 'challenge'> | SocialRefusal {
        const row = this.codeRow(via, challenge, bind, Date.now());
        const provider = row && nativeProviderOf(row.providerId);
        const email = row && this.accountEmail(row.userId);
        if (!row || !provider || !email) {
            return socialRefusal('code_expired');
        }
        return { provider, email: redactedEmail(email), expiresAt: new Date(Number(row.expiresAt)).toISOString() };
    }

    private accountEmail(accountId: string) {
        const row = this.db.prepare('SELECT email FROM auth_user WHERE id = ?').get(accountId) as
            | { email: string }
            | undefined;
        return row?.email.toLowerCase();
    }

    /**
     * Checks a code, in one unit of work: the challenge live and this
     * client's, a wrong code counted (the fifth kills it), and a right one
     * makes the link with #97's second step's rechecks (the policy, the
     * account still eligible, the subject still free). Of two checks at
     * once, one finds the challenge: the first deletes it.
     */
    verifyCode(input: { via: CodeVia; challenge: string; code: string; bind: string }): CodeVerified | SocialRefusal {
        return atomically(this.db, (): CodeVerified | SocialRefusal => {
            const now = Date.now();
            const row = this.codeRow(input.via, input.challenge, input.bind, now);
            if (!row) {
                return socialRefusal('code_expired');
            }
            if (!this.codeChecks.take(row.userId, now)) {
                return socialRefusal('too_many');
            }
            const right =
                typeof input.code === 'string' &&
                /^\d{6}$/.test(input.code) &&
                sameHash(codeHash(input.challenge, input.code), row.codeHash);
            if (!right) {
                const tries = Number(row.tries) + 1;
                this.db.prepare('UPDATE auth_social_pending_link SET tries = ? WHERE id = ?').run(tries, row.id);
                this.deps.log(`Social sign-in: a wrong email code (${tries} of ${CODE_TRIES}).`);
                return tries >= CODE_TRIES ? socialRefusal('code_expired') : socialRefusal('code_invalid', WRONG_CODE);
            }
            if (!this.db.prepare('DELETE FROM auth_social_pending_link WHERE id = ?').run(row.id).changes) {
                return socialRefusal('code_expired');
            }
            const provider = nativeProviderOf(row.providerId)!;
            if (!sessionAllowed(provider, this.deps.saved())) {
                return socialRefusal('method_off');
            }
            const email = row.linkEmail?.toLowerCase();
            const still = email ? autoLinkAccount(this.db, row.providerId, email, row.accountId) : undefined;
            if (!still?.ok || still.accountId !== row.userId) {
                this.deps.log(
                    `Social sign-in: no automatic link (${still ? (still.ok ? 'account changed' : still.why) : 'no email'}).`,
                );
                return socialRefusal('not_linked');
            }
            this.insertLink(row.userId, row.providerId, row.accountId, row.linkEmail ?? undefined);
            this.deps.log(
                `Auth: account=${row.userId} linked ${provider} sign-in automatically (its email, by a code).`,
            );
            return {
                ok: true,
                accountId: row.userId,
                provider,
                sub: row.accountId,
                device: row.device ? (JSON.parse(row.device) as CodeRequest['device']) : null,
                next: row.next,
            };
        });
    }

    /**
     * A new code for a live challenge, by email again: at most `CODE_SENDS`
     * per challenge, `CODE_RESEND_MS` apart, and the account's hourly
     * limit. The old code stops working; the tries so far still count.
     */
    async resendCode(input: {
        via: CodeVia;
        challenge: string;
        bind: string;
        /** The client's address (`ip:…`): the new code counts against its budget. */
        address: string;
    }): Promise<Omit<CodeSent, 'challenge'> | SocialRefusal> {
        const now = Date.now();
        const prepared = atomically(this.db, () => {
            const row = this.codeRow(input.via, input.challenge, input.bind, now);
            const provider = row && nativeProviderOf(row.providerId);
            const to = row && this.accountEmail(row.userId);
            if (!row || !provider || !to) {
                return socialRefusal('code_expired');
            }
            if (Number(row.sends) >= CODE_SENDS || now - Number(row.sentAt ?? 0) < CODE_RESEND_MS) {
                return socialRefusal('too_many');
            }
            if (!this.codeEmailsByAddress.take(input.address, now)) {
                return tooManyCodes();
            }
            if (!this.codeSends.take(row.userId, now)) {
                return socialRefusal('too_many');
            }
            const secret = newCode();
            const expiresAt = now + PENDING_LINK_MS;
            this.db
                .prepare(
                    'UPDATE auth_social_pending_link SET codeHash = ?, sends = sends + 1, sentAt = ?, expiresAt = ? WHERE id = ?',
                )
                .run(codeHash(input.challenge, secret), now, expiresAt, row.id);
            return { ok: true as const, provider, to, secret, expiresAt };
        });
        if (!prepared.ok) {
            return prepared;
        }
        if (!(await this.sendCode(prepared.provider, prepared.to, prepared.secret))) {
            return socialRefusal('provider_unavailable');
        }
        return {
            provider: prepared.provider,
            email: redactedEmail(prepared.to),
            expiresAt: new Date(prepared.expiresAt).toISOString(),
        };
    }

    /** A new link row; its id. */
    private insertLink(accountId: string, providerId: string, sub: string, email: string | undefined) {
        const id = randomUUID();
        const now = new Date().toISOString();
        this.db
            .prepare(
                'INSERT INTO auth_account(id, accountId, providerId, userId, linkEmail, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?, ?)',
            )
            .run(id, sub, providerId, accountId, email ?? null, now, now);
        return { id, now };
    }

    /**
     * Links this Google or Apple account to the session's account. The
     * nonce must have been issued to this session for a link; it is used
     * up in the same unit of work as the link.
     */
    async link(
        body: unknown,
        session: { sessionId: string; accountId: string },
    ): Promise<{ ok: true; changed: boolean; link: SocialLink; sessionsEnded: number } | SocialRefusal> {
        const parsed = socialLinkBodySchema.safeParse(body);
        if (!parsed.success) {
            return socialRefusal(nonceOf(body) ? 'code_invalid' : 'nonce_invalid');
        }
        const { provider, idToken, nonce } = parsed.data;
        if (!sessionAllowed(provider, this.deps.saved())) {
            return socialRefusal('method_off');
        }
        const checked = await this.verified({ provider, idToken, nonce }, 'link', session.sessionId);
        if (!checked.ok) {
            return checked;
        }
        return this.linkChecked(provider, checked, session, () =>
            this.claim(nonce, provider, 'link', session.sessionId),
        );
    }

    /**
     * Makes the link the cloud vouched for, in one unit of work with the
     * nonce's `claim`: the app's link and the website's share it, and so
     * their rules.
     */
    linkChecked(
        provider: SocialProvider,
        checked: { sub: string; email?: string },
        session: { sessionId: string; accountId: string },
        claim: () => boolean,
    ): { ok: true; changed: boolean; link: SocialLink; sessionsEnded: number } | SocialRefusal {
        const providerId = NATIVE_PROVIDER_IDS[provider];
        return atomically(this.db, () => {
            // The verification awaited the cloud: what it vouched for links only
            // if the session that asked still stands, for this account, and the
            // account and the method still may sign in.
            const standing = this.sessionStanding(session);
            if (standing) {
                this.deps.log(`Social sign-in: link refused (${standing}).`);
                return socialRefusal(standing);
            }
            if (!sessionAllowed(provider, this.deps.saved())) {
                return socialRefusal('method_off');
            }
            if (!claim()) {
                return socialRefusal('nonce_invalid');
            }
            const existing = this.db
                .prepare('SELECT userId, createdAt, linkEmail FROM auth_account WHERE providerId = ? AND accountId = ?')
                .get(providerId, checked.sub) as
                | { userId: string; createdAt: unknown; linkEmail: string | null }
                | undefined;
            if (existing && existing.userId !== session.accountId) {
                return socialRefusal('already_linked_other');
            }
            if (existing) {
                return {
                    ok: true as const,
                    changed: false,
                    sessionsEnded: 0,
                    link: {
                        provider,
                        linkedAt: toIso(existing.createdAt),
                        ...(existing.linkEmail ? { email: existing.linkEmail } : {}),
                    },
                };
            }
            // One link per provider and account: a new one replaces the old,
            // and the sessions the old one made end with it.
            const replaced = this.db
                .prepare('DELETE FROM auth_account WHERE userId = ? AND providerId = ?')
                .run(session.accountId, providerId);
            const sessionsEnded = replaced.changes ? this.endSessions(session.accountId, provider) : 0;
            const { now } = this.insertLink(session.accountId, providerId, checked.sub, checked.email);
            return {
                ok: true as const,
                changed: true,
                sessionsEnded,
                link: { provider, linkedAt: now, ...(checked.email ? { email: checked.email } : {}) },
            };
        });
    }

    /**
     * Why the linking session no longer stands, if it doesn't: gone or
     * expired (signed out, revoked), another account's, or the account
     * deactivated. Read inside the link's unit of work.
     */
    private sessionStanding(session: { sessionId: string; accountId: string }): SocialRefusalCode | null {
        const row = this.db
            .prepare('SELECT userId, expiresAt FROM auth_session WHERE id = ?')
            .get(session.sessionId) as { userId: string; expiresAt: unknown } | undefined;
        if (!row || row.userId !== session.accountId || toMs(row.expiresAt) <= Date.now()) {
            return 'not_authorized';
        }
        const person = this.db.prepare('SELECT banned FROM auth_user WHERE id = ?').get(session.accountId) as
            | { banned: unknown }
            | undefined;
        return !person || person.banned ? 'deactivated' : null;
    }

    /** Ends the account's sessions this provider made (an unlink, a replaced link); how many. */
    private endSessions(accountId: string, provider: SocialProvider): number {
        return Number(
            this.db.prepare('DELETE FROM auth_session WHERE userId = ? AND signInMethod = ?').run(accountId, provider)
                .changes,
        );
    }

    /** The account's links, for the person. */
    links(accountId: string): SocialLink[] {
        const rows = this.db
            .prepare(
                `SELECT providerId, createdAt, linkEmail FROM auth_account WHERE userId = ? AND providerId IN ('google-native', 'apple-native') ORDER BY providerId`,
            )
            .all(accountId) as { providerId: string; createdAt: unknown; linkEmail: string | null }[];
        return rows.flatMap((row) => {
            const provider = nativeProviderOf(row.providerId);
            return provider
                ? [{ provider, linkedAt: toIso(row.createdAt), ...(row.linkEmail ? { email: row.linkEmail } : {}) }]
                : [];
        });
    }

    /**
     * Unlinks the provider from the account, unless that leaves it no way
     * to sign in (`otherWayIn`, read in the same unit of work), and ends the
     * sessions it made, as turning the method off does.
     */
    async unlink(
        accountId: string,
        provider: SocialProvider,
        otherWayIn: () => boolean,
    ): Promise<{ ok: true; sessionsEnded: number } | SocialRefusal> {
        const providerId = NATIVE_PROVIDER_IDS[provider];
        return atomically(this.db, () => {
            const row = this.db
                .prepare('SELECT id FROM auth_account WHERE userId = ? AND providerId = ?')
                .get(accountId, providerId) as { id: string } | undefined;
            if (!row) {
                return socialRefusal('not_linked');
            }
            if (!otherWayIn()) {
                return socialRefusal('last_method');
            }
            this.db.prepare('DELETE FROM auth_account WHERE id = ?').run(row.id);
            // A lost or taken Google or Apple account stops working here at once.
            return { ok: true as const, sessionsEnded: this.endSessions(accountId, provider) };
        });
    }
}

/** What `deviceSignIn` hands the social redeem: its own device session maker. */
export type SignInDevice = (
    ctx: { context: Pick<AuthContext, 'internalAdapter'> },
    grant: {
        userId: string;
        sessionId: string | null;
        signInMethod: SignInMethodId;
        label: string;
        installId: string;
        platform: DevicePlatform | null;
        variant: AppVariant | null;
    },
    now: number,
    commit?: () => unknown,
) => Promise<{ deviceId: string; session: unknown; user: unknown }>;
