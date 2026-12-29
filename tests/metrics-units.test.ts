// A metric's unit from its columns' settings, and a ratio against its two parts.
import { describe, expect, it } from 'vitest';

import type { FieldSetting } from '@socio/shared/dataset-query/kinds';
import type { MetricDefinition } from '@socio/shared/metrics/definition';
import { checkMetricUnits, checkRatioParts, type MetricUnit } from '@socio/shared/metrics/units';

import { buyers, netSales, openOrders, passing, refundRate, type Json } from './helpers/metric-fixtures.js';

describe('units', () => {
    const cents = (column: string, currency?: string, minorUnits = true): FieldSetting => ({
        column,
        kind: 'currency',
        settings: { ...(currency ? { currency } : {}), minorUnits },
    });
    const units = (def: MetricDefinition, settings: FieldSetting[]) => {
        const checked = checkMetricUnits(def, settings);
        return checked.ok ? checked.unit : checked.problems.map((p) => `${p.path} ${p.code}`);
    };

    it('reads a metric’s unit from its columns', () => {
        expect(units(passing(netSales), [cents('amount_cents', 'usd')])).toEqual({
            unit: 'money',
            basis: 'collected',
            currency: 'USD',
            minorUnits: true,
        });
        expect(units(passing(buyers), [])).toEqual({ unit: 'count' });
        const seats = passing(openOrders, (d) => delete d.basis);
        expect(units(seats, [{ column: 'amount_cents', kind: 'number' }])).toEqual({ unit: 'number' });
    });

    it('refuses an undeclared, mixed or wrongly labeled amount', () => {
        const net = passing(netSales);
        expect(units(net, [])).toEqual(['$.measures[0].field unit_needed', '$.measures[1].field unit_needed']);
        expect(units(net, [{ column: 'amount_cents', kind: 'text' }])).toHaveLength(2);
        expect(units(net, [cents('amount_cents')])).toContain('$.measures[0].field currency_needed');
        const two = passing(netSales, (d) => (d.measures[1].field = 'refund_amount'));
        for (const refund of [cents('refund_amount', 'EUR'), cents('refund_amount', 'USD', false)]) {
            expect(units(two, [cents('amount_cents', 'USD'), refund])).toEqual([
                '$.measures[1].field currencies_mixed',
            ]);
        }
        const mixed = passing(netSales, (d) => (d.measures[1] = { name: 'refunds', op: 'count' }));
        expect(units(mixed, [cents('amount_cents', 'USD')])).toEqual(['$.value money_mixed']);
    });

    it('asks money for its basis, and nothing else', () => {
        const unlabeled = passing(netSales, (d) => delete d.basis);
        expect(units(unlabeled, [cents('amount_cents', 'USD')])).toEqual(['$.basis basis_needed']);
        expect(units(passing(netSales), [{ column: 'amount_cents', kind: 'number' }])).toEqual([
            '$.basis basis_not_money',
        ]);
        expect(
            units(
                passing(buyers, (d) => (d.basis = 'booked')),
                [],
            ),
        ).toEqual(['$.basis basis_not_money']);
    });

    it('divides like by like, unless the ratio says why not', () => {
        const money = (basis: 'booked' | 'collected', currency = 'USD'): MetricUnit => ({
            unit: 'money',
            basis,
            currency,
            minorUnits: true,
        });
        // What a store answers for the ratio's pins: refunds at version 2, gross sales at 1.
        const refunds = (unit: MetricUnit, make = netSales) => ({
            definition: passing(make, (d) => (d.metric = 'refunds_paid')),
            unit,
            version: 2,
        });
        const gross = (unit: MetricUnit, make = netSales) => ({
            definition: passing(make, (d) => (d.metric = 'gross_sales')),
            unit,
            version: 1,
        });
        const check = (edit: (d: Json) => void, parts: Parameters<typeof checkRatioParts>[1]) =>
            checkRatioParts(
                passing(refundRate, (d) => {
                    d.numerator.metric = 'refunds_paid';
                    edit(d);
                }),
                parts,
            );
        const codes = (edit: (d: Json) => void, parts: Parameters<typeof checkRatioParts>[1]) =>
            check(edit, parts).problems.map((p) => `${p.path} ${p.code}`);
        const why = (d: Json) => (d.comparedBecause = 'How much of what we booked has been paid.');
        const same = { numerator: refunds(money('collected')), denominator: gross(money('collected')) };
        const two = { numerator: refunds(money('collected')), denominator: gross(money('booked')) };
        expect(codes(() => {}, same)).toEqual([]);
        expect(codes(() => {}, two)).toEqual(['$.comparedBecause bases_differ']);
        expect(codes(why, two)).toEqual([]);
        // Money over a count, such as an average order, compares no two kinds.
        expect(codes(() => {}, { ...same, denominator: gross({ unit: 'count' }, buyers) })).toEqual([]);
        expect(codes(why, { ...same, denominator: gross(money('collected', 'EUR')) })).toEqual([
            '$.denominator ratio_currencies',
        ]);
        expect(codes(() => {}, { numerator: refunds({ unit: 'percent' }, refundRate) })).toEqual([
            '$.numerator ratio_of_ratio',
            '$.denominator no_metric',
        ]);
        // Sales over the stock they came from: a flow by a balance.
        expect(codes(() => {}, { ...same, denominator: gross({ unit: 'number' }, openOrders) })).toEqual([]);
        // The version pinned, of the metric named, and no other.
        expect(codes((d) => (d.numerator.version = 3), same)).toEqual(['$.numerator part_mismatch']);
        expect(codes((d) => (d.denominator.metric = 'net_sales'), same)).toEqual(['$.denominator part_mismatch']);
        // Like over like is a percentage; money over a count is money; the rest is a number.
        const unit = (a: MetricUnit, b: MetricUnit) => {
            const checked = check(why, { numerator: refunds(a), denominator: gross(b) });
            return checked.ok && checked.unit;
        };
        const [usd, count, number] = [money('collected'), { unit: 'count' }, { unit: 'number' }] as const;
        expect(unit(usd, money('booked'))).toEqual({ unit: 'percent' });
        expect(unit(count, count)).toEqual({ unit: 'percent' });
        expect(unit(usd, count)).toEqual(usd);
        expect(unit(count, usd)).toEqual({ unit: 'number' });
        expect(unit(number, count)).toEqual({ unit: 'number' });
    });

    it('shows a ratio as its author says, unless it is money', () => {
        const count: MetricUnit = { unit: 'count' };
        const usd: MetricUnit = { unit: 'money', basis: 'collected', currency: 'USD', minorUnits: true };
        const definition = passing(buyers);
        const unit = (a: MetricUnit, b: MetricUnit, shownAs?: string) => {
            const ratio = passing(refundRate, (d) => {
                Object.assign(d.numerator, { metric: 'buyers', version: 1 });
                Object.assign(d.denominator, { metric: 'buyers', version: 1 });
                if (shownAs) {
                    d.shownAs = shownAs;
                }
            });
            const part = { definition, version: 1 };
            const checked = checkRatioParts(ratio, {
                numerator: { ...part, unit: a },
                denominator: { ...part, unit: b },
            });
            return checked.ok ? checked.unit : checked.problems.map((p) => `${p.path} ${p.code}`);
        };
        // Orders per customer is 3.2, not 320%; a conversion rate needs no word.
        expect(unit(count, count, 'number')).toEqual({ unit: 'number' });
        expect(unit(count, count)).toEqual({ unit: 'percent' });
        expect(unit({ unit: 'number' }, count, 'percent')).toEqual({ unit: 'percent' });
        expect(unit(usd, usd, 'number')).toEqual({ unit: 'number' });
        // An average order is money.
        expect(unit(usd, count)).toEqual(usd);
        for (const shownAs of ['percent', 'number']) {
            expect(unit(usd, count, shownAs)).toEqual(['$.shownAs shown_as_money']);
        }
    });

    it('never sums a percentage', () => {
        const share: FieldSetting[] = [{ column: 'amount_cents', kind: 'percent' }];
        for (const make of [netSales, openOrders]) {
            expect(units(passing(make), share)).toContain('$.measures[0].op percent_sum');
        }
        for (const op of ['avg', 'min', 'max']) {
            const level = passing(openOrders, (d) => {
                delete d.basis;
                d.measures[0].op = op;
            });
            expect(units(level, share)).toEqual({ unit: 'percent' });
        }
    });
});
