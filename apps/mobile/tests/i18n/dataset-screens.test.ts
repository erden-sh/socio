import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import type { Dictionary } from '@socio/i18n/keys';
import type { SpaceDatasetItem } from '@socio/shared/spaces/space-items';

import { BUNDLED } from '../../src/i18n/bundled';
import { createAppI18n } from '../../src/i18n/instance';
import { DATASETS, datasets, type Line, PAGES, say, type Translate, type Words } from '../../src/i18n/words';
import {
    ADD_FILE,
    ADD_FILE_TITLE,
    addFileLabel,
    FILE_NOT_AVAILABLE,
    LOADING_PEOPLE,
    NO_FILES,
    NO_ONE_YET,
    noOneMatches,
    PICK_CHOICES,
    PICKER_DONE,
    personLabel,
    REMOVES_THEM,
    removeFileLabel,
    SEARCH_PEOPLE,
    searchPeopleLabel,
    UPLOAD_COPY,
    UPLOADING,
} from '../../src/shell/dataset-pickers';
import {
    DATASET_MISSING,
    DATASET_MISSING_LINE,
    datasetScreen,
    moveRefusalLine,
    OPENS_TABLE,
    OPENS_VIEW,
} from '../../src/shell/space-items';
import { FILE_UPLOAD_COPY, SAVED_TO_FILES_NOTE } from '../../src/sync/upload-file';

// Mobile i18n wave: datasets and attachments. A dataset's screen (its title, the line under it, its
// tables and the plugin's note), a refused Move (by the refusal's code), a dataset row's person and
// file pickers, and the page uploads' refusals and "Saved to your Files" say every word through a
// line: `app.datasets` (`screen.*`, `move.refused.*`, `pickers.*`) and `app.pages` (`uploads.*`)
// keys, or the app's own where the English and its meaning are the same. A dataset's, a Space's,
// a socio's, a plugin's, a field's and a file's names are data. In en-US the words are unchanged.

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

const translate = (locale: string, bundled = BUNDLED): Translate => {
    const { i18n } = createAppI18n(locale, bundled);
    return (key, options) => i18n.t(key, options as never) as unknown as string;
};
const en = translate('en-US');
const sayEn = (line: Line) => (typeof line === 'string' ? line : say(en, line));

const dataset = (extra: Partial<SpaceDatasetItem> = {}): SpaceDatasetItem =>
    ({
        kind: 'dataset',
        id: 'ds1',
        title: 'Bookings',
        parentId: null,
        position: '1',
        version: 'v1',
        tables: [{ name: 'bookings', title: 'Bookings', rows: 1200, analytical: false }],
        ...extra,
    }) as SpaceDatasetItem;

const TWO_TABLES = {
    tables: [
        { name: 'bookings', title: 'Bookings', rows: 1, analytical: false },
        { name: 'facts', title: '', rows: 1200, analytical: true },
        { name: 'cube', title: 'Cube', rows: null, analytical: true },
        { name: 'draft', title: 'Draft', rows: null, analytical: false },
    ],
};

const inOps = datasetScreen(dataset({ ...TWO_TABLES, socio: { id: 's1', name: 'Scout' } }), 'Ops');
const privateOne = datasetScreen(dataset({ title: '  ', socio: { id: 's1', name: null } }), null);
const plugged = datasetScreen(dataset({ plugin: { id: 'ev', name: 'Events' } } as Partial<SpaceDatasetItem>), 'Ops');

