import type { AskedField, AskedForm } from '../net/factory/waiting';

// An MCP server's form (an Elicitation in an interactive session) as the phone fills it in, without
// React Native, so Node tests hold it. The broker sends the form's fields in schema order; the phone
// fills in text, numbers, yes/no and a choice from a list. A form with a field of any other kind, or
// one the broker cut short, is filled in at the terminal. The broker checks the answer against the
// whole schema (lengths, formats, ranges) and says why it refuses, so the phone checks only what it
// must to build the answer: required fields filled in, numbers that are numbers.
//
// Field names are the server's: one may be `constructor` or `__proto__`, so values are read as own
// properties only, and the answer is built on an object with no prototype.

/** What the person has put in each field so far: text as typed, a yes/no, or a choice; absent when untouched. */
export type FormValues = Readonly<Record<string, string | boolean>>;

/** A field's value, only when it is the form's own: never one an object inherits. */
export function fieldValue(values: FormValues, name: string): string | boolean | undefined {
    return Object.hasOwn(values, name) ? values[name] : undefined;
}

/** The values with one field set. */
export function withValue(values: FormValues, name: string, value: string | boolean): FormValues {
    return Object.fromEntries([...Object.entries(values).filter(([key]) => key !== name), [name, value]]);
}

/** The values with one field taken back to untouched (an optional choice tapped again). */
export function withoutValue(values: FormValues, name: string): FormValues {
    return Object.fromEntries(Object.entries(values).filter(([key]) => key !== name));
}

/**
 * A number as typed on a phone: a comma for the decimal point (the decimal pad's in many locales) and a
 * typographic minus are taken; anything else that isn't a number is null.
 */
export function readNumber(text: string): number | null {
    const plain = text.trim().replace(/^[\u2212\u2012\u2013]/, '-');
    const decimal = plain.includes('.') ? plain : plain.replace(',', '.');
    if (!/^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(decimal)) {
        return null;
    }
    const number = Number(decimal);
    return Number.isFinite(number) ? number : null;
}

/** The kinds of field the phone fills in. */
const SHOWN = new Set(['string', 'number', 'integer', 'boolean', 'enum']);

/** Whether the phone can fill the form in: every field a kind it shows, and the whole list sent. */
export function formFillable(form: AskedForm): boolean {
    return !form.more && form.fields.every((field) => SHOWN.has(field.type));
}

/** What a text or number field shows: what was typed, or nothing. */
export function typedText(values: FormValues, name: string): string {
    const value = fieldValue(values, name);
    return typeof value === 'string' ? value : '';
}

/** A field's label: its title, marked when it must be filled in. */
export function fieldLabel(field: AskedField): string {
    return field.required ? field.title : `${field.title} (optional)`;
}

export type FormAnswer =
    | { readonly kind: 'ready'; readonly content: Readonly<Record<string, string | number | boolean>> }
    | { readonly kind: 'missing'; readonly line: string };

/**
 * The form's content as the broker takes it (each field's name to its value), or what is missing.
 * A choice picked is sent as it is, an empty option included. Text is sent as typed, spaces kept: the
 * broker checks lengths and formats. A required text box the person hasn't touched waits for them; one
 * they touched and left empty is an empty answer, sent as "". An optional text box left empty is left
 * out. A number field needs a number.
 */
export function formAnswer(fields: readonly AskedField[], values: FormValues): FormAnswer {
    const content: Record<string, string | number | boolean> = Object.create(null) as Record<
        string,
        string | number | boolean
    >;
    for (const field of fields) {
        const value = fieldValue(values, field.name);
        const numeric = field.type === 'number' || field.type === 'integer';
        // A number box needs digits; an optional text box left empty isn't filled in; a required one
        // touched and left empty answers "" (the broker decides if that's allowed). Choices are as picked.
        const blank =
            value === undefined ||
            (numeric && String(value).trim() === '') ||
            (field.type === 'string' && !field.required && value === '');
        if (blank) {
            if (field.required) {
                return { kind: 'missing', line: `Fill in ${field.title}.` };
            }
            continue;
        }
        if (field.type === 'boolean') {
            content[field.name] = value === true;
        } else if (field.type === 'number' || field.type === 'integer') {
            const number = readNumber(String(value));
            if (number === null || (field.type === 'integer' && !Number.isInteger(number))) {
                return {
                    kind: 'missing',
                    line: `${field.title} must be ${field.type === 'integer' ? 'a whole number' : 'a number'}.`,
                };
            }
            content[field.name] = number;
        } else {
            content[field.name] = String(value);
        }
    }
    return { kind: 'ready', content };
}
