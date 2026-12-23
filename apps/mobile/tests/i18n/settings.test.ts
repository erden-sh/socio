import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import type { Dictionary } from '@socio/i18n/keys';

import { BUNDLED } from '../../src/i18n/bundled';
import { createAppI18n } from '../../src/i18n/instance';
import { say, SETTINGS, type Translate, type Words } from '../../src/i18n/words';
import { LEGAL_ROWS, LEGAL_SECTION } from '../../src/net/legal-links';
import {
    LINK,
    LINKED,
    linkHint,
    LINKS_UNREAD,
    methodLabel,
    NOT_LINKED,
    SIGN_IN_METHODS_NOTE,
    SIGN_IN_METHODS_TITLE,
    UNLINK,
    unlinkHint,
    unlinkQuestion,
} from '../../src/net/social-copy';
import { settingsRow } from '../../src/push/permission-ask';
import { type BuildInfo, originWords, versionWords } from '../../src/shell/build-info';
import {
    KEEP_FAILED,
    KEEP_NEEDS_UPDATE,
    KEEP_OFFLINE_TOGGLE,
    keptSpaceRows,
    KEPT_SPACES_SECTION,
} from '../../src/shell/keep-offline';
import { LANGUAGE_COPY, languageRows } from '../../src/shell/language';
import {
    BLOCK_COPY,
    CHANNELS_NOTE,
    channelOnLabel,
    channelRows,
    channelShowsLabel,
    channelSwitch,
    CONTENT_CHOICES,
    INTRO,
    LOAD_FAILED,
    LOADING,
    NO_ANSWER,
    NOTIFICATIONS_ROW,
    NOTIFICATIONS_TITLE,
    phoneLabelLine,
    PRESENCE_ROW,
    SAVE_FAILED,
    SECTION_TITLES,
    SHOW_TEXT_PENDING,
    SHOW_TEXT_ROW,
    TEST_COPY,
    testLine,
    TRY_AGAIN,
} from '../../src/shell/notification-settings';
import { serverVersionWords } from '../../src/shell/server-version';
import {
    ACCOUNT_NOTE,
    ACCOUNT_TITLE,
    accountRow,
    ADVANCED_ROW,
    ADVANCED_TITLE,
    APPEARANCE_CHOICES,
    APPEARANCE_HINT,
    APPEARANCE_TITLE,
    appearanceLabel,
    BUILD_COPY,
    CACHE_COPY,
    cacheLabel,
    cacheLine,
    CLEAR_CACHE_FAILED,
    CLEAR_CACHE_QUESTION,
    FEEDBACK_TITLE,
    HAPTICS_ROW,
    SETTINGS_HEADING,
    WEB_SETTINGS_ROW,
} from '../../src/shell/settings';
import { TECHNICAL_DETAILS_ROW } from '../../src/shell/technical-details';
import {
    REMOVE_ROW,
    REMOVE_SECTION_TITLE,
    removeRowLabel,
    removeWorkspaceNote,
    removeWorkspaceQuestion,
} from '../../src/shell/workspaces';

// Mobile i18n wave 3: Settings and its pages (Notifications, Language, Sign-in methods, Legal, the
// local cache, the kept Spaces, Remove from this device and the version footer) say every line
// through `app.settings`. As in wave 2, the tests run under Node, so a screen "renders" as its copy
// tables and view models said through the app's own i18next instance, and its source is read for
// English left in it.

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

const ENGLISH = leaves(read('en-US', SETTINGS));

const PLURALS = new Set(['zero', 'one', 'two', 'few', 'many', 'other']);

/** Values for any key's variables: names and numbers as data, lists as lists. */
const VALUES: Record<string, string | number | readonly string[]> = {
    group: 'Appearance',
    choice: 'Dark',
    position: 2,
    total: 3,
    name: 'Acme',
    email: 'ada@example.test',
    language: 'English (United States)',
    size: 348_160,
    line: '12 pages',
    version: '0.2.1',
    build: '2829',
    variant: 'Preview',
    commit: '1a2b3c4',
    built: 'Built Nov 9, 2026',
    date: Date.UTC(2026, 10, 9),
    label: 'Socio app on Pixel',
    workspace: 'Acme',
    channel: 'Telegram',
    targets: ['Pixel', 'Firefox on Mac'],
    reports: ['Telegram (1 sent)'],
    counts: ['2 sent', '1 failed'],
    provider: 'Google',
    // The app lock's workspaces, a list.
    names: ['Acme', 'Globex'],
    // People's questions: a person's first name.
    first: 'Bob',
    count: 2,
};

