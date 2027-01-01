import { createElement as h, type ReactNode } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createFixtureBroker, fixtureAnswers } from '../../src/factory/dev/fixture-broker';
import { type BrokerConnection, readWaiting, type SessionApproval } from '../../src/net/factory/waiting';

// An interactive session's requests in the Inbox, pressed as a person would (Sol r1 on #460): the
// card's chips and Reply, and the sheet's choices, own answers, permission decisions and Decline, each
// checked by what reaches the broker. Socio's components are stood in for by plain elements, and the
// fixture broker answers the reads.

const NOW = Date.UTC(2026, 11, 24, 9, 41);
const fixture = createFixtureBroker(() => NOW);
const calls: { url: string; method: string; body: unknown }[] = [];
/** When set, `POST /api/approve` is refused with this message. */
const refuse: { message: string | null } = { message: null };
const broker: BrokerConnection = {
    ...fixture,
    fetch: (input, init) => {
        const method = init?.method ?? 'GET';
        calls.push({ url: input, method, body: init?.body === undefined ? null : JSON.parse(String(init.body)) });
        if (method === 'POST') {
            return Promise.resolve(
                refuse.message === null
                    ? Response.json({ ok: true })
                    : Response.json({ error: refuse.message }, { status: 409 }),
            );
        }
        return fixture.fetch(input, init);
    },
};
const posts = () => calls.filter((call) => call.method === 'POST');

/** Two questions, the second taking several answers: no single tap answers them. */
const TWO_QUESTIONS = {
    type: 'approval',
    interactive: true,
    id: 45,
    goal: 'registry-cleanup',
    session: 's-3',
    account: 'Codex',
    label: 'Alice · Registry',
    chat: false,
    text: 'AskUserQuestion {"questions":[]}',
    more: false,
    questions: [
        {
            question: 'Which registry?',
            header: '',
            multi: false,
            options: [
                { label: 'Old', description: '' },
                { label: 'New', description: '' },
            ],
        },
        {
            question: 'Which tags?',
            header: '',
            multi: true,
            options: [
                { label: 'v1', description: '' },
                { label: 'v2', description: '' },
            ],
        },
    ],
    at: NOW - 60_000,
    waited: 60,
    notices: 1,
    escalated: false,
};
const raw = fixtureAnswers(NOW).waiting as { items: unknown[] };
const list = readWaiting({ ...raw, items: [...raw.items, TWO_QUESTIONS] });
const ask = (id: number) => list.sessionApprovals.find((item) => item.id === id) as SessionApproval;
/** What the waiting list reads as; a test may swap it and must put it back. */
const current = { list };

const navigate = vi.fn();
const goBack = vi.fn();
const refresh = vi.fn(() => Promise.resolve());

// The sheet closes only while it still shows (inbox-view.ts submitThenClose).
vi.mock('../../src/factory/tab-bar', () => ({ useTabRootBar: () => {} }));
vi.mock('@react-navigation/native', () => ({ useNavigation: () => ({ navigate, goBack, isFocused: () => true }) }));
vi.mock('../../src/factory/connection', () => ({ useConnection: () => broker }));
vi.mock('../../src/factory/use-waiting', () => ({
    useWaiting: () => ({ state: { kind: 'ready', list: current.list }, refresh }),
}));
vi.mock('../../src/factory/use-work', () => ({ useWork: () => ({ state: { kind: 'loading' }, refresh }) }));
vi.mock('../../src/factory/failure-banners', () => ({ FailureBanners: () => null }));
// Finished's swipe rows load gesture-handler and Reanimated: stood in for by their row.
vi.mock('../../src/screens/swipe-row', () => ({ SwipeRow: ({ children }: { children: ReactNode }) => children }));
vi.mock('react-native', () => ({
    View: ({ children }: { children?: ReactNode }) => h('view', null, children),
    ScrollView: ({ children }: { children?: ReactNode }) => h('scroll', null, children),
    Platform: { OS: 'ios' },
}));
vi.mock('../../src/theme/native-colors', () => ({ useToneColor: (tone: string) => `tone:${tone}` }));
vi.mock('../../src/ui', () => ({
    Banner: ({ children, tone }: { children: ReactNode; tone: string }) => h('banner', { tone }, children),
    ToneTile: (props: Record<string, unknown>) => h('tile', props),
    Text: ({ children }: { children: ReactNode }) => h('text', null, children),
    Screen: ({ children }: { children: ReactNode }) => h('screen', null, children),
    usePullToRefresh: () => undefined,
}));
vi.mock('../../src/factory/sheet-parts', () => ({
    SheetBody: ({ children }: { children: ReactNode }) => h('sheet', null, children),
    SheetHead: ({ title, subtitle }: { title: string; subtitle?: string }) => h('head', { title, subtitle }),
}));
vi.mock('../../src/factory/phone-ui', () => ({
    SectionTitle: ({ children }: { children: ReactNode }) => h('text', null, children),
    FactoryCard: ({ children, ...props }: { children: ReactNode }) => h('factory-card', props, children),
    FactoryButton: (props: Record<string, unknown>) => h('button', props),
    FactoryField: (props: Record<string, unknown>) => h('field', props),
    WideBox: ({ children }: { children: ReactNode }) => h('wide', null, children),
    CommandText: ({ command }: { command: string }) => h('text', null, command),
    TapCard: ({ children, onPress, testID }: { children: ReactNode; onPress: () => void; testID: string }) =>
        h('card', { onPress, testID }, children),
}));

