import { createElement as h, type ReactNode } from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { liveSessionInfo, sessionInfo } from '../../src/factory/session-info-view';
import type { AccountsList } from '../../src/net/factory/accounts';
import type { WaitingList } from '../../src/net/factory/waiting';
import type { WorkTask } from '../../src/net/factory/work';

// A task's info sheet (board S3): what it says from the broker's records, and its Stop, which asks
// first, closes the sheet only while it shows, and keeps it open with the reason when the stop fails.

const NOW = Date.UTC(2026, 11, 11, 12, 0);

const TASK: WorkTask = {
    id: 't-1',
    parent: null,
    item: null,
    state: 'running',
    kind: 'build',
    goal: 'Ship the sign-in screen',
    label: 'Main',
    account: 'Claude main',
    waitReason: null,
    sessionState: null,
    parkReason: null,
    turns: 14,
    pct5h: 30,
    pct7d: 61,
    updated: NOW - 4 * 60_000,
    open: true,
    chat: true,
};

const ACCOUNTS: AccountsList = {
    now: NOW,
    thresholds: { fiveHour: 90, weekly: 90 },
    accounts: [
        {
            account: 'Claude main',
            harness: 'claude',
            pct5h: 42,
            pct7d: 87,
            resets5h: NOW / 1000 + 20 * 60,
            resets7d: NOW / 1000 + 36 * 3600,
            status: 'ok',
            paidRisk: false,
            parked: [],
        },
    ],
};

describe('sessionInfo', () => {
    it("lists the task's records and its account's windows with their resets", () => {
        const info = sessionInfo(TASK, ACCOUNTS, null, NOW);
        expect(info.title).toBe('Ship the sign-in screen');
        expect(info.subtitle).toBe('Last activity 4 min ago');
        expect(info.rows).toEqual([
            { label: 'State', value: 'Working' },
            { label: 'Kind', value: 'build' },
            { label: 'Account', value: 'Claude main' },
            { label: 'Profile', value: 'Main' },
            { label: 'Turns', value: '14' },
        ]);
        expect(info.usageTitle).toBe('Usage of Claude main');
        expect(info.usage).toEqual(['5-hour: 42% · resets in 20 min', 'Weekly: 87% · resets in 36 h']);
        expect(info.canStop).toBe(true);
    });

    it("falls back to the task's own reading, without resets, when the accounts list doesn't name the account", () => {
        expect(sessionInfo({ ...TASK, account: 'Codex spare' }, ACCOUNTS, null, NOW).usage).toEqual([
            '5-hour: 30%',
            'Weekly: 61%',
        ]);
        expect(sessionInfo(TASK, null, null, NOW).usage).toEqual(['5-hour: 30%', 'Weekly: 61%']);
    });

    it('shows no usage without an account or a reading, and says the account is not known', () => {
        const none = sessionInfo({ ...TASK, account: null }, ACCOUNTS, null, NOW);
        expect(none.rows).toContainEqual({ label: 'Account', value: 'Not known' });
        expect(none.usageTitle).toBe(null);
        expect(none.usage).toEqual([]);
        const unread = sessionInfo({ ...TASK, account: 'Codex spare', pct5h: null, pct7d: null }, ACCOUNTS, null, NOW);
        expect(unread.usageTitle).toBe(null);
    });

    it('leaves out a kind the broker has none of, and Stop for a finished task', () => {
        const done = sessionInfo({ ...TASK, kind: null, state: 'done', open: false }, ACCOUNTS, null, NOW);
        expect(done.rows.map((row) => row.label)).toEqual(['State', 'Account', 'Profile', 'Turns']);
        expect(done.rows[0]).toEqual({ label: 'State', value: 'Done' });
        expect(done.canStop).toBe(false);
    });

    it('says it waits on you, as its Sessions row does, while the Inbox has its question', () => {
        const waiting = {
            items: [
                {
                    type: 'question',
                    task: 't-1',
                    question: 'q-1',
                    goal: TASK.goal,
                    account: TASK.account,
                    label: TASK.label,
                    chat: true,
                    text: 'Build from main?',
                    more: false,
                    at: NOW,
                },
            ],
            sessions: [],
            sessionApprovals: [],
            signins: [],
            unreadable: 0,
            now: NOW,
        } as unknown as WaitingList;
        expect(sessionInfo(TASK, null, waiting, NOW).rows[0]).toEqual({ label: 'State', value: 'Waiting on you' });
        expect(sessionInfo({ ...TASK, id: 't-2' }, null, waiting, NOW).rows[0]).toEqual({
            label: 'State',
            value: 'Working',
        });
    });

    it('says why it waits', () => {
        const waiting = sessionInfo({ ...TASK, state: 'waiting', waitReason: 'five_hour_limit' }, null, null, NOW);
        expect(waiting.rows[0]).toEqual({ label: 'State', value: 'Waiting: five hour limit' });
    });
});

