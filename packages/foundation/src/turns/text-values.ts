/**
 * Values a model sent as text, read as the type a tool's schema wants, only
 * where the reading leaves no doubt: a JSON number literal for a number
 * (plain digits for an integer), and whole JSON of an array or object for
 * one (`tool-input-repair.ts`, `text-tool-calls.ts`).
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

/**
 * A parameter a model wrote as text (a `<parameter=…>` of a tool call it
 * wrote out), as the value its schema node wants: the text itself unless
 * the node names only non-string types (with `null`), then the one number,
 * integer, boolean, array or object the text reads as; the text when it
 * reads as none or more than one, or the node is anything else.
 */
export function valueFromText(text: string, node: unknown): unknown {
    if (!isObject(node) || 'anyOf' in node || 'oneOf' in node || 'allOf' in node || '$ref' in node) {
        return text;
    }
    const types = (typeof node.type === 'string' ? [node.type] : Array.isArray(node.type) ? node.type : []).filter(
        (type) => type !== 'null',
    );
    if (!types.length || types.includes('string')) {
        return text;
    }
    const readings: unknown[] = [];
    const trimmed = text.trim();
    for (const type of types) {
        const value =
            type === 'number' || type === 'integer'
                ? numberFromText(trimmed, type === 'integer')
                : type === 'boolean'
                  ? trimmed === 'true' || trimmed === 'false'
                      ? trimmed === 'true'
                      : undefined
                  : type === 'array' || type === 'object'
                    ? structuredFromText(trimmed, type)
                    : undefined;
        if (value !== undefined && !readings.some((other) => Object.is(other, value))) {
            readings.push(value);
        }
    }
    return readings.length === 1 ? readings[0] : text;
}
