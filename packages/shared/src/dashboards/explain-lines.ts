/**
 * An explained figure as the lines a panel shows: "Payments (126) $1,500.50,
 * less Refunds (12) $250.00". Web and phone draw the same ones.
 */
import type { SpecCell } from '../dataset-query/result.js';
import type { MeasureExpr } from '../dataset-query/spec.js';
import type { AmountUnit } from '../metrics/units.js';

import type { FigureColumn } from './blocks.js';
import type { ExplainedRead } from './explain.js';

export interface FigureLine {
    label: string;
    value: SpecCell;
    unit: AmountUnit;
    /** The rows added up in it, so without those that hold no amount; absent when they weren't counted, or when the value is that count. */
    rows?: number;
}

/** What a unit's amounts are formatted by. */
export const unitColumn = (unit: AmountUnit): FigureColumn =>
    unit.unit === 'money'
        ? { kind: 'currency', currency: unit.currency, minorUnits: unit.minorUnits }
        : { kind: unit.unit === 'percent' ? 'percent' : 'number' };

/** A measure's name in words: `net_charges` is "Net charges". Its author chose it, so it isn't translated. */
export function measureLabel(name: string): string {
    const words = name.replaceAll('_', ' ').trim();
    return words ? words[0]!.toUpperCase() + words.slice(1) : name;
}

/** Taken away instead of added; a whole number that came as its digits stays exact. */
export function negated<T extends SpecCell>(value: T): T;
export function negated(value: SpecCell): SpecCell {
    if (typeof value === 'string') {
        return value.startsWith('-') ? value.slice(1) : value === '0' ? value : `-${value}`;
    }
    return typeof value === 'number' && value !== 0 ? -value : value;
}

/** An expression that only adds and takes away, as its names and signs; undefined for any other. */
export function terms(expr: MeasureExpr, sign: 1 | -1 = 1): Array<{ name: string; sign: 1 | -1 }> | undefined {
    if (typeof expr === 'string') {
        return [{ name: expr, sign }];
    }
    if (typeof expr === 'number' || 'mul' in expr || 'div' in expr) {
        return undefined;
    }
    const parts =
        'add' in expr
            ? expr.add.map((part) => terms(part, sign))
            : [terms(expr.sub[0]!, sign), terms(expr.sub[1]!, sign === 1 ? -1 : 1)];
    return parts.includes(undefined) ? undefined : parts.flatMap((part) => part!);
}

/** Arithmetic as text, with brackets where one operation is inside another. */
export function formulaText(expr: MeasureExpr, inside = false): string {
    if (typeof expr === 'string') {
        return measureLabel(expr);
    }
    if (typeof expr === 'number') {
        return String(expr);
    }
    const [sign, parts] =
        'add' in expr
            ? ['+', expr.add]
            : 'sub' in expr
              ? ['−', expr.sub]
              : 'mul' in expr
                ? ['×', expr.mul]
                : ['÷', expr.div];
    const text = parts.map((part) => formulaText(part, true)).join(` ${sign} `);
    return inside ? `(${text})` : text;
}

/**
 * What a figure is made of. `adds`: the lines add up to it as they stand, what
 * is taken away being negative. Otherwise `formula` says how it is worked out
 * from them. One line that is the figure itself has neither. `unchecked`: how
 * many rows lack an amount isn't known, so neither is how many were added up.
 */
export function figureLines(
    read: Pick<ExplainedRead, 'arithmetic' | 'measures' | 'value' | 'missing'>,
    unchecked = false,
): {
    lines: FigureLine[];
    adds?: true;
    formula?: string;
} {
    const line = (name: string, sign: 1 | -1 = 1): FigureLine[] => {
        const measure = read.measures.find((one) => one.name === name);
        if (!measure) {
            return [];
        }
        const { op, rows, unit } = measure;
        const lacking = read.missing?.find((one) => one.measure === name)?.rows ?? 0;
        // Without rows a part counts as 0, as the figure counts it.
        const value = measure.value ?? (rows === 0 && read.value !== null ? 0 : null);
        return [
            {
                label: measureLabel(name),
                value: sign === -1 ? negated(value) : value,
                unit,
                ...(rows === null || op === 'count' || (unchecked && rows > 0) ? {} : { rows: rows - lacking }),
            },
        ];
    };
    const sums = terms(read.arithmetic);
    if (sums) {
        const lines = sums.flatMap(({ name, sign }) => line(name, sign));
        return sums.length > 1 ? { lines, adds: true } : { lines };
    }
    const used = new Set<string>();
    const collect = (expr: MeasureExpr): void => {
        if (typeof expr === 'string') {
            used.add(expr);
        } else if (typeof expr !== 'number') {
            Object.values(expr as Record<string, MeasureExpr[]>)
                .flat()
                .forEach(collect);
        }
    };
    collect(read.arithmetic);
    return { lines: [...used].flatMap((name) => line(name)), formula: formulaText(read.arithmetic) };
}
