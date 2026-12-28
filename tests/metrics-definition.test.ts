// A metric's definition: the schema, the rules of each kind, and which
// edits need a new version.
import { describe, expect, it } from 'vitest';

import {
    checkMetricDefinition,
    meaningChanged,
    METRIC_LIMITS,
    readMetricDefinition,
} from '@socio/shared/metrics/definition';

import { buyers, netSales, openOrders, passing, refundRate, type Json } from './helpers/metric-fixtures.js';

/** The places and codes of what is wrong after `edit`. */
function refused(make: () => Json, edit: (def: Json) => void) {
    const def = make();
    edit(def);
    const checked = checkMetricDefinition(def);
    expect(checked.ok).toBe(false);
    return checked.problems.map((p) => `${p.path} ${p.code}`);
}

describe('what a save accepts', () => {
    it('takes a metric of each kind', () => {
        for (const make of [netSales, openOrders, buyers, refundRate]) {
            passing(make);
        }
        passing(netSales, (d) => (d.value = { div: [{ add: ['charges', { mul: [-1, 'refunds'] }] }, 100] }));
        passing(netSales, (d) => (d.time.field = { coalesce: ['paid_on', 'created_on'] }));
    });

    it('lists every problem at once, with its place', () => {
        expect(
            refused(netSales, (d) => {
                delete d.time;
                d.measures[1].op = 'avg';
                d.measures[1].name = 'charges';
                d.value = { sub: ['charges', 'tax'] };
                d.exclude.push({ label: 'Test orders', when: { field: 'region', op: 'is_empty' } });
                d.dimensions.push('region');
            }),
        ).toEqual([
            '$.time time_needed',
            '$.measures[1].name measure_twice',
            '$.measures[1].op flow_op',
            '$.value.sub[1] no_measure',
            '$.exclude[1].label exclude_twice',
            '$.dimensions[2] dimension_twice',
        ]);
        expect(
            refused(netSales, (d) => {
                d.label = ' ';
                d.sql = 'SELECT 1';
                d.schema = 2;
            }),
        ).toEqual(['$.schema invalid_value', '$.label too_small', '$ unrecognized_keys']);
    });

    it('holds each kind to its own arithmetic', () => {
        expect(refused(openOrders, (d) => (d.time = { field: 'placed_on' }))).toEqual(['$.time balance_time']);
        expect(refused(openOrders, (d) => delete d.value)).toEqual(['$.value part_needed']);
        expect(refused(buyers, (d) => (d.measures[0].op = 'count'))).toEqual(['$.measures[0].op distinct_op']);
        expect(refused(buyers, (d) => (d.value = { add: ['buyers', 'buyers'] }))).toContain('$.value distinct_value');
        expect(refused(refundRate, (d) => Object.assign(d, { value: 'a', basis: 'booked' }))).toEqual([
            '$.basis ratio_parts_only',
            '$.value ratio_parts_only',
        ]);
        expect(refused(refundRate, (d) => ((d.numerator = 'refund_rate'), delete d.denominator))).toEqual([
            '$.numerator ratio_itself',
            '$.denominator part_needed',
        ]);
        expect(refused(netSales, (d) => (d.comparedBecause = 'Why not'))).toEqual(['$.comparedBecause ratio_only']);
        for (const value of [
            { div: ['refunds', 'charges'] },
            { mul: ['refunds', 'charges'] },
            { add: ['charges', 5] },
            7,
        ]) {
            expect(refused(netSales, (d) => (d.value = value))).toEqual(['$.value value_not_additive']);
        }
    });

    it('refuses whatever depends on who is looking, wherever it stands', () => {
        const me = { field: 'owner', op: 'is', value: { $me: true } };
        expect(
            refused(netSales, (d) => {
                d.source.verified = me;
                d.measures[0].where = { all: [me, { field: 'kind', op: 'is_any_of', value: [{ $param: 'kind' }] }] };
                d.measures[1].field = { $switch: 'unit', cases: { a: 'amount_cents' } };
                d.exclude[0].when = { any: [me] };
            }),
        ).toEqual([
            '$.source.verified.value viewer_slot',
            '$.measures[0].where.all[0].value viewer_slot',
            '$.measures[0].where.all[1].value[0] viewer_slot',
            '$.measures[1].field viewer_slot',
            '$.exclude[0].when.any[0].value viewer_slot',
        ]);
    });

    it('keeps the names of a query’s columns apart', () => {
        expect(refused(netSales, (d) => d.dimensions.push('refunds', 'net_sales'))).toEqual([
            '$.metric name_taken',
            '$.measures[1].name name_taken',
        ]);
        expect(refused(netSales, (d) => (d.metric = 'refunds'))).toEqual(['$.value measure_metric_name']);
        expect(refused(netSales, (d) => (d.metric = 'constructor'))).toHaveLength(1);
    });

    it('bounds a definition’s size and depth', () => {
        let deep: Json = { field: 'a', op: 'is_empty' };
        for (let i = 0; i < 3; i++) {
            deep = { all: [deep] };
        }
        expect(refused(netSales, (d) => (d.exclude[0].when = deep))).toEqual(['$.exclude[0].when filter_too_deep']);
        for (let i = 0; i < 10_000; i++) {
            deep = { all: [deep] };
        }
        expect(refused(netSales, (d) => (d.exclude[0].when = deep))).toEqual([
            expect.stringMatching(/^\$\.exclude\[0\].* too_deep$/),
        ]);
        expect(refused(netSales, (d) => (d.meaning = 'x'.repeat(METRIC_LIMITS.bytes)))).toEqual(['$ metric_too_large']);
        const many = Array.from({ length: 26 }, () => ({ field: 'a', op: 'is_empty' }));
        expect(refused(netSales, (d) => (d.measures[0].where = { any: [{ all: many }, { all: many }] }))).toEqual([
            '$.measures[0].where filter_too_long',
        ]);
        expect(refused(netSales, (d) => (d.value = { add: Array(10).fill({ add: ['charges', 'refunds'] }) }))).toEqual([
            '$.value value_too_large',
        ]);
        for (const input of [null, undefined, 'x', 7, []]) {
            expect(checkMetricDefinition(input).ok).toBe(false);
        }
        expect(checkMetricDefinition(JSON.parse('{"__proto__":{"kind":"flow"}}')).problems[0]!.code).toBe(
            'reserved_name',
        );
    });
});

