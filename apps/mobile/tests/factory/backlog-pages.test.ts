import { createElement as h, type ReactNode } from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
    BACKLOG_ADMINS_ONLY,
    BACKLOG_CUT,
    BACKLOG_UNAVAILABLE,
    itemFacts,
    itemLine,
    moreLine,
    NOT_IN_WHAT_WAS_READ,
    projectSection,
    projectSections,
    SECTION_EMPTY,
    SECTION_SHOWN,
    projectTone,
    pullRequestName,
    pullRequestRows,
    stateWord,
} from '../../src/factory/backlog-view';
import { type BacklogAnswer, readBacklogPage } from '../../src/net/factory/backlog';

import { BACKLOG_PAGE } from './fixtures/backlog-page';

// A project of the factory's backlog (board P2: its items grouped by state, where the board has goals, the lead's
// decision) and a work item (P4: what to do, read whole when the list cut it, who holds it, its pull requests).

const page = readBacklogPage(BACKLOG_PAGE);
const answer: BacklogAnswer = { available: true, streams: page.streams, items: page.items, unreadable: 0, cut: false };
const iso = (ms: number) => new Date(ms).toISOString();
const NOW = Date.UTC(2026, 11, 25, 22);

describe("a backlog item's words", () => {
    it('says its priority, state, and who holds it', () => {
        expect(page.items.map(itemLine)).toEqual([
            'P2 · Inbox',
            'P1 · Doing · factory-app',
            'P2 · Done',
            'P2 · Inbox',
            'P0 · Review',
        ]);
        expect(stateWord('in_review')).toBe('In review');
        expect(stateWord('')).toBe('Unknown');
    });

    it('lists the facts it has, and names a pull request by its repo and number', () => {
        // No State (the chip under the title says it) and no holder (the Session row says it).
        expect(itemFacts(page.items[1]!, NOW)).toEqual([
            { label: 'Priority', value: 'P1' },
            { label: 'Changed', value: '2 h ago' },
            { label: 'Item', value: 'factory-231' },
        ]);
        expect(pullRequestName('https://github.com/example/socio/pull/231')).toBe('example/socio#231');
        expect(pullRequestName('https://gitlab.example/x/-/merge_requests/2')).toBe(
            'https://gitlab.example/x/-/merge_requests/2',
        );
    });

    it("words a pull request's state and checks, and leaves out checks GitHub gave none of", () => {
        const url = (n: number) => `https://github.com/example/socio/pull/${n}`;
        const states = ['draft', 'open', 'merged', 'closed', 'queued'] as const;
        const checks = ['passing', 'failing', 'pending', 'none', null] as const;
        const item = {
            ...page.items[0]!,
            pullRequests: [...states.map((_, n) => url(n + 1)), url(9)],
            pullRequestsRead: states.map((state, n) => ({
                url: url(n + 1),
                number: n + 1,
                title: `PR ${n + 1}`,
                state,
                checks: checks[n]!,
            })),
        };
        expect(pullRequestRows(item)).toEqual([
            { url: url(1), title: '#1 PR 1', line: 'Draft · Checks passing' },
            { url: url(2), title: '#2 PR 2', line: 'Open · Checks failing' },
            { url: url(3), title: '#3 PR 3', line: 'Merged · Checks running' },
            { url: url(4), title: '#4 PR 4', line: 'Closed · No checks' },
            { url: url(5), title: '#5 PR 5', line: 'Queued' },
            // Not read yet: its address, as before.
            { url: url(9), title: 'example/socio#9', line: null },
        ]);
    });

    it("gives a project's tile the same tone by its id, wherever it is listed", () => {
        expect(projectTone('factory')).toBe(projectTone('factory'));
        expect(new Set(['socio', 'factory', 'erden'].map(projectTone)).size).toBeGreaterThan(1);
    });

    it('keeps every done one, the latest first, and finds one section whole', () => {
        const done = Array.from({ length: SECTION_SHOWN + 2 }, (_, n) => ({
            id: `d-${n}`,
            stream: 'd',
            title: `Done ${n}`,
            category: 'closed',
            updated_at: iso(NOW - n * 60_000),
        }));
        const many = readBacklogPage({ tasks: done });
        const sections = projectSections(
            { available: true, streams: [], items: many.items, unreadable: 0, cut: false },
            'd',
        );
        expect(sections?.done.map((item) => item.id)).toEqual(['d-0', 'd-1', 'd-2', 'd-3', 'd-4', 'd-5', 'd-6']);
        const all = { available: true, streams: [], items: many.items, unreadable: 0, cut: false } as const;
        expect(projectSection(all, 'd', null)?.title).toBe('Done');
        expect(projectSection(all, 'd', null)?.items).toHaveLength(SECTION_SHOWN + 2);
        expect(projectSection(all, 'd', 'inbox')).toEqual({ title: 'Inbox', items: [] });
        expect(projectSection(null, 'd', null)).toBeNull();
        expect(moreLine(2)).toBe('2 more');
    });

    it('groups the open items by state, the in-progress states first, each where it first comes', () => {
        const items = readBacklogPage({
            tasks: [
                { id: 'g-1', stream: 'g', title: 'One', state: 'inbox', category: 'not_started' },
                { id: 'g-2', stream: 'g', title: 'Two', state: 'review', category: 'in_progress' },
                { id: 'g-3', stream: 'g', title: 'Three', state: 'ready', category: 'not_started' },
                { id: 'g-4', stream: 'g', title: 'Four', state: 'doing', category: 'in_progress' },
                { id: 'g-5', stream: 'g', title: 'Five', state: 'review', category: 'in_progress' },
                { id: 'g-6', stream: 'g', title: 'Six', state: 'inbox', category: 'not_started' },
                { id: 'g-7', stream: 'g', title: 'Seven', state: 'parked', category: 'blocked' },
            ],
        }).items;
        const sections = projectSections({ available: true, streams: [], items, unreadable: 0, cut: false }, 'g');
        expect(sections?.groups.map((group) => [group.title, group.items.map((item) => item.id)])).toEqual([
            ['Review', ['g-2', 'g-5']],
            ['Doing', ['g-4']],
            ['Inbox', ['g-1', 'g-6']],
            ['Ready', ['g-3']],
            // A category this app doesn't know is shown with the ones not started, never dropped.
            ['Parked', ['g-7']],
        ]);
    });
});

