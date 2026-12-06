import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import type { Dictionary } from '@socio/i18n/keys';
import { NO_INFERENCE_MESSAGES } from '@socio/shared/inference';
import type { Dot, State } from '@socio/shared/types';

import { BUNDLED } from '../../src/i18n/bundled';
import { createAppI18n } from '../../src/i18n/instance';
import {
    CHAT,
    COMMON,
    common,
    HOME,
    ISSUE_SLOTS,
    MODULE_NAMES,
    say,
    SHELL,
    SOCIO_STATE,
    type Translate,
    WEB_COMPOSER,
    WEB_HOME,
    WEB_SHELL,
    type WordValue,
    type Words,
} from '../../src/i18n/words';
import {
    HOME_MENU_LABEL,
    homeMenu,
    PAUSE_ALL,
    PAUSE_FAILED,
    PAUSE_QUESTION,
    REPORT_ISSUE,
    RESUME_ALL,
} from '../../src/shell/account';
import type { ChatRow } from '../../src/shell/chat-list';
import {
    chosenHeading,
    NEW_CHAT_LINE,
    NO_INFERENCE_COPY,
    newChatView,
    newChatWithLabel,
    noInferenceMessage,
    PICKER_HINT,
    pickerLabel,
    pickerRowLabel,
    pickerSubtitle,
    PRIVACY_LINE,
    STARTER_HINT,
    starterLine,
    STARTERS,
    STARTERS_LABEL,
} from '../../src/shell/first-run';
import {
    ALL_CHATS,
    allChatsLabel,
    BOARD_LATER,
    DIAGNOSTICS,
    homeSections,
    homeSocios,
    homeTiles,
    MEMORIES_LATER,
    moreLine,
    NO_INSTRUCTIONS_LINE,
    PLACEHOLDER_LINE,
    SECTION_EMPTY,
    SECTION_TITLE,
    SOCIO_ROW_HINT,
    SOCIO_STATE_LINE,
    WORKSPACES_HINT,
    workspacesLabel,
} from '../../src/shell/home';
import { accountLabel } from '../../src/shell/more';
import type { ShellWorkspace } from '../../src/sync/shell';

// Mobile i18n wave 8: Home and New chat. Home's tiles, its Socios, Rooms and Recent chats sections,
// its bar's buttons, its ⋯ menu and its Diagnostics button, and New chat (the first run's screen)
// say `app.home`. What the web says the same way stays the web's key (`shell.dot-state`,
// `shell.home`, `shell`, `issues.slots`, `chat.composer`, `app.chat`'s no-model lines and All
// chats, `app.shell`'s Cancel and Account, `modules`), so it is translated once. As in the earlier
// waves the tests run under Node: a screen "renders" as its view models said through the app's own
// i18next instance, and its source is read for English left in it.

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

const ENGLISH = leaves(read('en-US', HOME));

const PLURALS = new Set(['zero', 'one', 'two', 'few', 'many', 'other']);

/** Values for any key's variables: names and texts as data, numbers as numbers. */
const VALUES: Record<string, WordValue> = {
    name: 'Sebas',
    state: 'Idle',
    label: 'Spaces',
    caption: '3 spaces',
    blurb: 'Keeps the team on track.',
    count: 2,
};

/** A leaf key as a line: its base, context and a count when it is a plural form. */
function lineOf(ns: string, leaf: string): Words {
    const [base = '', ...rest] = leaf.split('_');
    const plural = rest.length > 0 && PLURALS.has(rest.at(-1)!) ? rest.pop() : undefined;
    const values: Record<string, WordValue> = { ...VALUES };
    if (plural !== undefined) {
        values.count = plural === 'one' ? 1 : 3;
    }
    if (rest.length > 0) {
        values.context = rest.join('_');
    }
    return { key: `${ns}:${base}`, values };
}

const NAMESPACES = [
    HOME,
    SOCIO_STATE,
    WEB_HOME,
    WEB_SHELL,
    ISSUE_SLOTS,
    WEB_COMPOSER,
    CHAT,
    SHELL,
    MODULE_NAMES,
    COMMON,
];

const isWords = (value: unknown): value is Words =>
    typeof value === 'object' &&
    value !== null &&
    typeof (value as Words).key === 'string' &&
    NAMESPACES.includes((value as Words).key.split(':')[0]!);

