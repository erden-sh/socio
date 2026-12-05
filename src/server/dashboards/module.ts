import type { DatabaseSync } from 'node:sqlite';

import { sqliteData } from '@socio/data/open';
import { operationsSettingsView } from '@socio/foundation/operations/settings-view';

import { DataSpecs } from '../dataspace/contract.js';
import { Flags } from '../flags/contract.js';
import type { ModuleContext, ServerModule } from '../modules/contract.js';
import { OperationsConfig } from '../operations/contract.js';
import { WorkspaceSettings } from '../settings/contract.js';
import { Conversations, Spaces } from '../workspace/contract.js';

import { dataReads, type DataReads } from './agent-read.js';
import { SqliteDashboards } from './infra/sqlite/dashboards.js';
import { dashboardsSchema } from './migrations.js';
import { dashboardRoutes } from './routes.js';
import { Dashboards } from './service.js';

const built = new WeakMap<DatabaseSync, Dashboards>();

/**
 * The one dashboards service on a workspace connection: the routes' and
 * the agents' data tools' (step 13). The Spaces' access, the socios' Space
 * reach and the data space's spec runner come from the app's services.
 */
export function dashboardsService({ db, services }: Pick<ModuleContext, 'db' | 'services'>): Dashboards {
    let service = built.get(db);
    if (!service) {
        const spaces = services.get(Spaces);
        const conversations = services.get(Conversations);
        service = new Dashboards({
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
        built.set(db, service);
    }
    return service;
}

/** The read-only data tools' work (step 13) over that service: connected agents' `data:read` tools. */
export function dashboardDataReads(context: Pick<ModuleContext, 'db' | 'services'>): DataReads {
    return dataReads({ specs: context.services.get(DataSpecs), dashboards: dashboardsService(context) });
}

/**
 * Dashboards (CB-452, build step 12): their tables and `/api/dashboards`,
 * behind the `dashboards` flag, and the web's Dashboards section.
 */
export const dashboardsModule: ServerModule = {
    ...dashboardsSchema,
    routes: (context) => dashboardRoutes(dashboardsService(context), context.services.get(Flags)),
};
