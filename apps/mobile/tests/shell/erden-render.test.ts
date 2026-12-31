import { createElement as h, Fragment, type ReactElement, type ReactNode, useImperativeHandle } from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ErdenProject, ErdenProjectSummary, ErdenProjectWords, ErdenWords } from '@socio/shared/erden/api';

import { dropKeptOff, LAST_SCREEN_KEY } from '../../src/shell/last-screen';
import type { BoundedItem, BoundedItemState } from '../../src/sync/bounded-kind';
import { colorsOf } from '../../src/theme/theme';

// The Erden screens rendered over copies the test holds: a word is read in order (its name, what it
// means, its rules, then the others), a link says where it leads, scrolls there and takes a screen
// reader along, and offline, unread and gone copies each say so. React Native's views and the
// primitives are host elements with their props as given.

const spies = vi.hoisted(() => ({
    scrolled: vi.fn(),
    focused: vi.fn(),
    opened: vi.fn(),
    dispatched: vi.fn(),
    bar: vi.fn(),
    copied: vi.fn(async (_: string) => true),
    announced: vi.fn(),
    kept: vi.fn(),
    fetch: vi.fn(),
    toTop: vi.fn(),
    pulled: vi.fn((_: () => Promise<void>) => null),
}));
let language = 'en-US';
let copies: Record<string, unknown> = {};
let flags: string[] = [];
let connected = true;
let focused = true;
let scrolledBy = 0;

const { hosts } = await vi.hoisted(async () => {
    const react = await import('react');
    const made =
        (name: string) =>
        (props: Record<string, unknown>): ReactNode =>
            react.createElement(name, props);
    return { hosts: (...names: string[]) => Object.fromEntries(names.map((name) => [name, made(name)])) };
});

vi.mock('react-native', () => ({
    ...hosts('Pressable'),
    View: 'View',
    useWindowDimensions: () => ({ fontScale: 1 }),
    AccessibilityInfo: { sendAccessibilityEvent: spies.focused },
}));
vi.mock('../../src/screens/jump-list', () => ({
    JumpList: (props: {
        ref: never;
        data: readonly unknown[];
        ListHeaderComponent: ReactNode;
        ListFooterComponent: ReactNode;
        renderItem: (row: { item: unknown }) => ReactNode;
    }) => {
        useImperativeHandle(
            props.ref,
            () =>
                ({
                    jump: async (to: number) => spies.scrolled(to) ?? true,
                    toTop: spies.toTop,
                    scrolledBy: () => scrolledBy,
                }) as never,
        );
        return h(
            Fragment,
            null,
            props.ListHeaderComponent,
            props.data.map((item, index) => h(Fragment, { key: index }, props.renderItem({ item }))),
            props.ListFooterComponent,
        );
    },
}));
vi.mock('@react-navigation/native', () => ({
    useNavigation: () => ({ dispatch: spies.dispatched, isFocused: () => focused }),
}));
vi.mock('../../src/ui', () => ({
    ...hosts('AppSymbol', 'Banner', 'Button', 'GroupedCard', 'Screen', 'SegmentedControl', 'Text'),
    usePullToRefresh: spies.pulled,
}));
vi.mock('../../src/ui/empty-state', () => ({ ...hosts('EmptyState'), useWayBack: () => null }));
vi.mock('../../src/ui/announce', () => ({ announce: spies.announced }));
vi.mock('../../src/theme/scheme', () => ({ useColors: () => colorsOf('light') }));
vi.mock('../../src/screens/action-menu', () => hosts('ActionMenu', 'UndoToast'));
vi.mock('../../src/screens/schedule-parts', () => ({ online: async () => connected }));
vi.mock('expo-clipboard', () => ({ setStringAsync: spies.copied }));
vi.mock('../../src/ui/use-announcement', () => ({ useAnnouncement: () => {} }));
vi.mock('../../src/screens/shell-parts', () => ({
    ...hosts('ListRow', 'PageIntro', 'Section', 'StatusBanners'),
    useRememberScreen: spies.kept,
}));
vi.mock('../../src/screens/module-icons', () => ({ MODULE_ICONS: {} }));
vi.mock('../../src/screens/open-link', () => ({ useOpenLink: () => spies.opened }));
vi.mock('../../src/screens/use-catch-up', () => ({ useCatchUp: () => {} }));
vi.mock('../../src/platform/cold-start', () => ({ useFirstFrameWithData: () => {} }));
vi.mock('../../src/navigation/bar-inset', () => ({ useBarInset: () => 100 }));
vi.mock('../../src/navigation/native-bar', () => ({ useNativeBar: spies.bar }));
vi.mock('../../src/navigation/tabs', () => ({ erdenProjectAction: (id: string) => id }));
vi.mock('../../src/live', async () => {
    const { useSyncExternalStore } = await import('react');
    const { WORKSPACE_KEY } = await import('../../src/sync/shell');
    return {
        useHasWorkspaceScope: () => true,
        useCollections: () => ({}),
        useLiveQuery: () => ({ data: [{ id: WORKSPACE_KEY, value: { flags: { on: flags } } }] }),
        useWorkspaceScope: () => ({ erdenProjects: copies, fetch: spies.fetch }),
        useSyncStatus: () => ({ reconnecting: false }),
        useBoundedState: (item: BoundedItem<unknown>) =>
            useSyncExternalStore(
                (listener) => item.subscribe(listener),
                () => item.state,
            ),
    };
});
vi.mock('../../src/i18n/use-t', async () => {
    const { en } = await import('../helpers/words');
    return {
        useSay: () => (line: Parameters<typeof en>[0]) => (typeof line === 'string' ? line : en(line)),
        useLanguage: () => language,
    };
});

const { ErdenScreen } = await import('../../src/screens/erden');
const { ErdenProjectScreen } = await import('../../src/screens/erden-project');

