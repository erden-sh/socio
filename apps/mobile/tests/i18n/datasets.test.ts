import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import type { Dictionary } from '@socio/i18n/keys';

import { BUNDLED } from '../../src/i18n/bundled';
import { createAppI18n } from '../../src/i18n/instance';
import { datasets, DATASETS, say, type Translate, type Words } from '../../src/i18n/words';
import { OPEN_ON_WEB, unavailableCopy } from '../../src/shell/dataset-reads';

// A dataset view's list and board layouts, the board's Move to sheet and a view that opens on the web
// (CB-469 wave B), and its calendar and gallery (wave C), say every line through `app.datasets`. As in the other waves the tests run under
// Node: the lines are said through the app's own i18next instance, and the screens' source for those
// parts is read for English left in it. The rest of the dataset screens are a later i18n wave.

const locales = join(import.meta.dirname, '../../../../packages/i18n/locales');
const src = join(import.meta.dirname, '../../src');

const read = (locale: string, ns: string) =>
    JSON.parse(readFileSync(join(locales, locale, `${ns}.json`), 'utf8')) as Dictionary;

/** Every leaf of a dictionary, as its dotted key. */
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

const ENGLISH = leaves(read('en-US', DATASETS));

const PLURALS = new Set(['zero', 'one', 'two', 'few', 'many', 'other']);

/** Values for any key's variables: names as data, counts as numbers. */
const VALUES: Record<string, string | number> = {
    column: 'In progress',
    card: 'Ada’s booking 12',
    day: 'Wednesday, Nov 25',
    shown: 50,
    count: 2,
    space: 'Roadmap',
    name: 'Ada',
    where: 'In Roadmap',
    owner: 'Ada’s',
    tables: '3 tables',
    rows: '120 rows',
    field: 'Owner',
    date: 'Nov 25, 2026',
    query: 'ad',
    theirs: 'Room A',
    mine: 'Room B',
    note: 'Filter set in a newer version',
    part: 'Sort',
    left: 'Room is Room A',
    right: 'Size > 2',
    width: '240',
    entry: 'Shown',
    why: 'Couldn’t reach the server.',
    at: Date.UTC(2026, 11, 2, 15, 4),
    total: 140000,
    limit: 100000,
    op: 'is not',
    value: 'Room B',
    kind: 'Select',
    line: 'Select · Set by Bookings',
    by: 'Bookings',
    type: 'INTEGER',
    n: 2,
    option: 'Done',
    color: 'Blue',
    min: 0,
    max: 100,
    names: '“Done”',
    unknown: 'Unknown option',
    table: 'Bookings',
};

/** A leaf key as a line: its base, and a count when it is a plural form. */
function lineOf(leaf: string): Words {
    const [base = '', ...rest] = leaf.split('_');
    const plural = rest.length > 0 && PLURALS.has(rest.at(-1)!) ? rest.pop() : undefined;
    const values: Record<string, string | number> = { ...VALUES };
    if (plural !== undefined) {
        values.count = plural === 'one' ? 1 : 60;
    }
    return { key: `${DATASETS}:${base}`, values };
}

/** What the open-on-web screen says, for every reason it shows. */
const SURFACES: readonly Words[] = [
    OPEN_ON_WEB,
    ...(['table', 'list', 'board', 'calendar', 'gallery', 'timeline'] as const).flatMap((layout) => {
        const copy = unavailableCopy('layout', layout);
        return [copy.headline, copy.line];
    }),
    unavailableCopy('analytical', 'table').line,
];

/** Every leaf key, as a line, so a key only a screen names is said too. */
const EVERY_KEY: readonly Words[] = [...ENGLISH.keys()].map(lineOf);

const translate = (locale: string, bundled = BUNDLED): Translate => {
    const { i18n } = createAppI18n(locale, bundled);
    return (key, options) => i18n.t(key, options as never) as unknown as string;
};
const en = translate('en-US');

