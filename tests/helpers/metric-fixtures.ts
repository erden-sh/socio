// One metric of each kind, as JSON a test may edit.
import { expect } from 'vitest';

import { checkMetricDefinition, type MetricDefinition } from '@socio/shared/metrics/definition';

// oxlint-disable-next-line typescript/no-explicit-any -- the tests edit a definition's JSON freely
export type Json = any;

const sum = (name: string, kind: string) => ({
    name,
    op: 'sum',
    field: 'amount_cents',
    where: { field: 'kind', op: 'is', value: kind },
});
export const netSales = (): Json => ({
    schema: 1,
    metric: 'net_sales',
    label: 'Net sales',
    meaning: 'Payments received minus refunds, on the day the money moved.',
    kind: 'flow',
    basis: 'collected',
    source: { dataset: 'ds_acme', table: 'payments' },
    time: { field: 'paid_on' },
    measures: [sum('charges', 'charge'), sum('refunds', 'refund')],
    value: { sub: ['charges', 'refunds'] },
    exclude: [{ label: 'Test orders', when: { field: 'is_test', op: 'is', value: true } }],
    dimensions: ['region', 'channel'],
});
export const openOrders = (): Json => ({
    schema: 1,
    metric: 'open_orders',
    label: 'Open orders',
    meaning: 'Orders placed and not yet paid, at the end of the day.',
    kind: 'balance',
    basis: 'booked',
    source: { dataset: 'ds_acme', table: 'orders' },
    measures: [{ name: 'open', op: 'sum', field: 'amount_cents' }],
    value: 'open',
    sample: 'daily',
});
export const buyers = (): Json => ({
    ...netSales(),
    metric: 'buyers',
    kind: 'distinct',
    basis: undefined,
    measures: [{ name: 'buyers', op: 'count_distinct', field: 'customer' }],
    value: 'buyers',
});
export const refundRate = (): Json => ({
    schema: 1,
    metric: 'refund_rate',
    label: 'Refund rate',
    meaning: 'Refunds as a share of gross sales.',
    kind: 'ratio',
    numerator: { metric: 'refunds', version: 2 },
    denominator: { metric: 'gross_sales', version: 1 },
    better: 'down',
});

/** The definition after `edit`, which must pass. */
export function passing(make: () => Json, edit: (def: Json) => void = () => {}): MetricDefinition {
    const def = make();
    edit(def);
    const checked = checkMetricDefinition(def);
    expect(checked.problems).toEqual([]);
    return (checked as { definition: MetricDefinition }).definition;
}
