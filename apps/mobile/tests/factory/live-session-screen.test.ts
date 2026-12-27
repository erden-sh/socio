import { createElement as h, type ReactNode } from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createFixtureBroker, fixtureAnswers } from '../../src/factory/dev/fixture-broker';
import { readSessions } from '../../src/net/factory/sessions';
import type { BrokerConnection } from '../../src/net/factory/waiting';

// An interactive session's screen (board S2) and its tool details (S5), drawn against the fixture
// broker: the transcript's messages and tool rows, a tap opening the details with the row's key, the
// sheet's diff, output and failure, and the reply box. Socio's components and the list are stood in
// for by plain elements.

const NOW = Date.UTC(2026, 11, 24, 9, 41);
const fixture = createFixtureBroker(() => NOW);
/** The fixture broker, recording each request, answering some itself (`answer`), and sending signals. */
const calls: { url: string; method: string; body: string }[] = [];
const signals = new Set<(change: { type: string; task: string | null }) => void>();
const answer: { fn: ((url: URL) => unknown) | null } = { fn: null };
/** A new connection per test: the screens share one transcript reader per connection and session. */
const makeBroker = (): BrokerConnection => {
    // Its own fixture broker, so the pictures a test uploads start from none.
    const base = createFixtureBroker(() => NOW);
    return {
        ...fixture,
        fetch: (input, init) => {
            calls.push({ url: input, method: init?.method ?? 'GET', body: String(init?.body ?? '') });
            const own = answer.fn?.(new URL(input));
            if (own instanceof Error) {
                return Promise.reject(own);
            }
            if (own instanceof Response) {
                return Promise.resolve(own);
            }
            if (own instanceof Promise) {
                return own as Promise<Response>;
            }
            return own === undefined ? base.fetch(input, init) : Promise.resolve(Response.json(own));
        },
        changes: (listener) => {
            signals.add(listener);
            return () => signals.delete(listener);
        },
    };
};
const current = { broker: makeBroker() };
/** A clean slate: a new connection, no requests or signal listeners, the fixture's own answers. */
function fresh() {
    current.broker = makeBroker();
    calls.length = 0;
    signals.clear();
    answer.fn = null;
    refreshSessions.mockClear();
}
/** A fixture session's transcript answer, to answer with changes. */
const transcriptOf = (session: string) => fixtureAnswers(NOW).transcripts[session] as Record<string, unknown>;
const transcriptReads = () =>
    calls.filter((call) => call.url.includes('/api/session/transcript')).map((call) => call.url.split('?')[1]);
const refreshSessions = vi.fn(() => Promise.resolve());
const pull: { refresh: (() => Promise<void>) | null } = { refresh: null };
const list: { props: Record<string, unknown> } = { props: {} };
const sessions = readSessions(fixtureAnswers(NOW).sessions);
const navigate = vi.fn();
const openURL = vi.fn((_url: string) => Promise.resolve(true));
const goBack = vi.fn();
const share = vi.fn((_content: unknown) => Promise.resolve({ action: 'sharedAction' }));
const bar: {
    last: {
        title: string;
        edge?: string;
        titleView?: { element: () => ReactNode };
        right?: readonly { id: string; symbol?: string; icon?: string; label: string; onPress: () => void }[];
    } | null;
} = { last: null };
const sessionState: { value: unknown } = { value: { kind: 'ready', list: sessions } };

