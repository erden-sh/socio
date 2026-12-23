import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import type { Dictionary } from '@socio/i18n/keys';
import type { FilterOp } from '@socio/shared/dataset-query/operators';
import type { FieldDisplay, FieldSettingEntry } from '@socio/shared/dataset-views/contract';
import { WRITE_FIXTURES } from '@socio/shared/dataset-views/fixtures/index';

import { BUNDLED } from '../../src/i18n/bundled';
import { createAppI18n } from '../../src/i18n/instance';
import {
    datasets,
    dataspaceFields,
    dataspaceViews,
    type Line,
    say,
    type Translate,
    type Words,
} from '../../src/i18n/words';
import { personLabel } from '../../src/shell/dataset-pickers';
import { conditionStart, conditionText, OP_LABELS, parseEdit } from '../../src/shell/dataset-view';
import {
    COLOR_LABELS,
    fieldForm,
    fieldFormProblems,
    fieldLine,
    KIND_LABELS,
    missingRequired,
    optionsInUseCopy,
    personRows,
} from '../../src/shell/dataset-writes';

// Mobile i18n wave (socio-130): the rest of the dataset screens. A filter condition in words (the
// Filter tab, a view conflict's comparison) and the operators, a typed value's errors (a row's
// sheet, New row), Field settings (the list and one field: its kinds, colors, the form's problems,
// the options-in-use question), New row's own words and the person picker's notes say every word
// through a line: `app.datasets` keys of their own, the web's `dataspace.views` and `dataspace.fields`
// where the English and its meaning are the same. Names (a field's, an option's, a person's, a
// table's, an extension's) and typed values are data. In en-US the words are unchanged.

const locales = join(import.meta.dirname, '../../../../packages/i18n/locales');
const notesDir = join(import.meta.dirname, '../../../../packages/i18n/notes');
const src = join(import.meta.dirname, '../../src');

const read = (locale: string, ns: string) =>
    JSON.parse(readFileSync(join(locales, locale, `${ns}.json`), 'utf8')) as Dictionary;
const notes = (ns: string) => JSON.parse(readFileSync(join(notesDir, `${ns}.json`), 'utf8')) as Record<string, string>;

function leaves(dictionary: Dictionary, prefix = ''): Map<string, string> {
    const found = new Map<string, string>();
    for (const [key, value] of Object.entries(dictionary)) {
        const at = prefix === '' ? key : `${prefix}.${key}`;
        if (typeof value === 'string') {
            found.set(at, value);
        } else {
            for (const [deep, words] of leaves(value, at)) {
                found.set(deep, words);
            }
        }
    }
    return found;
}

const translate = (locale: string, bundled = BUNDLED): Translate => {
    const { i18n } = createAppI18n(locale, bundled);
    return (key, options) => i18n.t(key, options as never) as unknown as string;
};
const en = translate('en-US');
const sayEn = (line: Line) => (typeof line === 'string' ? line : say(en, line));

const field = (over: Partial<FieldDisplay> & Pick<FieldDisplay, 'field' | 'label' | 'kind'>): FieldDisplay =>
    ({
        editable: true,
        required: false,
        isKey: false,
        missing: false,
        settings: {},
        ...over,
    }) as FieldDisplay;

const ROOM = field({
    field: 'room',
    label: 'Room',
    kind: 'select',
    settings: {
        options: [
            { id: 'opt_a', label: 'Room A', color: 'blue' },
            { id: 'opt_b', label: 'Room B', color: 'red' },
        ],
    },
});
const FIELDS = new Map<string, FieldDisplay>([
    ['room', ROOM],
    ['owner', field({ field: 'owner', label: 'Owner', kind: 'person' })],
    ['due', field({ field: 'due', label: 'Due', kind: 'date' })],
    ['size', field({ field: 'size', label: 'Size', kind: 'number' })],
]);

