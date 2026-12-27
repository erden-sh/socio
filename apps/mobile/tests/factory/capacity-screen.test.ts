import { createElement as h, type ReactNode } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// The Capacity screen and an account's page when a read fails (Sol r1 on #249): each failure shows,
// a failed read of what waits on you says what it means, and no total or "nothing runs" rests on a
// list that didn't answer. Socio's components are stood in for by plain elements.

const NOW = Date.UTC(2026, 11, 11, 12, 0);
const FAILED = { kind: 'failed', message: 'Sessions could not be read.', list: null } as const;
const READY_WORK = { kind: 'ready', list: { tasks: [], profiles: [], kinds: [], now: NOW } } as const;
const READY_SESSIONS = { kind: 'ready', list: { sessions: [], now: NOW } } as const;
const READY_WAITING = {
    kind: 'ready',
    list: { items: [], sessions: [], sessionApprovals: [], signins: [], unreadable: 0, now: NOW },
} as const;
const ACCOUNTS = {
    kind: 'ready',
    list: {
        now: NOW,
        thresholds: { fiveHour: 90, weekly: 90 },
        accounts: [
            {
                account: 'Main',
                harness: 'claude',
                pct5h: 10,
                pct7d: 20,
                resets5h: null,
                resets7d: null,
                status: 'ok',
                paidRisk: false,
                parked: [],
            },
        ],
    },
} as const;

const states: Record<string, unknown> = {};
const refreshed: string[] = [];
const resource = (key: string) => () => ({
    state: states[key],
    refresh: () => {
        refreshed.push(key);
        return Promise.resolve();
    },
});
vi.mock('../../src/factory/tab-bar', () => ({ useTabRootBar: () => {} }));
vi.mock('../../src/factory/use-accounts', () => ({ useAccounts: resource('accounts') }));
vi.mock('../../src/factory/use-machines', () => ({ useMachines: resource('machines') }));
vi.mock('../../src/factory/use-work', () => ({ useWork: resource('work') }));
vi.mock('../../src/factory/use-sessions', () => ({ useSessions: resource('sessions') }));
vi.mock('../../src/factory/use-waiting', () => ({ useWaiting: resource('waiting') }));
vi.mock('../../src/factory/use-resource', () => ({
    useNames: () => ({ displayName: (_k: string, id: string) => id }),
}));
vi.mock('../../src/factory/connection', () => ({
    useConnection: () => ({ origin: 'https://factory.example', fetch: vi.fn(), headers: () => ({}) }),
}));
vi.mock('@react-navigation/native', () => ({ useNavigation: () => ({ navigate: vi.fn() }), useIsFocused: () => true }));
vi.mock('../../src/navigation/native-bar', () => ({ useNativeBar: () => {} }));
const pull = { refresh: null as null | (() => Promise<void>) };
vi.mock('react-native', () => ({
    Platform: { OS: 'ios' },
    PlatformColor: (name: string) => name,
    View: (props: Record<string, unknown>) => h('view', props),
}));
vi.mock('../../src/ui', () => ({
    Banner: ({ children, tone }: { children: ReactNode; tone: string }) => h('banner', { tone }, children),
    Text: ({ children }: { children: ReactNode }) => h('text', null, children),
    ToneTile: (props: { tone: string; icon: string }) => h('tone-tile', props),
    Screen: ({ children }: { children: ReactNode }) => h('screen', null, children),
    usePullToRefresh: (refresh: () => Promise<void>) => {
        pull.refresh = refresh;
        return undefined;
    },
}));
vi.mock('../../src/ui/cx', () => ({ cx: (...names: string[]) => names.filter(Boolean).join(' ') }));
vi.mock('../../src/factory/phone-ui', () => ({
    SectionTitle: ({ children }: { children: ReactNode }) => h('text', null, children),
    FactoryCard: (props: Record<string, unknown>) => h('factory-card', props),
    TapRow: ({ children, ...props }: { children: ReactNode }) => h('tap-row', props, children),
    TapCard: ({ children, ...props }: { children: ReactNode }) => h('tap-card', props, children),
    FactoryGroup: ({ children, testID }: { children: ReactNode; testID?: string }) =>
        h('factory-group', { testID }, children),
}));
vi.mock('../../src/factory/sessions-screen', () => ({ RowBody: () => null }));

const { CapacityScreen } = await import('../../src/factory/capacity-screen');
const { AccountPage } = await import('../../src/factory/capacity-pages');

const render = (element: ReturnType<typeof h>): ReactTestRenderer => {
    let tree!: ReactTestRenderer;
    act(() => {
        tree = create(element);
    });
    return tree;
};
const texts = (tree: ReactTestRenderer, type: string) =>
    tree.root.findAll((node) => (node.type as unknown) === type).map((node) => String(node.props.children));
