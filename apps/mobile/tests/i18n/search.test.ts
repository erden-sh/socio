import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import type { Dictionary } from '@socio/i18n/keys';
import { STATUS_LABEL } from '@socio/shared/issues/issue-board';
import type { IssueStatus, IssueSummary } from '@socio/shared/issues/issue-types';
import type { PageHit } from '@socio/shared/pages/page-search';

import { BUNDLED } from '../../src/i18n/bundled';
import { createAppI18n } from '../../src/i18n/instance';
import {
    CHAT,
    ISSUE_TERMS,
    type Line,
    MODULE_DETAILS,
    MODULE_NAMES,
    say,
    SEARCH,
    SHELL,
    SPACES,
    type Translate,
    WEB_HOME,
    WEB_PALETTE,
    type WordValue,
    type Words,
} from '../../src/i18n/words';
import { TABS } from '../../src/navigation/tabs';
import { type ChatRow, chatTitleLine } from '../../src/shell/chat-list';
import type { SocioRow } from '../../src/shell/home';
import { schedulesEmpty, ANY_SCHEDULE } from '../../src/shell/schedules';
import {
    ACTION_LINE,
    allChatsLabel,
    BOARD_LINE,
    newChatLabel,
    OFFLINE_LINE,
    RECENT_TITLE,
    SEARCH_EMPTY_LINE,
    SEARCH_FIELD_LABEL,
    SEARCH_PLACEHOLDER,
    SEARCH_WORDS,
    type SearchInput,
    type SearchLink,
    type SearchView,
    searchView,
    SECTION_TITLE,
    statusLine,
    WAITING_LINE,
} from '../../src/shell/search';
import type { SpaceRow } from '../../src/shell/spaces';
import type { ServerSearchState } from '../../src/sync/server-search';
import { CLEAR_FILTERS, CLEAR_SEARCH, NO_RESULTS, noResultsFor, searchEmpty } from '../../src/ui/search-empty';

// Mobile i18n wave: Search. The Search tab's own words, and the empty state of any search that
// matched nothing, say `app.search`; what the web's ⌘K palette says the same way stays the web's key
// (`shell.palette`, `modules.details`, `issues.terms`, `shell.home`, `modules`), and what another
// phone surface says the same way stays its key (`app.spaces`, `app.chat`, `app.shell`), so each is
// translated once. searchView ranks the rows by what they say, so it takes the screen's `say`: the
// tests hand it the app's own i18next instance's, in each locale, and record every line it says.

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

const ENGLISH = leaves(read('en-US', SEARCH));

const PLURALS = new Set(['zero', 'one', 'two', 'few', 'many', 'other']);

/** Values for any key's variables: names, titles and keys as data, numbers as numbers. */
const VALUES: Record<string, WordValue> = {
    query: 'blue whale',
    title: 'Release checklist',
    line: 'Try again.',
    space: 'Ops runbooks',
    where: 'Ops runbooks',
    fresh: { key: `${SPACES}:fresh.edited`, values: { context: 'day', when: -3 } },
    key: 'CB-12',
    status: { key: `${ISSUE_TERMS}:status.open` },
    name: 'Sebas',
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

const translate = (locale: string, bundled = BUNDLED): Translate => {
    const { i18n } = createAppI18n(locale, bundled);
    return (key, options) => i18n.t(key, options as never) as unknown as string;
};
const en = translate('en-US');

/** A `say` over `t`, as `useSay` is, that keeps every line it said. */
function recorder(t: Translate) {
    const said: Words[] = [];
    const record = (line: Words) => {
        said.push(line);
        for (const value of Object.values(line.values ?? {})) {
            if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
                record(value as Words);
            }
        }
    };
    return {
        said,
        say: (line: Line) => {
            if (typeof line === 'string') {
                return line;
            }
            record(line);
            return say(t, line);
        },
    };
}

const sayIn = (t: Translate) => (line: Line) => (typeof line === 'string' ? line : say(t, line));

// ----- Fixtures -----

const NOW = Date.UTC(2026, 10, 9);