/** A leaf key as a line: its base, context and a count when it is a plural form. */
function lineOf(leaf: string): Words {
    const [base = '', ...rest] = leaf.split('_');
    const plural = rest.length > 0 && PLURALS.has(rest.at(-1)!) ? rest.pop() : undefined;
    const values: Record<string, string | number | readonly string[]> = { ...VALUES };
    if (plural !== undefined) {
        values.count = plural === 'one' ? 1 : 3;
    }
    if (rest.length > 0) {
        values.context = rest.join('_');
    }
    if (leaf === 'build.built_raw') {
        values.date = '2026-11-09T12:00:00Z';
    }
    return { key: `${SETTINGS}:${base}`, values };
}

const BUILD: BuildInfo = {
    version: '0.2.1',
    build: 2829,
    variant: 'preview',
    commit: '1a2b3c4d5e',
    date: '2026-11-09',
};

const CHANNELS = [
    {
        id: 'push',
        label: 'Push notifications',
        enabled: true,
        content: 'message' as const,
        targets: [{ id: 'sub-phone', label: 'Pixel' }],
    },
    { id: 'telegram', label: 'Telegram', enabled: false, content: 'private' as const, targets: [] },
];

/** What Settings and its pages say, from their copy tables and view models. */
const SURFACES: readonly Words[] = [
    // Settings.
    SETTINGS_HEADING.title,
    SETTINGS_HEADING.description,
    APPEARANCE_TITLE,
    APPEARANCE_HINT,
    ...APPEARANCE_CHOICES.flatMap((choice) => [choice.label, appearanceLabel(choice.value)]),
    FEEDBACK_TITLE,
    HAPTICS_ROW.title,
    HAPTICS_ROW.subtitle,
    ACCOUNT_TITLE,
    ACCOUNT_NOTE,
    accountRow({ name: 'Ada', email: 'ada@example.test' })!.accessibilityLabel,
    accountRow({ name: null, email: 'ada@example.test' })!.accessibilityLabel,
    ADVANCED_TITLE,
    ADVANCED_ROW.title,
    ADVANCED_ROW.subtitle,
    TECHNICAL_DETAILS_ROW.title,
    TECHNICAL_DETAILS_ROW.subtitle,
    ...Object.values(CACHE_COPY),
    cacheLine(null),
    cacheLine(348_160),
    cacheLabel(348_160),
    ...Object.values(CLEAR_CACHE_QUESTION),
    CLEAR_CACHE_FAILED,
    KEPT_SPACES_SECTION.title,
    KEPT_SPACES_SECTION.note,
    ...keptSpaceRows(
        ['a', 'b'],
        [
            { id: 'a', name: 'Everyday' },
            { id: 'b', name: 'Ops' },
        ],
        new Map([['a', { pages: 1, bytes: 900 }]]),
    ).flatMap((row) => [row.line, row.label]),
    KEEP_FAILED,
    KEEP_NEEDS_UPDATE,
    KEEP_OFFLINE_TOGGLE.label,
    KEEP_OFFLINE_TOGGLE.hint,
    WEB_SETTINGS_ROW.section,
    WEB_SETTINGS_ROW.title,
    WEB_SETTINGS_ROW.subtitle,
    WEB_SETTINGS_ROW.hint,
    REMOVE_SECTION_TITLE,
    REMOVE_ROW,
    removeRowLabel('Acme'),
    removeWorkspaceNote('Acme'),
    ...[0, 1, 4, null].flatMap((unsent) => Object.values(removeWorkspaceQuestion('Acme', unsent))),
    LEGAL_SECTION.title,
    LEGAL_SECTION.hint,
    LEGAL_SECTION.publisher,
    ...LEGAL_ROWS.map((row) => row.title),
    // The version footer.
    versionWords(BUILD),
    versionWords({ ...BUILD, build: null, variant: 'production' }),
    versionWords({ ...BUILD, variant: 'development' }),
    originWords(BUILD)!,
    originWords({ ...BUILD, date: null })!,
    originWords({ ...BUILD, commit: null })!,
    originWords({ ...BUILD, commit: null, date: 'a while ago' })!,
    serverVersionWords('0.51.0', { version: '0.51.0', commit: '1a2b3c4d' }, false)!,
    serverVersionWords('0.51.0', null, true)!,
    BUILD_COPY.hint,
    BUILD_COPY.copied,
    // Language.
    LANGUAGE_COPY.title,
    LANGUAGE_COPY.note,
    LANGUAGE_COPY.failed,
    ...languageRows(['en-US', 'es-419', 'es-US', 'pt-BR', 'en-XA'], 'en-US').map((row) => row.label),
    // Notifications, in Settings and on its page.
    NOTIFICATIONS_TITLE,
    NOTIFICATIONS_ROW.title,
    NOTIFICATIONS_ROW.subtitle,
    ...(['undetermined', 'denied'] as const).flatMap((permission) => {
        const row = settingsRow('available', permission)!;
        return 'subtitle' in row ? [row.title, row.subtitle] : [row.title];
    }),
    settingsRow('build', null)!.title,
    INTRO,
    CHANNELS_NOTE,
    ...Object.values(SECTION_TITLES),
    channelSwitch(true),
    channelSwitch(false),
    channelOnLabel('Telegram'),
    channelShowsLabel('Telegram'),
    ...channelRows(CHANNELS).map((row) => row.reaches as Words),
    ...CONTENT_CHOICES.flatMap((choice) => [choice.label, choice.note]),
    SHOW_TEXT_ROW.title,
    SHOW_TEXT_ROW.subtitle,
    SHOW_TEXT_PENDING,
    PRESENCE_ROW.title,
    PRESENCE_ROW.subtitle,
    phoneLabelLine('Socio app on Pixel', 'Acme'),
    ...Object.values(TEST_COPY),
    testLine(
        [
            { channel: 'push', sent: 2, failed: 1 },
            { channel: 'telegram', sent: 1, failed: 0 },
        ],
        CHANNELS,
    ),
    LOADING,
    LOAD_FAILED,
    SAVE_FAILED,
    NO_ANSWER,
    TRY_AGAIN,
    ...Object.values(BLOCK_COPY),
    // Sign-in methods.
    SIGN_IN_METHODS_TITLE,
    SIGN_IN_METHODS_NOTE,
    LINK,
    UNLINK,
    NOT_LINKED,
    LINKED,
    LINKS_UNREAD,
    ...(['google', 'apple'] as const).flatMap((provider) => [
        methodLabel(provider, NOT_LINKED),
        methodLabel(provider, 'ada@example.test'),
        linkHint(provider),
        unlinkHint(provider),
        ...Object.values(unlinkQuestion(provider)),
    ]),
];

