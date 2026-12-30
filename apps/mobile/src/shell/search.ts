import { STATUS_LABEL } from '@socio/shared/issues/issue-board';
import { issueKey as keyLabel, type IssueSummary } from '@socio/shared/issues/issue-types';
import { MODULE_IDS } from '@socio/shared/modules';
import { foldText, type PageHit } from '@socio/shared/pages/page-search';
import { PALETTE_GROUP_LIMIT, type RankedEntry, searchCommands } from '@socio/shared/search/rank';
import type { Role } from '@socio/shared/types';

import { issueTerm, type Line, moduleDetails, search as line, webHome, webPalette, type Words } from '../i18n/words';
import { type MoreItem, moreRows, type ShellPage } from '../navigation/tabs';
import { issueKey } from '../sync/issues';
import type { ServerSearchState } from '../sync/server-search';
import type { ToneName } from '../theme/theme';

import type { ChatRow } from './chat-list';
import { ALL_CHATS, type SocioRow } from './home';
import type { MemoriesParams } from './memories';
import { type ModuleIconName, moduleEntry, moduleTitleLine } from './modules';
import { freshWords, SEARCH_OFFLINE, SEARCH_WAITING, UNTITLED_PAGE_LINE } from './space-library';
import type { SpaceRow } from './spaces';

// The Search tab. With nothing typed, as the web's ⌘K palette opens: Actions
// (New chat with the default socio, Add memory, File an issue), then Go to
// (the modules with their tone tiles: Spaces, the Board, what More holds),
// then the socios and the recent chats and rooms (the chat list's rows, so its
// rules). Once the person types, everything is ranked by the web palette's
// ranking (shared's `searchCommands`): every word anywhere in a row's words,
// an exact key or name first ("CB-12", a socio's name), at most
// `PALETTE_GROUP_LIMIT` per section, the sections in the order of their best
// row. Typed searches add the issues by key, title and status (the `issues`
// kind) and the Spaces by name and description, and leave a hook for page
// titles held on the phone (`pages`, the page store's). From two characters
// the server's answers (`src/sync/server-search.ts`) follow the local rows the
// web's way (`mergeSearchResults`): `/api/issues/search` adds the issues whose
// description holds it after the local issue rows, and `/api/spaces/search`
// adds pages by their text, each opening the page reader. Offline the local
// rows show with "Searching page text needs a connection". No React Native, so
// tests/shell runs it under Node.
//
// Its words are keys (words.ts), said with the screen's `say` (SearchInput's), and the view holds
// what they said: the ranking reads a row's words as the person sees them, so a search finds a row
// by what it says in the app's language (an untitled chat by its "New chat", an action by its
// name). The web palette's words are its own keys (`shell.palette`: the headings, New chat;
// `modules.details`: Add memory, File an issue and the words each is found by), so each is
// translated once; a search word's English stays a word it is found by in every language, as on
// the web (`searchWords`). Titles, names, keys and a page's text are data, as they are.

/** The recent chats and rooms Search lists while nobody has typed. */
export const RECENT_LIMIT = 8;

/** The line under the results while the server can't be asked: a Space's search's (`app.spaces`). */
export const OFFLINE_LINE = SEARCH_OFFLINE;
/** The line while the server's answer is on its way: a Space's search's. */
export const WAITING_LINE = SEARCH_WAITING;

/** The sections' headings: the web palette's groups (`shell.palette:groups.*`), and Chats of Search's own. */
export const SECTION_TITLE: Readonly<Record<SearchSectionId, Words>> = {
    actions: webPalette('groups.actions'),
    socios: webPalette('groups.socios'),
    recent: line('sections.chats'),
    spaces: webPalette('groups.spaces'),
    issues: webPalette('groups.issues'),
    pages: webPalette('groups.pages'),
    modules: webPalette('groups.go-to'),
};

/** The field's placeholder, the bar's on iOS and the drawn field's on Android. */
export const SEARCH_PLACEHOLDER = line('placeholder');

/** The drawn field's label (Android): the web palette's title, "Search Socio". */
export const SEARCH_FIELD_LABEL = webPalette('title');

/** The line under "No results for “…”" (CB-552), after the web library's "Try a different title or phrase.". */
export const SEARCH_EMPTY_LINE = line('empty.line');

/** The recent chats' heading while nobody has typed. */
export const RECENT_TITLE = line('sections.recent');

/** The actions, in the web palette's words: New chat (`shell.palette`), Add memory and File an issue (`modules.details`). */
export const ACTION_LINE = {
    'new-chat': webPalette('new-chat'),
    'add-memory': moduleDetails('commands.add-memory'),
    'file-issue': moduleDetails('commands.file-issue'),
} as const satisfies Record<string, Words>;