/** Every line this wave says, with the English the app said before it. */
const BEFORE: readonly (readonly [Line, string])[] = [
    // A dataset's screen (shell/space-items.ts's `datasetScreen`, screens/dataset.tsx).
    [inOps.title, 'Bookings'],
    [inOps.intro, 'In Ops · Scout’s · 4 tables'],
    [inOps.tables[0]!.line!, '1 row'],
    [inOps.tables[1]!.line!, '1,200 rows · Analytical'],
    [inOps.tables[2]!.line!, 'Analytical'],
    [privateOne.title, 'Untitled dataset'],
    [privateOne.intro, 'Private · A socio’s · 1,200 rows'],
    [plugged.intro, 'In Ops · 1,200 rows'],
    [plugged.note!, 'Written by Events: read-only to people while it writes it.'],
    [datasetScreen(dataset({ tables: [] }), null).intro, 'Private · 0 tables'],
    [datasetScreen(dataset({ tables: [{ ...TWO_TABLES.tables[3]! }] }), null).intro, 'Private · 1 table'],
    // F8: its owner's dataset in a Space they can no longer open (new: the phone said nothing before).
    [datasetScreen(dataset({ tables: [] }), { hidden: true }).intro, 'In a Space you can’t open · 0 tables'],
    [DATASET_MISSING, 'This dataset isn’t here'],
    [DATASET_MISSING_LINE, 'Open it from its Space, or from Private on the Spaces.'],
    [OPENS_TABLE, 'Opens its last view'],
    [OPENS_VIEW, 'Opens the view'],
    // A refused Move, by code: the server's own en-US words, and the phone's for a 404 and no answer.
    [
        moveRefusalLine({ status: 403, code: 'dataspace.space_place_refused' })!,
        'Only this Space’s editors can add to it.',
    ],
    [moveRefusalLine({ status: 403, code: null })!, 'Only this Space’s editors can add to it.'],
    [moveRefusalLine({ status: 404, code: 'dataspace.space_not_found' })!, 'Space not found.'],
    [moveRefusalLine({ status: 404, code: 'dataspace.page_not_in_space' })!, 'That page isn’t in this Space.'],
    [moveRefusalLine({ status: 404, code: 'dataspace.dataset_not_found' })!, 'Dataset not found.'],
    [moveRefusalLine({ status: 404, code: 'something_new' })!, 'That dataset or page isn’t there any more.'],
    [moveRefusalLine({ status: null, code: null })!, 'Couldn’t reach the server. Try again when you’re online.'],
    // A dataset row's pickers (screens/dataset-pickers.tsx).
    [searchPeopleLabel('Owner'), 'Search people for Owner'],
    [SEARCH_PEOPLE, 'Search people'],
    [LOADING_PEOPLE, 'Loading people…'],
    [NO_ONE_YET, 'No one to choose yet.'],
    [noOneMatches('ad'), 'No one matches “ad”.'],
    [REMOVES_THEM, 'Removes them'],
    // The person picker's notes (socio-130).
    [datasets('pickers.deactivated'), 'Deactivated'],
    [datasets('pickers.not-in-workspace'), 'Not in this workspace'],
    [personLabel('Bo', datasets('pickers.deactivated')), 'Bo, Deactivated'],
    [PICKER_DONE, 'Done'],
    [NO_FILES, 'No files'],
    [FILE_NOT_AVAILABLE, 'File not available'],
    [removeFileLabel('report.pdf'), 'Remove report.pdf'],
    [addFileLabel('Receipts'), 'Add a file to Receipts'],
    [ADD_FILE_TITLE, 'Add a file'],
    [ADD_FILE, 'Add file'],
    [UPLOADING, 'Uploading…'],
    [UPLOAD_COPY.denied, 'Socio can’t use the camera. Allow it in Settings to take a photo.'],
    [UPLOAD_COPY.failed, 'That didn’t open. Try again.'],
    ...PICK_CHOICES.map((choice, at) => [choice.label, ['Photos', 'Camera', 'Files'][at]!] as const),
    // The page uploads' refusals (covers and pasted images) and their note.
    [FILE_UPLOAD_COPY['too-large'], 'Images can be at most 5 MB.'],
    [FILE_UPLOAD_COPY.type, 'Use a PNG, JPEG or WebP image.'],
    [FILE_UPLOAD_COPY.refused, 'The image couldn’t be uploaded.'],
    [FILE_UPLOAD_COPY['bad-answer'], 'The image couldn’t be uploaded.'],
    [FILE_UPLOAD_COPY.missing, 'The image is no longer on this phone.'],
    [FILE_UPLOAD_COPY.empty, 'The image is empty.'],
    [FILE_UPLOAD_COPY['copy-failed'], 'The image couldn’t be saved on this phone.'],
    [FILE_UPLOAD_COPY['read-only'], 'Update Socio to add images here.'],
    [SAVED_TO_FILES_NOTE, 'Saved to your Files'],
];