const { NeedsYouCard, SessionAskCard, SessionCard, UnansweredCard } = await import('../../src/factory/inbox-screen');
const { SessionAskSheet } = await import('../../src/factory/session-ask-sheet');
const { ApprovalSheet } = await import('../../src/factory/inbox-sheets');
const { ApprovalPanel } = await import('../../src/factory/approval-panel');
const { WaitingScreen } = await import('../../src/factory/waiting-screen');
const { SESSION_REQUESTS_TITLE, WAITING_SESSIONS_TITLE } = await import('../../src/factory/waiting-session-card');
const { NOTHING_WAITING } = await import('../../src/factory/waiting-view');

/** Lets the fixture's reads and the decision's request settle. */
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)));

async function mount(element: ReturnType<typeof h>) {
    let tree!: ReactTestRenderer;
    await act(() => {
        tree = create(element);
    });
    await settle();
    const byTestID = (testID: string) => tree.root.findByProps({ testID });
    const press = async (testID: string) => {
        await act(() => byTestID(testID).props.onPress());
        await settle();
    };
    const type = (testID: string, text: string) => act(() => byTestID(testID).props.onChangeText(text));
    const banners = () => tree.root.findAllByType('banner' as never).map((node) => node.props.children as string);
    return { tree, byTestID, press, type, banners };
}

const card = (id: number, done = vi.fn(() => Promise.resolve())) =>
    mount(h(SessionAskCard, { item: ask(id), now: NOW, navigation: { navigate } as never, connection: broker, done }));
const sheet = (id: number) => mount(h(SessionAskSheet, { route: { params: { id } } } as never));

beforeEach(() => {
    calls.length = 0;
    refuse.message = null;
    navigate.mockClear();
    goBack.mockClear();
});

describe("a session question's card", () => {
    it('heads with the session, then its project when it has one (board I1\'s "Factory Mobile · Factory")', async () => {
        const texts = (tree: ReactTestRenderer) =>
            tree.root.findAllByType('text' as never).map((node) => node.props.children as unknown);
        const withOne = await mount(
            h(SessionAskCard, {
                item: ask(43),
                project: 'Erden',
                now: NOW,
                navigation: { navigate } as never,
                connection: broker,
                done: vi.fn(),
            }),
        );
        // The project in a text of its own, after the session's name: a long name gives way, never the project.
        expect(texts(withOne.tree)).toContain('registry-cleanup');
        expect(texts(withOne.tree)).toContain(' · Erden');
        const without = await card(43);
        expect(texts(without.tree)).toContain('registry-cleanup');
        expect(texts(without.tree).some((text) => String(text).includes(' · '))).toBe(false);
    });

    it('answers with the chip tapped, and reads the list again', async () => {
        const done = vi.fn(() => Promise.resolve());
        const view = await card(43, done);
        await view.press('inbox-session-ask-43-choice-1');
        expect(posts()).toEqual([
            {
                url: expect.stringContaining('/api/approve'),
                method: 'POST',
                body: {
                    id: 43,
                    decision: 'allow',
                    reason: 'answered on the phone',
                    answers: { 'Delete the 2019 tags too?': 'Keep them' },
                },
            },
        ]);
        expect(done).toHaveBeenCalled();
    });

    it('keeps Reply beside the chips, so a screen reader can open the sheet', async () => {
        const view = await card(43);
        expect(view.byTestID('inbox-session-ask-43-reply').props.accessibilityHint).toContain(
            'Delete the 2019 tags too?',
        );
        await view.press('inbox-session-ask-43-reply');
        expect(navigate).toHaveBeenCalledWith('InboxSessionAsk', { id: 43 });
        expect(posts()).toEqual([]);
    });

    it("says why a chip's answer was refused", async () => {
        refuse.message = 'This request was already answered.';
        const view = await card(43);
        await view.press('inbox-session-ask-43-choice-0');
        expect(view.banners()).toEqual(['This request was already answered.']);
    });
});

