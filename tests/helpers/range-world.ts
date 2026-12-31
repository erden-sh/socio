/** Unsaved dashboards with a date range, run over a table of payments and a metric of them. */
import { expect } from 'vitest';

import { sqliteData } from '@socio/data/open';
import type { UnsavedRunResponse } from '@socio/shared/dashboards/api';
import type { SpecResult } from '@socio/shared/dataset-query/result';

import { SqliteDashboards } from '../../src/server/dashboards/infra/sqlite/dashboards.js';
import { Dashboards } from '../../src/server/dashboards/service.js';

import { metricsWorld } from './metrics-world.js';

export type Json = Record<string, unknown>;
export const RANGE = { $param: 'range' };
export const between = (from: string, to: string) => ({ range: { between: [from, to] as [string, string] } });
export const payment = (id: string, day: string, amount_cents: number, region?: string) => ({
    id,
    amount_cents,
    kind: 'charge',
    paid_on: `${day}T12:00:00Z`,
    ...(region ? { region } : {}),
});

export async function rangeWorld(cleanup: Array<() => unknown>, rows: Json[], zone = 'UTC', queryMaxRows?: number) {
    const f = await metricsWorld(cleanup, rows, undefined, queryMaxRows ? { queryMaxRows } : {});
    const dashboards: Dashboards = new Dashboards({
        repo: new SqliteDashboards(sqliteData(f.db)),
        spaces: { spaces: () => [], readsSpace: () => true, editsSpace: () => true },
        specs: f.specs,
        metrics: {
            on: () => true,
            used: (...asked) => f.service.used(...asked),
            unrecorded: (...asked) => f.service.unrecorded(...asked),
            newerParts: (...asked) => f.service.newerParts(...asked),
            kept: (...asked) => f.service.kept(...asked),
            publishWith: (...asked) => f.service.publishWith(...asked),
            publishProblems: (...asked) => f.service.publishProblems(...asked),
        },
        workspaceTimeZone: () => zone,
    });
    const table = { source: 'pay', measures: [{ name: 'sum', op: 'sum', field: 'amount_cents' }] };
    const plain = (bucket: string, window: unknown = RANGE): Json => ({
        ...table,
        time: { field: 'paid_on', bucket },
        ...(window ? { window } : {}),
    });
    const chart = (query: Json, more: Json = {}) => ({
        type: 'bar',
        title: 'Sales',
        query,
        xLabel: 'When',
        series: [{ column: query.metric ?? 'sum', label: 'Sales' }],
        ...more,
    });
    const definition = (blocks: Json, extra: Json = {}) => ({
        schema: 1,
        title: 'Acme',
        sources: { pay: { dataset: f.sales, table: 'payments' } },
        parameters: [{ name: 'range', label: 'Dates', kind: 'window', default: 'trailing_12_months', remember: 'url' }],
        layout: { rows: Object.keys(blocks).map((name) => ({ blocks: [name] })) },
        blocks,
        ...extra,
    });
    return { ...f, dashboards, plain, chart, definition };
}
export const resultOf = ({ blocks }: UnsavedRunResponse, name = 'one') => {
    expect(blocks[name]).toMatchObject({ status: 'ok' });
    return (blocks[name] as { result: SpecResult }).result;
};
