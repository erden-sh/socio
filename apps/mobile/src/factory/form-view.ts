import type { AskedField, AskedForm } from '../net/factory/waiting';

// An MCP server's form (an Elicitation in an interactive session) as the phone fills it in, without
// React Native, so Node tests hold it. The broker sends the form's fields in schema order; the phone
// fills in text, numbers, yes/no and a choice from a list. A form with a field of any other kind, or
// one the broker cut short, is filled in at the terminal. The broker checks the answer against the
// whole schema (lengths, formats, ranges) and says why it refuses, so the phone checks only what it
// must to build the answer: required fields filled in, numbers that are numbers.

/** What the person has put in each field so far: text as typed, a yes/no, or a choice; absent when untouched. */
export type FormValues = Readonly<Record<string, string | boolean>>;

/** The kinds of field the phone fills in. */
const SHOWN = new Set(['string', 'number', 'integer', 'boolean', 'enum']);

/** Whether the phone can fill the form in: every field a kind it shows, and the whole list sent. */
export function formFillable(form: AskedForm): boolean {
    return !form.more && form.fields.every((field) => SHOWN.has(field.type));
}

/** What a text or number field shows: what was typed, or nothing. */
export function typedText(values: FormValues, name: string): string {
    const value = values[name];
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
 * Untouched and empty fields are left out: absent is not the same as empty, and an optional field
 * left blank is not filled in.
 */
export function formAnswer(fields: readonly AskedField[], values: FormValues): FormAnswer {
    const content: Record<string, string | number | boolean> = {};
    for (const field of fields) {
        const value = values[field.name];
        const blank = value === undefined || (typeof value === 'string' && value.trim() === '');
        if (blank) {
            if (field.required) {
                return { kind: 'missing', line: `Fill in ${field.title}.` };
            }
            continue;
        }
        if (field.type === 'boolean') {
            content[field.name] = value === true;
        } else if (field.type === 'number' || field.type === 'integer') {
            const number = Number(String(value).trim());
            if (!Number.isFinite(number) || (field.type === 'integer' && !Number.isInteger(number))) {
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
