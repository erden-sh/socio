/** What dashboards tell metrics (`MetricPins`, `ColumnUses`, `MetricDashboards`), over the workspace's connection. Only the composition root (`main.ts`) and tests import this file. */
import type { DatabaseSync } from 'node:sqlite';

import { Layer } from 'effect';

import { sqliteData } from '@socio/data/open';

import { Flags } from '../flags/contract.js';
import { ColumnUses, MetricDashboards, MetricPins } from '../metrics/contract.js';
import type { ModuleServicesAccess } from '../modules/contract.js';

import { SqliteDashboards } from './infra/sqlite/dashboards.js';
import { dashboardsService } from './module.js';

export const MetricPinsLive = (db: DatabaseSync) => Layer.sync(MetricPins, () => new SqliteDashboards(sqliteData(db)));

/** Over the dashboards service, asked for at each use: it is built from the app's services, once they are. */
export const ColumnUsesLive = (db: DatabaseSync, services: ModuleServicesAccess) =>
    Layer.sync(ColumnUses, () => ({
        using: (userId, column) => dashboardsService({ db, services }).using(userId, column),
    }));

export const MetricDashboardsLive = (db: DatabaseSync, services: ModuleServicesAccess) =>
    Layer.sync(MetricDashboards, () => ({
        // Without dashboards nobody opens one, whatever a Space has.
        shows: async (reader, versionId) =>
            services.get(Flags).enabled('dashboards', reader.userId) &&
            (await dashboardsService({ db, services }).shows(reader, versionId)),
    }));
