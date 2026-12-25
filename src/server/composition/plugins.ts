/**
 * Workspace plugins' construction: `plugins/layer.ts` builds the service and
 * offers it as `Plugins` and `PluginCatalog`; this file builds `PluginsConfig`
 * from the supplied startup configuration (the `PlatformConfig` the boot step
 * built, not the environment again; moving env parsing here is a later change),
 * provides the service's `PluginsHost` (the apps runtime's client, operations'
 * and profiles' time zones, the workspace's counters), fills the late-bound port
 * and adds the tag the other steps read it from.
 */
import { dirname, join } from 'node:path';

import { Context, Effect, Layer } from 'effect';

import { appsSettingsFromEnv } from '@socio/foundation/apps/settings';
import { resolveAppOrigins } from '@socio/foundation/http/app-origin';
import { operationsSettingsView } from '@socio/foundation/operations/settings-view';
import { appPolicyInForce } from '@socio/shared/device-sign-in';
import { parseRegistryCredential, PLUGIN_REGISTRY_SECRET } from '@socio/shared/plugins/registry-auth';

import { AppsRuntimeClient, appsRuntimeFromEnv } from '../apps/runtime-client.js';
import { Notifier } from '../notifications/contract.js';
import { catalogHostRefusal, catalogsFromEnv, catalogSourcesFromEnv } from '../plugins/catalog.js';
import { CATALOG_SECRET_READER } from '../plugins/catalogs.js';
import { PluginsConfig, PluginsInApps, type PluginsConfigShape, type PluginsInAppsShape } from '../plugins/contract.js';
import { pluginRegistryAuthFromEnv, pluginServiceTokenFromEnv } from '../plugins/identity.js';
import { makePlugins, pluginsContext, PluginsHost, type PluginsHostShape } from '../plugins/layer.js';
import type { PluginService } from '../plugins/service.js';
import { PluginServiceTag } from '../plugins/tags.js';
import { WorkspaceSettings } from '../settings/contract.js';
import { releaseData } from '../updates/releases.js';
import { Secrets, type WorkspaceSecretsShape } from '../workspace-secrets/contract.js';

import { LegacyApps } from './apps.js';
import { LegacyConfig, LegacyStore, LegacyWorkspace } from './base.js';
import type { PlatformConfig } from './config.js';
import type { CoreStore } from './core-store.js';
import { LegacyData } from './dataspace.js';
import { bindPluginDatasets } from './plugin-datasets.js';
import { Ports } from './ports.js';
import { LegacyServiceAccounts } from './service-accounts.js';
import type { AppWorkspace } from './workspace-parts.js';

/**
 * The app's origin, mini apps' settings, workspace plugins' and the apps
 * runtime's, from the environment: what the server reads at boot
 * (`index.ts`) and the plugins command (socio-185) reads the same way, so
 * both build the same plugin service. Throws on an invalid apps runtime
 * setting, as the boot does.
 */
export function pluginsPlatformFromEnv(
    env: Record<string, string | undefined>,
    database: string,
    warn: (line: string) => void,
): Pick<PlatformConfig, 'appOrigin' | 'apps' | 'appsRuntime'> & { plugins: NonNullable<PlatformConfig['plugins']> } {
    const appOrigin = resolveAppOrigins(env.APP_ORIGIN, env.NODE_ENV)?.[0];
    return {
        appOrigin,
        // Mini apps: `<APPS_LABEL_PREFIX><app>--<dot>.<APPS_HOST>`,
        // apps.<APP_ORIGIN host> by default.
        apps: appsSettingsFromEnv(env, appOrigin),
        // Workspace plugins (docs/PLUGINS.md). Empty unless PLUGIN_CATALOGS is set.
        // They run as services of the same apps runtime as promoted mini apps.
        plugins: {
            catalogs: catalogsFromEnv(env, warn),
            // socio-7: where admins may add catalogs from, and whether this host may offer any.
            catalogSources: catalogSourcesFromEnv(env),
            catalogHostRefusal: catalogHostRefusal(env),
            catalogCacheDir: join(dirname(database), 'plugin-catalogs'),
            // Deprecated by Socio Secrets: read for one release, with a warning.
            ...pluginServiceTokenFromEnv(env, warn),
            ...pluginRegistryAuthFromEnv(env, warn),
        },
        appsRuntime: appsRuntimeFromEnv(env, env.DATA_API_URL?.trim() || undefined),
    };
}

/**
 * What plugins read of the startup configuration: `PLUGIN_CATALOGS`,
 * `PLUGIN_SERVICE_TOKEN` (and a test's runtime), the apps' settings, the
 * apps runtime's token and ingress, and `APP_ORIGIN`.
 */
export function pluginsConfigOf(
    config: Pick<PlatformConfig, 'plugins' | 'apps' | 'appsRuntime' | 'appOrigin'>,
): PluginsConfigShape {
    return {
        catalogs: config.plugins?.catalogs ?? [],
        // What catalog entries' `minSocio` is held against.
        socioVersion: releaseData().version,
        serviceToken: config.plugins?.serviceToken,
        runtime: config.plugins?.runtime,
        apps: config.apps,
        runtimeToken: config.appsRuntime?.token,
        ingress: config.appsRuntime?.ingress,
        parentOrigin: config.appOrigin ?? '',
        catalogSources: config.plugins?.catalogSources,
        catalogHostRefusal: config.plugins?.catalogHostRefusal,
        catalogCacheDir: config.plugins?.catalogCacheDir,
    };
}