/** A copy as the store holds one, which the test moves on. */
function held<T>(state: Partial<BoundedItemState<T>> = {}) {
    const listeners = new Set<() => void>();
    const item = {
        key: 'copy',
        state: {
            value: null,
            fetchedAt: null,
            loaded: true,
            settled: true,
            refreshing: false,
            failed: false,
            gone: false,
            ...state,
        } as BoundedItemState<T>,
        loaded: Promise.resolve(),
        subscribe: (listener: () => void) => {
            listeners.add(listener);
            return () => void listeners.delete(listener);
        },
        use: () => () => {},
        refresh: vi.fn(async () => ({ outcome: 'closed' as const })),
        becomes(next: Partial<BoundedItemState<T>>) {
            item.state = { ...item.state, ...next };
            for (const listener of listeners) {
                listener();
            }
        },
    };
    return item;
}

const READ_AT = Date.UTC(2026, 11, 30, 15);
const read = <T>(value: T) => held<T>({ value, fetchedAt: READ_AT });
const SHOP =
    '@prefix shop: <https://example.com/shop#> .\n\nshop:Customer a shop:Person ;\n    shop:says """two\nlines""" .\n';
const SAVED = read([
    { revision: 3, savedByName: 'Ada', savedAt: READ_AT },
    { revision: 2, savedByName: null, savedAt: READ_AT - 864e5 },
]);
const project = (over: Partial<ErdenProject> = {}): ErdenProject => ({
    id: 'p1',
    name: 'Shop words',
    namespace: 'https://example.com/shop#',
    revision: 3,
    latestRevision: 3,
    createdAt: READ_AT,
    updatedAt: READ_AT,
    archivedAt: null,
    canEdit: false,
    files: { 'shop.shapes.ttl': '# Rules', 'shop.ttl': SHOP },
    ...over,
});
const WORDS: ErdenWords = {
    words: [
        {
            kind: 'class',
            name: 'Customer',
            label: { text: 'customer', lang: 'en' },
            meaning: { text: 'Someone who buys.', lang: 'en' },
            file: 'shop.ttl',
            also: [],
            kindOf: [],
            rules: [],
            moreRules: 0,
        },
        {
            kind: 'class',
            name: 'ActiveCustomer',
            label: { text: 'cliente activo', lang: 'es' },
            meaning: { text: 'Bought in the last 90 days.' },
            file: 'shop.ttl',
            also: [],
            kindOf: [{ text: 'customer', word: 0 }, { text: 'person' }],
            rules: [{ rule: 0, from: { text: 'customer', word: 0 } }],
            moreRules: 0,
        },
    ],
    rules: [{ text: 'It has an order.' }],
    moreWords: 0,
    rest: false,
};
const said = (words: ErdenWords | null, revision = 3): ErdenProjectWords => ({ revision, words });

let renderer: ReactTestRenderer | null = null;
beforeEach(() => {
    language = 'en-US';
    vi.clearAllMocks();
    flags = ['erden-projects'];
});
afterEach(() => {
    act(() => renderer?.unmount());
    renderer = null;
});
const tree = () => renderer!.root;
const drawn = (screen: ReactElement) =>
    act(() => void (renderer = create(screen, { createNodeMock: ({ props }) => props })));
const openProject = () => {
    copies = { saves: () => SAVED, ...copies };
    drawn(h(ErdenProjectScreen, { route: { params: { id: 'p1' } } } as never));
};
const byId = (testID: string) =>
    tree().findAll((node) => node.props.testID === testID && typeof node.type === 'string');
const textOf = (node: ReactTestInstance | string): string =>
    typeof node === 'string' ? node : node.children.map(textOf).join('');

/** What a screen reader comes to under a node, in order. */
function heard(node: ReactTestInstance | string): string[] {
    if (typeof node === 'string') {
        return [];
    }
    if (typeof node.type === 'string') {
        if (node.props.accessibilityElementsHidden === true) {
            return [];
        }
        if (node.props.accessibilityLabel !== undefined) {
            return [String(node.props.accessibilityLabel)];
        }
        if (String(node.type) === 'Text') {
            return [textOf(node)];
        }
    }
    return node.children.flatMap(heard);
}

