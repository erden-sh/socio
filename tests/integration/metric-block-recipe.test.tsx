// @vitest-environment jsdom
/**
 * One recipe for a block over a metric: what an agent is given to put on a
 * dashboard is, field for field, what a person who picks the same metric on the
 * page adds.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { DashboardResponse } from '@socio/shared/dashboards/api';
import type { AddedBlock, MetricChoices, WrittenDashboard } from '@socio/shared/dashboards/metric-block';
import type { ReadMetricInput } from '@socio/shared/metrics/agent-tools';
import type { MetricSummary } from '@socio/shared/metrics/api';

import { ShowMetric } from '../../packages/client/src/modules/dashboards/ShowMetric.js';
import { metricReads } from '../../src/server/metrics/agent-read.js';
// The words of the page as people read them.
import '../../packages/client/tests/setup/en-us-i18n.js';

declare global {
    var IS_REACT_ACT_ENVIRONMENT: boolean;
}

const metric: MetricSummary = {
    ...{ metric: 'net_sales', label: 'Net sales', meaning: 'Payments minus refunds.', kind: 'flow', version: 3 },
    ...{ status: 'published', unit: { unit: 'number' }, ownerUserId: 'bob', canEdit: false },
};
const sales: MetricChoices = {
    ...{
        metric: 'net_sales',
        version: 3,
        kind: 'flow',
        label: 'Net sales',
        dates: 'any',
        overTime: true,
        addsUp: true,
    },
    splits: [
        { field: 'region', label: 'Sales region' },
        // A split all the same, though a way to show it is called that.
        { field: 'figure', label: 'Figure' },
    ],
};
const KINDS: MetricChoices[] = [
    sales,
    { ...sales, kind: 'distinct', addsUp: false },
    { ...sales, kind: 'ratio', addsUp: false },
    { ...sales, kind: 'ratio', addsUp: false, dates: 'to_today', overTime: false },
    { ...sales, kind: 'balance', dates: 'none', overTime: false },
];
const year: Partial<WrittenDashboard> = {
    parameters: [
        { name: 'range', label: 'Date range', kind: 'window', default: 'trailing_12_months', remember: 'url' },
    ],
};

let host: HTMLDivElement;
let root: Root;
let choices: MetricChoices;
beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    // No preview is needed to add a figure or a chart; one that fails keeps nothing from being added.
    vi.stubGlobal('fetch', async (url: string) =>
        url.includes('/choices')
            ? Response.json({ schema: 1, choices })
            : Response.json({ error: 'None here.' }, { status: 500 }),
    );
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
});
afterEach(() => {
    act(() => root.unmount());
    document.body.innerHTML = '';
    vi.unstubAllGlobals();
});

const until = async (check: () => unknown) => {
    for (let i = 0; i < 200 && !check(); i++) {
        await act(() => new Promise((resolve) => setTimeout(resolve, 5)));
    }
    expect(check()).toBeTruthy();
};

/** What the page adds for the choice in this place. */
async function onPage(definition: WrittenDashboard, place: number) {
    let added: AddedBlock | undefined;
    act(() =>
        root.render(
            <MemoryRouter>
                <ShowMetric
                    key={JSON.stringify([choices, definition, place])}
                    dashboard={{ status: 'draft', definition } as unknown as DashboardResponse['dashboard']}
                    metric={metric}
                    version={3}
                    range="ytd"
                    timeZone="UTC"
                    busy={false}
                    onChoose={() => undefined}
                    onAdd={(block) => (added = block(definition))}
                />
            </MemoryRouter>,
        ),
    );
    await until(() => host.querySelectorAll('input[type="radio"]').length > place);
    act(() => host.querySelectorAll<HTMLInputElement>('input[type="radio"]')[place]!.click());
    const add = () =>
        [...host.querySelectorAll('button')].find((one) => one.textContent === 'Add to dashboard' && !one.disabled);
    await until(add);
    act(() => add()!.click());
    return added?.ok ? added.definition : undefined;
}

it('gives an agent the block a person adds, for every kind of metric and way to show it', async () => {
    const service = {
        open: async () => ({ metric: { ...metric, definition: {} }, versions: [] }),
        choices: async () => ({ schema: 1, choices }),
        timeZone: () => 'UTC',
    };
    const reads = metricReads(service as unknown as Parameters<typeof metricReads>[0]);
    let compared = 0;
    for (choices of KINDS) {
        const shows: Array<Pick<ReadMetricInput, 'block' | 'splitBy'>> = [
            { block: 'figure' },
            ...(choices.overTime ? [{ block: 'time' as const }] : []),
            ...choices.splits.map(({ field }) => ({ block: 'split' as const, splitBy: field })),
        ];
        for (const [opensOn, extra] of [
            [undefined, {}],
            ['trailing_12_months', year],
        ] as const) {
            const empty: WrittenDashboard = {
                ...{ schema: 1, title: 'Acme', sources: {}, layout: { rows: [] }, blocks: {}, ...extra },
            };
            for (const [place, how] of shows.entries()) {
                const answer = await reads.read(
                    { kind: 'user', userId: 'alice', agent: true },
                    { metric: 'net_sales', ...how, ...(opensOn ? { opensOn } : {}) },
                );
                const page = await onPage(empty, place);
                const { dashboardBlock } = answer as { dashboardBlock?: Partial<WrittenDashboard> };
                const { metrics, parameters, blocks } = page!;
                expect(dashboardBlock, `${choices.kind} ${JSON.stringify(how)}`).toEqual({
                    metrics,
                    ...(parameters ? { parameters } : {}),
                    blocks,
                });
                compared += 1;
            }
        }
    }
    expect(compared).toBe(36);
});
