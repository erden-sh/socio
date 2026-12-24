import { createElement as h, type ReactNode } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createFixtureBroker, fixtureAnswers } from '../../src/factory/dev/fixture-broker';
import { readSessions } from '../../src/net/factory/sessions';

// An interactive session's screen (board S2) and its tool details (S5), drawn against the fixture
// broker: the transcript's messages and tool rows, a tap opening the details with the row's key, the
// sheet's diff, output and failure, and the reply box. Socio's components and the list are stood in
// for by plain elements.

const NOW = Date.UTC(2026, 11, 24, 9, 41);
const broker = createFixtureBroker(() => NOW);
const sessions = readSessions(fixtureAnswers(NOW).sessions);
const navigate = vi.fn();
const goBack = vi.fn();
const share = vi.fn((_content: unknown) => Promise.resolve({ action: 'sharedAction' }));
const bar: { last: { title: string; edge?: string; titleView?: { element: () => ReactNode } } | null } = { last: null };
const sessionState: { value: unknown } = { value: { kind: 'ready', list: sessions } };

vi.mock('../../src/factory/connection', () => ({ useConnection: () => broker }));
vi.mock('../../src/factory/use-sessions', () => ({
    useSessions: () => ({ state: sessionState.value, refresh: () => Promise.resolve() }),
}));
vi.mock('@react-navigation/native', () => ({ useNavigation: () => ({ navigate, goBack }) }));
vi.mock('../../src/navigation/native-bar', () => ({
    useNativeBar: (options: typeof bar.last) => {
        bar.last = options;
    },
}));
vi.mock('../../src/navigation/bar-inset', () => ({ useBarInset: () => 0 }));
vi.mock('../../src/theme/native-colors', () => ({ useToneColor: () => '#00aa00' }));
vi.mock('expo-clipboard', () => ({ setStringAsync: () => Promise.resolve(true) }));
vi.mock('react-native-safe-area-context', () => ({
    useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));
vi.mock('react-native', () => ({
    View: (props: Record<string, unknown>) => h('view', props),
    ActivityIndicator: () => h('spinner'),
    Platform: { OS: 'ios' },
    Share: { share: (content: unknown) => share(content) },
}));
vi.mock('@legendapp/list/keyboard', () => ({
    KeyboardAwareLegendList: ({
        data,
        renderItem,
        keyExtractor,
        ListHeaderComponent,
        ListFooterComponent,
    }: {
        data: readonly unknown[];
        renderItem: (info: { item: unknown }) => ReactNode;
        keyExtractor: (item: unknown) => string;
        ListHeaderComponent: ReactNode;
        ListFooterComponent: ReactNode;
    }) =>
        h(
            'list',
            null,
            ListHeaderComponent,
            ...data.map((item) => h('row', { key: keyExtractor(item) }, renderItem({ item }))),
            ListFooterComponent,
        ),
}));
vi.mock('../../src/ui', () => ({
    AppSymbol: ({ name }: { name: string }) => h('icon', { name }),
    Banner: ({ children, tone }: { children: ReactNode; tone: string }) => h('banner', { tone }, children),
    Text: ({ children }: { children: ReactNode }) => h('text', null, children),
    Screen: ({ children }: { children: ReactNode }) => h('screen', null, children),
    keyboardScroll: () => ({}),
    usePullToRefresh: () => undefined,
}));
vi.mock('../../src/factory/phone-ui', () => ({
    TapRow: ({
        children,
        label,
        onPress,
        testID,
    }: {
        children: ReactNode;
        label: string;
        onPress: () => void;
        testID: string;
    }) => h('tap-row', { label, onPress, testID }, children),
    FactoryButton: ({ label, onPress, testID }: { label: string; onPress: () => void; testID?: string }) =>
        h('button', { label, onPress, testID }),
    FactoryComposer: ({ label, placeholder, sendLabel }: { label: string; placeholder: string; sendLabel: string }) =>
        h('composer', { label, placeholder, sendLabel }),
    TapTitle: ({ children, label, onPress }: { children: ReactNode; label: string; onPress: (() => void) | null }) =>
        h('title', { label, onPress }, children),
    WorkingLine: ({ text }: { text: string }) => h('working', { text }),
    WideBox: ({ children, testID }: { children: ReactNode; testID?: string }) => h('wide', { testID }, children),
}));
vi.mock('../../src/factory/sheet-parts', () => ({
    SheetBody: ({ children, testID }: { children: ReactNode; testID: string }) => h('sheet', { testID }, children),
    SheetHead: ({ title, subtitle }: { title: string; subtitle: string }) => h('head', { title, subtitle }),
}));

const { LiveSessionScreen } = await import('../../src/factory/live-session-screen');

async function render(element: ReturnType<typeof h>): Promise<ReactTestRenderer> {
    let tree!: ReactTestRenderer;
    await act(async () => {
        tree = create(element);
        // The transcript's first read lands.
        await new Promise((resolve) => setTimeout(resolve, 10));
    });
    return tree;
}

/** Every text drawn, joined: nested Text included. */
const words = (tree: ReactTestRenderer) =>
    tree.root
        .findAll((node) => (node.type as unknown) === 'text')
        .map((node) =>
            [node.props.children]
                .flat()
                .filter((part) => typeof part === 'string')
                .join(''),
        )
        .join('\n');
const toolRows = (tree: ReactTestRenderer) => tree.root.findAll((node) => (node.type as unknown) === 'tap-row');

describe("an interactive session's screen", () => {
    beforeEach(() => {
        navigate.mockClear();
        sessionState.value = { kind: 'ready', list: sessions };
    });

    it("shows its transcript: the person's and the model's messages and the tool rows between them", async () => {
        const tree = await render(h(LiveSessionScreen, { route: { params: { id: 's-1' } } } as never));
        const shown = words(tree);
        expect(shown).toContain('Add the new app icon to the build and check it on the home screen.');
        expect(shown).toContain('Merge #245 now, or wait for the TestFlight build?');
        expect(toolRows(tree).map((row) => row.props.label as string)).toEqual([
            'Ran 3 commands, pnpm icon:render --pose rest · 1 min',
            'Read a file, app.config.ts',
            'Edited 2 files, 7 lines added, 1 removed, app.config.ts, README.md',
            'Ran a command, pnpm gate · 4 s · 1 failed',
        ]);
        const composer = tree.root.find((node) => (node.type as unknown) === 'composer');
        expect(composer.props).toEqual({ label: 'Reply', placeholder: 'Reply or steer…', sendLabel: 'Send reply' });
        // It needs you, so it isn't working: no working line.
        expect(tree.root.findAll((node) => (node.type as unknown) === 'working')).toHaveLength(0);
    });

    it('says a session that ended has ended, and keeps no reply box', async () => {
        sessionState.value = { kind: 'ready', list: { ...sessions, sessions: [] } };
        const tree = await render(h(LiveSessionScreen, { route: { params: { id: 's-1' } } } as never));
        const banners = tree.root.findAll((node) => (node.type as unknown) === 'banner');
        expect(banners.map((node) => node.props.children)).toEqual(['This session has ended.']);
        expect(tree.root.findAll((node) => (node.type as unknown) === 'composer')).toHaveLength(0);
    });
});

describe("the session's bar and working line", () => {
    it('shows its name with its state and account', async () => {
        sessionState.value = { kind: 'ready', list: sessions };
        await render(h(LiveSessionScreen, { route: { params: { id: 's-1' } } } as never));
        expect(bar.last?.title).toBe('factory-app');
        expect(bar.last).toMatchObject({ edge: 'hard' });
        const title = await render(h(() => bar.last?.titleView?.element() ?? null));
        const tap = title.root.find((node) => (node.type as unknown) === 'title');
        expect(tap.props.label).toBe('factory-app, Waiting on you · Claude main');
        expect(tap.props.onPress).toBe(null);
    });

    it('says how long it has worked while the broker says it works', async () => {
        sessionState.value = { kind: 'ready', list: sessions };
        const tree = await render(h(LiveSessionScreen, { route: { params: { id: 's-2' } } } as never));
        const line = tree.root.find((node) => (node.type as unknown) === 'working');
        expect(line.props.text).toMatch(/^Working · \d+ (s|min|h)$/);
        // A working session takes no reply from the phone in the fixtures.
        expect(tree.root.findAll((node) => (node.type as unknown) === 'composer')).toHaveLength(0);
    });
});
