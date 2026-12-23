import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import type { Dictionary } from '@socio/i18n/keys';
import { compareText } from '@socio/shared/locale';
import type { SpaceRadar } from '@socio/shared/pages/page-radar';
import { freshnessLabel } from '@socio/shared/pages/page-search';
import type { SpaceMemoryState, SpaceMemoryView } from '@socio/shared/space-memory';
import type { Space } from '@socio/shared/types';

import { BUNDLED } from '../../src/i18n/bundled';
import { createAppI18n } from '../../src/i18n/instance';
import { type Line, say, SHELL, SPACES, type Translate, type Words } from '../../src/i18n/words';
import { TAB_NAMES, TABS } from '../../src/navigation/tabs';
import {
    AUDIENCE_LEGEND,
    audienceChoices,
    CANCEL_ACTION,
    CREATE_ACTION,
    DESCRIPTION_LABEL,
    DISCARD_SPACE,
    DISCARD_SPACE_QUESTION,
    NAME_LABEL,
    NEW_SPACE_LABEL,
    NEW_SPACE_TITLE,
    SPACE_BLOCK_COPY,
    SPACE_CREATE_FAILED,
    SPACE_NO_ANSWER,
    spaceCreateCopy,
} from '../../src/shell/new-space';
import {
    datasetCount,
    itemRow,
    NOT_SUPPORTED,
    OPENS_DATASET,
    PRIVATE_EMPTY,
    PRIVATE_EMPTY_LINE,
    PRIVATE_TITLE,
    tablesWords,
} from '../../src/shell/space-items';
import {
    CHANGED_ELSEWHERE,
    EMPTY_PAGE,
    FOLDER,
    folderLine,
    freshWords,
    HIDE_SUBPAGES,
    IN_PAGE_TEXT,
    LIBRARY_VIEWS,
    LIBRARY_VIEWS_LABEL,
    NEW_FOLDER_LINE,
    NEW_PAGE_LINE,
    NO_MATCHING_PAGES,
    NO_MATCHING_PAGES_LINE,
    NO_PAGES,
    NO_PAGES_LINE,
    OPENS_FOLDER,
    OPENS_PAGE,
    PAGE_SEARCH_LABEL,
    pageCount,
    pageTree,
    recentPages,
    SEARCH_OFFLINE,
    SEARCH_WAITING,
    SHOW_SUBPAGES,
    SPACE_GONE,
    spaceHeading,
    spaceIntro,
    UNTITLED_PAGE_LINE,
    WAITING,
} from '../../src/shell/space-library';
import {
    MEMORY_EMPTY,
    MEMORY_IN_USE,
    MEMORY_ON_THE_WEB,
    memoryView,
    OPEN_ON_THE_WEB,
    radarView,
    SECTION_LOADING,
    sectionStatus,
    SPACE_TABS,
    SPACE_TABS_LABEL,
    staleAge,
} from '../../src/shell/space-sections';
import { NO_SPACES, spaceCountLine, SPACES_INTRO, spaceRowLabel } from '../../src/shell/spaces';
import {
    CLOSE_DRAWER,
    DRAWER_FOOTER,
    DRAWER_TITLE,
    drawerWorkspaces,
    MOVE_DOWN,
    MOVE_UP,
    OPENS_ON_THE_WEB,
    REMOVE_WORKSPACE,
    REORDER_DONE,
    REORDER_WORKSPACES,
    reorderHandleLabel,
    reorderRowLabel,
    WORKSPACE_SETTINGS,
} from '../../src/shell/workspaces';
import type { HeldItem } from '../../src/sync/space-items';
import { en as inEnglish } from '../helpers/words';

// Mobile i18n wave 4: the Spaces list, a Space (its pages, search, datasets, Memory and Radar), New
// Space, the bottom tab bar and the workspaces drawer say every line through `app.spaces` and
// `app.shell`. As in waves 2 and 3 the tests run under Node, so a screen "renders" as its copy tables
// and view models said through the app's own i18next instance, and its source is read for English
// left in it.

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