/**
 * The plugin service's host: the apps runtime's client when it is set, the
 * workspace's time zone (operations' settings), a person's (their profile)
 * and the workspace's counters.
 */
export function pluginsHost(
    store: Pick<CoreStore, 'slices' | 'profiles'>,
    workspace: Pick<AppWorkspace, 'counters'>,
    config: Pick<PlatformConfig, 'appsRuntime' | 'operations' | 'plugins'>,
    secrets?: Pick<WorkspaceSecretsShape, 'platformRead' | 'platformHas' | 'platformCreate' | 'platformRemove'>,
): PluginsHostShape {
    return {
        appsRuntime: config.appsRuntime ? new AppsRuntimeClient(config.appsRuntime) : undefined,
        workspaceTimeZone: () => operationsSettingsView(store.slices.settings.settings(), config.operations).timeZone,
        personTimeZone: async (userId) => (await store.profiles.get(userId))?.fields.timezone,
        sync: () => workspace.counters.sync(),
        registryCredential: pluginRegistryCredential(config.plugins?.registryAuth, secrets),
        // socio-7: an admin catalog's token, a Socio Secret by name, read at each fetch.
        ...(secrets
            ? {
                  catalogSecret: (name: string) => secrets.platformRead(name, CATALOG_SECRET_READER),
                  // Its token saved with the catalog, as the admin's own secret.
                  catalogSecretWriter: {
                      has: (name: string) => secrets.platformHas(name),
                      create: (actor: string, input: { name: string; description: string; value: string }) =>
                          secrets.platformCreate(actor, input),
                      remove: (actor: string, id: string) => secrets.platformRemove(actor, id),
                  },
              }
            : {}),
    };
}

/**
 * The plugin registry login: an admin's `PLUGIN_REGISTRY_AUTH` workspace
 * secret (Settings → Secrets) when set, else the deployment's
 * `PLUGIN_REGISTRY_AUTH` (`_FILE`). Read at each use, so a new or rotated
 * secret is in force at the next provision or reconcile.
 */
export function pluginRegistryCredential(
    environment: string | undefined,
    secrets?: Pick<WorkspaceSecretsShape, 'platformRead'>,
) {
    return () => {
        const saved = secrets?.platformRead(PLUGIN_REGISTRY_SECRET, 'system:plugins');
        const text = saved ?? environment;
        return text ? parseRegistryCredential(text) : undefined;
    };
}

/** Workspace plugins, under the graph's `LegacyPlugins` tag (the class): plugins' own tag. */
export { PluginServiceTag as LegacyPlugins };

/** Binds the plugins to the mini apps, for the plugins module's `capabilities` (`PluginsInApps`). */
export const pluginsInApps = (
    apps: { usePlugins(plugins: PluginService): void },
    plugins: PluginService,
): PluginsInAppsShape => ({ usePlugins: () => apps.usePlugins(plugins) });

/** `PluginsHost`, over the store, the workspace and the startup configuration. */
const PluginsHostLive = Layer.effect(
    PluginsHost,
    Effect.gen(function* () {
        return pluginsHost(yield* LegacyStore, yield* LegacyWorkspace, yield* LegacyConfig, yield* Secrets);
    }),
);

/**
 * Plugins' step of the graph: `plugins/layer.ts`'s service on the
 * workspace connection fills its port and is offered as `Plugins`,
 * `PluginCatalog` (read from the catalog on first use) and
 * `LegacyPlugins`, with `PluginsConfig` from the supplied startup
 * configuration, and the binding to the apps (built before) the module
 * makes once (`PluginsInApps`). Built at the same point of the chain as
 * before.
 */
export const pluginsLayers = {
    plugins: Layer.effectContext(
        Effect.gen(function* () {
            const config = PluginsConfig.of(pluginsConfigOf(yield* LegacyConfig));
            const { db } = yield* LegacyWorkspace;
            const plugins = (yield* Ports).plugins.fill(
                yield* makePlugins(db).pipe(Effect.provideService(PluginsConfig, config)),
            );
            // Service plugins' dataset needs, bound to workspace datasets (CB-451): the data space is built before.
            bindPluginDatasets(plugins, yield* LegacyData);
            // A plugin's own actor on the board (`hostAccess`): a service account it owns.
            const serviceAccounts = yield* LegacyServiceAccounts;
            plugins.useHostActors({
                ensure: (pluginId, name, by) => void serviceAccounts.ensurePluginActor(pluginId, name, by),
                retire: (pluginId) => serviceAccounts.retirePluginActor(pluginId),
            });
            // A plugin's notices to one person (plugins/notices.ts): notifications' own path, with the
            // workspace's choice of whether notifications show their text, read at each send.
            const notifier = yield* Notifier;
            const settings = yield* WorkspaceSettings;
            const platform = yield* LegacyConfig;
            plugins.notices.useNotifier(
                async (notice) => {
                    const { presence, channels } = await notifier.notifyPerson(notice);
                    return { reached: presence !== 'away' || channels.some((channel) => channel.sent > 0) };
                },
                () => appPolicyInForce(settings.settings().appPolicy, platform.appPolicy).notificationText,
            );
            return pluginsContext(plugins, config).pipe(
                Context.add(PluginServiceTag, plugins),
                Context.add(PluginsConfig, config),
                Context.add(PluginsInApps, pluginsInApps(yield* LegacyApps, plugins)),
            );
        }),
    ).pipe(Layer.provide(PluginsHostLive)),
};