describe("a session request's sheet", () => {
    it('answers one question with one answer by its choice, and closes', async () => {
        const view = await sheet(43);
        await view.press('session-question-0-choice-0');
        expect(posts().map((call) => call.body)).toEqual([
            {
                id: 43,
                decision: 'allow',
                reason: 'answered on the phone',
                answers: { 'Delete the 2019 tags too?': 'Delete them' },
            },
        ]);
        expect(goBack).toHaveBeenCalled();
    });

    it("sends the person's own answer with Answer", async () => {
        const view = await sheet(43);
        view.type('session-question-0-own', '  Keep the newest ten ');
        await view.press('session-question-answer');
        expect(posts().map((call) => (call.body as { answers: unknown }).answers)).toEqual([
            { 'Delete the 2019 tags too?': 'Keep the newest ten' },
        ]);
    });

    it('picks an answer per question, several for a multi question, says what is picked, then sends them', async () => {
        const view = await sheet(45);
        expect(view.byTestID('session-question-answer').props.disabled).toBe(true);
        await view.press('session-question-0-choice-1');
        await view.press('session-question-1-choice-0');
        await view.press('session-question-1-choice-1');
        expect(posts()).toEqual([]);
        expect(view.byTestID('session-question-0-choice-1').props.selected).toBe(true);
        expect(view.byTestID('session-question-0-choice-0').props.selected).toBe(false);
        // A second tap takes a pick back.
        await view.press('session-question-1-choice-1');
        expect(view.byTestID('session-question-1-choice-1').props.selected).toBe(false);
        await view.press('session-question-1-choice-1');
        await view.press('session-question-answer');
        expect(posts().map((call) => (call.body as { answers: unknown }).answers)).toEqual([
            { 'Which registry?': 'New', 'Which tags?': 'v1, v2' },
        ]);
    });

    it('declines a question or a form with the reason the app records', async () => {
        for (const id of [43, 44]) {
            calls.length = 0;
            const view = await sheet(id);
            await view.press('inbox-session-ask-decline');
            expect(posts().map((call) => call.body)).toEqual([
                { id, decision: 'deny', reason: 'declined on the phone' },
            ]);
            view.tree.unmount();
        }
    });

    it('approves a permission once its detail has loaded, with the reason typed', async () => {
        const view = await sheet(42);
        await view.press('inbox-session-ask-decide-approve');
        view.type('inbox-session-ask-decide-reason', 'Checked the commits');
        await view.press('inbox-session-ask-decide-confirm');
        expect(posts().map((call) => call.body)).toEqual([
            { id: 42, decision: 'allow', reason: 'Checked the commits' },
        ]);
    });

    it('says what a permission asks in words, never its JSON, on the card and in the sheet (factory-330)', async () => {
        const words = (tree: ReactTestRenderer) =>
            tree.root
                .findAllByType('text' as never)
                .flatMap((node) => [node.props.children].flat())
                .filter((child): child is string => typeof child === 'string');
        for (const view of [await card(42), await sheet(42)]) {
            const shown = words(view.tree);
            expect(shown).toContain('Push 2 commits to main');
            expect(shown).toContain('git push origin main');
            expect(shown.some((line) => line.includes('{') || line.includes('"command"'))).toBe(false);
        }
    });

    it("previews a generic tool's fields on its card, and opens the whole input in the sheet (Sol r1 on #466)", async () => {
        const words = (tree: ReactTestRenderer) =>
            tree.root
                .findAllByType('text' as never)
                .flatMap((node) => [node.props.children].flat())
                .filter((child): child is string => typeof child === 'string');
        const item = { ...ask(42), text: 'mcp__docs__search {"query":"index  v2","limit":5}' };
        const shown = await mount(
            h(SessionAskCard, { item, now: NOW, navigation: { navigate } as never, connection: broker, done: vi.fn() }),
        );
        expect(words(shown.tree)).toEqual(expect.arrayContaining(['mcp__docs__search request', 'index  v2', '5']));
        const view = await sheet(42);
        expect(words(view.tree).some((line) => line.includes('"description": "Push 2 commits to main"'))).toBe(false);
        await view.press('session-ask-request-full');
        expect(words(view.tree).some((line) => line.includes('"description": "Push 2 commits to main"'))).toBe(true);
    });

    it('keeps the sheet open and says why when the broker refuses', async () => {
        refuse.message = 'This request was already answered.';
        const view = await sheet(43);
        await view.press('inbox-session-ask-decline');
        expect(goBack).not.toHaveBeenCalled();
        expect(view.banners()).toContain('This request was already answered.');
    });

    it("fills a form in: says each pick, takes an optional pick back, and sends what's filled in (Sol r1 on #462)", async () => {
        const view = await sheet(44);
        expect(view.byTestID('session-form-send').props.disabled).toBe(true);
        view.type('session-form-folder', 'docs/index');
        await view.press('session-form-rebuild-Yes');
        expect(view.byTestID('session-form-rebuild-Yes').props.selected).toBe(true);
        expect(view.byTestID('session-form-rebuild-No').props.selected).toBe(false);
        // Rebuild now is optional: Yes tapped again leaves it out.
        await view.press('session-form-rebuild-Yes');
        expect(view.byTestID('session-form-rebuild-Yes').props.selected).toBe(false);
        expect(view.byTestID('session-form-send').props.disabled).toBe(false);
        await view.press('session-form-send');
        expect(posts().map((call) => call.body)).toEqual([
            { id: 44, decision: 'allow', reason: 'answered on the phone', answers: { folder: 'docs/index' } },
        ]);
    });

    it('tells an empty choice from a real option that reads alike (Sol r2 on #462)', async () => {
        const { optionCaption } = await import('../../src/factory/session-ask-sheet');
        expect(optionCaption('', ['', 'full'])).toBe('""');
        expect(optionCaption('', ['', '""'])).toBe('"" (empty)');
        expect(optionCaption('""', ['', '""'])).toBe('""');
    });

    it("opens the session's live page in the sheet's place", async () => {
        const view = await sheet(43);
        await act(() => view.tree.root.findByProps({ label: 'Open session' }).props.onPress());
        expect(goBack).toHaveBeenCalled();
        expect(navigate).toHaveBeenCalledWith('LiveSession', { id: 's-3' });
    });
});