const ENGLISH: Record<string, Map<string, string>> = {
    [SPACES]: leaves(read('en-US', SPACES)),
    [SHELL]: leaves(read('en-US', SHELL)),
};

const PLURALS = new Set(['zero', 'one', 'two', 'few', 'many', 'other']);

const NOV_8 = Date.UTC(2026, 10, 8, 15, 5);

/** Values for any key's variables: names and titles as data, dates and numbers as numbers. */
const VALUES: Record<string, string | number | readonly string[]> = {
    name: 'Acme',
    host: 'acme.example.test',
    position: 2,
    total: 3,
    trail: 'Plans › 2026',
    date: NOV_8,
    when: -3,
    pages: '12 live pages',
    days: '30 days',
    markers: 'todo, decision',
    edited: 'Nov 8, 2026',
    text: 'Invoices go out on the 1st',
    number: 2,
    person: 'Ada',
    socio: 'Mingo',
    chat: 'Planning',
    max: 80,
    version: '0.2.9',
    title: 'Bookings',
    // The app lock's workspaces, a list.
    names: ['Acme', 'Globex'],
    count: 2,
};

/** A leaf key as a line: its base, context and a count when it is a plural form. */
function lineOf(ns: string, leaf: string): Words {
    const [base = '', ...rest] = leaf.split('_');
    const plural = rest.length > 0 && PLURALS.has(rest.at(-1)!) ? rest.pop() : undefined;
    const values: Record<string, string | number | readonly string[]> = { ...VALUES };
    if (plural !== undefined) {
        values.count = plural === 'one' ? 1 : 3;
    }
    if (rest.length > 0) {
        values.context = rest.join('_');
    }
    return { key: `${ns}:${base}`, values };
}

const space = (id: string, name: string, fields: Partial<Space> = {}): Space =>
    ({ id, name, createdAt: 1, ...fields }) as Space;

const page = (id: string, title: string, fields: object = {}) =>
    ({
        id,
        spaceId: 'ops',
        parentId: null,
        title,
        excerpt: '',
        revision: 1,
        createdAt: NOV_8,
        updatedAt: NOV_8,
        ...fields,
    }) as never;

const PAGES = [
    page('plans', 'Plans', { folder: true }),
    page('q1', 'Q1', { parentId: 'plans', excerpt: 'Goals for the quarter' }),
    page('blank', '  '),
    page('waiting', 'Notes', { waiting: true }),
];

const dataset = (id: string, fields: Partial<HeldItem> = {}): HeldItem =>
    ({
        kind: 'dataset',
        id,
        parentId: null,
        title: id,
        position: '1',
        version: 1,
        owner: 'person',
        tables: [{ name: 't', title: 'T', rows: 3, analytical: false }],
        ...fields,
    }) as HeldItem;

const version = (id: string, fields: Partial<SpaceMemoryView> = {}): SpaceMemoryView => ({
    id,
    entryId: `e-${id}`,
    spaceId: 'ops',
    version: 2,
    text: `Fact ${id}`,
    status: 'active',
    proposedBy: 'u1',
    dotId: null,
    threadId: null,
    supersedes: null,
    createdAt: NOV_8,
    decidedBy: 'u2',
    decidedAt: NOV_8,
    endedBy: null,
    endedAt: null,
    proposedByName: 'Ada',
    dotName: null,
    chatTitle: null,
    decidedByName: null,
    endedByName: null,
    ...fields,
});

const MEMORY: SpaceMemoryState = {
    spaceId: 'ops',
    access: 'editor',
    entries: [version('v1'), version('v2', { supersedes: 'v1', decidedAt: null })],
    proposals: [version('v3', { dotName: 'Mingo', threadId: 't1', chatTitle: 'Planning', supersedes: 'gone' })],
    retired: [],
    retentionDays: 30,
};

