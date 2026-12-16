import { createHmac, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

import { transaction } from '@socio/data/open';
import { withErrorParams } from '@socio/foundation/http/error-body';
import type { ErrorParams } from '@socio/shared/api-error';

import { isTunnelPattern } from '../../coding-egress/tunnels.js';
import type { ActorAuditShape } from '../actors/contract.js';

import { MAX_PROXY_USER, sandboxProxyCredential } from './egress.js';
import { SubscriptionNetworkRows } from './infra/rows.js';

/**
 * Socio's side of subscription sandboxes (dark): a coding session that runs
 * Claude Code on its person's own Claude subscription instead of through
 * the model gateway (`deployment/coding/README.md`, "Subscription
 * sandboxes").
 *
 * Socio never collects, stores, reads or forwards a subscription token. It
 * names the person's profile volume by an opaque key, signs the network
 * the sandbox may reach into its proxy credential, and runs only
 * `claude-code`. The sign-in lives in the profile volume, which nothing of
 * Socio's reads. The session's `cbgw_` carries the Git gateway only, never
 * the model gateway. Off unless `CODING_CLAUDE_SUBSCRIPTION=on` here and
 * the supervisor and proxy have their own settings on as well.
 */

/** The model picker key of a subscription session: `subscription:claude[:<alias>]`. */
export const SUBSCRIPTION_KEY = 'subscription:claude';

/** The Claude Code model aliases a subscription session may name (`claude --model`). */
export const SUBSCRIPTION_MODELS = ['default', 'opus', 'sonnet', 'haiku'] as const;

/** The id of a person's first Claude account, whose key is the one releases before accounts gave them. */
export const DEFAULT_CLAUDE_ACCOUNT = 'default';

/**
 * One of a person's Claude accounts' profile key: 64 hex characters, an
 * HMAC of the person's seed (never their id, name or email) and the
 * account's id under the server's session secret. The same for that
 * account on every session of this server, so every sandbox on it mounts
 * the one profile volume; the supervisor adds its namespace to the
 * volume's name, so two deployments never share one. The `default`
 * account's key is exactly the per-person key earlier releases derived, so
 * a volume made before accounts keeps working as that account.
 */
export const profileKeyOf = (secret: string, personSeed: string, accountId: string) =>
    createHmac('sha256', secret)
        .update(
            accountId === DEFAULT_CLAUDE_ACCOUNT
                ? `coding-claude-profile\u0000${personSeed}`
                : `coding-claude-profile\u0000${personSeed}\u0000${accountId}`,
        )
        .digest('hex');

/** The alias a `subscription:claude[:<alias>]` key names, or undefined for any other key. */
export function subscriptionModel(key: string | undefined): string | undefined {
    const trimmed = key?.trim().toLowerCase();
    if (!trimmed || (trimmed !== SUBSCRIPTION_KEY && !trimmed.startsWith(`${SUBSCRIPTION_KEY}:`))) {
        return undefined;
    }
    const alias = trimmed.slice(SUBSCRIPTION_KEY.length + 1) || 'default';
    return (SUBSCRIPTION_MODELS as readonly string[]).includes(alias) ? alias : '';
}

/**
 * What a subscription session shows for its tokens and budget: the model
 * gateway's ledger never sees its traffic, so neither is measured nor
 * enforced (usage from Claude Code's export comes later).
 */
export const TOKENS_NOT_TRACKED = 'not tracked: runs on the person’s own Claude plan';

/** At most this many patterns in one person's network setting. */
export const MAX_TUNNELS = 50;

/**
 * A network setting as kept and signed: `*`, `*.example.com` or
 * `example.com` patterns, lowercase, one space apart, without repeats. An
 * empty string is the closed default (Anthropic's own hosts only, which
 * the proxy always allows). Throws on a pattern the proxy wouldn't take,
 * rather than dropping it unseen.
 */
export function normalTunnels(raw: string): string {
    const patterns = [
        ...new Set(
            raw
                .split(/[\s,]+/)
                .map((item) => item.trim().toLowerCase())
                .filter(Boolean),
        ),
    ];
    if (patterns.length > MAX_TUNNELS) {
        throw new SubscriptionNetworkError(`List at most ${MAX_TUNNELS} hosts.`, 'coding.network_over_limit', {
            max: MAX_TUNNELS,
        });
    }
    const wrong = patterns.find((pattern) => !isTunnelPattern(pattern));
    if (wrong) {
        throw new SubscriptionNetworkError(
            `Not a host name, *.domain or *: ${wrong.slice(0, 80)}.`,
            'coding.network_pattern_invalid',
            { pattern: wrong.slice(0, 80) },
        );
    }
    // `*` covers every other pattern.
    return patterns.includes('*') ? '*' : patterns.join(' ');
}

/**
 * Whether a credential carrying these tunnels, with the registries'
 * `allow` entries and the longest session id, subnet and end a session can
 * have, still fits the supervisor's and the proxy's limit. The key doesn't
 * change the length, so any key does.
 */
export function tunnelsFit(tunnels: string[], allow: string[]) {
    const { user } = sandboxProxyCredential('size-check', {
        sessionId: randomUUID(),
        subnet: '255.255.255.255/32',
        allow,
        expiresAt: 9_999_999_999_999,
        tunnels,
    });
    return user.length <= MAX_PROXY_USER;
}

/** A refused change to a person's network setting (`coding.<reason>`). */
export class SubscriptionNetworkError extends Error {
    constructor(
        message: string,
        readonly code: string,
        params?: ErrorParams,
    ) {
        super(message);
        withErrorParams(this, params);
    }
}

/** A person's network setting as the admin route answers it. */
export interface SubscriptionNetworkView {
    personId: string;
    /** The patterns, closed (`[]`) by default; Anthropic's hosts are always reachable. */
    tunnels: string[];
    saved: boolean;
}

/**
 * Each person's network for their subscription sandboxes, set by an admin
 * (`PUT /api/gateway/subscription-network/:personId`): closed by default.
 * Read when a session starts and signed into its proxy credential, so a
 * change holds from the person's next session. Every change is a `setting`
 * row in `actor_audit`, in the same transaction.
 */
export class SubscriptionNetwork {
    private rows: SubscriptionNetworkRows;
    constructor(
        private db: DatabaseSync,
        private options: {
            audit: ActorAuditShape;
            /** The registries' `allow` entries a new sandbox's credential carries. */
            allow: () => string[];
            now?: () => number;
        },
    ) {
        this.rows = new SubscriptionNetworkRows(db);
    }

    view(personId: string): SubscriptionNetworkView {
        const saved = this.rows.get(personId);
        let tunnels: string[] = [];
        if (saved !== undefined) {
            try {
                tunnels = normalTunnels(saved).split(' ').filter(Boolean);
            } catch {
                // A row no release can read keeps the network closed.
            }
        }
        return { personId, tunnels, saved: saved !== undefined };
    }

    /** The `tunnels` a new sandbox's credential carries for this person. */
    tunnelsFor(personId: string): string[] {
        return this.view(personId).tunnels;
    }

    /** Saves an admin's change: `{ tunnels: "<patterns>" }`, or `null` to close it again. */
    async save(personId: string, input: unknown, by: string): Promise<SubscriptionNetworkView> {
        if (typeof input !== 'object' || input === null || Array.isArray(input)) {
            throw new SubscriptionNetworkError('Send the setting as JSON.', 'coding.settings_not_json');
        }
        const body = input as Record<string, unknown>;
        const unknown = Object.keys(body).find((key) => key !== 'tunnels');
        if (unknown) {
            throw new SubscriptionNetworkError(`Unknown setting: ${unknown.slice(0, 60)}.`, 'coding.setting_unknown', {
                setting: unknown.slice(0, 60),
            });
        }
        let value: string | null;
        if (body.tunnels === null) {
            value = null;
        } else if (typeof body.tunnels === 'string' && body.tunnels.length <= 8000) {
            value = normalTunnels(body.tunnels);
            // Every pattern goes into the sandbox's proxy credential, which has
            // a size limit: a list that can't fit would stop every session.
            if (!tunnelsFit(value.split(' ').filter(Boolean), this.options.allow())) {
                throw new SubscriptionNetworkError(
                    'These hosts don’t fit in a sandbox’s credential: list fewer, or use *.domain patterns.',
                    'coding.network_too_long',
                );
            }
        } else {
            throw new SubscriptionNetworkError(
                'Give the hosts as names, *.domain or *, one space apart.',
                'coding.network_invalid',
            );
        }
        const now = (this.options.now ?? Date.now)();
        await transaction(this.db, 'save coding subscription network', () => {
            const before = this.view(personId);
            this.rows.set(personId, value, by, now);
            const after = this.view(personId);
            if (before.tunnels.join(' ') !== after.tunnels.join(' ') || before.saved !== after.saved) {
                this.options.audit.recordIn({
                    at: now,
                    correlationId: `setting-${now}`,
                    phase: 'setting',
                    actorBy: by,
                    personId,
                    action: 'sandbox.subscriptionNetwork',
                    resourceKind: 'coding',
                    resourceId: 'subscriptionNetwork',
                    detail: JSON.stringify({
                        old: before.saved ? before.tunnels.join(' ') : null,
                        new: after.saved ? after.tunnels.join(' ') : null,
                    }),
                });
            }
        });
        return this.view(personId);
    }
}