describe('a project', () => {
    it('reads each word in order: the word, what it means, its rules, then the others', () => {
        copies = { project: () => read(project()), words: () => read(said(WORDS)) };
        openProject();
        expect(heard(byId('erden-word-1')[0]!)).toEqual([
            'cliente activo',
            'Bought in the last 90 days.',
            'Rules',
            'It has an order.',
            'from customer',
            'A kind of customer, person',
        ]);
        const name = tree().find((node) => node.props.accessibilityLabel === 'cliente activo');
        expect(name.props).toMatchObject({ accessibilityRole: 'header', accessibilityLanguage: 'es' });
        expect(byId('erden-project-updated')).toHaveLength(1);
    });

    it('goes to a word from its link, below the bar, and takes a screen reader along', async () => {
        copies = { project: () => read(project()), words: () => read(said(WORDS)) };
        openProject();
        const link = tree().find(
            (node) =>
                String(node.type) === 'Pressable' && node.props.accessibilityLabel === 'A kind of customer, person',
        );
        expect(link.props).toMatchObject({
            accessibilityRole: 'link',
            accessibilityHint: 'Goes to that word on this page',
        });
        await act(async () => link.props.onPress());
        expect(spies.scrolled).toHaveBeenCalledWith(0);
        expect(spies.focused).toHaveBeenCalledTimes(1);
        // Another tap or a finger took over: the screen reader stays where that leads.
        spies.scrolled.mockReturnValueOnce(false);
        await act(async () => link.props.onPress());
        expect(spies.focused).toHaveBeenCalledTimes(1);
        expect(spies.focused).toHaveBeenCalledWith(
            expect.objectContaining({ accessibilityLabel: 'customer' }),
            'focus',
        );
    });

    it('offers to edit on the web only to whoever may, and not while it is archived', () => {
        for (const [over, rows] of [
            [{ canEdit: true }, 1],
            [{ canEdit: false }, 0],
            [{ canEdit: true, archivedAt: READ_AT }, 0],
        ] as const) {
            copies = { project: () => read(project(over)), words: () => read(said(WORDS)) };
            openProject();
            const { right } = spies.bar.mock.lastCall![0];
            expect(right).toHaveLength(rows);
            if (rows > 0) {
                expect(right[0].label).toBe('Actions for Shop words');
                expect(right[0].menu.actions).toMatchObject([{ label: 'Edit on the web' }]);
                right[0].menu.onAction('edit');
                expect(spies.opened).toHaveBeenCalledWith('/erden/p1?edit=1', { web: true });
            }
            expect(byId('erden-project-archived')).toHaveLength('archivedAt' in over ? 1 : 0);
            act(() => renderer!.unmount());
        }
    });

    it('keeps the words up while a newer save’s are read, and asks for them in the app’s language', () => {
        const now = read(project());
        const newer = held<ErdenProjectWords>();
        const words = vi.fn((_: string, revision: number) => (revision === 3 ? read(said(WORDS)) : newer));
        copies = { project: () => now, words };
        openProject();
        expect(words).toHaveBeenLastCalledWith('p1', 3, 'en-US');
        expect(spies.kept).toHaveBeenLastCalledWith('Erden/p1');
        act(() => now.becomes({ value: project({ revision: 4, latestRevision: 4 }) }));
        expect(words).toHaveBeenLastCalledWith('p1', 4, 'en-US');
        expect(byId('erden-word-1')).toHaveLength(1);
        act(() => newer.becomes({ value: said({ ...WORDS, words: WORDS.words.slice(0, 1) }, 4), fetchedAt: READ_AT }));
        expect(byId('erden-word-1')).toHaveLength(0);
        expect(byId('erden-word-0')).toHaveLength(1);
    });

    it('says when the words shown were read, not only the project', () => {
        const words = read(said(WORDS));
        copies = { project: () => held({ value: project(), fetchedAt: READ_AT + 864e5 }), words: () => words };
        openProject();
        expect(textOf(byId('erden-project-updated')[0]!)).toMatch(/^Updated Dec 30/);
        act(() => words.becomes({ failed: true }));
        expect(textOf(byId('erden-project-offline')[0]!)).toMatch(/^Offline\. Updated Dec 30/);
        act(() => renderer!.unmount());

        // A newer save whose words couldn't be read: the last ones stay, with their own time.
        const now = read(project());
        const newer = held<ErdenProjectWords>();
        const last = read(said(WORDS));
        copies = { project: () => now, words: (_: string, revision: number) => (revision === 3 ? last : newer) };
        openProject();
        act(() => now.becomes({ value: project({ revision: 4, latestRevision: 4 }), fetchedAt: READ_AT + 864e5 }));
        expect(textOf(byId('erden-project-updated')[0]!)).toMatch(/^Updated Dec 30/);
        act(() => newer.becomes({ failed: true }));
        expect(textOf(byId('erden-project-offline')[0]!)).toMatch(/^Offline\. Updated Dec 30/);
        expect(byId('erden-word-1')).toHaveLength(1);
    });

    it('reads a line with words in another language a piece at a time, each in its own', async () => {
        const [customer, active] = WORDS.words;
        const spanish = { ...customer!, label: { text: 'cliente', lang: 'es' } };
        const words = [
            spanish,
            { ...spanish, file: 'web.ttl' },
            { ...active!, kindOf: [{ text: 'cliente', lang: 'es', word: 0 }] },
        ];
        copies = { project: () => read(project()), words: () => read(said({ ...WORDS, words })) };
        openProject();
        expect(heard(byId('erden-word-2')[0]!).slice(-2)).toEqual(['A kind of\u00a0', 'cliente']);
        const link = byId('erden-word-2')[0]!.find((node) => node.props.accessibilityLabel === 'cliente');
        expect(link.props).toMatchObject({ accessibilityRole: 'link', accessibilityLanguage: 'es' });
        await act(async () => link.props.onPress());
        expect(spies.scrolled).toHaveBeenCalledWith(0);
        // Another word called the same: the name in its language, all of it the link.
        const another = byId('erden-word-0')[0]!.findAll((node) => String(node.type) === 'Pressable');
        expect(another.map((node) => [node.props.accessibilityLabel, node.props.accessibilityLanguage])).toEqual([
            ['Another “', 'en-US'],
            ['cliente', 'es'],
            ['” is defined in ', 'en-US'],
            ['web.ttl', 'en-US'],
        ]);
    });

    it('says the language of a line whole, and apart from it a name in another English', () => {
        const line = (lang: string) => {
            const kindOf = [{ text: 'customer', lang, word: 0 }];
            const words = [WORDS.words[0]!, { ...WORDS.words[1]!, rules: [], kindOf }];
            copies = { project: () => read(project()), words: () => read(said({ ...WORDS, words })) };
            openProject();
            const links = byId('erden-word-1')[0]!.findAll((node) => String(node.type) === 'Pressable');
            const heardAs = links.map(({ props }) => [props.accessibilityLabel, props.accessibilityLanguage]);
            act(() => renderer!.unmount());
            return heardAs;
        };
        expect(line('en')).toEqual([['A kind of customer', 'en-US']]);
        expect(line('en-US')).toEqual([['A kind of customer', 'en-US']]);
        expect(line('en-GB')).toEqual([['customer', 'en-GB']]);
        // Not a longer tag of the same letters.
        expect(line('e')).toEqual([['customer', 'e']]);
    });

    it('shows the files one at a time, the words first, their lines numbered and in the web’s colors', () => {
        copies = { project: () => read(project()), words: () => read(said(WORDS)) };
        openProject();
        expect(byId('erden-file')).toHaveLength(0);
        // At the largest text sizes no choice's name is cut.
        expect(byId('erden-parts')[0]!.props.stacks).toBe(true);
        act(() => byId('erden-parts')[0]!.props.onSelect('files'));
        const [picker] = byId('erden-file');
        expect(picker!.props.label).toBe('shop.ttl, What words mean');
        expect(picker!.props.request.actions).toEqual([
            { name: 'shop.ttl', label: 'shop.ttl', checked: true },
            { name: 'shop.shapes.ttl', label: 'shop.shapes.ttl', checked: false },
        ]);
        const line = (number: number) => byId(`erden-line-${number}`)[0]!;
        expect([1, 2, 3, 4, 5].map((number) => textOf(line(number)))).toEqual(
            SHOP.trimEnd()
                .split('\n')
                .map((text, i) => `${i + 1}${text}`),
        );
        // Only the text is read aloud, without its number; an empty line isn't.
        expect(heard(line(3))).toEqual(['shop:Customer a shop:Person ;']);
        expect(line(2).findAll((node) => node.props.accessible === false).length).toBeGreaterThan(0);
        const { colors } = { colors: colorsOf('light') };
        const inks = (number: number) =>
            line(number)
                .findAll((node) => String(node.type) === 'Text' && node.props.style?.color !== undefined)
                .map((node) => [textOf(node), node.props.style.color]);
        expect(inks(3)).toEqual([
            ['shop:Customer', colors['status-info']],
            ['a', colors['status-warning']],
            ['shop:Person', colors['status-info']],
        ]);
        expect(inks(5)).toEqual([['lines"""', colors['status-passed']]]);
        expect(textOf(byId('erden-address')[0]!)).toBe('Its words are under https://example.com/shop#');

        act(() => picker!.props.request.onAction('shop.shapes.ttl'));
        expect(byId('erden-file')[0]!.props.label).toBe('shop.shapes.ttl, Rules');
        expect(textOf(line(1))).toBe('1# Rules');
        expect(byId('erden-line-2')).toHaveLength(0);
    });

    it('copies the file that shows from the bar’s menu, for whoever reads', async () => {
        copies = { project: () => read(project()), words: () => read(said(WORDS)) };
        openProject();
        expect(spies.bar.mock.lastCall![0].right).toEqual([]);
        act(() => byId('erden-parts')[0]!.props.onSelect('files'));
        const { menu } = spies.bar.mock.lastCall![0].right[0];
        expect(menu.actions).toMatchObject([{ label: 'Copy file' }]);
        await act(async () => menu.onAction('copy'));
        expect(spies.copied).toHaveBeenCalledWith(SHOP);
        expect(spies.announced).toHaveBeenLastCalledWith('Copied');
        spies.copied.mockRejectedValueOnce(new Error('no clipboard'));
        await act(async () => menu.onAction('copy'));
        expect(spies.announced).toHaveBeenLastCalledWith('Couldn’t copy');
    });

    it('opens a file from the words, and says when a project has none', () => {
        const words = {
            ...WORDS,
            rest: true,
            words: [{ ...WORDS.words[0]!, also: [{ file: 'shop.shapes.ttl', labels: [], meanings: [] }] }],
        };
        copies = { project: () => read(project()), words: () => read(said(words)) };
        openProject();
        const link = (label: string) =>
            tree().find((node) => String(node.type) === 'Pressable' && node.props.accessibilityLabel === label);
        expect(link('Also defined in shop.shapes.ttl').props).toMatchObject({
            accessibilityRole: 'link',
            accessibilityHint: 'Opens the file',
        });
        act(() => link('Also defined in shop.shapes.ttl').props.onPress());
        expect(byId('erden-file')[0]!.props.label).toBe('shop.shapes.ttl, Rules');
        act(() => byId('erden-parts')[0]!.props.onSelect('words'));
        act(() => link('There is more in the files.').props.onPress());
        expect(byId('erden-file')[0]!.props.label).toBe('shop.ttl, What words mean');
        act(() => renderer!.unmount());

        copies = { project: () => read(project({ files: {} })), words: () => read(said({ ...WORDS, words: [] })) };
        openProject();
        expect(byId('erden-no-files')).toHaveLength(1);
    });

    it('lists the saves, and shows the project as one of them left it, with the way back', async () => {
        const save = vi.fn(() => read(project({ revision: 2, files: { 'old.ttl': ':a a :B .' } })));
        const words = vi.fn((_: string, revision: number) =>
            read(said(revision === 2 ? { ...WORDS, words: [] } : WORDS)),
        );
        copies = { project: () => read(project({ canEdit: true })), words, save };
        openProject();
        act(() => byId('erden-parts')[0]!.props.onSelect('saves'));
        expect(byId('erden-save-3')[0]!.props.accessibilityLabel).toMatch(/^Dec 30, 2026, .+, Ada, Newest$/);
        expect(byId('erden-save-2')[0]!.props.accessibilityLabel).toMatch(/^Dec 29, 2026, .+, Someone no longer here$/);
        expect(byId('erden-word-0')).toHaveLength(0);
        expect(save).not.toHaveBeenCalled();

        act(() => byId('erden-save-2')[0]!.props.onPress());
        expect(save).toHaveBeenLastCalledWith('p1', 2);
        expect(words).toHaveBeenLastCalledWith('p1', 2, 'en-US');
        expect(textOf(byId('erden-earlier')[0]!)).toMatch(/^You’re reading the save of Dec 29, 2026, [^.]+\./);
        expect(byId('erden-none')).toHaveLength(1);
        // What changes the project is of the newest alone.
        expect(spies.bar.mock.lastCall![0].right).toEqual([]);
        act(() => byId('erden-parts')[0]!.props.onSelect('files'));
        expect(textOf(byId('erden-line-1')[0]!)).toBe('1:a a :B .');

        act(() => byId('erden-earlier-back')[0]!.props.onPress());
        expect(byId('erden-earlier')).toHaveLength(0);
        expect(byId('erden-word-0')).toHaveLength(1);
        expect(spies.bar.mock.lastCall![0].right).toHaveLength(1);
        act(() => byId('erden-parts')[0]!.props.onSelect('saves'));
        act(() => byId('erden-save-3')[0]!.props.onPress());
        expect(byId('erden-earlier')).toHaveLength(0);
        expect(byId('erden-word-0')).toHaveLength(1);
    });

    it('goes by the saves’ own numbers when the list and the project were not read together', async () => {
        const listed = (...revisions: number[]) =>
            read(revisions.map((revision) => ({ revision, savedByName: 'Ada', savedAt: READ_AT })));
        const older = read(project({ revision: 2, files: { 'old.ttl': ':a a :B .' } }));
        const held4 = read(project({ revision: 4, latestRevision: 4 }));
        copies = { project: () => held4, words: () => read(said(WORDS)), saves: () => listed(3, 2), save: () => older };
        openProject();
        act(() => byId('erden-parts')[0]!.props.onSelect('saves'));
        // The list is behind: its first save isn't the newest, and opens as what it is.
        expect(byId('erden-save-3')[0]!.props.accessibilityLabel).not.toMatch(/Newest/);
        act(() => byId('erden-save-3')[0]!.props.onPress());
        expect(byId('erden-earlier')).toHaveLength(1);
        act(() => byId('erden-parts')[0]!.props.onSelect('files'));
        expect(textOf(byId('erden-line-1')[0]!)).toBe('1:a a :B .');
        held4.refresh.mockClear();
        await act(async () => byId('erden-earlier-back')[0]!.props.onPress());
        expect(held4.refresh).toHaveBeenCalledTimes(1);
        act(() => renderer!.unmount());

        // The project is behind: the newest save opens by its number, and isn't called an earlier one.
        const save = vi.fn(() => read(project({ revision: 5, latestRevision: 5, files: { 'new.ttl': ':c a :D .' } })));
        copies = { ...copies, saves: () => listed(5, 4), save };
        openProject();
        act(() => byId('erden-parts')[0]!.props.onSelect('saves'));
        expect(byId('erden-save-5')[0]!.props.accessibilityLabel).toMatch(/Newest$/);
        await act(async () => byId('erden-save-5')[0]!.props.onPress());
        expect(save).toHaveBeenLastCalledWith('p1', 5);
        expect(byId('erden-earlier')).toHaveLength(0);
        act(() => byId('erden-parts')[0]!.props.onSelect('saves'));
        await act(async () => byId('erden-save-4')[0]!.props.onPress());
        expect(byId('erden-earlier')).toHaveLength(1);
    });

    it('takes a save’s own word for a newer one that neither the project nor the list knows', async () => {
        const behind = project({ revision: 4, latestRevision: 4, canEdit: true });
        copies = {
            project: () => read(behind),
            words: () => read(said(WORDS)),
            saves: () => read([{ revision: 5, savedByName: 'Ada', savedAt: READ_AT }]),
            save: () => read({ ...behind, revision: 5, latestRevision: 6 }),
        };
        openProject();
        act(() => byId('erden-parts')[0]!.props.onSelect('saves'));
        await act(async () => byId('erden-save-5')[0]!.props.onPress());
        expect(byId('erden-earlier')).toHaveLength(1);
        expect(spies.bar.mock.lastCall![0].right).toEqual([]);
        await act(async () => byId('erden-earlier-back')[0]!.props.onPress());
        act(() => byId('erden-parts')[0]!.props.onSelect('saves'));
        expect(byId('erden-save-5')[0]!.props.accessibilityLabel).not.toMatch(/Newest/);
    });

    it('says how fresh what shows is, and pulling reads all of it again', async () => {
        const [saves, save] = [
            held({ value: SAVED.state.value, fetchedAt: READ_AT, failed: true }),
            held<ErdenProject>({ failed: true }),
        ];
        const now = read(project());
        copies = { project: () => now, words: () => read(said(WORDS)), saves: () => saves, save: () => save };
        openProject();
        expect(byId('erden-project-updated')).toHaveLength(1);
        act(() => byId('erden-parts')[0]!.props.onSelect('saves'));
        expect(byId('erden-project-offline')).toHaveLength(1);
        act(() => byId('erden-save-2')[0]!.props.onPress());
        act(() => byId('erden-parts')[0]!.props.onSelect('files'));
        for (const copy of [now, saves, save]) {
            copy.refresh.mockClear();
        }
        await act(async () => spies.pulled.mock.lastCall![0]());
        expect([now, saves, save].map((copy) => copy.refresh.mock.calls.length)).toEqual([1, 1, 1]);
        act(() => save.becomes({ value: project({ revision: 2 }), fetchedAt: READ_AT, failed: true }));
        expect(byId('erden-project-offline')).toHaveLength(1);
    });

    it('shows no other save’s words while the chosen one’s are read, whichever way it goes', async () => {
        const waiting = new Set<number>();
        const none = held<ErdenProjectWords>({ failed: true });
        const listed = [3, 2, 1].map((revision) => ({ revision, savedByName: 'Ada', savedAt: READ_AT }));
        const [now, words] = [read(project()), read(said(WORDS))];
        const saves = new Map([2, 1].map((revision) => [revision, read(project({ revision }))]));
        copies = {
            project: () => now,
            words: (_: string, revision: number) => (waiting.has(revision) ? none : words),
            saves: () => read(listed),
            save: (_: string, revision: number) => saves.get(revision),
        };
        const choose = async (revision: number) => {
            act(() => byId('erden-parts')[0]!.props.onSelect('saves'));
            await act(async () => byId(`erden-save-${revision}`)[0]!.props.onPress());
        };
        /** From words that show to a save whose files are there and whose words aren't. */
        const without = async (revision: number, go: () => Promise<void>) => {
            expect(byId('erden-word-0')).toHaveLength(1);
            waiting.add(revision);
            await go();
            expect(byId('erden-no-files')).toHaveLength(0);
            expect(byId('erden-words-failed')).toHaveLength(1);
            expect(byId('erden-word-0')).toHaveLength(0);
            waiting.clear();
        };
        openProject();
        await without(2, () => choose(2)); // from the project to a save
        await choose(1);
        await without(2, () => choose(2)); // from a save to another
        await choose(1);
        await without(3, () => act(async () => byId('erden-earlier-back')[0]!.props.onPress())); // and back to the project
    });

    it('never shows one save’s words as another’s, and says when a save or the list couldn’t be read', async () => {
        const unread = held<ErdenProject>({ failed: true });
        const none = held<ErdenProjectWords>();
        copies = {
            project: () => read(project()),
            words: (_: string, revision: number) => (revision === 2 ? none : read(said(WORDS))),
            save: () => unread,
        };
        openProject();
        act(() => byId('erden-parts')[0]!.props.onSelect('saves'));
        act(() => byId('erden-save-2')[0]!.props.onPress());
        expect(byId('erden-word-0')).toHaveLength(0);
        expect(byId('erden-no-files')).toHaveLength(0);
        await act(async () => byId('erden-save-failed')[0]!.props.action.onPress());
        expect(unread.refresh).toHaveBeenCalledTimes(1);
        act(() => renderer!.unmount());

        copies = { ...copies, saves: () => held({ failed: true }) };
        openProject();
        act(() => byId('erden-parts')[0]!.props.onSelect('saves'));
        expect(textOf(byId('erden-saves-failed')[0]!)).toBe('The saves couldn’t be read.');
    });

    describe('checking', () => {
        const PROBLEM = {
            path: '',
            message: 'English',
            code: 'rule_broken',
            params: { name: 'Ada', why: 'At most 90 days.', file: 'shop.shapes.ttl', line: 1 },
        };
        const FAILED = {
            revision: 3,
            status: 'failed',
            problems: [PROBLEM, { ...PROBLEM, params: { ...PROBLEM.params, file: 'shop.ttl', line: 4 } }],
            notes: [],
        };
        const answer = (body: object, status = 200) => new Response(JSON.stringify(body), { status });
        /** The server's answer, which comes when the test says. */
        const later = () => {
            let come = (_: Response) => {};
            spies.fetch.mockImplementationOnce(() => new Promise<Response>((resolve) => (come = resolve)));
            return (body: object, status?: number) => act(async () => come(answer(body, status)));
        };
        const menu = () => spies.bar.mock.lastCall![0].right[0]?.menu;
        const check = () => act(async () => menu().onAction('check'));
        const card = () => (byId('erden-check').length === 0 ? null : textOf(byId('erden-check')[0]!));
        const toasts = () => tree().findAll((node) => String(node.type) === 'UndoToast');
        beforeEach(() => {
            connected = true;
            focused = true;
            scrolledBy = 0;
            for (const spy of [spies.fetch, spies.toTop, spies.announced, spies.scrolled]) {
                spy.mockReset();
            }
            copies = {
                project: () => read(project({ canEdit: true, canCheck: true })),
                words: () => read(said(WORDS)),
                save: () => read(project({ revision: 2 })),
            };
        });

        it('is for whoever the server lets check, and says when no project can be checked', () => {
            openProject();
            expect(menu().actions.map(({ name }: { name: string }) => name)).toEqual(['check', 'edit']);
            act(() => renderer!.unmount());
            copies = { ...copies, project: () => read(project()) };
            openProject();
            expect(spies.bar.mock.lastCall![0].right).toEqual([]);
            expect(byId('erden-check-nowhere')).toHaveLength(0);
            act(() => renderer!.unmount());
            copies = { ...copies, project: () => read(project({ canEdit: true, canCheck: false })) };
            openProject();
            expect(menu().actions.map(({ name }: { name: string }) => name)).toEqual(['edit']);
            expect(byId('erden-check-nowhere')).toHaveLength(1);
            act(() => renderer!.unmount());
            // Nor is there anything to check in a project without a file.
            copies = { ...copies, project: () => read(project({ canEdit: true, canCheck: true, files: {} })) };
            openProject();
            expect(menu().actions.map(({ name }: { name: string }) => name)).toEqual(['edit']);
        });

        it('shows that it runs at the top, then what Erden found, each with a link to its line', async () => {
            const come = later();
            openProject();
            await check();
            expect(spies.toTop).toHaveBeenCalledTimes(1);
            expect(card()).toBe('Erden is checking this project…');
            expect(spies.announced).toHaveBeenLastCalledWith('Erden is checking this project…');
            expect(menu().actions[0]).toMatchObject({ name: 'check', disabled: true });
            await come({ ...FAILED, notes: [{ path: '', message: 'English', code: 'rule_idle' }] });
            expect(card()).toMatch(/^Erden found 2 problems\..*“Ada” breaks a rule: At most 90 days\./);
            expect(card()).toMatch(/Worth a look.*nothing to check them on\.$/);
            expect(card()).not.toMatch(/English/);
            expect(spies.announced).toHaveBeenLastCalledWith('Erden found 2 problems.');
            expect(toasts()).toHaveLength(0);
            expect(menu().actions[0]).toMatchObject({ disabled: false });

            const link = () => tree().find((node) => node.props.accessibilityLabel === 'shop.ttl, line\u00A04');
            await act(async () => link().props.onPress());
            expect(byId('erden-file')[0]!.props.label).toBe('shop.ttl, What words mean');
            expect(spies.scrolled).toHaveBeenLastCalledWith(3);
            const marked = () =>
                tree().findAll(
                    (node) =>
                        String(node.type) === 'View' &&
                        node.props.accessible === true &&
                        String(node.props.testID).startsWith('erden-line-'),
                );
            expect(marked().map((node) => node.props.testID)).toEqual(['erden-line-4']);
            // The same link leads there again; another file has no line marked.
            await act(async () => link().props.onPress());
            expect(spies.scrolled).toHaveBeenCalledTimes(2);
            act(() => byId('erden-file')[0]!.props.request.onAction('shop.shapes.ttl'));
            expect(marked()).toHaveLength(0);
            expect(spies.scrolled).toHaveBeenCalledTimes(2);
        });

        it('leaves the page where someone scrolled to, and says it there with a way back', async () => {
            const come = later();
            openProject();
            await check();
            act(() => byId('erden-check')[0]!.props.onLayout({ nativeEvent: { layout: { y: 40, height: 60 } } }));
            spies.toTop.mockClear();
            scrolledBy = 500;
            await come(FAILED);
            expect(spies.toTop).not.toHaveBeenCalled();
            expect(toasts()[0]!.props).toMatchObject({ text: 'Erden found 2 problems.', action: 'Show' });
            act(() => toasts()[0]!.props.onAction());
            expect(spies.toTop).toHaveBeenCalledTimes(1);
            expect(toasts()).toHaveLength(0);
        });

        it.each([
            ['the answer', FAILED, 200],
            ['a refusal', { code: 'erden.check_busy' }, 429],
        ])('never shows %s on another save opened meanwhile', async (_, body, status) => {
            const come = later();
            openProject();
            await check();
            act(() => byId('erden-parts')[0]!.props.onSelect('saves'));
            await act(async () => byId('erden-save-2')[0]!.props.onPress());
            expect(byId('erden-earlier')).toHaveLength(1);
            expect(card()).toBeNull();
            spies.announced.mockClear();
            scrolledBy = 500;
            await come(body, status);
            expect(card()).toBeNull();
            expect(toasts()).toHaveLength(0);
            expect(spies.announced).not.toHaveBeenCalled();
            // It is still what is known of the save it was about.
            await act(async () => byId('erden-earlier-back')[0]!.props.onPress());
            expect(card()).not.toBeNull();
            // The other save is asked about by its own number.
            act(() => byId('erden-parts')[0]!.props.onSelect('saves'));
            await act(async () => byId('erden-save-2')[0]!.props.onPress());
            later();
            await check();
            expect(spies.fetch).toHaveBeenLastCalledWith(expect.any(String), { method: 'POST', json: { revision: 2 } });
        });

        /** A project that moves on to a newer save while the page is open, its words as the test says. */
        const moving = (next: BoundedItem<ErdenProjectWords>) => {
            const now = read(project({ canEdit: true, canCheck: true }));
            const [first, newer] = [read(said(WORDS)), next];
            copies = { ...copies, project: () => now, words: (_: string, of: number) => (of === 4 ? newer : first) };
            return () =>
                act(() =>
                    now.becomes({ value: project({ revision: 4, latestRevision: 4, canEdit: true, canCheck: true }) }),
                );
        };

        it.each([
            ['still being read', {}],
            ['couldn’t be read', { failed: true }],
        ])('never checks a newer save over an older one’s words, while the newer ones are %s', async (_, state) => {
            const next = held<ErdenProjectWords>(state);
            const moveOn = moving(next);
            openProject();
            const come = later();
            await check();
            await come(FAILED);
            expect(card()).not.toBeNull();
            moveOn();
            expect(byId('erden-word-0')).toHaveLength(1);
            expect(card()).toBeNull();
            expect(menu().actions[0]).toMatchObject({ name: 'check', disabled: true });
            await check();
            expect(spies.fetch).toHaveBeenCalledTimes(1);
            // The files are the newer save's already.
            act(() => byId('erden-parts')[0]!.props.onSelect('files'));
            expect(menu().actions[0]).toMatchObject({ disabled: false });
            later();
            await check();
            expect(spies.fetch).toHaveBeenLastCalledWith(expect.any(String), { method: 'POST', json: { revision: 4 } });
            act(() => byId('erden-parts')[0]!.props.onSelect('words'));
            expect(card()).toBeNull();
            act(() => next.becomes({ value: said(WORDS), fetchedAt: READ_AT, failed: false }));
            expect(card()).toBe('Erden is checking this project…');
        });

        it('takes the notice and the marked line away with the save they were about', async () => {
            const moveOn = moving(read(said(WORDS)));
            const come = later();
            openProject();
            await check();
            scrolledBy = 500;
            await come(FAILED);
            await act(async () =>
                tree()
                    .find((node) => node.props.accessibilityLabel === 'shop.ttl, line\u00A04')
                    .props.onPress(),
            );
            const marked = () =>
                tree().findAll(
                    (node) =>
                        String(node.type) === 'View' &&
                        node.props.testID === 'erden-line-4' &&
                        node.props.accessible === true,
                );
            expect(toasts()).toHaveLength(1);
            expect(marked()).toHaveLength(1);
            moveOn();
            expect(byId('erden-line-4')).not.toHaveLength(0);
            expect(toasts()).toHaveLength(0);
            expect(marked()).toHaveLength(0);
        });

        it('says nothing once the page is gone or behind another', async () => {
            const come = later();
            openProject();
            await check();
            focused = false;
            scrolledBy = 500;
            spies.announced.mockClear();
            await come(FAILED);
            expect(spies.announced).not.toHaveBeenCalled();
            expect(toasts()).toHaveLength(0);
            // Back on the page, the card has it.
            expect(card()).toMatch(/^Erden found 2 problems/);

            focused = true;
            const last = later();
            await check();
            spies.announced.mockClear();
            act(() => renderer!.unmount());
            await last(FAILED);
            expect(spies.announced).not.toHaveBeenCalled();
            // Nor is anything asked for who left before it could go.
            openProject();
            spies.fetch.mockClear();
            const { onAction } = menu();
            act(() => onAction('check'));
            act(() => renderer!.unmount());
            await act(async () => {});
            expect(spies.fetch).not.toHaveBeenCalled();
            openProject();
        });

        it('sends nothing offline, keeps what was found, and tries again only when told to', async () => {
            const come = later();
            openProject();
            await check();
            await come({}, 500);
            expect(card()).toMatch(/^Couldn’t check this project\. Try again in a moment\./);
            expect(spies.fetch).toHaveBeenCalledTimes(1);
            const again = later();
            await act(async () => byId('erden-check-again')[0]!.props.onPress());
            await again(FAILED);
            connected = false;
            await check();
            expect(spies.fetch).toHaveBeenCalledTimes(2);
            expect(toasts()[0]!.props).toMatchObject({ text: 'Needs a connection' });
            expect(toasts()[0]!.props.action).toBeUndefined();
            expect(card()).toMatch(/^Erden found 2 problems/);
        });
    });

    it('says when the words take too long, couldn’t be read, or the project is gone, and reads again', async () => {
        copies = { project: () => read(project()), words: () => read(said(null)) };
        openProject();
        expect(textOf(byId('erden-words-too-long')[0]!)).toMatch(/Here are its files\.$/);
        expect(byId('erden-line-1')).toHaveLength(1);
        // The file that shows can be copied there too.
        expect(spies.bar.mock.lastCall![0].right[0].menu.actions).toMatchObject([{ name: 'copy' }]);
        act(() => renderer!.unmount());

        const unread = held<ErdenProjectWords>({ failed: true });
        copies = { project: () => read(project()), words: () => unread };
        openProject();
        await act(async () => byId('erden-words-failed')[0]!.props.action.onPress());
        expect(unread.refresh).toHaveBeenCalledTimes(1);
        act(() => renderer!.unmount());

        copies = { project: () => held({ gone: true }) };
        openProject();
        expect(byId('erden-project-gone')).toHaveLength(1);
        expect(spies.kept).toHaveBeenLastCalledWith('Erden');
    });
});

