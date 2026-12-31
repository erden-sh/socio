/** The days a figure is said to be compared with are those the query counted, also when some are still to come. */
import { afterAll, beforeAll, expect, it } from 'vitest';

import { comparedDays } from '@socio/shared/dashboards/recorded-notes';
import { windowLabel } from '@socio/shared/dataset-query/dates';
import type { QueryWindow } from '@socio/shared/dataset-query/spec';

import { specFixture } from './helpers/spec-fixture.js';

let f: Awaited<ReturnType<typeof specFixture>>;
beforeAll(async () => {
    const rows = [
        ['2026-11-07', 7],
        ['2026-12-05', 30],
        ['2026-12-25', 50],
        ['2027-01-15', 90],
    ].map(([paid_on, amount], id) => ({ id, paid_on, amount }));
    const columns = [
        { name: 'id', type: 'INTEGER' as const, primaryKey: true },
        { name: 'paid_on', type: 'TEXT' as const },
        { name: 'amount', type: 'INTEGER' as const },
    ];
    const settings = [{ column: 'paid_on', kind: 'date' as const }];
    f = await specFixture([{ name: 'payments', columns, rows, settings }], {
        now: () => Date.parse('2026-12-10T12:00:00Z'),
    });
});
afterAll(() => f.close());

const between = (from: string, to: string): QueryWindow => ({ between: [from, to] });

it.each<[string, QueryWindow, number, string]>([
    ['all of a month that isn’t over, as its dates were chosen', between('2026-12-01', '2026-12-31'), 80, 'Dec 1 – 31'],
    ['days still to come', between('2027-01-01', '2027-01-31'), 90, 'Jan 1 – 31, 2027'],
    ['the month so far', 'this_month', 30, 'Dec 1 – 10'],
    ['all of the month before', 'previous_month', 7, 'Nov 1 – 30'],
])('says %s', async (_, against, amount, days) => {
    const own = between('2026-11-05', '2026-11-20');
    const measures = [{ name: 'paid', op: 'sum', field: 'amount' }];
    const query = { measures, time: { field: 'paid_on' }, windows: [own, against], totals: true };
    const result = await f.run(query as never);
    const comparison = `paid:${windowLabel(against)}`;
    expect(result.totals?.[comparison] ?? result.rows[0]?.values[comparison]).toBe(amount);
    const said = comparedDays(result, `paid:${windowLabel(own)}`, comparison);
    expect(said?.days.replaceAll(/\s/g, ' ')).toBe(days);
});
