/** A metric against its live table: every problem at once, each at its place in the metric, or its unit. */
import { afterAll, beforeAll, expect, it } from 'vitest';

import type { DataReader } from '../src/server/dataspace/contract.js';
import { declaredFields } from '../src/server/dataspace/query-spec/sources.js';
import { validateSpec } from '../src/server/dataspace/query-spec/validate.js';
import { liveProblems } from '../src/server/metrics/checks.js';
import { formulaKey } from '../src/server/metrics/formula.js';

import { netSales, passing, type Json } from './helpers/metric-fixtures.js';
import { specFixture } from './helpers/spec-fixture.js';

const money = (column: string, currency: string) => ({
    column,
    kind: 'currency' as const,
    settings: { currency, minorUnits: true },
});
let f: Awaited<ReturnType<typeof specFixture>>;
beforeAll(async () => {
    f = await specFixture([
        {
            name: 'payments',
            columns: [
                { name: 'id', type: 'TEXT', primaryKey: true },
                { name: 'amount_cents', type: 'INTEGER' },
                { name: 'tax_cents', type: 'INTEGER' },
                { name: 'raw', type: 'INTEGER' },
                { name: 'kind', type: 'TEXT' },
                { name: 'region', type: 'TEXT' },
                { name: 'channel', type: 'TEXT' },
                { name: 'is_test', type: 'BOOLEAN' },
                { name: 'paid_on', type: 'DATETIME' },
            ],
            rows: [],
            settings: [money('amount_cents', 'USD'), money('tax_cents', 'EUR')],
        },
    ]);
});
afterAll(() => f.close());

const check = (edit: (def: Json) => void, userId = 'u_ana') => {
    const specs = {
        validate: (reader: string | DataReader, body: { spec: unknown }) => validateSpec(f.sources, reader, body),
        declaredFields: (reader: DataReader, id: string, table: string) =>
            declaredFields({ ...f.sources, fieldSettings: f.sources.fieldSettings! }, reader, id, table),
    };
    const def = passing(netSales, (d) => {
        d.source.dataset = f.dataset.id;
        edit(d);
    });
    return liveProblems(specs, { kind: 'user', userId }, def);
};
const places = (edit: (def: Json) => void) => check(edit).problems.map((p) => `${p.path} ${p.code}`);

it('gives a metric that fits its table its unit', () => {
    const unit = { unit: 'money', basis: 'collected', currency: 'USD', minorUnits: true };
    expect(check(() => {})).toEqual({ problems: [], unit });
});

it('lists every problem at once, at its place in the metric and not in the query behind it', () => {
    expect(
        places((d) => {
            d.time.field = 'kind';
            d.measures = ['amount_cents', 'tax_cents', 'raw', 'nope'].map((field, i) => ({
                name: `m${i}`,
                op: 'sum',
                field,
            }));
            d.value = { add: ['m0', 'm1'] };
            d.exclude.push({ label: 'Not fine', when: { all: [{ field: 'region', op: 'gt', value: 3 }] } });
            d.dimensions = ['region', 'kind', 'is_test', 'missing'];
        }),
    ).toEqual([
        '$.time.field time_unfit',
        '$.measures[3].field measure_unfit',
        '$.exclude[1].when.all[0].op exclude_unfit',
        '$.dimensions[3] dimension_unfit',
        '$.measures[1].field currencies_mixed',
        '$.measures[2].field unit_needed',
    ]);
    expect(places((d) => (d.source.table = 'gone'))).toEqual(['$.source.table source_unfit']);
});

it('says only that the dataset can’t be read, whether it is hidden or missing', () => {
    const hidden = check(() => {}, 'u_ben');
    expect(hidden.problems).toMatchObject([{ path: '$.source', code: 'source_unreadable' }]);
    expect(check((d) => (d.source.dataset = 'ds_none'))).toEqual(hidden);
});

it('keys a formula by what it counts, whatever its names, wording and order', () => {
    const key = (edit: (def: Json) => void = () => {}) => formulaKey(passing(netSales, edit));
    const same = key((d) => {
        Object.assign(d, { metric: 'takings', label: 'Takings', basis: 'billed', dimensions: [] });
        d.measures = [
            { ...d.measures[1], name: 'b' },
            { ...d.measures[0], name: 'a' },
        ];
        d.value = { sub: ['a', 'b'] };
    });
    expect(same).toBe(key());
    // Conditions, groups and lists count the same in any order.
    const [paid, north] = [
        { field: 'status', op: 'is_any_of', value: ['paid', 'sent'] },
        { field: 'region', op: 'is', value: 'north' },
    ];
    const swapped = { ...paid, value: ['sent', 'paid'] };
    const places: Array<(d: Json, filter: Json) => void> = [
        (d, filter) => (d.source.verified = filter),
        (d, filter) => (d.measures[0].where = filter),
        (d, filter) => (d.measures[0].verified = filter),
        (d, filter) => (d.exclude = [{ label: 'x', when: filter }]),
    ];
    for (const put of places) {
        const filtered = (filter: Json) => key((d) => put(d, filter));
        expect(filtered({ all: [paid, { any: [north, paid] }] })).toBe(
            filtered({ all: [{ any: [swapped, north] }, swapped] }),
        );
        expect(filtered({ all: [paid, north] })).not.toBe(filtered({ any: [paid, north] }));
    }
    const range = (value: number[]) => key((d) => (d.measures[0].where = { field: 'raw', op: 'between', value }));
    expect(range([1, 5])).not.toBe(range([5, 1]));
    for (const edit of [
        (d: Json) => (d.value = { sub: ['refunds', 'charges'] }),
        (d: Json) => (d.exclude = []),
        (d: Json) => (d.time.field = 'made_on'),
        (d: Json) => (d.source.table = 'orders'),
    ]) {
        expect(key(edit)).not.toBe(key());
    }
});
