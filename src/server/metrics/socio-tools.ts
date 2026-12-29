// Must stay first: see packages/foundation/src/no-vendor-telemetry.ts.
import '@socio/foundation/no-vendor-telemetry';
import { defineTool, type ToolDefinition } from '@copilotkit/runtime/v2';
import { z } from 'zod';

import type { DotTurn } from '@socio/foundation/turns/turn';
import { METRIC_TOOLS } from '@socio/shared/metrics/agent-tools';

import type { DataReader } from '../dataspace/contract.js';

import type { MetricReads } from './agent-read.js';

/**
 * The metric tools of one turn: the socio reads for the turn's person, within
 * its own grants. The same work as connected agents' tools.
 */
export function metricTools(reads: MetricReads, turn: DotTurn): ToolDefinition[] {
    const reader: DataReader = { kind: 'dot', userId: turn.userId, dotId: turn.dot.id, threadId: turn.threadId };
    const run = <T>(work: () => Promise<T>) => {
        turn.check();
        return work();
    };
    return [
        defineTool({
            name: 'list_metrics',
            description: METRIC_TOOLS.list_metrics.description,
            parameters: z.object(METRIC_TOOLS.list_metrics.input),
            execute: async (input) => run(() => reads.list(reader, input)),
        }),
        defineTool({
            name: 'read_metric',
            description: METRIC_TOOLS.read_metric.description,
            parameters: z.object(METRIC_TOOLS.read_metric.input),
            execute: async (input) => run(() => reads.read(reader, input)),
        }),
        defineTool({
            name: 'query_metric',
            description: METRIC_TOOLS.query_metric.description,
            parameters: z.object(METRIC_TOOLS.query_metric.input),
            execute: async (input) => run(() => reads.query(reader, input)),
        }),
    ];
}
