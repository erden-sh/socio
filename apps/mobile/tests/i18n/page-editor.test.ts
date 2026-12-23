import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import type { Dictionary } from '@socio/i18n/keys';
import { pageDraftError } from '@socio/shared/pages/page-draft';

import { ACTIONS } from '../../src/chat/long-press';
import {
    advancedLine,
    COULDNT_SAVE,
    draftProblem,
    EDIT_PAGE,
    EDIT_REVIEW_DRAFT,
    type EditorOutbox,
    PAGE_LIMITS,
    REVIEW_CANT_SAVE,
    REVIEW_EDITS_HERE,
    reviewEditLine,
    SAVED,
    SAVING,
    SHOW_RICH,
    SHOW_SOURCE,
    SOURCE_HEADING,
    SOURCE_LABEL,
    TITLE_FIELD_LABEL,
    WAITING_TO_SEND,
} from '../../src/editor/page-editor';
import {
    PASTE_ADDING,
    PASTE_CANT_EDIT,
    PASTE_FAILED,
    PASTE_NEEDS_CONNECTION,
    PASTE_NOTHING,
    PHOTO_NEEDS_CONNECTION,
} from '../../src/editor/paste-image';
import { MERGE_CLASHED, PASTE_IMAGE_LATER } from '../../src/editor/session';
import {
    FORMAT_BUTTONS,
    HISTORY_BUTTONS,
    LINK_INVALID,
    LINK_PROMPT_EDIT_TITLE,
    LINK_PROMPT_LABEL,
    LINK_PROMPT_TITLE,
    LINK_REMOVE,
    ADD_PHOTO_BUTTON,
    PASTE_IMAGE_BUTTON,
    TOOLBAR_LABEL,
} from '../../src/editor/toolbar';
import { BUNDLED } from '../../src/i18n/bundled';
import { createAppI18n } from '../../src/i18n/instance';
import { type Line, PAGES, say, type Translate, type Words } from '../../src/i18n/words';
import { FOLDER_NO_EDITOR, LOADING_PAGE, OPEN_ONLINE_LINE } from '../../src/shell/page-reader';
import { UNTITLED_PAGE_LINE } from '../../src/shell/space-library';

// Mobile i18n wave: the page editor (screens/page-editor.tsx, its bar, toolbar and paste, and
// src/editor's view models). Every word it says is a line: `app.pages`' `editor.*` keys, and the
// web's own where the web's page view and editor say the same words with the same meaning (`pages`,
// `pages.editor`), or a Space's (`app.spaces`). A page's title and text, and the WebView's own words,
// are data and stay as they come. In en-US the editor says exactly what it said before.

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

const NO_ROWS: EditorOutbox = { rows: () => [], unsent: () => [], resolve: () => null };
const TOO_LONG = { title: 'Roadmap', content: 'x'.repeat(100_001) };

/** Every line the editor says, with the English it said before this wave. */
const BEFORE: readonly (readonly [Line, string])[] = [
    [EDIT_PAGE, 'Edit page'],
    [EDIT_REVIEW_DRAFT, 'Edit draft'],
    [FOLDER_NO_EDITOR, 'This is a folder: it has no text to edit. Turn it back into a page to edit it.'],
    [OPEN_ONLINE_LINE, 'Open it once you’re online'],
    [LOADING_PAGE, 'Loading page…'],
    [SHOW_RICH, 'Visual editor'],
    [SHOW_SOURCE, 'Markdown source'],
    [SOURCE_HEADING, 'Markdown source'],
    [SOURCE_LABEL, 'Page Markdown'],
    [TITLE_FIELD_LABEL, 'Page title'],
    [UNTITLED_PAGE_LINE, 'Untitled page'],
    [SAVED, 'Saved'],
    [SAVING, 'Saving…'],
    [WAITING_TO_SEND, 'Waiting to send'],
    [COULDNT_SAVE, 'Couldn’t save'],
    [REVIEW_EDITS_HERE, 'Your edits stay on this phone until you save the review.'],
    [REVIEW_CANT_SAVE, 'Can’t save yet'],
    [PAGE_LIMITS, pageDraftError({ ...TOO_LONG, parentId: null })!],
    [draftProblem('limits', { title: 'Roadmap', content: ' ' }, 'review')!, 'Add some text to save this page.'],
    [advancedLine(NO_ROWS, 'p1', 7), 'Revision 7 · base – · lane page:p1'],
    [
        MERGE_CLASHED,
        'A change made elsewhere touched the lines you were typing in, so your last few words were replaced. The page shows both changes up to then.',
    ],
    [PASTE_IMAGE_LATER, 'Pasting images into a page isn’t available on the phone yet.'],
    [PASTE_NEEDS_CONNECTION, 'Pasting images needs a connection'],
    [PASTE_ADDING, 'Adding the image…'],
    [PASTE_FAILED, 'The image couldn’t be added. Try again.'],
    [PASTE_NOTHING, 'There’s no image to paste.'],
    [PHOTO_NEEDS_CONNECTION, 'Adding photos needs a connection'],
    [PASTE_CANT_EDIT, 'You can’t edit pages in that Space.'],
    [ACTIONS.ok, 'OK'],
    [TOOLBAR_LABEL, 'Text formatting'],
    ...FORMAT_BUTTONS.map(
        (button, at) =>
            [
                button.label,
                [
                    'Bold',
                    'Italic',
                    'Heading 1',
                    'Heading 2',
                    'Heading 3',
                    'Bullet list',
                    'Numbered list',
                    'Task list',
                    'Quote',
                    'Code block',
                    'Add link',
                ][at]!,
            ] as const,
    ),
    [PASTE_IMAGE_BUTTON.label, 'Paste image'],
    [ADD_PHOTO_BUTTON.label, 'Add photo'],
    [HISTORY_BUTTONS[0]!.label, 'Undo'],
    [HISTORY_BUTTONS[1]!.label, 'Redo'],
    [LINK_PROMPT_TITLE, 'Add link'],
    [LINK_PROMPT_EDIT_TITLE, 'Edit link'],
    [LINK_PROMPT_LABEL, 'Link URL (https:// or an internal page link)'],
    [LINK_INVALID, 'Use a public http(s) URL or an internal page link.'],
    [LINK_REMOVE, 'Remove link'],
];