/** What New chat's row says to a screen reader: the web Home's "New chat with {{name}}". */
export const newChatLabel = (name: string) => webHome('new-chat-with', { name });

/** The Board's row under Go to. */
export const BOARD_LINE = line('board');

/** What All chats' row says to a screen reader: "All chats, 3 chats". */
export const allChatsLabel = (count: number) => line('all-chats-label', { count });

/**
 * The words a row is found by besides its label, as the web palette's (`shell.palette:keywords.*`,
 * `modules.details:keywords.*`): their English always (`english`), then the app's language's.
 */
export const SEARCH_WORDS = {
    'new-chat': { line: webPalette('keywords.new-chat'), english: ['conversation', 'message'] },
    'add-memory': { line: moduleDetails('keywords.add-memory'), english: ['new', 'memory', 'preference'] },
    'file-issue': {
        line: moduleDetails('keywords.file-issue'),
        english: ['report', 'bug', 'new', 'issue', 'feedback'],
    },
    space: { line: moduleDetails('keywords.space'), english: ['space'] },
    page: { line: moduleDetails('keywords.page'), english: ['page'] },
} as const satisfies Record<string, { readonly line: Words; readonly english: readonly string[] }>;

/** An issue's status in the tracker's words (`issues.terms:status.*`); one the app doesn't know, as it is. */
export const statusLine = (status: string): Line =>
    Object.hasOwn(STATUS_LABEL, status) ? issueTerm(`status.${status}`) : status;

/** Where a search row goes. */
export type SearchTarget =
    /** The Chats tab. */
    | { readonly kind: 'chats' }
    /** A page over the tabs: the Spaces or the Board. */
    | { readonly kind: 'page'; readonly name: ShellPage }
    /** A Space's library. */
    | { readonly kind: 'space'; readonly id: string }
    /** A page in the page reader (`pageAction`). */
    | { readonly kind: 'space-page'; readonly spaceId: string; readonly pageId: string }
    /** An issue's screen, by the store's key (its number). */
    | { readonly kind: 'issue'; readonly key: string }
    /** Filing an issue. */
    | { readonly kind: 'file-issue' }
    /** A new chat with a socio (the `NewChat` route). */
    | { readonly kind: 'new-chat'; readonly socioId: string }
    /** Adding a memory: Memories with its Add sheet open (`addMemoryAction`), as the web's palette opens its form. */
    | { readonly kind: 'add-memory' }
    /** A More module's page. */
    | { readonly kind: 'more'; readonly id: MoreItem; readonly label: string };

/** A row's icon: a module's, or an action's (the web palette's Plus and Bug). */
export type SearchIconName = ModuleIconName | 'Plus' | 'Bug';

/** A row that goes somewhere: its words, its icon (with a tone tile for a module) and where it goes. */
export interface SearchLink {
    readonly kind: 'link';
    readonly key: string;
    readonly label: string;
    /** A second line (an issue's key and status, a page's Space and text), or none. */
    readonly subtitle: string | null;
    readonly subtitleLines: number;
    readonly icon: SearchIconName;
    /** A module's tone, for its tile; none for All chats. */
    readonly tone: ToneName | null;
    readonly target: SearchTarget;
    readonly testID: string;
    readonly accessibilityLabel: string;
}

export interface SearchSocio {
    readonly kind: 'socio';
    readonly key: string;
    readonly socio: SocioRow;
}

export interface SearchChat {
    readonly kind: 'chat';
    readonly key: string;
    readonly chat: ChatRow;
}

export type SearchItem = SearchLink | SearchSocio | SearchChat;

export type SearchSectionId = 'actions' | 'socios' | 'recent' | 'spaces' | 'issues' | 'pages' | 'modules';

export interface SearchSection {
    readonly id: SearchSectionId;
    readonly title: string;
    readonly items: readonly SearchItem[];
}

/** A page title the phone holds (the page store's summaries), for the hook; none until a screen hands them in. */
export interface SearchPageTitle {
    readonly spaceId: string;
    readonly id: string;
    readonly title: string;
}