describe('the list', () => {
    it('shows the projects, then the archived ones, each with its day, and opens one', () => {
        const current = read([project()]);
        copies = {
            list: (archived?: boolean) =>
                archived === true ? read([project({ id: 'p2', name: 'Old', archivedAt: READ_AT })]) : current,
        };
        drawn(h(ErdenScreen));
        const [row] = byId('erden-project-p1');
        expect(row!.props.accessibilityLabel).toMatch(/^Shop words, Changed Dec 30, 2026$/);
        expect(byId('erden-project-p2')[0]!.props.subtitle).toBe('Archived Dec 30, 2026');
        row!.props.onPress();
        expect(spies.dispatched).toHaveBeenCalledWith('p1');
        // No answer: what the phone holds stays, and the line says so.
        act(() => current.becomes({ failed: true }));
        expect(textOf(byId('erden-offline')[0]!)).toMatch(/^Offline\. Updated Dec 30/);
        expect(byId('erden-project-p1')).toHaveLength(1);
    });

    it('says when the archived ones weren’t read, or when the older of the two reads was', async () => {
        const archived = held<ErdenProjectSummary[]>({ failed: true });
        copies = { list: (old?: boolean) => (old === true ? archived : read([project()])) };
        drawn(h(ErdenScreen));
        expect(byId('erden-project-p1')).toHaveLength(1);
        expect(byId('erden-updated')).toHaveLength(0);
        await act(async () => byId('erden-failed')[0]!.props.action.onPress());
        expect(archived.refresh).toHaveBeenCalledTimes(1);
        act(() => archived.becomes({ value: [], failed: false, fetchedAt: READ_AT - 864e5 }));
        expect(textOf(byId('erden-updated')[0]!)).toMatch(/^Updated Dec 29/);
        act(() => archived.becomes({ failed: true }));
        expect(textOf(byId('erden-offline')[0]!)).toMatch(/^Offline\. Updated Dec 29/);
    });

    it('shows nothing the phone kept once the flag is off, and a start opens Home', () => {
        flags = [];
        const list = vi.fn(() => read([project()]));
        copies = { list };
        drawn(h(ErdenScreen));
        expect(byId('erden-off')).toHaveLength(1);
        expect(byId('erden-screen')).toHaveLength(0);
        expect(list).not.toHaveBeenCalled();
        const start = (kept: string, on: boolean) => {
            const values = new Map([[LAST_SCREEN_KEY, kept]]);
            dropKeptOff(
                { get: (key) => values.get(key), set: (key, value) => void values.set(key, value) },
                { dashboards: true, erden: on },
            );
            return values.get(LAST_SCREEN_KEY);
        };
        expect(start('Erden', false)).toBe('Home');
        expect(start('Erden/p1', false)).toBe('Home');
        expect(start('Erden', true)).toBe('Erden');
        expect(start('Dashboards', false)).toBe('Dashboards');
    });

    it('reads a refused list again from the copy the store still has', async () => {
        // The store keeps the list that was refused itself, and hands out the same one.
        const refused = held<ErdenProjectSummary[]>({ gone: true });
        copies = { list: (old?: boolean) => (old === true ? read([]) : refused) };
        drawn(h(ErdenScreen));
        await act(async () => byId('erden-failed')[0]!.props.action.onPress());
        expect(refused.refresh).toHaveBeenCalledTimes(1);
    });

    it('says what a project is when there is none, and starts with a new copy after a refused one', async () => {
        const list = vi.fn((archived?: boolean) => (archived === true ? read([]) : held({ gone: true })));
        copies = { list };
        drawn(h(ErdenScreen));
        expect(byId('erden-empty')).toHaveLength(0);
        list.mockImplementation(() => read([]) as never);
        await act(async () => byId('erden-failed')[0]!.props.action.onPress());
        expect(byId('erden-empty')).toHaveLength(1);
    });
});