vi.mock('../../src/factory/connection', () => ({ useConnection: () => current.broker }));
vi.mock('../../src/factory/use-sessions', () => ({
    useSessions: () => ({ state: sessionState.value, refresh: refreshSessions }),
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
vi.mock('react-native-keyboard-controller', () => ({
    KeyboardStickyView: ({ children }: { children: ReactNode }) => h('sticky', null, children),
}));
vi.mock('react-native-safe-area-context', () => ({
    useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));
vi.mock('react-native', () => ({
    View: (props: Record<string, unknown>) => h('view', props),
    ActivityIndicator: () => h('spinner'),
    Platform: { OS: 'ios' },
    Share: { share: (content: unknown) => share(content) },
    Linking: { openURL: (url: string) => openURL(url) },
}));
// Socio's chat renderer, stood in for by its text (with what it was given), so the rows' words read as before.
// A picture row reads through expo-image: stood in for by its row (transcript-image.test.ts draws it).
vi.mock('../../src/factory/transcript-image', () => ({
    TranscriptImageRow: ({ row, session }: { row: { key: string }; session: string }) =>
        h('picture', { row, session, testID: `transcript-image:${row.key}` }),
}));
vi.mock('../../src/screens/chat-markdown', () => ({
    MarkdownView: ({ markdown, ...rest }: { markdown: string }) => h('text', { ...rest, markdown, md: true }, markdown),
}));
vi.mock('@legendapp/list/keyboard', () => ({
    // The list's own props are kept, so a test can scroll it, reach its start, and see what it follows.
    KeyboardAwareLegendList: (props: {
        data: readonly unknown[];
        renderItem: (info: { item: unknown }) => ReactNode;
        keyExtractor: (item: unknown) => string;
        ListHeaderComponent: ReactNode;
        ListFooterComponent?: ReactNode;
    }) => {
        list.props = props;
        return h(
            'list',
            null,
            props.ListHeaderComponent,
            ...props.data.map((item) => h('row', { key: props.keyExtractor(item) }, props.renderItem({ item }))),
            props.ListFooterComponent ?? null,
        );
    },
}));
vi.mock('../../src/ui', () => ({
    AppSymbol: ({ name }: { name: string }) => h('icon', { name }),
    Banner: ({ children, tone }: { children: ReactNode; tone: string }) => h('banner', { tone }, children),
    Text: ({ children, tone }: { children: ReactNode; tone?: string }) => h('text', { tone }, children),
    Screen: ({ children }: { children: ReactNode }) => h('screen', null, children),
    keyboardScroll: () => ({}),
    usePullToRefresh: (refresh: () => Promise<void>) => {
        pull.refresh = refresh;
        return undefined;
    },
}));
vi.mock('../../src/factory/phone-ui', () => ({
    FactoryCard: ({ children, testID }: { children: ReactNode; testID?: string }) =>
        h('factory-card', { testID }, children),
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
    FactoryButton: ({
        label,
        onPress,
        testID,
        disabled,
    }: {
        label: string;
        onPress: () => void;
        testID?: string;
        disabled?: boolean;
    }) => h('button', { label, onPress, testID, disabled }),
    FactoryField: (props: { value: string; onChangeText: (text: string) => void; testID?: string }) =>
        h('field', props),
    FactoryComposer: (props: {
        label: string;
        placeholder: string;
        sendLabel: string;
        value: string;
        onChangeText: (text: string) => void;
        onSend: () => void;
    }) => h('composer', props),
    TapTitle: ({ children, label, onPress }: { children: ReactNode; label: string; onPress: (() => void) | null }) =>
        h('title', { label, onPress }, children),
    WorkingLine: ({ text }: { text: string }) => h('working', { text }),
    ComposerPlus: ({ disabled }: { disabled?: boolean }) => h('plus', { disabled }),
    AttachmentChip: (props: Record<string, unknown>) => h('chip', props),
    WideBox: ({ children, testID }: { children: ReactNode; testID?: string }) => h('wide', { testID }, children),
    CommandText: ({ command }: { command: string }) => h('text', null, command),
}));
/** What the + gives next: the picker's or the clipboard's picture, prepared (attach-image.ts). */
const picked: { result: unknown; sources: string[] } = { result: null, sources: [] };
vi.mock('../../src/factory/attach-image', () => ({
    pickPhoto: () => {
        picked.sources.push('photos');
        return Promise.resolve(picked.result);
    },
    pastePhoto: () => {
        picked.sources.push('paste');
        return Promise.resolve(picked.result);
    },
}));
vi.mock('../../src/screens/action-menu', () => ({
    ActionMenu: (props: { children: ReactNode }) => h('menu', props, props.children),
}));
vi.mock('../../src/factory/sheet-parts', () => ({
    SheetBody: ({ children, testID }: { children: ReactNode; testID: string }) => h('sheet', { testID }, children),
    SheetHead: ({ title, subtitle }: { title: string; subtitle: string }) => h('head', { title, subtitle }),
}));

const { LiveSessionScreen, freshest, transcriptStates } = await import('../../src/factory/live-session-screen');
const { failureNotes } = await import('../../src/factory/failure-view');
const { forgetReplies, rememberReply } = await import('../../src/factory/reply-memory');
const { NO_PREVIEW } = await import('../../src/factory/undelivered-replies');
const { ToolDetailsSheet } = await import('../../src/factory/tool-details-sheet');
const { CHANGE_DELAY_MS } = await import('../../src/net/factory/resource');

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
        fresh();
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
            'Read a file, icon.png',
            'Ran a command, pnpm gate · 4 s · 1 failed',
        ]);
        // The picture the Read returned, under its card, reading this session's pictures (socio-plugins#284).
        const pictures = tree.root.findAll((node) => (node.type as unknown) === 'picture');
        expect(pictures.map((node) => [node.props.session, (node.props.row as { who: string }).who])).toEqual([
            ['s-1', 'tool'],
        ]);
        const composer = tree.root.find((node) => (node.type as unknown) === 'composer');
        expect(composer.props).toMatchObject({
            label: 'Reply',
            placeholder: 'Reply or steer…',
            sendLabel: 'Send reply',
        });
        // The reply rides the keyboard under the list, not in it: growing, it can't push Send out of view.
        expect(
            tree.root.find((node) => (node.type as unknown) === 'sticky').findAll((node) => node === composer),
        ).toHaveLength(1);
        // It needs you, so it isn't working: no working line.
        expect(tree.root.findAll((node) => (node.type as unknown) === 'working')).toHaveLength(0);
    });

    it('never opens blank: a placeholder shows until the first read lands, then the transcript', async () => {
        let tree!: ReactTestRenderer;
        act(() => {
            tree = create(h(LiveSessionScreen, { route: { params: { id: 's-1' } } } as never));
        });
        const reading = () =>
            tree.root.findAll((node) => typeof node.type === 'string' && node.props.testID === 'live-session-reading');
        expect(reading()).toHaveLength(1);
        expect(words(tree)).toContain('Reading the transcript…');
        await act(async () => {
            await new Promise((resolve) => setTimeout(resolve, 10));
        });
        expect(reading()).toHaveLength(0);
        expect(words(tree)).toContain('Merge #245 now, or wait for the TestFlight build?');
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

    it('says a session that ended has ended, over the transcript and not in it, and keeps no reply box', async () => {
        sessionState.value = { kind: 'ready', list: { ...sessions, sessions: [] } };
        const tree = await render(h(LiveSessionScreen, { route: { params: { id: 's-1' } } } as never));
        const status = tree.root.find((node) => node.props.testID === 'live-session-status');
        const banners = status.findAll((node) => (node.type as unknown) === 'banner');
        expect(banners.map((node) => node.props.children)).toEqual(['This session has ended.']);
        const inList = tree.root.find((node) => (node.type as unknown) === 'list');
        expect(inList.findAll((node) => (node.type as unknown) === 'banner')).toHaveLength(0);
        expect(tree.root.findAll((node) => (node.type as unknown) === 'composer')).toHaveLength(0);
    });
});

