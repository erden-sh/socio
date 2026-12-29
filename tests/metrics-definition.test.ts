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

    it('lists every broken rule at once, and every wrong shape, with its place', () => {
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

    it('holds the top-level fields it can read to the rules when another has the wrong shape', () => {
        expect(
            refused(netSales, (d) => {
                d.label = '';
                delete d.time;
                d.measures[0].op = 'avg';
            }),
        ).toEqual(['$.label too_small', '$.time time_needed', '$.measures[0].op flow_op']);
        // A field of the wrong shape is there, not missing, and hides no other.
        expect(refused(netSales, (d) => Object.assign(d, { time: 7, basis: 'x', comparedBecause: 'y' }))).toEqual([
            '$.basis invalid_value',
            '$.time invalid_type',
            '$.comparedBecause ratio_only',
        ]);
        // Within one field, the shape comes first: the second measure's "avg" is reported once the first has a name.
        expect(refused(netSales, (d) => ((d.measures[0].name = ''), (d.measures[1].op = 'avg')))).toEqual([
            '$.measures[0].name name_format',
        ]);
    });

    it('codes every shape problem', () => {
        expect(refused(netSales, (d) => (d.metric = 'bad-name'))).toEqual(['$.metric name_format']);
        expect(refused(netSales, (d) => (d.measures[0].name = 'bad-name'))).toContain('$.measures[0].name name_format');
        expect(refused(netSales, (d) => (d.value = { pow: ['charges', 2] }))).toEqual(['$.value shape_wrong']);
        expect(refused(netSales, (d) => (d.source = 'payments'))).toEqual(['$.source shape_wrong']);
        expect(refused(netSales, (d) => (d.exclude[0].when = { field: 'a', op: 'like' }))).toEqual([
            '$.exclude[0].when.op invalid_value',
        ]);
    });

    it('pins a ratio to one version of each part', () => {
        for (const pin of [
            'refunds',
            { metric: 'refunds' },
            { metric: 'refunds', version: 0 },
            { metric: 'refunds', version: 1.5 },
        ]) {
            expect(refused(refundRate, (d) => (d.numerator = pin))[0]).toMatch(/^\$\.numerator/);
        }
        expect(refused(refundRate, (d) => (d.denominator.latest = true))).toEqual(['$.denominator unrecognized_keys']);
        const moved = passing(refundRate, (d) => (d.numerator.version = 3));
        expect(meaningChanged(passing(refundRate), moved)).toBe(true);
        const reworded = passing(refundRate, (d) => (d.shownAs = 'number'));
        expect(meaningChanged(passing(refundRate), reworded)).toBe(false);
    });

    it('holds each kind to its own arithmetic', () => {
        expect(refused(openOrders, (d) => (d.time = { field: 'placed_on' }))).toEqual(['$.time balance_time']);
        expect(refused(openOrders, (d) => (d.sample = 'hourly'))).toEqual(['$.sample sample_daily']);
        passing(openOrders, (d) => delete d.sample);
        expect(refused(openOrders, (d) => delete d.value)).toEqual(['$.value part_needed']);
        expect(refused(buyers, (d) => (d.measures[0].op = 'count'))).toEqual(['$.measures[0].op distinct_op']);
        expect(refused(buyers, (d) => (d.value = { add: ['buyers', 'buyers'] }))).toContain('$.value distinct_value');
        expect(refused(refundRate, (d) => Object.assign(d, { value: 'a', basis: 'booked' }))).toEqual([
            '$.basis ratio_parts_only',
            '$.value ratio_parts_only',
        ]);
        expect(
            refused(refundRate, (d) => ((d.numerator = { metric: 'refund_rate', version: 7 }), delete d.denominator)),
        ).toEqual(['$.numerator ratio_itself', '$.denominator part_needed']);
        expect(refused(netSales, (d) => (d.comparedBecause = 'Why not'))).toEqual(['$.comparedBecause ratio_only']);
        expect(refused(netSales, (d) => (d.shownAs = 'number'))).toEqual(['$.shownAs ratio_only']);
        expect(refused(refundRate, (d) => (d.shownAs = 'money'))).toEqual(['$.shownAs invalid_value']);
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
        expect(refused(netSales, (d) => (d.metric = 'constructor'))).toEqual(['$.metric name_reserved']);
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
            Object.assign(d, { label: 'Sales', meaning: 'Net.', better: 'up', sample: 'daily' });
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
    ]) {
        expect(changed(edit), String(edit)).toBe(true);
    }
});

it('needs a new version when a dimension goes, not when one is added or moved', () => {
    const before = passing(netSales);
    const changed = (dimensions?: string[]) =>
        meaningChanged(
            before,
            passing(netSales, (d) => (d.dimensions = dimensions)),
        );
    expect(changed(['region', 'channel', 'plan'])).toBe(false);
    expect(changed(['channel', 'region'])).toBe(false);
    expect(changed(['region'])).toBe(true);
    expect(changed(['region', 'plan'])).toBe(true);
    expect(changed(undefined)).toBe(true);
    expect(
        meaningChanged(
            passing(netSales, (d) => delete d.dimensions),
            before,
        ),
    ).toBe(false);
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
