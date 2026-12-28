// A metric as a query and as an ontology file: what it excludes leaves
// every other row in, on both engines, and hostile wording stays a string.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { FilterNode } from '@socio/shared/dataset-query/spec';
import { checkMetricDefinition, type MetricDefinition } from '@socio/shared/metrics/definition';
import { keptRows, metricQuery } from '@socio/shared/metrics/query';
import { metricsTurtle, turtleString } from '@socio/shared/metrics/turtle';
import type { MetricUnit } from '@socio/shared/metrics/units';

import { specFixture, type SpecTable } from './helpers/spec-fixture.js';

const NOW = Date.UTC(2026, 10, 20, 15);

/** A payments metric, which must pass its check. */
function metric(edit: Record<string, unknown> = {}): MetricDefinition {
    const checked = checkMetricDefinition({
        schema: 1,
        metric: 'net_sales',
        label: 'Net sales',
        meaning: 'Payments received minus refunds, on the day the money moved.',
        kind: 'flow',
        basis: 'collected',
        source: { dataset: 'ds_acme', table: 'payments' },
        time: { field: 'paid_on' },
        measures: [
            { name: 'charges', op: 'sum', field: 'amount', where: { field: 'kind', op: 'is', value: 'charge' } },
            { name: 'refunds', op: 'sum', field: 'amount', where: { field: 'kind', op: 'is', value: 'refund' } },
        ],
        value: { sub: ['charges', 'refunds'] },
        ...edit,
    });
    expect(checked.problems).toEqual([]);
    return (checked as { definition: MetricDefinition }).definition;
}
const testOrders = { label: 'Test orders', when: { field: 'is_test', op: 'is', value: true } };

const options = (...ids: string[]) => ({ options: ids.map((id) => ({ id, label: id })) });
const table: SpecTable = {
    name: 'payments',
    columns: [
        { name: 'id', type: 'INTEGER', primaryKey: true },
        { name: 'paid_on', type: 'TEXT', analyticalType: 'DATE' },
        { name: 'loaded_at', type: 'DATETIME' },
        { name: 'amount', type: 'INTEGER' },
        { name: 'kind', type: 'TEXT' },
        { name: 'is_test', type: 'BOOLEAN' },
        { name: 'note', type: 'TEXT' },
        { name: 'tags', type: 'JSON' },
        { name: 'customer', type: 'TEXT' },
    ],
    settings: [
        { column: 'paid_on', kind: 'date' },
        { column: 'amount', kind: 'currency', settings: { currency: 'USD', minorUnits: true } },
        { column: 'kind', kind: 'select', settings: options('charge', 'refund') },
        { column: 'tags', kind: 'multi_select', settings: options('vip', 'new') },
    ],
    rows: [
        ['2026-11-01', '2026-11-01T10:00:00Z', 1000, 'charge', false, 'Order 1', ['vip'], 'c1'],
        ['2026-11-02', '2026-11-02T10:00:00Z', 500, 'charge', null, null, null, 'c2'],
        ['2026-11-03', '2026-11-03T10:00:00Z', 9000, 'charge', true, 'TEST order', ['vip', 'new'], 'c3'],
        ['2026-11-04', null, 200, 'refund', null, '', [], 'c1'],
        ['2026-11-05', '2026-11-05T10:00:00Z', null, null, false, 'Order 2', ['new'], null],
        [null, '2026-11-06T10:00:00Z', 70, 'charge', true, 'late', null, 'c4'],
    ].map(([paid_on, loaded_at, amount, kind, is_test, note, tags, customer], i) => ({
        id: i + 1,
        paid_on,
        loaded_at,
        amount,
        kind,
        is_test,
        note,
        tags,
        customer,
    })),
};

