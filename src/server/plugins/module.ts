import { MODULE_IDS } from '@socio/shared/modules';

import { ActorActions, Actors } from '../actors/contract.js';
import type { ServerModule } from '../modules/contract.js';
import { Audit } from '../workspace/contract.js';

import { runApprovedUpdates } from './approved-updates.js';
import { PluginsInApps } from './contract.js';
import { pluginsSchema } from './migrations.js';
import { runAutoRollbacks, sampleRollbackWindows } from './rollbacks.js';
import { pluginRoutes } from './routes.js';
import { PluginServiceTag } from './tags.js';

/**
 * Plugins: an admin installs one on this instance, and only then does it
 * run. Managing them is admin-only (the routes guard it per path); using
 * one is for the people its install's audience names (CB-254), whose
 * socios get its tools: through a grant for `plugin:<id>` while
 * `socio-actor-access` is on for the person (CB-232).
 *
 * Its hooks read the service (`PluginServiceTag`, `tags.ts`) and socio
 * access's `ActorActions` from the app's services at the moment of use;
 * its `capabilities` wires socio access and the apps from the services
 * built before it.
 */
export const pluginsModule: ServerModule = {
    ...pluginsSchema,
    id: MODULE_IDS.plugins,
    routes: (ctx) =>
        pluginRoutes(ctx.services.get(PluginServiceTag), ctx.services.get(ActorActions), ctx.services.get(Audit)),
    dotTools: ({ services }, turn) => services.get(PluginServiceTag).dotTools(turn),
    // Once per platform, on every runtime (CB-232): the `plugin` audience
    // policy, so socios' grants for plugins are checked like apps', and the
    // internal apps listener can serve a socio's session on a plugin.
    // An enabled plugin service still on the shared token gets its own
    // identity, without an operator step; retried every ten minutes while
    // the runtime refuses. Not awaited at start.
    // Then each service gets what is stored (CB-370, CB-398 follow-up):
    // settings saved but not yet applied when a process stopped apply now.
    start: ({ services }) => {
        const plugins = services.get(PluginServiceTag);
        // socio-7: URL catalogs are fetched without holding up the start.
        void plugins.refreshCatalogs().catch(() => undefined);
        void plugins
            .migrateIdentities()
            .catch(() => undefined)
            .then(() => plugins.reconcileAll())
            .catch(() => undefined);
    },
    // Every minute: plugin networks re-attached to the infra services, which
    // a stack update (an upgrade) detaches, and the updates the site file
    // approves installed or held for a tap (socio-146). Every ten minutes
    // the full check, which re-attaches them too, then the automatic
    // rollback of an update the setting installed that isn't running (socio-173).
    tick: {
        everyMs: 60_000,
        run: async ({ services }) => {
            const plugins = services.get(PluginServiceTag);
            await runApprovedUpdates(plugins, services.get(Audit), (line) => console.log(line)).catch(() => undefined);
            // socio-173: whether updates installed on their own run, sampled each minute.
            await sampleRollbackWindows(plugins).catch(() => undefined);
            // socio-7: URL catalogs every 15 minutes, or when another runtime changed the admin catalogs.
            if (plugins.catalogs.refreshDue()) {
                void plugins.refreshCatalogs().catch(() => undefined);
            }
            // socio-157: every five minutes, the admins' notices about plugins' failing or stale jobs.
            if (plugins.jobs.checkDue()) {
                await plugins.jobs.check().catch(() => console.warn('Plugins: checking plugins’ jobs failed.'));
            }
            if (!plugins.reconcileDue()) {
                await plugins.repairNetworks();
                return;
            }
            await plugins.migrateIdentities();
            // CB-370: a service a race or a crash left off its installed revision.
            await plugins.reconcileAll();
            // socio-173: an update the setting installed that still isn't running is rolled back.
            await runAutoRollbacks(plugins, services.get(Audit), Date.now(), (line) => console.log(line)).catch(
                () => undefined,
            );
        },
    },
    capabilities: (_ctx, built) => {
        built.get(PluginServiceTag).useActors(built.get(Actors));
        built.get(PluginsInApps).usePlugins();
        return [];
    },
};
