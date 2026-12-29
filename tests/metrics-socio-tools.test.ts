/**
 * The socios' metric tools: there only while metrics (and dashboards) are on
 * for the turn's person; off, nothing a socio or an admin reads names them.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Context } from 'effect';
import { afterEach, expect, it } from 'vitest';

import type { DotTurn } from '@socio/foundation/turns/turn';
import { METRIC_TOOL_NAMES } from '@socio/shared/metrics/agent-tools';
import type { OpsToolUse } from '@socio/shared/operations/operations-knowledge';

import { DEFAULT_MOCK_USERS } from '../src/server/auth/config.js';
import { LegacyModuleContext } from '../src/server/composition/base.js';
import { LegacyCapabilities } from '../src/server/composition/capabilities.js';
import { serverModules } from '../src/server/modules/index.js';
import { capabilityCoverage } from '../src/server/operations/queries/coverage.js';

import { expectMetricCaller } from './helpers/metrics-callers.js';
import { makeTestRuntime } from './helpers/test-runtime.js';

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
    for (const fn of cleanup.splice(0).reverse()) {
        await fn();
    }
});

async function world(flags: Record<string, boolean>) {
    const dir = mkdtempSync(join(tmpdir(), 'metrics-socio-'));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const { workspace, platform, edge, dispose } = await makeTestRuntime({
        config: {
            sessionSecret: 'secret-0123456789abcdef-metrics',
            data: { userDataDir: dir },
            deploymentKind: 'internal',
            featureFlags: flags,
        },
    });
    cleanup.push(dispose);
    DEFAULT_MOCK_USERS.forEach((user) => workspace.recordUser(user));
    const dot = workspace.dots()[0]!;
    workspace.bindThread('t1', dot.id, 'Test', 'alice');
    const names: string[] = [];
    let stopped = false;
    const turn = {
        userId: 'alice',
        dot,
        threadId: 't1',
        channel: false,
        purpose: 'chat',
        signal: new AbortController().signal,
        toolNames: () => names,
        check: () => {
            if (stopped) {
                throw new Error('stopped');
            }
        },
    } as unknown as DotTurn;
    const off = platform.dotExtensions.toolsOff!(turn);
    const tools = platform.dotExtensions.tools(turn).filter((tool) => !off.has(tool.name));
    names.push(...tools.map((tool) => tool.name));
    const call = (name: string, input: object = {}) =>
        (tools.find((tool) => tool.name === name)!.execute as (input: object) => Promise<unknown>)(input);
    const coverage = () =>
        capabilityCoverage(
            {
                modules: serverModules,
                context: Context.get(edge.services, LegacyModuleContext),
                capabilities: Context.get(edge.services, LegacyCapabilities),
            },
            // Used while metrics were on, so an admin's Operations still has the calls.
            METRIC_TOOL_NAMES.map((tool) => ({ tool, calls: 3, errors: 0 }) as OpsToolUse),
        );
    return { dot, tools, names, call, coverage, stop: () => (stopped = true) };
}
/** A metric of the workspace's; a memory's example says "metric units". */
const NAMED = /metric(?! units)/i;
const metricNames = (names: readonly string[]) => names.filter((name) => /metric|propose_unit/.test(name));

it('gives a socio the metric tools while metrics are on, as its person and within its turn', async () => {
    const f = await world({ metrics: true, dashboards: true });
    expect(metricNames(f.names)).toEqual([...METRIC_TOOL_NAMES]);
    expect(f.coverage().tools).toContainEqual(expect.objectContaining({ name: 'list_metrics', capability: 'metrics' }));
    expect(await f.call('list_metrics')).toMatchObject({ metrics: [], note: expect.any(String) });
    expect(await f.call('read_metric', { metric: 'net_sales' })).toMatchObject({ outcome: 'not_found' });
    expect(JSON.stringify(await f.call('capabilities'))).toContain('look for a metric with list_metrics first');
    await expectMetricCaller(f.call, { kind: 'dot', userId: 'alice', dotId: f.dot.id, threadId: 't1' });
    f.stop();
    await expect((async () => f.call('list_metrics'))()).rejects.toThrow('stopped');
});

it.each([
    ['metrics off', { metrics: false, dashboards: true }],
    ['dashboards off', { metrics: true, dashboards: false }],
])('names no metric to a socio, or to an admin in Operations, with %s', async (_name, flags) => {
    const f = await world(flags);
    const told = f.tools.map(({ name, description, parameters }) => JSON.stringify({ name, description, parameters }));
    expect(told.filter((tool) => NAMED.test(tool))).toEqual([]);
    expect(JSON.stringify(await f.call('capabilities'))).not.toMatch(NAMED);
    const { tools, capabilities, unoffered } = f.coverage();
    expect(metricNames([...tools.map((tool) => tool.name), ...unoffered, ...capabilities.map(({ id }) => id)])).toEqual(
        [],
    );
});
