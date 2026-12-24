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
const { ToolDetailsSheet } = await import('../../src/factory/tool-details-sheet');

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

    it('opens a tool row as its details, by the session and the row', async () => {
        const tree = await render(h(LiveSessionScreen, { route: { params: { id: 's-1' } } } as never));
        const edit = toolRows(tree)[2]!;
        act(() => (edit.props.onPress as () => void)());
        expect(navigate).toHaveBeenCalledWith('ToolDetails', {
            session: 's-1',
            group: (edit.props.testID as string).replace('transcript-tools:', ''),
        });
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
    it('shows its name with its state and account, and the title opens its info', async () => {
        sessionState.value = { kind: 'ready', list: sessions };
        await render(h(LiveSessionScreen, { route: { params: { id: 's-1' } } } as never));
        expect(bar.last?.title).toBe('factory-app');
        expect(bar.last).toMatchObject({ edge: 'hard' });
        const title = await render(h(() => bar.last?.titleView?.element() ?? null));
        const tap = title.root.find((node) => (node.type as unknown) === 'title');
        expect(tap.props.label).toBe('factory-app, Waiting on you · Claude main');
        act(() => (tap.props.onPress as () => void)());
        expect(navigate).toHaveBeenCalledWith('SessionInfo', { session: 's-1' });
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

describe('a run of tool calls, in its sheet', () => {
    it("shows each edit's diff with its counts, and a failed command's output in the failure's look", async () => {
        const screen = await render(h(LiveSessionScreen, { route: { params: { id: 's-1' } } } as never));
        const key = (row: number) => (toolRows(screen)[row]!.props.testID as string).replace('transcript-tools:', '');
        const edits = await render(
            h(ToolDetailsSheet, { route: { params: { session: 's-1', group: key(2) } } } as never),
        );
        expect(words(edits)).toContain('Edited 2 files');
        expect(words(edits)).toMatch(/\+7 −1 · .+ ago/);
        // Paths read from the folder the sheet's files share; the broker sends no session folder.
        expect(words(edits)).toContain('app.config.ts');
        expect(words(edits)).toContain('assets/README.md');
        expect(words(edits)).not.toContain('/home/ada/code/web');
        const button = (tree: ReactTestRenderer, testID: string) =>
            tree.root.find((node) => (node.type as unknown) === 'button' && node.props.testID === testID);
        act(() => (button(edits, 'tool-details-close').props.onPress as () => void)());
        expect(goBack).toHaveBeenCalled();
        act(() => (button(edits, 'tool-details-share').props.onPress as () => void)());
        expect(share).toHaveBeenCalledWith({
            message: expect.stringContaining(
                'app.config.ts\n    slug: "example",\n-   icon: "./assets/placeholder.png",',
            ),
        });
        expect(words(edits)).toContain('+   icon: "./assets/icon.png",');
        expect(words(edits)).toContain('-   icon: "./assets/placeholder.png",');

        const gate = await render(
            h(ToolDetailsSheet, { route: { params: { session: 's-1', group: key(3) } } } as never),
        );
        expect(words(gate)).toContain('Failed');
        expect(words(gate)).toContain('$ pnpm gate');
        expect(words(gate)).toContain('1 failed, 412 passed');
        const labels = gate.root.findAll((node) => (node.type as unknown) === 'button').map((node) => node.props.label);
        expect(labels).toContain('Copy');
    });

    it('says when the run is no longer there', async () => {
        const sheet = await render(
            h(ToolDetailsSheet, { route: { params: { session: 's-1', group: 'gone' } } } as never),
        );
        expect(words(sheet)).toContain('no longer');
    });
});
