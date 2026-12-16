import { randomBytes } from 'node:crypto';

import { withErrorParams } from '@socio/foundation/http/error-body';
import type { ErrorParams } from '@socio/shared/api-error';

import type { AccountUsage, ByoConnectionView } from '../inference/contract.js';

import { ClaudeAccountError, type ClaudeAccounts, type ClaudeAccountView } from './claude-accounts.js';
import type { SessionRows } from './infra/rows.js';
import type { CodingParts } from './parts.js';

/**
 * A person's coding accounts, of every provider, behind one API
 * (`/api/coding/accounts`, memos/CODEX-ACCOUNTS-DESIGN.md rev. 2):
 *
 * - **Claude** accounts are the profile volumes of `ClaudeAccounts`
 *   (subscription sessions), listed unchanged with `provider: 'claude'`;
 *   their ids are bare (`default`, `ca_…`), as `/claude-accounts` has them.
 * - **Codex** accounts are the person's ChatGPT connections (`byo-chatgpt`),
 *   held by Socio's server; their ids are `codex:<connectionId>`. The
 *   token never leaves the server, and no email or account id is shown:
 *   the person's label stands for the account.
 *
 * Each provider shows only while its switch is on: Claude while
 * `CODING_CLAUDE_SUBSCRIPTION` is, Codex while Settings → Coding → Personal
 * plans is on and Settings → Platform allows the ChatGPT kind.
 */

export const CODEX_KIND = 'byo-chatgpt';
export const CODEX_PREFIX = 'codex:';
/** An account id as `coding_start` and the routes take it. */
export const ACCOUNT_REF = /^(codex:[A-Za-z0-9_-]{1,64}|[a-z0-9_-]{1,40})$/;

export type AccountProvider = 'claude' | 'codex';

/** A Codex account as the routes answer it: never an email, account id or token. */
export interface CodexAccountView {
    id: string;
    provider: 'codex';
    label: string;
    createdAt: string;
    status: 'signed-in' | 'signed-out' | 'needs-sign-in';
    plan?: string;
    usage: AccountUsage | null;
    lastSession: { sessionId: string; conversationId: string; at: string } | null;
}

export type CodingAccountView = (ClaudeAccountView & { provider: 'claude' }) | CodexAccountView;

/** A Codex sign-in in progress (the device code): its code and page, never a token. */
export interface CodexSignInView {
    attemptId: string;
    provider: 'codex';
    state: 'awaiting-code' | 'signed-in' | 'failed' | 'expired';
    userCode?: string;
    url?: string;
    error?: { error: string; code: string };
    account?: CodexAccountView;
    expiresAt: string;
}

/** A refused account request: an HTTP status and a code. */
export class CodingAccountError extends Error {
    constructor(
        readonly status: 400 | 404 | 409 | 429 | 502 | 503,
        message: string,
        readonly code: string,
        params?: ErrorParams,
    ) {
        super(message);
        withErrorParams(this, params);
    }
}

const notFound = () => new CodingAccountError(404, 'No such coding account.', 'coding.account_not_found');
const iso = (ms: number) => new Date(ms).toISOString();
/** Codex device codes last 15 minutes, as the CLI's do. */
const CODEX_SIGN_IN_MS = 15 * 60_000;
const CODEX_ATTEMPT = /^cs_[a-f0-9]{24}$/;
const DEFAULT_CODEX_LABEL = 'ChatGPT';

/** Whether an id names a Codex account, and which connection. */
export function codexConnectionOf(id: string): string | undefined {
    return id.startsWith(CODEX_PREFIX) && ACCOUNT_REF.test(id) ? id.slice(CODEX_PREFIX.length) : undefined;
}

export interface CodingAccountsOptions {
    claude: ClaudeAccounts;
    inference: CodingParts['inference'];
    sessions: Pick<SessionRows, 'planUses' | 'planInUse'>;
    /** `CODING_CLAUDE_SUBSCRIPTION`. */
    claudeOn: () => boolean;
    /** Settings → Coding → Personal plans. */
    personalPlansOn: () => boolean;
    now?: () => number;
}