describe("the session's bar and working line", () => {
    it('shows its name with its state and account, and the title opens its info', async () => {
        sessionState.value = { kind: 'ready', list: sessions };
        await render(h(LiveSessionScreen, { route: { params: { id: 's-1' } } } as never));
        expect(bar.last?.title).toBe('factory-app');
        // The route's blurred bar instead of a hard edge set after the push (socio-223).
        expect(bar.last?.edge).toBeUndefined();
        const title = await render(h(() => bar.last?.titleView?.element() ?? null));
        const tap = title.root.find((node) => (node.type as unknown) === 'title');
        // Waiting on you says what for (socio-230): its request the waiting list holds, in the account's place.
        expect(tap.props.label).toBe('factory-app, Waiting on you: Push 2 commits to main');
        act(() => (tap.props.onPress as () => void)());
        expect(navigate).toHaveBeenCalledWith('SessionInfo', { session: 's-1' });
    });

    it('has (i) at its end opening its info, and no ⋯: no actions for an interactive session (board S2)', async () => {
        sessionState.value = { kind: 'ready', list: sessions };
        await render(h(LiveSessionScreen, { route: { params: { id: 's-1' } } } as never));
        expect(bar.last?.right?.map((item) => [item.id, item.symbol, item.icon, item.label])).toEqual([
            ['live-session-info', 'info.circle', 'info', 'Details'],
        ]);
        navigate.mockClear();
        act(() => bar.last?.right?.[0]?.onPress());
        expect(navigate).toHaveBeenCalledWith('SessionInfo', { session: 's-1' });
    });

    it('has no (i) while the session is not in the list', async () => {
        sessionState.value = { kind: 'ready', list: { ...sessions, sessions: [] } };
        await render(h(LiveSessionScreen, { route: { params: { id: 's-1' } } } as never));
        expect(bar.last?.right).toEqual([]);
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
    beforeEach(() => {
        fresh();
        sessionState.value = { kind: 'ready', list: sessions };
    });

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
                'app.config.ts +3 −1\n    slug: "example",\n-   icon: "./assets/placeholder.png",',
            ),
        });
        expect(words(edits)).toContain('+   icon: "./assets/icon.png",');
        expect(words(edits)).toContain('-   icon: "./assets/placeholder.png",');

        const gate = await render(
            h(ToolDetailsSheet, { route: { params: { session: 's-1', group: key(4) } } } as never),
        );
        expect(words(gate)).toContain('Failed');
        expect(words(gate)).toContain('$ pnpm gate');
        expect(words(gate)).toContain('1 failed, 412 passed');
        const labels = gate.root.findAll((node) => (node.type as unknown) === 'button').map((node) => node.props.label);
        expect(labels).toContain('Copy');
    });

    it("draws a failed output in the failure's look, and a successful one plainly", async () => {
        const screen = await render(h(LiveSessionScreen, { route: { params: { id: 's-1' } } } as never));
        const key = (row: number) => (toolRows(screen)[row]!.props.testID as string).replace('transcript-tools:', '');
        /** The output's text and the box around it. */
        const output = (tree: ReactTestRenderer, text: string) => {
            const node = tree.root.find(
                (each) => (each.type as unknown) === 'text' && String(each.props.children).includes(text),
            );
            let box = node.parent;
            while (box !== null && typeof box.props.className !== 'string') {
                box = box.parent;
            }
            return { tone: node.props.tone as string, box: String(box?.props.className ?? '') };
        };
        const gate = await render(
            h(ToolDetailsSheet, { route: { params: { session: 's-1', group: key(4) } } } as never),
        );
        const failed = output(gate, '1 failed, 412 passed');
        expect(failed.tone).toBe('destructive');
        expect(failed.box).toContain('border-destructive');
        expect(failed.box).toContain('bg-tone-rose-tint');
        const commands = await render(
            h(ToolDetailsSheet, { route: { params: { session: 's-1', group: key(0) } } } as never),
        );
        // The command's result, not its input: a result drawn as a failure would show here (Sol r2 on #457).
        const fine = output(commands, 'Rendered assets/icon.png (1024 × 1024)');
        expect(fine.tone).toBe('default');
        expect(fine.box).toBe('rounded-xl bg-muted px-3 py-2');
    });

    it('keeps what it read and says a later read failed', async () => {
        const screen = await render(h(LiveSessionScreen, { route: { params: { id: 's-1' } } } as never));
        const key = (toolRows(screen)[2]!.props.testID as string).replace('transcript-tools:', '');
        const sheet = await render(h(ToolDetailsSheet, { route: { params: { session: 's-1', group: key } } } as never));
        expect(sheet.root.findAll((node) => (node.type as unknown) === 'banner')).toHaveLength(0);
        answer.fn = (url) =>
            url.pathname === '/api/session/transcript' ? new TypeError('Network request failed') : undefined;
        await act(async () => {
            await pull.refresh?.();
        });
        const banners = sheet.root.findAll((node) => (node.type as unknown) === 'banner');
        expect(banners).toHaveLength(1);
        expect(String(banners[0]?.props.children)).toMatch(/offline|reach/i);
        expect(words(sheet)).toContain('assets/README.md');
    });

    it('says when the run is no longer there', async () => {
        const sheet = await render(
            h(ToolDetailsSheet, { route: { params: { session: 's-1', group: 'gone' } } } as never),
        );
        expect(words(sheet)).toContain('no longer');
    });
});