// The sheet itself, with Socio's components stood in for by plain elements.

const cancel = { result: Promise.resolve() as Promise<void>, calls: 0 };
describe("an interactive session's info", () => {
    const session = {
        id: 's-1',
        name: 'factory-app',
        label: 'Ada · Web',
        account: 'Claude main',
        state: 'needs-you' as const,
        since: NOW - 6 * 60_000,
        text: 'Merge now?',
        more: false,
        undelivered: [],
        reply: true,
        harness: null,
        project: null,
    };

    it('says its state, account, profile and whether the phone can reply, with no Stop', () => {
        const info = liveSessionInfo(session, ACCOUNTS, NOW);
        expect(info.title).toBe('factory-app');
        expect(info.subtitle).toBe('Waiting on you · 6 min ago');
        expect(info.rows).toEqual([
            { label: 'State', value: 'Waiting on you' },
            { label: 'Account', value: 'Claude main' },
            { label: 'Profile', value: 'Ada · Web' },
            { label: 'Replies from this phone', value: 'Yes' },
        ]);
        expect(info.usageTitle).toBe('Usage of Claude main');
        expect(info.usage).toHaveLength(2);
        expect(info.canStop).toBe(false);
    });

    it('has no usage for an account the list lacks, and says when the account is not known', () => {
        const info = liveSessionInfo({ ...session, account: null, since: null, reply: false }, ACCOUNTS, NOW);
        expect(info.subtitle).toBe('Waiting on you');
        expect(info.rows[1]).toEqual({ label: 'Account', value: 'Not known' });
        expect(info.rows[3]).toEqual({ label: 'Replies from this phone', value: 'No' });
        expect(info.usageTitle).toBe(null);
    });
});

vi.mock('../../src/net/factory/work', () => ({
    cancelTask: () => {
        cancel.calls += 1;
        return cancel.result;
    },
}));
const work = { tasks: [TASK], refresh: vi.fn(() => Promise.resolve()) };
vi.mock('../../src/factory/use-work', () => ({
    useWork: () => ({
        state: { kind: 'ready', list: { tasks: work.tasks, profiles: [], kinds: [] } },
        refresh: work.refresh,
    }),
}));
const waitingRead: { state: unknown } = { state: { kind: 'loading' } };
vi.mock('../../src/factory/use-waiting', () => ({
    useWaiting: () => ({ state: waitingRead.state, refresh: vi.fn() }),
}));
const live: { state: unknown } = { state: { kind: 'loading' } };
vi.mock('../../src/factory/use-sessions', () => ({
    useSessions: () => ({ state: live.state, refresh: vi.fn() }),
}));
vi.mock('../../src/factory/use-accounts', () => ({
    useAccounts: () => ({ state: { kind: 'ready', list: ACCOUNTS }, refresh: vi.fn() }),
}));
const menu = { request: null as null | { title?: string; actions: { name: string }[]; onAction: (n: string) => void } };
vi.mock('../../src/screens/action-menu', () => ({
    useActionMenu: () => ({
        open: (request: typeof menu.request) => {
            menu.request = request;
        },
        element: null,
    }),
}));
const nav = { focused: true, goBack: vi.fn() };
vi.mock('@react-navigation/native', () => ({
    useNavigation: () => ({ isFocused: () => nav.focused, goBack: nav.goBack }),
}));
vi.mock('react-native', () => ({
    View: ({ children }: { children: ReactNode }) => h('view', null, children),
}));
vi.mock('../../src/ui', () => ({
    Banner: ({ children }: { children: ReactNode }) => h('banner', null, children),
    Text: ({ children }: { children: ReactNode }) => h('text', null, children),
    GroupedCard: ({ children }: { children: ReactNode }) => h('grouped', null, children),
    RowSeparator: () => null,
    ROW_INSET: 16,
}));
vi.mock('../../src/factory/sheet-parts', () => ({
    SheetBody: ({ children }: { children: ReactNode }) => h('sheet', null, children),
    SheetHead: (props: Record<string, unknown>) => h('sheet-head', props),
}));
vi.mock('../../src/factory/phone-ui', () => ({
    FactoryCard: (props: Record<string, unknown>) => h('factory-card', props),
    FactoryButton: (props: Record<string, unknown>) => h('factory-button', props),
}));
vi.mock('../../src/factory/connection', () => ({
    useConnection: () => ({ origin: 'https://factory.example', fetch: vi.fn(), headers: () => ({}) }),
}));

const { SessionInfoSheet } = await import('../../src/factory/session-info-sheet');

const render = (): ReactTestRenderer => {
    let tree!: ReactTestRenderer;
    act(() => {
        tree = create(h(SessionInfoSheet, { route: { params: { task: 't-1' } } } as never));
    });
    return tree;
};
const stopButtons = (tree: ReactTestRenderer): ReactTestInstance[] =>
    tree.root.findAll((node) => (node.type as unknown) === 'factory-button' && node.props.label === 'Stop');