/** An inference refusal (a `ByoError`) as an account refusal, keeping its code and words. */
function fromInference(error: unknown): never {
    const status = (error as { status?: unknown }).status;
    const code = (error as { code?: unknown }).code;
    if (error instanceof Error && typeof status === 'number' && typeof code === 'string') {
        const known = [400, 404, 409, 429, 502].includes(status) ? (status as 400 | 404 | 409 | 429 | 502) : 502;
        if (code === 'inference.connection_not_found') {
            throw notFound();
        }
        throw new CodingAccountError(known, error.message, code, (error as { params?: ErrorParams }).params);
    }
    throw error;
}

/** The connection a person's first Codex account uses. */
const DEFAULT_CODEX = 'default';

export class CodingAccounts {
    private now: () => number;
    /** Codex sign-ins in progress, by attempt (the device code is held by the ChatGPT kind). */
    private attempts = new Map<string, { personId: string; connectionId: string; expiresAt: number }>();

    constructor(private options: CodingAccountsOptions) {
        this.now = options.now ?? (() => Date.now());
    }

    // -----------------------------------------------------------------
    // Switches

    /** Why Codex accounts aren't available here, as a refusal; undefined when they are. */
    async codexOff(): Promise<CodingAccountError | undefined> {
        if (!this.options.personalPlansOn()) {
            return new CodingAccountError(
                404,
                'Codex accounts need Settings → Coding → Personal plans turned on.',
                'coding.personal_plans_off',
            );
        }
        if (!(await this.options.inference.byoKindAllowed(CODEX_KIND))) {
            return new CodingAccountError(
                404,
                'Codex accounts need Settings → Platform to allow ChatGPT plans.',
                'inference.kind_not_allowed',
            );
        }
        return undefined;
    }

    private claudeOff() {
        return this.options.claudeOn()
            ? undefined
            : new CodingAccountError(
                  404,
                  'Coding on a person’s own Claude subscription isn’t turned on here.',
                  'coding.subscription_off',
              );
    }

    /** Neither provider is on: the routes answer this 404, naming the switches. */
    async allOff(): Promise<CodingAccountError | undefined> {
        if (this.options.claudeOn()) {
            return undefined;
        }
        const codex = await this.codexOff();
        return codex
            ? new CodingAccountError(
                  404,
                  'Coding accounts need Claude subscription coding, or Personal plans with ChatGPT plans allowed.',
                  codex.code,
              )
            : undefined;
    }

    private async needCodex() {
        const off = await this.codexOff();
        if (off) {
            throw off;
        }
    }

    private needClaude() {
        const off = this.claudeOff();
        if (off) {
            throw off;
        }
    }

    /** Runs a Claude account call, its refusals as account refusals with their codes. */
    private async claude<T>(call: () => T | Promise<T>): Promise<T> {
        this.needClaude();
        try {
            return await call();
        } catch (error) {
            if (error instanceof ClaudeAccountError) {
                throw new CodingAccountError(
                    error.status,
                    error.message,
                    error.code,
                    (error as { params?: ErrorParams }).params,
                );
            }
            throw error;
        }
    }

    // -----------------------------------------------------------------
    // Views

    private codexView(
        view: ByoConnectionView,
        uses: Map<string, { sessionId: string; conversationId: string; at: number }>,
    ): CodexAccountView {
        const use = uses.get(view.connectionId);
        return {
            id: `${CODEX_PREFIX}${view.connectionId}`,
            provider: 'codex',
            label: view.label ?? DEFAULT_CODEX_LABEL,
            createdAt: iso(view.createdAt),
            status:
                view.status.state === 'connected'
                    ? 'signed-in'
                    : view.status.state === 'expired' || view.status.state === 'error'
                      ? 'needs-sign-in'
                      : 'signed-out',
            ...(view.plan ? { plan: view.plan } : {}),
            usage: view.usage ?? null,
            lastSession: use ? { sessionId: use.sessionId, conversationId: use.conversationId, at: iso(use.at) } : null,
        };
    }