export interface SearchInput {
    /** What the person typed in Search. */
    readonly query: string;
    /** The chat list's rows (chat-list.ts), newest first. */
    readonly chats: readonly ChatRow[];
    /** Home's socios (home.ts). */
    readonly socios: readonly SocioRow[];
    /** The socio New chat starts with (first-run.ts `defaultSocioId`), with its name; none, no New chat. */
    readonly newChatWith?: { readonly id: string; readonly name: string } | null;
    /** The Spaces list's rows (spaces.ts); none by default. */
    readonly spaces?: readonly SpaceRow[];
    /** The `issues` collection's summaries, in any order; none by default. */
    readonly issues?: readonly IssueSummary[];
    /** Page titles held on the phone (the hook for the page store's); none by default. */
    readonly pages?: readonly SearchPageTitle[];
    /** The server's half (server-search.ts); idle by default. */
    readonly server?: ServerSearchState;
    /**
     * Whether a page the server found is a folder (CB-426), by the Space's list the phone holds: a
     * folder shows no snippet, and one only its hidden body matched doesn't show. None by default.
     */
    readonly isFolder?: (spaceId: string, pageId: string) => boolean;
    readonly role: Role | null | undefined;
    /** The workspace has Erden projects (`erdenOn`): their page is among the modules. */
    readonly erden?: boolean;
    /** For the pages' freshness; the device's clock by default. */
    readonly now?: number;
    /** Says a line in the app's language (`useSay`'s, a test's `t`): the rows are ranked by what it says. */
    readonly say: (line: Line) => string;
}

export interface SearchView {
    readonly sections: readonly SearchSection[];
    /** A search that matched nothing, with nothing more on its way. */
    readonly noMatches: boolean;
    /** `OFFLINE_LINE` or `WAITING_LINE`, said, or none. */
    readonly serverLine: string | null;
}

const SPACES = moduleEntry(MODULE_IDS.spaces);
const ISSUES = moduleEntry(MODULE_IDS.issues);
const CHAT = moduleEntry(MODULE_IDS.chat);
const MEMORIES = moduleEntry(MODULE_IDS.memories);

type Say = SearchInput['say'];

/** A row's search words (SEARCH_WORDS): the English ones, then the said ones split at spaces, each once. */
function searchWords(say: Say, name: keyof typeof SEARCH_WORDS): string[] {
    const { line: words, english } = SEARCH_WORDS[name];
    return [
        ...new Set([
            ...english,
            ...say(words)
                .split(/\s+/)
                .filter((word) => word !== ''),
        ]),
    ];
}

type LinkFields = Omit<SearchLink, 'kind' | 'accessibilityLabel' | 'subtitle' | 'subtitleLines'> &
    Partial<Pick<SearchLink, 'subtitle' | 'subtitleLines'>>;

function link(fields: LinkFields, spoken?: string): SearchLink {
    return {
        kind: 'link',
        subtitle: null,
        subtitleLines: 1,
        ...fields,
        accessibilityLabel: spoken ?? fields.label,
    };
}

/** An entry for the shared ranking, carrying its row and section. */
interface Entry extends RankedEntry {
    readonly group: SearchSectionId;
    readonly item: SearchItem;
}

function issueLink(say: Say, issue: IssueSummary): SearchLink {
    const key = keyLabel(issue.number);
    const status = statusLine(issue.status);
    return link(
        {
            key: `issue-${issue.number}`,
            label: issue.title,
            subtitle: say(line('issue.subtitle', { key, status })),
            icon: ISSUES.icon,
            tone: ISSUES.tone,
            target: { kind: 'issue', key: issueKey(issue.number) },
            testID: `search-issue-${issue.number}`,
        },
        say(line('issue.label', { key, title: issue.title, status })),
    );
}

/** A page's title as shown: its own, else "Untitled page" (a Space's `UNTITLED_PAGE_LINE`). */
const pageTitle = (say: Say, page: SearchPageTitle) =>
    page.title.trim() === '' ? say(UNTITLED_PAGE_LINE) : page.title;

function pageLink(
    say: Say,
    page: SearchPageTitle,
    space: SpaceRow,
    hit?: PageHit,
    now?: number,
    folder = false,
): SearchLink {
    const title = pageTitle(say, page);
    const fresh = hit === undefined ? null : freshWords(hit.freshness, now);
    // A folder's body is hidden (CB-426): no snippet of it, whatever the server sent.
    const snippet =
        hit === undefined || folder
            ? ''
            : hit.snippet
                  .map((part) => part.text)
                  .join('')
                  .replace(/\s+/g, ' ')
                  .trim();
    const where = folder ? say(line('page.in-folder', { space: space.name })) : space.name;
    const first = fresh === null ? where : say(line('page.fresh', { where, fresh }));
    return link(
        {
            key: `page-${page.id}`,
            label: title,
            subtitle: snippet === '' ? first : `${first}\n${snippet}`,
            subtitleLines: snippet === '' ? 1 : 2,
            icon: SPACES.icon,
            tone: SPACES.tone,
            target: { kind: 'space-page', spaceId: page.spaceId, pageId: page.id },
            testID: `search-page-${page.id}`,
        },
        [
            say(line('page.label', { title, space: space.name, context: folder ? 'folder' : 'page' })),
            fresh === null ? null : say(fresh),
            snippet,
        ]
            .filter((part) => part !== null && part !== '')
            .join(', '),
    );
}