/** Every leaf key, as a line, so a key only a screen names is said too. */
const EVERY_KEY: readonly Words[] = [...ENGLISH.keys()].map(lineOf);

const translate = (locale: string, bundled = BUNDLED): Translate => {
    const { i18n } = createAppI18n(locale, bundled);
    return (key, options) => i18n.t(key, options as never) as unknown as string;
};
const en = translate('en-US');

describe('Settings in another language', () => {
    // en-XA is made from en-US, so every line said in it shows whether it went through a key: a line
    // left in English, a raw key or an unfilled variable would show plain.
    const t = translate('en-XA');
    it('en-XA: every line is said, with no raw key and no English left', () => {
        expect(SURFACES.findIndex((line) => line === undefined || line === null)).toBe(-1);
        const offenders: string[] = [];
        for (const line of [...SURFACES, ...EVERY_KEY]) {
            const english = say(en, line);
            const words = say(t, line);
            const raw = words.includes(`${SETTINGS}:`) || words.includes('common:') || words.includes(line.key);
            const left = !words.startsWith('[') || words === english;
            const unfilled = /\{\{|\}\}/.test(words);
            if (raw || left || unfilled) {
                offenders.push(`${line.key} ${JSON.stringify(line.values ?? {})}: ${words}`);
            }
        }
        expect(offenders).toEqual([]);
        expect(EVERY_KEY.length).toBeGreaterThan(140);
    });

    it('formats sizes, dates and lists through Intl, in the English it said before', () => {
        expect(say(en, cacheLine(3_400_000))).toBe('3.4 MB on this phone');
        expect(say(en, versionWords(BUILD))).toBe('Version 0.2.1 (2829) · Preview');
        expect(say(en, versionWords({ ...BUILD, variant: 'production' }))).toBe('Version 0.2.1 (2829)');
        expect(say(en, originWords(BUILD)!)).toBe('Commit 1a2b3c4 · Built Nov 9, 2026');
        // The build's calendar day, in no time zone: never the day before west of UTC.
        expect(say(en, originWords({ ...BUILD, commit: null, date: '2026-01-01T23:30:00-08:00' })!)).toBe(
            'Built Jan 1, 2026',
        );
        expect(say(en, serverVersionWords('0.51.0', { version: '0.51.0', commit: '1a2b3c4d' }, true)!)).toBe(
            'Server: Socio v0.51.0 (1a2b3c4) · last known',
        );
        expect(
            say(
                en,
                testLine(
                    [
                        { channel: 'push', sent: 2, failed: 0 },
                        { channel: 'telegram', sent: 0, failed: 1 },
                    ],
                    CHANNELS,
                ),
            ),
        ).toBe('Sent to Push notifications (2 sent) and Telegram (1 failed).');
        expect(say(en, removeWorkspaceQuestion('Acme', 1234).message)).toMatch(
            / 1,234 unsent items will be deleted too\.$/,
        );
    });
});

