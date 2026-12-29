/**
 * A metric's unit, from the settings of the columns it reads: a unit
 * belongs to the column, so every metric over that column agrees. And a
 * ratio against its two parts.
 */
import { NUMBER_KINDS, type FieldSetting } from '../dataset-query/kinds.js';
import { coded, specPath, type SpecProblem } from '../dataset-query/spec.js';

import { exprMeasures, type MetricDefinition, type MoneyBasis } from './definition.js';

/** What a metric's figure is. */
export type MetricUnit =
    | { unit: 'money'; basis: MoneyBasis; currency: string; minorUnits: boolean }
    | { unit: 'count' | 'percent' | 'number' };

/** What an amount is, without which kind of money: a measure's unit, or a ratio part's. */
export type AmountUnit = Omit<Extract<MetricUnit, { unit: 'money' }>, 'basis'> | Exclude<MetricUnit, { unit: 'money' }>;

/** A metric's unit, or everything that keeps it from having one. */
export type UnitCheck = { ok: true; unit: MetricUnit; problems: [] } | { ok: false; problems: SpecProblem[] };

/** A metric with its unit, once `checkMetricUnits` has passed it. */
export interface ResolvedMetric {
    definition: MetricDefinition;
    unit: MetricUnit;
}

/** A metric a ratio pins, as it was found: a definition doesn't hold its own version, its store does. */
export interface ResolvedPart extends ResolvedMetric {
    version: number;
}

/**
 * The unit of a flow, balance or distinct count that passed
 * `checkMetricDefinition`, or what keeps it from having one. `settings`
 * are the source's field settings that fit their columns. A ratio reads
 * no columns: check it with `checkRatioParts`.
 */
export function checkMetricUnits(def: MetricDefinition, settings: readonly FieldSetting[]): UnitCheck {
    const problems: SpecProblem[] = [];
    const measures = def.measures ?? [];
    type Amount = { kind: 'count' | 'percent' | 'number' } | { kind: 'money'; currency: string; minorUnits: boolean };
    const amounts = new Map<string, Amount>();
    let first: (Amount & { kind: 'money' }) | undefined;
    const words = (a: { currency: string; minorUnits: boolean }) =>
        `${a.currency}${a.minorUnits ? ' minor units' : ''}`;
    measures.forEach((m, i) => {
        if (m.op === 'count' || m.op === 'count_distinct') {
            amounts.set(m.name, { kind: 'count' });
            return;
        }
        const at = specPath(['measures', i, 'field']);
        const field = m.field ?? '';
        const setting = settings.find((s) => s.column === field);
        if (!setting || !NUMBER_KINDS.includes(setting.kind)) {
            problems.push(
                coded(at, 'unit_needed', `Say what "${field}" holds: money, a count, a percentage or a plain number.`, {
                    field,
                }),
            );
            return;
        }
        if (setting.kind === 'percent' && m.op === 'sum') {
            problems.push(
                coded(
                    specPath(['measures', i, 'op']),
                    'percent_sum',
                    `Percentages don’t add up, so "${field}" can’t be summed: define a ratio of two metrics.`,
                    { field },
                ),
            );
            return;
        }
        if (setting.kind !== 'currency') {
            amounts.set(m.name, { kind: setting.kind === 'percent' ? 'percent' : 'number' });
            return;
        }
        const currency = setting.settings?.currency?.toUpperCase();
        if (!currency) {
            problems.push(coded(at, 'currency_needed', `Say which currency "${field}" is in.`, { field }));
            return;
        }
        const money = { kind: 'money' as const, currency, minorUnits: !!setting.settings?.minorUnits };
        amounts.set(m.name, money);
        first ??= money;
        if (words(money) !== words(first)) {
            problems.push(
                coded(
                    at,
                    'currencies_mixed',
                    `Keep one currency per metric: "${field}" is in ${words(money)}, not ${words(first)}.`,
                    {
                        field,
                        currency: words(money),
                        expected: words(first),
                    },
                ),
            );
        }
    });
    if (problems.length) {
        return { ok: false, problems };
    }

    const kinds = new Set(exprMeasures(def.value ?? 0).flatMap(({ name }) => amounts.get(name)?.kind ?? []));
    if (kinds.has('money') && kinds.size > 1) {
        problems.push(
            coded('$.value', 'money_mixed', 'Money and other numbers don’t add up: keep them in separate metrics.'),
        );
    }
    if (kinds.has('money') && !def.basis) {
        problems.push(
            coded(
                '$.basis',
                'basis_needed',
                'Say which kind of money this is: run_rate, pipeline, booked, billed or collected.',
            ),
        );
    } else if (!kinds.has('money') && def.basis) {
        problems.push(
            coded('$.basis', 'basis_not_money', 'Only money has a basis, and this isn’t money: take "basis" out.'),
        );
    }
    if (problems.length) {
        return { ok: false, problems };
    }
    const [kind] = kinds;
    return {
        ok: true,
        problems: [],
        unit:
            kind === 'money'
                ? { unit: kind, basis: def.basis!, currency: first!.currency, minorUnits: first!.minorUnits }
                : { unit: kinds.size === 1 ? kind! : 'number' },
    };
}