const stat = (tree: ReactTestRenderer, testID: string) =>
    tree.root.find((node) => ['view', 'factory-card'].includes(node.type as never) && node.props.testID === testID)
        .props.accessibilityLabel as string;

describe('Capacity when a read fails', () => {
    beforeEach(() => {
        Object.assign(states, {
            accounts: ACCOUNTS,
            machines: { kind: 'ready', list: { shown: false } },
            work: READY_WORK,
            sessions: READY_SESSIONS,
            waiting: READY_WAITING,
        });
        refreshed.length = 0;
    });

    it('counts the open sessions only when the tasks and the sessions both answered', () => {
        expect(stat(render(h(CapacityScreen)), 'capacity-working')).toBe('0 sessions open');
        states.sessions = FAILED;
        const tree = render(h(CapacityScreen));
        expect(stat(tree, 'capacity-working')).toBe('– sessions open');
        expect(texts(tree, 'banner')).toContain('Sessions could not be read.');
    });

    it("counts the machines' own sessions when they say them, as the rows under it do (factory-393)", () => {
        const machine = (id: string, sessions: number) => ({
            id,
            label: id,
            state: 'ok',
            load5: 2,
            cores: 16,
            memoryUsed: 0.4,
            gatesRunning: 0,
            gatesQueued: null,
            readAt: 1,
            sessions,
        });
        states.machines = {
            kind: 'ready',
            list: { shown: true, machines: [machine('beastie', 8), machine('rog', 1)], at: 1 },
        };
        // Open is every live session the machines list, whatever waits on you.
        states.waiting = { kind: 'loading' };
        expect(stat(render(h(CapacityScreen)), 'capacity-working')).toBe('9 sessions open');
    });

    it('says what a failed read of what waits on you means, and reads it again on a pull', async () => {
        states.waiting = { kind: 'failed', message: 'Waiting could not be read.', list: null };
        const tree = render(h(CapacityScreen));
        expect(texts(tree, 'banner')).toContain('Waiting could not be read.');
        expect(texts(tree, 'banner').some((text) => text.includes('may be waiting on you'))).toBe(true);
        await act(async () => pull.refresh?.());
        expect(refreshed.sort()).toEqual(['accounts', 'machines', 'sessions', 'waiting', 'work']);
    });
});

describe("An account's page when a read fails", () => {
    beforeEach(() => {
        Object.assign(states, {
            accounts: ACCOUNTS,
            work: READY_WORK,
            sessions: READY_SESSIONS,
            waiting: READY_WAITING,
        });
    });
    const page = () => render(h(AccountPage, { route: { params: { harness: 'claude', account: 'Main' } } } as never));

    it('warns when what waits on you failed to read again, its last list kept (Sol r3)', () => {
        states.waiting = { kind: 'failed', message: 'Waiting could not be read.', list: READY_WAITING.list };
        const banners = texts(page(), 'banner');
        expect(banners).toContain('Waiting could not be read.');
        expect(banners.some((text) => text.includes('may have asked since'))).toBe(true);
    });

    it('says nothing runs on it only when both lists answered', () => {
        expect(texts(page(), 'text')).toContain('Nothing runs on it now.');
        states.sessions = FAILED;
        const tree = page();
        expect(texts(tree, 'text')).not.toContain('Nothing runs on it now.');
        expect(texts(tree, 'banner')).toContain('Sessions could not be read.');
    });
});