/** Every line inside a view model, nested values included. */
function linesIn(value: unknown, found: Words[] = []): Words[] {
    if (isWords(value)) {
        found.push(value);
        for (const nested of Object.values(value.values ?? {})) {
            linesIn(nested, found);
        }
    } else if (Array.isArray(value)) {
        for (const item of value) {
            linesIn(item, found);
        }
    } else if (typeof value === 'object' && value !== null) {
        for (const item of Object.values(value)) {
            linesIn(item, found);
        }
    }
    return found;
}

// ----- Fixtures -----

const dot = (id: string, name: string, extra: Partial<Dot> = {}) =>
    ({
        id,
        name,
        spaceId: 'everyday',
        spaceIds: ['everyday'],
        instructions: '',
        researchAllowed: true,
        memoryAllowed: true,
        createdAt: 1,
        ...extra,
    }) as Dot;

const DOTS: Dot[] = [
    dot('sebas', 'Sebas', { createdAt: 1, character: 'sebas', instructions: 'Keeps the team on track.' }),
    dot('mine', 'Pip', { createdAt: 2, ownerId: 'u-ada' }),
    dot('manny', 'Manny', { createdAt: 3, character: 'manny' }),
];

const state = (paused: boolean, running = false) =>
    ({
        settings: { paused, rooms: { enabled: true } },
        tasks: running ? [{ dotId: 'manny', status: 'running' }] : [],
    }) as unknown as Pick<State, 'settings' | 'tasks'>;

const task = (status: string) => ({ status }) as State['tasks'][number];

const workspace = (inference?: NonNullable<ShellWorkspace['setup']['inference']>) =>
    ({ setup: inference === undefined ? {} : { inference } }) as Pick<ShellWorkspace, 'setup'>;

const chat = (id: string, title: string, room = false): ChatRow =>
    ({
        id,
        title,
        socio: 'Sebas',
        character: 'sebas',
        room,
        roomRole: null,
        unread: null,
        unreadLabel: null,
        titleLine: title,
        label: [title],
    }) as unknown as ChatRow;

const CHATS = [chat('r1', 'Team room', true), ...Array.from({ length: 12 }, (_, i) => chat(`c${i}`, `Chat ${i}`))];

const socios = [...homeSocios(DOTS, state(false, true)), ...homeSocios(DOTS, state(true))];

const HOME_SURFACES: readonly unknown[] = [
    socios,
    NO_INSTRUCTIONS_LINE,
    homeTiles({ spaces: 1, state: null }),
    homeTiles({ spaces: 3, state: { tasks: [task('scheduled')] }, openIssues: 0, waitingProposals: 0 }),
    homeTiles({
        spaces: 0,
        state: { tasks: [task('scheduled'), task('running')] },
        openIssues: 1_234,
        waitingProposals: 1,
    }),
    homeTiles({ spaces: 12, state: null, openIssues: 1, waitingProposals: 4 }),
    BOARD_LATER,
    MEMORIES_LATER,
    homeSections({ socios, chats: CHATS, state: state(false), collapsed: new Set() }),
    homeSections({ socios: [], chats: [], state: state(false), collapsed: new Set(['socios', 'rooms', 'recent']) }),
    SECTION_TITLE,
    SECTION_EMPTY,
    [moreLine(1), moreLine(4), allChatsLabel(1), allChatsLabel(4)],
    ALL_CHATS,
    SOCIO_ROW_HINT,
    socios.map((socio) => newChatWithLabel(socio.name)),
    [workspacesLabel('Acme'), WORKSPACES_HINT],
    [PLACEHOLDER_LINE, common('product'), DIAGNOSTICS],
    [homeMenu('admin', false), homeMenu('admin', true), homeMenu('member', false)],
    [HOME_MENU_LABEL, REPORT_ISSUE, PAUSE_ALL, RESUME_ALL, PAUSE_QUESTION, PAUSE_FAILED],
    [accountLabel(0), accountLabel(1), accountLabel(12)],
];

const views = [
    newChatView({ dots: DOTS, state: state(false), workspace: workspace() }),
    newChatView({ dots: DOTS, state: state(false), workspace: workspace(), picked: 'mine' }),
    newChatView({
        dots: DOTS,
        state: state(false),
        workspace: workspace({ available: false, byoAllowed: true }),
        picked: 'manny',
    }),
    newChatView({ dots: DOTS, state: state(true), workspace: workspace({ available: false, byoAllowed: false }) }),
].map((view) => view!);