describe('what the screen does when the person acts, or the broker signals', () => {
    beforeEach(() => {
        fresh();
        sessionState.value = { kind: 'ready', list: sessions };
    });

    it('reads the sessions and what came since on pull to refresh', async () => {
        await render(h(LiveSessionScreen, { route: { params: { id: 's-1' } } } as never));
        const before = transcriptReads().length;
        await act(async () => {
            await pull.refresh?.();
        });
        expect(refreshSessions).toHaveBeenCalledTimes(1);
        expect(transcriptReads().length).toBe(before + 1);
        expect(transcriptReads().at(-1)).toMatch(/^id=s-1&after=/);
    });

    it('reads once when each answer says a new since, and not again because of it (factory-319)', async () => {
        // The fixture broker on a phone counts since from its clock, so each answer's since is new; the
        // transcript's since used to start another read, in a loop that starved the JS thread.
        let answered = 0;
        answer.fn = (url) => {
            if (url.pathname !== '/api/session/transcript') {
                return undefined;
            }
            answered += 1;
            return { ...transcriptOf('s-4'), since: NOW - 7_200_000 + answered, now: NOW + answered };
        };
        await render(h(LiveSessionScreen, { route: { params: { id: 's-4' } } } as never));
        await act(async () => {
            await new Promise((resolve) => setTimeout(resolve, 50));
        });
        expect(transcriptReads()).toEqual(['id=s-4']);
    });

    it('sends a reply, says it was handed over, and reads the session again', async () => {
        const tree = await render(h(LiveSessionScreen, { route: { params: { id: 's-1' } } } as never));
        const composer = () => tree.root.find((node) => (node.type as unknown) === 'composer');
        act(() => (composer().props.onChangeText as (text: string) => void)('  Merge it.  '));
        expect(composer().props.value).toBe('  Merge it.  ');
        const reads = transcriptReads().length;
        await act(async () => {
            (composer().props.onSend as () => void)();
            await new Promise((resolve) => setTimeout(resolve, 10));
        });
        const sent = calls.filter((call) => call.method === 'POST');
        expect(sent.map((call) => new URL(call.url).pathname)).toEqual(['/api/session-send']);
        expect(sent[0]?.body).toContain('Merge it.');
        expect(composer().props.value).toBe('');
        const banners = tree.root.findAll((node) => (node.type as unknown) === 'banner');
        expect(banners.map((node) => node.props.children)).toContain(
            'Handed over. The session reads it when it next looks.',
        );
        expect(refreshSessions).toHaveBeenCalled();
        expect(transcriptReads().length).toBeGreaterThan(reads);
    });

    it("says why a reply wasn't delivered in plain words, and keeps the draft", async () => {
        answer.fn = (url) =>
            url.pathname === '/api/session-send'
                ? Response.json(
                      {
                          error: "not delivered: held at factory-app: needs the owner's approval in that session; it is dropped if nobody answers before the dialog expires",
                      },
                      { status: 400 },
                  )
                : undefined;
        const tree = await render(h(LiveSessionScreen, { route: { params: { id: 's-1' } } } as never));
        const composer = () => tree.root.find((node) => (node.type as unknown) === 'composer');
        act(() => (composer().props.onChangeText as (text: string) => void)('Merge it.'));
        await act(async () => {
            (composer().props.onSend as () => void)();
            await new Promise((resolve) => setTimeout(resolve, 10));
        });
        const banners = tree.root.findAll((node) => (node.type as unknown) === 'banner');
        expect(banners.map((node) => node.props.children)).toEqual([
            'Not delivered: factory-app is holding the message for an approval and drops it if nobody allows it. Your reply is still here if you want to send it again.',
        ]);
        expect(banners[0]?.props.tone).toBe('error');
        expect(composer().props.value).toBe('Merge it.');
    });

    describe('what became of a reply, as the broker answers it (socio-plugins#283)', () => {
        const sendWith = async (reply: Response) => {
            answer.fn = (url) => (url.pathname === '/api/session-send' ? reply : undefined);
            const tree = await render(h(LiveSessionScreen, { route: { params: { id: 's-1' } } } as never));
            const composer = () => tree.root.find((node) => (node.type as unknown) === 'composer');
            act(() => (composer().props.onChangeText as (text: string) => void)('Merge it.'));
            await act(async () => {
                (composer().props.onSend as () => void)();
                await new Promise((resolve) => setTimeout(resolve, 10));
            });
            const banners = tree.root.findAll((node) => (node.type as unknown) === 'banner');
            return {
                said: banners.map((node) => [node.props.tone, node.props.children]),
                draft: composer().props.value as string,
            };
        };

        for (const [name, body, said] of [
            ['delivered', { ok: true, via: 'inbox', state: 'delivered' }, 'Delivered to the session.'],
            [
                'queued by the mod while the session is busy',
                {
                    ok: true,
                    via: 'inbox',
                    state: 'queued',
                    receipt: 'taken',
                    detail: 'queued: it arrives when the session is free',
                },
                'Queued: it arrives when the session is free.',
            ],
            [
                'waiting for the mod to take it',
                {
                    ok: true,
                    via: 'inbox',
                    state: 'queued',
                    receipt: 'unconfirmed',
                    detail: 'waits behind an earlier message',
                },
                "Waiting: it may expire if the session doesn't take it within 10 minutes.",
            ],
            [
                'handed over through the socket',
                { ok: true, via: 'socket' },
                'Handed over. The session reads it when it next looks.',
            ],
            ['an answer this app does not know', { ok: true }, 'Handed over. The session reads it when it next looks.'],
        ] as const) {
            it(`says ${name} in one sentence and clears the draft`, async () => {
                const view = await sendWith(Response.json(body));
                expect(view.said).toEqual([['info', said]]);
                expect(view.draft).toBe('');
            });
        }

        it("says the session's mod turned it away, with its reason, and keeps the draft", async () => {
            const view = await sendWith(
                Response.json({ error: "not delivered: the session's mod refused it: inbox is full" }, { status: 400 }),
            );
            expect(view.said).toEqual([
                [
                    'error',
                    'Not delivered: the session turned the message away (inbox is full). Your reply is still here if you want to send it again.',
                ],
            ]);
            expect(view.draft).toBe('Merge it.');
        });
    });

    describe('a reply the broker later lists as not delivered (socio-plugins#283)', () => {
        beforeEach(() => forgetReplies());

        /** The sessions list with s-1's undelivered replies, read now on this phone's clock. */
        const listing = (undelivered: readonly { at: number; state: string }[], now = NOW, reply = true) => ({
            kind: 'ready',
            list: {
                now,
                readAt: Date.now(),
                sessions: sessions.sessions.map((entry) =>
                    entry.id === 's-1' ? { ...entry, undelivered, reply } : entry,
                ),
            },
        });
        const screen = () => h(LiveSessionScreen, { route: { params: { id: 's-1' } } } as never);
        const cardOf = (tree: ReactTestRenderer) =>
            tree.root.findAll(
                (node) => typeof node.type === 'string' && node.props.testID === 'live-session-undelivered-0',
            );
        const againOf = (tree: ReactTestRenderer) =>
            tree.root.findAll((node) => node.props.testID === 'live-session-undelivered-0-again');
        const texts = (node: ReactTestInstance) =>
            node.findAll((child) => (child.type as unknown) === 'text').map((child) => child.props.children);

        it('shows its words, when and why, and Send again puts them back in the box without sending', async () => {
            answer.fn = (url) =>
                url.pathname === '/api/session-send'
                    ? { ok: true, via: 'inbox', state: 'queued', receipt: 'unconfirmed' }
                    : undefined;
            const tree = await render(screen());
            const composer = () => tree.root.find((node) => (node.type as unknown) === 'composer');
            act(() => (composer().props.onChangeText as (text: string) => void)('Merge it.'));
            await act(async () => {
                (composer().props.onSend as () => void)();
                await new Promise((resolve) => setTimeout(resolve, 10));
            });
            expect(composer().props.value).toBe('');
            const card = () => tree.root.findAll((node) => node.props.testID === 'live-session-undelivered-0');
            expect(card()).toEqual([]);

            // The next read lists it as expired, on the broker's clock.
            sessionState.value = listing([{ at: NOW + 1000, state: 'expired' }], NOW + 60_000);
            await act(async () => {
                tree.update(screen());
                await new Promise((resolve) => setTimeout(resolve, 10));
            });
            const [shown] = card();
            expect(texts(shown!)).toEqual([
                'Not delivered · just now',
                'It expired before the session took it.',
                'Merge it.',
            ]);
            const sends = calls.filter((call) => call.url.includes('/api/session-send')).length;
            const again = shown!.find((node) => node.props.testID === 'live-session-undelivered-0-again');
            expect(again.props.label).toBe('Send again');
            act(() => (again.props.onPress as () => void)());
            expect(composer().props.value).toBe('Merge it.');
            expect(card()).toEqual([]);
            expect(calls.filter((call) => call.url.includes('/api/session-send')).length).toBe(sends);
        });

        it("holds Send again's words while a send is going, so its success doesn't clear them (Sol r1 on #503)", async () => {
            rememberReply('s-1', 'Earlier words.', 0, Date.now());
            sessionState.value = listing([{ at: NOW, state: 'expired' }]);
            const reply: { resolve: (response: Response) => void } = { resolve: () => {} };
            answer.fn = (url) =>
                url.pathname === '/api/session-send'
                    ? new Promise<Response>((resolve) => {
                          reply.resolve = resolve;
                      })
                    : undefined;
            const tree = await render(screen());
            const composer = () => tree.root.find((node) => (node.type as unknown) === 'composer');
            act(() => (composer().props.onChangeText as (text: string) => void)('New words.'));
            await act(async () => {
                (composer().props.onSend as () => void)();
                await new Promise((resolve) => setTimeout(resolve, 10));
            });
            act(() => (againOf(tree)[0]!.props.onPress as () => void)());
            expect(composer().props.value).toBe('New words.');
            expect(cardOf(tree)).toHaveLength(1);
            await act(async () => {
                reply.resolve(Response.json({ ok: true, via: 'socket' }));
                await new Promise((resolve) => setTimeout(resolve, 10));
            });
            expect(composer().props.value).toBe('Earlier words.');
            expect(cardOf(tree)).toEqual([]);
        });

        it('restores each card in turn, a second Send again as well as the first (Sol r2 on #503)', async () => {
            const at = Date.now();
            rememberReply('s-1', 'Older words.', 0, at - 60_000);
            rememberReply('s-1', 'Newer words.', 0, at);
            sessionState.value = listing([
                { at: NOW - 60_000, state: 'expired' },
                { at: NOW, state: 'refused' },
            ]);
            const tree = await render(screen());
            const composer = () => tree.root.find((node) => (node.type as unknown) === 'composer');
            const again = (index: number) =>
                tree.root.find((node) => node.props.testID === `live-session-undelivered-${index}-again`);
            act(() => (again(0).props.onPress as () => void)());
            expect(composer().props.value).toBe('Newer words.');
            act(() => (composer().props.onChangeText as (text: string) => void)(''));
            // The older card is now the only one.
            act(() => (again(0).props.onPress as () => void)());
            expect(composer().props.value).toBe('Older words.');
            expect(cardOf(tree)).toEqual([]);
        });

        it('offers Send again only while the session has a reply box (Sol r1 on #503)', async () => {
            rememberReply('s-1', 'Earlier words.', 0, Date.now());
            sessionState.value = listing([{ at: NOW, state: 'expired' }], NOW, false);
            const tree = await render(screen());
            expect(texts(cardOf(tree)[0]!)).toContain('Earlier words.');
            expect(againOf(tree)).toEqual([]);
            sessionState.value = listing([{ at: NOW, state: 'expired' }], NOW + 1, true);
            await act(async () => {
                tree.update(screen());
                await new Promise((resolve) => setTimeout(resolve, 10));
            });
            act(() => (againOf(tree)[0]!.props.onPress as () => void)());
            const composer = tree.root.find((node) => (node.type as unknown) === 'composer');
            expect(composer.props.value).toBe('Earlier words.');
        });

        it('says when and why with no words or Send again for a reply this phone did not send', async () => {
            sessionState.value = listing([{ at: NOW - 5 * 60_000, state: 'refused' }]);
            const tree = await render(h(LiveSessionScreen, { route: { params: { id: 's-1' } } } as never));
            const shown = tree.root.find((node) => node.props.testID === 'live-session-undelivered-0');
            expect(texts(shown).slice(1)).toEqual(['The session turned it away.', NO_PREVIEW]);
            expect(shown.findAll((node) => (node.type as unknown) === 'button')).toEqual([]);
        });
    });

    describe("the composer's + (board S2, socio-plugins#285)", () => {
        const PICTURE = { mediaType: 'image/jpeg', data: 'AAAA', width: 1568, height: 1176 };
        const open = async () => {
            const tree = await render(h(LiveSessionScreen, { route: { params: { id: 's-1' } } } as never));
            const composer = () => tree.root.find((node) => (node.type as unknown) === 'composer');
            const menu = () => (composer().props.leading as { props: Record<string, unknown> }).props;
            const choose = async (name: string) => {
                await act(async () => {
                    (menu().request as { onAction: (name: string) => void }).onAction(name);
                    await new Promise((resolve) => setTimeout(resolve, 10));
                });
            };
            const send = async () => {
                await act(async () => {
                    (composer().props.onSend as () => void)();
                    await new Promise((resolve) => setTimeout(resolve, 10));
                });
            };
            const chips = () => tree.root.findAll((node) => (node.type as unknown) === 'chip');
            const banners = () =>
                tree.root.findAll((node) => (node.type as unknown) === 'banner').map((node) => node.props.children);
            const posts = () =>
                calls
                    .filter((call) => call.method === 'POST')
                    .map((call) => ({
                        path: new URL(call.url).pathname,
                        body: JSON.parse(call.body) as Record<string, unknown>,
                    }));
            return { tree, composer, menu, choose, send, chips, banners, posts };
        };
        beforeEach(() => {
            picked.result = { kind: 'ready', image: PICTURE };
            picked.sources.length = 0;
        });

        it('offers Photos and Paste image, and shows a picked picture as a chip with Remove', async () => {
            const view = await open();
            expect((view.menu().request as { actions: { name: string; label: string }[] }).actions).toEqual([
                expect.objectContaining({ name: 'photos', label: 'Photos' }),
                expect.objectContaining({ name: 'paste', label: 'Paste image' }),
            ]);
            expect(view.composer().props.canSend).toBe(false);
            await view.choose('photos');
            expect(picked.sources).toEqual(['photos']);
            expect(view.chips().map((chip) => chip.props.uri)).toEqual(['data:image/jpeg;base64,AAAA']);
            expect(view.chips()[0]?.props.label).toBe('Picture 1 of 1');
            // A picture alone can be sent; nothing uploads until Send.
            expect(view.composer().props.canSend).toBe(true);
            expect(view.posts()).toEqual([]);
            act(() => (view.chips()[0]!.props.onRemove as () => void)());
            expect(view.chips()).toEqual([]);
        });

        it('uploads each picture first, then sends the words with their ids, and clears the draft', async () => {
            const view = await open();
            await view.choose('photos');
            await view.choose('paste');
            act(() => (view.composer().props.onChangeText as (text: string) => void)(' Look at these. '));
            await view.send();
            expect(view.posts()).toEqual([
                { path: '/api/session/upload', body: { session: 's-1', media_type: 'image/jpeg', data: 'AAAA' } },
                { path: '/api/session/upload', body: { session: 's-1', media_type: 'image/jpeg', data: 'AAAA' } },
                {
                    path: '/api/session-send',
                    body: {
                        session: 's-1',
                        text: 'Look at these.',
                        attachments: ['00000000000000000000000000000001', '00000000000000000000000000000002'],
                    },
                },
            ]);
            expect(view.chips()).toEqual([]);
            expect(view.composer().props.value).toBe('');
            expect(view.banners()).toEqual(['Handed over. The session reads it when it next looks.']);
        });

        it('sends a reply with no picture as before, with no attachments field', async () => {
            const view = await open();
            act(() => (view.composer().props.onChangeText as (text: string) => void)('Merge it.'));
            await view.send();
            expect(view.posts()).toEqual([{ path: '/api/session-send', body: { session: 's-1', text: 'Merge it.' } }]);
        });

        for (const [error, said] of [
            [
                'image too large to send',
                "This picture is too large to send, even made smaller. Your reply hasn't been sent.",
            ],
            [
                'this session has too many attachments; they are removed when the session ends',
                "This session already holds as many pictures as it can take. They're removed when it ends. Your reply hasn't been sent.",
            ],
        ] as const) {
            it(`says the broker's 413 "${error.slice(0, 24)}…" plainly, keeps the draft, and sends nothing`, async () => {
                answer.fn = (url) =>
                    url.pathname === '/api/session/upload' ? Response.json({ error }, { status: 413 }) : undefined;
                const view = await open();
                await view.choose('photos');
                act(() => (view.composer().props.onChangeText as (text: string) => void)('Look.'));
                await view.send();
                expect(view.banners()).toEqual([said]);
                expect(view.posts().map((post) => post.path)).toEqual(['/api/session/upload']);
                expect(view.chips()).toHaveLength(1);
                expect(view.composer().props.value).toBe('Look.');
            });
        }

        it('says a failed upload plainly and keeps the draft', async () => {
            answer.fn = (url) =>
                url.pathname === '/api/session/upload' ? Response.json({ error: 'boom' }, { status: 500 }) : undefined;
            const view = await open();
            await view.choose('photos');
            await view.send();
            expect(view.banners()).toEqual(["The picture didn't upload. Your reply hasn't been sent; try again."]);
            expect(view.chips()).toHaveLength(1);
        });

        it('sends the uploaded ids again after a failed send, without uploading twice', async () => {
            let refuse = true;
            answer.fn = (url) =>
                url.pathname === '/api/session-send' && refuse
                    ? Response.json({ error: 'not delivered: no socket' }, { status: 400 })
                    : undefined;
            const view = await open();
            await view.choose('photos');
            await view.send();
            expect(view.chips()).toHaveLength(1);
            refuse = false;
            await view.send();
            expect(view.posts().map((post) => post.path)).toEqual([
                '/api/session/upload',
                '/api/session-send',
                '/api/session-send',
            ]);
            expect(view.posts()[2]?.body.attachments).toEqual(['00000000000000000000000000000001']);
            expect(view.chips()).toEqual([]);
        });

        it('says why a picture was not added, and nothing for a canceled picker', async () => {
            const view = await open();
            picked.result = { kind: 'none' };
            await view.choose('paste');
            expect(view.banners()).toEqual(['There is no picture to paste.']);
            picked.result = { kind: 'too-large' };
            await view.choose('photos');
            expect(view.banners()).toEqual(['This picture is too large to send, even made smaller.']);
            picked.result = { kind: 'cancelled' };
            await view.choose('photos');
            expect(view.banners()).toEqual([]);
            expect(view.chips()).toEqual([]);
        });

        it('holds Send while a picture is still being prepared, then sends it with the words (Sol r1)', async () => {
            let ready: (result: unknown) => void = () => undefined;
            picked.result = new Promise((resolve) => {
                ready = resolve;
            });
            const view = await open();
            act(() => (view.composer().props.onChangeText as (text: string) => void)('Look.'));
            expect(view.composer().props.canSend).toBe(true);
            await view.choose('paste');
            expect(view.composer().props.canSend).toBe(false);
            // A Send that gets through anyway (a tap as the button turns off) sends nothing.
            await view.send();
            expect(view.posts()).toEqual([]);
            await act(async () => {
                ready({ kind: 'ready', image: PICTURE });
                await new Promise((resolve) => setTimeout(resolve, 10));
            });
            expect(view.chips()).toHaveLength(1);
            expect(view.composer().props.canSend).toBe(true);
            await view.send();
            expect(view.posts().map((post) => post.path)).toEqual(['/api/session/upload', '/api/session-send']);
            expect(view.posts()[1]?.body).toEqual({
                session: 's-1',
                text: 'Look.',
                attachments: ['00000000000000000000000000000001'],
            });
            expect(view.chips()).toEqual([]);
        });

        it('turns the + off at four pictures', async () => {
            const view = await open();
            for (let index = 0; index < 4; index++) {
                await view.choose('photos');
            }
            expect(view.chips()).toHaveLength(4);
            expect(view.menu().disabled).toBe(true);
            expect(view.chips()[3]?.props.label).toBe('Picture 4 of 4');
        });
    });

    it("shows the session's messages as Markdown, the person's in their bubble, links to the system browser only", async () => {
        const tree = await render(h(LiveSessionScreen, { route: { params: { id: 's-1' } } } as never));
        const rows = tree.root.findAll((node) => node.props.md === true);
        expect(rows.length).toBeGreaterThan(1);
        for (const row of rows) {
            expect(row.props.origin).toBe(null);
            expect(row.props.selectable).toBe(true);
        }
        const mine = rows.find((row) => row.props.markdown === 'Is #245 ready?');
        expect(mine?.props.surface).toBe('own');
        expect(rows.find((row) => row.props.surface === undefined)).toBeTruthy();
        const onLink = rows[0]!.props.onLink as (href: string) => void;
        openURL.mockClear();
        onLink('https://github.com/erden-sh/socio/pull/245');
        onLink('/issues/CB-3');
        onLink('javascript:alert(1)');
        expect(openURL.mock.calls).toEqual([['https://github.com/erden-sh/socio/pull/245']]);
    });

    it('reads earlier messages when the list nears its start', async () => {
        answer.fn = (url) =>
            url.pathname !== '/api/session/transcript'
                ? undefined
                : url.searchParams.has('before')
                  ? {
                        ...transcriptOf('s-1'),
                        items: [{ id: 'old', ts: 1, kind: 'user', text: 'An old ask', more: false }],
                        prev: null,
                        more: false,
                        reset: false,
                    }
                  : url.searchParams.has('after')
                    ? { ...transcriptOf('s-1'), items: [], prev: null }
                    : { ...transcriptOf('s-1'), prev: 'p-1' };
        const tree = await render(h(LiveSessionScreen, { route: { params: { id: 's-1' } } } as never));
        await act(async () => {
            (list.props.onStartReached as () => void)();
            await new Promise((resolve) => setTimeout(resolve, 10));
        });
        expect(transcriptReads()).toContain('id=s-1&before=p-1');
        expect(words(tree)).toContain('An old ask');
    });

    it('stops following the end once the person scrolls away, and follows again at the end', async () => {
        await render(h(LiveSessionScreen, { route: { params: { id: 's-1' } } } as never));
        expect(list.props.maintainScrollAtEnd).not.toBe(false);
        const at = (end: boolean) => ({
            nativeEvent: {
                contentOffset: { y: end ? 1000 : 0 },
                contentSize: { height: 1600 },
                layoutMeasurement: { height: 600 },
            },
        });
        act(() => {
            (list.props.onScrollBeginDrag as () => void)();
            (list.props.onScroll as (event: unknown) => void)(at(false));
            (list.props.onScrollEndDrag as (event: unknown) => void)(at(false));
        });
        expect(list.props.maintainScrollAtEnd).toBe(false);
        expect(list.props.maintainVisibleContentPosition).toBe(true);
        act(() => {
            (list.props.onScrollBeginDrag as () => void)();
            (list.props.onScroll as (event: unknown) => void)(at(true));
            (list.props.onScrollEndDrag as (event: unknown) => void)(at(true));
            // Back at the end, the scroll session closes as its momentum ends, and following comes back.
            (list.props.onMomentumScrollBegin as () => void)();
            (list.props.onMomentumScrollEnd as (event: unknown) => void)(at(true));
        });
        expect(list.props.maintainScrollAtEnd).not.toBe(false);
    });

    /** Sends each signal to the screen, lets the read delay pass, then lets any read settle. */
    async function signal(...changes: { type: string; task: string | null }[]) {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        try {
            act(() => {
                for (const listener of signals) {
                    for (const change of changes) {
                        listener(change);
                    }
                }
            });
            act(() => {
                vi.advanceTimersByTime(CHANGE_DELAY_MS);
            });
        } finally {
            vi.useRealTimers();
        }
        await act(async () => {
            await new Promise((resolve) => setTimeout(resolve, 10));
        });
    }

    it("doesn't read the transcript again for a task's signal alone (Sol r2 on #456)", async () => {
        await render(h(LiveSessionScreen, { route: { params: { id: 's-1' } } } as never));
        const reads = transcriptReads().length;
        await signal({ type: 'task', task: 't-1' });
        expect(transcriptReads().length).toBe(reads);
    });

    it("reads again shortly after a sessions' signal, once for a burst spread over time (Sol r1 on #473)", async () => {
        await render(h(LiveSessionScreen, { route: { params: { id: 's-1' } } } as never));
        const reads = transcriptReads().length;
        const burst = [
            { type: 'sessions-changed', task: null },
            { type: 'session-reply', task: null },
            { type: 'sessions-changed', task: null },
        ];
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        try {
            // Each signal in its own turn, well inside the delay of the one before, with any read let settle.
            for (const change of burst) {
                act(() => {
                    for (const listener of signals) {
                        listener(change);
                    }
                });
                await act(async () => {
                    await vi.advanceTimersByTimeAsync(CHANGE_DELAY_MS / 2);
                });
                expect(transcriptReads().length).toBe(reads);
            }
            await act(async () => {
                await vi.advanceTimersByTimeAsync(CHANGE_DELAY_MS / 2);
            });
        } finally {
            vi.useRealTimers();
        }
        await act(async () => {
            await new Promise((resolve) => setTimeout(resolve, 10));
        });
        expect(transcriptReads().length).toBe(reads + 1);
    });

    it('counts the time it has worked as it goes', async () => {
        vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
        try {
            const working = sessions.sessions.find((session) => session.id === 's-2');
            vi.setSystemTime((working?.since ?? NOW) + 12_000);
            const tree = await render(h(LiveSessionScreen, { route: { params: { id: 's-2' } } } as never));
            const line = () => tree.root.find((node) => (node.type as unknown) === 'working').props.text as string;
            expect(line()).toBe('Working · 12 s');
            act(() => {
                vi.advanceTimersByTime(3000);
            });
            expect(line()).toBe('Working · 15 s');
        } finally {
            vi.useRealTimers();
        }
    });

    it("takes the state from the transcript when it is the broker's newer answer", async () => {
        // The sessions list (read a while ago) says it works; the transcript just read says it waits on you.
        const old = { ...sessions, now: NOW - 30_000 };
        sessionState.value = { kind: 'ready', list: old };
        answer.fn = (url) =>
            url.pathname === '/api/session/transcript'
                ? { ...transcriptOf('s-2'), state: 'needs-you', since: NOW - 1000, now: NOW }
                : undefined;
        const tree = await render(h(LiveSessionScreen, { route: { params: { id: 's-2' } } } as never));
        expect(tree.root.findAll((node) => (node.type as unknown) === 'working')).toHaveLength(0);
        const title = await render(h(() => bar.last?.titleView?.element() ?? null));
        expect(title.root.find((node) => (node.type as unknown) === 'title').props.label).toMatch(/Waiting on you/);
    });
});