/** Every operator with the English the phone said before (OP_LABELS). */
const OPS_BEFORE: Readonly<Record<FilterOp, string>> = {
    is: 'is',
    is_not: 'is not',
    contains: 'contains',
    not_contains: 'doesn’t contain',
    starts_with: 'starts with',
    ends_with: 'ends with',
    eq: '=',
    neq: '≠',
    lt: '<',
    lte: '≤',
    gt: '>',
    gte: '≥',
    between: 'is between',
    before: 'is before',
    after: 'is after',
    on_or_before: 'is on or before',
    on_or_after: 'is on or after',
    within: 'is within',
    is_any_of: 'is any of',
    is_none_of: 'is none of',
    has_any_of: 'has any of',
    has_all_of: 'has all of',
    has_none_of: 'has none of',
    is_empty: 'is empty',
    is_not_empty: 'is not empty',
};

const KINDS_BEFORE: Readonly<Record<string, string>> = {
    text: 'Text',
    long_text: 'Long text',
    number: 'Number',
    currency: 'Currency',
    percent: 'Percent',
    checkbox: 'Checkbox',
    date: 'Date',
    datetime: 'Date and time',
    select: 'Select',
    multi_select: 'Multi-select',
    person: 'Person',
    people: 'People',
    file: 'File',
    url: 'URL',
    email: 'Email',
    phone: 'Phone',
    json: 'JSON',
    id: 'ID',
    blob: 'Binary',
};

const COLORS_BEFORE: Readonly<Record<string, string>> = {
    gray: 'Gray',
    blue: 'Blue',
    green: 'Green',
    teal: 'Teal',
    yellow: 'Yellow',
    orange: 'Orange',
    red: 'Red',
    pink: 'Pink',
    purple: 'Purple',
    indigo: 'Indigo',
};

const cond = (f: string, op: FilterOp, value?: unknown) =>
    conditionText({ field: f, op, ...(value === undefined ? {} : { value }) } as never, FIELDS);

