import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import type { Dictionary } from '@socio/i18n/keys';

import { OPEN_IN_BROWSER_LINE } from '../../src/chat/chat-view';
import { NO_ACCESS_LINE } from '../../src/chat/composer';
import { ACTIONS, CHAT_DELETE, COPY, RENAME, saidMenu, type LineAction } from '../../src/chat/long-press';
import {
    CONTINUE,
    DISCARD_EDITS,
    DISCARD_EDITS_CONFIRM,
    EDIT_DRAFT,
    EDITS_FAILED,
    refusalLine,
    REVIEW_CHANGED,
    REVIEW_CHECKING,
    REVIEW_CONFLICT,
    REVIEW_DELETED,
    REVIEW_EDITED,
    REVIEW_EDITS_KEPT,
    REVIEW_ENDED,
    REVIEW_GONE,
    REVIEW_INVALID,
    REVIEW_NOT_SAVED,
    REVIEW_NOTHING_YET,
    REVIEW_ON_ITS_WAY,
    REVIEW_READY,
    REVIEW_SAVED,
    REVIEW_SAVED_DELETED,
    reviewEditsLine,
    SAVE_EDITS_AS_NEW,
    SKIP,
    SKIP_EDITS_CONFIRM,
    UNTITLED_DRAFT,
} from '../../src/chat/page-review';
import { BUNDLED } from '../../src/i18n/bundled';
import { createAppI18n } from '../../src/i18n/instance';
import {
    PAGE_DIALOGS,
    PAGE_EDITOR,
    PAGE_REVIEW,
    PAGES,
    say,
    SHELL,
    SPACES,
    type Line,
    type Translate,
    WEB_CHAT,
    WEB_PAGES,
    type Words,
} from '../../src/i18n/words';
import {
    COMPARE,
    COMPARE_TITLE,
    COMPARE_WORDS,
    compareLines,
    conflictBanner,
    diffLineLabel,
    KEEP_THEIRS,
    KEEP_THEIRS_CONFIRM,
    MERGE_WORDS,
    MERGED_TOAST,
    RESOLVE_FAILED,
    SAVE_AS_NEW,
    SAVE_AS_NEW_PICK,
    SAVED_AS_NEW,
    SEE_WHAT_CHANGED,
    USE_MINE,
    USE_MINE_CONFIRM,
    WHAT_CHANGED_TITLE,
} from '../../src/shell/page-conflict';
import {
    NO_PAGE_SOCIO,
    NO_PAGE_SOCIO_ADMIN,
    PAGE_CHAT_FAILED,
    PAGE_CHAT_HINT,
    PAGE_CHAT_LABEL,
    PAGE_CHAT_NEEDS_CONNECTION,
    PAGE_CHAT_NO_ANSWER,
    PAGE_CHAT_SETUP,
    PAGE_CHAT_TITLE,
    PAGE_CHAT_UNSAVED,
    PAGE_CONTEXT_HINT,
    pageChatCopy,
    pageContextLine,
    pageContextParts,
} from '../../src/shell/page-conversation';
import {
    AT_TOP,
    CHANGE_COVER,
    COVER_REMOVED,
    DELETE,
    deleteButton,
    deleteMessage,
    deleteTitle,
    MOVE,
    MOVE_TO,
    MOVE_UNDER,
    moveButton,
    moveLine,
    moveTitle,
    NEW_FOLDER,
    NEW_FOLDER_ACTION,
    NEW_FOLDER_LABEL,
    NEW_PAGE,
    NEW_PAGE_ACTION,
    NEW_PAGE_LABEL,
    NO_OTHER_SPACE,
    pageWhy,
    pageWriteLine,
    REMOVE_COVER,
    saidDeleteMessage,
    SET_COVER,
    TURN_INTO_FOLDER,
    TURN_INTO_PAGE,
    WRITE_FAILED,
} from '../../src/shell/page-menus';
import {
    cellText,
    CHILD_PAGES,
    DATASET_VIEW,
    FOLDER_EMPTY,
    FOLDER_KEPT_TEXT,
    FOLDER_NEW_FOLDER,
    FOLDER_NEW_PAGE,
    IN_THIS_FOLDER,
    LOADING_PAGE,
    OPEN_ONLINE_LINE,
    OPENS_LINK,
    PAGE_NOT_FOUND,
    PAGE_NOT_FOUND_LINE,
    PARENT_PAGES,
    PICTURE_LABEL,
    pictureMissing,
    VIEW_EMPTY,
    VIEW_LOADING,
    VIEW_NO_ACCESS,
    VIEW_OPEN_TO_LOAD,
    viewChart,
    viewRowsNote,
    viewUpdated,
} from '../../src/shell/page-reader';
import {
    MOVE_BUTTON,
    MOVE_DATASET,
    MOVE_FAILED,
    MOVE_NOWHERE,
    moveDatasetLine,
    moveDatasetTitle,
    moveSpaceChoices,
} from '../../src/shell/space-items';
import type { PageConflict } from '../../src/sync/page-conflicts';
import { PageWriteError, PAGE_MANAGE_REFUSALS } from '../../src/sync/page-manage';
import { PAGE_SAVE_REFUSALS } from '../../src/sync/page-save';