    private uses(personId: string) {
        return new Map(
            this.options.sessions.planUses(personId, CODEX_KIND).map((use) => [use.connectionId, use] as const),
        );
    }

    private async codexList(personId: string) {
        const uses = this.uses(personId);
        return (await this.options.inference.connections(personId, CODEX_KIND)).map((view) =>
            this.codexView(view, uses),
        );
    }

    private async codexOne(personId: string, connectionId: string) {
        const found = (await this.codexList(personId)).find((view) => view.id === `${CODEX_PREFIX}${connectionId}`);
        if (!found) {
            throw notFound();
        }
        return found;
    }

    /** Every account of the person's, Claude first, each provider while it is on. */
    async list(personId: string): Promise<CodingAccountView[]> {
        const accounts: CodingAccountView[] = [];
        if (this.options.claudeOn()) {
            accounts.push(
                ...this.options.claude.list(personId).map((view) => ({ ...view, provider: 'claude' as const })),
            );
        }
        if (!(await this.codexOff())) {
            accounts.push(...(await this.codexList(personId)));
        }
        return accounts;
    }

    async get(personId: string, id: string): Promise<CodingAccountView> {
        const connection = codexConnectionOf(id);
        if (connection !== undefined) {
            await this.needCodex();
            return this.codexOne(personId, connection);
        }
        return this.claude(() => ({ ...this.options.claude.get(personId, id), provider: 'claude' as const }));
    }

    // -----------------------------------------------------------------
    // Changes

    /** `{ provider, label }`: a new account, signed out until it signs in. */
    async create(personId: string, input: unknown): Promise<CodingAccountView> {
        const provider =
            typeof input === 'object' && input !== null ? (input as { provider?: unknown }).provider : undefined;
        if (provider === 'claude') {
            return this.claude(async () => ({
                ...(await this.options.claude.create(personId, input)),
                provider: 'claude' as const,
            }));
        }
        if (provider !== 'codex') {
            throw new CodingAccountError(
                400,
                'Say which provider: claude or codex.',
                'coding.account_provider_invalid',
            );
        }
        await this.needCodex();
        const label = (input as { label?: unknown }).label;
        const added = await this.options.inference
            .addConnection(personId, CODEX_KIND, typeof label === 'string' ? label : '')
            .catch(fromInference);
        return this.codexOne(personId, added.connectionId);
    }

    /** `{ label }`. */
    async rename(personId: string, id: string, input: unknown): Promise<CodingAccountView> {
        const connection = codexConnectionOf(id);
        if (connection === undefined) {
            return this.claude(async () => ({
                ...(await this.options.claude.rename(personId, id, input)),
                provider: 'claude' as const,
            }));
        }
        await this.needCodex();
        const label = typeof input === 'object' && input !== null ? (input as { label?: unknown }).label : undefined;
        const renamed = await this.options.inference
            .renameConnection(personId, CODEX_KIND, connection, typeof label === 'string' ? label : '')
            .catch(fromInference);
        if (!renamed) {
            throw notFound();
        }
        return this.codexOne(personId, connection);
    }

    /**
     * Signs the account out and deletes it. A Codex account: its refresh
     * token revoked first, refused while a session not ended runs on it.
     */
    async remove(personId: string, id: string) {
        const connection = codexConnectionOf(id);
        if (connection === undefined) {
            return this.claude(() => this.options.claude.remove(personId, id));
        }
        await this.needCodex();
        await this.codexOne(personId, connection);
        // The removal is claimed across runtimes before the in-use check: a
        // session start that made its row first is counted here, and one
        // that comes after sees the claim and is refused. A sign-in begun
        // before the claim never saves after it (and revokes what it got).
        await this.options.inference
            .disconnect(personId, CODEX_KIND, connection, {
                check: () => {
                    if (this.options.sessions.planInUse(personId, CODEX_KIND, connection)) {
                        throw new CodingAccountError(
                            409,
                            'A coding session runs on this account: end it first.',
                            'coding.account_in_use',
                        );
                    }
                    this.dropAttempts(personId, connection);
                },
            })
            .catch(fromInference);
        return { deleted: true as const };
    }