const RADAR: SpaceRadar = {
    spaceId: 'ops',
    now: NOV_8,
    staleDays: 30,
    recent: [
        {
            id: 'p1',
            spaceId: 'ops',
            parentId: null,
            title: '  ',
            excerpt: 'Plans',
            revision: 1,
            revisions: 3,
            createdAt: NOV_8,
            updatedAt: NOV_8,
            ageDays: 0,
        },
    ],
    open: [],
    stale: [],
    total: 1,
};

const parts = (label: readonly Line[]) => label.filter((part): part is Words => typeof part !== 'string');

const drawerRow = (c: string, fields: object = {}) => ({
    id: c.repeat(64),
    origin: `https://${c}.socio.test`,
    state: 'ready' as const,
    name: `Workspace ${c}`,
    logo: null,
    personName: 'Ana',
    personEmail: 'ana@example.test',
    lastUsed: 1,
    endedAt: null,
    leaseLockedAt: null,
    unread: 3,
    waiting: 2,
    position: null,
    ...fields,
});

/** What the Spaces surface, the tab bar and the drawer say, from their copy tables and view models. */
const SURFACES: readonly Words[] = [
    // The Spaces list.
    SPACES_INTRO,
    NO_SPACES,
    spaceCountLine(1),
    spaceCountLine(4),
    spaceRowLabel({ name: 'Ops', private: true }) as Words,
    PRIVATE_TITLE,
    PRIVATE_EMPTY,
    PRIVATE_EMPTY_LINE,
    OPENS_DATASET,
    // A Space's pages.
    ...parts(spaceIntro(spaceHeading([space('ops', 'Ops', { private: true } as Partial<Space>)], 'ops'), 3)),
    ...parts(spaceIntro(spaceHeading([space('ops', 'Ops')], 'ops'), 3)),
    SPACE_GONE,
    NO_PAGES,
    NO_PAGES_LINE,
    NEW_PAGE_LINE,
    NEW_FOLDER_LINE,
    EMPTY_PAGE,
    UNTITLED_PAGE_LINE,
    FOLDER,
    folderLine(0),
    folderLine(3),
    LIBRARY_VIEWS_LABEL,
    ...LIBRARY_VIEWS.map((view) => view.label),
    OPENS_PAGE,
    OPENS_FOLDER,
    SHOW_SUBPAGES,
    HIDE_SUBPAGES,
    CHANGED_ELSEWHERE,
    WAITING,
    pageCount(1),
    pageCount(5),
    ...recentPages(PAGES, 'ops', inEnglish, new Set(['q1'])).flatMap((row) => [
        ...parts([row.title, row.excerpt]),
        row.edited,
        ...parts(row.label),
    ]),
    ...pageTree(PAGES, 'ops', new Set(['plans']), inEnglish).flatMap((row) => parts([row.titleLine, ...row.label])),
    // Its search.
    PAGE_SEARCH_LABEL,
    NO_MATCHING_PAGES,
    NO_MATCHING_PAGES_LINE,
    IN_PAGE_TEXT,
    SEARCH_OFFLINE,
    SEARCH_WAITING,
    ...[0, 1, 3, 20, 45, 200, 800].flatMap((days) => [
        freshWords({ basis: 'edited', at: NOV_8 - days * 86_400_000 }, NOV_8),
        freshWords({ basis: 'used', at: NOV_8 - days * 86_400_000 }, NOV_8),
    ]),
    // Its datasets and the items a later server adds.
    datasetCount(1),
    datasetCount(2),
    NOT_SUPPORTED,
    tablesWords({ tables: [] }),
    ...[
        dataset('a'),
        dataset(' ', { plugin: { id: 'ev', name: 'Events' } } as Partial<HeldItem>),
        dataset('b', { socio: { id: 's', name: null } } as Partial<HeldItem>),
        { kind: 'later', id: 'x', parentId: null, title: '', position: '2', version: 1 } as unknown as HeldItem,
    ].flatMap((item) => {
        const row = itemRow(item);
        return [...parts([row.title, row.subtitle, ...(row.badge === null ? [] : [row.badge])]), ...parts(row.label)];
    }),
    // Its tabs, Memory and Radar.
    SPACE_TABS_LABEL,
    ...SPACE_TABS.map((tab) => tab.label),
    SECTION_LOADING.radar,
    SECTION_LOADING.memory,
    ...(['offline', 'shown'] as const).flatMap((kind) => {
        const status = sectionStatus({
            value: kind === 'shown' ? ({ radar: RADAR } as never) : null,
            fetchedAt: NOV_8,
            loaded: true,
            settled: true,
            refreshing: false,
            failed: true,
        } as never);
        return status.kind === 'offline' ? [status.line] : status.kind === 'shown' && status.note ? [status.note] : [];
    }),
    ...(() => {
        const view = radarView(RADAR);
        return [
            view.scope,
            ...view.sections.flatMap((section) => [
                section.title,
                section.empty,
                ...section.rows.flatMap((row) => [...parts([row.title]), row.meta, ...parts(row.label)]),
            ]),
        ];
    })(),
    staleAge(0),
    staleAge(1),
    staleAge(45),
    ...[true, false].flatMap((isPrivate) => {
        const view = memoryView(MEMORY, isPrivate);
        return [
            ...view.audience,
            view.proposalsTitle,
            ...[...view.proposals, ...view.entries].flatMap((row) =>
                [row.changes, row.version, row.proposed, row.approved, ...parts(row.label)].filter(
                    (part): part is Words => part !== null,
                ),
            ),
        ];
    }),
    memoryView({ ...MEMORY, access: 'reader' }, false).proposalsTitle,
    MEMORY_IN_USE,
    MEMORY_EMPTY,
    MEMORY_ON_THE_WEB,
    OPEN_ON_THE_WEB,
    // New Space.
    NEW_SPACE_LABEL,
    NEW_SPACE_TITLE,
    CANCEL_ACTION,
    CREATE_ACTION,
    NAME_LABEL,
    DESCRIPTION_LABEL,
    AUDIENCE_LEGEND,
    ...[true, false].flatMap((admin) => audienceChoices(admin).flatMap((choice) => [choice.title, choice.detail])),
    ...Object.values(SPACE_BLOCK_COPY),
    SPACE_NO_ANSWER,
    SPACE_CREATE_FAILED,
    ...(['http-400', 'http-403', 'http-429', 'http-500'] as const).map((reason) =>
        spaceCreateCopy({ kind: 'refused', reason } as never)!,
    ),
    DISCARD_SPACE_QUESTION,
    DISCARD_SPACE.label,
    // The tab bar.
    ...TAB_NAMES.map((name) => TABS[name].label),
    // The drawer.
    DRAWER_TITLE,
    CLOSE_DRAWER,
    REORDER_DONE,
    OPENS_ON_THE_WEB,
    ...DRAWER_FOOTER.map((row) => row.label),
    WORKSPACE_SETTINGS.label,
    REORDER_WORKSPACES.label,
    REMOVE_WORKSPACE.label,
    MOVE_UP.label,
    MOVE_DOWN.label,
    reorderRowLabel({ name: 'Acme', host: 'acme.example.test' }, 1, 3),
    reorderHandleLabel({ name: 'Acme' }),
    ...drawerWorkspaces(
        [
            drawerRow('a', { lastUsed: 4 }),
            drawerRow('b', { endedAt: 5, lastUsed: 3 }),
            drawerRow('c', { leaseLockedAt: 5, lastUsed: 2 }),
        ],
        'a'.repeat(64),
        '/data/app',
    ).flatMap((row) => [...(row.notice === null ? [] : [row.notice]), ...parts(row.label)]),
];