/** Every line this wave says, with the English the app said before it. */
const BEFORE: readonly (readonly [Line, string])[] = [
    // A condition in words (shell/dataset-view.ts's conditionText).
    [cond('room', 'is_not', 'opt_b'), 'Room is not Room B'],
    [cond('room', 'is_any_of', ['opt_a', 'opt_b']), 'Room is any of Room A, Room B'],
    [cond('room', 'is_any_of', ['opt_a', 'opt_x', 'opt_b']), 'Room is any of Room A, opt_x, Room B'],
    [cond('room', 'is_any_of', []), 'Room is any of '],
    [cond('room', 'is_empty'), 'Room is empty'],
    [cond('gone', 'contains', 'late'), 'gone contains late'],
    [cond('owner', 'is', { $me: true }), 'Owner is me'],
    [cond('size', 'between', [1, 2500]), 'Size is between 1, 2500'],
    [cond('size', 'gte', 3), 'Size ≥ 3'],
    [cond('due', 'within', { relative: 'past', count: 1, unit: 'day' }), 'Due is within the past 1 day'],
    [cond('due', 'within', { relative: 'next', count: 3, unit: 'week' }), 'Due is within the next 3 weeks'],
    [cond('due', 'within', { relative: 'past', count: 3660, unit: 'day' }), 'Due is within the past 3660 days'],
    ...(['day', 'week', 'month', 'quarter', 'year'] as const).flatMap((unit) =>
        (['past', 'next'] as const).flatMap((relative) => [
            [cond('due', 'within', { relative, count: 1, unit }), `Due is within the ${relative} 1 ${unit}`] as const,
            [cond('due', 'within', { relative, count: 2, unit }), `Due is within the ${relative} 2 ${unit}s`] as const,
        ]),
    ),
    ...(['this', 'previous', 'next'] as const).flatMap((when) =>
        (['week', 'month', 'quarter', 'year'] as const).map(
            (unit) => [cond('due', 'within', { period: `${when}_${unit}` }), `Due is within ${when} ${unit}`] as const,
        ),
    ),
    [cond('due', 'is', { other: 1 }), 'Due is {"other":1}'],
    [conditionStart('Room', OP_LABELS.is_not), 'Room is not'],
    ...Object.entries(OPS_BEFORE).map(([op, words]) => [OP_LABELS[op as FilterOp], words] as const),
    // A typed value's errors (parseEdit).
    [(parseEdit('x', { kind: 'number' }) as { message: Words }).message, 'Type a number.'],
    [
        (parseEdit('2026-02-30', { kind: 'date', time: false }) as { message: Words }).message,
        'Type a date as YYYY-MM-DD.',
    ],
    [
        (parseEdit('soon', { kind: 'date', time: true }) as { message: Words }).message,
        'Type a date and time as YYYY-MM-DD HH:MM.',
    ],
    [
        (parseEdit('x', { kind: 'checkbox' } as never) as { message: Words }).message,
        'This field isn’t edited by typing.',
    ],
    // Field settings' view models (shell/dataset-writes.ts).
    ...Object.entries(KINDS_BEFORE).map(([kind, words]) => [KIND_LABELS[kind]!, words] as const),
    ...Object.entries(COLORS_BEFORE).map(([color, words]) => [COLOR_LABELS[color]!, words] as const),
    // The Fields list (screens/dataset-fields.tsx).
    [datasets('view.field-settings'), 'Field settings'],
    [datasets('fields.intro'), 'Each field’s type and settings, for every view of this table.'],
    [datasets('fields.didnt-load'), 'The fields didn’t load'],
    [datasets('fields.loading'), 'Loading the fields…'],
    [datasets('fields.read-only'), 'Only people who can change this dataset change its fields.'],
    [dataspaceFields('title'), 'Fields'],
    [
        datasets('fields.line', { kind: KIND_LABELS.select!, note: datasets('fields.set-by', { by: 'acme-books' }) }),
        'Select · Set by acme-books',
    ],
    [
        datasets('fields.row-label', { field: 'Status', line: 'Select · The table’s key' }),
        'Status, Select · The table’s key',
    ],
    // One field.
    [datasets('field.title'), 'Field'],
    [datasets('view.saving'), 'Saving…'],
    [dataspaceFields('save'), 'Save'],
    [datasets('field.conflict-title'), 'Changed by someone else'],
    [datasets('view.take-theirs'), 'Take theirs'],
    [dataspaceViews('edit.conflict.keep-mine'), 'Keep mine'],
    [dataspaceViews('cancel'), 'Cancel'],
    [datasets('field.in-use.remove'), 'Remove'],
    [datasets('field.didnt-load'), 'This field didn’t load'],
    [datasets('field.loading'), 'Loading the field…'],
    [datasets('field.gone'), 'This field isn’t in the table any more.'],
    [datasets('field.declared', { by: 'acme-books' }), 'Set by acme-books. Your changes are kept when it updates.'],
    [datasets('field.name'), 'Name'],
    [datasets('field.type'), 'Type'],
    [datasets('field.type-label', { kind: KIND_LABELS.multi_select! }), 'Type, Multi-select'],
    [datasets('field.types', { type: 'TEXT' }), 'Types a TEXT column takes'],
    // The one English change: it said "Types a column column takes".
    [datasets('field.types-untyped'), 'Types this column takes'],
    [dataspaceFields('currency'), 'Currency'],
    [datasets('field.currency-hint'), 'Its ISO 4217 code, like USD or EUR.'],
    [dataspaceFields('cents'), 'Stored in cents'],
    [datasets('field.cents-hint'), 'The column holds whole minor units: 1999 shows as 19.99.'],
    [datasets('field.decimals'), 'Decimal places'],
    [datasets('field.decimals-hint'), 'Leave empty for as many as the value has.'],
    [dataspaceFields('unit'), 'Unit'],
    [datasets('field.unit-hint'), 'Shown after each value, like “kg” or “people”.'],
    [datasets('field.shows'), 'Shows'],
    [dataspaceFields('date'), 'Date'],
    [dataspaceFields('datetime'), 'Date and time'],
    [datasets('field.socios'), 'Socios can be chosen'],
    [datasets('field.socios-hint'), 'Besides people, the workspace’s socios.'],
    [
        datasets('field.column', { column: 'amount', type: 'INTEGER' }),
        'Column amount, INTEGER. Changing the type changes how values show and are edited, never the values themselves.',
    ],
    [
        datasets('field.column-untyped', { column: 'amount' }),
        'Column amount. Changing the type changes how values show and are edited, never the values themselves.',
    ],
    [datasets('field.options'), 'Options'],
    [datasets('field.no-options'), 'No options yet.'],
    [datasets('field.option', { n: 2 }), 'Option 2'],
    [
        datasets('field.color-of', { option: datasets('field.option-unnamed', { n: 3 }), color: COLOR_LABELS.teal! }),
        'Color of option 3, Teal',
    ],
    [datasets('field.color-of', { option: 'Done', color: 'mauve' }), 'Color of Done, mauve'],
    [datasets('field.color'), 'Color'],
    [datasets('field.move-up', { option: 'Done' }), 'Move Done up'],
    [datasets('field.move-up', { option: datasets('field.option-unnamed', { n: 1 }) }), 'Move option 1 up'],
    [datasets('field.remove-option', { option: 'Done' }), 'Remove Done'],
    [dataspaceFields('add-option'), 'Add option'],
    // New row (screens/dataset-new-row.tsx).
    [dataspaceViews('new-row.open'), 'New row'],
    [datasets('new-row.save'), 'Save'],
    [datasets('new-row.fill-in'), 'Fill in the fields marked below.'],
    [dataspaceViews('new-row.required-label', { field: 'Title' }), 'Title (required)'],
    [datasets('new-row.choose-person'), 'Choose a person'],
    [datasets('new-row.choose-people'), 'Choose people'],
    [datasets('new-row.didnt-open'), 'New row didn’t open'],
    [datasets('new-row.opening'), 'Opening the form…'],
    [datasets('new-row.in', { table: 'Bookings' }), 'In Bookings.'],
    [datasets('new-row.in-assigned', { table: 'Bookings' }), 'In Bookings. Its ID is given when it’s saved.'],
    // The person picker.
    [personLabel('Bo', datasets('pickers.deactivated')), 'Bo, Deactivated'],
    [personLabel('u_gone', datasets('pickers.not-in-workspace')), 'u_gone, Not in this workspace'],
];