it('needs a new version only when what it counts changes', () => {
    const before = passing(netSales);
    const changed = (edit: (d: Json) => void) => meaningChanged(before, passing(netSales, edit));
    const reversed = (v: Json): Json =>
        Array.isArray(v)
            ? v.map(reversed)
            : v && typeof v === 'object'
              ? Object.fromEntries(
                    Object.entries(v)
                        .reverse()
                        .map(([k, x]) => [k, reversed(x)]),
                )
              : v;
    expect(meaningChanged(before, reversed(before))).toBe(false);
    expect(
        changed((d) => {
            Object.assign(d, { label: 'Sales', meaning: 'Net.', better: 'up', sample: 'hourly' });
            d.exclude[0].label = 'Tests';
        }),
    ).toBe(false);
    for (const edit of [
        (d: Json) => (d.value = { sub: ['refunds', 'charges'] }),
        (d: Json) => (d.exclude[0].when.value = false),
        (d: Json) => delete d.exclude,
        (d: Json) => (d.measures[0].where.value = 'fee'),
        (d: Json) => (d.time.field = 'created_on'),
        (d: Json) => (d.source.table = 'payments_v2'),
        (d: Json) => (d.basis = 'billed'),
        (d: Json) => d.dimensions.pop(),
    ]) {
        expect(changed(edit), String(edit)).toBe(true);
    }
});

it('reads what a newer version saved, without guessing at its figure', () => {
    expect(readMetricDefinition({ ...netSales(), checks: [{ name: 'later' }] })).toEqual(passing(netSales));
    const shown = {
        metric: 'net_sales',
        label: 'Net sales',
        meaning: 'Payments received minus refunds, on the day the money moved.',
    };
    expect(readMetricDefinition({ ...netSales(), schema: 2 })).toEqual({ kind: 'unsupported', was: 'flow', ...shown });
    expect(readMetricDefinition({ ...netSales(), kind: 'forecast' })).toEqual({
        kind: 'unsupported',
        was: 'forecast',
        ...shown,
    });
    expect(readMetricDefinition({ schema: 1 })).toBeNull();
    expect(readMetricDefinition(null)).toBeNull();
});