describe("a task's approval (factory-332)", () => {
    const words = (tree: ReactTestRenderer) =>
        tree.root
            .findAllByType('text' as never)
            .flatMap((node) => [node.props.children].flat())
            .filter((child): child is string => typeof child === 'string');
    const noJson = (shown: readonly string[]) =>
        shown.some((line) => line.includes('"command"') || line.startsWith('{'));

    it('says what it asks in words in the Inbox sheet and the chat, never its JSON', async () => {
        const views = [
            await mount(h(ApprovalSheet, { route: { params: { id: 41 } } } as never)),
            await mount(h(ApprovalPanel, { connection: broker, id: 41, done: vi.fn(() => Promise.resolve()) })),
        ];
        for (const view of views) {
            const shown = words(view.tree);
            expect(shown).toContain('Push 3 commits to example/plugins#31');
            expect(shown).toContain('git push origin gates/arm64-images');
            expect(shown).toContain('/home/bob/code/gates');
            expect(noJson(shown)).toBe(false);
        }
    });

    it("says an ended task's approval whole: its request on the card and in its label (Sol r1 on #467)", async () => {
        const item = list.items.find((entry) => entry.type === 'approval' && entry.id === 41)!;
        for (const query of ['alpha', 'beta']) {
            const ended = { ...item, text: `mcp__docs__search {"query":"${query}"}` } as typeof item;
            const view = await mount(h(UnansweredCard, { item: ended as never, now: NOW }));
            expect(words(view.tree)).toContain(query);
            const card = view.tree.root.findByProps({ testID: 'inbox-unanswered-approval-t-bob-2' });
            expect(card.props.accessibilityLabel).toContain(`query: ${query}`);
            expect(card.props.accessibilityLabel).not.toContain('{');
        }
    });

    it('still decides it by its id', async () => {
        const view = await mount(
            h(ApprovalPanel, { connection: broker, id: 41, done: vi.fn(() => Promise.resolve()) }),
        );
        await view.press('approval-41-decide-approve');
        view.type('approval-41-decide-reason', 'Checked');
        await view.press('approval-41-decide-confirm');
        expect(posts().map((call) => call.body)).toEqual([{ id: 41, decision: 'allow', reason: 'Checked' }]);
    });
});