// Mobile i18n wave 10: the page reader, the page menus, the page conflict banner and the page
// review. Their lines are `app.pages` keys, or the web's own `pages`, `pages.dialogs`,
// `pages.review`, `pages.editor` and `chat` keys where the web says the same thing in the same
// place, or the phone's `app.spaces`, `app.shell` and `app.chat` keys it already had. A page's
// own title and text are data and stay as they are. As in the earlier waves the tests run under
// Node: a surface "renders" as its copy said through the app's own i18next instance, and its
// source is read for English left in it.

const locales = join(import.meta.dirname, '../../../../packages/i18n/locales');
const src = join(import.meta.dirname, '../../src');

const read = (locale: string, ns: string) =>
    JSON.parse(readFileSync(join(locales, locale, `${ns}.json`), 'utf8')) as Dictionary;

/** A dotted key's words in a dictionary, or undefined. */
function leaf(dictionary: Dictionary, key: string): string | undefined {
    let at: Dictionary | string | undefined = dictionary;
    for (const part of key.split('.')) {
        at = typeof at === 'object' ? (at[part] as Dictionary | string | undefined) : undefined;
    }
    return typeof at === 'string' ? at : undefined;
}

/** Every key a dictionary holds, plural forms folded to their base. */
function keysOf(dictionary: Dictionary, prefix = ''): string[] {
    return [
        ...new Set(
            Object.entries(dictionary).flatMap(([name, value]) =>
                typeof value === 'string'
                    ? [`${prefix}${name.replace(/_(zero|one|two|few|many|other)$/, '')}`]
                    : keysOf(value as Dictionary, `${prefix}${name}.`),
            ),
        ),
    ];
}

const translate = (locale: string, bundled = BUNDLED): Translate => {
    const { i18n } = createAppI18n(locale, bundled);
    return (key, options) => i18n.t(key, options as never) as unknown as string;
};
const en = translate('en-US');
const xa = translate('en-XA');
/** A line as a screen says it: keys through `t`, a page's own title as it is. */
const sayLine = (t: Translate, line: Line) => (typeof line === 'string' ? line : say(t, line));

// ----- Fixtures -----

const NOV_8 = Date.UTC(2026, 10, 8, 15, 5);

const lines = (count: number, change: Record<number, string> = {}) =>
    `${Array.from({ length: count }, (_, at) => change[at] ?? `Line ${at}`).join('\n')}\n`;

function conflict(mine: string, theirs: string, titles = { mine: 'Roadmap', theirs: 'Roadmap' }): PageConflict {
    const payload = {
        spaceId: 's1',
        pageId: 'p1',
        base: { title: 'Roadmap', content: lines(10), revision: 3 },
        draft: { title: titles.mine, content: mine },
        ownRevisions: [],
    };
    return {
        id: 'save-1',
        pageId: 'p1',
        spaceId: 's1',
        mine: payload.draft,
        theirs: { spaceId: 's1', title: titles.theirs, content: theirs, revision: 4 },
        payload,
        createdAt: 1,
    };
}

