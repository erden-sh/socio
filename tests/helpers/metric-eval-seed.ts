// The metrics eval's made-up data (scripts/eval-metrics/world.mjs) in a runtime: datasets a socio may
// use, what their owner has said columns hold, and the metrics that are there before anyone asks.
import { Context } from 'effect';

// @ts-expect-error: a plain script, without types.
import { evalWorld } from '../../scripts/eval-metrics/world.mjs';
import { DEFAULT_MOCK_USERS } from '../../src/server/auth/config.js';
import { LegacyModuleContext } from '../../src/server/composition/base.js';
import type { DataColumnInput } from '../../src/server/dataspace/contract.js';
import { metricsService } from '../../src/server/metrics/module.js';

import type { TestRuntime } from './test-runtime.js';

/** What `evalWorld` gives, as far as it is written here. */
interface EvalWorld {
    datasets: Record<string, { table: string; columns: DataColumnInput[]; rows: Json[]; units?: Record<string, Json> }>;
    metrics: Array<{ dataset: string; publish: boolean; definition: Json & { source: Json } }>;
}
type Json = Record<string, unknown>;

export async function seedMetricEval({ workspace, platform, edge }: TestRuntime, today: string) {
    for (const user of DEFAULT_MOCK_USERS) {
        workspace.recordUser(user);
    }
    const dot = workspace.dots()[0]!;
    const socio = { kind: 'dot' as const, userId: 'alice', dotId: dot.id };
    const { data } = platform;
    const ids = new Map<string, string>();
    const world = evalWorld(today) as EvalWorld;
    for (const [name, { table, columns, rows, units = {} }] of Object.entries(world.datasets)) {
        const { id } = data.createDataset('alice', { name });
        ids.set(name, id);
        data.setGrant('alice', { dotId: dot.id, datasetId: id, access: 'write' });
        const key = { name: 'id', type: 'TEXT' as const, primaryKey: true };
        await data.write(socio, id, { op: 'create_table', input: { table, columns: [key, ...columns] } });
        await data.write(socio, id, { op: 'insert', table, rows });
        for (const [column, setting] of Object.entries(units)) {
            const saved = await data.saveFieldSetting('alice', id, table, column, {
                schema: 1,
                ...setting,
                baseVersion: 0,
            });
            if (!saved.ok) {
                throw new Error(`${name}: ${column} has no unit`);
            }
        }
    }
    const metrics = metricsService(Context.get(edge.services, LegacyModuleContext));
    for (const { dataset, definition, publish } of world.metrics) {
        const source = { ...definition.source, dataset: ids.get(dataset) };
        const { metric } = await metrics.create('alice', { definition: { ...definition, source } });
        if (publish) {
            await metrics.publish('alice', metric.metric, { version: 1, baseRevision: metric.revision! });
        }
    }
    return { socio: dot.id, ids };
}
