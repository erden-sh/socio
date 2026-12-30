import { createElement as h, Fragment, type ReactElement, type ReactNode, useImperativeHandle } from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ErdenProject, ErdenProjectSummary, ErdenProjectWords, ErdenWords } from '@socio/shared/erden/api';

import { dropKeptErden, LAST_SCREEN_KEY } from '../../src/shell/last-screen';
import type { BoundedItem, BoundedItemState } from '../../src/sync/bounded-kind';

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
    listed: vi.fn(),
    inset: vi.fn(),
    kept: vi.fn(),
}));
let language = 'en-US';
let copies: Record<string, unknown> = {};
let flags: string[] = [];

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
    AccessibilityInfo: { sendAccessibilityEvent: spies.focused },
    Platform: { OS: 'ios' },
}));
vi.mock('react-native-reanimated', () => ({ useReducedMotion: () => true }));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ bottom: 83 }) }));
vi.mock('@legendapp/list/react-native', () => ({
    LegendList: (props: {
        ref: never;
        data: readonly unknown[];
        ListHeaderComponent: ReactNode;
        renderItem: (row: { item: unknown }) => ReactNode;
    }) => {
        spies.listed(props);
        useImperativeHandle(
            props.ref,
            () =>
                ({
                    scrollToIndex: async (to: unknown) => spies.scrolled(to),
                    reportContentInset: spies.inset,
                }) as never,
        );
        return h(
            Fragment,
            null,
            props.ListHeaderComponent,
            props.data.map((item, index) => h(Fragment, { key: index }, props.renderItem({ item }))),
        );
    },
}));
vi.mock('@react-navigation/native', () => ({ useNavigation: () => ({ dispatch: spies.dispatched }) }));
vi.mock('../../src/ui', () => ({
    ...hosts('AppSymbol', 'Banner', 'GroupedCard', 'Screen', 'Text'),
    usePullToRefresh: () => null,
}));
vi.mock('../../src/ui/empty-state', () => ({ ...hosts('EmptyState'), useWayBack: () => null }));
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
        useWorkspaceScope: () => ({ erdenProjects: copies }),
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
    files: {},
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
const openProject = () => drawn(h(ErdenProjectScreen, { route: { params: { id: 'p1' } } } as never));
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
        expect(spies.scrolled).toHaveBeenCalledWith({ index: 0, animated: false, viewOffset: 108, viewPosition: 0 });
        // The list knows the space the bars take, so it doesn't stop short of a word near either end.
        expect(spies.listed).toHaveBeenLastCalledWith(expect.objectContaining({ contentInsetStartAdjustment: 100 }));
        expect(spies.inset).toHaveBeenLastCalledWith({ bottom: 83 });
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
        act(() => now.becomes({ value: project({ revision: 4 }), fetchedAt: READ_AT + 864e5 }));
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
        expect(spies.scrolled).toHaveBeenCalledWith(expect.objectContaining({ index: 0 }));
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

    it('says when the words take too long, couldn’t be read, or the project is gone, and reads again', async () => {
        copies = { project: () => read(project()), words: () => read(said(null)) };
        openProject();
        expect(byId('erden-words-too-long')).toHaveLength(1);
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
            dropKeptErden({ get: (key) => values.get(key), set: (key, value) => void values.set(key, value) }, on);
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