describe.each(['sqlite', 'duckdb'] as const)('on %s', (engine) => {
    let f: Awaited<ReturnType<typeof specFixture>>;
    beforeAll(async () => {
        f = await specFixture([table], { now: () => NOW, analyticalPerMinute: 100_000 }, {}, { engine });
    });
    afterAll(() => f.close());

    /** A definition's figures, run over the fixture's own dataset. */
    const figures = async (def: MetricDefinition) => {
        const { source: _, ...query } = metricQuery(def);
        return (await f.run(query)).rows[0]!.values;
    };

    it('counts a row whose excluded field is empty', async () => {
        // 1000 + 500 (is_test empty) - 200 (is_test empty); not the 9000 and 70 of test orders.
        expect(await figures(metric({ exclude: [testOrders] }))).toMatchObject({
            charges: 1500,
            refunds: 200,
            net_sales: 1300,
        });
        expect(await figures(metric())).toMatchObject({ net_sales: 10370 });
    });

    it('counts different customers under the metric’s name', async () => {
        const buyers = metric({
            metric: 'buyers',
            kind: 'distinct',
            basis: undefined,
            measures: [{ name: 'who', op: 'count_distinct', field: 'customer' }],
            value: 'who',
            exclude: [testOrders],
        });
        expect(await figures(buyers)).toMatchObject({ who: 2, buyers: 2 });
    });

    const leaf = (field: string, op: string, value?: unknown) =>
        ({ field, op, ...(value === undefined ? {} : { value }) }) as FilterNode;
    const conditions: FilterNode[] = [
        leaf('is_test', 'is', true),
        leaf('is_test', 'is', false),
        leaf('kind', 'is', 'refund'),
        leaf('kind', 'is_not', 'refund'),
        leaf('kind', 'is_any_of', ['refund']),
        leaf('kind', 'is_none_of', ['refund']),
        leaf('note', 'contains', 'order'),
        leaf('note', 'not_contains', 'order'),
        leaf('note', 'is_empty'),
        leaf('note', 'is_not_empty'),
        ...['eq', 'neq', 'lt', 'lte', 'gt', 'gte'].map((op) => leaf('amount', op, 500)),
        leaf('amount', 'between', [200, 500]),
        ...['paid_on', 'loaded_at'].flatMap((field) => [
            ...['before', 'after', 'on_or_before', 'on_or_after'].map((op) => leaf(field, op, '2026-11-03')),
            leaf(field, 'between', ['2026-11-02', '2026-11-03']),
        ]),
        leaf('tags', 'has_any_of', ['vip', 'new']),
        leaf('tags', 'has_all_of', ['vip', 'new']),
        leaf('tags', 'has_none_of', ['vip']),
        { any: [leaf('is_test', 'is', true), leaf('amount', 'lt', 300)] },
        { all: [leaf('is_test', 'is', true), leaf('note', 'contains', 'test')] },
        { all: [leaf('kind', 'is', 'charge'), { any: [leaf('is_test', 'is', true), leaf('amount', 'gte', 1000)] }] },
        { any: [leaf('note', 'is_empty'), { all: [leaf('kind', 'is', 'charge'), leaf('amount', 'gt', 100)] }] },
    ];
    it.each(conditions.map((when) => [JSON.stringify(when), when] as const))(
        'keeps exactly the rows that %s leaves',
        async (_, when) => {
            const ids = async (filter?: FilterNode) => {
                const result = await f.run({ ...(filter ? { filter } : {}), sort: [{ field: 'id' }] });
                return result.rows.map((row) => Number(row.values.id));
            };
            const { filter, problems } = keptRows([{ label: 'Out', when }]);
            expect(problems).toEqual([]);
            const out = await ids(when);
            expect(await ids(filter)).toEqual([1, 2, 3, 4, 5, 6].filter((id) => !out.includes(id)));
        },
    );
});

it('joins several exclusions, and refuses what has no opposite', () => {
    const small = { label: 'Small', when: { field: 'amount', op: 'lt', value: 100 } };
    expect(metricQuery(metric({ exclude: [testOrders, small] })).filter).toEqual({
        all: [
            { field: 'is_test', op: 'is', value: false },
            {
                any: [
                    { field: 'amount', op: 'gte', value: 100 },
                    { field: 'amount', op: 'is_empty' },
                ],
            },
        ],
    });
    const codes = (when: unknown) => {
        const checked = checkMetricDefinition({ ...metric(), exclude: [{ label: 'Out', when }] });
        return checked.problems.map((p) => `${p.path} ${p.code}`);
    };
    const at = '$.exclude[0].when';
    expect(codes({ any: [{ field: 'note', op: 'starts_with', value: 'x' }] })).toEqual([`${at}.any[0].op exclude_op`]);
    expect(codes({ field: 'paid_on', op: 'within', value: { period: 'this_month' } })).toEqual([`${at}.op exclude_op`]);
    for (const field of ['paid_on', 'loaded_at']) {
        for (const value of ['2026-11-01', '2026-11-01T10:00Z', 'today']) {
            expect(codes({ field, op: 'is', value })).toEqual([`${at}.op exclude_day`]);
        }
    }
    const range = (...value: unknown[]) => codes({ field: 'f', op: 'between', value });
    for (const [from, to] of [
        [500, 200],
        ['2026-11-03', '2026-11-02'],
        ['2026-11-03 10:00', '2026-11-03'],
        ['2026-11-03T10:00:00Z', '2026-11-03T11:00:00+02:00'],
    ]) {
        expect(range(from, to)).toEqual([`${at}.value exclude_range`]);
        expect(range(to, from)).toEqual([]);
    }
    expect(range('today', '2026-11-02')).toEqual([]);
    const pair = (i: number) => ({ any: [0, 1].map((j) => ({ field: `f${i}`, op: 'eq', value: j })) });
    expect(codes({ all: Array.from({ length: 25 }, (_, i) => pair(i)) })).toEqual(['$.exclude exclude_too_long']);
    expect(() => metricQuery({ ...metric(), kind: 'ratio', source: undefined })).toThrow('has no query');
});

