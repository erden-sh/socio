import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import type { Dictionary } from '@socio/i18n/keys';
import { VIEW_READ_CODES, VIEW_WRITE_CODES } from '@socio/shared/dataset-views/contract';
import { ACME_DIFF, TABLE_FIXTURE } from '@socio/shared/dataset-views/fixtures/index';

import { BUNDLED } from '../../src/i18n/bundled';
import { createAppI18n } from '../../src/i18n/instance';
import { datasets, dataspaceViews, type Line, say, type Translate, type Words } from '../../src/i18n/words';
import {
    footerLine,
    READ_CODE_COPY,
    readErrorCopy,
    storedLine,
    tableNote,
    viewRowSubtitle,
} from '../../src/shell/dataset-reads';
import { conflictLines, copyName, newRowRefusalCopy, refusalCopy, savedByLine } from '../../src/shell/dataset-writes';
import { createFixtureViewSource, ACME_REF } from '../../src/sync/fixture-source';
import { LOCAL_WRITE_CODES, ViewSourceError } from '../../src/sync/view-source';

// Mobile i18n wave: the dataset view screens (#345). A view's screen (its bar, the changes bar, the
// alerts, the footer, why it didn't open), its options sheet (Filter, Sort, Group, Fields), a row's
// sheet, the conflict and Save as new view sheets, a dataset's list of views and the reads' and
// writes' refusals say every word through a line: `app.datasets` keys of their own, or the web's
// `dataspace.views` where the English and its meaning are the same. Names (a view's, a field's, a
// person's) are data. In en-US the words are unchanged. The problem wording (problemLine,
// problemsByField) is the Mobile session's and isn't part of this wave.

const locales = join(import.meta.dirname, '../../../../packages/i18n/locales');
const src = join(import.meta.dirname, '../../src');

const read = (locale: string, ns: string) =>
    JSON.parse(readFileSync(join(locales, locale, `${ns}.json`), 'utf8')) as Dictionary;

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

const error = (kind: ViewSourceError['kind'], code: string | null = null) =>
    new ViewSourceError(kind, 'server text', 400, code);
const at = Date.UTC(2026, 11, 2, 15, 4);
const view = { layout: 'table', visibility: 'dataset', hasDraft: false };