/** Every line of BEFORE that is a key, with its nested lines (a table's rows, a socio's name). */
function everyLine(): Words[] {
    const found: Words[] = [];
    const visit = (line: Line | readonly (string | Words)[] | number) => {
        if (typeof line === 'string' || typeof line === 'number') {
            return;
        }
        if (Array.isArray(line)) {
            line.forEach(visit);
            return;
        }
        const words = line as Words;
        found.push(words);
        Object.values(words.values ?? {}).forEach(visit);
    };
    BEFORE.forEach(([line]) => visit(line));
    return found;
}

/** The app's own keys the wave says, with their en-US words: dropping one fails. */
const REUSED: Readonly<Record<string, string>> = {
    'app.chat:attach.photos': 'Photos',
    'app.chat:attach.camera': 'Camera',
    'app.chat:attach.files': 'Files',
    'app.chat:attach.camera-denied': 'Socio can’t use the camera. Allow it in Settings to take a photo.',
    'app.chat:attach.pick-failed': 'That didn’t open. Try again.',
    'app.chat:attach.remove-label': 'Remove {{name}}',
    'app.rooms:new.search-people': 'Search people',
    'app.rooms:new.loading-people': 'Loading people…',
    'app.shell:actions.done': 'Done',
    'app.spaces:private.title': 'Private',
    'app.spaces:items.socio': 'A socio’s',
    'app.spaces:items.untitled-dataset': 'Untitled dataset',
    'app.spaces:items.tables_one': '{{count, number}} table',
    'app.spaces:items.tables_other': '{{count, number}} tables',
    'app.spaces:items.rows_one': '{{count, number}} row',
    'app.spaces:items.rows_other': '{{count, number}} rows',
};

/** This wave's own keys: their prefixes. */
const OWN = [`${DATASETS}:screen.`, `${DATASETS}:move.refused.`, `${DATASETS}:pickers.`, `${PAGES}:uploads.`];
const isOwn = (key: string) => OWN.some((prefix) => key.startsWith(prefix));