describe('the ontology file', () => {
    const ns = {
        prefix: 'acme',
        metrics: 'https://example.invalid/acme/metrics#',
        vocabulary: 'https://example.invalid/socio/analytics#',
    };
    const usd: MetricUnit = { unit: 'money', basis: 'collected', currency: 'USD', minorUnits: true };
    const refundRate = (edit = {}): MetricDefinition => ({
        schema: 1,
        metric: 'refund_rate',
        label: 'Refund rate',
        meaning: 'Refunds as a share of gross sales.',
        kind: 'ratio',
        numerator: { metric: 'refunds', version: 2 },
        denominator: { metric: 'gross_sales', version: 1 },
        better: 'down',
        ...edit,
    });
    const orders = metric({ measures: [{ name: 'net_sales', op: 'sum', field: 'amount' }], value: 'net_sales' });
    const file = `@prefix acme: <https://example.invalid/acme/metrics#> .
@prefix an: <https://example.invalid/socio/analytics#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .

acme:net_sales a an:Flow ;
  rdfs:label "Net sales" ;
  an:meaning "Payments received minus refunds, on the day the money moved." ;
  an:basis an:Collected ;
  an:unit "money" ;
  an:currency "USD" ;
  an:minorUnits true ;
  an:definition "{\\"measures\\":[{\\"field\\":\\"amount\\",\\"name\\":\\"net_sales\\",\\"op\\":\\"sum\\"}],\\"schema\\":1,\\"source\\":{\\"dataset\\":\\"ds_acme\\",\\"table\\":\\"payments\\"},\\"time\\":{\\"field\\":\\"paid_on\\"},\\"value\\":\\"net_sales\\"}" .

acme:refund_rate a an:Ratio ;
  rdfs:label "Refund rate" ;
  an:meaning "Refunds as a share of gross sales." ;
  an:numerator acme:refunds ;
  an:denominator acme:gross_sales ;
  an:unit "percent" ;
  an:definition "{\\"better\\":\\"down\\",\\"denominator\\":{\\"metric\\":\\"gross_sales\\",\\"version\\":1},\\"numerator\\":{\\"metric\\":\\"refunds\\",\\"version\\":2},\\"schema\\":1}" .
`;

    it('is the same text for the same metrics, in any order', () => {
        const a = { definition: orders, unit: usd };
        const b = { definition: refundRate(), unit: { unit: 'percent' } as const };
        expect(metricsTurtle([a, b], ns)).toBe(file);
        const dollars = metricsTurtle([{ ...a, unit: { ...usd, minorUnits: false } }], ns);
        expect(dollars).toContain('an:minorUnits false ;');
        const reversed = Object.fromEntries(Object.entries(orders).reverse()) as MetricDefinition;
        expect(metricsTurtle([b, { ...a, definition: reversed }], ns)).toBe(file);
    });

    it('keeps hostile wording inside its string', () => {
        expect(turtleString('a" .\nacme:x a an:Flow . #\\')).toBe('"a\\" .\\nacme:x a an:Flow . #\\\\"');
        expect(turtleString('\u0000\r\t\u007F\u202E\u2028\u{E0001}é😀')).toBe(
            '"\\u0000\\r\\t\\u007F\\u202E\\u2028\\U000E0001é😀"',
        );
        expect(turtleString('\uD800x')).toBe('"\uFFFDx"');
        const evil = '" ; an:basis an:Booked . \\" \n@prefix an: <x> .';
        const definition = refundRate({ label: evil, meaning: evil, comparedBecause: evil });
        const lines = metricsTurtle([{ definition, unit: { unit: 'percent' } }], ns).split('\n');
        expect(lines).toHaveLength(13);
        for (const line of lines.slice(4, -1)) {
            // Every statement is one line, and what is outside its string is ours.
            expect(line.replace(/"(?:[^"\\]|\\.)*"/g, '""')).toMatch(/^( {2})?[\w:]+ [\w:"]+( [\w:]+)? [;.]$/);
        }
    });

    it('refuses a name or namespace that could end its term', () => {
        const metrics = [{ definition: refundRate(), unit: { unit: 'percent' } as const }];
        for (const bad of [
            { metrics: 'https://example.invalid/a> . <b#' },
            { vocabulary: 'metrics#' },
            { vocabulary: 'https://example.invalid/a' },
            { prefix: 'an' },
            { prefix: 'a: <x> .\n@prefix b' },
        ]) {
            expect(() => metricsTurtle(metrics, { ...ns, ...bad })).toThrow();
        }
        expect(() => metricsTurtle([...metrics, ...metrics], ns)).toThrow('Two metrics');
        const definition = refundRate({ numerator: { metric: 'a ; an:unit', version: 1 } });
        expect(() => metricsTurtle([{ definition, unit: { unit: 'percent' } }], ns)).toThrow('name');
    });
});
