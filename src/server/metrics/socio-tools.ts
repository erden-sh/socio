// Must stay first: see packages/foundation/src/no-vendor-telemetry.ts.
import '@socio/foundation/no-vendor-telemetry';
import type { ToolDefinition } from '@copilotkit/runtime/v2';
import { z } from 'zod';

import { defineTool } from '@socio/foundation/turns/define-tool';
import type { DotTurn } from '@socio/foundation/turns/turn';
import { METRIC_TOOLS } from '@socio/shared/metrics/agent-tools';

import type { DataReader, DataWriter } from '../dataspace/contract.js';

import type { MetricTools } from './module.js';

/**
 * The metric tools of one turn: the socio reads for the turn's person, within
 * its own grants, and what it defines is a draft for them. The same work as connected agents' tools.
 */
export function metricTools(work: MetricTools, turn: DotTurn): ToolDefinition[] {
    const reader: DataReader = { kind: 'dot', userId: turn.userId, dotId: turn.dot.id, threadId: turn.threadId };
    const writer: DataWriter = reader;
    const run = <T>(ask: () => Promise<T>) => {
        turn.check();
        return ask();
    };
    return [
        defineTool({
            name: 'list_metrics',
            description: METRIC_TOOLS.list_metrics.description,
            parameters: z.object(METRIC_TOOLS.list_metrics.input),
            execute: async (input) => run(() => work.list(reader, input)),
        }),
        defineTool({
            name: 'read_metric',
            description: METRIC_TOOLS.read_metric.description,
            parameters: z.object(METRIC_TOOLS.read_metric.input),
            execute: async (input) => run(() => work.read(reader, input)),
        }),
        defineTool({
            name: 'query_metric',
            description: METRIC_TOOLS.query_metric.description,
            parameters: z.object(METRIC_TOOLS.query_metric.input),
            execute: async (input) => run(() => work.query(reader, input)),
        }),
        defineTool({
            name: 'try_metric',
            description: METRIC_TOOLS.try_metric.description,
            parameters: z.object(METRIC_TOOLS.try_metric.input),
            execute: async (input) => run(() => work.try(writer, input)),
        }),
        defineTool({
            name: 'define_metric',
            description: METRIC_TOOLS.define_metric.description,
            parameters: z.object(METRIC_TOOLS.define_metric.input),
            execute: async (input) => run(() => work.define(writer, input)),
        }),
        defineTool({
            name: 'propose_unit',
            description: METRIC_TOOLS.propose_unit.description,
            parameters: z.object(METRIC_TOOLS.propose_unit.input),
            execute: async (input) => run(() => work.proposeUnit(reader, input)),
        }),
    ];
}