const banners = (tree: ReactTestRenderer) =>
    tree.root.findAll((node) => (node.type as unknown) === 'banner').map((node) => node.props.children as string);

describe('The info sheet', () => {
    beforeEach(() => {
        cancel.result = Promise.resolve();
        cancel.calls = 0;
        work.tasks = [TASK];
        work.refresh.mockClear();
        menu.request = null;
        nav.focused = true;
        nav.goBack.mockClear();
        waitingRead.state = { kind: 'loading' };
    });

    // Sol r1 on #524: a task still in the work list says what failed to read since, with a Retry.
    it('says a read that failed since over the rows it shows, for a task still listed', () => {
        waitingRead.state = {
            kind: 'failed',
            message: 'The factory didn’t answer just now.',
            list: null,
            readAt: null,
            temporary: true,
            retry: () => Promise.resolve(),
        };
        const tree = render();
        expect(stopButtons(tree)).toHaveLength(1);
        expect(banners(tree)).toEqual(["Couldn't load this just now."]);
    });

    it('asks before it stops, and closes once the stop went through', async () => {
        const tree = render();
        act(() => stopButtons(tree)[0]!.props.onPress());
        expect(cancel.calls).toBe(0);
        expect(menu.request?.title).toBe('Stop this session?');
        await act(async () => menu.request?.onAction('stop'));
        expect(cancel.calls).toBe(1);
        expect(work.refresh).toHaveBeenCalledTimes(1);
        expect(nav.goBack).toHaveBeenCalledTimes(1);
    });

    it("doesn't close what shows instead once the person left it", async () => {
        const tree = render();
        act(() => stopButtons(tree)[0]!.props.onPress());
        nav.focused = false;
        await act(async () => menu.request?.onAction('stop'));
        expect(cancel.calls).toBe(1);
        expect(nav.goBack).not.toHaveBeenCalled();
    });

    it('stays open and says why when the stop fails', async () => {
        cancel.result = Promise.reject(new Error('The factory refused the stop.'));
        const tree = render();
        act(() => stopButtons(tree)[0]!.props.onPress());
        await act(async () => menu.request?.onAction('stop'));
        expect(nav.goBack).not.toHaveBeenCalled();
        expect(banners(tree)).toContain('The factory refused the stop.');
        expect(stopButtons(tree)[0]!.props.disabled).toBe(false);
    });

    it('has no Stop for a finished task, and says so when the task left the list', () => {
        work.tasks = [{ ...TASK, open: false, state: 'done' }];
        expect(stopButtons(render())).toEqual([]);
        work.tasks = [];
        const gone = render();
        expect(stopButtons(gone)).toEqual([]);
        expect(
            gone.root.findAll((node) => (node.type as unknown) === 'text').map((node) => node.props.children),
        ).toContain("This task isn't in the factory's list anymore.");
    });
});

describe("An interactive session's info sheet", () => {
    const session = {
        id: 's-1',
        name: 'factory-app',
        label: 'Ada · Web',
        account: 'Claude main',
        state: 'needs-you' as const,
        since: NOW - 6 * 60_000,
        text: '',
        more: false,
        reply: true,
    };
    const open = (): ReactTestRenderer => {
        let tree!: ReactTestRenderer;
        act(() => {
            tree = create(h(SessionInfoSheet, { route: { params: { session: 's-1' } } } as never));
        });
        return tree;
    };

    it('shows the rows it read, and no banner while its reads went through', () => {
        live.state = { kind: 'ready', list: { sessions: [session], now: NOW } };
        const tree = open();
        expect(tree.root.find((node) => (node.type as unknown) === 'sheet-head').props.title).toBe('factory-app');
        expect(banners(tree)).toEqual([]);
    });

    it('keeps the rows it read and says the refresh failed, with when it last read them', () => {
        live.state = {
            kind: 'failed',
            message: 'The factory could not be reached.',
            unreachable: true,
            list: { sessions: [session], now: NOW },
            readAt: NOW - 60_000,
        };
        const tree = open();
        expect(tree.root.find((node) => (node.type as unknown) === 'sheet-head').props.title).toBe('factory-app');
        expect(banners(tree)).toHaveLength(1);
        expect(banners(tree)[0]).toMatch(/offline|reach/i);
    });

    // Sol r1 on #542: what it waits for comes from the waiting list too, so a failed read of it says so.
    it('says a failed read of the waiting list, which its state and reason read too', () => {
        live.state = { kind: 'ready', list: { sessions: [session], now: NOW } };
        waitingRead.state = {
            kind: 'failed',
            message: 'The factory didn’t answer just now.',
            list: null,
            readAt: null,
            temporary: true,
            retry: () => Promise.resolve(),
        };
        try {
            expect(banners(open())).toEqual(["Couldn't load this just now."]);
        } finally {
            waitingRead.state = { kind: 'loading' };
        }
    });
});
