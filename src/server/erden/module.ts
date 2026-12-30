import { sqliteData } from '@socio/data/open';

import { Flags } from '../flags/contract.js';
import type { ServerModule } from '../modules/contract.js';
import { People } from '../workspace/contract.js';

import { ErdenChecks } from './contract.js';
import { SqliteErdenProjects } from './infra/sqlite/projects.js';
import { erdenSchema } from './migrations.js';
import { erdenRoutes } from './routes.js';
import { ErdenProjects } from './service.js';

/** Erden projects the workspace keeps: their tables, and `/api/erden/projects` behind the `erden-projects` flag. */
export const erdenModule: ServerModule = {
    ...erdenSchema,
    routes: ({ db, services }) => {
        const people = services.get(People);
        const service = new ErdenProjects({
            repo: new SqliteErdenProjects(sqliteData(db)),
            isAdmin: (userId) =>
                !people.isDeactivated(userId) &&
                people.users().some((user) => user.id === userId && user.role === 'admin'),
            check: (...asked) => services.get(ErdenChecks).project(...asked),
            canCheck: () => services.get(ErdenChecks).installed(),
            names: () => new Map(people.users().map((user) => [user.id, user.name])),
        });
        return erdenRoutes(service, services.get(Flags), (userId) => people.preferences(userId).locale);
    },
};