/**
 * A ratio's unit from the two metric versions it pins, or what is wrong
 * between them; a part that can't be found is left out. Like over like is
 * a percentage, money over anything else is that money (an average order),
 * and the rest is a plain number. `shownAs` picks between the percentage
 * and the number (3.2 orders per customer, not 320%). A flow over a
 * balance is fine (sales per unit of stock): over a range, the flow is its
 * sum and the balance its last value.
 */
export function checkRatioParts(
    def: MetricDefinition,
    parts: { numerator?: ResolvedPart; denominator?: ResolvedPart },
): UnitCheck {
    const problems: SpecProblem[] = [];
    for (const side of ['numerator', 'denominator'] as const) {
        const part = parts[side];
        const { metric: name = '', version = 0 } = def[side] ?? {};
        if (!part) {
            problems.push(
                coded(`$.${side}`, 'no_metric', `There is no version ${version} of a metric "${name}".`, {
                    name,
                    version,
                }),
            );
        } else if (part.definition.metric !== name || part.version !== version) {
            const found = part.definition.metric;
            problems.push(
                coded(
                    `$.${side}`,
                    'part_mismatch',
                    `This names version ${version} of "${name}", but got version ${part.version} of "${found}".`,
                    { name, version, found, foundVersion: part.version },
                ),
            );
        } else if (part.definition.kind === 'ratio') {
            problems.push(
                coded(`$.${side}`, 'ratio_of_ratio', `"${name}" is a ratio: use the metrics it divides.`, { name }),
            );
        }
    }
    const a = parts.numerator?.unit;
    const b = parts.denominator?.unit;
    if (a?.unit === 'money' && b?.unit === 'money') {
        if (a.basis !== b.basis && !def.comparedBecause) {
            problems.push(
                coded(
                    '$.comparedBecause',
                    'bases_differ',
                    `This divides one kind of money (${a.basis}) by another (${b.basis}): use the same kind, or say why in "comparedBecause".`,
                    { numerator: a.basis, denominator: b.basis },
                ),
            );
        }
        if (a.currency !== b.currency || a.minorUnits !== b.minorUnits) {
            problems.push(
                coded('$.denominator', 'ratio_currencies', 'Both parts must be in the same currency and unit.'),
            );
        }
    }
    if (def.shownAs && a?.unit === 'money' && b && b.unit !== 'money') {
        problems.push(
            coded(
                '$.shownAs',
                'shown_as_money',
                'This ratio is an amount of money, so it’s shown as one: take "shownAs" out.',
            ),
        );
    }
    if (problems.length || !a || !b) {
        return { ok: false, problems };
    }
    const unit: MetricUnit =
        a.unit === 'money' && b.unit !== 'money'
            ? a
            : { unit: def.shownAs ?? (a.unit === b.unit ? 'percent' : 'number') };
    return { ok: true, unit, problems: [] };
}
