import { randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

import { transaction } from '@socio/data/open';
import { personSeedOf } from '@socio/data/person-seed';
import { withErrorParams } from '@socio/foundation/http/error-body';
import type { ErrorParams } from '@socio/shared/api-error';

import { sandboxProxyCredential } from './egress.js';
import {
    ClaudeAccountRows,
    ClaudeSignInRows,
    type ClaudeAccountRecord,
    type ClaudeSignInRecord,
} from './infra/rows.js';
import { DEFAULT_CLAUDE_ACCOUNT, profileKeyOf } from './subscription.js';
import type { SandboxSupervisor, SignInView } from './supervisor.js';

/**
 * A person's Claude accounts for subscription sessions (dark;
 * docs/CODING-CLAUDE-ACCOUNTS.md): each one its own profile volume on the
 * supervisor, signed in from the web through a sign-in sandbox there.
 *
 * Socio keeps each account's label and the last status Claude Code
 * reported for it (signed in or not, the email and plan), the last
 * rate-limit reading a prompt's output carried, and the last session it
 * served. It never holds the sign-in: the tokens stay in the volume, the
 * one-time code passes straight to the supervisor, and the sign-in URL is
 * read from the supervisor on each poll, never stored.
 */

/** At most this many accounts per person. */
export const MAX_CLAUDE_ACCOUNTS = 10;
/** A sign-in's limit, as the supervisor's (SIGN_IN_MS). */
export const SIGN_IN_MINUTES = 10;
/** The label of the account made for a person who had none. */
export const DEFAULT_LABEL = 'Claude';

const ACCOUNT_ID = /^[a-z0-9_-]{1,40}$/;
const ATTEMPT_ID = /^si_[a-f0-9]{24}$/;
/** As the supervisor takes it (`<code>#<state>`). */
const CODE = /^[A-Za-z0-9._~#-]{8,1024}$/;

/** A refused account request: an HTTP status and a `coding.<reason>` code. */
export class ClaudeAccountError extends Error {
    constructor(
        readonly status: 400 | 404 | 409 | 503,
        message: string,
        readonly code: string,
        params?: ErrorParams,
    ) {
        super(message);
        withErrorParams(this, params);
    }
}

const notFound = () => new ClaudeAccountError(404, 'No such Claude account.', 'coding.claude_account_not_found');
const supervisorDown = () =>
    new ClaudeAccountError(
        503,
        'The coding sandboxes’ supervisor can’t be reached; try again later.',
        'coding.claude_account_supervisor_unavailable',
    );

/** The last rate-limit state Claude Code reported for an account. */
export interface ClaudeAccountUsage {
    observedAt: string;
    status: string;
    rateLimitType?: string;
    utilization?: number;
    resetsAt?: string;
    overageStatus?: string;
}

/** An account as the routes answer it. */
export interface ClaudeAccountView {
    id: string;
    label: string;
    createdAt: string;
    status: ClaudeAccountRecord['status'];
    email?: string;
    plan?: string;
    checkedAt?: string;
    usage: ClaudeAccountUsage | null;
    lastSession: { sessionId: string; conversationId: string; at: string } | null;
}

export interface SignInAttemptView {
    attemptId: string;
    state: ClaudeSignInRecord['state'];
    url?: string;
    error?: { error: string; code: string };
    account?: ClaudeAccountView;
    expiresAt: string;
}

const iso = (ms: number) => new Date(ms).toISOString();

const WORD = /^[A-Za-z0-9_-]{1,60}$/;

/**
 * The last `rate_limit_event` in Claude Code's stream-json output, kept
 * to the fields a scheduler reads (`rate_limit_info`: Anthropic's
 * `anthropic-ratelimit-unified-*` headers as Claude Code reports them), or
 * undefined when the output has none.
 */
export function rateLimitOf(stdout: string): Omit<ClaudeAccountUsage, 'observedAt'> | undefined {
    let found: Omit<ClaudeAccountUsage, 'observedAt'> | undefined;
    for (const line of stdout.split('\n')) {
        if (!line.includes('"rate_limit_event"')) {
            continue;
        }
        let event: { type?: unknown; rate_limit_info?: Record<string, unknown> };
        try {
            event = JSON.parse(line) as typeof event;
        } catch {
            continue;
        }
        const info = event?.type === 'rate_limit_event' ? event.rate_limit_info : undefined;
        if (!info || typeof info !== 'object' || typeof info.status !== 'string' || !WORD.test(info.status)) {
            continue;
        }
        const resets = typeof info.resetsAt === 'number' && Number.isFinite(info.resetsAt) ? info.resetsAt : undefined;
        found = {
            status: info.status,
            ...(typeof info.rateLimitType === 'string' && WORD.test(info.rateLimitType)
                ? { rateLimitType: info.rateLimitType }
                : {}),
            ...(typeof info.utilization === 'number' && Number.isFinite(info.utilization)
                ? { utilization: Math.round(info.utilization * 10_000) / 10_000 }
                : {}),
            // Claude Code reports epoch seconds.
            ...(resets !== undefined && resets > 0 && resets < 1e11 ? { resetsAt: iso(resets * 1000) } : {}),
            ...(typeof info.overageStatus === 'string' && WORD.test(info.overageStatus)
                ? { overageStatus: info.overageStatus }
                : {}),
        };
    }
    return found;
}

/** What the accounts need of the supervisor (`SandboxSupervisor`). */
export type ClaudeAccountSupervisor = Pick<
    SandboxSupervisor,
    'signInCreate' | 'signInStart' | 'signInGet' | 'signInCode' | 'signInRemove' | 'profileStatus' | 'removeProfile'
>;

export interface ClaudeAccountsOptions {
    db: DatabaseSync;
    /** `SESSION_SECRET`, read on each use. */
    secret: () => string | undefined;
    /** `CODING_EGRESS_SECRET`, for a sign-in sandbox's proxy credential. */
    egressSecret: () => string | undefined;
    /** The supervisor, or undefined when it isn't set up. */
    supervisor: () => ClaudeAccountSupervisor | undefined;
    /** Whether a live session runs on that account. */
    inUse: (personId: string, accountId: string) => boolean;
    now?: () => number;
    log?: (line: string) => void;
}

/** What a sign-in's ending reason reads as: its code and English. */
const SIGN_IN_ERRORS: Record<string, { code: string; error: string }> = {
    'code-rejected': {
        code: 'coding.claude_sign_in_code_rejected',
        error: 'Claude didn’t accept that code. Start the sign-in again and paste the newest code.',
    },
    canceled: { code: 'coding.claude_sign_in_canceled', error: 'The sign-in was canceled.' },
    unavailable: {
        code: 'coding.claude_sign_in_unavailable',
        error: 'The sign-in couldn’t start here; try again later.',
    },
    failed: { code: 'coding.claude_sign_in_failed', error: 'The sign-in didn’t finish. Start it again.' },
};
const signInError = (reason: string | undefined) =>
    SIGN_IN_ERRORS[reason ?? 'failed'] ?? (SIGN_IN_ERRORS.failed as { code: string; error: string });
const reasonOfCode = (code: string | null) =>
    Object.entries(SIGN_IN_ERRORS).find(([, entry]) => entry.code === code)?.[0];

export class ClaudeAccounts {
    readonly rows: ClaudeAccountRows;
    readonly signIns: ClaudeSignInRows;
    private now: () => number;
    constructor(private options: ClaudeAccountsOptions) {
        this.rows = new ClaudeAccountRows(options.db);
        this.signIns = new ClaudeSignInRows(options.db);
        this.now = options.now ?? Date.now;
    }

    private get db() {
        return this.options.db;
    }

    /** One account's profile key (64 hex); the `default` account's is the person's key from before accounts. */
    profileKey(personId: string, accountId: string) {
        const secret = this.options.secret();
        if (!secret) {
            throw new ClaudeAccountError(
                503,
                'Coding sessions need SESSION_SECRET on this server.',
                'coding.claude_account_supervisor_unavailable',
            );
        }
        return profileKeyOf(secret, personSeedOf(this.db, personId), accountId);
    }

    view(record: ClaudeAccountRecord): ClaudeAccountView {
        let usage: ClaudeAccountUsage | null = null;
        if (record.usage && record.usageAt) {
            try {
                usage = {
                    observedAt: iso(record.usageAt),
                    ...(JSON.parse(record.usage) as object),
                } as ClaudeAccountUsage;
            } catch {
                usage = null;
            }
        }
        return {
            id: record.id,
            label: record.label,
            createdAt: iso(record.createdAt),
            status: record.status,
            ...(record.email ? { email: record.email } : {}),
            ...(record.plan ? { plan: record.plan } : {}),
            ...(record.checkedAt ? { checkedAt: iso(record.checkedAt) } : {}),
            usage,
            lastSession:
                record.lastSessionId && record.lastUsedAt
                    ? {
                          sessionId: record.lastSessionId,
                          conversationId: record.lastConversationId ?? '',
                          at: iso(record.lastUsedAt),
                      }
                    : null,
        };
    }

    list(personId: string): ClaudeAccountView[] {
        return this.rows.ofPerson(personId).map((record) => this.view(record));
    }

    private own(personId: string, id: string) {
        const record = ACCOUNT_ID.test(id) ? this.rows.get(personId, id) : undefined;
        if (!record) {
            throw notFound();
        }
        return record;
    }

    get(personId: string, id: string): ClaudeAccountView {
        return this.view(this.own(personId, id));
    }

    private label(input: unknown) {
        const raw = typeof input === 'object' && input !== null ? (input as { label?: unknown }).label : undefined;
        const label = typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim() : '';
        // oxlint-disable-next-line no-control-regex -- refusing control characters is the point
        if (!label || label.length > 60 || /[\u0000-\u001f\u007f]/.test(label)) {
            throw new ClaudeAccountError(
                400,
                'Give the account a name of 1 to 60 characters.',
                'coding.claude_account_label_invalid',
                { max: 60 },
            );
        }
        return label;
    }

    /** A new account, signed out until it signs in; a person's first is `default`. */
    async create(personId: string, input: unknown): Promise<ClaudeAccountView> {
        const label = this.label(input);
        const id = await transaction(this.db, 'create Claude account', () => {
            const existing = this.rows.ofPerson(personId);
            if (existing.length >= MAX_CLAUDE_ACCOUNTS) {
                throw new ClaudeAccountError(
                    409,
                    `A person can link at most ${MAX_CLAUDE_ACCOUNTS} Claude accounts.`,
                    'coding.claude_account_limit',
                    { max: MAX_CLAUDE_ACCOUNTS },
                );
            }
            const id = existing.some((record) => record.id === DEFAULT_CLAUDE_ACCOUNT)
                ? `ca_${randomBytes(8).toString('hex')}`
                : DEFAULT_CLAUDE_ACCOUNT;
            // The `default` account may hold a sign-in from before accounts:
            // its status is unknown until checked.
            this.rows.insert({
                personId,
                id,
                label,
                createdAt: this.now(),
                status: id === DEFAULT_CLAUDE_ACCOUNT ? 'unknown' : 'signed-out',
            });
            return id;
        });
        return this.get(personId, id);
    }

    async rename(personId: string, id: string, input: unknown): Promise<ClaudeAccountView> {
        this.own(personId, id);
        const label = this.label(input);
        await transaction(this.db, 'rename Claude account', () => this.rows.rename(personId, id, label));
        return this.get(personId, id);
    }

    /**
     * Each account's sign-in work, one after another: a replaced or
     * canceled attempt's background create finishes (and removes what it
     * made) before the next one creates, and a removal waits for both.
     */
    private chains = new Map<string, Promise<void>>();

    private serially(personId: string, id: string, job: () => Promise<void>): Promise<void> {
        const key = `${personId}\u0000${id}`;
        const run = (this.chains.get(key) ?? Promise.resolve()).then(job, job);
        const settled = run.catch(() => undefined);
        this.chains.set(key, settled);
        void settled.then(() => {
            if (this.chains.get(key) === settled) {
                this.chains.delete(key);
            }
        });
        return run;
    }

    /** Accounts being removed (`personId\0id`): nothing new starts on them meanwhile. */
    private removing = new Set<string>();

    /** Whether the account is being removed now. */
    deleting(personId: string, id: string) {
        return this.removing.has(`${personId}\u0000${id}`);
    }

    refuseIfDeleting(personId: string, id: string) {
        if (this.deleting(personId, id)) {
            throw new ClaudeAccountError(
                409,
                'This Claude account is being removed.',
                'coding.claude_account_deleting',
            );
        }
    }

    /** Whether an attempt has ended (canceled, replaced, expired) since it was read. */
    private ended(attemptId: string) {
        return !this.db.isOpen || this.signIns.get(attemptId)?.endedAt !== null;
    }

    private supervisor() {
        const supervisor = this.options.supervisor();
        if (!supervisor) {
            throw supervisorDown();
        }
        return supervisor;
    }

    /**
     * Removes an account and its two volumes. Refused while a live session
     * runs on it; a sign-in in progress is canceled first.
     */
    async remove(personId: string, id: string) {
        this.own(personId, id);
        this.refuseIfDeleting(personId, id);
        if (this.options.inUse(personId, id)) {
            throw new ClaudeAccountError(
                409,
                'A coding session runs on this account; stop it first.',
                'coding.claude_account_in_use',
            );
        }
        const supervisor = this.supervisor();
        // From here until its row is gone, the account is exclusively this
        // removal's: new sign-ins, checks and session starts on it are
        // refused (`coding.claude_account_deleting`). Marked in the same
        // synchronous step as the in-use check, so a session row created
        // before it counts as in use and one after it is refused.
        const key = `${personId}\u0000${id}`;
        this.removing.add(key);
        try {
            for (const attempt of this.signIns.open(personId, id)) {
                await this.endAttempt(attempt, 'failed', SIGN_IN_ERRORS.canceled!.code);
            }
            // A sign-in's background work still in flight finishes, and
            // removes what it made; the removal then runs in that same order.
            await this.serially(personId, id, async () => {
                try {
                    await supervisor.removeProfile(this.profileKey(personId, id));
                } catch (error) {
                    if ((error as { status?: number }).status === 409) {
                        throw new ClaudeAccountError(
                            409,
                            'A coding session or sign-in still uses this account; stop it first.',
                            'coding.claude_account_in_use',
                        );
                    }
                    throw supervisorDown();
                }
                await transaction(this.db, 'remove Claude account', () => this.rows.remove(personId, id));
            });
        } finally {
            this.removing.delete(key);
        }
        return { removed: true as const };
    }

    /** Reruns `claude auth status` on the account's volume and keeps what it says. */
    async check(personId: string, id: string): Promise<ClaudeAccountView> {
        this.own(personId, id);
        this.refuseIfDeleting(personId, id);
        const supervisor = this.supervisor();
        let status: { loggedIn: boolean; email?: string; plan?: string };
        try {
            status = await supervisor.profileStatus(this.profileKey(personId, id));
        } catch {
            throw supervisorDown();
        }
        await this.keepStatus(personId, id, status);
        return this.get(personId, id);
    }

    private keepStatus(personId: string, id: string, status: { loggedIn: boolean; email?: string; plan?: string }) {
        return transaction(this.db, 'Claude account status', () =>
            this.rows.setStatus(
                personId,
                id,
                status.loggedIn ? 'signed-in' : 'signed-out',
                status.loggedIn ? (status.email ?? null) : null,
                status.loggedIn ? (status.plan ?? null) : null,
                this.now(),
            ),
        );
    }

    // ---------------------------------------------------------------------
    // Sign-in

    private async endAttempt(
        attempt: ClaudeSignInRecord,
        state: ClaudeSignInRecord['state'],
        errorCode: string | null,
    ) {
        await transaction(this.db, 'end Claude sign-in', () =>
            this.signIns.set(attempt.id, state, errorCode, this.now()),
        );
        // The sandbox goes whatever the outcome; a supervisor that can't be
        // reached sweeps it itself.
        await this.options
            .supervisor()
            ?.signInRemove(attempt.id)
            .catch(() => undefined);
    }

    /**
     * Starts a sign-in for one account: any earlier attempt for it is
     * canceled, and the sandbox starts in the background (the attempt reads
     * `starting` until the supervisor reports its URL).
     */
    async startSignIn(personId: string, id: string): Promise<{ attemptId: string; done: Promise<void> }> {
        this.own(personId, id);
        const supervisor = this.supervisor();
        const egressSecret = this.options.egressSecret();
        if (!egressSecret) {
            throw supervisorDown();
        }
        const profileKey = this.profileKey(personId, id);
        this.refuseIfDeleting(personId, id);
        const now = this.now();
        const attempt: ClaudeSignInRecord = {
            id: `si_${randomBytes(12).toString('hex')}`,
            personId,
            accountId: id,
            state: 'starting',
            errorCode: null,
            createdAt: now,
            expiresAt: now + SIGN_IN_MINUTES * 60_000,
            endedAt: null,
        };
        // The earlier attempts end and this one starts in one transaction:
        // two starts at once leave exactly one open.
        const replaced = await transaction(this.db, 'start Claude sign-in', () => {
            this.refuseIfDeleting(personId, id);
            if (!this.rows.get(personId, id)) {
                throw notFound();
            }
            const open = this.signIns.open(personId, id);
            for (const earlier of open) {
                this.signIns.set(earlier.id, 'failed', SIGN_IN_ERRORS.canceled!.code, now);
            }
            this.signIns.prune(now - 24 * 3600_000);
            this.signIns.insert(attempt);
            return open;
        });
        for (const earlier of replaced) {
            await supervisor.signInRemove(earlier.id).catch(() => undefined);
        }
        const done = this.serially(personId, id, async () => {
            // Canceled or replaced before its turn: nothing to make.
            if (this.ended(attempt.id)) {
                return;
            }
            try {
                const created = await supervisor.signInCreate({ signInId: attempt.id, profileKey });
                if (this.ended(attempt.id)) {
                    // Canceled while it was made: its DELETE found nothing.
                    await supervisor.signInRemove(attempt.id).catch(() => undefined);
                    return;
                }
                // Anthropic's hosts only: no registries, an empty tunnel list
                // (the proxy always allows Anthropic's own hosts), and no
                // Git token in the sandbox at all.
                const credential = sandboxProxyCredential(egressSecret, {
                    sessionId: attempt.id,
                    subnet: created.subnet,
                    allow: [],
                    expiresAt: attempt.expiresAt + 60_000,
                    tunnels: [],
                });
                await supervisor.signInStart(attempt.id, credential);
                if (this.ended(attempt.id)) {
                    await supervisor.signInRemove(attempt.id).catch(() => undefined);
                }
            } catch {
                this.options.log?.('Coding: a Claude sign-in sandbox did not start.');
                if (this.db.isOpen) {
                    await this.endAttempt(attempt, 'failed', SIGN_IN_ERRORS.unavailable!.code);
                }
            }
        });
        return { attemptId: attempt.id, done };
    }

    private attempt(personId: string, id: string, attemptId: string) {
        this.own(personId, id);
        const attempt = ATTEMPT_ID.test(attemptId) ? this.signIns.get(attemptId) : undefined;
        if (!attempt || attempt.personId !== personId || attempt.accountId !== id) {
            throw new ClaudeAccountError(404, 'No such sign-in.', 'coding.claude_sign_in_not_found');
        }
        return attempt;
    }

    private attemptView(attempt: ClaudeSignInRecord, live?: SignInView): SignInAttemptView {
        const reason = reasonOfCode(attempt.errorCode);
        const error = attempt.state === 'failed' ? signInError(reason) : undefined;
        return {
            attemptId: attempt.id,
            state: attempt.state,
            ...(live?.url && (attempt.state === 'awaiting-code' || attempt.state === 'verifying')
                ? { url: live.url }
                : {}),
            ...(error ? { error } : {}),
            ...(attempt.state === 'signed-in' ? { account: this.get(attempt.personId, attempt.accountId) } : {}),
            expiresAt: iso(attempt.expiresAt),
        };
    }

    /** An attempt's state, brought up to date from the supervisor. */
    async signInView(personId: string, id: string, attemptId: string): Promise<SignInAttemptView> {
        let attempt = this.attempt(personId, id, attemptId);
        if (attempt.endedAt !== null) {
            return this.attemptView(attempt);
        }
        if (this.now() > attempt.expiresAt + 30_000) {
            await this.endAttempt(attempt, 'expired', null);
            return this.attemptView(this.attempt(personId, id, attemptId));
        }
        let live: SignInView | undefined;
        try {
            live = await this.supervisor().signInGet(attempt.id);
        } catch {
            // Unreachable for now: the attempt keeps its last state.
            return this.attemptView(attempt);
        }
        if (!live) {
            // Not there yet (still starting), or its supervisor restarted.
            if (attempt.state !== 'starting' || this.now() - attempt.createdAt > 120_000) {
                await this.endAttempt(attempt, 'failed', SIGN_IN_ERRORS.failed!.code);
            }
            return this.attemptView(this.attempt(personId, id, attemptId));
        }
        if (live.state === 'signed-in') {
            await this.keepStatus(personId, id, { loggedIn: true, ...live.account });
            await this.endAttempt(attempt, 'signed-in', null);
        } else if (live.state === 'failed') {
            await this.endAttempt(attempt, 'failed', signInError(live.error?.reason).code);
        } else if (live.state === 'expired') {
            await this.endAttempt(attempt, 'expired', null);
        } else if (live.state !== attempt.state) {
            const state = live.state;
            await transaction(this.db, 'Claude sign-in state', () => this.signIns.set(attempt.id, state, null, null));
        }
        attempt = this.attempt(personId, id, attemptId);
        return this.attemptView(attempt, live);
    }

    /** The person's one-time code, passed to the supervisor once; never kept. */
    async submitCode(personId: string, id: string, attemptId: string, input: unknown) {
        const attempt = this.attempt(personId, id, attemptId);
        const raw = typeof input === 'object' && input !== null ? (input as { code?: unknown }).code : undefined;
        const code = typeof raw === 'string' ? raw.trim() : '';
        if (!CODE.test(code)) {
            throw new ClaudeAccountError(
                400,
                'Paste the code exactly as Claude shows it.',
                'coding.claude_sign_in_code_invalid',
            );
        }
        if (attempt.endedAt !== null || attempt.state !== 'awaiting-code') {
            throw new ClaudeAccountError(
                409,
                'This sign-in isn’t waiting for a code.',
                'coding.claude_sign_in_not_awaiting_code',
            );
        }
        try {
            await this.supervisor().signInCode(attempt.id, code);
        } catch (error) {
            const status = (error as { status?: number }).status;
            if (status === 409 || status === 404) {
                throw new ClaudeAccountError(
                    409,
                    'This sign-in isn’t waiting for a code.',
                    'coding.claude_sign_in_not_awaiting_code',
                );
            }
            if (status === 400) {
                throw new ClaudeAccountError(
                    400,
                    'Paste the code exactly as Claude shows it.',
                    'coding.claude_sign_in_code_invalid',
                );
            }
            throw supervisorDown();
        }
        await transaction(this.db, 'Claude sign-in code', () => this.signIns.set(attempt.id, 'verifying', null, null));
        return { state: 'verifying' as const };
    }

    async cancelSignIn(personId: string, id: string, attemptId: string) {
        const attempt = this.attempt(personId, id, attemptId);
        if (attempt.endedAt === null) {
            await this.endAttempt(attempt, 'failed', SIGN_IN_ERRORS.canceled!.code);
        }
        return { canceled: true as const };
    }

    // ---------------------------------------------------------------------
    // Sessions

    /**
     * The account a new subscription session runs on. Named: it must be
     * the person's and not signed out. Left out: the one that last served
     * this conversation, if it isn't signed out; else the signed-in one used
     * least recently; else one never checked. A person with no accounts gets
     * their `default` one, which holds any sign-in from before accounts.
     * Throws a `ClaudeAccountError` with words for the socio.
     */
    async choose(personId: string, conversationId: string, requested?: string): Promise<string> {
        if (requested !== undefined) {
            const record = ACCOUNT_ID.test(requested) ? this.rows.get(personId, requested) : undefined;
            if (!record) {
                throw new ClaudeAccountError(
                    404,
                    `No Claude account "${requested.slice(0, 40)}" for this person.`,
                    'coding.claude_account_not_found',
                );
            }
            this.usable(record);
            this.refuseIfDeleting(personId, record.id);
            return record.id;
        }
        let accounts = this.rows.ofPerson(personId);
        if (!accounts.length) {
            await transaction(this.db, 'default Claude account', () => {
                if (!this.rows.ofPerson(personId).length) {
                    this.rows.insert({
                        personId,
                        id: DEFAULT_CLAUDE_ACCOUNT,
                        label: DEFAULT_LABEL,
                        createdAt: this.now(),
                        status: 'unknown',
                    });
                }
            });
            accounts = this.rows.ofPerson(personId);
        }
        const usable = accounts.filter(
            (record) => record.status !== 'signed-out' && !this.deleting(personId, record.id),
        );
        const warm = usable
            .filter((record) => record.lastConversationId === conversationId)
            .sort((left, right) => (right.lastUsedAt ?? 0) - (left.lastUsedAt ?? 0))[0];
        if (warm) {
            return warm.id;
        }
        const coldest = (status: ClaudeAccountRecord['status']) =>
            usable
                .filter((record) => record.status === status)
                .sort((left, right) => (left.lastUsedAt ?? 0) - (right.lastUsedAt ?? 0))[0];
        const chosen = coldest('signed-in') ?? coldest('unknown');
        if (!chosen) {
            throw new ClaudeAccountError(
                409,
                'None of this person’s Claude accounts is signed in: they sign one in first.',
                'coding.claude_account_signed_out',
            );
        }
        return chosen.id;
    }

    /** Throws unless the account may run a session (it isn't known to be signed out). */
    usable(record: ClaudeAccountRecord | undefined): asserts record is ClaudeAccountRecord {
        if (!record) {
            throw notFound();
        }
        if (record.status === 'signed-out') {
            throw new ClaudeAccountError(
                409,
                `The Claude account "${record.label}" isn’t signed in: the person signs it in first.`,
                'coding.claude_account_signed_out',
            );
        }
    }

    /** Records that an account serves a session now (cache affinity, least-recently-used). */
    recordUse(personId: string, accountId: string, sessionId: string, conversationId: string) {
        return transaction(this.db, 'Claude account used', () =>
            this.rows.setUsed(personId, accountId, sessionId, conversationId, this.now()),
        );
    }

    /** Keeps the last rate-limit reading in a prompt's output, if it has one. */
    async recordUsage(personId: string, accountId: string, stdout: string) {
        const usage = rateLimitOf(stdout);
        if (!usage) {
            return;
        }
        await transaction(this.db, 'Claude account usage', () =>
            this.rows.setUsage(personId, accountId, JSON.stringify(usage), this.now()),
        );
    }
}