const NEW_CHAT_SURFACES: readonly unknown[] = [
    views,
    views.map((view) => [
        pickerLabel(view.chosen.name),
        chosenHeading(view.chosen),
        view.socios.map((socio) => [pickerSubtitle(socio), pickerRowLabel(socio, true), pickerRowLabel(socio, false)]),
    ]),
    [PICKER_HINT, PRIVACY_LINE, STARTER_HINT, STARTERS_LABEL, NEW_CHAT_LINE],
    STARTERS.map(starterLine),
    NO_INFERENCE_COPY,
];

const SURFACES: readonly Words[] = linesIn([HOME_SURFACES, NEW_CHAT_SURFACES]);

/** Every leaf key of app.home, as a line, so a key only a screen names is said too. */
const EVERY_KEY: readonly Words[] = [...ENGLISH.keys()].map((leaf) => lineOf(HOME, leaf));

const translate = (locale: string, bundled = BUNDLED): Translate => {
    const { i18n } = createAppI18n(locale, bundled);
    return (key, options) => i18n.t(key, options as never) as unknown as string;
};
const en = translate('en-US');

describe('Home and New chat in another language', () => {
    // en-XA is made from en-US, so every line said in it shows whether it went through a key: a line
    // left in English, a raw key or an unfilled variable would show plain.
    const t = translate('en-XA');
    it('en-XA: every line is said, with no raw key and no English left', () => {
        const offenders: string[] = [];
        for (const line of [...SURFACES, ...EVERY_KEY]) {
            const english = say(en, line);
            const words = say(t, line);
            const raw = NAMESPACES.some((ns) => words.includes(`${ns}:`));
            const left = !words.startsWith('[') || words === english;
            const unfilled = /\{\{|\}\}/.test(words);
            if (raw || left || unfilled || words.includes(line.key)) {
                offenders.push(`${line.key} ${JSON.stringify(line.values ?? {})}: ${words}`);
            }
        }
        expect(offenders).toEqual([]);
        expect(SURFACES.length).toBeGreaterThan(150);
        expect(EVERY_KEY.length).toBeGreaterThan(35);
    });

    it('says every key of app.home from a surface, none only in the dictionary', () => {
        const said = new Set(SURFACES.map((line) => line.key));
        const unsaid = [...new Set(EVERY_KEY.map((line) => line.key))].filter((key) => !said.has(key));
        expect(unsaid).toEqual([]);
    });

    it('says the surfaces only through keys of the namespaces the app bundles', () => {
        const namespaces = new Set(SURFACES.map((line) => line.key.split(':')[0]!));
        expect([...namespaces].sort()).toEqual([...NAMESPACES].sort());
        for (const ns of namespaces) {
            expect(Object.keys(BUNDLED['en-US']!), ns).toContain(ns);
        }
    });

    it('counts with the locale’s numbers and plurals', () => {
        const tiles = homeTiles({
            spaces: 1,
            state: { tasks: [task('a')] },
            openIssues: 1_234,
            waitingProposals: 2_500,
        });
        expect(tiles.map((tile) => say(en, tile.caption))).toEqual([
            '1,234 open',
            '1 space',
            '1 scheduled task',
            '2,500 waiting',
        ]);
        expect(say(en, moreLine(1_500))).toBe('1,500 more');
        expect(say(en, allChatsLabel(1))).toBe('All chats, 1 more');
    });
});