describe('the dataset views in another language', () => {
    // en-XA is made from en-US, so every line said in it shows whether it went through a key: a line
    // left in English, a raw key or an unfilled variable would show plain.
    const t = translate('en-XA');
    it('en-XA: every line is said, with no raw key and no English left', () => {
        const offenders: string[] = [];
        for (const line of [...SURFACES, ...EVERY_KEY]) {
            const english = say(en, line);
            const words = say(t, line);
            const raw = words.includes(`${DATASETS}:`) || words.includes(line.key);
            const left = !words.startsWith('[') || words === english;
            const unfilled = /\{\{|\}\}/.test(words);
            if (raw || left || unfilled) {
                offenders.push(`${line.key} ${JSON.stringify(line.values ?? {})}: ${words}`);
            }
        }
        expect(offenders).toEqual([]);
        expect(EVERY_KEY.length).toBeGreaterThan(25);
    });

    it('says the board’s lines with their names and counts', () => {
        expect(say(en, datasets('board.column', { column: 'Roof', count: 1 }))).toBe('Roof, 1 card');
        expect(say(en, datasets('board.column-hidden', { column: 'Roof', count: 1200 }))).toBe(
            'Roof, 1,200 cards, hidden',
        );
        expect(say(en, datasets('board.shown', { shown: 50, count: 60 }))).toBe('50 of 60 cards');
        expect(say(en, datasets('board.move-card', { card: 'Ada’s booking 12' }))).toBe(
            'Move Ada’s booking 12 to another column',
        );
        expect(say(en, datasets('board.move'))).toBe('Move to…');
        expect(say(en, datasets('board.move-title'))).toBe('Move to');
        expect(say(en, datasets('rows.empty'))).toBe('No rows match this view.');
    });

    it('says the calendar’s lines with their days and counts', () => {
        expect(say(en, datasets('calendar.day-entries', { day: 'Wednesday, Nov 25', count: 1 }))).toBe(
            'Wednesday, Nov 25, 1 entry',
        );
        expect(say(en, datasets('calendar.day-entries', { day: 'Wednesday, Nov 25', count: 9 }))).toBe(
            'Wednesday, Nov 25, 9 entries',
        );
        expect(say(en, datasets('calendar.more', { count: 1200 }))).toBe('+1,200');
        expect(say(en, datasets('calendar.previous-month'))).toBe('Previous month');
        expect(say(en, datasets('calendar.next-agenda'))).toBe('Next 30 days');
        expect(say(en, datasets('calendar.today'))).toBe('Today');
    });
});

/** A sparse es-419, as an exported translation might be, built here: the repository has none yet. */
const SPARSE_SPANISH = {
    [DATASETS]: { web: { open: 'Abrir en la web' }, board: { 'move-title': 'Mover a' } },
};

describe('a key a language lacks', () => {
    it('falls back to en-US’s words, never the key', () => {
        const t = translate('es-419', { ...BUNDLED, 'es-419': SPARSE_SPANISH as Record<string, Dictionary> });
        expect(say(t, OPEN_ON_WEB)).toBe('Abrir en la web');
        expect(say(t, datasets('board.move-title'))).toBe('Mover a');
        expect(say(t, unavailableCopy('layout', 'calendar').headline)).toBe('Open this view on the web');
        expect(say(t, datasets('board.shown', { shown: 50, count: 60 }))).toBe('50 of 60 cards');
    });
});

/**
 * The parts of the dataset screens this namespace covers: the list, board, calendar and gallery layouts,
 * Move to, open on the web.
 */
const PARTS: readonly { file: string; from: string; to: string }[] = [
    { file: 'screens/dataset-layouts.tsx', from: 'export function RowCardView(', to: '// ----- Table -----' },
    { file: 'screens/dataset-layouts.tsx', from: '/** The column chips:', to: '// ----- Calendar -----' },
    {
        file: 'screens/dataset-layouts.tsx',
        from: '// ----- Calendar -----',
        to: 'testID={`dataset-calendar-agenda-${d}`}',
    },
    { file: 'screens/dataset-view.tsx', from: "case 'calendar': {", to: '        default:' },
    { file: 'screens/dataset-view.tsx', from: 'function MoveColumns(', to: '/** Under the rows:' },
    {
        file: 'screens/dataset-view.tsx',
        from: 'read.unavailable !== null && list !== null ? (',
        to: "say(datasets('view.opening'))",
    },
    // The view's screen, its sheets and the conflict sheet (#345).
    { file: 'screens/dataset-view.tsx', from: 'function DatasetView(', to: 'function wordError(' },
    { file: 'screens/dataset-view.tsx', from: 'function PageFooter(', to: '\n}\n' },
    { file: 'screens/dataset-sheets.tsx', from: 'export function ChoiceRows(', to: '\nexport function OptionPicker(' },
    { file: 'screens/dataset-sheets.tsx', from: 'export function OptionPicker(', to: '\n}\n' },
    { file: 'screens/dataset-conflicts.tsx', from: 'export function ViewConflictBody(', to: '\n}\n\nexport' },
    { file: 'screens/dataset-conflicts.tsx', from: 'export function SaveAsNewBody(', to: '\n}\n' },
    // Field settings and New row (socio-130).
    { file: 'screens/dataset-fields.tsx', from: 'function DatasetFields(', to: '\nfunction SwitchRow(' },
    { file: 'screens/dataset-fields.tsx', from: 'function OptionsEditor(', to: '\n}\n' },
    { file: 'screens/dataset-new-row.tsx', from: 'function DatasetNewRow(', to: '\n}\n' },
    // The date field the row sheet, New row and the dashboards share (socio-143).
    { file: 'screens/dataset-date-field.tsx', from: 'export function DateField(', to: '\n}\n' },
];

