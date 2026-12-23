/**
 * Values a model sent as text, read as the type a tool's schema wants, only
 * where the reading leaves no doubt: a JSON number literal for a number
 * (plain digits for an integer), and whole JSON of an array or object for
 * one (`tool-input-repair.ts`).
 */

/** The longest number text read as a number. */
const MAX_NUMBER_TEXT = 32;

/** A JSON number literal: no sign but `-`, no leading zeros, no spaces. */
const NUMBER = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;
/** An integer literal, as an integer field takes text: digits only. */
const INTEGER = /^-?(?:0|[1-9]\d*)$/;

const isObject = (value: unknown): value is Record<string, unknown> =>
    !!value && typeof value === 'object' && !Array.isArray(value);

/** The number `text` is, as a field of that kind takes it; undefined when it isn't one. */
export function numberFromText(text: string, integer: boolean): number | undefined {
    if (text.length > MAX_NUMBER_TEXT || !(integer ? INTEGER : NUMBER).test(text)) {
        return undefined;
    }
    const value = Number(text);
    // Digits past what a number holds would change the value, in any
    // notation ("9007199254740993.0"), and a tiny one must not become 0.
    if (
        !Number.isFinite(value) ||
        (Number.isInteger(value) && !Number.isSafeInteger(value)) ||
        (value === 0 && /[1-9]/.test(text.split(/[eE]/)[0]))
    ) {
        return undefined;
    }
    return value;
}

/** The array or object `text` is JSON of, when it is whole JSON of the kind `kind` names. */
export function structuredFromText(
    text: string,
    kind: 'array' | 'object',
): unknown[] | Record<string, unknown> | undefined {
    let value: unknown;
    try {
        value = JSON.parse(text);
    } catch {
        return undefined;
    }
    if (kind === 'array') {
        return Array.isArray(value) ? value : undefined;
    }
    return isObject(value) ? value : undefined;
}