function moduleLinks(say: Say, { role, erden = false }: Pick<SearchInput, 'role' | 'erden'>): SearchLink[] {
    return [
        link({
            key: 'spaces',
            label: say(moduleTitleLine(SPACES)),
            icon: SPACES.icon,
            tone: SPACES.tone,
            target: { kind: 'page', name: 'Spaces' },
            testID: 'search-spaces',
        }),
        link({
            key: 'board',
            label: say(BOARD_LINE),
            icon: ISSUES.icon,
            tone: ISSUES.tone,
            target: { kind: 'page', name: 'Board' },
            testID: 'search-board',
        }),
        ...moreRows(role, { erden }).map((row) => {
            const label = say(row.line);
            return link({
                key: row.id,
                label,
                icon: row.icon,
                tone: row.tone,
                target: { kind: 'more', id: row.id, label },
                testID: `search-${row.id}`,
            });
        }),
    ];
}

/** An action with the web palette's words for it, which a search matches besides its label. */
interface Action {
    readonly item: SearchLink;
    readonly keywords: readonly string[];
}

/**
 * The web palette's Actions, in its order: New chat with the default socio
 * (`shell.palette:new-chat`, its name as the hint), Add memory and File an issue
 * (`modules.details:commands.*`), each on its module's tone.
 */
function actions(input: SearchInput): Action[] {
    const { say } = input;
    const socio = input.newChatWith ?? null;
    return [
        ...(socio === null
            ? []
            : [
                  {
                      item: link(
                          {
                              key: 'new-chat',
                              label: say(ACTION_LINE['new-chat']),
                              subtitle: socio.name,
                              icon: 'Plus',
                              tone: CHAT.tone,
                              target: { kind: 'new-chat', socioId: socio.id },
                              testID: 'search-new-chat',
                          },
                          say(newChatLabel(socio.name)),
                      ),
                      keywords: searchWords(say, 'new-chat'),
                  },
              ]),
        {
            item: link({
                key: 'add-memory',
                label: say(ACTION_LINE['add-memory']),
                icon: 'Plus',
                tone: MEMORIES.tone,
                target: { kind: 'add-memory' },
                testID: 'search-add-memory',
            }),
            keywords: searchWords(say, 'add-memory'),
        },
        {
            item: link({
                key: 'file-issue',
                label: say(ACTION_LINE['file-issue']),
                icon: 'Bug',
                tone: ISSUES.tone,
                target: { kind: 'file-issue' },
                testID: 'search-file-issue',
            }),
            keywords: searchWords(say, 'file-issue'),
        },
    ];
}

function idleView(input: SearchInput): SearchView {
    const { say } = input;
    const recent: SearchItem[] = input.chats
        .slice(0, RECENT_LIMIT)
        .map((chat): SearchChat => ({ kind: 'chat', key: `chat-${chat.id}`, chat }));
    if (input.chats.length > 0) {
        recent.push(
            link(
                {
                    key: 'all-chats',
                    label: say(ALL_CHATS),
                    icon: 'MessageCircle',
                    tone: null,
                    target: { kind: 'chats' },
                    testID: 'search-all-chats',
                },
                say(allChatsLabel(input.chats.length)),
            ),
        );
    }
    const sections: SearchSection[] = [
        { id: 'actions', title: say(SECTION_TITLE.actions), items: actions(input).map((action) => action.item) },
        { id: 'modules', title: say(SECTION_TITLE.modules), items: moduleLinks(say, input) },
        {
            id: 'socios',
            title: say(SECTION_TITLE.socios),
            items: input.socios.map((socio): SearchSocio => ({ kind: 'socio', key: `socio-${socio.id}`, socio })),
        },
        { id: 'recent', title: say(RECENT_TITLE), items: recent },
    ];
    return { sections: sections.filter((section) => section.items.length > 0), noMatches: false, serverLine: null };
}