const withoutComments = (code: string) => code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

describe('the dataset views’ source', () => {
    it('keeps no English of its own in the list, the board, the calendar, the gallery, Move to and open on the web', () => {
        const offenders: string[] = [];
        for (const part of PARTS) {
            const whole = readFileSync(join(src, part.file), 'utf8');
            const start = whole.indexOf(part.from);
            const end = whole.indexOf(part.to, start);
            expect(start, part.from).toBeGreaterThanOrEqual(0);
            expect(end, part.to).toBeGreaterThan(start);
            const code = withoutComments(whole.slice(start, end));
            const patterns = [
                /\b(?:label|accessibilityLabel|accessibilityHint|hint|placeholder|title|headline|line|subtitle|error|empty)="[^"]*[A-Za-z]{2}[^"]*"/g,
                /\b(?:label|title|text|headline|placeholder|accessibilityHint|accessibilityLabel): '[^']*[A-Za-z]{2}[^']*'/g,
                />\s*[A-Z][a-z][^<>{}();=]*</g,
                /`[A-Z][a-z]+ [^`]*\$\{/g,
                /\{'[^']*[A-Za-z]{2}[^']*'\}/g,
                /\? '[A-Z][a-z][^']*' :/g,
                /Alert\.alert\(\s*'/g,
            ];
            for (const pattern of patterns) {
                for (const match of code.matchAll(pattern)) {
                    offenders.push(`${part.file}: ${match[0].trim()}`);
                }
            }
        }
        expect(offenders).toEqual([]);
    });

    it('names only keys en-US has', () => {
        const files: string[] = [];
        const walk = (dir: string) => {
            for (const entry of readdirSync(dir, { withFileTypes: true })) {
                const at = join(dir, entry.name);
                if (entry.isDirectory()) {
                    walk(at);
                } else if (/\.tsx?$/.test(entry.name)) {
                    files.push(at);
                }
            }
        };
        walk(src);
        const named = new Set<string>();
        for (const file of files) {
            const code = readFileSync(file, 'utf8');
            for (const match of code.matchAll(/\bdatasets\(\s*'([^']+)'/g)) {
                named.add(match[1]!);
            }
            // A key chosen by a ternary, datasets(x === 'y' ? 'a' : 'b'), or from a table: in a file that
            // says this namespace, every literal shaped as one of its keys.
            if (/\bdatasets\b/.test(code)) {
                // A literal straight inside another call (`dataspaceViews('conflict.part')`) is that call's.
                for (const match of code.matchAll(
                    /(?<!\w\(\s*)'((?:web|rows|board|calendar|view|export|options|record|conflict|save-new|reads|footer|table-note|list|writes|filter|edit|fields|field|new-row|date-field)(?:\.[a-z-]+)+)'/g,
                )) {
                    named.add(match[1]!);
                }
            }
        }
        expect(named.size).toBeGreaterThan(20);
        const missing = [...named].filter(
            (key) => !ENGLISH.has(key) && ![...ENGLISH.keys()].some((leaf) => leaf.startsWith(`${key}_`)),
        );
        expect(missing).toEqual([]);
        // And every key en-US has is named somewhere: none left over.
        // A plural's forms, and the intro's `_owner` context, are named by their base.
        const unused = [...ENGLISH.keys()].filter((leaf) => !named.has(leaf.replace(/_(?:one|other|owner)$/, '')));
        expect(unused).toEqual([]);
    });
});