describe('datasets and attachments in en-US', () => {
    it('says every line exactly as before', () => {
        expect(BEFORE.map(([line]) => sayEn(line))).toEqual(BEFORE.map(([, words]) => words));
    });

    it('says a table’s label as its parts joined, and has no reason for a refusal it doesn’t know', () => {
        expect(inOps.tables.map((table) => table.accessibilityLabel.map(sayEn).join(', '))).toEqual([
            'Bookings, 1 row',
            'facts, 1,200 rows · Analytical',
            'Cube, Analytical',
            'Draft',
        ]);
        expect(inOps.tables[3]!.line).toBeNull();
        expect(plugged.note).not.toBeNull();
        expect(inOps.note).toBeNull();
        // A 400 the phone never causes, and a 403 with a code of its own: the alert's title alone.
        expect(moveRefusalLine({ status: 400, code: 'dataspace.space_first' })).toBeNull();
        expect(moveRefusalLine({ status: 403, code: 'dataspace.not_yours' })).toBeNull();
        expect(moveRefusalLine({ status: 500, code: null })).toBeNull();
        // A code shaped as an object's own property is still no code of ours.
        expect(sayEn(moveRefusalLine({ status: 404, code: 'constructor' })!)).toBe(
            'That dataset or page isn’t there any more.',
        );
    });

    it('keeps data as it is, never through a key', () => {
        const hostile = 'A<b & *c_d*';
        const view = datasetScreen(
            dataset({
                title: hostile,
                tables: [{ name: 't', title: hostile, rows: 2, analytical: false }],
                socio: { id: 's1', name: hostile },
                plugin: { id: 'p', name: hostile },
            } as Partial<SpaceDatasetItem>),
            hostile,
        );
        expect(sayEn(view.title)).toBe(hostile);
        expect(sayEn(view.intro)).toBe(`In ${hostile} · ${hostile}’s · 2 rows`);
        expect(sayEn(view.note!)).toBe(`Written by ${hostile}: read-only to people while it writes it.`);
        expect(view.tables[0]!.accessibilityLabel.map(sayEn).join(', ')).toBe(`${hostile}, 2 rows`);
        expect(sayEn(searchPeopleLabel(hostile))).toBe(`Search people for ${hostile}`);
        expect(sayEn(noOneMatches(hostile))).toBe(`No one matches “${hostile}”.`);
        expect(sayEn(removeFileLabel(hostile))).toBe(`Remove ${hostile}`);
        expect(sayEn(addFileLabel(hostile))).toBe(`Add a file to ${hostile}`);
    });
});

describe('the keys of datasets and attachments', () => {
    it('says every key of its own, and every other key it says is pinned', () => {
        const said = new Set(everyLine().map((line) => line.key));
        const own = [
            ...[...leaves(read('en-US', DATASETS)).keys()].map((key) => `${DATASETS}:${key}`),
            ...[...leaves(read('en-US', PAGES)).keys()].map((key) => `${PAGES}:${key}`),
        ]
            .filter(isOwn)
            .map((key) => key.replace(/_(?:one|other|owner)$/, ''));
        expect([...said].filter(isOwn).sort()).toEqual([...new Set(own)].sort());
        const reusedBases = new Set(Object.keys(REUSED).map((key) => key.replace(/_(?:one|other)$/, '')));
        expect([...said].filter((key) => !isOwn(key)).sort()).toEqual([...reusedBases].sort());
    });

    it('reuses the app’s keys only where the English is the same, and fails if one goes', () => {
        for (const [key, words] of Object.entries(REUSED)) {
            const [ns, path] = key.split(':') as [string, string];
            expect(leaves(read('en-US', ns)).get(path), key).toBe(words);
        }
    });

    it('notes every key of its own, and names datasets in each reused key’s note', () => {
        const notes = (ns: string) =>
            JSON.parse(readFileSync(join(locales, '../notes', `${ns}.json`), 'utf8')) as Record<string, string>;
        for (const ns of [DATASETS, PAGES]) {
            const noted = notes(ns);
            for (const key of leaves(read('en-US', ns)).keys()) {
                if (isOwn(`${ns}:${key}`)) {
                    expect(noted[key.replace(/_(?:one|other|owner)$/, '')], key).toMatch(/\w/);
                }
            }
        }
        for (const key of Object.keys(REUSED)) {
            const [ns, path] = key.split(':') as [string, string];
            expect(notes(ns)[path.replace(/_(?:one|other)$/, '')], key).toMatch(/dataset/);
        }
    });

    it('en-XA: every line is said, with no raw key and no English left', () => {
        const t = translate('en-XA');
        const offenders = BEFORE.map(([line]) => line)
            .filter((line): line is Words => typeof line !== 'string')
            .filter((line) => {
                const words = say(t, line);
                return words === say(en, line) || /\bapp\.\w+:/.test(words) || /\{\{|\}\}/.test(words);
            })
            .map((line) => `${line.key}: ${say(t, line)}`);
        expect(offenders).toEqual([]);
    });

    it('falls back to en-US key by key in a locale that lacks one, never the raw key', () => {
        const SPANISH = {
            [DATASETS]: { screen: { 'in-space': 'En {{space}}' }, pickers: { 'add-file': 'Añadir archivo' } },
            [PAGES]: { uploads: { empty: 'La imagen está vacía.' } },
            'app.spaces': { items: { rows_one: '{{count, number}} fila', rows_other: '{{count, number}} filas' } },
        };
        const t = translate('es-419', { ...BUNDLED, 'es-419': SPANISH as Record<string, Dictionary> });
        expect(say(t, ADD_FILE)).toBe('Añadir archivo');
        expect(say(t, FILE_UPLOAD_COPY.empty)).toBe('La imagen está vacía.');
        // The intro's own key is missing, its parts aren't: en-US's frame around es-419's parts.
        expect(say(t, plugged.intro)).toBe('En Ops · 1,200 filas');
        // Missing in es-419: en-US's words, never `app.datasets:…` or `app.pages:…`.
        expect(say(t, UPLOADING)).toBe('Uploading…');
        expect(say(t, inOps.intro)).toBe('En Ops · Scout’s · 4 tables');
        expect(say(t, FILE_UPLOAD_COPY['too-large'])).toBe('Images can be at most 5 MB.');
        expect(say(t, SAVED_TO_FILES_NOTE)).toBe('Saved to your Files');
        expect(say(t, moveRefusalLine({ status: null, code: null })!)).toBe(
            'Couldn’t reach the server. Try again when you’re online.',
        );
    });
});