/** Every line this wave says, with the English the app said before it. */
const BEFORE: readonly (readonly [Line, string])[] = [
    // The view's screen (screens/dataset-view.tsx).
    [datasets('view.title'), 'View'],
    [datasets('view.views'), 'Views'],
    [datasets('view.options'), 'Filter and sort'],
    [datasets('view.more'), 'More'],
    [dataspaceViews('new-row.open'), 'New row'],
    [datasets('view.exporting'), 'Exporting…'],
    [dataspaceViews('export.open'), 'Export CSV'],
    [datasets('view.field-settings'), 'Field settings'],
    [datasets('view.draft-everyone'), 'Changed for you. Save it for everyone, or reset.'],
    [datasets('view.draft-mine'), 'Changed for you. Save it, or reset.'],
    [dataspaceViews('draft.own'), 'Changed for you. Save it as a new view, or reset.'],
    [dataspaceViews('draft.reset'), 'Reset'],
    [dataspaceViews('draft.save'), 'Save'],
    [dataspaceViews('draft.save-shared'), 'Save for everyone'],
    [dataspaceViews('save-as-new'), 'Save as new view'],
    [dataspaceViews('save-as.title'), 'Save as new view'],
    [datasets('view.saving'), 'Saving…'],
    [datasets('view.as-table'), 'Show as table'],
    [datasets('view.as-list'), 'Show as list'],
    [datasets('view.didnt-open'), 'This view didn’t open'],
    [datasets('view.opening'), 'Opening the view…'],
    [datasets('view.load-more'), 'Load more rows'],
    [datasets('board.try-again'), 'Try again'],
    [datasets('view.change-not-kept'), 'Your change wasn’t kept'],
    [datasets('view.not-saved'), 'Not saved'],
    [datasets('view.not-reset'), 'Not reset'],
    [datasets('view.saved-mine'), 'View saved.'],
    [datasets('view.saved-everyone'), 'Saved for everyone.'],
    [datasets('view.needs-name'), 'A view needs a name.'],
    [datasets('view.saved-as', { name: 'Mine' }), 'Saved as “Mine”.'],
    [datasets('view.changed-by-someone'), 'Changed by someone else'],
    [datasets('view.cell-changed', { field: 'Status' }), 'Status changed elsewhere'],
    [
        datasets('view.cell-alert', { theirs: dataspaceViews('edit.empty'), mine: 'Done' }),
        'Theirs, now: Empty.\nYours: Done.',
    ],
    [datasets('view.take-theirs'), 'Take theirs'],
    [dataspaceViews('edit.conflict.keep-mine'), 'Keep mine'],
    [datasets('export.cant-share'), 'Can’t share here'],
    [datasets('export.no-app'), 'This phone has no app to share the file with.'],
    [datasets('export.too-many'), 'Too many rows to export'],
    [datasets('export.not-exported'), 'Not exported'],
    [datasets('export.not-written'), 'The file couldn’t be written on this phone. Try again.'],
    // The options sheet (screens/dataset-sheets.tsx).
    [dataspaceViews('tools.filter'), 'Filter'],
    [dataspaceViews('tools.sort'), 'Sort'],
    [dataspaceViews('tools.group'), 'Group'],
    [dataspaceViews('tools.fields'), 'Fields'],
    [datasets('options.label'), 'View options'],
    [datasets('options.yours'), 'Changes here are yours until someone who may saves them for everyone.'],
    [
        datasets('options.filter.readonly', { note: datasets('options.filter.newer') }),
        'Filter set in a newer version: it still applies, and stays as it is.',
    ],
    [datasets('options.filter.all'), 'All of these'],
    [datasets('options.filter.any'), 'Any of these'],
    [datasets('options.filter.match'), 'Match'],
    [dataspaceViews('filter.none'), 'No filter: every row shows.'],
    [datasets('options.filter.remove'), 'Remove'],
    [datasets('options.filter.nested'), 'A group inside this filter was set on the web; it stays as it is.'],
    [datasets('options.filter.add'), 'Add filter'],
    [datasets('options.filter.by'), 'Filter by'],
    [dataspaceViews('filter.checked'), 'Checked'],
    [datasets('options.filter.unchecked'), 'Unchecked'],
    [datasets('options.filter.next'), 'The next'],
    [datasets('options.filter.unit'), 'Unit'],
    [datasets('options.filter.units.day'), 'days'],
    [datasets('options.filter.units.week'), 'weeks'],
    [datasets('options.filter.units.month'), 'months'],
    [datasets('options.filter.units.quarter'), 'quarters'],
    [datasets('options.filter.from'), 'From'],
    [datasets('options.filter.to'), 'To'],
    [datasets('options.filter.value'), 'Value'],
    [datasets('options.filter.values'), 'Values, separated by commas'],
    [datasets('options.filter.date-hint'), 'YYYY-MM-DD'],
    [dataspaceViews('cancel'), 'Cancel'],
    [datasets('options.filter.save'), 'Add'],
    [datasets('options.sort.newer'), 'This sort was set in a newer version; it still applies, and stays as it is.'],
    [datasets('options.sort.none'), 'No sort: rows show in their stored order.'],
    [dataspaceViews('sort.asc'), 'Ascending'],
    [dataspaceViews('sort.desc'), 'Descending'],
    [datasets('options.sort.order', { field: 'Due' }), 'Due order'],
    [datasets('options.sort.by'), 'Sort by'],
    [dataspaceViews('sort.add'), 'Add sort'],
    [dataspaceViews('layout.group-field'), 'Columns by'],
    [datasets('options.group.hidden'), 'Hidden'],
    [datasets('options.group.shown'), 'Shown'],
    [datasets('options.show', { field: 'West' }), 'Show West'],
    [
        datasets('options.group.newer'),
        'This grouping was set in a newer version; it still applies, and stays as it is.',
    ],
    [datasets('options.group.by'), 'Group by'],
    [datasets('options.group.none'), 'None'],
    [datasets('options.group.bucket'), 'By'],
    ...(['day', 'week', 'month', 'quarter', 'year'] as const).map(
        (b) => [dataspaceViews(`units.${b}`), b[0]!.toUpperCase() + b.slice(1)] as const,
    ),
    [datasets('options.fields.first'), 'Shows first on small screens'],
    [datasets('options.fields.not-first'), 'Don’t show first'],
    [dataspaceViews('fields.priority'), 'Show first on small screens'],
    [datasets('options.fields.down'), 'Move down'],
    [datasets('options.calendar.date'), 'Calendar date'],
    [datasets('options.calendar.ends'), 'Ends'],
    [datasets('options.calendar.no-end'), 'No end'],
    // A row's sheet.
    [datasets('record.more', { count: 2 }), 'More fields (2)'],
    [datasets('record.conflict'), 'Someone saved a new value while you were editing. Choose which to keep.'],
    [datasets('conflict.theirs-now'), 'Theirs, now'],
    [dataspaceViews('edit.conflict.mine'), 'Yours'],
    [dataspaceViews('edit.empty'), 'Empty'],
    [dataspaceViews('row.edit', { field: 'Title' }), 'Edit Title'],
    [datasets('record.none'), 'None'],
    // The view conflict and Save as new view (screens/dataset-conflicts.tsx).
    [dataspaceViews('conflict.keep-mine'), 'Keep mine'],
    [datasets('conflict.keep-mine-hint'), 'Saves your changes over theirs for everyone'],
    [dataspaceViews('conflict.save-as-new'), 'Save mine as a new view'],
    [dataspaceViews('conflict.take-theirs'), 'Take theirs'],
    [datasets('conflict.take-theirs-hint'), 'Drops your changes'],
    [dataspaceViews('conflict.part'), 'Part'],
    [dataspaceViews('conflict.mine'), 'Yours'],
    [
        datasets('conflict.line-label', { part: dataspaceViews('conflict.parts.sort'), theirs: 'Due', mine: 'Title' }),
        'Sort: theirs Due; yours Title',
    ],
    [dataspaceViews('save-as.name'), 'Name'],
    [datasets('save-new.who'), 'Who sees it'],
    [datasets('save-new.only-me'), 'Only me'],
    [datasets('conflict.everyone'), 'Everyone'],
    [dataspaceViews('save-as.save'), 'Save view'],
    [
        savedByLine(null, {}),
        'Someone saved this view after you started changing it. Nothing was merged: choose which to keep.',
    ],
    [
        savedByLine('u1', { u1: { name: 'Bo', avatar: null, active: true } }),
        'Bo saved this view after you started changing it. Nothing was merged: choose which to keep.',
    ],
    // The reads (shell/dataset-reads.ts).
    [readErrorCopy(error('not-served')), 'This server doesn’t serve dataset views yet. They open here once it does.'],
    [readErrorCopy(error('refused')), 'You can’t read this table.'],
    [readErrorCopy(error('too-large')), 'This view holds more than the phone can be sent.'],
    [readErrorCopy(error('invalid')), 'This server can’t read this view yet. Open it on the web.'],
    [readErrorCopy(null), 'Couldn’t reach the server. Pull to try again.'],
    [readErrorCopy(error('failed')), 'Couldn’t read this view. Pull to try again.'],
    [READ_CODE_COPY[VIEW_READ_CODES.viewAnalytical], 'Analytical tables open on the web for now.'],
    [
        storedLine({ from: 'stored', storedAt: at, opening: false, error: error('offline') }, 'UTC')!,
        'Offline. Showing this view as of Dec 2, 3:04 PM.',
    ],
    [
        storedLine({ from: 'stored', storedAt: at, opening: false, error: error('failed') }, 'UTC')!,
        'Couldn’t read this view. Pull to try again. Showing this view as of Dec 2, 3:04 PM.',
    ],
    [footerLine(1, false, 'none'), '1 row'],
    [footerLine(1200, false, 'more'), '1,200 rows, more below'],
    [footerLine(200, false, 'loading', 1240), '200 of 1,240 rows, loading more…'],
    [footerLine(200, false, 'failed', 201), '200 of 201 rows. Couldn’t load more.'],
    [footerLine(40, true, 'none'), '40 rows, more on the next read'],
    [
        tableNote({ list: TABLE_FIXTURE.list, from: 'stored', storedAt: at, error: error('offline') }, 'UTC')!,
        'Offline. Showing the views as of Dec 2, 3:04 PM.',
    ],
    [
        tableNote({ list: null, from: 'none', storedAt: null, error: error('gone') })!,
        'You no longer have access to this table.',
    ],
    [
        tableNote({ list: null, from: 'none', storedAt: null, error: null })!,
        'Couldn’t read this table’s views. Pull to try again.',
    ],
    ...viewRowSubtitle({ ...view, visibility: 'personal', hasDraft: true, layout: 'timeline' }, ['table']).map(
        (part, index) => [part, ['Only you', 'Changed for you', 'Opens on the web'][index]!] as const,
    ),
    // The writes (shell/dataset-writes.ts).
    [
        refusalCopy({ code: VIEW_WRITE_CODES.cellConflict, body: null }),
        'Someone else changed this cell since you opened it.',
    ],
    [
        refusalCopy({ code: VIEW_WRITE_CODES.tooManyRows, body: { rows: 2500, limit: 1000 } }),
        'This view has 2,500 rows; an export takes at most 1,000. Narrow its filter, then export again.',
    ],
    [
        refusalCopy({ code: LOCAL_WRITE_CODES.rateLimited, body: null, retryAfterSeconds: 1 }),
        'Too many at once. Try again in 1 second.',
    ],
    [
        refusalCopy({ code: LOCAL_WRITE_CODES.rateLimited, body: null, retryAfterSeconds: 2.5 }),
        'Too many at once. Try again in 3 seconds.',
    ],
    [
        refusalCopy({ code: VIEW_READ_CODES.viewAnalytical, body: null }),
        'Analytical tables are changed on the web for now.',
    ],
    [
        newRowRefusalCopy({ code: LOCAL_WRITE_CODES.network, body: null }, false),
        'Couldn’t reach the server. Check your connection and try again. Your row isn’t saved yet; Save sends it again, once.',
    ],
];