/** A sparse es-419, as an exported translation might be, built here: the repository has none yet. */
const SPARSE_SPANISH = {
    [SETTINGS]: { title: 'Configuración', cache: { title: 'Caché local' } },
};

describe('a key a language lacks', () => {
    it('falls back to en-US’s words, never the key', () => {
        const t = translate('es-419', { ...BUNDLED, 'es-419': SPARSE_SPANISH as Record<string, Dictionary> });
        expect(say(t, SETTINGS_HEADING.title)).toBe('Configuración');
        expect(say(t, CACHE_COPY.title)).toBe('Caché local');
        expect(say(t, CACHE_COPY.clear)).toBe('Clear cache');
        expect(say(t, LANGUAGE_COPY.title)).toBe('Language');
        expect(say(t, removeWorkspaceQuestion('Acme', 2).message)).toMatch(/^You’ll be signed out of Acme/);
        expect(say(t, LEGAL_SECTION.publisher)).toBe('Socio by Ingenio Ventures Inc.');
    });
});

/** Settings and its pages, and the screens that draw their view models. */
const SCREENS = [
    'screens/settings.tsx',
    'screens/notifications.tsx',
    'screens/notification-permission-row.tsx',
    'screens/sign-in-methods.tsx',
    'screens/legal-links.tsx',
    'screens/keep-offline-toggle.tsx',
    'screens/remove-workspace.ts',
];

const withoutComments = (code: string) => code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

describe('Settings’ source', () => {
    it('keeps no English of its own: every label, hint and line is a key', () => {
        const offenders: string[] = [];
        for (const file of SCREENS) {
            let code = withoutComments(readFileSync(join(src, file), 'utf8'));
            if (file === 'screens/sign-in-methods.tsx') {
                // The development builds' test account field: a test build's tool, as Diagnostics is.
                code = code.replace(/<Field\s+label="Test account \(development\)"[\s\S]*?\/>/, '');
            }
            const patterns = [
                /\b(?:label|accessibilityLabel|accessibilityHint|hint|placeholder|title|footer|subtitle|error)="[^"]*[A-Za-z]{2}[^"]*"/g,
                /\b(?:label|title|text): '[^']*[A-Za-z]{2}[^']*'/g,
                />\s*[A-Z][a-z][^<>{}();=]*</g,
                /`[A-Z][a-z]+ [^`]*\$\{/g,
                /\{'[^']*[A-Za-z]{2}[^']*'\}/g,
                /Alert\.alert\(\s*'/g,
            ];
            for (const pattern of patterns) {
                for (const match of code.matchAll(pattern)) {
                    offenders.push(`${file}: ${match[0].trim()}`);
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
            for (const match of code.matchAll(/\bsettings\(\s*'([^']+)'/g)) {
                named.add(match[1]!);
            }
            for (const match of code.matchAll(/\bline\('([^']+)'/g)) {
                if (file.endsWith('shell/notification-settings.ts')) {
                    named.add(`notifications.${match[1]!}`);
                }
            }
        }
        expect(named.size).toBeGreaterThan(80);
        const missing = [...named].filter(
            (key) => !ENGLISH.has(key) && ![...ENGLISH.keys()].some((leaf) => leaf.startsWith(`${key}_`)),
        );
        expect(missing).toEqual([]);
    });
});