describe("a broker task card's header (board I1)", () => {
    const texts = (tree: ReactTestRenderer) =>
        tree.root.findAllByType('text' as never).map((node) => node.props.children as unknown);
    const task = list.items.find((entry) => entry.type === 'approval' && entry.id === 41)!;
    const props = { now: NOW, navigation: { navigate } as never, connection: broker, done: vi.fn() };

    it("reads its goal, then its item's project in a text of its own", async () => {
        const view = await mount(
            h(NeedsYouCard, {
                ...props,
                item: task as never,
                header: { who: 'Move images to arm64', project: 'Socio' },
            }),
        );
        expect(texts(view.tree)).toContain('Move images to arm64');
        expect(texts(view.tree)).toContain(' · Socio');
    });

    it('keeps its profile label alone without a header', async () => {
        const view = await mount(h(NeedsYouCard, { ...props, item: task as never }));
        expect(texts(view.tree)).toContain(task.label);
        expect(texts(view.tree).some((text) => String(text).startsWith(' · '))).toBe(false);
    });
});

describe("an approval card's Details and Approve (board I1)", () => {
    const words = (tree: ReactTestRenderer) =>
        tree.root
            .findAllByType('text' as never)
            .flatMap((node) => [node.props.children].flat())
            .filter((child): child is string => typeof child === 'string');
    const task = list.items.find((entry) => entry.type === 'approval' && entry.id === 41)!;
    const cards = [
        {
            name: "a task's approval",
            mount: () =>
                mount(
                    h(NeedsYouCard, {
                        item: task as never,
                        now: NOW,
                        navigation: { navigate } as never,
                        connection: broker,
                        done: vi.fn(() => Promise.resolve()),
                    }),
                ),
            prefix: 'inbox-approval-41',
            route: 'InboxApproval',
            id: 41,
            request: 'Push 3 commits to example/plugins#31',
        },
        {
            name: "a session's permission",
            mount: () => card(42),
            prefix: 'inbox-session-ask-42',
            route: 'InboxSessionAsk',
            id: 42,
            request: 'Push 2 commits to main',
        },
    ];

    for (const entry of cards) {
        it(`${entry.name}: shows the request, and both buttons open its sheet without deciding`, async () => {
            const view = await entry.mount();
            expect(words(view.tree)).toContain(entry.request);
            await view.press(`${entry.prefix}-details`);
            expect(navigate).toHaveBeenLastCalledWith(entry.route, { id: entry.id });
            await view.press(`${entry.prefix}-approve`);
            expect(navigate).toHaveBeenLastCalledWith(entry.route, { id: entry.id, approve: true });
            expect(view.byTestID(`${entry.prefix}-approve`).props.accessibilityHint).toContain(entry.request);
            expect(posts()).toEqual([]);
        });
    }

    const sheets = [
        {
            name: "a task's approval",
            mount: (approve?: boolean) => mount(h(ApprovalSheet, { route: { params: { id: 41, approve } } } as never)),
            prefix: 'inbox-approval-decide',
            id: 41,
            command: 'git push origin gates/arm64-images',
        },
        {
            name: "a session's permission",
            mount: (approve?: boolean) =>
                mount(h(SessionAskSheet, { route: { params: { id: 42, approve } } } as never)),
            prefix: 'inbox-session-ask-decide',
            id: 42,
            command: 'git push origin main',
        },
    ];

    for (const entry of sheets) {
        it(`${entry.name}: Approve opens the sheet at its reason, under the whole request, and sends nothing until confirmed`, async () => {
            const view = await entry.mount(true);
            expect(words(view.tree)).toContain(entry.command);
            const confirm = view.byTestID(`${entry.prefix}-confirm`);
            expect(confirm.props.label).toBe('Approve');
            expect(confirm.props.disabled).toBe(true);
            expect(posts()).toEqual([]);
            view.type(`${entry.prefix}-reason`, 'Checked the commits');
            await view.press(`${entry.prefix}-confirm`);
            expect(posts().map((call) => call.body)).toEqual([
                { id: entry.id, decision: 'allow', reason: 'Checked the commits' },
            ]);
        });

        it(`${entry.name}: Details opens the sheet at Deny and Approve`, async () => {
            const view = await entry.mount();
            expect(view.tree.root.findAllByProps({ testID: `${entry.prefix}-reason` })).toEqual([]);
            expect(view.byTestID(`${entry.prefix}-deny`).props.label).toBe('Deny');
        });
    }
});