const issue = (number: number, title: string, status: IssueStatus = 'open'): IssueSummary => ({
    number,
    title,
    status,
    priority: 'medium',
    kind: 'bug',
    area: null,
    labels: [],
    assigneeId: null,
    updatedAt: 1000 + number,
    excerpt: '',
});

const space = (id: string, name: string, description: string | null = null): SpaceRow => ({
    id,
    name,
    description,
    private: false,
    accessibilityLabel: name,
});

const chat = (id: string, title: unknown): ChatRow => ({
    id,
    titleLine: chatTitleLine(title),
    socio: 'Sebas',
    character: 'sebas',
    room: false,
    roomRole: null,
    unread: null,
    unreadLabel: null,
    label: [chatTitleLine(title)],
});

const socio = (id: string, name: string): SocioRow => ({
    id,
    name,
    character: 'sebas',
    characterKind: 'stone crab',
    blurb: name,
    state: 'idle',
    stateLine: { key: 'shell.dot-state:idle' },
    label: { key: 'app.home:socio.label', values: { name, state: { key: 'shell.dot-state:idle' } } },
});

const hit = (id: string, spaceId: string, title: string, snippet: string, days = 3): PageHit => ({
    id,
    spaceId,
    title,
    updatedAt: 0,
    snippet: [{ text: snippet, match: false }],
    matched: 'word',
    freshness: { basis: 'edited', at: NOW - days * 86_400_000 },
});

const done = (query: string, pages: PageHit[], issues: number[] = []): ServerSearchState => ({
    status: 'done',
    answer: { query, pages: { query, corrected: null, results: pages, more: false }, issues },
});

const ISSUES = [issue(12, 'Login button does nothing'), issue(7, 'Export loses dates', 'in_progress')];
const SPACE_ROWS = [space('ops', 'Ops runbooks', 'How we run things'), space('eng', 'Engineering')];
const PAGES = [
    { spaceId: 'eng', id: 'p9', title: 'Release checklist' },
    { spaceId: 'eng', id: 'p0', title: '  ' },
];

const base = (say: SearchInput['say']): SearchInput => ({
    query: '',
    chats: [chat('c1', 'Login plans'), chat('c2', ''), chat('c3', null)],
    socios: [socio('d1', 'Sebas')],
    newChatWith: { id: 'd1', name: 'Sebas' },
    spaces: SPACE_ROWS,
    issues: ISSUES,
    pages: PAGES,
    role: 'admin',
    now: NOW,
    say,
});

/** Every view Search shows, idle, typed, with the server's answer, offline and waiting, said with `say`. */
function views(say: SearchInput['say']): SearchView[] {
    const input = base(say);
    return [
        searchView(input),
        searchView({ ...input, role: 'member' }),
        ...['cb-12', 'login', 'release', 'ops', 'board', 'memory', 'issue', 'chat', 'page', 'space'].map((query) =>
            searchView({ ...input, query }),
        ),
        searchView({
            ...input,
            query: 'deploy',
            server: done('deploy', [
                hit('p1', 'ops', 'Deploys', 'how we deploy'),
                hit('p2', 'ops', 'Deploy plans', ''),
            ]),
            isFolder: (_spaceId, pageId) => pageId === 'p2',
        }),
        searchView({ ...input, query: 'plans', server: done('plans', [hit('p2', 'ops', 'Plans', '', 1)]) }),
        searchView({ ...input, query: 'login', server: { status: 'offline', query: 'login' } }),
        searchView({ ...input, query: 'zzz', server: { status: 'waiting', query: 'zzz' } }),
    ];
}

/** The empty states Search, the Board and Schedules show, and the screen's own lines. */
const EMPTY_AND_SCREEN: readonly Words[] = [
    ...[
        searchEmpty({ query: 'blue whale', line: SEARCH_EMPTY_LINE }),
        searchEmpty({ query: '', line: SEARCH_EMPTY_LINE, filtered: true }),
        schedulesEmpty({ ...ANY_SCHEDULE, query: 'nightly' }),
    ].flatMap((view) => [view.title, view.line, view.accessibilityLabel, view.announcement]),
    CLEAR_SEARCH,
    CLEAR_FILTERS,
    SEARCH_PLACEHOLDER,
    SEARCH_FIELD_LABEL,
    TABS.Search.label,
].filter((line): line is Words => typeof line !== 'string');