const navigate = vi.fn();
const whole = { item: null as unknown, asked: [] as string[], fail: false };
const pull = { refresh: null as null | (() => Promise<void>) };
vi.mock('../../src/net/factory/backlog', async (original) => ({
    ...(await original<typeof import('../../src/net/factory/backlog')>()),
    loadBacklogItem: (_connection: unknown, id: string) => {
        whole.asked.push(id);
        return whole.fail ? Promise.reject(new Error('offline')) : Promise.resolve(whole.item);
    },
}));
const openURL = vi.fn((_url: string) => Promise.resolve(true));
const shown = { answer: answer as BacklogAnswer, focused: true, active: [] as boolean[] };
vi.mock('../../src/factory/use-backlog', () => ({
    useBacklog: (_connection: unknown, active: boolean) => {
        shown.active.push(active);
        return { state: { kind: 'ready', list: shown.answer }, refresh: () => Promise.resolve() };
    },
}));
// The phone push's live sessions, as useFactoryResource('sessions') gives them; `asked` is each read's `active`.
const live = { sessions: [] as unknown[], asked: [] as boolean[], failed: false, refreshed: 0 };
vi.mock('../../src/factory/use-resource', () => ({
    useFactoryResource: (_connection: unknown, key: string, options: { active?: boolean } = {}) => {
        if (key !== 'sessions') {
            throw new Error(`unexpected read: ${key}`);
        }
        live.asked.push(options.active ?? true);
        const list = { sessions: live.sessions, now: NOW };
        return {
            state: live.failed ? { kind: 'failed', list: null, error: 'offline' } : { kind: 'ready', list },
            refresh: () => {
                live.refreshed += 1;
                return Promise.resolve();
            },
        };
    },
}));
const liveSession = (id: string, name: string, state = 'working') => ({
    id,
    name,
    label: 'Ada',
    account: null,
    state,
    since: null,
    text: '',
    more: false,
    reply: true,
    undelivered: [],
});
// The Sessions tab's row inside (with its avatar), as P4's live Session row reuses it.
vi.mock('../../src/factory/sessions-screen', () => ({
    RowBody: ({
        row,
        now,
        avatar,
    }: {
        row: { title: string; state: string; preview: string | null; avatar: unknown };
        now: number;
        avatar?: string;
    }) => h('row-body', { title: row.title, state: row.state, preview: row.preview, now, avatar, look: row.avatar }),
}));
// The shared session avatar draws with the theme's native colors: its look is what these tests check.
vi.mock('../../src/factory/session-avatar', () => ({
    SessionAvatar: ({ look, surface, testID }: { look: unknown; surface?: string; testID?: string }) =>
        h('avatar', { look, surface, testID }),
}));
vi.mock('../../src/factory/connection', () => ({ useConnection: () => ({ origin: 'https://factory.example' }) }));
vi.mock('@react-navigation/native', () => ({ useNavigation: () => ({ navigate }), useIsFocused: () => shown.focused }));
vi.mock('../../src/navigation/native-bar', () => ({ useNativeBar: () => {} }));
const banners = { states: [] as unknown[] };
vi.mock('../../src/factory/failure-banners', () => ({
    FailureBanners: ({ states }: { states: unknown[] }) => {
        banners.states = states;
        return null;
    },
}));
vi.mock('react-native', () => ({
    View: (props: Record<string, unknown>) => h('view', props),
    Linking: { openURL: (url: string) => openURL(url) },
}));
vi.mock('../../src/ui', () => ({
    AppSymbol: ({ name }: { name: string }) => h('icon', { name }),
    Banner: ({ children }: { children: ReactNode }) => h('banner', null, h('text', null, children)),
    GroupedCard: ({ children, testID }: { children: ReactNode; testID?: string }) => h('grouped', { testID }, children),
    RowSeparator: () => h('separator'),
    ROW_INSET: 16,
    Screen: ({ children }: { children: ReactNode }) => h('screen', null, children),
    Text: ({ children, variant, testID }: { children: ReactNode; variant?: string; testID?: string }) =>
        h('text', { variant, testID }, children),
    usePullToRefresh: (refresh: () => Promise<void>) => {
        pull.refresh = refresh;
        return null;
    },
}));
vi.mock('../../src/factory/phone-ui', () => ({
    SectionTitle: ({ children }: { children: ReactNode }) => h('text', { variant: 'section' }, children),
    FactoryCard: ({ children, testID }: { children: ReactNode; testID?: string }) => h('card', { testID }, children),
    TapRow: (props: { children: ReactNode; label: string; testID: string; onPress: () => void; chevron?: boolean }) =>
        h(
            'tap-row',
            { label: props.label, testID: props.testID, onPress: props.onPress, chevron: props.chevron },
            props.children,
        ),
}));

