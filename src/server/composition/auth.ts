/**
 * Auth's construction: its config from the startup configuration, and its
 * layers (`auth/layer.ts`) over the setup the boot step built.
 *
 * Auth is not a step of the app's graph (`composition/index.ts`): the
 * provider is built and started before the stores open (`index.ts`:
 * `authFromEnv`, `startAuth`, `syncAccounts`), and `createApp` and the
 * pages take the setup itself. Until the root provides these layers, the
 * routes and boot steps (`composition/http/auth.ts`,
 * `composition/lifecycle/auth.ts`) call the same builders on that setup.
 */
import { dirname, join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';

import { Effect, Layer } from 'effect';

import { CimdFetcher } from '../agents/cimd.js';
import type { CimdOptions } from '../agents/contract.js';
import { AgentGrants } from '../agents/grants.js';
import { agentOAuthOptions } from '../agents/oauth.js';
import type { AgentAuthorization } from '../auth/better-auth.js';
import { authSetupFromEnv, type AuthOptions } from '../auth/config.js';
import { AuthConfig, type AuthConfigShape, type AuthSetup } from '../auth/contract.js';
import { AuthServicesLive, CodeAccessLive } from '../auth/layer.js';
import { cachedCatalogEntries } from '../plugins/catalog-fetch.js';
import { catalogHostRefusal, catalogsFromEnv, catalogSourcesFromEnv, pluginOAuthScopes } from '../plugins/catalog.js';
import { storedAdminCatalogEntries } from '../plugins/catalogs.js';
import { releaseData } from '../updates/releases.js';

import { LegacyConfig } from './base.js';
import type { PlatformConfig } from './config.js';
import { serverText } from './i18n.js';

/**
 * Connected agents' side of Better Auth (CB-90), from agents/: the OAuth
 * provider's options over one client metadata fetcher (`cimd` replaces its
 * DNS and https in tests), and the grants in the auth database.
 */
export function agentAuthorization(cimd?: CimdOptions): AgentAuthorization {
    const fetcher = new CimdFetcher(cimd);
    return {
        oauthOptions: ({ origin, pluginScopes }) => agentOAuthOptions({ origin, fetcher, pluginScopes }),
        grants: (db) => new AgentGrants(db),
    };
}

/**
 * Auth from the environment (`authSetupFromEnv`), with what Better Auth
 * takes of other features: connected agents (`agentAuthorization`) and the
 * per-plugin scopes of the catalog the environment sets (CB-254). The
 * server's entry and the auth CLI call it before the stores open.
 */
export function authFromEnv(
    env: Record<string, string | undefined>,
    host: string,
    options: AuthOptions & {
        /** Replaces DNS and https for client metadata documents (tests). */
        cimd?: CimdOptions;
    } = {},
): ReturnType<typeof authSetupFromEnv> {
    const { cimd, ...rest } = options;
    return authSetupFromEnv(env, host, {
        ...rest,
        agents: agentAuthorization(cimd),
        // A pinned URL catalog's scopes come from its last good copy, and so
        // do the admin catalogs' the policy offers (socio-7).
        pluginScopes: (vars) => {
            const database = vars.DATABASE_PATH ?? 'data/company-brain.sqlite';
            const cacheDir = join(dirname(database), 'plugin-catalogs');
            const socioVersion = releaseData().version;
            return pluginOAuthScopes(catalogsFromEnv(vars), {
                socioVersion,
                url: (ref) => cachedCatalogEntries(cacheDir, ref.url, socioVersion),
                after: storedAdminCatalogEntries(database, {
                    sources: catalogSourcesFromEnv(vars),
                    hostRefusal: catalogHostRefusal(vars),
                    cacheDir,
                    socioVersion,
                }),
            });
        },
        // Account email before the workspace is open (`mountSignIn` adds the
        // people's saved languages): the request's language, else en-US.
        text: serverText(() => null),
    });
}

/**
 * What auth reads of the startup configuration (the `PlatformConfig` the
 * boot step built, not the environment again; the entry parses these settings
 * with composition's environment readers):
 * `codeUsers` (`CODE_USERS`, deprecated by CB-376: it only seeds the "Code" group).
 */
export function authConfigOf(config: Pick<PlatformConfig, 'codeUsers'>): AuthConfigShape {
    return { codeCeiling: config.codeUsers ?? [] };
}

/**
 * Auth's layers: `AuthConfig` over the supplied config (`LegacyConfig`),
 * and `Auth`, `RequestUsers`, `AccessPolicyReader` and `AuthViews` over the
 * boot step's setup and the workspace's connection (`RequestUsers` needs
 * the `People` slice).
 */
export const authLayers = {
    config: Layer.effect(
        AuthConfig,
        Effect.gen(function* () {
            return AuthConfig.of(authConfigOf(yield* LegacyConfig));
        }),
    ),
    services: (setup: AuthSetup, db: DatabaseSync) => AuthServicesLive(setup, db),
    /** Who may run code (CB-376): before the graph, for the gateways' step. */
    codeAccess: (setup: AuthSetup) => CodeAccessLive(setup),
};