/** Every line the surfaces say, nested values included, as a recording `say` saw them in en-US. */
function surfaces(): Words[] {
    const { said, say: recording } = recorder(en);
    views(recording);
    for (const line of EMPTY_AND_SCREEN) {
        recording(line);
    }
    return said;
}

const SURFACES = surfaces();

/** Every leaf key of app.search, as a line, so a key only a screen names is said too. */
const EVERY_KEY: readonly Words[] = [...ENGLISH.keys()].map((leaf) => lineOf(SEARCH, leaf));

const NAMESPACES = [SEARCH, WEB_PALETTE, MODULE_DETAILS, ISSUE_TERMS, WEB_HOME, MODULE_NAMES, SPACES, CHAT, SHELL];

describe('Search in another language', () => {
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
            if (raw || left || unfilled) {
                offenders.push(`${line.key} ${JSON.stringify(line.values ?? {})}: ${words}`);
            }
        }
        expect(offenders).toEqual([]);
        expect(SURFACES.length).toBeGreaterThan(150);
        expect(EVERY_KEY.length).toBeGreaterThan(15);
    });

    it('en-XA: every heading, label and line the view holds is said, its data as it is', () => {
        const data = new Set([
            'Sebas',
            'Login plans',
            'Login button does nothing',
            'Export loses dates',
            'Ops runbooks',
            'Engineering',
            'Release checklist',
            'Deploys',
            'Deploy plans',
            'Plans',
            'how we deploy',
        ]);
        const offenders: string[] = [];
        for (const view of views(sayIn(t))) {
            for (const section of view.sections) {
                if (!section.title.startsWith('[')) {
                    offenders.push(`title ${section.title}`);
                }
                for (const item of section.items) {
                    if (item.kind !== 'link') {
                        continue;
                    }
                    if (!data.has(item.label) && !item.label.startsWith('[')) {
                        offenders.push(`label ${item.label}`);
                    }
                    if (!data.has(item.accessibilityLabel) && !item.accessibilityLabel.startsWith('[')) {
                        offenders.push(`spoken ${item.accessibilityLabel}`);
                    }
                    const first = item.subtitle?.split('\n')[0] ?? null;
                    if (first !== null && !data.has(first) && !first.startsWith('[')) {
                        offenders.push(`subtitle ${first}`);
                    }
                }
            }
            if (view.serverLine !== null && !view.serverLine.startsWith('[')) {
                offenders.push(`server ${view.serverLine}`);
            }
        }
        expect(offenders).toEqual([]);
    });

    it('says every key of app.search from a surface, none only in the dictionary', () => {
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
        expect(say(en, allChatsLabel(1))).toBe('All chats, 1 chat');
        expect(say(en, allChatsLabel(1_234))).toBe('All chats, 1,234 chats');
    });
});