const { ItemPage, ProjectPage, SectionPage } = await import('../../src/factory/backlog-pages');

const render = (element: ReturnType<typeof h>) => {
    let tree!: ReactTestRenderer;
    act(() => {
        tree = create(element);
    });
    return tree;
};
const sectionTitles = (tree: ReactTestRenderer) =>
    tree.root
        .findAll((node) => (node.type as unknown) === 'view' && String(node.props.testID ?? '').startsWith('project-'))
        .map((node: ReactTestInstance) => [
            node.props.testID,
            node.findAll((child) => (child.type as unknown) === 'tap-row').map((row) => row.props.label),
        ]);

describe('a project page (P2)', () => {
    it("lists its items by state, in progress first, and opens an item's page", () => {
        const tree = render(h(ProjectPage, { route: { params: { project: 'factory' } } } as never));
        expect(sectionTitles(tree)).toEqual([
            ['project-state-doing', ['Rulo icon, P1 · Doing · factory-app']],
            ['project-state-inbox', ['Native tabs, P2 · Inbox']],
            ['project-sessions', ['factory-app, Working · Rulo icon']],
            ['project-done', ['Sign-in screen, P2 · Done']],
        ]);
        const row = tree.root.find(
            (node) => node.props.testID === 'backlog-item-factory-231' && (node.type as unknown) === 'tap-row',
        );
        act(() => (row.props.onPress as () => void)());
        expect(navigate).toHaveBeenCalledWith('ProjectsItem', { item: 'factory-231' });
    });

    it('lists who holds its in-progress items, opening the live session of exactly that name', () => {
        navigate.mockClear();
        live.asked.length = 0;
        const holderRow = (tree: ReactTestRenderer) =>
            tree.root.find(
                (node) => node.props.testID === 'project-session-factory-app' && (node.type as unknown) === 'tap-row',
            );
        // No live session by that name: the row says what it holds, and isn't a link.
        live.sessions = [liveSession('s-9', 'Factory App')];
        const plain = holderRow(render(h(ProjectPage, { route: { params: { project: 'factory' } } } as never)));
        expect(plain.props.label).toBe('factory-app, Working · Rulo icon');
        expect(plain.props.onPress).toBeNull();
        expect(plain.props.chevron).toBe(false);
        // One by exactly that name: its state, and the row opens it.
        live.sessions = [liveSession('s-9', 'Factory App'), liveSession('s-1', 'factory-app', 'needs-you')];
        const linked = holderRow(render(h(ProjectPage, { route: { params: { project: 'factory' } } } as never)));
        expect(linked.props.label).toBe('factory-app, Needs you · Rulo icon');
        expect(linked.props.chevron).toBe(true);
        act(() => (linked.props.onPress as () => void)());
        expect(navigate).toHaveBeenCalledWith('LiveSession', { id: 's-1' });
        // The sessions are read only while something is held: Socio's items have no holder here.
        live.asked.length = 0;
        const socio = render(h(ProjectPage, { route: { params: { project: 'socio' } } } as never));
        expect(socio.root.findAll((node) => node.props.testID === 'project-sessions')).toEqual([]);
        expect(live.asked.every((active) => !active)).toBe(true);
        live.sessions = [];
    });

    it('names each holder once, with how many items it holds', () => {
        const tasks = [
            {
                id: 'h-1',
                stream: 'factory',
                title: 'One',
                state: 'doing',
                category: 'in_progress',
                holder: 'factory-app',
            },
            {
                id: 'h-2',
                stream: 'factory',
                title: 'Two',
                state: 'review',
                category: 'in_progress',
                holder: 'factory-app',
            },
            { id: 'h-3', stream: 'factory', title: 'Three', state: 'doing', category: 'in_progress', holder: 'gates' },
            { id: 'h-4', stream: 'factory', title: 'Four', state: 'inbox', category: 'not_started', holder: 'later' },
        ];
        shown.answer = { ...answer, items: readBacklogPage({ tasks }).items };
        const tree = render(h(ProjectPage, { route: { params: { project: 'factory' } } } as never));
        expect(sectionTitles(tree).find(([id]) => id === 'project-sessions')).toEqual([
            'project-sessions',
            ['factory-app, Working · One and 1 more', 'gates, Working · Three'],
        ]);
        shown.answer = answer;
    });

    it("says the project is gone when the backlog doesn't have it", () => {
        const tree = render(h(ProjectPage, { route: { params: { project: 'nope' } } } as never));
        expect(
            tree.root.findAll((node) => (node.type as unknown) === 'text').map((node) => node.props.children),
        ).toEqual(["This project isn't in the backlog anymore."]);
    });
});

