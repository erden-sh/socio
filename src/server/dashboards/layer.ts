/** What dashboards tell metrics (`MetricPins`), over the workspace's connection. Only the composition root (`main.ts`) and tests import this file. */
import type { DatabaseSync } from 'node:sqlite';

import { Layer } from 'effect';

import { sqliteData } from '@socio/data/open';

import { MetricPins } from '../metrics/contract.js';

import { SqliteDashboards } from './infra/sqlite/dashboards.js';

export const MetricPinsLive = (db: DatabaseSync) => Layer.sync(MetricPins, () => new SqliteDashboards(sqliteData(db)));
