/**
 * What other features may know of service accounts (CB-57): the accounts
 * nobody signs in as and their API keys. Its tag, as a slice of the
 * methods callers use, the error its routes answer with, and the key
 * prefix other folders recognize. It imports only `effect` and
 * `@socio/*`, and holds no logic.
 *
 * `layer.ts` implements `Accounts`.
 *
 * Not here, on purpose:
 * - The `ServiceAccounts` class and its constructor: construction only
 *   (`layer.ts`, `composition/service-accounts.ts`, and `auth/cli.ts`, an
 *   entry file).
 * - `scopeAllows` and `requestIp`: only the HTTP edge
 *   (`composition/http/service-accounts.ts`, entry code) calls them, so
 *   no package and no tag method.
 * - The admin routes' methods (`list`, `get`, `create`, `update`,
 *   `disable`, `createKey`, `revokeKey`, `ids`): nothing outside this
 *   folder calls them.
 * - The repositories (`domain/repositories.ts`): only this folder's infra
 *   and its tests use them.
 * - A `ServiceAccountsConfig` tag: service accounts read no
 *   `PlatformConfig` field.
 * - A `ServiceAccountsViews` tag: `live/` has no view of service accounts.
 */
import { Context, Data } from 'effect';

import type { ServiceKeyScope } from '@socio/foundation/http/app-env';
import type { PersonKey } from '@socio/shared/people';
import type { KeyMadeBy } from '@socio/shared/service-accounts';
import type { User } from '@socio/shared/types';

/** What every service key starts with (`cbk_` and 32 random bytes). */
export const SERVICE_KEY_PREFIX = 'cbk_';

/**
 * A refused admin change of an account or key, with its HTTP status and
 * error code (`service-accounts.<reason>`, docs/I18N.md "Error codes"). Only
 * this folder's routes catch it, answering its message and code with its
 * status.
 */
export class ServiceAccountError extends Data.TaggedError('ServiceAccountError')<{
    readonly message: string;
    readonly status: 400 | 404 | 409;
    readonly code: `service-accounts.${string}`;
}> {}

/** A service plugin's own actor's user id: stable for the plugin id, never a random service account's (`svc_<uuid>`). */
export const pluginActorId = (pluginId: string) => `svc_plugin_${pluginId}`;

/** A service plugin's own actor (`hostAccess`): its user, and since when it can't act (the plugin was uninstalled). */
export interface PluginActor {
    user: User;
    disabledAt: number | null;
}

/** The account and key behind a live bearer token. */
export interface ResolvedServiceKey {
    user: User;
    key: ServiceKeyScope;
}

/**
 * Service accounts as other features use them: who is one (rooms' and
 * the MCP server's people lists leave them out), a deactivation revoking
 * the keys a person made (auth), and the HTTP edge resolving and counting
 * a key. `service-accounts.ts`'s `ServiceAccounts` implements it.
 */
export interface ServiceAccountsShape {
    isService(userId: string): boolean;
    /**
     * Revokes every live key this person made (they saw its secret once);
     * returns what was revoked.
     */
    revokeKeysMadeBy(createdBy: string, now?: number): { name: string; account: string }[];
    /** What `revokeKeysMadeBy` would revoke now, changing nothing (CB-360). */
    keysMadeBy(createdBy: string, now?: number): KeyMadeBy[];
    /** Every key this person made, revoked and expired ones too, newest first (CB-360's person page). */
    keysCreatedBy(createdBy: string): PersonKey[];
    /**
     * The account and key behind a bearer token: live (not revoked,
     * expired or disabled) or undefined. Records the use, at most once a
     * minute.
     */
    resolve(token: string, ip?: string, now?: number): ResolvedServiceKey | undefined;
    /** Counts one request of a key; false once over its per-minute limit. */
    take(keyId: string, now?: number): boolean;
    /** A service plugin's own actor (`hostAccess`), when it has one. */
    pluginActor(pluginId: string): PluginActor | undefined;
    /** Makes the plugin's actor, or restores it under the manifest's name now. */
    ensurePluginActor(pluginId: string, name: string, createdBy: string): PluginActor;
    /** Marks the plugin's actor unable to act; it stays the author of what it did. */
    retirePluginActor(pluginId: string, now?: number): void;
}

export class Accounts extends Context.Service<Accounts, ServiceAccountsShape>()('socio/service-accounts/Accounts') {}