    /** The account's status as Socio knows it (Claude: checked in its volume). */
    async check(personId: string, id: string): Promise<CodingAccountView> {
        const connection = codexConnectionOf(id);
        if (connection === undefined) {
            return this.claude(async () => ({
                ...(await this.options.claude.check(personId, id)),
                provider: 'claude' as const,
            }));
        }
        await this.needCodex();
        return this.codexOne(personId, connection);
    }

    /**
     * The account's rate limits. Codex: read live from ChatGPT, at most once
     * a minute per account (within it, the last reading). Claude: the last
     * reading its sessions reported; Claude Code has no live read.
     */
    async usage(personId: string, id: string): Promise<{ usage: AccountUsage | ClaudeAccountView['usage'] }> {
        const connection = codexConnectionOf(id);
        if (connection === undefined) {
            return this.claude(() => ({ usage: this.options.claude.get(personId, id).usage }));
        }
        await this.needCodex();
        await this.codexOne(personId, connection);
        const usage = await this.options.inference
            .connectionUsage(personId, CODEX_KIND, connection)
            .catch(fromInference);
        return { usage: usage ?? null };
    }

    // -----------------------------------------------------------------
    // Sign-in

    /**
     * Starts a sign-in. Claude: in a sign-in sandbox (poll for its link).
     * Codex: ChatGPT's device code, answered at once with the code and page.
     */
    async startSignIn(personId: string, id: string): Promise<{ attemptId: string } | CodexSignInView> {
        const connection = codexConnectionOf(id);
        if (connection === undefined) {
            return this.claude(async () => {
                const { attemptId } = await this.options.claude.startSignIn(personId, id);
                return { attemptId };
            });
        }
        await this.needCodex();
        await this.codexOne(personId, connection);
        this.dropAttempts(personId, connection);
        // A fresh code each time: a sign-in still in progress is given up.
        await this.options.inference.connect(personId, CODEX_KIND, { cancel: true }, connection).catch(fromInference);
        const step = await this.options.inference.connect(personId, CODEX_KIND, {}, connection).catch(fromInference);
        if (step.state !== 'pending') {
            throw new CodingAccountError(
                502,
                'ChatGPT didn’t start a sign-in; try again.',
                'coding.account_sign_in_failed',
            );
        }
        const attemptId = `cs_${randomBytes(12).toString('hex')}`;
        const expiresAt = this.now() + CODEX_SIGN_IN_MS;
        this.sweepAttempts();
        this.attempts.set(attemptId, { personId, connectionId: connection, expiresAt });
        return {
            attemptId,
            provider: 'codex',
            state: 'awaiting-code',
            ...(step.userCode ? { userCode: step.userCode } : {}),
            ...(step.verificationUrl ? { url: step.verificationUrl } : {}),
            expiresAt: iso(expiresAt),
        };
    }

    private codexAttempt(personId: string, connectionId: string, attemptId: string) {
        const attempt = CODEX_ATTEMPT.test(attemptId) ? this.attempts.get(attemptId) : undefined;
        if (!attempt || attempt.personId !== personId || attempt.connectionId !== connectionId) {
            throw new CodingAccountError(404, 'No such sign-in.', 'coding.account_sign_in_not_found');
        }
        return attempt;
    }