/** The web's keys this wave says, with their en-US words: dropping one, or its English changing, fails. */
const REUSED: Readonly<Record<string, string>> = {
    cancel: 'Cancel',
    'conflict.keep-mine': 'Keep mine',
    'conflict.mine': 'Yours',
    'conflict.nothing': 'None',
    'conflict.part': 'Part',
    'conflict.parts.name': 'Name',
    'conflict.parts.layout': 'Layout',
    'conflict.parts.filter': 'Filter',
    'conflict.parts.sort': 'Sort',
    'conflict.parts.groupBy': 'Grouping',
    'conflict.parts.segments': 'Segments',
    'conflict.parts.fields': 'Fields',
    'conflict.parts.totals': 'Totals',
    'conflict.parts.visibility': 'Who sees it',
    'conflict.save-as-new': 'Save mine as a new view',
    'conflict.take-theirs': 'Take theirs',
    'copy-name': '{{name}} (copy)',
    'draft-mark': 'Changed for you',
    'draft.own': 'Changed for you. Save it as a new view, or reset.',
    'draft.reset': 'Reset',
    'draft.save': 'Save',
    'draft.save-shared': 'Save for everyone',
    'edit.conflict.keep-mine': 'Keep mine',
    'edit.conflict.mine': 'Yours',
    'edit.empty': 'Empty',
    'export.open': 'Export CSV',
    'fields.priority': 'Show first on small screens',
    'filter.checked': 'Checked',
    'filter.none': 'No filter: every row shows.',
    'layout.group-field': 'Columns by',
    'layout.kinds.table': 'Table',
    'layout.kinds.list': 'List',
    'layout.kinds.board': 'Board',
    'layout.kinds.calendar': 'Calendar',
    'layout.kinds.gallery': 'Gallery',
    'new-row.open': 'New row',
    'row.edit': 'Edit {{field}}',
    'save-as.name': 'Name',
    'save-as-new': 'Save as new view',
    'save-as.save': 'Save view',
    'save-as.title': 'Save as new view',
    shown_one: '{{count, number}} row',
    shown_other: '{{count, number}} rows',
    'sort.add': 'Add sort',
    'sort.asc': 'Ascending',
    'sort.desc': 'Descending',
    'tools.fields': 'Fields',
    'tools.filter': 'Filter',
    'tools.group': 'Group',
    'tools.sort': 'Sort',
    'units.day': 'Day',
    'units.week': 'Week',
    'units.month': 'Month',
    'units.quarter': 'Quarter',
    'units.year': 'Year',
};