/** Values for any `app.pages` key's variables. */
const VALUES: Record<string, string | number> = {
    title: 'Field notes',
    why: 'It wasn’t sent',
    alt: 'A map',
    column: 'week',
    shown: 25,
    count: 2,
    max: 1000,
    problem: 'title',
    side: 'Theirs',
    text: 'Line 2',
    subpages: 'Its 2 subpages will be deleted with it.',
    description: 'It’s removed for everyone in this Space.',
};

const OWN_KEYS: readonly Words[] = keysOf(read('en-US', PAGES)).map((key) => ({
    key: `${PAGES}:${key}`,
    values: VALUES,
}));

const banner = conflictBanner([conflict(lines(12, { 6: 'Mine' }), lines(12, { 6: 'Theirs' }))])!;
const twoBanner = conflictBanner([conflict('a\n', 'b\n'), { ...conflict('c\n', 'd\n'), id: 'save-2' }])!;
const compared = compareLines(
    conflict(lines(12, { 6: 'Mine' }), lines(12, { 6: 'Theirs' }), { mine: 'Plans', theirs: 'Roadmap' }),
);
const chartWhy = viewChart({ columns: ['a'], rows: [['x']] }, { display: 'bar' }, 'Sales') as Words;
const actionLabels = (actions: readonly LineAction[]) => actions.map((action) => action.label);

const READER: readonly Line[] = [
    OPEN_ONLINE_LINE,
    LOADING_PAGE,
    PAGE_NOT_FOUND,
    PAGE_NOT_FOUND_LINE,
    PARENT_PAGES,
    CHILD_PAGES,
    VIEW_OPEN_TO_LOAD,
    VIEW_LOADING,
    VIEW_NO_ACCESS,
    VIEW_EMPTY,
    DATASET_VIEW,
    PICTURE_LABEL,
    pictureMissing(undefined),
    pictureMissing('A map'),
    OPENS_LINK,
    IN_THIS_FOLDER,
    FOLDER_EMPTY,
    FOLDER_KEPT_TEXT,
    FOLDER_NEW_PAGE,
    FOLDER_NEW_FOLDER,
    cellText({ $blob: 'x' }),
    viewUpdated({ at: NOV_8 }),
    viewRowsNote({ rows: Array.from({ length: 30 }, () => []), truncated: true, maxRows: 1000 })!,
    chartWhy,
    PAGE_CHAT_LABEL,
    PAGE_CHAT_HINT,
    PAGE_CHAT_TITLE,
    pageContextLine('Roadmap'),
    PAGE_CONTEXT_HINT,
    NO_PAGE_SOCIO_ADMIN,
    NO_PAGE_SOCIO,
    PAGE_CHAT_SETUP,
    PAGE_CHAT_UNSAVED,
    PAGE_CHAT_NEEDS_CONNECTION,
    PAGE_CHAT_NO_ANSWER,
    PAGE_CHAT_FAILED,
    OPEN_IN_BROWSER_LINE,
];

const MENUS: readonly Line[] = [
    ...actionLabels([MOVE, SET_COVER, CHANGE_COVER, REMOVE_COVER, DELETE, TURN_INTO_FOLDER, TURN_INTO_PAGE]),
    ...actionLabels([NEW_PAGE_ACTION, NEW_FOLDER_ACTION]),
    NEW_PAGE,
    NEW_PAGE_LABEL,
    COVER_REMOVED,
    NEW_FOLDER,
    NEW_FOLDER_LABEL,
    WRITE_FAILED,
    pageWriteLine(new PageWriteError('x', 'invalid')),
    pageWriteLine(new PageWriteError('x', 'same-space')),
    deleteTitle({ title: 'Field notes' }),
    deleteTitle({ title: ' ' }),
    deleteMessage([{ title: 'Q1' }]).lead,
    deleteButton(0),
    deleteButton(2),
    moveTitle({ title: 'Field notes' }),
    MOVE_TO,
    MOVE_UNDER,
    AT_TOP,
    NO_OTHER_SPACE,
    moveLine(0),
    moveLine(3),
    moveButton(0),
    moveButton(1),
    pageWhy('conflict'),
    pageWhy('something new'),
    MOVE_DATASET,
    MOVE_BUTTON,
    MOVE_FAILED,
    MOVE_NOWHERE,
    moveDatasetLine(null),
    moveDatasetLine('s1'),
    moveDatasetTitle('Bookings'),
    moveDatasetTitle(' '),
    ...moveSpaceChoices([{ id: 's1', name: 'Ops' } as never], 's1').map((choice) => choice.label),
];