describe('the shared session avatar on P2 and P4', () => {
    it("gives P2's holders the live session's project letter and agent badge, else the holder's letter", () => {
        live.sessions = [
            {
                ...liveSession('s-1', 'factory-app', 'working'),
                harness: 'claude',
                project: { id: 'p1', name: 'socio', letter: 'S' },
            },
        ];
        const tree = render(h(ProjectPage, { route: { params: { project: 'factory' } } } as never));
        const avatar = tree.root.find(
            (node) => node.props.testID === 'project-session-factory-app-avatar' && (node.type as unknown) === 'avatar',
        );
        expect(avatar.props.surface).toBe('card');
        // The row's label names the agent the badge shows.
        expect(
            tree.root.find(
                (node) => node.props.testID === 'project-session-factory-app' && (node.type as unknown) === 'tap-row',
            ).props.label,
        ).toBe('factory-app, Working · Rulo icon, Claude');
        expect(avatar.props.look).toEqual({
            letter: 'S',
            tone: projectTone('socio'),
            badge: { icon: 'sparkle', tone: 'orange', filled: true, name: 'Claude' },
        });
        live.sessions = [];
        const plain = render(h(ProjectPage, { route: { params: { project: 'factory' } } } as never)).root.find(
            (node) => node.props.testID === 'project-session-factory-app-avatar' && (node.type as unknown) === 'avatar',
        );
        expect(plain.props.look).toEqual({ letter: 'F', tone: projectTone('factory-app'), badge: null });
    });
});

describe('the live sessions on P2 and P4', () => {
    it('shows a failed sessions read in the banners and reads it again on a pull, only where something is held', async () => {
        live.failed = true;
        const held = [
            [ProjectPage, { project: 'factory' }],
            [ItemPage, { item: 'factory-231' }],
        ] as const;
        for (const [page, params] of held) {
            live.refreshed = 0;
            render(h(page as never, { route: { params } } as never));
            expect(banners.states).toContainEqual({ kind: 'failed', list: null, error: 'offline' });
            await act(async () => {
                await pull.refresh!();
            });
            expect(live.refreshed).toBe(1);
        }
        // Nothing held: the sessions read isn't shown or read again.
        const unheld = [
            [ProjectPage, { project: 'socio' }],
            [ItemPage, { item: 'factory-227' }],
        ] as const;
        for (const [page, params] of unheld) {
            live.refreshed = 0;
            render(h(page as never, { route: { params } } as never));
            expect(banners.states).toHaveLength(1);
            await act(async () => {
                await pull.refresh!();
            });
            expect(live.refreshed).toBe(0);
        }
        live.failed = false;
    });
});

