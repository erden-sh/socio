import type { DatabaseSync } from 'node:sqlite';

import type { Context } from 'effect';

import { sqliteData } from '@socio/data/open';
import { operationsSettingsView } from '@socio/foundation/operations/settings-view';
import { METRIC_GUIDE, METRIC_TOOL_NAMES, metricToolsOn } from '@socio/shared/metrics/agent-tools';

import { Approvals } from '../approvals/contract.js';
import { dashboardsService } from '../dashboards/module.js';
import { DataFields, DataSpecs } from '../dataspace/contract.js';
import { Flags } from '../flags/contract.js';
import type { ModuleContext, ServerModule } from '../modules/contract.js';
import { OperationsConfig } from '../operations/contract.js';
import { WorkspaceSettings } from '../settings/contract.js';
import { Audit, People } from '../workspace/contract.js';

import { metricReads, type MetricReads } from './agent-read.js';
import { metricWrites, type MetricWrites } from './agent-write.js';
import { SqliteMetrics } from './infra/sqlite/metrics.js';
import { metricsSchema } from './migrations.js';
import { metricRoutes } from './routes.js';
import { Metrics } from './service.js';
import { metricTools } from './socio-tools.js';
import { ColumnUnits } from './units.js';

/** What the metric tools do, for connected agents and socios alike. */
export type MetricTools = MetricReads & MetricWrites & { proposeUnit: ColumnUnits['propose'] };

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

/** The metric tools' work, for connected agents' and socios' tools alike. */
export function metricAgentTools(context: Pick<ModuleContext, 'db' | 'services'>): MetricTools {
    const service = metricsService(context);
    const units = columnUnits(context);
    return {
        ...metricReads(service),
        ...metricWrites(service),
        proposeUnit: (reader, input) => units.propose(reader, input),
    };
}

const units = new WeakMap<DatabaseSync, ColumnUnits>();

/** Columns' units, proposed and saved: one per connection, since it registers its approval. */
export function columnUnits(context: Pick<ModuleContext, 'db' | 'services'>): ColumnUnits {
    const { db, services } = context;
    let found = units.get(db);
    if (!found) {
        found = new ColumnUnits({
            approvals: services.get(Approvals),
            specs: services.get(DataSpecs),
            fields: services.get(DataFields),
            on: (userId) => offered(context, userId),
            settable: (userId) => services.get(Flags).enabled('datasets-in-spaces', userId),
            dashboardsUsing: (userId, column) => dashboardsService(context).using(userId, column),
        });
        units.set(db, found);
    }
    return found;
}

/** Whether a turn's person has the metric tools. */
const offered = ({ services }: Pick<ModuleContext, 'services'>, userId: string) =>
    metricToolsOn((flag) => services.get(Flags).enabled(flag, userId));

/**
 * Metrics: their tables, `/api/metrics` and the socios' tools, behind the
 * `metrics` flag. With it off for the turn's person, the socio has no such
 * tool and hears of no such capability.
 */
export const metricsModule: ServerModule = {
    ...metricsSchema,
    routes: (context) => {
        // At start, so that a request approved then still finds what runs it.
        columnUnits(context);
        return metricRoutes(metricsService(context), context.services.get(Flags));
    },
    dotTools: (context, turn) => (offered(context, turn.userId) ? metricTools(metricAgentTools(context), turn) : []),
    capabilities: (context) => [
        {
            id: 'metrics',
            label: 'Metrics',
            description: METRIC_GUIDE,
            tools: METRIC_TOOL_NAMES,
            offered: (userId) => offered(context, userId),
        },
    ],
};