describe("Android's Waiting page: interactive sessions' requests (factory-317)", () => {
    // Android's one-page home (factory-home.tsx) is this page. It has not been seen on an Android
    // device: these render it as the iOS sheet's tests do, with the same request, choices and forms.
    const words = (node: ReactTestRenderer['root']) =>
        node
            .findAllByType('text' as never)
            .flatMap((text) => [text.props.children].flat())
            .filter((child): child is string => typeof child === 'string');
    const page = async () => {
        const view = await mount(h(WaitingScreen, {}));
        const cardOf = (id: number) => view.tree.root.findByProps({ testID: `waiting-session-ask-${id}` });
        const pressIn = async (id: number, testID: string) => {
            await act(() => cardOf(id).findByProps({ testID }).props.onPress());
            await settle();
        };
        return { ...view, cardOf, pressIn };
    };

    it('shows every session request first, newest first, before the tasks', async () => {
        const view = await page();
        const shown = words(view.tree.root);
        expect(shown.indexOf(SESSION_REQUESTS_TITLE)).toBe(0);
        const ids = view.tree.root
            .findAll(
                (node) => typeof node.props.testID === 'string' && /^waiting-session-ask-\d+$/.test(node.props.testID),
            )
            .filter((node) => (node.type as unknown) === 'factory-card')
            .map((node) => Number(String(node.props.testID).split('-').at(-1)));
        const newestFirst = [...list.sessionApprovals].sort((a, b) => b.at - a.at).map((item) => item.id);
        expect(ids).toEqual(newestFirst);
        expect(ids.sort()).toEqual([42, 43, 44, 45]);
        // The permission says what it asks in words, as on iOS (factory-330), never its JSON.
        expect(words(view.cardOf(42))).toEqual(
            expect.arrayContaining(['Push 2 commits to main', 'git push origin main']),
        );
        expect(words(view.cardOf(42)).some((line) => line.includes('"command"'))).toBe(false);
    });

    it('approves a permission with the reason typed, once its detail has loaded, and reads the list again', async () => {
        refresh.mockClear();
        const view = await page();
        await view.pressIn(42, 'waiting-session-ask-42-decide-approve');
        await act(() =>
            view
                .cardOf(42)
                .findByProps({ testID: 'waiting-session-ask-42-decide-reason' })
                .props.onChangeText('Checked'),
        );
        await view.pressIn(42, 'waiting-session-ask-42-decide-confirm');
        expect(posts().map((call) => call.body)).toEqual([{ id: 42, decision: 'allow', reason: 'Checked' }]);
        expect(refresh).toHaveBeenCalled();
    });

    it("answers a question with its choice's tap", async () => {
        const view = await page();
        await view.pressIn(43, 'session-question-0-choice-1');
        expect(posts().map((call) => call.body)).toEqual([
            {
                id: 43,
                decision: 'allow',
                reason: 'answered on the phone',
                answers: { 'Delete the 2019 tags too?': 'Keep them' },
            },
        ]);
    });

    it("fills a form in and sends what's filled in", async () => {
        const view = await page();
        await act(() =>
            view.cardOf(44).findByProps({ testID: 'session-form-folder' }).props.onChangeText('docs/index'),
        );
        await view.pressIn(44, 'session-form-send');
        expect(posts().map((call) => call.body)).toEqual([
            { id: 44, decision: 'allow', reason: 'answered on the phone', answers: { folder: 'docs/index' } },
        ]);
    });

    it('declines a question, and says why the broker refused, in that card only', async () => {
        refuse.message = 'This request was already answered.';
        const view = await page();
        await view.pressIn(45, 'waiting-session-ask-45-decline');
        expect(posts().map((call) => call.body)).toEqual([
            { id: 45, decision: 'deny', reason: 'declined on the phone' },
        ]);
        expect(
            view
                .cardOf(45)
                .findAllByType('banner' as never)
                .map((node) => node.props.children),
        ).toEqual(['This request was already answered.']);
        expect(view.cardOf(43).findAllByType('banner' as never)).toHaveLength(0);
    });

    it("opens the session's live page", async () => {
        const view = await page();
        await view.pressIn(43, 'waiting-session-ask-43-open');
        expect(navigate).toHaveBeenCalledWith('LiveSession', { id: 's-3' });
    });

    it('never says nothing is waiting while a session asks', async () => {
        current.list = { ...list, items: [], sessions: [], signins: [] };
        try {
            const view = await page();
            expect(words(view.tree.root)).not.toContain(NOTHING_WAITING);
            expect(words(view.tree.root)).toContain(SESSION_REQUESTS_TITLE);
            current.list = { ...list, items: [], sessions: [], sessionApprovals: [], signins: [] };
            const empty = await page();
            expect(words(empty.tree.root)).toContain(NOTHING_WAITING);
        } finally {
            current.list = list;
        }
    });
});

