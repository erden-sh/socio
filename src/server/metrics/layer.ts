/**
 * Metrics for the features that use them (`MetricUses`): the one service the
 * metrics' own routes have, over the workspace's connection. Only the
 * composition root (`main.ts`) and tests import this file.
 */
import type { DatabaseSync } from 'node:sqlite';

import { Context, Effect, Layer } from 'effect';

import { MetricUses } from './contract.js';
import { metricsService, type MetricsNeeds } from './module.js';

export const MetricsLive = (db: DatabaseSync) =>
    Layer.effect(
        MetricUses,
        Effect.gen(function* () {
            const context = yield* Effect.context<MetricsNeeds>();
            return metricsService({ db, services: { get: (tag) => Context.get(context, tag) } });
        }),
    );