/** Every leaf key, as a line, so a key only a screen names is said too. */
const EVERY_KEY: readonly Words[] = Object.entries(ENGLISH).flatMap(([ns, keys]) =>
    [...keys.keys()].map((leaf) => lineOf(ns, leaf)),
);

const translate = (locale: string, bundled = BUNDLED): Translate => {
    const { i18n } = createAppI18n(locale, bundled);
    return (key, options) => i18n.t(key, options as never) as unknown as string;
};
const en = translate('en-US');

describe('the Spaces, the tab bar and the drawer in another language', () => {
    // en-XA is made from en-US, so every line said in it shows whether it went through a key: a line
    // left in English, a raw key or an unfilled variable would show plain.
    const t = translate('en-XA');
    it('en-XA: every line is said, with no raw key and no English left', () => {
        expect(SURFACES.findIndex((line) => line === undefined || line === null)).toBe(-1);
        const offenders: string[] = [];
        for (const line of [...SURFACES, ...EVERY_KEY]) {
            const english = say(en, line);
            const words = say(t, line);
            const raw = words.includes(`${SPACES}:`) || words.includes(`${SHELL}:`) || words.includes(line.key);
            const left = !words.startsWith('[') || words === english;
            const unfilled = /\{\{|\}\}/.test(words);
            if (raw || left || unfilled) {
                offenders.push(`${line.key} ${JSON.stringify(line.values ?? {})}: ${words}`);
            }
        }
        expect(offenders).toEqual([]);
        expect(SURFACES.length).toBeGreaterThan(150);
        expect(EVERY_KEY.length).toBeGreaterThan(150);
    });

    it('says the tab bar’s five labels', () => {
        expect(TAB_NAMES.map((name) => say(en, TABS[name].label))).toEqual([
            'Home',
            'Chats',
            'Spaces',
            'More',
            'Search',
        ]);
        expect(TAB_NAMES.every((name) => say(t, TABS[name].label).startsWith('['))).toBe(true);
    });
});