describe('the dataset view screens in en-US', () => {
    it('says every line exactly as before', () => {
        expect(BEFORE.map(([line]) => sayEn(line))).toEqual(BEFORE.map(([, words]) => words));
    });

    it('says a view conflict’s comparison as before', async () => {
        const fields = (await createFixtureViewSource().list(ACME_REF)).fields;
        expect(conflictLines(ACME_DIFF, fields).map((l) => [sayEn(l.label), sayEn(l.theirs), sayEn(l.mine)])).toEqual([
            ['Sort', 'Due, ascending', 'Title, ascending'],
            ['Fields: Title', 'Shown, 240 wide (moved)', 'Shown, 240 wide (moved)'],
            ['Fields: Status', 'Shown (moved)', 'Shown (moved)'],
            ['Fields: Due', 'Shown', 'Not listed'],
            ['Fields: Owner', 'Shown (moved)', 'Shown, first on small screens (moved)'],
            ['Fields: Notes', 'Not listed', 'Hidden'],
            ['Layout options', 'None', 'rowHeight'],
        ]);
        const sorts = conflictLines(
            {
                parts: [
                    {
                        part: 'sort',
                        mine: [
                            { field: 'a', dir: 'asc' },
                            { field: 'b', dir: 'desc' },
                        ],
                        theirs: [],
                    },
                    { part: 'layout', mine: 'board', theirs: 'table' },
                    { part: 'name', mine: 'Mine', theirs: null },
                ],
                fields: [],
            },
            [],
        );
        expect(sorts.map((l) => [sayEn(l.label), sayEn(l.theirs), sayEn(l.mine)])).toEqual([
            ['Sort', 'No sort', 'a, ascending; b, descending'],
            ['Layout', 'Table', 'Board'],
            ['Name', '—', '“Mine”'],
        ]);
    });

    it('says a stored copy’s time in the zone its rows are read in', () => {
        const offline = { from: 'stored' as const, storedAt: at, opening: false, error: error('offline') };
        expect(sayEn(storedLine(offline, 'America/New_York')!)).toBe(
            'Offline. Showing this view as of Dec 2, 10:04 AM.',
        );
        expect(sayEn(storedLine(offline, 'UTC')!)).toBe('Offline. Showing this view as of Dec 2, 3:04 PM.');
    });

    it('keeps data as it is, never through a key', () => {
        const hostile = 'A<b & *c_d*';
        expect(sayEn(datasets('view.saved-as', { name: hostile }))).toBe(`Saved as “${hostile}”.`);
        expect(sayEn(datasets('view.cell-changed', { field: hostile }))).toBe(`${hostile} changed elsewhere`);
        expect(sayEn(datasets('view.cell-alert', { theirs: hostile, mine: hostile }))).toBe(
            `Theirs, now: ${hostile}.\nYours: ${hostile}.`,
        );
        expect(sayEn(datasets('options.show', { field: hostile }))).toBe(`Show ${hostile}`);
        expect(sayEn(dataspaceViews('row.edit', { field: hostile }))).toBe(`Edit ${hostile}`);
        expect(sayEn(savedByLine('u1', { u1: { name: hostile, avatar: null, active: true } }))).toMatch(
            new RegExp(`^${hostile.replace(/[*]/g, '\\*')} saved this view`),
        );
        expect(copyName(hostile, sayEn)).toBe(`${hostile} (copy)`);
    });
});