/** The web's keys this wave says, with their en-US words: dropping one, or its English changing, fails. */
const REUSED_VIEWS: Readonly<Record<string, string>> = {
    ...Object.fromEntries(
        Object.entries(OPS_BEFORE)
            .filter(([op]) => op !== 'not_contains' && op !== 'within')
            .map(([op, words]) => [`ops.${op}`, words]),
    ),
    'cell.unknown-person': 'Unknown person',
    'cell.unknown-option': 'Unknown option',
    'new-row.open': 'New row',
    'new-row.required-label': '{{field}} (required)',
    cancel: 'Cancel',
    'edit.conflict.keep-mine': 'Keep mine',
};
const REUSED_FIELDS: Readonly<Record<string, string>> = {
    ...Object.fromEntries(Object.entries(KINDS_BEFORE).map(([kind, words]) => [`kinds.${kind}`, words])),
    title: 'Fields',
    save: 'Save',
    currency: 'Currency',
    unit: 'Unit',
    cents: 'Stored in cents',
    date: 'Date',
    datetime: 'Date and time',
    'add-option': 'Add option',
};
/** The phone's own keys this wave says on another screen too. */
const REUSED_APP: Readonly<Record<string, string>> = {
    'view.field-settings': 'Field settings',
    'view.saving': 'Saving…',
    'view.take-theirs': 'Take theirs',
};