describe('the English the screens said before', () => {
    it('says Home’s tiles, sections and rows as before, in en-US', () => {
        const [sebas, , manny] = homeSocios(DOTS, state(false, true));
        expect([say(en, sebas!.stateLine), say(en, sebas!.label)]).toEqual(['Idle', 'Sebas, Idle']);
        expect([say(en, manny!.stateLine), say(en, manny!.label)]).toEqual(['Working', 'Manny, Working']);
        expect(say(en, homeSocios(DOTS, state(true))[0]!.stateLine)).toBe('Paused');
        // A socio's own instructions are data; none is the web's line.
        expect(sebas!.blurb).toBe('Keeps the team on track.');
        expect(say(en, manny!.blurb as Words)).toBe('Ready when you are.');
        const tiles = homeTiles({ spaces: 3, state: null, waitingProposals: 0 });
        expect(tiles.map((tile) => say(en, tile.label))).toEqual(['Board', 'Spaces', 'Scheduled', 'Memories']);
        expect(tiles.map((tile) => say(en, tile.accessibilityLabel))).toEqual([
            'Board, The team’s issue tracker',
            'Spaces, 3 spaces',
            'Scheduled, 0 scheduled tasks',
            'Memories, Nothing waiting',
        ]);
        expect(say(en, MEMORIES_LATER)).toBe('What your socios know about you');
        expect(Object.values(SECTION_TITLE).map((line) => say(en, line))).toEqual(['Socios', 'Rooms', 'Recent chats']);
        expect(Object.values(SECTION_EMPTY).map((line) => say(en, line))).toEqual([
            'No socios yet',
            'No rooms yet',
            'No chats yet',
        ]);
        expect([say(en, ALL_CHATS), say(en, moreLine(3)), say(en, allChatsLabel(3))]).toEqual([
            'All chats',
            '3 more',
            'All chats, 3 more',
        ]);
        expect(say(en, SOCIO_ROW_HINT)).toBe('Opens its page');
        expect(say(en, newChatWithLabel('Sebas'))).toBe('New chat with Sebas');
        expect([say(en, workspacesLabel('Acme')), say(en, WORKSPACES_HINT)]).toEqual([
            'Acme, workspaces',
            'Opens your workspaces',
        ]);
        expect([say(en, accountLabel(0)), say(en, accountLabel(3))]).toEqual(['Account', 'Account, 3 unsent']);
        expect([say(en, common('product')), say(en, PLACEHOLDER_LINE), say(en, DIAGNOSTICS)]).toEqual([
            'Socio',
            'Your workspace opens here once you sign in.',
            'Diagnostics',
        ]);
    });

    it('says Home’s ⋯ menu and its question as before, in en-US', () => {
        expect(homeMenu('admin', false).map((action) => say(en, action.label))).toEqual([
            'Report issue',
            'Pause all socios',
        ]);
        expect(homeMenu('admin', true).map((action) => say(en, action.label))).toEqual([
            'Report issue',
            'Resume all socios',
        ]);
        expect(say(en, HOME_MENU_LABEL)).toBe('More actions');
        expect(Object.values(PAUSE_QUESTION).map((line) => say(en, line))).toEqual([
            'Pause all socios?',
            'Active compute stops and scheduled tasks wait until an admin resumes them.',
            'Pause all',
            'Cancel',
        ]);
        expect(say(en, PAUSE_FAILED)).toBe('Couldn’t change that. Check your connection and try again.');
    });

    it('says New chat as before, in en-US', () => {
        const [plain, personal] = views;
        expect(say(en, pickerLabel(plain!.chosen.name))).toBe('Socio: Sebas');
        expect(say(en, PICKER_HINT)).toBe('Chooses who the new chat is with');
        const pip = plain!.socios.find((socio) => socio.id === 'mine')!;
        expect(say(en, pickerSubtitle(pip) as Words)).toBe('Personal · Ready when you are.');
        expect(pickerSubtitle(plain!.chosen)).toBe('Keeps the team on track.');
        expect(pickerRowLabel(plain!.chosen, false)).toBe('Sebas');
        expect(say(en, pickerRowLabel(plain!.chosen, true) as Words)).toBe('Sebas, chosen');
        expect(say(en, pickerRowLabel(pip, false) as Words)).toBe('Pip, Personal');
        expect(say(en, pickerRowLabel(pip, true) as Words)).toBe('Pip, Personal, chosen');
        expect(chosenHeading(plain!.chosen)).toBe('Sebas');
        expect(say(en, chosenHeading(personal!.chosen) as Words)).toBe('Pip · Personal');
        expect(say(en, PRIVACY_LINE)).toBe(
            'A personal socio and its chats belong to you. A workspace socio is shared, and so are pages in Spaces.',
        );
        expect(plain!.starters.map((starter) => say(en, starter.line))).toEqual([
            'Help me think this through',
            'Research a public page',
            'Make a plan I can follow',
        ]);
        expect([say(en, STARTERS_LABEL), say(en, STARTER_HINT), say(en, NEW_CHAT_LINE)]).toEqual([
            'Suggestions',
            'Puts this in the message box',
            'New chat',
        ]);
    });
});