describe('the source of datasets and attachments', () => {
    const withoutComments = (code: string) => code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

    it('holds no English of its own', () => {
        for (const file of [
            'screens/dataset-pickers.tsx',
            'screens/dataset-move.tsx',
            'screens/dataset.tsx',
            'shell/dataset-pickers.ts',
            'shell/space-items.ts',
            'sync/upload-file.ts',
        ]) {
            const code = withoutComments(readFileSync(join(src, file), 'utf8')).replace(/console\.warn\([^)]*\)/g, '');
            const strings = [
                ...(code.match(/'[A-Z][a-z]+[ ,.:!?…’][^']*'/g) ?? []),
                ...(code.match(
                    /\b(?:label|accessibilityLabel|accessibilityHint|placeholder|title)="[^"]*[A-Za-z]{2}[^"]*"/g,
                ) ?? []),
                ...(code.match(/\b(?:label|title|text|message|accessibilityHint): '[^']*[A-Za-z]{2}[^']*'/g) ?? []),
                ...(code.match(/`[A-Z][a-z]+ [^`]*\$\{/g) ?? []),
                ...(code.match(/>\s*[A-Z][a-z]+[^<{]*</g) ?? []).filter((found) => found !== '> Promise<'),
            ];
            expect(strings, file).toEqual([]);
        }
    });

    it('drops the English twins and every TODO of this wave', () => {
        const items = readFileSync(join(src, 'shell/space-items.ts'), 'utf8');
        for (const twin of ['PRIVATE_GROUP', 'UNTITLED_DATASET =', 'tablesLine', 'toLocaleString', "join(' · ')"]) {
            expect(items, twin).not.toContain(twin);
        }
        // A placement's refusal carries its code, not words.
        const sync = readFileSync(join(src, 'sync/space-items.ts'), 'utf8');
        expect(sync).not.toMatch(/there any more|reach the server|SPACE_PLACE_REFUSED :/);
        const tray = readFileSync(join(src, 'chat/attachment-tray.ts'), 'utf8');
        expect(tray).not.toMatch(/PICK_(PHOTOS|CAMERA|FILES)/);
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
        for (const file of files) {
            const code = readFileSync(file, 'utf8');
            expect(code, file).not.toContain('TODO(i18n wave datasets)');
            expect(code, file).not.toMatch(/\bPICK_(PHOTOS|CAMERA|FILES)\b/);
        }
    });
});