export function searchView(input: SearchInput): SearchView {
    const folded = foldText(input.query);
    if (folded === '') {
        return idleView(input);
    }
    const { say } = input;
    const spaces = input.spaces ?? [];
    const spaceById = new Map(spaces.map((space) => [space.id, space]));
    const issues = input.issues ?? [];

    const entries: Entry[] = [
        ...actions(input).map(({ item, keywords }): Entry => ({
            label: item.label,
            ...(item.subtitle === null ? {} : { hint: item.subtitle }),
            keywords: [...keywords],
            group: 'actions',
            item,
        })),
        ...input.socios.map((socio): Entry => ({
            label: socio.name,
            group: 'socios',
            item: { kind: 'socio', key: `socio-${socio.id}`, socio },
        })),
        ...input.chats.map((chat): Entry => ({
            label: say(chat.titleLine),
            hint: chat.socio ?? '',
            group: 'recent',
            item: { kind: 'chat', key: `chat-${chat.id}`, chat },
        })),
        ...spaces.map((space): Entry => ({
            label: space.name,
            keywords: [...searchWords(say, 'space'), space.description ?? ''],
            group: 'spaces',
            item: link(
                {
                    key: `space-${space.id}`,
                    label: space.name,
                    icon: SPACES.icon,
                    tone: SPACES.tone,
                    target: { kind: 'space', id: space.id },
                    testID: `search-space-${space.id}`,
                },
                space.accessibilityLabel,
            ),
        })),
        ...[...issues]
            .sort((a, b) => b.number - a.number)
            .map((issue): Entry => {
                const key = keyLabel(issue.number);
                // The status's code words ("in progress"), and the status as shown where it says otherwise.
                const status = say(statusLine(issue.status));
                const english = STATUS_LABEL[issue.status] ?? issue.status;
                return {
                    label: issue.title,
                    hint: key,
                    keywords: [key, issue.status.replace(/_/g, ' '), ...(status === english ? [] : [status])],
                    group: 'issues',
                    searchOnly: true,
                    item: issueLink(say, issue),
                };
            }),
        ...(input.pages ?? []).flatMap((page): Entry[] => {
            const space = spaceById.get(page.spaceId);
            return space === undefined
                ? []
                : [
                      {
                          label: pageTitle(say, page),
                          hint: space.name,
                          keywords: searchWords(say, 'page'),
                          group: 'pages',
                          searchOnly: true,
                          item: pageLink(say, page, space),
                      },
                  ];
        }),
        ...moduleLinks(say, input).map((item): Entry => ({ label: item.label, group: 'modules', item })),
    ];

    const groups = new Map<SearchSectionId, SearchItem[]>();
    const listed = new Set<string>();
    for (const entry of searchCommands(entries, input.query)) {
        const items = groups.get(entry.group) ?? [];
        items.push(entry.item);
        groups.set(entry.group, items);
        listed.add(entry.item.key);
    }

    // The server's answer, only for this query (`mergeSearchResults`).
    const server = input.server ?? { status: 'idle' };
    const answer = server.status === 'done' && server.answer.query === folded ? server.answer : null;
    if (answer !== null) {
        const byNumber = new Map(issues.map((issue) => [issue.number, issue]));
        const added = (answer.issues ?? []).flatMap((number) => {
            const issue = byNumber.get(number);
            return issue === undefined || listed.has(`issue-${number}`) ? [] : [issueLink(say, issue)];
        });
        if (added.length > 0) {
            groups.set('issues', [...(groups.get('issues') ?? []), ...added.slice(0, PALETTE_GROUP_LIMIT)]);
        }
        const hits = (answer.pages?.results ?? []).flatMap((hit) => {
            const space = spaceById.get(hit.spaceId);
            const folder = input.isFolder?.(hit.spaceId, hit.id) === true;
            // The server still finds a folder by its hidden body: one its title doesn't match never shows.
            if (space === undefined || (folder && !foldText(hit.title).includes(folded))) {
                return [];
            }
            return [pageLink(say, hit, space, hit, input.now, folder)];
        });
        const fromServer = new Map(hits.map((item) => [item.key, item]));
        const local = (groups.get('pages') ?? []).map((item) => fromServer.get(item.key) ?? item);
        const more = hits.filter((item) => !listed.has(item.key)).slice(0, PALETTE_GROUP_LIMIT);
        if (local.length + more.length > 0) {
            groups.set('pages', [...local, ...more]);
        }
    }

    const sections = [...groups].map(([id, items]): SearchSection => ({ id, title: say(SECTION_TITLE[id]), items }));
    const waiting = server.status === 'waiting' && server.query === folded;
    const offline = server.status === 'offline' && server.query === folded;
    return {
        sections,
        noMatches: sections.length === 0 && !waiting,
        serverLine: offline ? say(OFFLINE_LINE) : waiting ? say(WAITING_LINE) : null,
    };
}

/** Search's Add memory: Memories pushed with its Add sheet open, not the list to look for Add memory on. */
export const addMemoryAction = () =>
    ({ type: 'NAVIGATE', payload: { name: 'Memories', params: { add: true } satisfies MemoriesParams } }) as const;