describe('the words the web says the same way', () => {
    it('keeps the web’s own keys, word for word, where the phone says what the web says', () => {
        expect(SOCIO_STATE_LINE).toEqual({
            idle: { key: 'shell.dot-state:idle' },
            working: { key: 'shell.dot-state:working' },
            paused: { key: 'shell.dot-state:paused' },
        });
        expect(NO_INSTRUCTIONS_LINE).toEqual({ key: 'shell.home:ready' });
        expect(newChatWithLabel('Sebas')).toEqual({ key: 'shell.home:new-chat-with', values: { name: 'Sebas' } });
        expect(homeTiles({ spaces: 0, state: null })[2]!.caption).toEqual({
            key: 'shell.home:counts.tasks',
            values: { count: 0 },
        });
        expect([PAUSE_ALL, RESUME_ALL, REPORT_ISSUE]).toEqual([
            { key: 'shell:header.pause' },
            { key: 'shell:header.resume' },
            { key: 'issues.slots:report' },
        ]);
        expect([BOARD_LATER, homeTiles({ spaces: 0, state: null, openIssues: 4 })[0]!.caption]).toEqual([
            { key: 'issues.slots:widget.tracker' },
            { key: 'issues.slots:widget.open', values: { count: 4 } },
        ]);
        expect(STARTERS.map(starterLine)).toEqual([
            { key: 'chat.composer:new.starters.think' },
            { key: 'chat.composer:new.starters.research' },
            { key: 'chat.composer:new.starters.plan' },
        ]);
        expect([ALL_CHATS, NEW_CHAT_LINE, PAUSE_QUESTION.cancel]).toEqual([
            { key: 'app.chat:list.all-chats' },
            { key: 'app.chat:compose.new-chat' },
            { key: 'app.shell:actions.cancel' },
        ]);
    });

    it('says the no-model lines as shared’s NO_INFERENCE_MESSAGES, word for word', () => {
        expect(say(en, NO_INFERENCE_COPY.connect)).toBe(NO_INFERENCE_MESSAGES.connect);
        expect(say(en, NO_INFERENCE_COPY.operator)).toBe(NO_INFERENCE_MESSAGES.operator);
    });
});

describe('codes map to keys, never the server’s text', () => {
    it('words the no-model line from the workspace row’s flags alone', () => {
        const plain: Pick<Dot, 'inference'> = {};
        expect(noInferenceMessage(plain, workspace({ available: false, byoAllowed: true }))).toBe(
            NO_INFERENCE_COPY.connect,
        );
        expect(noInferenceMessage(plain, workspace({ available: false, byoAllowed: false }))).toBe(
            NO_INFERENCE_COPY.operator,
        );
        expect(
            noInferenceMessage(plain, workspace({ available: true, byoAllowed: true, source: 'shared' })),
        ).toBeNull();
    });

    it('words a socio’s state from its code, and keeps its name and instructions as data', () => {
        for (const socio of socios) {
            expect(socio.stateLine).toBe(SOCIO_STATE_LINE[socio.state]);
            expect(socio.label).toEqual({
                key: 'app.home:socio.label',
                values: { name: socio.name, state: SOCIO_STATE_LINE[socio.state] },
            });
        }
    });
});

/** A sparse es-419, as an exported translation might be, built here: the repository has none yet. */
const SPARSE_SPANISH = {
    [HOME]: { sections: { socios: 'Socios', rooms: 'Salas' }, tiles: { scheduled: 'Programado' } },
    [SOCIO_STATE]: { idle: 'Inactivo' },
};

describe('a key a language lacks', () => {
    it('falls back to en-US’s words, never the key', () => {
        const t = translate('es-419', { ...BUNDLED, 'es-419': SPARSE_SPANISH as Record<string, Dictionary> });
        expect(say(t, SECTION_TITLE.rooms)).toBe('Salas');
        expect(say(t, SECTION_TITLE.recent)).toBe('Recent chats');
        expect(say(t, SECTION_EMPTY.socios)).toBe('No socios yet');
        const tiles = homeTiles({ spaces: 3, state: null, openIssues: 2 });
        expect(say(t, tiles[2]!.label)).toBe('Programado');
        expect(say(t, tiles[0]!.label)).toBe('Board');
        expect(say(t, tiles[0]!.caption)).toBe('2 open');
        expect(say(t, tiles[1]!.caption)).toBe('3 spaces');
        const [sebas, , manny] = homeSocios(DOTS, state(false, true));
        expect(say(t, sebas!.label)).toBe('Sebas, Inactivo');
        expect(say(t, manny!.stateLine)).toBe('Working');
        expect(say(t, PRIVACY_LINE)).toMatch(/^A personal socio/);
        expect(say(t, starterLine('plan'))).toBe('Make a plan I can follow');
        expect(say(t, PAUSE_ALL)).toBe('Pause all socios');
    });
});