    /** A sign-in's state; a Codex one polls ChatGPT once (the person enters the code there). */
    async signInView(personId: string, id: string, attemptId: string) {
        const connection = codexConnectionOf(id);
        if (connection === undefined) {
            return this.claude(async () => ({
                ...(await this.options.claude.signInView(personId, id, attemptId)),
                provider: 'claude' as const,
            }));
        }
        await this.needCodex();
        const attempt = this.codexAttempt(personId, connection, attemptId);
        const base = { attemptId, provider: 'codex' as const, expiresAt: iso(attempt.expiresAt) };
        if (this.now() > attempt.expiresAt) {
            this.attempts.delete(attemptId);
            await this.options.inference.connect(personId, CODEX_KIND, { cancel: true }, connection).catch(() => {});
            return { ...base, state: 'expired' } satisfies CodexSignInView;
        }
        const step = await this.options.inference.connect(personId, CODEX_KIND, {}, connection).catch(fromInference);
        if (step.state === 'connected') {
            this.attempts.delete(attemptId);
            return {
                ...base,
                state: 'signed-in',
                account: await this.codexOne(personId, connection),
            } satisfies CodexSignInView;
        }
        if (step.state === 'pending') {
            return {
                ...base,
                state: 'awaiting-code',
                ...(step.userCode ? { userCode: step.userCode } : {}),
                ...(step.verificationUrl ? { url: step.verificationUrl } : {}),
            } satisfies CodexSignInView;
        }
        // The code expired or ChatGPT refused: the kind's fixed words, never ChatGPT's.
        this.attempts.delete(attemptId);
        return {
            ...base,
            state: 'failed',
            error: {
                error:
                    step.state === 'error' && step.message ? step.message : 'The sign-in didn’t finish; start again.',
                code: 'coding.account_sign_in_failed',
            },
        } satisfies CodexSignInView;
    }

    /** Claude's one-time code; a Codex sign-in takes its code at ChatGPT, never here. */
    async submitCode(personId: string, id: string, attemptId: string, input: unknown) {
        if (codexConnectionOf(id) !== undefined) {
            throw new CodingAccountError(
                409,
                'A Codex sign-in takes its code on ChatGPT’s page, not here.',
                'coding.account_sign_in_no_code',
            );
        }
        return this.claude(() => this.options.claude.submitCode(personId, id, attemptId, input));
    }

    async cancelSignIn(personId: string, id: string, attemptId: string) {
        const connection = codexConnectionOf(id);
        if (connection === undefined) {
            return this.claude(() => this.options.claude.cancelSignIn(personId, id, attemptId));
        }
        await this.needCodex();
        this.codexAttempt(personId, connection, attemptId);
        this.attempts.delete(attemptId);
        await this.options.inference.connect(personId, CODEX_KIND, { cancel: true }, connection).catch(fromInference);
        return { canceled: true as const };
    }

    private dropAttempts(personId: string, connectionId: string) {
        for (const [key, attempt] of this.attempts) {
            if (attempt.personId === personId && attempt.connectionId === connectionId) {
                this.attempts.delete(key);
            }
        }
    }

    private sweepAttempts() {
        const now = this.now();
        for (const [key, attempt] of this.attempts) {
            if (attempt.expiresAt < now - 60_000) {
                this.attempts.delete(key);
            }
        }
    }

    // -----------------------------------------------------------------
    // Sessions

    /**
     * The Codex connection a new session runs on. Named: it must be the
     * person's and signed in. Left out: the signed-in one that last served
     * this conversation, else the signed-in one used least recently, else
     * `default` (whose plan check then says what is missing).
     */
    async chooseCodex(personId: string, conversationId: string, requested?: string): Promise<string> {
        if (requested === undefined && (await this.codexOff())) {
            return DEFAULT_CODEX;
        }
        const accounts = await this.codexList(personId);
        if (requested !== undefined) {
            const found = accounts.find((view) => view.id === `${CODEX_PREFIX}${requested}`);
            if (!found) {
                throw new CodingAccountError(
                    404,
                    `No Codex account "${requested.slice(0, 64)}" for this person.`,
                    'coding.account_not_found',
                );
            }
            if (found.status !== 'signed-in') {
                throw new CodingAccountError(
                    409,
                    `The Codex account "${found.label}" isn’t signed in: the person signs it in first.`,
                    'coding.account_signed_out',
                );
            }
            return requested;
        }
        const usable = accounts.filter((view) => view.status === 'signed-in');
        const warm = usable
            .filter((view) => view.lastSession?.conversationId === conversationId)
            .sort((left, right) => (right.lastSession!.at < left.lastSession!.at ? -1 : 1))[0];
        const chosen =
            warm ??
            usable.sort((left, right) => (left.lastSession?.at ?? '').localeCompare(right.lastSession?.at ?? ''))[0];
        return chosen ? chosen.id.slice(CODEX_PREFIX.length) : DEFAULT_CODEX;
    }
}