describe('Intl in the Spaces’ words', () => {
    it('says a match’s freshness through Intl.RelativeTimeFormat, as shared’s freshnessLabel said it', () => {
        for (const days of [0, 1, 2, 3, 6, 7, 13, 14, 20, 30, 31, 45, 60, 61, 90, 200, 364, 365, 800, 1200]) {
            for (const basis of ['edited', 'used'] as const) {
                const freshness = { basis, at: NOV_8 - days * 86_400_000 };
                expect(say(en, freshWords(freshness, NOV_8)), `${basis} ${days}`).toBe(
                    freshnessLabel(freshness, NOV_8),
                );
            }
        }
    });

    it('formats counts and dates through Intl, in the English it said before', () => {
        expect(say(en, pageCount(1234))).toBe('1,234 pages');
        expect(say(en, spaceCountLine(1))).toBe('1 space');
        expect(say(en, datasetCount(1))).toBe('1 dataset');
        expect(say(en, tablesWords({ tables: [{ name: 'a', title: 'A', rows: 12_000, analytical: false }] }))).toBe(
            '12,000 rows',
        );
        const [recent] = recentPages([page('a', 'Roadmap', { updatedAt: NOV_8 })], 'ops', inEnglish);
        expect(say(en, recent!.edited)).toBe('Edited Nov 8');
        expect(say(en, staleAge(45))).toBe('45 days since the last edit');
        expect(say(en, radarView(RADAR).scope)).toBe(
            '1 live page in this Space. Stale is older than 30 days. Markers are a simple heuristic, not a deep scan.',
        );
        const [entry] = memoryView(MEMORY, false).entries;
        expect(say(en, entry!.approved!)).toBe('Approved by an editor · Nov 8, 2026');
        expect(say(en, memoryView(MEMORY, false).proposals[0]!.proposed)).toBe(
            'Proposed by Mingo for Ada in Planning · Nov 8, 2026',
        );
        expect(say(en, reorderRowLabel({ name: 'Acme', host: 'acme.example.test' }, 1, 3))).toBe(
            'Acme, acme.example.test, 2 of 3',
        );
    });
});

