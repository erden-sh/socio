import { describe, expect, it } from 'vitest';

import { fieldLabel, formAnswer, formFillable, typedText } from '../../src/factory/form-view';
import type { AskedField, AskedForm } from '../../src/net/factory/waiting';

// An MCP form as the phone fills it in: which forms it can, and the content it sends (the broker's
// checkContent in factory/agent/src/elicit.ts checks the rest).

const field = (name: string, type: string, required = false, options: string[] | null = null): AskedField => ({
    name,
    type,
    title: name.charAt(0).toUpperCase() + name.slice(1),
    required,
    options,
});
const form = (fields: AskedField[], more = false): AskedForm => ({ message: 'Fill this in', fields, more });

describe('an MCP form on the phone', () => {
    it('fills in text, numbers, yes or no and a choice, and leaves the rest to the terminal', () => {
        const kinds = ['string', 'number', 'integer', 'boolean', 'enum'].map((type) => field(type, type));
        expect(formFillable(form(kinds))).toBe(true);
        expect(formFillable(form([...kinds, field('list', 'unsupported')]))).toBe(false);
        // The broker cut the list: the phone can't send the whole form.
        expect(formFillable(form(kinds, true))).toBe(false);
    });

    it('marks optional fields and shows only typed text in a field', () => {
        expect(fieldLabel(field('folder', 'string', true))).toBe('Folder');
        expect(fieldLabel(field('note', 'string'))).toBe('Note (optional)');
        expect(typedText({ folder: 'docs', rebuild: true }, 'folder')).toBe('docs');
        expect(typedText({ folder: 'docs', rebuild: true }, 'rebuild')).toBe('');
    });

    it('sends each field by name, leaves untouched and blank optional fields out, and waits for required ones', () => {
        const fields = [
            field('folder', 'string', true),
            field('note', 'string'),
            field('count', 'integer'),
            field('ratio', 'number'),
            field('rebuild', 'boolean'),
            field('mode', 'enum', false, ['fast', 'full']),
        ];
        expect(formAnswer(fields, {})).toEqual({ kind: 'missing', line: 'Fill in Folder.' });
        expect(formAnswer(fields, { folder: '   ' })).toEqual({ kind: 'missing', line: 'Fill in Folder.' });
        expect(
            formAnswer(fields, { folder: 'docs', note: '', count: ' 3 ', ratio: '0.5', rebuild: false, mode: 'full' }),
        ).toEqual({ kind: 'ready', content: { folder: 'docs', count: 3, ratio: 0.5, rebuild: false, mode: 'full' } });
    });

    it('refuses a number that is not one, and a whole number with a fraction', () => {
        expect(formAnswer([field('count', 'integer')], { count: '2.5' })).toEqual({
            kind: 'missing',
            line: 'Count must be a whole number.',
        });
        expect(formAnswer([field('ratio', 'number')], { ratio: 'half' })).toEqual({
            kind: 'missing',
            line: 'Ratio must be a number.',
        });
    });
});
