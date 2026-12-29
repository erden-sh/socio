import type { DatabaseSync } from 'node:sqlite';

import { sqliteData } from '@socio/data/open';

import { DataSpecs } from '../dataspace/contract.js';
import type { ModuleContext, ServerModule } from '../modules/contract.js';

import { SqliteMetrics } from './infra/sqlite/metrics.js';
import { metricsSchema } from './migrations.js';
import { Metrics } from './service.js';

const built = new WeakMap<DatabaseSync, Metrics>();

/** The one metrics service on a workspace connection: the routes' and the agents' tools'. */
export function metricsService({ db, services }: Pick<ModuleContext, 'db' | 'services'>): Metrics {
    let service = built.get(db);
    if (!service) {
        service = new Metrics({ repo: new SqliteMetrics(sqliteData(db)), specs: services.get(DataSpecs) });
        built.set(db, service);
    }
    return service;
}

/** Metrics: their tables. Nothing answers over HTTP yet. */
export const metricsModule: ServerModule = { ...metricsSchema };