const CONFLICT: readonly Line[] = [
    banner.heading,
    banner.line,
    twoBanner.line,
    MERGED_TOAST,
    USE_MINE,
    KEEP_THEIRS,
    SAVE_AS_NEW,
    COMPARE,
    COMPARE_TITLE,
    USE_MINE_CONFIRM.title,
    USE_MINE_CONFIRM.message,
    USE_MINE_CONFIRM.action,
    KEEP_THEIRS_CONFIRM.title,
    KEEP_THEIRS_CONFIRM.message,
    KEEP_THEIRS_CONFIRM.action,
    SAVE_AS_NEW_PICK,
    SAVED_AS_NEW,
    RESOLVE_FAILED.title,
    RESOLVE_FAILED.message,
    COMPARE_WORDS.legend,
    MERGE_WORDS.legend,
    SEE_WHAT_CHANGED,
    WHAT_CHANGED_TITLE,
    diffLineLabel(COMPARE_WORDS.removed, 'Line 2'),
    ...compared.flatMap((row) => (row.label === null ? [] : [row.label])),
    ...compared.filter((row) => typeof row.text !== 'string').map((row) => row.text),
];

const REVIEW: readonly Line[] = [
    REVIEW_READY,
    REVIEW_SAVED,
    REVIEW_ENDED,
    REVIEW_NOT_SAVED,
    REVIEW_NOTHING_YET,
    REVIEW_ON_ITS_WAY,
    REVIEW_CHECKING,
    REVIEW_CONFLICT,
    REVIEW_DELETED,
    REVIEW_EDITED,
    REVIEW_EDITS_KEPT,
    REVIEW_CHANGED,
    REVIEW_SAVED_DELETED,
    REVIEW_INVALID,
    UNTITLED_DRAFT,
    EDIT_DRAFT,
    SKIP,
    CONTINUE,
    DISCARD_EDITS,
    SAVE_EDITS_AS_NEW,
    REVIEW_GONE,
    EDITS_FAILED.title,
    EDITS_FAILED.message,
    DISCARD_EDITS_CONFIRM.title,
    DISCARD_EDITS_CONFIRM.message,
    DISCARD_EDITS_CONFIRM.action,
    SKIP_EDITS_CONFIRM.message,
    refusalLine('invalid-draft'),
    refusalLine('gone'),
    refusalLine(null),
    reviewEditsLine({ title: 'Notes', content: '' })!,
    reviewEditsLine({ title: 'x'.repeat(161), content: 'Text' })!,
    NO_ACCESS_LINE,
    ACTIONS.save,
    ACTIONS.copy,
];

const SURFACES: readonly Line[] = [...READER, ...MENUS, ...CONFLICT, ...REVIEW];
const NAMESPACES = [PAGES, WEB_PAGES, PAGE_DIALOGS, PAGE_REVIEW, PAGE_EDITOR, WEB_CHAT, SPACES, SHELL, 'app.chat'];

