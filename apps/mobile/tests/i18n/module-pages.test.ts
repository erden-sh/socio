import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import type { Dictionary } from '@socio/i18n/keys';

import { BUNDLED } from '../../src/i18n/bundled';
import { createAppI18n } from '../../src/i18n/instance';
import { MODULE_NAMES, say, type Translate, type Words } from '../../src/i18n/words';
import { MEDIA_TITLE } from '../../src/shell/media';
import { MODULES, moduleEntry, moduleLine, moduleNavLine, moduleTitleLine } from '../../src/shell/modules';
import { RUNS_TITLE } from '../../src/shell/runs';
import { ACTIVITY_TITLE, SCHEDULES_TITLE } from '../../src/shell/schedules';

// Mobile i18n wave: module pages. The module table holds no English: each feature's name is a key of
// the web's `modules` namespace (its title, its member title, its navigation label), and every screen
// that names a module (the module pages' bars and missing pages, the Board, the dataset and dashboard
// pages, a page's missing Space, the drawer's Settings) says it, so a feature is called one thing on
// the web and on the phone, in every language. Where a plain string is needed (a bar's title, a
// route's label), it is the said words.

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

/**
 * What the phone said before this wave, from the module table's own English: each module's title,
 * its member title and its navigation label, for admins and for members.
 */
const ENGLISH: Readonly<Record<string, readonly [title: string, member: string, nav: string]>> = {
    chat: ['Chat', 'Chat', 'Chat'],
    spaces: ['Spaces', 'Spaces', 'Spaces'],
    activity: ['Activity', 'Activity', 'Scheduled & activity'],
    memories: ['Memories', 'Memories', 'Memories'],
    data: ['Data', 'Data', 'Data'],
    dashboards: ['Dashboards', 'Dashboards', 'Dashboards'],
    erden: ['Erden', 'Erden', 'Erden'],
    approvals: ['Approvals', 'Approvals', 'Approvals'],
    media: ['Media', 'Media', 'Media'],
    apps: ['Apps', 'Apps', 'Apps'],
    schedules: ['Schedules & jobs', 'Schedules & jobs', 'Schedules'],
    plugins: ['Extensions', 'Extensions', 'Extensions'],
    learning: ['Learning', 'Skills', 'Learning'],
    issues: ['Issues', 'Issues', 'Issues'],
    runs: ['Runs', 'Runs', 'Runs'],
    dots: ['Socios', 'Socios', 'Socios'],
    'connected-agents': ['Connected agents', 'Connected agents', 'Connected agents'],
    telegram: ['Telegram', 'Telegram', 'Telegram'],
    settings: ['Settings', 'Settings', 'Settings & setup'],
    operations: ['Operations', 'Operations', 'Operations'],
    operator: ['Platform', 'Platform', 'Platform'],
    ask: ['Ask a socio', 'Ask a socio', 'Ask a socio'],
    help: ['Help', 'Help', 'Help'],
};

/** Every line the module table gives, for both roles. */
const LINES: readonly Words[] = MODULES.flatMap((entry) => [
    moduleTitleLine(entry),
    moduleLine(entry, true),
    moduleLine(entry, false),
    moduleNavLine(entry, true),
    moduleNavLine(entry, false),
]);

/** The web's `modules` keys the phone says: every module's title, Learning's member title, three nav labels. */
const REUSED = [
    ...Object.keys(ENGLISH).map((id) => `modules:title.${id}`),
    'modules:member-title.learning',
    'modules:nav.activity',
    'modules:nav.schedules',
    'modules:nav.settings',
];

