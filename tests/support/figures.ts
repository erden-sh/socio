/**
 * Finds a figure as a whole, as a number or in a text, wherever it stands: `98765`, `-98765`, `[1,98765]`, "of
 * $98,765.". Not its digits inside another number or an id: answers have times in milliseconds and random ids,
 * which hold any.
 */
export function asFigure(value: number): RegExp {
    const written = new Set([String(value), value.toLocaleString('en-US', { maximumFractionDigits: 20 })]);
    const either = [...written].map((one) => one.replaceAll('.', '\\.')).join('|');
    return new RegExp(`(?<![\\w.])(?:${either})(?!\\w|\\.\\d)`);
}