describe('the English Search said before', () => {
    const say = sayIn(en);

    it('says the idle view’s headings, rows and labels as before, in en-US', () => {
        const view = searchView(base(say));
        expect(view.sections.map((section) => section.title)).toEqual(['Actions', 'Go to', 'Socios', 'Recent']);
        const links = view.sections.flatMap((section) => section.items).filter((item) => item.kind === 'link');
        expect(links.map((link) => [link.label, link.accessibilityLabel])).toEqual([
            ['New chat', 'New chat with Sebas'],
            ['Add memory', 'Add memory'],
            ['File an issue', 'File an issue'],
            ['Spaces', 'Spaces'],
            ['Board', 'Board'],
            ['Approvals', 'Approvals'],
            ['Scheduled & activity', 'Scheduled & activity'],
            ['Schedules', 'Schedules'],
            ['Memories', 'Memories'],
            ['Media', 'Media'],
            ['Learning', 'Learning'],
            ['Runs', 'Runs'],
            ['Settings & setup', 'Settings & setup'],
            ['All chats', 'All chats, 3 chats'],
        ]);
        expect(links.find((link) => link.key === 'learning')?.target).toEqual({
            kind: 'more',
            id: 'learning',
            label: 'Learning',
        });
        const member = searchView({ ...base(say), role: 'member' });
        expect(member.sections.flatMap((s) => s.items).find((item) => item.key === 'learning')).toMatchObject({
            label: 'Skills',
            target: { kind: 'more', id: 'learning', label: 'Skills' },
        });
    });

    it('says a typed search’s headings, issues, pages and server lines as before, in en-US', () => {
        const input = base(say);
        const titles = (view: SearchView) => view.sections.map((section) => section.title);
        expect(titles(searchView({ ...input, query: 'login' }))).toEqual(['Chats', 'Issues']);
        expect(titles(searchView({ ...input, query: 'eng' }))).toEqual(['Spaces', 'Pages']);
        expect(titles(searchView({ ...input, query: 'sched' }))).toEqual(['Go to']);
        const [issueRow] = searchView({ ...input, query: 'cb-7' }).sections[0]!.items as SearchLink[];
        expect(issueRow).toMatchObject({
            label: 'Export loses dates',
            subtitle: 'CB-7 · In progress',
            accessibilityLabel: 'CB-7, Export loses dates, In progress',
        });
        const pages = searchView({ ...input, query: 'untitled' }).sections[0]!.items as SearchLink[];
        expect(pages.map((page) => [page.label, page.subtitle, page.accessibilityLabel])).toEqual([
            ['Untitled page', 'Engineering', 'Untitled page, page in Engineering'],
        ]);
        const server = searchView({
            ...input,
            query: 'deploy',
            server: done('deploy', [
                hit('p1', 'ops', 'Deploys', 'how we deploy'),
                hit('p2', 'ops', 'Deploy plans', ''),
            ]),
            isFolder: (_spaceId, pageId) => pageId === 'p2',
        });
        expect(
            (server.sections.find((s) => s.id === 'pages')!.items as SearchLink[]).map((page) => [
                page.subtitle,
                page.accessibilityLabel,
            ]),
        ).toEqual([
            [
                'Ops runbooks · Edited 3 days ago\nhow we deploy',
                'Deploys, page in Ops runbooks, Edited 3 days ago, how we deploy',
            ],
            ['Ops runbooks · Folder · Edited 3 days ago', 'Deploy plans, folder in Ops runbooks, Edited 3 days ago'],
        ]);
        expect(searchView({ ...input, query: 'login', server: { status: 'offline', query: 'login' } }).serverLine).toBe(
            'Searching page text needs a connection',
        );
        expect(searchView({ ...input, query: 'zzz', server: { status: 'waiting', query: 'zzz' } }).serverLine).toBe(
            'Searching pages…',
        );
        // An untitled chat is found and listed by its "New chat", as before.
        const untitled = searchView({ ...input, query: 'new chat' });
        expect(untitled.sections.map((section) => [section.id, section.items.map((item) => item.key)])).toEqual([
            ['actions', ['new-chat']],
            ['recent', ['chat-c2', 'chat-c3']],
        ]);
    });

    it('says the screen’s words and the empty state as before, in en-US', () => {
        expect(
            [SEARCH_PLACEHOLDER, SEARCH_FIELD_LABEL, SEARCH_EMPTY_LINE, TABS.Search.label].map((line) => say(line)),
        ).toEqual([
            'Chats, issues, pages and more',
            'Search Socio',
            'Try a different word, name or issue key.',
            'Search',
        ]);
        const empty = searchEmpty({ query: ' blue  whale ', line: SEARCH_EMPTY_LINE });
        expect([empty.title, empty.accessibilityLabel, empty.announcement].map(say)).toEqual([
            'No results for “blue whale”',
            'No results for “blue whale”. Try a different word, name or issue key.',
            'No results',
        ]);
        expect([CLEAR_SEARCH, CLEAR_FILTERS].map(say)).toEqual(['Clear search', 'Clear filters']);
    });

    it('keeps the action words the ranking read before, word for word, in the same order', () => {
        // The English each row was found by before this wave, and the en-US dictionary's: the same.
        expect(SEARCH_WORDS['new-chat'].english).toEqual(['conversation', 'message']);
        expect(SEARCH_WORDS['add-memory'].english).toEqual(['new', 'memory', 'preference']);
        expect(SEARCH_WORDS['file-issue'].english).toEqual(['report', 'bug', 'new', 'issue', 'feedback']);
        expect(SEARCH_WORDS.space.english).toEqual(['space']);
        expect(SEARCH_WORDS.page.english).toEqual(['page']);
        for (const [name, { line, english }] of Object.entries(SEARCH_WORDS)) {
            expect(say(line).split(' '), name).toEqual(english);
        }
    });
});