describe("Android's Waiting page: sessions waiting on you (factory-334)", () => {
    // The iOS Inbox's "Got it" cards (inbox-screen.tsx SessionCard), on Android's one-page home.
    const words = (node: ReactTestRenderer['root']) =>
        node
            .findAllByType('text' as never)
            .flatMap((text) => [text.props.children].flat())
            .filter((child): child is string => typeof child === 'string');
    const waiting = list.sessions[0];
    const later = { ...waiting, session: 's-9', name: 'docs-pass', rev: NOW - 60_000, at: NOW - 60_000, text: '' };
    const page = () => mount(h(WaitingScreen, {}));
    const cardOf = (view: Awaited<ReturnType<typeof page>>, session: string) =>
        view.tree.root.findByProps({ testID: `waiting-session-${session}` });

    it('shows each waiting session after the requests and before the tasks, newest first', async () => {
        current.list = { ...list, sessions: [waiting, later] };
        try {
            const view = await page();
            const shown = words(view.tree.root);
            expect(shown.indexOf(SESSION_REQUESTS_TITLE)).toBeLessThan(shown.indexOf(WAITING_SESSIONS_TITLE));
            const cards = view.tree.root
                .findAll(
                    (node) =>
                        (node.type as unknown) === 'factory-card' &&
                        /^waiting-(session-s-\d+|question-|approval-|result-)/.test(String(node.props.testID)),
                )
                .map((node) => String(node.props.testID));
            expect(cards.slice(0, 2)).toEqual(['waiting-session-s-9', 'waiting-session-s-3']);
            expect(cards.length).toBeGreaterThan(2);
            expect(words(cardOf(view, 's-3'))).toEqual([
                'registry-cleanup',
                'Needs you · Alice · Registry · 25 min ago',
                'Delete the 2019 tags too? Nothing has pulled them since March.',
            ]);
            // A session with no last message shows no empty line.
            expect(words(cardOf(view, 's-9'))).toEqual(['docs-pass', 'Needs you · Alice · Registry · 1 min ago']);
        } finally {
            current.list = list;
        }
    });

    it('acknowledges with Got it at the state it was shown in, and reads the list again', async () => {
        refresh.mockClear();
        const view = await page();
        await act(() => cardOf(view, 's-3').findByProps({ testID: 'waiting-session-s-3-ack' }).props.onPress());
        await settle();
        expect(posts()).toEqual([expect.objectContaining({ body: { session: 's-3', rev: waiting.rev } })]);
        expect(posts()[0].url).toContain('/api/session-ack');
        expect(refresh).toHaveBeenCalled();
        expect(cardOf(view, 's-3').findAllByType('banner' as never)).toHaveLength(0);
    });

    it('says why the broker refused Got it, in that card', async () => {
        refuse.message = 'The session moved on.';
        const view = await page();
        await act(() => cardOf(view, 's-3').findByProps({ testID: 'waiting-session-s-3-ack' }).props.onPress());
        await settle();
        expect(
            cardOf(view, 's-3')
                .findAllByType('banner' as never)
                .map((node) => node.props.children),
        ).toEqual(['The session moved on.']);
    });

    it("opens the session's live page", async () => {
        const view = await page();
        await act(() => cardOf(view, 's-3').findByProps({ testID: 'waiting-session-s-3-open' }).props.onPress());
        expect(navigate).toHaveBeenCalledWith('LiveSession', { id: 's-3' });
    });

    it('leaves idle sessions out, as the Inbox does, and says nothing waits when only they are listed', async () => {
        const idle = { ...waiting, session: 's-4', name: 'docs-search', state: 'idle' };
        current.list = { ...list, sessions: [idle, waiting] };
        try {
            const view = await page();
            expect(view.tree.root.findAllByProps({ testID: 'waiting-session-s-4' })).toHaveLength(0);
            expect(cardOf(view, 's-3')).toBeTruthy();
        } finally {
            current.list = list;
        }
        current.list = { ...list, items: [], sessionApprovals: [], signins: [], sessions: [idle] };
        try {
            const view = await page();
            expect(words(view.tree.root)).not.toContain(WAITING_SESSIONS_TITLE);
            expect(words(view.tree.root)).toContain(NOTHING_WAITING);
        } finally {
            current.list = list;
        }
    });

    it('never says nothing is waiting while a session waits', async () => {
        current.list = { ...list, items: [], sessionApprovals: [], signins: [] };
        try {
            const view = await page();
            expect(words(view.tree.root)).not.toContain(NOTHING_WAITING);
            expect(words(view.tree.root)).toContain(WAITING_SESSIONS_TITLE);
        } finally {
            current.list = list;
        }
    });
});