/** A sparse es-419, as an exported translation might be, built here: the repository has none yet. */
const SPARSE_SPANISH = {
    [SPACES]: { list: { empty: 'Todavía no hay espacios.' }, tabs: { memory: 'Memoria' } },
    [SHELL]: { tabs: { spaces: 'Espacios' } },
};

describe('a key a language lacks', () => {
    it('falls back to en-US’s words, never the key', () => {
        const t = translate('es-419', { ...BUNDLED, 'es-419': SPARSE_SPANISH as Record<string, Dictionary> });
        expect(say(t, NO_SPACES)).toBe('Todavía no hay espacios.');
        expect(say(t, SPACE_TABS[1]!.label)).toBe('Memoria');
        expect(say(t, TABS.Spaces.label)).toBe('Espacios');
        expect(say(t, TABS.Chats.label)).toBe('Chats');
        expect(say(t, SPACE_TABS[2]!.label)).toBe('Radar');
        expect(say(t, NO_PAGES)).toBe('No pages yet');
        expect(say(t, REMOVE_WORKSPACE.label)).toBe('Remove from this device');
        expect(say(t, pageCount(3))).toBe('3 pages');
    });
});

describe('a Space’s tree, sorted by its titles as said', () => {
    // A blank title sorts as "Untitled page" in the person's language, never as the English.
    // Shuffled on purpose, at the root and among the subpages, with equal titles whose ids arrive in
    // reverse order, so the sort (not the input's order) and the id tie-breaker are what's tested.
    const TREE = [
        page('z', 'Zebra'),
        page('twin-b', 'Twin'),
        page('blank', '  '),
        page('later', '', { updatedAt: NOV_8 + 1, parentId: 'blank' }),
        page('kid-b', 'Kid', { parentId: 'blank' }),
        page('apple', 'Apple'),
        page('twin-a', 'Twin'),
        page('kid-a', 'Kid', { parentId: 'blank' }),
        page('umbrella', 'Umbrella'),
    ];
    const saying =
        (t: Translate) =>
        (line: Line): string =>
            typeof line === 'string' ? line : say(t, line);
    const order = (t: Translate) =>
        pageTree(TREE, 'ops', new Set(['blank']), saying(t)).map((row) => [row.id, saying(t)(row.titleLine)]);

    it('keeps en-US’s order: “Untitled page” among the U’s, its subpages by title, then by id', () => {
        expect(pageTree(TREE, 'ops', new Set(['blank']), saying(en)).map((row) => row.id)).toEqual([
            'apple',
            'twin-a',
            'twin-b',
            'umbrella',
            'blank',
            'kid-a',
            'kid-b',
            'later',
            'z',
        ]);
    });

    it('sorts an untitled page by its title in the person’s language, and says it in the trail', () => {
        const spanish = translate('es-419', {
            ...BUNDLED,
            'es-419': { [SPACES]: { library: { 'untitled-page': 'Sin título' } } } as Record<string, Dictionary>,
        });
        expect(order(spanish).map(([id]) => id)).toEqual([
            'apple',
            'blank',
            'kid-a',
            'kid-b',
            'later',
            'twin-a',
            'twin-b',
            'umbrella',
            'z',
        ]);
        expect(order(spanish)[1]).toEqual(['blank', 'Sin título']);
        const trails = recentPages(TREE, 'ops', saying(spanish)).map((row) => row.trail);
        expect(trails).toContain('Sin título');
        expect(trails).not.toContain('Untitled page');
        // en-XA: the untitled page's place follows its pseudo title, which the trail says too.
        const pseudo = translate('en-XA');
        const untitled = say(pseudo, UNTITLED_PAGE_LINE);
        expect(untitled).not.toBe('Untitled page');
        const rows = pageTree(TREE, 'ops', new Set(), saying(pseudo));
        const byPseudo = [...TREE.filter((item) => (item as { parentId: string | null }).parentId === null)]
            .map((item) => item as { id: string; title: string })
            .map((item) => ({ id: item.id, said: item.title.trim() || untitled }))
            .sort((a, b) => compareText(a.said, b.said) || (a.id < b.id ? -1 : 1))
            .map((item) => item.id);
        expect(rows.map((row) => row.id)).toEqual(byPseudo);
        expect(recentPages(TREE, 'ops', saying(pseudo)).map((row) => row.trail)).toContain(untitled);
    });

    it('falls back to en-US’s “Untitled page” in a locale that lacks it, and sorts as en-US does', () => {
        const sparse = translate('es-419', { ...BUNDLED, 'es-419': SPARSE_SPANISH as Record<string, Dictionary> });
        expect(order(sparse)).toEqual(order(en));
        expect(order(sparse)[4]).toEqual(['blank', 'Untitled page']);
    });
});