const everyLine = (): Words[] => BEFORE.map(([line]) => line).filter((line): line is Words => typeof line !== 'string');

/** The web's (and a Space's) keys the editor says, with their en-US words: dropping one fails. */
const REUSED: Readonly<Record<string, string>> = {
    'pages:missing.loading': 'Loading page…',
    'pages:document.menu.visual': 'Visual editor',
    'pages:document.menu.source': 'Markdown source',
    'pages:document.source.heading': 'Markdown source',
    'pages:document.source.label': 'Page Markdown',
    'pages:title.label': 'Page title',
    'pages:document.status.saving': 'Saving…',
    'pages:document.save-errors.invalid':
        'Use a title up to {{title, number}} characters and a document up to {{content, number}} characters. Your draft is still here.',
    'pages.editor:toolbar.label': 'Text formatting',
    'pages.editor:toolbar.bold': 'Bold',
    'pages.editor:toolbar.italic': 'Italic',
    'pages.editor:blocks.heading-1.title': 'Heading 1',
    'pages.editor:blocks.heading-2.title': 'Heading 2',
    'pages.editor:blocks.heading-3.title': 'Heading 3',
    'pages.editor:toolbar.bullet-list': 'Bullet list',
    'pages.editor:toolbar.numbered-list': 'Numbered list',
    'pages.editor:toolbar.quote': 'Quote',
    'pages.editor:toolbar.code-block': 'Code block',
    'pages.editor:toolbar.link': 'Add link',
    'pages.editor:toolbar.undo': 'Undo',
    'pages.editor:toolbar.redo': 'Redo',
    'pages.editor:link-prompt': 'Link URL (https:// or an internal page link)',
    'pages.editor:link-invalid': 'Use a public http(s) URL or an internal page link.',
    'app.spaces:section.offline': 'Open it once you’re online',
    'app.spaces:library.untitled-page': 'Untitled page',
    'app.spaces:library.waiting': 'Waiting to send',
    'app.pages:review.empty': 'Add some text to save this page.',
    'app.shell:actions.ok': 'OK',
};

const OWN = `${PAGES}:editor.`;

describe('the page editor in en-US', () => {
    it('says every line exactly as before', () => {
        expect(BEFORE.map(([line]) => sayEn(line))).toEqual(BEFORE.map(([, words]) => words));
    });

    it('says the save line and the review’s line as before', () => {
        expect(sayEn(reviewEditLine(undefined).text)).toBe('Your edits stay on this phone until you save the review.');
        const problem = draftProblem('limits', TOO_LONG, 'page');
        expect(problem).toEqual(PAGE_LIMITS);
        expect(sayEn(problem!)).toBe(
            'Use a title up to 160 characters and a document up to 100,000 characters. Your draft is still here.',
        );
        const review = reviewEditLine(draftProblem('limits', TOO_LONG, 'review'));
        expect([sayEn(review.text), sayEn(review.detail!)]).toEqual([
            'Can’t save yet',
            pageDraftError({ ...TOO_LONG, parentId: null }),
        ]);
        expect(draftProblem(undefined, TOO_LONG, 'page')).toBeUndefined();
    });

    it('keeps data as it is, never through a key', () => {
        // The lane and the WebView's own words come as they are; a revision has no thousands separator.
        expect(sayEn(advancedLine(NO_ROWS, 'A<b & *c_d*', 12345))).toBe(
            'Revision 12345 · base – · lane page:A<b & *c_d*',
        );
        // A review's problem the phone has no key for stays the words it came with.
        expect(draftProblem('A<b & *c_d*', { title: 'Roadmap', content: 'Fine' }, 'review')).toBe('A<b & *c_d*');
    });
});

