import { expect, vi } from 'vitest';

import { METRIC_TOOL_NAMES } from '@socio/shared/metrics/agent-tools';

import { Metrics } from '../../src/server/metrics/service.js';

/** Arguments that reach the service, for every metric tool: a new tool has to add its own. */
const INPUTS: Record<(typeof METRIC_TOOL_NAMES)[number], object> = {
    list_metrics: { words: 'sales' },
    read_metric: { metric: 'net_sales' },
    query_metric: { metric: 'net_sales' },
    try_metric: { definition: { metric: 'net_sales' } },
    define_metric: { definition: { metric: 'net_sales' } },
    propose_unit: { dataset: 'none', table: 'payments', column: 'amount', kind: 'number' },
};

/**
 * Calls every metric tool and holds each to its caller (an agent is one thing
 * as it reads and another as it writes): the service gets the
 * agent or the socio itself, never the person's bare id, which it would take
 * for the person; and what only a person does, or only a dashboard asks, is
 * never reached.
 */
export async function expectMetricCaller(
    call: (tool: string, input: object) => Promise<unknown>,
    ...callers: object[]
) {
    const taking = [
        'list',
        'read',
        'open',
        'choices',
        'query',
        'try',
        'create',
        'save',
        'validate',
        'discard',
    ] as const;
    // `used` and `kept` believe their caller that the reader may see a dashboard (`through: 'dashboard'`), and show
    // what they say of a metric without the data: only the dashboard's own code, which checked, may ask them.
    // `unrecorded` and `newerParts` tell a person of their own metrics, never someone who acts for them.
    const personal = [
        'publish',
        'publishWith',
        'publishProblems',
        'archive',
        'takeOver',
        'withoutData',
        'openGone',
        'remove',
        'versionId',
        'dashboards',
        'used',
        'unrecorded',
        'newerParts',
        'keepParts',
        'compareParts',
        'compareDraft',
        'compareVersions',
        'publishParts',
        'kept',
        'over',
    ] as const;
    // The type has them all, so a method added to the service is put on one side or the other;
    // `timeZone` is the workspace's, the same for everyone.
    type Known = (typeof taking)[number] | (typeof personal)[number] | 'timeZone';
    const all: Record<Exclude<keyof Metrics, Known>, never> = {};
    expect(all).toEqual({});
    const watched = taking.map((method) => vi.spyOn(Metrics.prototype, method));
    const never = personal.map((method) => vi.spyOn(Metrics.prototype, method));
    try {
        // `propose_unit` asks the data space, never the metrics service (tests/metrics-propose-unit.test.ts holds it).
        for (const tool of METRIC_TOOL_NAMES.filter((name) => name !== 'propose_unit')) {
            watched.forEach((spy) => spy.mockClear());
            await call(tool, INPUTS[tool]);
            const seen = watched.flatMap((spy) => spy.mock.calls.map(([who]) => who));
            expect(seen.length, tool).toBeGreaterThan(0);
            seen.forEach((who) => expect(callers, tool).toContainEqual(who));
        }
        never.forEach((spy) => expect(spy).not.toHaveBeenCalled());
    } finally {
        [...watched, ...never].forEach((spy) => spy.mockRestore());
    }
}