/** The screens that draw these view models. */
const SCREENS = ['screens/home.tsx', 'screens/home-parts.tsx', 'screens/first-run.tsx', 'screens/new-chat.tsx'];

/** The view models behind them. */
const MODELS = ['shell/home.ts', 'shell/first-run.ts'];

const withoutComments = (code: string) => code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

const ENGLISH_PATTERNS = [
    /\b(?:label|accessibilityLabel|accessibilityHint|hint|placeholder|title|caption|headline|line|subtitle|error)="[^"]*[A-Za-z]{2}[^"]*"/g,
    /\b(?:label|title|text|headline|placeholder|accessibilityHint|accessibilityLabel|subtitle|caption): '[^']*[A-Za-z]{2}[^']*'/g,
    />\s*[A-Z][a-z][^<>{}();=]*</g,
    />\s*[a-z]{2,}\s*</g,
    /`[A-Z][a-z]+ [^`]*\$\{/g,
    /`\$\{[^`]*\}[ ,·][^`]*`/g,
    /\{'[^']*[A-Za-z]{2}[^']*'\}/g,
    /\? '[A-Z][a-z][^']*' :/g,
    /Alert\.alert\(\s*'/g,
    /Alert\.alert\([A-Z_]+[,)]/g,
    /announceForAccessibility\(`/g,
];

describe('the source', () => {
    it('keeps no English of its own in the screens: every label, hint and line is a key', () => {
        const offenders: string[] = [];
        for (const file of [...SCREENS, 'screens/placeholder.tsx', 'screens/socio.tsx']) {
            const code = withoutComments(readFileSync(join(src, file), 'utf8'));
            // The socio's page is a later wave: only its compose button is this wave's.
            const scanned =
                file === 'screens/socio.tsx'
                    ? code.slice(code.indexOf('useNativeBar({'), code.indexOf('const openChat'))
                    : code;
            for (const pattern of ENGLISH_PATTERNS) {
                for (const match of scanned.matchAll(pattern)) {
                    offenders.push(`${file}: ${match[0].trim()}`);
                }
            }
        }
        expect(offenders).toEqual([]);
        // The placeholder's one line of its own is a check of the shared code's mapping, not words.
        expect(readFileSync(join(src, 'screens/placeholder.tsx'), 'utf8')).toContain(
            'Shared code: formatTokens(1360000) = {formatTokens(1_360_000)}',
        );
    });

    it('keeps no English in the view models’ lines, but the twins later waves drop', () => {
        // The socio's page's and Search's English, each with its TODO, until their waves.
        // Route names ('Board', 'Spaces', 'Memories': where a tile goes) are names, not words.
        const allowed = new Set([
            "'Idle'",
            "'Working'",
            "'Paused'",
            "'Ready when you are.'",
            "'Board'",
            "'Spaces'",
            "'Memories'",
        ]);
        const account = readFileSync(join(src, 'shell/account.ts'), 'utf8');
        const menu = account.slice(
            account.indexOf("/** Home's ⋯ menu"),
            account.indexOf('export async function setAllPaused'),
        );
        expect(menu.length).toBeGreaterThan(500);
        const sources: [string, string][] = [
            ...MODELS.map((file): [string, string] => [file, readFileSync(join(src, file), 'utf8')]),
            ['shell/account.ts (Home’s ⋯)', menu],
        ];
        for (const [file, source] of sources) {
            const code = withoutComments(source);
            const strings = [
                ...(code.match(/'[A-Z][a-z]+[ ,.:!?…][^']*'/g) ?? []),
                ...(code.match(/'[A-Z][a-z]{2,}'/g) ?? []),
                ...(code.match(/`[^`]*[A-Za-z]{2} [^`]*\$\{[^`]*`/g) ?? []),
                ...(code.match(/`\$\{[^`]*\}[ ,·][^`]*`/g) ?? []),
            ].filter((found) => !allowed.has(found));
            if (file === 'shell/home.ts') {
                // Search's twin: the row's English label, beside `label`.
                expect(strings).toEqual(['`${dot.name}, ${SOCIO_STATE_LABEL[now]}`']);
            } else {
                expect(strings, file).toEqual([]);
            }
        }
        const home = readFileSync(join(src, 'shell/home.ts'), 'utf8');
        expect(home).toContain('TODO(i18n wave socio page): drop SOCIO_STATE_LABEL and NO_INSTRUCTIONS');
        expect(home).toContain('TODO(i18n wave Search): drop these English twins');
    });

    it('names only keys en-US has, the web’s included, and every key of app.home is named or said', () => {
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
        const helpers: Record<string, string> = {
            home: HOME,
            common: COMMON,
            socioStateWord: SOCIO_STATE,
            webHome: WEB_HOME,
            webShell: WEB_SHELL,
            issueSlots: ISSUE_SLOTS,
            webComposer: WEB_COMPOSER,
            chat: CHAT,
            shell: SHELL,
        };
        const named = new Map<string, Set<string>>(Object.values(helpers).map((ns) => [ns, new Set()]));
        for (const file of files) {
            const code = readFileSync(file, 'utf8');
            const imports = /import \{([^}]*)\} from '\.\.\/i18n\/words'/.exec(code)?.[1] ?? '';
            for (const part of imports.split(',').map((name) => name.trim().replace(/^type /, ''))) {
                const alias = /^(\w+)(?: as (\w+))?$/.exec(part);
                const ns = alias === null ? undefined : helpers[alias[1]!];
                if (ns === undefined) {
                    continue;
                }
                for (const match of code.matchAll(new RegExp(`\\b${alias![2] ?? alias![1]}\\(\\s*'([^']+)'`, 'g'))) {
                    named.get(ns)!.add(match[1]!);
                }
            }
        }
        expect(named.get(HOME)!.size).toBeGreaterThan(30);
        for (const ns of [SOCIO_STATE, WEB_HOME, WEB_SHELL, ISSUE_SLOTS]) {
            expect(named.get(ns)!.size, ns).toBeGreaterThan(0);
        }
        // A web key the phone names that the web's dictionary drops fails here, not on a phone.
        const missingFrom = (keys: Map<string, Set<string>>, dictionary: (ns: string) => Dictionary) =>
            [...keys].flatMap(([ns, names]) => {
                const english = leaves(dictionary(ns));
                return [...names]
                    .filter(
                        (key) => !english.has(key) && ![...english.keys()].some((leaf) => leaf.startsWith(`${key}_`)),
                    )
                    .map((key) => `${ns}:${key}`);
            });
        expect(missingFrom(named, (ns) => read('en-US', ns))).toEqual([]);
        const withoutReady = (ns: string) => {
            const dictionary = read('en-US', ns);
            return ns === WEB_HOME
                ? (Object.fromEntries(Object.entries(dictionary).filter(([key]) => key !== 'ready')) as Dictionary)
                : dictionary;
        };
        expect(missingFrom(named, withoutReady)).toEqual(['shell.home:ready']);
        // Said through a template, so not named above: each starter key is in the web's dictionary.
        const starters = leaves(read('en-US', WEB_COMPOSER));
        for (const key of STARTERS) {
            expect(starters.has(`new.starters.${key}`), key).toBe(true);
        }
        const homeKeys = [...ENGLISH.keys()].map((leaf) => leaf.split('_')[0]!);
        const unnamed = [...new Set(homeKeys)].filter((key) => !named.get(HOME)!.has(key));
        expect(unnamed).toEqual([]);
    });

    it('drops the English twins of Home and New chat, and keeps the ones later waves drop', () => {
        const firstRunModel = readFileSync(join(src, 'shell/first-run.ts'), 'utf8');
        expect(firstRunModel).not.toContain('export const NEW_CHAT =');
        expect(firstRunModel).not.toContain('TODO(i18n wave');
        expect(readFileSync(join(src, 'screens/socio.tsx'), 'utf8')).toContain('label: say(NEW_CHAT_LINE),');
        expect(readFileSync(join(src, 'shell/home.ts'), 'utf8')).not.toContain('TILE_LATER');
        for (const file of [...SCREENS, ...MODELS]) {
            expect(readFileSync(join(src, file), 'utf8'), file).not.toMatch(
                /TODO\(i18n wave (Home|New chat|first run)\)/,
            );
        }
        // Search's twin of a More row's label stays until Search says `line`; Home's tiles say it.
        expect(readFileSync(join(src, 'screens/home-parts.tsx'), 'utf8')).toContain(
            'more.find((row) => row.id === target.id)?.line',
        );
    });
});