describe('the ranking reads what the rows say', () => {
    /** A sparse es-419, as an exported translation might be, built here: the repository has none yet. */
    const SPANISH = {
        [WEB_PALETTE]: {
            'new-chat': 'Nuevo chat',
            groups: { actions: 'Acciones' },
            keywords: { 'new-chat': 'conversación mensaje' },
        },
        [MODULE_DETAILS]: {
            commands: { 'file-issue': 'Reportar un problema' },
            keywords: { 'file-issue': 'error fallo', page: 'página' },
        },
        [CHAT]: { list: { untitled: 'Chat nuevo' } },
        [ISSUE_TERMS]: { status: { open: 'Abierto' } },
        [SPACES]: { library: { 'untitled-page': 'Página sin título' } },
        [SEARCH]: { board: 'Tablero' },
    };
    const t = translate('es-419', { ...BUNDLED, 'es-419': SPANISH as Record<string, Dictionary> });
    const input = base(sayIn(t));
    const found = (query: string, group?: string) =>
        searchView({ ...input, query })
            .sections.filter((section) => group === undefined || section.id === group)
            .flatMap((section) => section.items.map((item) => item.key));

    it('finds a row by its words in the app’s language', () => {
        expect(found('nuevo', 'actions')).toEqual(['new-chat']);
        expect(found('reportar')).toEqual(['file-issue']);
        expect(found('fallo')).toEqual(['file-issue']);
        expect(found('chat nuevo', 'recent')).toEqual(['chat-c2', 'chat-c3']);
        expect(found('abierto')).toEqual(['issue-12']);
        expect(found('tablero')).toEqual(['board']);
        expect(found('sin titulo')).toEqual(['page-p0']);
        expect(found('pagina', 'pages')).toEqual(['page-p9', 'page-p0']);
    });

    it('still finds the actions, Spaces and pages by their English words, as on the web', () => {
        expect(found('message', 'actions')).toEqual(['new-chat']);
        expect(found('feedback')).toEqual(['file-issue']);
        expect(found('preference')).toEqual(['add-memory']);
        expect(found('page', 'pages')).toEqual(['page-p9', 'page-p0']);
        expect(found('in progress')).toEqual(['issue-7']);
    });

    it('falls back to en-US’s words for a key the language lacks, never the key', () => {
        const view = searchView(input);
        expect(view.sections.map((section) => section.title)).toEqual(['Acciones', 'Go to', 'Socios', 'Recent']);
        const labels = view.sections.flatMap((s) => s.items).flatMap((item) => (item.kind === 'link' ? [item] : []));
        expect(labels.slice(0, 3).map((link) => link.label)).toEqual([
            'Nuevo chat',
            'Add memory',
            'Reportar un problema',
        ]);
        expect(labels.find((link) => link.key === 'all-chats')?.accessibilityLabel).toBe('All chats, 3 chats');
        expect(say(t, SEARCH_EMPTY_LINE)).toBe('Try a different word, name or issue key.');
        expect(say(t, NO_RESULTS)).toBe('No results');
    });
});