describe('a profile with no name the owner set (factory-393)', () => {
    // The broker's made-up label for such a profile: never shown, in a line, a title or a hint.
    const MADE_UP = 'p-744eccfe069d';
    const unnamed = {
        ...list,
        items: list.items.map((item) => ({ ...item, label: MADE_UP })),
        sessions: list.sessions.map((item) => ({ ...item, label: MADE_UP })),
        sessionApprovals: list.sessionApprovals.map((item) => ({ ...item, label: MADE_UP })),
    };
    const everything = (tree: ReactTestRenderer) => JSON.stringify(tree.toJSON());

    beforeEach(() => {
        current.list = unnamed;
    });
    afterEach(() => {
        current.list = list;
    });

    it('shows its account, or nothing, on the cards, the sheets and their hints', async () => {
        const approval = unnamed.items.find((entry) => entry.type === 'approval' && entry.id === 41)!;
        const views = [
            await mount(h(UnansweredCard, { item: approval as never, now: NOW })),
            await mount(
                h(NeedsYouCard, {
                    item: approval as never,
                    now: NOW,
                    navigation: { navigate } as never,
                    connection: broker,
                    done: vi.fn(() => Promise.resolve()),
                }),
            ),
            await mount(h(ApprovalSheet, { route: { params: { id: 41 } } } as never)),
            await mount(h(SessionAskSheet, { route: { params: { id: unnamed.sessionApprovals[0]!.id } } } as never)),
            await mount(h(WaitingScreen, { navigation: { navigate } as never } as never)),
        ];
        for (const view of views) {
            expect(everything(view.tree)).not.toContain(MADE_UP);
        }
        // The account stands in for it where a line names where something came from: the card, and both sheets'
        // subtitles.
        const subtitle = (tree: ReactTestRenderer) =>
            String(tree.root.findByType('head' as never).props.subtitle ?? '');
        expect(everything(views[0]!.tree)).toContain(approval.account ?? '');
        expect(subtitle(views[2]!.tree)).toContain(approval.account ?? '');
        expect(subtitle(views[3]!.tree)).toContain(unnamed.sessionApprovals[0]!.account ?? '');
    });
});

describe('a session whose prompt only the computer can answer (socio-231)', () => {
    const texts = (node: ReactTestRenderer['root']) =>
        node
            .findAllByType('text' as never)
            .flatMap((text) => [text.props.children].flat())
            .filter((child): child is string => typeof child === 'string');
    const onComputer = list.sessions.find((item) => item.session === 's-5')!;
    const onPhone = list.sessions.find((item) => item.session === 's-3')!;

    it('says so on its Inbox card, with the question and no way to answer it here', async () => {
        const view = await mount(
            h(SessionCard, { item: onComputer, project: null, now: NOW, connection: broker, done: vi.fn() }),
        );
        const card = view.byTestID('inbox-session-s-5-elsewhere');
        expect(texts(card)).toEqual([
            'Answer on the computer',
            'Question',
            'Ship build 6073 to TestFlight now, or wait for the signing fix?',
            "Claude Code asks this in release-notes on the computer it runs on. This app can't answer it: answer it there, or in the Claude app.",
        ]);
        expect(card.findAll((node) => (node.type as unknown) === 'button')).toEqual([]);
        // A question the hook still holds is answered on its ask card, never sent to the computer.
        const held = await mount(
            h(SessionCard, { item: onPhone, project: null, now: NOW, connection: broker, done: vi.fn() }),
        );
        expect(texts(held.tree.root)).not.toContain('Answer on the computer');
    });

    it("says so on Android's Waiting page too", async () => {
        const view = await mount(h(WaitingScreen, {}));
        expect(texts(view.byTestID('waiting-session-s-5-elsewhere'))[0]).toBe('Answer on the computer');
        expect(texts(view.tree.root.findByProps({ testID: 'waiting-session-s-3' }))).not.toContain(
            'Answer on the computer',
        );
    });
});