describe('the module table’s names', () => {
    it('says what the phone said before, in en-US', () => {
        expect(MODULES.map((entry) => entry.id).sort()).toEqual(Object.keys(ENGLISH).sort());
        for (const entry of MODULES) {
            const [title, member, nav] = ENGLISH[entry.id]!;
            expect(say(en, moduleTitleLine(entry)), entry.id).toBe(title);
            expect(say(en, moduleLine(entry, true)), entry.id).toBe(title);
            expect(say(en, moduleLine(entry, false)), entry.id).toBe(member);
            expect(say(en, moduleNavLine(entry, true)), entry.id).toBe(entry.id === 'learning' ? title : nav);
            expect(say(en, moduleNavLine(entry, false)), entry.id).toBe(entry.id === 'learning' ? member : nav);
        }
    });

    it('gives the module pages’ bars the same words', () => {
        expect([ACTIVITY_TITLE, SCHEDULES_TITLE, RUNS_TITLE, MEDIA_TITLE].map((line) => say(en, line))).toEqual([
            'Scheduled & activity',
            'Schedules & jobs',
            'Runs',
            'Media',
        ]);
        expect([ACTIVITY_TITLE, SCHEDULES_TITLE, RUNS_TITLE, MEDIA_TITLE]).toEqual([
            { key: 'modules:nav.activity' },
            { key: 'modules:title.schedules' },
            { key: 'modules:title.runs' },
            { key: 'modules:title.media' },
        ]);
        const learning = moduleEntry('learning');
        expect([say(en, moduleLine(learning, true)), say(en, moduleLine(learning, false))]).toEqual([
            'Learning',
            'Skills',
        ]);
    });

    it('en-XA: every name is said, with no raw key and no English left', () => {
        const t = translate('en-XA');
        const offenders = LINES.filter((line) => {
            const words = say(t, line);
            return !words.startsWith('[') || words === say(en, line) || words.includes(`${MODULE_NAMES}:`);
        }).map((line) => `${line.key}: ${say(t, line)}`);
        expect(offenders).toEqual([]);
    });

    it('falls back to en-US key by key in a locale that lacks a name, never the raw key', () => {
        const SPANISH = {
            [MODULE_NAMES]: { title: { memories: 'Memorias' }, 'member-title': { learning: 'Habilidades' } },
        };
        const t = translate('es-419', { ...BUNDLED, 'es-419': SPANISH as Record<string, Dictionary> });
        expect(say(t, moduleTitleLine(moduleEntry('memories')))).toBe('Memorias');
        expect(say(t, moduleLine(moduleEntry('learning'), false))).toBe('Habilidades');
        expect(say(t, moduleLine(moduleEntry('learning'), true))).toBe('Learning');
        expect(say(t, RUNS_TITLE)).toBe('Runs');
        expect(say(t, ACTIVITY_TITLE)).toBe('Scheduled & activity');
    });

    it('says exactly the reused keys, and each is in en-US: dropping one fails here, not on a phone', () => {
        expect([...new Set(LINES.map((line) => line.key))].sort()).toEqual([...REUSED].sort());
        const missingFrom = (dictionary: Dictionary) => {
            const english = leaves(dictionary);
            return REUSED.filter((full) => !english.has(full.slice(`${MODULE_NAMES}:`.length)));
        };
        const modules = read('en-US', MODULE_NAMES);
        expect(missingFrom(modules)).toEqual([]);
        const title = { ...(modules.title as Dictionary) };
        delete title.runs;
        expect(missingFrom({ ...modules, title })).toEqual(['modules:title.runs']);
        const nav = { ...(modules.nav as Dictionary) };
        delete nav.activity;
        expect(missingFrom({ ...modules, nav })).toEqual(['modules:nav.activity']);
    });
});

const withoutComments = (code: string) => code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

/** Every script in src/. */
function scripts(dir = src): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const at = join(dir, entry.name);
        return entry.isDirectory() ? scripts(at) : /\.tsx?$/.test(entry.name) ? [at] : [];
    });
}

describe('the source', () => {
    it('keeps no English in the module table, and no TODO for this wave', () => {
        const table = withoutComments(readFileSync(join(src, 'shell/modules.ts'), 'utf8'));
        expect(table).not.toMatch(/\b(?:title|memberTitle|navLabel): '/);
        expect(table).not.toMatch(/readonly (?:title|memberTitle|navLabel)\??: string/);
        for (const file of scripts()) {
            expect(readFileSync(file, 'utf8'), file).not.toContain('TODO(i18n wave module pages)');
        }
    });

    it('names no module by English: every screen says the line', () => {
        const offenders: string[] = [];
        for (const file of scripts()) {
            const code = withoutComments(readFileSync(file, 'utf8'));
            const found = [
                ...(code.match(/\b(?:moduleTitle|moduleNavLabel)\(/g) ?? []),
                ...(code.match(/moduleEntry\([^)]*\)\.(?:title|memberTitle|navLabel)\b/g) ?? []),
                ...(code.match(/\b[A-Z][A-Z_]*\.(?:title|memberTitle|navLabel)\b/g) ?? []).filter((use) =>
                    /^(?:MODULE|DATA|SPACES|CHAT|APPROVALS|ISSUES|ISSUES_MODULE|SETTINGS_MODULE|ACTIVITY|MEMORIES)\./.test(
                        use,
                    ),
                ),
                ...(code.match(/export const (?:ACTIVITY|SCHEDULES|RUNS|MEDIA)_TITLE = '/g) ?? []),
            ];
            offenders.push(...found.map((use) => `${file.slice(src.length + 1)}: ${use}`));
        }
        expect(offenders).toEqual([]);
    });

    it('says the names where a plain string is needed', () => {
        const screen = (file: string) => readFileSync(join(src, 'screens', file), 'utf8');
        expect(screen('drawer-panel.tsx')).toContain('say(moduleTitleLine(moduleEntry(row.action.id)))');
        expect(screen('page.tsx')).toContain('?? say(moduleTitleLine(SPACES))');
        expect(screen('page.tsx')).toContain('useNativeBar({ title: say(props.title) })');
        expect(screen('board.tsx')).toContain('title: say(moduleTitleLine(ISSUES_MODULE))');
        expect(screen('dataset.tsx')).toContain('say(view?.title ?? moduleTitleLine(DATA))');
        expect(screen('dataset-view.tsx')).toContain('?? say(moduleTitleLine(DATA))');
        expect(screen('media-file.tsx')).toContain('title: say(moduleTitleLine(MODULE))');
        expect(screen('media.tsx')).toContain("folder === '' ? say(MEDIA_TITLE)");
        expect(screen('runs.tsx')).toContain('row?.title ?? say(RUNS_TITLE)');
        expect(screen('dashboards.tsx')).toContain('title: say(moduleTitleLine(MODULE))');
        expect(screen('dashboard.tsx')).toContain('?? say(moduleTitleLine(MODULE))');
        expect(screen('learning.tsx')).toContain('title: say(moduleLine(MODULE, admin))');
    });
});