const statusEntry = (over: Partial<FieldSettingEntry> = {}): FieldSettingEntry =>
    ({
        ...WRITE_FIXTURES.fieldSettingsResponse[0].fields.find((f) => f.field === 'status')!,
        ...over,
    }) as FieldSettingEntry;

describe('the dataset filters, Field settings and New row in en-US', () => {
    it('says every line exactly as before', () => {
        expect(BEFORE.map(([line]) => sayEn(line))).toEqual(BEFORE.map(([, words]) => words));
    });

    it('says the form’s problems, the options-in-use question and a field’s line as before', () => {
        const form = fieldForm(statusEntry());
        const problems = (over: Partial<typeof form>) =>
            Object.fromEntries(Object.entries(fieldFormProblems({ ...form, ...over })).map(([k, v]) => [k, sayEn(v)]));
        expect(problems({ label: ' ', options: [{ id: 'x', label: '', color: 'red' }] })).toEqual({
            label: 'A field needs a name.',
            options: 'Every option needs a name.',
        });
        expect(
            problems({
                label: 'x'.repeat(101),
                options: Array.from({ length: 501 }, (_, i) => ({ id: `o${i}`, label: 'o', color: 'red' })),
            }),
        ).toEqual({ label: 'A name is at most 100 characters.', options: 'A field has at most 500 options.' });
        expect(problems({ kind: 'currency', currency: 'dollars', decimals: '30' })).toEqual({
            currency: 'Use a three-letter currency code, like USD.',
            decimals: 'Use a whole number from 0 to 20.',
        });
        expect(problems({ kind: 'number', unit: 'u'.repeat(33) })).toEqual({
            unit: 'A unit is at most 32 characters.',
        });
        const ask = (inUse: { label: string; rows: number }[]) => {
            const copy = optionsInUseCopy(inUse);
            return [sayEn(copy.title), sayEn(copy.message)];
        };
        expect(ask([{ label: 'Done', rows: 1 }])).toEqual([
            'Remove “Done”?',
            '1 row uses “Done”. It keeps its value, shown as “Unknown option”.',
        ]);
        expect(
            ask([
                { label: 'A', rows: 1200 },
                { label: 'B', rows: 2 },
                { label: 'C', rows: 0 },
            ]),
        ).toEqual([
            'Remove 3 options?',
            '1,202 rows use “A”, “B”, “C”. They keep their values, shown as “Unknown option”.',
        ]);
        const line = (entry: FieldSettingEntry) => {
            const said = fieldLine(entry, true);
            return [sayEn(said.kind), said.note === null ? null : sayEn(said.note)];
        };
        expect(line(statusEntry({ declaredBy: 'plugin:acme-books' }))).toEqual(['Select', 'Set by acme-books']);
        expect(line(statusEntry({ missing: true }))).toEqual(['Select', 'Its column was removed from the table.']);
        expect(line(statusEntry({ kind: 'id', kinds: ['id'], isKey: true }))).toEqual(['ID', 'The table’s key']);
        expect(line(statusEntry({ kind: 'sparkline', kinds: ['sparkline'] }))).toEqual(['sparkline', null]);
    });

    it('says New row’s missing fields and the picker’s rows as before', () => {
        const title = { field: field({ field: 'title', label: 'Title', kind: 'text' }), required: true };
        expect(sayEn(missingRequired([title], {}).title!)).toBe('Title is required.');
        const directory = WRITE_FIXTURES.peopleDirectory[0].people;
        const known = WRITE_FIXTURES.peopleLookup[0].users;
        const rows = (held: string[], query = '') =>
            personRows(directory, held, known, query, sayEn).map((r) => ({
                name: r.name,
                note: r.note === undefined ? undefined : sayEn(r.note),
            }));
        expect(rows(['u_bo'])[0]).toEqual({ name: 'Bo', note: 'Deactivated' });
        expect(rows(['u_gone'])[0]).toEqual({ name: 'Unknown person', note: 'Not in this workspace' });
        // The query matches an unknown person by the name the picker shows.
        expect(rows(['u_gone'], 'unknown')).toEqual([{ name: 'Unknown person', note: 'Not in this workspace' }]);
    });

    it('keeps data as it is, never through a key', () => {
        const hostile = 'A<b & *c_d*';
        const fields = new Map([
            [
                'h',
                field({
                    field: 'h',
                    label: hostile,
                    kind: 'select',
                    settings: { options: [{ id: 'o', label: hostile, color: 'red' }] },
                }),
            ],
        ]);
        expect(sayEn(conditionText({ field: 'h', op: 'is', value: 'o' }, fields))).toBe(`${hostile} is ${hostile}`);
        expect(sayEn(conditionText({ field: 'h', op: 'contains', value: hostile } as never, new Map()))).toBe(
            `h contains ${hostile}`,
        );
        expect(sayEn(datasets('fields.set-by', { by: hostile }))).toBe(`Set by ${hostile}`);
        expect(sayEn(datasets('field.declared', { by: hostile }))).toBe(
            `Set by ${hostile}. Your changes are kept when it updates.`,
        );
        expect(sayEn(datasets('field.types', { type: hostile }))).toBe(`Types a ${hostile} column takes`);
        expect(sayEn(datasets('new-row.in', { table: hostile }))).toBe(`In ${hostile}.`);
        expect(sayEn(datasets('new-row.required', { field: hostile }))).toBe(`${hostile} is required.`);
        expect(sayEn(personLabel(hostile, datasets('pickers.deactivated')))).toBe(`${hostile}, Deactivated`);
        expect(sayEn(optionsInUseCopy([{ label: hostile, rows: 2 }]).title)).toBe(`Remove “${hostile}”?`);
    });
});

