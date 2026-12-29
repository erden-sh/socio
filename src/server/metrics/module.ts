import type { DatabaseSync } from 'node:sqlite';

import type { Context } from 'effect';

import { sqliteData } from '@socio/data/open';
import { operationsSettingsView } from '@socio/foundation/operations/settings-view';

import { DataSpecs } from '../dataspace/contract.js';
import { Flags } from '../flags/contract.js';
import type { ModuleContext, ServerModule } from '../modules/contract.js';
import { OperationsConfig } from '../operations/contract.js';
import { WorkspaceSettings } from '../settings/contract.js';
import { Audit, People } from '../workspace/contract.js';

import { SqliteMetrics } from './infra/sqlite/metrics.js';
import { metricsSchema } from './migrations.js';
import { metricRoutes } from './routes.js';
import { Metrics } from './service.js';

const built = new WeakMap<DatabaseSync, Metrics>();

/** The services it is built over. */
export type MetricsNeeds = Audit | DataSpecs | OperationsConfig | People | WorkspaceSettings;

/** The one metrics service on a workspace connection: the routes', the agents' tools' and the dashboards'. */
export function metricsService({
    db,
    services,
}: Pick<ModuleContext, 'db'> & {
    services: { get: <I extends MetricsNeeds, S>(tag: Context.Key<I, S>) => S };
}): Metrics {
    let service = built.get(db);
    if (!service) {
        const people = services.get(People);
        const audit = services.get(Audit);
        service = new Metrics({
            repo: new SqliteMetrics(sqliteData(db)),
            specs: services.get(DataSpecs),
            isAdmin: (userId) =>
                !people.isDeactivated(userId) &&
                people.users().some((user) => user.id === userId && user.role === 'admin'),
            audit: (entry) => audit.audit(entry),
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

/** Metrics: their tables and `/api/metrics`, behind the `metrics` flag. */
export const metricsModule: ServerModule = {
    ...metricsSchema,
    routes: (context) => metricRoutes(metricsService(context), context.services.get(Flags)),
};
