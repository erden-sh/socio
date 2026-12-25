import { describe, expect, it } from 'vitest';

import {
    fieldLabel,
    formAnswer,
    formFillable,
    readNumber,
    typedText,
    withoutValue,
    withValue,
} from '../../src/factory/form-view';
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
        // Touched and left empty (or spaces), a required text box answers as typed: the broker checks it.
        expect(formAnswer([fields[0]!], { folder: '' })).toEqual({ kind: 'ready', content: { folder: '' } });
        expect(formAnswer([fields[0]!], { folder: '  ' })).toEqual({ kind: 'ready', content: { folder: '  ' } });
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

    it('takes negative numbers and a comma for the decimal point (Sol r1 on #462)', () => {
        expect(readNumber('-3')).toBe(-3);
        expect(readNumber('\u22122')).toBe(-2);
        expect(readNumber(' 1,5 ')).toBe(1.5);
        expect(readNumber('1.5')).toBe(1.5);
        expect(readNumber('1,000.5')).toBeNull();
        expect(readNumber('')).toBeNull();
        expect(readNumber('1e3')).toBe(1000);
        expect(formAnswer([field('count', 'integer')], { count: '-4' })).toEqual({
            kind: 'ready',
            content: { count: -4 },
        });
        expect(formAnswer([field('ratio', 'number')], { ratio: '0,25' })).toEqual({
            kind: 'ready',
            content: { ratio: 0.25 },
        });
    });

    it("sends a choice of '' as picked, required or not", () => {
        const fields = [field('mode', 'enum', true, ['', 'full']), field('tier', 'enum', false, ['', 'gold'])];
        expect(formAnswer(fields, { mode: '', tier: '' })).toEqual({ kind: 'ready', content: { mode: '', tier: '' } });
        // A number box left empty is still missing.
        expect(formAnswer([field('count', 'integer', true)], { count: ' ' })).toEqual({
            kind: 'missing',
            line: 'Fill in Count.',
        });
        expect(formAnswer(fields, {})).toEqual({ kind: 'missing', line: 'Fill in Mode.' });
    });

    it("reads field names such as constructor and __proto__ as the form's own, and sends them", () => {
        const fields = [field('constructor', 'string', true), field('__proto__', 'string')];
        expect(formAnswer(fields, {})).toEqual({ kind: 'missing', line: 'Fill in Constructor.' });
        expect(typedText({}, 'constructor')).toBe('');
        const values = withValue(withValue({}, 'constructor', 'a'), '__proto__', 'b');
        const answer = formAnswer(fields, values);
        expect(answer.kind).toBe('ready');
        const content = answer.kind === 'ready' ? answer.content : {};
        expect(Object.keys(content)).toEqual(['constructor', '__proto__']);
        expect(JSON.parse(JSON.stringify(content))).toEqual(JSON.parse('{"constructor":"a","__proto__":"b"}'));
        expect(Object.keys(withoutValue(values, '__proto__'))).toEqual(['constructor']);
    });
});