describe('the words the web and the other surfaces say the same way', () => {
    /** The keys Search says that aren't its own, each where the English and the meaning match. */
    const REUSED = [
        'shell.palette:title',
        'shell.palette:new-chat',
        'shell.palette:groups.actions',
        'shell.palette:groups.go-to',
        'shell.palette:groups.socios',
        'shell.palette:groups.issues',
        'shell.palette:groups.pages',
        'shell.palette:groups.spaces',
        'shell.palette:keywords.new-chat',
        'modules.details:commands.add-memory',
        'modules.details:commands.file-issue',
        'modules.details:keywords.add-memory',
        'modules.details:keywords.file-issue',
        'modules.details:keywords.space',
        'modules.details:keywords.page',
        'issues.terms:status.open',
        'issues.terms:status.in_progress',
        'shell.home:new-chat-with',
        'modules:title.spaces',
        // More's rows (`moreRows`' `line`), which Search lists under Go to as More does.
        'modules:title.approvals',
        'modules:nav.activity',
        'modules:nav.schedules',
        'modules:title.memories',
        'modules:title.media',
        'modules:title.learning',
        'modules:member-title.learning',
        'modules:title.runs',
        'modules:nav.settings',
        'app.spaces:library.untitled-page',
        'app.spaces:search.offline',
        'app.spaces:search.searching',
        'app.spaces:fresh.edited',
        'app.chat:list.untitled',
        'app.chat:list.all-chats',
        'app.shell:tabs.search',
    ];

    it('keeps the web’s own keys where Search says what the web’s palette says', () => {
        expect(SECTION_TITLE).toEqual({
            actions: { key: 'shell.palette:groups.actions' },
            socios: { key: 'shell.palette:groups.socios' },
            recent: { key: 'app.search:sections.chats' },
            spaces: { key: 'shell.palette:groups.spaces' },
            issues: { key: 'shell.palette:groups.issues' },
            pages: { key: 'shell.palette:groups.pages' },
            modules: { key: 'shell.palette:groups.go-to' },
        });
        expect(ACTION_LINE).toEqual({
            'new-chat': { key: 'shell.palette:new-chat' },
            'add-memory': { key: 'modules.details:commands.add-memory' },
            'file-issue': { key: 'modules.details:commands.file-issue' },
        });
        expect([SEARCH_FIELD_LABEL, newChatLabel('Sebas'), OFFLINE_LINE, WAITING_LINE]).toEqual([
            { key: 'shell.palette:title' },
            { key: 'shell.home:new-chat-with', values: { name: 'Sebas' } },
            { key: 'app.spaces:search.offline' },
            { key: 'app.spaces:search.searching' },
        ]);
        expect([RECENT_TITLE, BOARD_LINE, noResultsFor('x')]).toEqual([
            { key: 'app.search:sections.recent' },
            { key: 'app.search:board' },
            { key: 'app.search:empty.no-results-for', values: { query: 'x' } },
        ]);
    });

    it('says the issue statuses as the tracker’s words, which match shared’s English, and an unknown one as it is', () => {
        for (const [status, english] of Object.entries(STATUS_LABEL)) {
            expect(statusLine(status), status).toEqual({ key: `issues.terms:status.${status}` });
            expect(say(en, statusLine(status) as Words), status).toBe(english);
        }
        expect(statusLine('someday')).toBe('someday');
    });

    it('says exactly the reused keys, and each is in en-US: dropping one fails here, not on a phone', () => {
        const base = (key: string) => key.replace(/_(?:one|other|page|folder|day|week|month|months|year)$/, '');
        const reused = [...new Set(SURFACES.map((line) => line.key).filter((key) => !key.startsWith(`${SEARCH}:`)))]
            .filter((key) => !key.startsWith('issues.terms:status.') || REUSED.includes(key))
            .sort();
        expect(reused).toEqual([...REUSED].sort());
        const missingFrom = (dictionary: (ns: string) => Dictionary) =>
            REUSED.filter((full) => {
                const [ns, key] = full.split(':') as [string, string];
                const english = leaves(dictionary(ns));
                return !english.has(key) && ![...english.keys()].some((leaf) => base(leaf) === key);
            });
        expect(missingFrom((ns) => read('en-US', ns))).toEqual([]);
        const withoutGoTo = (ns: string) => {
            const dictionary = read('en-US', ns);
            if (ns !== WEB_PALETTE) {
                return dictionary;
            }
            const groups = { ...(dictionary.groups as Dictionary) };
            delete groups['go-to'];
            return { ...dictionary, groups };
        };
        expect(missingFrom(withoutGoTo)).toEqual(['shell.palette:groups.go-to']);
        // Every status the shared board knows is in the tracker's words.
        const terms = leaves(read('en-US', ISSUE_TERMS));
        for (const status of Object.keys(STATUS_LABEL)) {
            expect(terms.has(`status.${status}`), status).toBe(true);
        }
    });
});