describe('an item page (P4)', () => {
    it("shows a live holder like the board's Session row: avatar letter, name, state · account, last line", () => {
        live.sessions = [
            {
                ...liveSession('s-1', 'factory-app', 'working'),
                account: 'Claude main',
                text: 'Wiring it into app.config…',
            },
        ];
        const tree = render(h(ItemPage, { route: { params: { item: 'factory-231' } } } as never));
        const row = tree.root.find(
            (node) => node.props.testID === 'item-session-row' && (node.type as unknown) === 'tap-row',
        );
        const body = row.find((node) => (node.type as unknown) === 'row-body');
        // The shared avatar on the card: the session's own letter (no project in the push here), no badge (no harness).
        expect(body.props.avatar).toBe('card');
        expect(body.props.look).toEqual({ letter: 'F', tone: projectTone('factory-app'), badge: null });
        expect(row.props.label).toBe('Session: factory-app. Working · Claude main. Ada. Wiring it into app.config…');
        expect([body.props.title, body.props.state, body.props.preview]).toEqual([
            'factory-app',
            'Working · Claude main',
            'Wiring it into app.config…',
        ]);
        // Its time is on the broker's clock (the list's `now`), as the Sessions tab's, never this phone's.
        live.sessions = [{ ...liveSession('s-1', 'factory-app', 'working'), since: NOW - 4 * 60_000 }];
        vi.useFakeTimers({ now: NOW + 60 * 60_000 });
        try {
            const timed = render(h(ItemPage, { route: { params: { item: 'factory-231' } } } as never)).root.find(
                (node) => node.props.testID === 'item-session-row' && (node.type as unknown) === 'tap-row',
            );
            expect(timed.props.label).toBe('Session: factory-app. Working. Ada. 4 min');
            expect(timed.find((node) => (node.type as unknown) === 'row-body').props.now).toBe(NOW);
        } finally {
            vi.useRealTimers();
        }
        // Without a last line, none shows; without an account, the state alone.
        live.sessions = [liveSession('s-1', 'factory-app', 'needs-you')];
        const quiet = render(h(ItemPage, { route: { params: { item: 'factory-231' } } } as never))
            .root.find((node) => node.props.testID === 'item-session-row' && (node.type as unknown) === 'tap-row')
            .find((node) => (node.type as unknown) === 'row-body');
        expect([quiet.props.state, quiet.props.preview]).toEqual(['Waiting on you', null]);
        live.sessions = [];
    });

    it('puts the pull request right after the session, and the facts last, as the board leads with them', () => {
        const tree = render(h(ItemPage, { route: { params: { item: 'factory-231' } } } as never));
        const order = tree.root
            .findAll(
                (node) =>
                    ['item-statement', 'item-session', 'item-pull-requests', 'item-facts'].includes(
                        String(node.props.testID),
                    ) && ['view', 'grouped'].includes(node.type as unknown as string),
            )
            .map((node) => node.props.testID);
        expect([...new Set(order)]).toEqual(['item-statement', 'item-session', 'item-pull-requests', 'item-facts']);
    });

    it('shows who holds it as its Session, opening the live session of exactly that name, or Nobody yet', () => {
        navigate.mockClear();
        const sessionRow = (item: string) =>
            render(h(ItemPage, { route: { params: { item } } } as never)).root.find(
                (node) => node.props.testID === 'item-session-row' && (node.type as unknown) === 'tap-row',
            );
        live.sessions = [];
        const plain = sessionRow('factory-231');
        expect(plain.props.label).toBe('Session: factory-app');
        expect(plain.props.onPress).toBeNull();
        live.sessions = [liveSession('s-1', 'factory-app', 'idle')];
        const linked = sessionRow('factory-231');
        expect(linked.props.label).toBe('Session: factory-app. Your turn. Ada');
        expect(linked.props.chevron).toBe(true);
        act(() => (linked.props.onPress as () => void)());
        expect(navigate).toHaveBeenCalledWith('LiveSession', { id: 's-1' });
        live.asked.length = 0;
        const nobody = sessionRow('factory-227');
        expect(nobody.props.label).toBe('Session: Nobody yet');
        expect(nobody.props.onPress).toBeNull();
        expect(live.asked.every((active) => !active)).toBe(true);
        live.sessions = [];
    });

    it('says what to do, its facts, and opens each pull request in the browser', () => {
        const tree = render(h(ItemPage, { route: { params: { item: 'factory-227' } } } as never));
        const words = tree.root.findAll((node) => (node.type as unknown) === 'text').map((node) => node.props.children);
        expect(words.slice(0, 2)).toEqual(['Sign-in screen', 'Factory · Done']);
        const prs = tree.root.findAll(
            (node) => (node.type as unknown) === 'tap-row' && String(node.props.testID).startsWith('item-pr-'),
        );
        // The merged one is read (no checks to say: the token couldn't read them); the pending one shows its address.
        expect(prs.map((node) => node.props.label)).toEqual(['#227 Sign-in screen, Merged', 'example/socio#229']);
        expect(prs.map((node) => node.props.chevron)).toEqual([true, true]);
        act(() => (prs[1]!.props.onPress as () => void)());
        expect(openURL).toHaveBeenCalledWith('https://github.com/example/socio/pull/229');
        act(() => (prs[0]!.props.onPress as () => void)());
        expect(openURL).toHaveBeenCalledWith('https://github.com/example/socio/pull/227');
        expect(words).toContain('Pull requests');
    });

    it('shows a read pull request like the board: its icon, its title, then its state and checks', () => {
        const tree = render(h(ItemPage, { route: { params: { item: 'factory-231' } } } as never));
        const section = tree.root.find(
            (node) => node.props.testID === 'item-pull-requests' && (node.type as unknown) === 'view',
        );
        const texts = section.findAll((node) => (node.type as unknown) === 'text').map((node) => node.props.children);
        expect(texts).toEqual(['Pull request', '#231 Rulo icon', 'Draft · Checks running']);
        expect(section.findAll((node) => (node.type as unknown) === 'icon').map((node) => node.props.name)).toEqual([
            'git-pull-request',
        ]);
    });

    it('leads with What to do, then the state as a chip under the title', () => {
        const tree = render(h(ItemPage, { route: { params: { item: 'factory-231' } } } as never));
        const texts = tree.root
            .findAll((node) => (node.type as unknown) === 'text')
            .map((node) => node.props.children as string);
        expect(texts.slice(0, 5)).toEqual([
            'Rulo icon',
            'Factory · Doing',
            'Doing',
            'What to do',
            'Render Rulo at rest pose on charcoal, check it at 60 px, and wire it into the app config.',
        ]);
        const chip = tree.root.find(
            (node) => node.props.testID === 'item-state-chip' && (node.type as unknown) === 'view',
        );
        expect(chip.props.accessibilityLabel).toBe('State: Doing');
        // Board P4: the title sits under the bar at a heading's size, not as a large title.
        const title = tree.root.find((node) => node.props.testID === 'item-title' && (node.type as unknown) === 'text');
        expect(title.props.variant).toBe('heading');
        const card = tree.root.find((node) => (node.type as unknown) === 'card');
        expect(card.findAll((node) => (node.type as unknown) === 'text').map((node) => node.props.children)).toEqual([
            'Render Rulo at rest pose on charcoal, check it at 60 px, and wire it into the app config.',
        ]);
        // Not cut: never read again alone.
        expect(whole.asked).toEqual([]);
    });

    it('reads a cut statement whole, and keeps the cut one until that answers', async () => {
        const full = 'Draw each row with its project letter. '.repeat(20).trim();
        const cut = { ...page.items[1]!, statement: `${full.slice(0, 299)}…`, statementMore: true };
        shown.answer = { ...answer, items: [cut] };
        whole.item = { ...cut, statement: full, statementMore: false };
        const tree = render(h(ItemPage, { route: { params: { item: 'factory-231' } } } as never));
        const statement = () =>
            tree.root
                .find((node) => (node.type as unknown) === 'card')
                .findAll((node) => (node.type as unknown) === 'text')
                .map((node) => node.props.children)
                .at(-1);
        expect(statement()).toBe(cut.statement);
        await act(async () => {
            await Promise.resolve();
        });
        expect(statement()).toBe(full);
        expect(whole.asked).toEqual(['factory-231']);
        // Edited and no longer cut: the list's copy, never the old whole one.
        shown.answer = { ...answer, items: [{ ...cut, statement: 'Shorter now.', statementMore: false }] };
        act(() => tree.update(h(ItemPage, { route: { params: { item: 'factory-231' } } } as never)));
        expect(statement()).toBe('Shorter now.');
        // Edited and still cut: read again for the new copy.
        const edited = { ...cut, statement: `${'x'.repeat(299)}…`, updatedAt: cut.updatedAt! + 1 };
        shown.answer = { ...answer, items: [edited] };
        whole.item = { ...edited, statement: 'x'.repeat(400), statementMore: false };
        act(() => tree.update(h(ItemPage, { route: { params: { item: 'factory-231' } } } as never)));
        expect(statement()).toBe(edited.statement);
        await act(async () => {
            await Promise.resolve();
        });
        expect(statement()).toBe('x'.repeat(400));
        expect(whole.asked).toEqual(['factory-231', 'factory-231']);
        shown.answer = answer;
        whole.item = null;
        whole.asked.length = 0;
    });

    it('says when the whole statement could not be read, and reads it again on a pull', async () => {
        const full = 'Whole text. '.repeat(40).trim();
        const cut = { ...page.items[1]!, statement: `${full.slice(0, 299)}…`, statementMore: true };
        shown.answer = { ...answer, items: [cut] };
        whole.fail = true;
        const tree = render(h(ItemPage, { route: { params: { item: 'factory-231' } } } as never));
        await act(async () => {
            await Promise.resolve();
        });
        const note = () =>
            tree.root.findAll((node) => node.props.testID === 'item-statement-cut' && (node.type as unknown) === 'text')
                .length;
        expect(note()).toBe(1);
        whole.fail = false;
        whole.item = { ...cut, statement: full, statementMore: false };
        await act(async () => {
            await pull.refresh!();
        });
        await act(async () => {
            await Promise.resolve();
        });
        expect(note()).toBe(0);
        expect(
            tree.root
                .find((node) => (node.type as unknown) === 'card')
                .findAll((node) => (node.type as unknown) === 'text')
                .map((node) => node.props.children)
                .at(0),
        ).toBe(full);
        expect(whole.asked).toEqual(['factory-231', 'factory-231']);
        shown.answer = answer;
        whole.item = null;
        whole.asked.length = 0;
    });

    it('reads a cut statement only while the page shows', () => {
        const cut = { ...page.items[1]!, statement: 'Cut…', statementMore: true };
        shown.answer = { ...answer, items: [cut] };
        shown.focused = false;
        render(h(ItemPage, { route: { params: { item: 'factory-231' } } } as never));
        expect(whole.asked).toEqual([]);
        shown.focused = true;
        shown.answer = answer;
    });
});

