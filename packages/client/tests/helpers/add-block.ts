// What the server answers while someone adds a block over a metric, made up.
import type { WrittenDashboard } from '@socio/shared/dashboards/metric-block';
import type { MetricSummary } from '@socio/shared/metrics/api';

const usd = { unit: 'money', basis: 'collected', currency: 'USD', minorUnits: true } as const;
export const net: MetricSummary = {
    ...{ metric: 'net', label: 'Net sales', meaning: 'Payments minus refunds.', kind: 'flow', version: 3 },
    ...{ status: 'published', unit: usd, ownerUserId: 'u-bob', canEdit: false },
};
export const choices = {
    ...{ metric: 'net', version: 3, kind: 'flow', label: 'Net sales', dates: 'any', overTime: true, addsUp: true },
    splits: [{ field: 'region', label: 'Region' }],
};
export const written = (extra: object = {}): WrittenDashboard => ({
    ...{ schema: 1, title: 'Acme', sources: {} },
    layout: { rows: [{ blocks: ['intro'] }] },
    blocks: { intro: { type: 'text', title: 'About', markdown: 'Sales.' } },
    ...extra,
});
export const range = {
    parameters: [
        {
            name: 'range',
            label: 'Date range',
            kind: 'window' as const,
            default: 'ytd' as const,
            remember: 'url' as const,
        },
    ],
};

/** As the server fills its metrics in. */
export const drawn = ({ metrics: _, ...def }: WrittenDashboard) => ({
    ...def,
    sources: { payments: { dataset: 'd1', table: 'payments' } },
    blocks: Object.fromEntries(
        Object.entries(def.blocks as Record<string, Record<string, unknown>>).map(([name, block]) => [
            name,
            {
                ...block,
                ...(block.query ? { query: { source: 'payments', measures: [{ name: 'net', op: 'count' }] } } : {}),
                ...(block.tiles ? { tiles: [{ measure: 'net', label: 'Net sales' }] } : {}),
                ...(block.series ? { series: [{ column: 'net', label: 'Net sales' }] } : {}),
                ...(block.type === 'table' ? { columns: [{ column: 'net', label: 'Net sales' }] } : {}),
            },
        ]),
    ),
});
/** What each block answers; `rows`: how many a chart or a table has. */
export const run = (def: WrittenDashboard, rows = 2, version = 1) => ({
    ...{ schema: 1, version, params: {}, timeZone: 'UTC', checks: [], at: 1 },
    blocks: Object.fromEntries(
        Object.entries(def.blocks as Record<string, { type: string }>).flatMap(([name, { type }]) =>
            type === 'text'
                ? []
                : [
                      [
                          name,
                          {
                              status: 'ok',
                              result: {
                                  engine: 'sqlite',
                                  columns: [
                                      ...(type === 'table' ? [{ name: 'region', role: 'group', kind: 'text' }] : []),
                                      ...(type === 'bar' ? [{ name: 'time', role: 'time', kind: 'date' }] : []),
                                      {
                                          name: 'net',
                                          role: 'measure',
                                          kind: 'currency',
                                          currency: 'USD',
                                          minorUnits: true,
                                      },
                                  ],
                                  rows: Array.from({ length: type === 'tiles' ? 1 : rows }, (_, i) => ({
                                      values: { region: `Region ${i}`, time: `2026-11-0${(i % 9) + 1}`, net: 12_300 },
                                  })),
                                  ...{
                                      totals: { net: 12_300 },
                                      truncated: false,
                                      timeZone: 'UTC',
                                      today: '2026-12-30',
                                  },
                                  ...{ sourceRange: { from: null, to: null }, at: 1, cached: false },
                              },
                          },
                      ],
                  ],
        ),
    ),
});