describe('the page reader, its menus, the conflict banner and the page review in another language', () => {
    // en-XA is made from en-US, so every line said in it shows whether it went through a key: a line
    // left in English, a raw key or an unfilled variable would show plain.
    it('en-XA: every line is said, with no raw key and no English left', () => {
        expect(SURFACES.findIndex((line) => line === undefined || line === null)).toBe(-1);
        const offenders: string[] = [];
        for (const line of [...SURFACES, ...OWN_KEYS]) {
            if (typeof line === 'string') {
                offenders.push(`plain string: ${line}`);
                continue;
            }
            const words = say(xa, line);
            const raw = NAMESPACES.some((ns) => words.includes(`${ns}:`)) || words.includes(line.key);
            const left = !words.startsWith('[') || words === say(en, line);
            if (raw || left || /\{\{|\}\}/.test(words)) {
                offenders.push(`${line.key} ${JSON.stringify(line.values ?? {})}: ${words}`);
            }
        }
        expect(offenders).toEqual([]);
        expect(SURFACES.length).toBeGreaterThan(140);
    });

    it('keeps a page’s title as data inside the pseudo words', () => {
        expect(say(xa, deleteTitle({ title: 'Field notes' }))).toContain('Field notes');
        expect(say(xa, moveDatasetTitle('Bookings'))).toContain('Bookings');
        // The chat's page banner keeps the web's link tags around the title, in any language.
        const parts = pageContextParts(say(xa, pageContextLine('Roadmap')));
        expect(parts.title).toBe('Roadmap');
        expect(parts.before.startsWith('[')).toBe(true);
    });

    it('says the edited and updated dates with the locale’s own words, in the phone’s zone', () => {
        const date = new Date(NOV_8).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
        expect(say(en, viewUpdated({ at: NOV_8 }))).toContain(date);
    });
});

describe('the English the screens said before', () => {
    it('says the reader word for word, in en-US', () => {
        expect(
            [
                OPEN_ONLINE_LINE,
                LOADING_PAGE,
                PAGE_NOT_FOUND,
                PARENT_PAGES,
                CHILD_PAGES,
                VIEW_OPEN_TO_LOAD,
                VIEW_LOADING,
                VIEW_NO_ACCESS,
                VIEW_EMPTY,
                DATASET_VIEW,
                PICTURE_LABEL,
                OPENS_LINK,
                IN_THIS_FOLDER,
                FOLDER_EMPTY,
                FOLDER_NEW_PAGE,
                FOLDER_NEW_FOLDER,
                chartWhy,
            ].map((line) => say(en, line)),
        ).toEqual([
            'Open it once you’re online',
            'Loading page…',
            'Page not found',
            'Parent pages',
            'Child pages',
            'Open the page online to load this view',
            'Loading…',
            'You don’t have access to this dataset — ask its owner to share it with this Space.',
            'The query returned no rows.',
            'Dataset view',
            'Picture',
            'Opens the link',
            'In this folder',
            'This folder is empty.',
            'New page',
            'New folder',
            'The query has no column of numbers to chart.',
        ]);
        expect(say(en, pictureMissing('A map'))).toBe('A map isn’t available here');
        expect(say(en, pageContextLine('Roadmap'))).toBe('Working on <pageLink>Roadmap</pageLink>');
    });

    it('says the menus, the delete and move confirms, and the dataset Move sheet word for word', () => {
        expect(
            actionLabels([MOVE, SET_COVER, CHANGE_COVER, REMOVE_COVER, DELETE, TURN_INTO_FOLDER, TURN_INTO_PAGE]).map(
                (line) => say(en, line),
            ),
        ).toEqual([
            'Move',
            'Set cover',
            'Change cover',
            'Remove cover',
            'Delete',
            'Turn into folder',
            'Turn into page',
        ]);
        expect(say(en, deleteTitle({ title: 'Field notes' }))).toBe('Delete “Field notes”?');
        expect([deleteButton(0), deleteButton(2), moveButton(0), moveButton(1)].map((line) => say(en, line))).toEqual([
            'Delete page',
            'Delete pages',
            'Move page',
            'Move pages',
        ]);
        expect(say(en, COVER_REMOVED)).toBe('Cover removed');
        // The dataset's Move… menu item, and its sheet; Maestro's board flow taps "Move to…", app.datasets'.
        expect(say(en, MOVE_DATASET)).toBe('Move…');
        expect(say(en, moveDatasetTitle('Bookings'))).toBe('Move “Bookings”');
        expect(say(en, MOVE_BUTTON)).toBe('Move');
    });

    it('says the conflict banner and the review in the words Maestro taps', () => {
        expect(say(en, USE_MINE_CONFIRM.action)).toBe('Replace');
        expect(say(en, KEEP_THEIRS_CONFIRM.action)).toBe('Discard');
        expect(say(en, DISCARD_EDITS_CONFIRM.action)).toBe('Discard');
        expect(say(en, REVIEW_SAVED)).toBe('Saved to your Space');
        expect(say(en, REVIEW_ENDED)).toBe('Review ended');
        expect(say(en, twoBanner.line)).toBe(
            'Someone else saved changes while yours were waiting. 2 versions of yours are safe on this phone; this is the oldest.',
        );
    });

    it('turns the menus into the native menu’s items with the same words', () => {
        expect(
            saidMenu([COPY, RENAME, CHAT_DELETE, DELETE, MOVE], (line) => sayLine(en, line)).map((item) => item.label),
        ).toEqual(['Copy', 'Rename', 'Delete', 'Delete', 'Move']);
    });
});