const words = (tree: ReactTestRenderer) =>
    tree.root.findAll((node) => (node.type as unknown) === 'text').map((node) => node.props.children as string);
const projectPage = (project: string) => render(h(ProjectPage, { route: { params: { project } } } as never));
const itemPage = (item: string) => render(h(ItemPage, { route: { params: { item } } } as never));

describe('the pages when the backlog is short or not shared', () => {
    beforeEach(() => {
        shown.answer = answer;
        shown.focused = true;
        shown.active.length = 0;
    });

    it('warns when items could not be read, and says neither "nothing here" nor "gone"', () => {
        shown.answer = { ...answer, items: answer.items.filter((item) => item.stream !== 'erden'), unreadable: 2 };
        const partial = "2 items in the backlog couldn't be read, so what shows here may be short.";
        expect(words(projectPage('erden'))).toEqual([partial]);
        expect(words(itemPage('erden-12'))).toEqual([partial, NOT_IN_WHAT_WAS_READ]);
        expect(words(projectPage('factory'))[0]).toBe(partial);
    });

    it('warns when the read stopped short, and says neither "nothing here" nor "gone"', () => {
        shown.answer = { ...answer, items: answer.items.filter((item) => item.stream !== 'erden'), cut: true };
        expect(words(projectPage('erden'))).toEqual([BACKLOG_CUT]);
        expect(words(projectPage('nope'))).toEqual([BACKLOG_CUT, NOT_IN_WHAT_WAS_READ]);
        expect(words(itemPage('erden-12'))).toEqual([BACKLOG_CUT, NOT_IN_WHAT_WAS_READ]);
    });

    it('says the backlog is not shared, or kept to admins, never that the project or item is gone', () => {
        shown.answer = { available: false, why: 'missing' };
        expect(words(projectPage('factory'))).toEqual([BACKLOG_UNAVAILABLE]);
        expect(words(itemPage('factory-231'))).toEqual([BACKLOG_UNAVAILABLE]);
        shown.answer = { available: false, why: 'refused' };
        expect(words(projectPage('factory'))).toEqual([BACKLOG_ADMINS_ONLY]);
        expect(words(itemPage('factory-231'))).toEqual([BACKLOG_ADMINS_ONLY]);
    });

    it('counts every done item in its heading, shows five, and opens the rest from "N more"', () => {
        const done = Array.from({ length: SECTION_SHOWN + 2 }, (_, n) => ({
            id: `d-${n}`,
            stream: 'factory',
            title: `Done ${n}`,
            category: 'closed',
            updated_at: iso(NOW - n * 60_000),
        }));
        shown.answer = { ...answer, items: readBacklogPage({ tasks: done }).items };
        const tree = projectPage('factory');
        const section = tree.root.find(
            (node) => node.props.testID === 'project-done' && (node.type as unknown) === 'view',
        );
        expect(words({ root: section } as never).slice(0, 2)).toEqual(['Done', '7']);
        const rows = section.findAll((node) => (node.type as unknown) === 'tap-row');
        expect(rows.map((row) => row.props.testID)).toEqual([
            ...done.slice(0, SECTION_SHOWN).map((item) => `backlog-item-${item.id}`),
            'project-done-more',
        ]);
        expect(rows.at(-1)?.props.label).toBe('2 more, Done');
        navigate.mockClear();
        act(() => (rows.at(-1)!.props.onPress as () => void)());
        expect(navigate).toHaveBeenCalledWith('ProjectsSection', { project: 'factory', state: null });
    });

    it('caps each open state at five, with no "N more" row on a section that fits', () => {
        const inbox = Array.from({ length: 133 }, (_, n) => ({
            id: `i-${n}`,
            stream: 'factory',
            title: `Inbox ${n}`,
            state: 'inbox',
            category: 'not_started',
        }));
        const doing = [{ id: 'w-1', stream: 'factory', title: 'Working', state: 'doing', category: 'in_progress' }];
        shown.answer = { ...answer, items: readBacklogPage({ tasks: [...doing, ...inbox] }).items };
        const tree = projectPage('factory');
        const rowsOf = (id: string) =>
            tree.root
                .find((node) => node.props.testID === id && (node.type as unknown) === 'view')
                .findAll((node) => (node.type as unknown) === 'tap-row');
        expect(rowsOf('project-state-doing').map((row) => row.props.testID)).toEqual(['backlog-item-w-1']);
        const rows = rowsOf('project-state-inbox');
        expect(rows).toHaveLength(SECTION_SHOWN + 1);
        expect(rows.at(-1)?.props.label).toBe('128 more, Inbox');
        navigate.mockClear();
        act(() => (rows.at(-1)!.props.onPress as () => void)());
        expect(navigate).toHaveBeenCalledWith('ProjectsSection', { project: 'factory', state: 'inbox' });
    });

    it("lists a whole section on its own page, every row, and says so when it's empty", () => {
        const inbox = Array.from({ length: 133 }, (_, n) => ({
            id: `i-${n}`,
            stream: 'factory',
            title: `Inbox ${n}`,
            state: 'inbox',
            category: 'not_started',
        }));
        shown.answer = { ...answer, items: readBacklogPage({ tasks: inbox }).items };
        const tree = render(h(SectionPage, { route: { params: { project: 'factory', state: 'inbox' } } } as never));
        const rows = tree.root.findAll((node) => (node.type as unknown) === 'tap-row');
        expect(rows).toHaveLength(133);
        expect(words(tree).slice(0, 2)).toEqual(['Inbox', '133']);
        navigate.mockClear();
        act(() => (rows[40]!.props.onPress as () => void)());
        expect(navigate).toHaveBeenCalledWith('ProjectsItem', { item: 'i-40' });
        const empty = render(h(SectionPage, { route: { params: { project: 'factory', state: 'review' } } } as never));
        expect(words(empty)).toEqual([SECTION_EMPTY]);
        shown.answer = { available: false, why: 'refused' };
        const refused = render(h(SectionPage, { route: { params: { project: 'factory', state: null } } } as never));
        expect(words(refused)).toEqual([BACKLOG_ADMINS_ONLY]);
    });

    it('reads the backlog only while the page shows', () => {
        shown.focused = false;
        projectPage('factory');
        itemPage('factory-231');
        render(h(SectionPage, { route: { params: { project: 'factory', state: null } } } as never));
        expect(shown.active).toEqual([false, false, false]);
    });
});