describe('a request the session waits on, at the end of its transcript (board S2)', () => {
    /** The fixture's waiting list, without the requests a POST /api/approve already decided. */
    const waitingAfterDecisions = () => {
        const decided = new Set(posts().map((call) => (JSON.parse(call.body) as { id: number }).id));
        const waiting = fixtureAnswers(NOW).waiting as { items: { id?: number }[] };
        return { ...waiting, items: waiting.items.filter((item) => item.id === undefined || !decided.has(item.id)) };
    };
    /** When true, every waiting read fails as if the broker were away. */
    const waitingDown = { value: false };
    beforeEach(() => {
        fresh();
        sessionState.value = { kind: 'ready', list: sessions };
        waitingDown.value = false;
        // A stateful broker: a decided request leaves the waiting list, as the real one's does.
        answer.fn = (url) =>
            url.pathname === '/api/waiting'
                ? waitingDown.value
                    ? new TypeError('Network request failed')
                    : waitingAfterDecisions()
                : undefined;
    });
    const posts = () => calls.filter((call) => call.method === 'POST');
    const reads = (path: string) =>
        calls.filter((call) => call.method === 'GET' && new URL(call.url).pathname === path);
    const button = (tree: ReactTestRenderer, testID: string) => tree.root.findByProps({ testID });
    const cards = (tree: ReactTestRenderer) =>
        tree.root
            .findAll(
                (node) =>
                    /^live-session-ask-\d+$/.test(String(node.props.testID ?? '')) && typeof node.type === 'string',
            )
            .map((node) => node.props.testID as string);
    const press = async (tree: ReactTestRenderer, testID: string) => {
        await act(async () => {
            (button(tree, testID).props.onPress as () => void)();
            await new Promise((resolve) => setTimeout(resolve, 10));
        });
    };
    /** After an answer: the transcript and the waiting list are read again, and the card is gone. */
    const answeredAndGone = async (tree: ReactTestRenderer, before: { transcript: number; waiting: number }) => {
        expect(reads('/api/session/transcript').length).toBeGreaterThan(before.transcript);
        expect(reads('/api/waiting').length).toBeGreaterThan(before.waiting);
        expect(cards(tree)).toEqual([]);
    };
    const bannerWords = (tree: ReactTestRenderer) =>
        tree.root
            .findAll((node) => (node.type as unknown) === 'banner')
            .map((node) => [node.props.children].flat().join(''));
    const counts = () => ({
        transcript: reads('/api/session/transcript').length,
        waiting: reads('/api/waiting').length,
    });

    it('shows a permission with its whole request, and denies it with the reason typed', async () => {
        const tree = await render(h(LiveSessionScreen, { route: { params: { id: 's-1' } } } as never));
        expect(words(tree)).toContain('Needs your approval');
        // Only this session's request: the question and the form are other sessions'.
        expect(cards(tree)).toEqual(['live-session-ask-42']);
        // The whole request in words, from GET /api/approval: its description, its command and its
        // folder, never the input's JSON (factory-330).
        expect(words(tree)).toContain('/home/ada/code/web');
        expect(words(tree)).toContain('Push 2 commits to main');
        expect(words(tree)).toContain('git push origin main');
        expect(words(tree)).not.toContain('"description"');
        await press(tree, 'inbox-session-ask-decide-deny');
        act(() =>
            (button(tree, 'inbox-session-ask-decide-reason').props.onChangeText as (text: string) => void)(
                'Not to main from here',
            ),
        );
        const before = counts();
        await press(tree, 'inbox-session-ask-decide-confirm');
        expect(posts().map((call) => new URL(call.url).pathname)).toEqual(['/api/approve']);
        expect(JSON.parse(posts()[0]!.body)).toEqual({ id: 42, decision: 'deny', reason: 'Not to main from here' });
        await answeredAndGone(tree, before);
    });

    it('answers a question with one tap on its choice', async () => {
        const tree = await render(h(LiveSessionScreen, { route: { params: { id: 's-3' } } } as never));
        expect(words(tree)).toContain('Needs your answer');
        expect(words(tree)).toContain('Delete the 2019 tags too?');
        const before = counts();
        await press(tree, 'session-question-0-choice-1');
        expect(JSON.parse(posts()[0]!.body)).toEqual({
            id: 43,
            decision: 'allow',
            reason: 'answered on the phone',
            answers: { 'Delete the 2019 tags too?': 'Keep them' },
        });
        await answeredAndGone(tree, before);
    });

    it('fills a form in: Send waits for its required field, then sends each field by name', async () => {
        const tree = await render(h(LiveSessionScreen, { route: { params: { id: 's-4' } } } as never));
        expect(words(tree)).toContain('Where should the index go?');
        expect(button(tree, 'session-form-send').props.disabled).toBe(true);
        act(() => (button(tree, 'session-form-folder').props.onChangeText as (text: string) => void)('docs/index'));
        await press(tree, 'session-form-rebuild-Yes');
        expect(button(tree, 'session-form-send').props.disabled).toBe(false);
        const before = counts();
        await press(tree, 'session-form-send');
        expect(JSON.parse(posts()[0]!.body)).toEqual({
            id: 44,
            decision: 'allow',
            reason: 'answered on the phone',
            answers: { folder: 'docs/index', rebuild: true },
        });
        await answeredAndGone(tree, before);
    });

    it('declines a form', async () => {
        const tree = await render(h(LiveSessionScreen, { route: { params: { id: 's-4' } } } as never));
        const before = counts();
        await press(tree, 'live-session-ask-44-decline');
        expect(JSON.parse(posts()[0]!.body)).toEqual({ id: 44, decision: 'deny', reason: 'declined on the phone' });
        await answeredAndGone(tree, before);
    });

    it('takes no second answer once the broker took one, even when the list then fails to read', async () => {
        const tree = await render(h(LiveSessionScreen, { route: { params: { id: 's-3' } } } as never));
        waitingDown.value = true;
        await press(tree, 'session-question-0-choice-1');
        // The list couldn't be read again, so the card stays: sent, and with its controls off.
        expect(cards(tree)).toEqual(['live-session-ask-43']);
        expect(words(tree)).toContain('Sent. The session takes it from here.');
        expect(button(tree, 'session-question-0-choice-0').props.disabled).toBe(true);
        expect(button(tree, 'live-session-ask-43-decline').props.disabled).toBe(true);
        expect(posts()).toHaveLength(1);
    });

    it('keeps a sent form shut when the list then fails to read (Sol r2 on #462)', async () => {
        const tree = await render(h(LiveSessionScreen, { route: { params: { id: 's-4' } } } as never));
        act(() => (button(tree, 'session-form-folder').props.onChangeText as (text: string) => void)('docs/index'));
        waitingDown.value = true;
        await press(tree, 'session-form-send');
        expect(cards(tree)).toEqual(['live-session-ask-44']);
        expect(button(tree, 'session-form-send').props.disabled).toBe(true);
        expect(button(tree, 'session-form-rebuild-Yes').props.disabled).toBe(true);
        expect(button(tree, 'session-form-folder').props.editable).toBe(false);
        expect(posts()).toHaveLength(1);
    });

    it("says so when the waiting list can't be read, rather than showing no request", async () => {
        waitingDown.value = true;
        const tree = await render(h(LiveSessionScreen, { route: { params: { id: 's-1' } } } as never));
        expect(cards(tree)).toEqual([]);
        expect(bannerWords(tree)).toContain("What this session waits on couldn't be read. Pull down to read it again.");
        // And the read's own failure, as every read's.
        expect(bannerWords(tree).some((text) => text.startsWith('Offline'))).toBe(true);
    });

    it('marks the cards it shows as a copy when a later read of the list fails', async () => {
        const tree = await render(h(LiveSessionScreen, { route: { params: { id: 's-1' } } } as never));
        expect(cards(tree)).toEqual(['live-session-ask-42']);
        waitingDown.value = true;
        await act(async () => {
            await pull.refresh?.();
        });
        expect(cards(tree)).toEqual(['live-session-ask-42']);
        expect(bannerWords(tree).some((text) => text.startsWith('Offline. Showing what was read'))).toBe(true);
    });

    it('shows nothing for a session with no request', async () => {
        const tree = await render(h(LiveSessionScreen, { route: { params: { id: 's-2' } } } as never));
        expect(cards(tree)).toEqual([]);
    });
});