describe('codes, never the server’s text', () => {
    it('says each refused page write’s reason by its code, and an unknown one as It wasn’t sent', () => {
        const reasons = [
            ...Object.values(PAGE_SAVE_REFUSALS),
            ...Object.values(PAGE_MANAGE_REFUSALS),
            'gone',
            'http-413',
            'content',
            'refused',
            'upload-failed',
            'upload-missing',
        ];
        for (const reason of reasons) {
            const why = pageWhy(reason);
            expect(why.key, reason).toMatch(/^app\.pages:not-saved\.why\./);
            expect(leaf(read('en-US', PAGES), why.key.slice(`${PAGES}:`.length)), reason).toBeDefined();
        }
        expect(say(en, pageWhy('A sentence the server wrote'))).toBe('It wasn’t sent');
    });

    it('says a page chat that didn’t open by its status, never the server’s words', () => {
        expect(pageChatCopy({ kind: 'refused', reason: 'http-403' })?.key).toBe('app.pages:chat.refused.forbidden');
        expect(pageChatCopy({ kind: 'refused', reason: 'Server said no' })).toBe(PAGE_CHAT_FAILED);
    });

    it('says a refused review by its code, and a lost chat as the composer does', () => {
        expect(refusalLine('gone')).toBe(NO_ACCESS_LINE);
        expect(refusalLine('Something the server said')?.key).toBe('app.pages:review.not-sent');
    });

    it('says a dataset view the person can’t see in the app’s words, whatever the server said', () => {
        const blocks = readFileSync(join(src, 'screens/page-blocks.tsx'), 'utf8');
        expect(blocks).toMatch(/load === 'denied' \?/);
        expect(blocks).toContain('say(VIEW_NO_ACCESS)');
    });
});

/** Each web key the phone says, by namespace. Removing one from en-US fails here. */
const REUSED: Readonly<Record<string, readonly string[]>> = {
    [WEB_PAGES]: [
        'chat.failed',
        'chat.label',
        'chat.save-first',
        'chat.setup.connect',
        'cover.change',
        'cover.removed',
        'document.menu.to-folder',
        'document.menu.to-page',
        'document.save-errors.invalid',
        'folder.contents',
        'folder.empty',
        'folder.kept',
        'folder.new-folder',
        'folder.new-page',
        'hierarchy.children',
        'hierarchy.parents',
        'missing.loading',
        'missing.not-found',
        'missing.not-found-detail',
    ],
    [PAGE_DIALOGS]: [
        'delete.action',
        'delete.description',
        'delete.subpages',
        'delete.title',
        'folder.name',
        'folder.title',
        'move.action',
        'move.none',
        'move.title',
        'move.to',
    ],
    [PAGE_REVIEW]: [
        'hint.checking',
        'hint.deleted',
        'hint.not-saved',
        'phase.conflict.title',
        'phase.deleted.title',
        'phase.ended.title',
        'phase.invalid.title',
        'phase.ready.title',
        'phase.saved.title',
        'phase.waiting.title',
        'saving',
        'untitled',
    ],
    [PAGE_EDITOR]: ['view.title'],
    [WEB_CHAT]: ['page-context'],
    [SPACES]: ['library.edited', 'library.opens-page', 'section.offline', 'section.updated', 'move.action'],
    [SHELL]: ['actions.delete', 'actions.discard', 'actions.save', 'actions.copy'],
};

