import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

import type { AuthContext } from 'better-auth';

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

import type { SocialVerifier } from './contract.js';
import type { Mailer } from './mailer.js';
import { autoLinkAccount, autoLinkNotice, vouchedEmail, type StatedEmail } from './social-auto-link.js';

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
}
export const socialRefusal = (code: SocialRefusalCode): SocialRefusal => ({
    ok: false,
    status: STATUS[code],
    body: { error: WORDS[code], code },
});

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

    constructor(
        private readonly deps: {
            db: () => DatabaseSync;
            saved: () => SavedAccessPolicy;
            verifier: () => SocialVerifier | undefined;
            log: (line: string) => void;
            /** The account mailer: without one, no link is made automatically (its notice couldn't go). */
            mailer?: () => Mailer | undefined;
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
    async redeem(body: unknown): Promise<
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
        | SocialRefusal
    > {
        const parsed = socialRedeemBodySchema.safeParse(body);
        if (!parsed.success) {
            return socialRefusal(nonceOf(body) ? 'code_invalid' : 'nonce_invalid');
        }
        const { provider, idToken, nonce, installId, platform, label, variant } = parsed.data;
        if (!sessionAllowed(provider, this.deps.saved())) {
            return socialRefusal('method_off');
        }
        const checked = await this.verified({ provider, idToken, nonce }, 'signin', null);
        if (!checked.ok) {
            return checked;
        }
        // Used up whatever follows: a refusal below leaves it used.
        const found = await this.signInChecked(provider, checked, () => this.claim(nonce, provider, 'signin', null));
        if (!found.ok) {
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
    ): Promise<{ ok: true; accountId: string; autoLinked: boolean } | SocialRefusal> {
        const providerId = NATIVE_PROVIDER_IDS[provider];
        const mailer = this.deps.mailer?.();
        type Found =
            | { ok: true; accountId: string; autoLinked: false }
            | { ok: true; accountId: string; autoLinked: true; pendingId: string; to: string }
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
            const email = vouchedEmail(provider, checked);
            if (!email) {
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
            const account = autoLinkAccount(this.db, providerId, email, checked.sub);
            if (!account.ok) {
                this.deps.log(`Social sign-in: no automatic link (${account.why}).`);
                return socialRefusal('not_linked');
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
        if (!found.ok || !found.autoLinked) {
            return found;
        }
        const { accountId, pendingId, to } = found;
        const notice = autoLinkNotice(provider, this.deps.origin!);
        let timer: ReturnType<typeof setTimeout> | undefined;
        const sent = await Promise.race([
            mailer!.send({ to, ...notice }).then(
                () => true,
                () => false,
            ),
            new Promise<false>((resolve) => {
                timer = setTimeout(() => resolve(false), this.noticeMs);
            }),
        ]);
        clearTimeout(timer);
        const made = atomically(this.db, (): SocialRefusal | null => {
            const pending = this.db
                .prepare('DELETE FROM auth_social_pending_link WHERE id = ? RETURNING expiresAt, linkEmail')
                .get(pendingId) as { expiresAt: number; linkEmail: string | null } | undefined;
            if (!sent) {
                this.deps.log(`Social sign-in: no automatic ${provider} link (its notice could not be sent).`);
                return socialRefusal('not_linked');
            }
            if (!pending || Number(pending.expiresAt) <= Date.now()) {
                this.deps.log(`Social sign-in: no automatic ${provider} link (it expired while its notice went out).`);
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
        });
        if (made) {
            return made;
        }
        this.deps.log(`Auth: account=${accountId} linked ${provider} sign-in automatically (its verified email).`);
        return { ok: true, accountId, autoLinked: true };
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