describe('the freshest session', () => {
    const session = sessions.sessions.find((each) => each.id === 's-2')!;
    const head = { name: 'renamed', state: 'idle' as const, since: NOW - 5, now: NOW };

    it("takes the transcript's name, state and since when the broker answered it last", () => {
        expect(freshest(session, { now: NOW - 1 }, head)).toMatchObject({
            name: 'renamed',
            state: 'idle',
            since: NOW - 5,
        });
        expect(freshest(session, { now: NOW }, head)).toMatchObject({ state: 'idle' });
    });

    it("keeps the sessions list's when it is newer, or when there is no transcript yet, or no session", () => {
        expect(freshest(session, { now: NOW + 1 }, head)).toBe(session);
        expect(freshest(session, { now: NOW }, null)).toBe(session);
        expect(freshest(null, { now: NOW }, head)).toBe(null);
        expect(freshest(session, { now: NOW - 1 }, { ...head, name: '' })).toMatchObject({ name: session.name });
    });
});

// Sol r3 on #524: each transcript read that failed is its own state, so the banners keep a lasting refusal of one and
// the quiet Retry of the other, each Retry reading its own read again.
describe('the transcript’s failures as the banners see them', () => {
    const view = (problems: {
        since: { message: string; unreachable: boolean; temporary: boolean } | null;
        earlier: { message: string; unreachable: boolean; temporary: boolean } | null;
    }) => ({
        items: [],
        head: null,
        earlier: true,
        loadingEarlier: false,
        unreadable: 0,
        problem: problems.earlier ?? problems.since,
        problems,
        readAt: NOW,
    });

    it('shows a lasting refusal of the earlier page and a Retry for the catch-up', async () => {
        const reader = { refresh: vi.fn(() => Promise.resolve()), loadEarlier: vi.fn(() => Promise.resolve()) };
        const states = transcriptStates(
            view({
                since: { message: 'busy', unreachable: false, temporary: true },
                earlier: { message: 'Not found.', unreachable: false, temporary: false },
            }),
            reader,
        );
        expect(states).toHaveLength(2);
        const notes = failureNotes(states, NOW);
        expect(notes.map((note) => note.tone)).toEqual(['retry', 'error']);
        await notes[0]!.retry?.();
        expect(reader.refresh).toHaveBeenCalledTimes(1);
        expect(reader.loadEarlier).not.toHaveBeenCalled();
    });

    it('shows a lasting refusal of the catch-up and a Retry for the earlier page', async () => {
        const reader = { refresh: vi.fn(() => Promise.resolve()), loadEarlier: vi.fn(() => Promise.resolve()) };
        const notes = failureNotes(
            transcriptStates(
                view({
                    since: { message: 'Not allowed.', unreachable: false, temporary: false },
                    earlier: { message: 'busy', unreachable: false, temporary: true },
                }),
                reader,
            ),
            NOW,
        );
        expect(notes.map((note) => note.tone)).toEqual(['retry', 'error']);
        await notes[0]!.retry?.();
        expect(reader.loadEarlier).toHaveBeenCalledTimes(1);
        expect(reader.refresh).not.toHaveBeenCalled();
    });

    it('is nothing while neither read failed', () => {
        expect(transcriptStates(view({ since: null, earlier: null }))).toEqual([]);
    });
});