describe('what reaches the screen', () => {
    it('passes names and titles to the lines as they are: no HTML escaping', () => {
        const odd = 'A<b & *c_d*';
        const view = searchView({ ...base(sayIn(en)), issues: [issue(5, odd)], query: 'cb-5' });
        const [row] = view.sections[0]!.items as SearchLink[];
        expect(row!.label).toBe(odd);
        expect(row!.accessibilityLabel).toBe('CB-5, A<b & *c_d*, Open');
        expect(say(en, noResultsFor(odd))).toBe('No results for “A<b & *c_d*”');
        expect(say(en, newChatLabel(odd))).toBe('New chat with A<b & *c_d*');
    });
});

/** The screens and view models of this wave. */
const FILES = ['shell/search.ts', 'screens/search.tsx', 'ui/search-empty.ts', 'ui/empty-state.tsx'];

const withoutComments = (code: string) => code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

describe('the source', () => {
    it('keeps no English of its own: every heading, label and line is a key', () => {
        // Route names ('Spaces', 'Board', 'Memories', the tab 'Search') are names; icons are lucide's.
        const allowed = new Set(["'Spaces'", "'Board'", "'Memories'", "'Chats'", "'Search'", "'Plus'", "'Bug'"]);
        const offenders: string[] = [];
        for (const file of FILES) {
            let code = withoutComments(readFileSync(join(src, file), 'utf8'));
            if (file === 'ui/empty-state.tsx') {
                // The other empty states (Go back, Back to socios) are later waves'.
                code = code.slice(
                    code.indexOf('export function SearchEmptyState'),
                    code.indexOf('export const KEYBOARD_SETTLE_MS'),
                );
            }
            const strings = [
                ...(code.match(/'[A-Z][a-z]+[ ,.:!?…][^']*'/g) ?? []),
                ...(code.match(/'[A-Z][a-z]{2,}'/g) ?? []),
                ...(code.match(/`[^`]*[A-Za-z]{2} [^`]*\$\{[^`]*`/g) ?? []),
                ...(code.match(/`\$\{[^`]*\}[ ,·][^`]*`/g) ?? []),
                ...(code.match(/\b(?:label|title|placeholder)="[^"]*[A-Za-z]{2}[^"]*"/g) ?? []),
            ].filter((found) => !allowed.has(found));
            offenders.push(...strings.map((found) => `${file}: ${found}`));
        }
        expect(offenders).toEqual([]);
    });

    it('drops the Search wave’s English twins and their TODOs, and keeps the ones later waves drop', () => {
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
            expect(readFileSync(file, 'utf8'), file).not.toContain('TODO(i18n wave Search)');
        }
        const chatList = readFileSync(join(src, 'shell/chat-list.ts'), 'utf8');
        expect(chatList).not.toMatch(/readonly title: string;/);
        // A socio's page and the Unsent list still say the English "New chat" until their waves.
        expect(chatList).toContain('TODO(i18n wave socio page): say UNTITLED_CHAT_LINE in socio.ts.');
        expect(chatList).toContain('TODO(i18n wave Unsent list): say UNTITLED_CHAT_LINE in unsent.ts');
        expect(readFileSync(join(src, 'navigation/tabs.ts'), 'utf8')).not.toContain('moduleNavLabel');
        const screen = readFileSync(join(src, 'screens/search.tsx'), 'utf8');
        expect(screen).toContain('label={say(item.socio.stateLine)}');
        expect(screen).toContain('accessibilityLabel={say(item.socio.label)}');
        expect(readFileSync(join(src, 'screens/attention.tsx'), 'utf8')).toContain('title={say(room.titleLine)}');
    });
});
