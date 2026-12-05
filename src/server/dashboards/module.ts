import { sqliteData } from '@socio/data/open';
import { operationsSettingsView } from '@socio/foundation/operations/settings-view';

import { DataSpecs } from '../dataspace/contract.js';
import { Flags } from '../flags/contract.js';
import type { ServerModule } from '../modules/contract.js';
import { OperationsConfig } from '../operations/contract.js';
import { WorkspaceSettings } from '../settings/contract.js';
import { Conversations, Spaces } from '../workspace/contract.js';

import { SqliteDashboards } from './infra/sqlite/dashboards.js';
import { dashboardsSchema } from './migrations.js';
import { dashboardRoutes } from './routes.js';
import { Dashboards } from './service.js';

/**
 * Dashboards (CB-452, build step 12): their tables and `/api/dashboards`,
 * behind the `dashboards` flag. The Spaces' access and the data space's
 * spec runner come from the app's services when the routes are built;
 * the web's Dashboards section (12d) comes next.
 */
export const dashboardsModule: ServerModule = {
    ...dashboardsSchema,
    routes: ({ db, services }) => {
        const spaces = services.get(Spaces);
        const conversations = services.get(Conversations);
        const service = new Dashboards({
            repo: new SqliteDashboards(sqliteData(db)),
            spaces: {
                spaces: () => spaces.spaces(),
                readsSpace: (userId, spaceId) => spaces.readsSpace(userId, spaceId),
                editsSpace: (userId, spaceId) => spaces.editsSpace(userId, spaceId),
                socioReads: (threadId, spaceId, dotId) => conversations.socioReads(threadId, spaceId, dotId),
            },
            specs: services.get(DataSpecs),
            workspaceTimeZone: () =>
                operationsSettingsView(
                    services.get(WorkspaceSettings).settings(),
                    services.get(OperationsConfig).operations,
                ).timeZone,
        });
        return dashboardRoutes(service, services.get(Flags));
    },
};