describe('the page editor’s keys', () => {
    it('names only keys en-US has, and says every editor key of app.pages', () => {
        const said = new Set(everyLine().map((line) => line.key));
        const editorKeys = [...leaves(read('en-US', PAGES)).keys()]
            .filter((key) => key.startsWith('editor.'))
            .map((key) => `${PAGES}:${key}`);
        expect([...said].filter((key) => key.startsWith(OWN)).sort()).toEqual(editorKeys.sort());
        // Everything else it says is one of the web's (or a Space's) keys, pinned below.
        expect([...said].filter((key) => !key.startsWith(OWN)).sort()).toEqual(Object.keys(REUSED).sort());
    });

    it('reuses the web’s keys only where the English is the editor’s own, and fails if one goes', () => {
        for (const [key, words] of Object.entries(REUSED)) {
            const [ns, path] = key.split(':') as [string, string];
            expect(leaves(read('en-US', ns)).get(path), key).toBe(words);
        }
    });

    it('has a translator note for every editor key', () => {
        const notes = JSON.parse(readFileSync(join(locales, '../notes', `${PAGES}.json`), 'utf8')) as Record<
            string,
            string
        >;
        for (const key of leaves(read('en-US', PAGES)).keys()) {
            if (key.startsWith('editor.')) {
                expect(notes[key], key).toMatch(/\w/);
            }
        }
    });

    it('en-XA: every line is said, with no raw key and no English left', () => {
        const t = translate('en-XA');
        const offenders = everyLine()
            .filter((line) => {
                const words = say(t, line);
                return words === say(en, line) || /\b(app\.\w+|pages(\.editor)?):/.test(words);
            })
            .map((line) => `${line.key}: ${say(t, line)}`);
        expect(offenders).toEqual([]);
    });

    it('falls back to en-US key by key in a locale that lacks one, never the raw key', () => {
        const SPANISH = {
            [PAGES]: { editor: { saved: 'Guardado' } },
            'pages.editor': { toolbar: { bold: 'Negrita' } },
        };
        const t = translate('es-419', { ...BUNDLED, 'es-419': SPANISH as Record<string, Dictionary> });
        expect(say(t, SAVED)).toBe('Guardado');
        expect(say(t, FORMAT_BUTTONS[0]!.label)).toBe('Negrita');
        // Missing in es-419: en-US's words, never `app.pages:…` or `pages.editor:…`.
        expect(say(t, COULDNT_SAVE)).toBe('Couldn’t save');
        expect(say(t, FORMAT_BUTTONS[1]!.label)).toBe('Italic');
        expect(say(t, SAVING)).toBe('Saving…');
        expect(say(t, advancedLine(NO_ROWS, 'p1', 3))).toBe('Revision 3 · base – · lane page:p1');
    });
});

describe('the page editor’s source', () => {
    const withoutComments = (code: string) => code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

    it('holds no English of its own', () => {
        for (const file of [
            'screens/page-editor.tsx',
            'screens/page-editor-bar.tsx',
            'screens/page-editor-toolbar.tsx',
            'screens/page-editor-paste.ts',
            'screens/page-review-editor.tsx',
            'editor/page-editor.ts',
            'editor/toolbar.ts',
            'editor/paste-image.ts',
            'editor/session.ts',
        ]) {
            const code = withoutComments(readFileSync(join(src, file), 'utf8')).replace(/new Error\(`[^`]*`\)/g, '');
            const strings = [
                ...(code.match(/'[A-Z][a-z]+[ ,.:!?…’][^']*'/g) ?? []),
                ...(code.match(/\b(?:label|accessibilityLabel|placeholder|title)="[^"]*[A-Za-z]{2}[^"]*"/g) ?? []),
                ...(code.match(/\b(?:label|title|text): '[^']*[A-Za-z]{2}[^']*'/g) ?? []),
                ...(code.match(/`[A-Z][a-z]+ [^`]*\$\{/g) ?? []),
                ...(code.match(/>\s*[A-Z][a-z]+[^<{]*</g) ?? []).filter((found) => found !== '> Promise<'),
            ];
            expect(strings, file).toEqual([]);
        }
    });

    it('drops the reader’s English twins and every TODO of this wave', () => {
        const reader = readFileSync(join(src, 'shell/page-reader.ts'), 'utf8');
        expect(reader).not.toMatch(/export const OPEN_ONLINE = /);
        expect(reader).toContain("export const FOLDER_NO_EDITOR = line('editor.folder');");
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
            expect(readFileSync(file, 'utf8'), file).not.toContain('TODO(i18n wave page editor)');
        }
    });
});