/** The Spaces' screens, the tabs and the drawer, which draw these view models. */
const SCREENS = [
    'screens/spaces.tsx',
    'screens/space.tsx',
    'screens/space-sections.tsx',
    'screens/new-space.tsx',
    'screens/drawer-panel.tsx',
    'navigation/shell-tabs.tsx',
    'navigation/tab-stack.tsx',
];

const withoutComments = (code: string) => code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

describe('the Spaces’ source', () => {
    it('keeps no English of its own: every label, hint and line is a key', () => {
        const offenders: string[] = [];
        for (const file of SCREENS) {
            const code = withoutComments(readFileSync(join(src, file), 'utf8'));
            const patterns = [
                /\b(?:label|accessibilityLabel|accessibilityHint|hint|placeholder|title|headline|line|subtitle|error)="[^"]*[A-Za-z]{2}[^"]*"/g,
                /\b(?:label|title|text|headline|placeholder|accessibilityHint|accessibilityLabel): '[^']*[A-Za-z]{2}[^']*'/g,
                />\s*[A-Z][a-z][^<>{}();=]*</g,
                /`[A-Z][a-z]+ [^`]*\$\{/g,
                /\{'[^']*[A-Za-z]{2}[^']*'\}/g,
                /\? '[A-Z][a-z][^']*' :/g,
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
        const named = { [SPACES]: new Set<string>(), [SHELL]: new Set<string>() };
        for (const file of files) {
            const code = readFileSync(file, 'utf8');
            for (const match of code.matchAll(/\bspaces\(\s*'([^']+)'/g)) {
                named[SPACES].add(match[1]!);
            }
            for (const match of code.matchAll(/\bshell\(\s*'([^']+)'/g)) {
                named[SHELL].add(match[1]!);
            }
            // The view models that import their namespace's helper as `line`.
            const alias = /import \{[^}]*\b(spaces|shell) as line\b[^}]*\} from '\.\.\/i18n\/words'/.exec(code)?.[1];
            if (alias !== undefined) {
                const ns = alias === 'spaces' ? SPACES : SHELL;
                for (const match of code.matchAll(/\bline\(\s*'([^']+)'/g)) {
                    named[ns].add(match[1]!);
                }
                // A key chosen by a ternary: line(x ? 'a' : 'b').
                for (const match of code.matchAll(/\bline\([^'()]*\? '([^']+)' : '([^']+)'\)/g)) {
                    named[ns].add(match[1]!);
                    named[ns].add(match[2]!);
                }
            }
        }
        expect(named[SPACES].size).toBeGreaterThan(80);
        expect(named[SHELL].size).toBeGreaterThan(20);
        const missing = Object.entries(named).flatMap(([ns, keys]) => {
            const english = ENGLISH[ns]!;
            return [...keys]
                .filter((key) => !english.has(key) && ![...english.keys()].some((leaf) => leaf.startsWith(`${key}_`)))
                .map((key) => `${ns}:${key}`);
        });
        expect(missing).toEqual([]);
    });
});
