import type { DatabaseSync } from 'node:sqlite';

import type { Context } from 'effect';

import { sqliteData } from '@socio/data/open';
import { operationsSettingsView } from '@socio/foundation/operations/settings-view';
import { METRIC_GUIDE, METRIC_TOOL_NAMES, metricToolsOn } from '@socio/shared/metrics/agent-tools';

import { Approvals } from '../approvals/contract.js';
import { DataFields, DataSpecs } from '../dataspace/contract.js';
import { ErdenChecks } from '../erden/contract.js';
import { Flags } from '../flags/contract.js';
import type { ModuleContext, ServerModule } from '../modules/contract.js';
import { Notifier } from '../notifications/contract.js';
import { OperationsConfig } from '../operations/contract.js';
import { WorkspaceSettings } from '../settings/contract.js';
import { Audit, People } from '../workspace/contract.js';

import { metricReads, type MetricReads } from './agent-read.js';
import { metricWrites, type MetricWrites } from './agent-write.js';
import { ColumnUses, MetricDashboards, MetricPins } from './contract.js';
import { SqliteLostAccess } from './infra/sqlite/lost-access.js';
import { SqliteMetrics } from './infra/sqlite/metrics.js';
import { SqliteMetricSamples } from './infra/sqlite/samples.js';
import { LostAccess } from './lost-access.js';
import { metricsSchema } from './migrations.js';
import { metricRoutes } from './routes.js';
import { MetricSampler } from './sampler.js';
import { Metrics } from './service.js';
import { metricTools } from './socio-tools.js';
import { ColumnUnits } from './units.js';

/** What the metric tools do, for connected agents and socios alike. */
export type MetricTools = MetricReads & MetricWrites & { proposeUnit: ColumnUnits['propose'] };

const built = new WeakMap<DatabaseSync, Metrics>();

/** The services it is built over. */
export type MetricsNeeds =
    | Audit
    | DataSpecs
    | ErdenChecks
    | Flags
    | MetricDashboards
    | MetricPins
    | OperationsConfig
    | People
    | WorkspaceSettings;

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
            samples: new SqliteMetricSamples(sqliteData(db)),
            specs: services.get(DataSpecs),
            pinnedVersions: () => services.get(MetricPins).pinnedVersions(),
            records: () => services.get(Flags).anyone('metrics'),
            onDashboard: (reader, { versionId }) => services.get(MetricDashboards).shows(reader, versionId),
            draftDashboards: (...asked) => services.get(MetricDashboards).drafts(...asked),
            dashboardsUsing: (...asked) => services.get(MetricDashboards).using(...asked),
            forgetOnDashboards: (metric) => services.get(MetricDashboards).forget(metric),
            keepLabelsOnDashboards: (lost) => services.get(MetricDashboards).keepLabels(lost),
            isAdmin: (userId) =>
                !people.isDeactivated(userId) &&
                people.users().some((user) => user.id === userId && user.role === 'admin'),
            audit: (entry) => audit.audit(entry),
            erden: {
                on: (userId) => services.get(Flags).enabled('erden-projects', userId),
                metrics: (...asked) => services.get(ErdenChecks).metrics(...asked),
            },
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

const notices = new WeakMap<DatabaseSync, LostAccess>();

/** The one that tells owners of access they lost, on a workspace connection. */
function lostAccess({ db, services, log }: Pick<ModuleContext, 'db' | 'services' | 'log'>): LostAccess {
    let found = notices.get(db);
    if (!found) {
        const data = sqliteData(db);
        const flags = services.get(Flags);
        const notifier = services.get(Notifier);
        const settings = services.get(WorkspaceSettings);
        const { operations } = services.get(OperationsConfig);
        found = new LostAccess({
            metrics: metricsService({ db, services }),
            repo: new SqliteMetrics(data),
            samples: new SqliteMetricSamples(data),
            told: new SqliteLostAccess(data),
            specs: services.get(DataSpecs),
            enabled: (userId) => flags.enabled('metrics', userId),
            notify: (notice) => notifier.notifyFromApp(notice),
            workspaceTimeZone: () => operationsSettingsView(settings.settings(), operations).timeZone,
            log,
        });
        notices.set(db, found);
    }
    return found;
}

const samplers = new WeakMap<DatabaseSync, MetricSampler>();

/** The one sampler on a workspace connection. */
function metricSampler({ db, services, log }: Pick<ModuleContext, 'db' | 'services' | 'log'>): MetricSampler {
    let sampler = samplers.get(db);
    if (!sampler) {
        const data = sqliteData(db);
        const pins = services.get(MetricPins);
        const settings = services.get(WorkspaceSettings);
        const { operations } = services.get(OperationsConfig);
        sampler = new MetricSampler({
            metrics: metricsService({ db, services }),
            repo: new SqliteMetrics(data),
            samples: new SqliteMetricSamples(data),
            specs: services.get(DataSpecs),
            pinnedVersions: () => pins.pinnedVersions(),
            workspaceTimeZone: () => operationsSettingsView(settings.settings(), operations).timeZone,
            log,
        });
        samplers.set(db, sampler);
    }
    return sampler;
}

/** How many of a person's metrics stop being recorded if they leave: a number alone, for admins who may not read them. */
export const metricsRecorded = (context: Pick<ModuleContext, 'db' | 'services' | 'log'>) => (userId: string) =>
    metricSampler(context).recorded(userId);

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
            dashboardsUsing: (userId, column) => services.get(ColumnUses).using(userId, column),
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
    // The nightly samples, on the leader. With metrics off for everybody, a tick asks the flag and no more.
    start: (context) => metricSampler(context).start(),
    release: (context) => metricSampler(context).stop(),
    tick: {
        everyMs: 60_000,
        run: (context) =>
            context.services.get(Flags).anyone('metrics')
                ? metricSampler(context)
                      .tick()
                      .then(() => lostAccess(context).tick())
                : undefined,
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