describe('the keys of the dataset view screens', () => {
    it('reuses the web’s keys only where the English is the same, and fails if one goes', () => {
        const web = leaves(read('en-US', 'dataspace.views'));
        for (const [key, words] of Object.entries(REUSED)) {
            expect(web.get(key), key).toBe(words);
        }
    });

    it('names the phone in each reused key’s note', () => {
        const notes = JSON.parse(readFileSync(join(locales, '../notes', 'dataspace.views.json'), 'utf8')) as Record<
            string,
            string
        >;
        for (const key of Object.keys(REUSED)) {
            expect(notes[key.replace(/_(?:one|other)$/, '')], key).toMatch(/phone app/);
        }
    });

    it('en-XA: every line is said, with no raw key and no English left', () => {
        const t = translate('en-XA');
        const offenders = BEFORE.map(([line]) => line)
            .filter((line): line is Words => typeof line !== 'string')
            // A format hint (YYYY-MM-DD) is the same in any language.
            .filter((line) => line.key !== 'app.datasets:options.filter.date-hint')
            .filter((line) => {
                const words = say(t, line);
                return (
                    words === say(en, line) ||
                    /\b(?:app\.datasets|dataspace\.views):/.test(words) ||
                    /\{\{|\}\}/.test(words)
                );
            })
            .map((line) => `${line.key}: ${say(t, line)}`);
        expect(offenders).toEqual([]);
    });

    it('falls back to en-US key by key in a locale that lacks one, never the raw key', () => {
        const SPANISH = {
            'app.datasets': { footer: { more: '{{rows}}, hay más abajo' } },
            'dataspace.views': { shown_one: '{{count, number}} fila', shown_other: '{{count, number}} filas' },
        };
        const t = translate('es-419', { ...BUNDLED, 'es-419': SPANISH as Record<string, Dictionary> });
        expect(say(t, footerLine(2, false, 'more'))).toBe('2 filas, hay más abajo');
        // Missing in es-419: en-US's frame around es-419's count, never `app.datasets:…`.
        expect(say(t, footerLine(2, false, 'loading'))).toBe('2 filas, loading more…');
        expect(say(t, datasets('view.didnt-open'))).toBe('This view didn’t open');
        expect(say(t, dataspaceViews('draft.reset'))).toBe('Reset');
        expect(say(t, refusalCopy({ code: VIEW_WRITE_CODES.rowGone, body: null }))).toBe(
            'This row was deleted. Pull to refresh the view.',
        );
    });
});