describe("Capacity's layout (factory-328)", () => {
    const machine = (id: string) => ({
        id,
        label: id,
        state: 'ok',
        load5: 1,
        cores: 8,
        memoryUsed: 0.4,
        gatesRunning: 0,
        gatesQueued: 0,
        readAt: NOW,
    });

    it('groups the accounts in one card and the machines in another, rows split by hairlines (board L4, C1)', () => {
        const second = { ...ACCOUNTS.list.accounts[0], account: 'Second' };
        const third = { ...ACCOUNTS.list.accounts[0], account: 'Third', harness: 'codex' };
        Object.assign(states, {
            accounts: {
                kind: 'ready',
                list: { ...ACCOUNTS.list, accounts: [...ACCOUNTS.list.accounts, second, third] },
            },
            machines: { kind: 'ready', list: { shown: true, machines: [machine('beastie'), machine('rog')], at: NOW } },
            work: READY_WORK,
            sessions: READY_SESSIONS,
            waiting: READY_WAITING,
        });
        const tree = render(h(CapacityScreen));
        const groups = tree.root.findAll((node) => (node.type as unknown) === 'factory-group');
        expect(groups.map((group) => group.props.testID)).toEqual(['capacity-accounts', 'capacity-machines']);
        const rows = (group: (typeof groups)[number], type: string) =>
            group
                .findAll((node) => (node.type as unknown) === type)
                .map((node) => [node.props.bare, node.props.separated]);
        expect(rows(groups[0]!, 'tap-card')).toEqual([
            [true, false],
            [true, true],
            [true, true],
        ]);
        // C1: each account leads with its harness's tile, a generic glyph, never a logo.
        expect(
            groups[0]!
                .findAll((node) => (node.type as unknown) === 'tone-tile')
                .map((node) => [node.props.tone, node.props.icon]),
        ).toEqual([
            ['orange', 'sparkles'],
            ['orange', 'sparkles'],
            ['sky', 'terminal'],
        ]);
        expect(rows(groups[1]!, 'tap-row')).toEqual([
            [true, false],
            [true, true],
        ]);
    });

    it("draws each machine's tile by its kind and takes its sessions from the plugin's reading (C1)", () => {
        Object.assign(states, {
            accounts: ACCOUNTS,
            machines: {
                kind: 'ready',
                list: {
                    shown: true,
                    machines: [
                        { ...machine('beastie'), kind: 'server', sessions: 3 },
                        {
                            ...machine('rog'),
                            kind: 'laptop',
                            state: 'offline',
                            load5: null,
                            cores: null,
                            sessions: null,
                        },
                        machine('mini'),
                        // Online with no current reading: what the tasks and sessions lists put on it, as the tile counts
                        // it (factory-393; it was no count at all, which left the tile and the rows apart).
                        { ...machine('spare'), kind: null, sessions: null, gatesRunning: null, gatesQueued: null },
                    ],
                    at: NOW,
                },
            },
            work: READY_WORK,
            sessions: READY_SESSIONS,
            waiting: READY_WAITING,
        });
        const tree = render(h(CapacityScreen));
        const group = tree.root.find((node) => node.props.testID === 'capacity-machines');
        expect(group.findAll((node) => (node.type as unknown) === 'tone-tile').map((node) => node.props.icon)).toEqual([
            'server-cog',
            'laptop',
            'server-cog',
            'server-cog',
        ]);
        const lines = group
            .findAll((node) => (node.type as unknown) === 'text')
            .map((node) => String(node.props.children));
        expect(lines.some((line) => line.startsWith('3 sessions'))).toBe(true);
        expect(lines).toContain('Offline · last seen just now');
        expect(lines).toContain('0 sessions · load OK');
    });

    it('draws no empty card when there are no accounts or machines to show', () => {
        Object.assign(states, {
            accounts: { kind: 'ready', list: { ...ACCOUNTS.list, accounts: [] } },
            machines: { kind: 'ready', list: { shown: true, machines: [], at: NOW } },
            work: READY_WORK,
            sessions: READY_SESSIONS,
            waiting: READY_WAITING,
        });
        const tree = render(h(CapacityScreen));
        expect(tree.root.findAll((node) => (node.type as unknown) === 'factory-group')).toHaveLength(0);
    });
});

describe('an account whose read carries no 5-hour window', () => {
    const withUsage = (pct5h: number | null, pct7d: number | null) => {
        const [main] = ACCOUNTS.list.accounts;
        Object.assign(states, {
            accounts: { kind: 'ready', list: { ...ACCOUNTS.list, accounts: [{ ...main, pct5h, pct7d }] } },
            machines: { kind: 'ready', list: { shown: false } },
            work: READY_WORK,
            sessions: READY_SESSIONS,
            waiting: READY_WAITING,
        });
    };
    const fiveHour = (tree: ReactTestRenderer) =>
        tree.root
            .findAll(
                (node) =>
                    (node.type as unknown) === 'view' &&
                    /^(5-hour|5-hour window): /.test(String(node.props.accessibilityLabel ?? '')),
            )
            .map((node) => [node.props.accessibilityRole ?? null, node.props.accessibilityLabel]);
    const page = () => render(h(AccountPage, { route: { params: { harness: 'claude', account: 'Main' } } } as never));

    it('says Claude reports no 5-hour window, with no meter, when the weekly one is there (factory-393)', () => {
        withUsage(null, 40);
        expect(fiveHour(render(h(CapacityScreen)))).toEqual([[null, '5-hour: Claude reports none for this account']]);
        expect(fiveHour(page())).toEqual([[null, '5-hour window: Claude reports none for this account']]);
    });

    it('keeps the meter, reading unknown, when neither window was reported', () => {
        withUsage(null, null);
        expect(fiveHour(render(h(CapacityScreen)))).toEqual([['progressbar', '5-hour: unknown']]);
        expect(fiveHour(page())).toEqual([['progressbar', '5-hour: unknown']]);
    });
});
