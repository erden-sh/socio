import { sqliteData } from '@socio/data/open';

import { DataSpecs } from '../dataspace/contract.js';
import { Flags } from '../flags/contract.js';
import type { ServerModule } from '../modules/contract.js';
import { Spaces } from '../workspace/contract.js';

import { SqliteDashboards } from './infra/sqlite/dashboards.js';
import { dashboardsSchema } from './migrations.js';
import { dashboardRoutes } from './routes.js';
import { Dashboards } from './service.js';

/**
 * Dashboards (CB-452, build step 12): their tables and `/api/dashboards`,
 * behind the `dashboards` flag. The Spaces' access and the data space's
 * spec checks come from the app's services when the routes are built;
 * running blocks (12c) and the web's Dashboards section (12d) come next.
 */
export const dashboardsModule: ServerModule = {
    ...dashboardsSchema,
    routes: ({ db, services }) => {
        const spaces = services.get(Spaces);
        const service = new Dashboards({
            repo: new SqliteDashboards(sqliteData(db)),
            spaces: {
                spaces: () => spaces.spaces(),
                readsSpace: (userId, spaceId) => spaces.readsSpace(userId, spaceId),
                editsSpace: (userId, spaceId) => spaces.editsSpace(userId, spaceId),
            },
            specs: services.get(DataSpecs),
        });
        return dashboardRoutes(service, services.get(Flags));
    },
};