describe('the keys of the dataset filters, Field settings and New row', () => {
    it('reuses the web’s keys only where the English is the same, and fails if one goes', () => {
        const views = leaves(read('en-US', 'dataspace.views'));
        for (const [key, words] of Object.entries(REUSED_VIEWS)) {
            expect(views.get(key), `dataspace.views:${key}`).toBe(words);
        }
        const fields = leaves(read('en-US', 'dataspace.fields'));
        for (const [key, words] of Object.entries(REUSED_FIELDS)) {
            expect(fields.get(key), `dataspace.fields:${key}`).toBe(words);
        }
        const app = leaves(read('en-US', 'app.datasets'));
        for (const [key, words] of Object.entries(REUSED_APP)) {
            expect(app.get(key), `app.datasets:${key}`).toBe(words);
        }
    });

    it('names the phone in each reused key’s note', () => {
        for (const [ns, keys] of [
            ['dataspace.views', REUSED_VIEWS],
            ['dataspace.fields', REUSED_FIELDS],
        ] as const) {
            const said = notes(ns);
            for (const key of Object.keys(keys)) {
                expect(said[key], `${ns}:${key}`).toMatch(/phone app/);
            }
        }
        const app = notes('app.datasets');
        expect(app['view.saving']).toMatch(/Field settings and New row/);
        expect(app['view.take-theirs']).toMatch(/field's settings/);
        expect(app['view.field-settings']).toMatch(/title of the screen/);
    });

    it('en-XA: every line is said, with no raw key and no English left', () => {
        const t = translate('en-XA');
        const offenders = BEFORE.map(([line]) => line)
            .filter((line): line is Words => typeof line !== 'string')
            // Symbols and the kinds' acronyms are the same in any language.
            .filter((line) => !['=', '≠', '<', '≤', '>', '≥', 'URL', 'JSON', 'ID'].includes(say(en, line)))
            .filter((line) => {
                const words = say(t, line);
                return (
                    words === say(en, line) ||
                    /\b(?:app\.datasets|dataspace\.(?:views|fields)):/.test(words) ||
                    /\{\{|\}\}/.test(words)
                );
            })
            .map((line) => `${line.key}: ${say(t, line)}`);
        expect(offenders).toEqual([]);
    });

    it('falls back to en-US key by key in a locale that lacks one, never the raw key', () => {
        const SPANISH = {
            'app.datasets': { filter: { condition: '{{field}} {{op}} {{value}}', me: 'yo' } },
            'dataspace.views': { ops: { is: 'es' } },
            'dataspace.fields': { kinds: { select: 'Selección' } },
        };
        const t = translate('es-419', { ...BUNDLED, 'es-419': SPANISH as Record<string, Dictionary> });
        expect(say(t, cond('owner', 'is', { $me: true }) as Words)).toBe('Owner es yo');
        // Missing in es-419: en-US's words, never `app.datasets:…`.
        expect(say(t, cond('owner', 'is_not', { $me: true }) as Words)).toBe('Owner is not yo');
        expect(say(t, cond('due', 'within', { period: 'this_week' }) as Words)).toBe('Due is within this week');
        expect(say(t, KIND_LABELS.select!)).toBe('Selección');
        expect(say(t, KIND_LABELS.number!)).toBe('Number');
        expect(say(t, datasets('new-row.fill-in'))).toBe('Fill in the fields marked below.');
    });
});

describe('the source of the dataset filters, Field settings and New row', () => {
    const withoutComments = (code: string) => code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
    const part = (file: string, from: string, to: string) => {
        const whole = readFileSync(join(src, file), 'utf8');
        const start = whole.indexOf(from);
        const end = whole.indexOf(to, start + from.length);
        expect(start, from).toBeGreaterThanOrEqual(0);
        expect(end, to).toBeGreaterThan(start);
        return withoutComments(whole.slice(start, end));
    };
    const english = (code: string) => [
        ...(code.match(/'[A-Z][a-z]+[ ,.:!?…’][^']*'/g) ?? []),
        ...(code.match(
            /\b(?:label|accessibilityLabel|accessibilityHint|placeholder|title|headline|hint|subtitle)="[^"]*[A-Za-z]{2}[^"]*"/g,
        ) ?? []),
        ...(code.match(/\b(?:label|title|text|message|error|note|accessibilityHint): '[^']*[A-Za-z]{2}[^']*'/g) ?? []),
        ...(code.match(/`[A-Za-z][a-z]* [^`]*\$\{/g) ?? []),
        ...(code.match(/(?<!=)>\s*[A-Z][a-z]+[^<{]*</g) ?? []),
        ...(code.match(/Alert\.alert\(\s*'/g) ?? []),
        ...(code.match(/[:?] '[A-Z][a-z][^']*'/g) ?? []),
    ];

    it('holds no English of its own', () => {
        const parts: Record<string, string> = {
            'screens/dataset-fields.tsx': readFileSync(join(src, 'screens/dataset-fields.tsx'), 'utf8'),
            'screens/dataset-new-row.tsx': readFileSync(join(src, 'screens/dataset-new-row.tsx'), 'utf8'),
            'dataset-view.ts parseEdit': part('shell/dataset-view.ts', 'export function parseEdit(', '\n}\n'),
            'dataset-view.ts operators and conditions': part(
                'shell/dataset-view.ts',
                '/** The operators a field takes',
                '/** The fields a filter, sort or grouping may name',
            ),
            'dataset-writes.ts options in use': part(
                'shell/dataset-writes.ts',
                "/** `options_in_use`'s question",
                '/** A 400',
            ),
            'dataset-writes.ts field settings': part(
                'shell/dataset-writes.ts',
                '// ----- Field settings -----',
                '// ----- Files -----',
            ),
            'dataset-writes.ts missing required': part(
                'shell/dataset-writes.ts',
                'export function missingRequired(',
                '\n}\n',
            ),
        };
        for (const [name, code] of Object.entries(parts)) {
            expect(english(withoutComments(code)), name).toEqual([]);
        }
    });
});