describe('the keys the phone shares with the web', () => {
    it('fails when a web key the pages say leaves en-US', () => {
        const missing = Object.entries(REUSED).flatMap(([ns, keys]) => {
            const dictionary = read('en-US', ns);
            return keys
                .filter((key) => (leaf(dictionary, key) ?? leaf(dictionary, `${key}_other`)) === undefined)
                .map((key) => `${ns}:${key}`);
        });
        expect(missing).toEqual([]);
    });

    it('fails when a key a surface says leaves en-US', () => {
        const missing = SURFACES.filter((line): line is Words => typeof line !== 'string')
            .filter((line) => {
                const [ns = '', key = ''] = line.key.split(':');
                const dictionary = read('en-US', ns);
                return leaf(dictionary, key) === undefined && leaf(dictionary, `${key}_other`) === undefined;
            })
            .map((line) => line.key);
        expect(missing).toEqual([]);
    });

    it('bundles every namespace the pages say', () => {
        for (const ns of [PAGES, WEB_PAGES, PAGE_DIALOGS, PAGE_REVIEW, PAGE_EDITOR, WEB_CHAT]) {
            expect((BUNDLED['en-US'] as Readonly<Record<string, unknown>> | undefined)?.[ns], ns).toBeDefined();
        }
    });

    it('says in each reused namespace’s note that the phone uses it', () => {
        const namespaces = JSON.parse(
            readFileSync(join(import.meta.dirname, '../../../../packages/i18n/namespaces.json'), 'utf8'),
        ) as Record<string, { where: string }>;
        for (const ns of [WEB_PAGES, PAGE_DIALOGS, PAGE_REVIEW, PAGE_EDITOR, WEB_CHAT]) {
            expect(namespaces[ns]?.where, ns).toMatch(/phone/i);
        }
    });
});

/** A sparse es-419, as an exported translation might be, built here: the repository has none yet. */
const SPARSE_SPANISH = {
    [PAGES]: { conflict: { heading: 'Esta página cambió en otro lugar' } },
    [PAGE_DIALOGS]: { delete: { title: '¿Eliminar “{{title}}”?' } },
};

describe('a key a language lacks', () => {
    it('falls back to en-US’s words, never the key', () => {
        const t = translate('es-419', { ...BUNDLED, 'es-419': SPARSE_SPANISH as Record<string, Dictionary> });
        expect(say(t, banner.heading)).toBe('Esta página cambió en otro lugar');
        expect(say(t, deleteTitle({ title: 'Field notes' }))).toBe('¿Eliminar “Field notes”?');
        expect(say(t, banner.line)).toBe(
            'Someone else saved changes while yours were waiting. Your version is safe on this phone.',
        );
        expect(say(t, MOVE_DATASET)).toBe('Move…');
        expect(say(t, REVIEW_READY)).toBe(say(en, REVIEW_READY));
    });
});

const withoutComments = (code: string) => code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