describe('the source of the dataset view screens', () => {
    const withoutComments = (code: string) => code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

    it('holds no English of its own', () => {
        for (const file of [
            'screens/dataset-view.tsx',
            'screens/dataset-sheets.tsx',
            'screens/dataset-conflicts.tsx',
            'screens/dataset.tsx',
            'shell/dataset-reads.ts',
        ]) {
            let code = withoutComments(readFileSync(join(src, file), 'utf8')).replace(/console\.warn\([^)]*\)/g, '');
            // The problem wording is the Mobile session's (#346).
            code = code.replace(/function problemLine[\s\S]*?\n}\n/, '');
            const strings = [
                ...(code.match(/'[A-Z][a-z]+[ ,.:!?…’][^']*'/g) ?? []),
                ...(code.match(
                    /\b(?:label|accessibilityLabel|accessibilityHint|placeholder|title|headline)="[^"]*[A-Za-z]{2}[^"]*"/g,
                ) ?? []),
                ...(code.match(
                    /\b(?:label|title|text|message|error|note|accessibilityHint): '[^']*[A-Za-z]{2}[^']*'/g,
                ) ?? []),
                ...(code.match(/`[A-Z][a-z]+ [^`]*\$\{/g) ?? []),
                ...(code.match(/(?<!=)>\s*[A-Z][a-z]+[^<{]*</g) ?? []).filter((found) => found !== '> Promise<'),
                ...(code.match(/Alert\.alert\(\s*'/g) ?? []),
            ];
            expect(strings, file).toEqual([]);
        }
    });

    it('drops the English twins', () => {
        const view = readFileSync(join(src, 'shell/dataset-view.ts'), 'utf8');
        expect(view).not.toContain('MORE_FIELDS');
        const reads = readFileSync(join(src, 'shell/dataset-reads.ts'), 'utf8');
        expect(reads).not.toMatch(/toLocaleString|Intl\.DateTimeFormat\('en-US'/);
    });
});