const ENGLISH_PATTERNS = [
    /\b(?:label|accessibilityLabel|accessibilityHint|hint|placeholder|title|caption|headline|line|subtitle|error|heading|note|message|text)="[^"]*[A-Za-z]{2}[^"]*"/g,
    /\b(?:label|title|text|body|heading|line|note|message|legend|headline|placeholder|accessibilityHint|accessibilityLabel|subtitle|caption): ['`][^'`]*[A-Za-z]{2}[^'`]*['`]/g,
    />\s*[A-Z][a-z][^<>{}();=]*</g,
    />\s*[a-z]{2,}\s*</g,
    /`[A-Z][a-z]+ [^`]*\$\{/g,
    /\{'[^']*[A-Za-z]{2}[^']*'\}/g,
    /Alert\.alert\(\s*'/g,
];

/**
 * What the scan may meet: the page editor's English twins, left for its own wave; a type's
 * `=> Promise<…>`; and an error only the log sees (the person sees RESOLVE_FAILED).
 */
const KEPT = [/OPEN_ONLINE = '[^']*'/g, /FOLDER_NO_EDITOR = '[^']*'/g, /=> Promise</g, /new Error\('[^']*'\)/g];

describe('the source', () => {
    const FILES = [
        'shell/page-reader.ts',
        'screens/page-blocks.tsx',
        'screens/page.tsx',
        'shell/page-conversation.ts',
        'screens/page-chat-context.tsx',
        'shell/page-menus.ts',
        'screens/page-menus.tsx',
        'shell/page-conflict.ts',
        'screens/page-conflict.tsx',
        'chat/page-review.ts',
        'screens/page-review.tsx',
        'screens/dataset-move.tsx',
    ];

    it('keeps no English of its own in the pages’ screens or their copy', () => {
        const offenders: string[] = [];
        for (const file of FILES) {
            let code = withoutComments(readFileSync(join(src, file), 'utf8'));
            for (const kept of KEPT) {
                code = code.replace(kept, '');
            }
            for (const pattern of ENGLISH_PATTERNS) {
                for (const match of code.matchAll(pattern)) {
                    offenders.push(`${file}: ${match[0].trim()}`);
                }
            }
            const strings = code.match(/'[A-Z][a-z]+[ ,.:!?…][^']*'/g) ?? [];
            offenders.push(...strings.map((found) => `${file}: ${found}`));
        }
        expect(offenders).toEqual([]);
    });

    it('drops the English twins and their TODOs', () => {
        const file = (name: string) => readFileSync(join(src, name), 'utf8');
        expect(file('chat/chat-view.ts')).not.toMatch(/OPEN_IN_BROWSER = |TODO\(i18n wave page/);
        expect(file('chat/composer.ts')).not.toMatch(/\bNO_ACCESS = /);
        expect(file('chat/long-press.ts')).not.toMatch(/export const (DELETE|CANCEL|UNDO) = |TODO\(i18n wave page/);
        expect(file('shell/space-library.ts')).not.toContain('SPACE_UNAVAILABLE');
        expect(file('shell/space-items.ts')).not.toMatch(/PLACE_DATASET|MOVE_DATASET = 'Move…'/);
        for (const name of FILES) {
            expect(file(name), name).not.toMatch(
                /TODO\(i18n wave (page reader|page menus|page review|page conflict)\)/,
            );
        }
    });
});

describe('the reader’s rows note, in any zone and any locale', () => {
    it('counts with the locale’s numbers', () => {
        const note = viewRowsNote({ rows: Array.from({ length: 30 }, () => []), truncated: false, maxRows: 1000 })!;
        expect(note).toMatchObject({ key: 'app.pages:view.rows-shown' });
        expect(say(en, { ...note, values: { ...note.values, count: 1200 } })).toBe('Showing 25 of 1,200 rows.');
        expect(say(en, saidDeleteMessageLead())).toMatch(/^Its subpage will be deleted with it\. /);
    });
});

function saidDeleteMessageLead(): Words {
    return deleteMessage([{ title: 'Q1' }]).lead;
}

// The delete message's bullets are said with the subpages' own titles.
describe('the delete confirm’s subpages', () => {
    it('lists each subpage’s title as it is, under the lead', () => {
        const said = saidDeleteMessage(deleteMessage([{ title: 'Q1' }, { title: ' ' }]), (line) => sayLine(xa, line));
        expect(said).toContain('• Q1');
        expect(said.startsWith('[')).toBe(true);
    });
});
