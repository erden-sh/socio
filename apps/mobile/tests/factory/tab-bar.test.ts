import { createElement as h, type ReactNode } from 'react';
import { act, create } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

import { loadWord, machineCount, machineRowLine, machineSessions } from '../../src/factory/capacity-view';
import { createFixtureBroker } from '../../src/factory/dev/fixture-broker';
import { inboxSections, needsYouCards, sessionAskKind } from '../../src/factory/inbox-view';
import { sessionRows } from '../../src/factory/sessions-view';
import {
    FILTER_ON_SYMBOL,
    INBOX_SHOW,
    type InboxShow,
    SESSIONS_SHOW,
    type SessionsShow,
    showCards,
    showRows,
    WORKSPACE_TILE,
    workspaceLetter,
} from '../../src/factory/tab-bar-view';
import type { Machine } from '../../src/net/factory/machines';
import { type FactorySession, readSessions } from '../../src/net/factory/sessions';
import { readWaiting } from '../../src/net/factory/waiting';
import { readWork, type WorkList, type WorkTask } from '../../src/net/factory/work';

// The Factory tab roots' bars (board I1, S1, P1, C1): the avatar, ⊕ and a filter over what the tab read; and
// C1's machine rows.

describe("a tab's filter, over the fixture broker's lists", () => {
    const fixture = createFixtureBroker();
    const read = async (path: string) => {
        const response = await fixture.fetch(`${fixture.origin}${path}`, { method: 'GET', headers: {} });
        return response.json() as Promise<unknown>;
    };

    it("shows Needs you's cards of one kind, a session's question or form among the questions", async () => {
        const cards = needsYouCards(inboxSections(readWaiting(await read('/api/waiting'))));
        const kinds = (show: InboxShow) =>
            showCards(cards, show).map((card) =>
                card.type === 'approval' && card.interactive ? `${sessionAskKind(card)}` : card.type,
            );
        expect(showCards(cards, 'all')).toHaveLength(cards.length);
        expect(new Set(kinds('questions'))).toEqual(new Set(['question', 'form']));
        expect(new Set(kinds('approvals'))).toEqual(new Set(['approval', 'permission']));
        expect(kinds('sessions').every((kind) => kind === 'session')).toBe(true);
        expect(kinds('signins').every((kind) => kind === 'signin')).toBe(true);
        expect(INBOX_SHOW.map((choice) => choice.label)).toEqual([
            'Everything',
            'Questions',
            'Approvals',
            'Sessions',
            'Sign-ins',
        ]);
    });

    it("shows Sessions' rows by what each is: a parked task is held, not waiting on you", async () => {
        const rows = sessionRows(
            readWork(await read('/api/work')).tasks,
            readSessions(await read('/api/sessions')).sessions,
            readWaiting(await read('/api/waiting')),
        );
        const states = (show: SessionsShow) => showRows(rows, show).map((row) => row.state);
        expect(states('all')).toHaveLength(rows.length);
        expect(new Set(states('attention'))).toEqual(new Set(['Waiting on you']));
        expect(states('held')).toContain('Parked: the 5-hour limit');
        expect(states('attention')).not.toContain('Parked: the 5-hour limit');
        expect(new Set(states('working'))).toEqual(new Set(['Working']));
        expect(states('done')).toContain('Done');
        expect(states('done')).not.toContain('State unknown');
    });

    it('keeps a queued task out of Idle or done, and a state the app does not know only under Everything', () => {
        const queued = sessionRows([QUEUED as WorkTask], [], null);
        expect(showRows(queued, 'held')).toHaveLength(1);
        expect(showRows(queued, 'done')).toHaveLength(0);
        const unknown = sessionRows(
            [
                { ...QUEUED, id: 't-open', state: 'future_state' } as WorkTask,
                { ...QUEUED, id: 't-closed', state: 'future_state', open: false } as WorkTask,
            ],
            [UNKNOWN_SESSION],
            null,
        );
        expect(unknown).toHaveLength(3);
        expect(showRows(unknown, 'all')).toHaveLength(3);
        // With an ask of yours open on each, an unknown state still stays out of Waiting on you.
        const waiting = readWaiting({
            now: 0,
            items: ['t-open', 't-closed'].map((task, index) => ({
                type: 'question',
                task,
                goal: 'Goal',
                question: 'q-1',
                text: 'Which?',
                account: null,
                label: 'Ada',
                at: index,
            })),
        });
        const asked = sessionRows(
            [
                { ...QUEUED, id: 't-open', state: 'future_state' } as WorkTask,
                { ...QUEUED, id: 't-closed', state: 'future_state', open: false } as WorkTask,
            ],
            [],
            waiting,
        );
        expect(asked.map((row) => row.state)).toEqual(['Waiting on you', 'Waiting on you']);
        expect(showRows(asked, 'attention')).toEqual([]);
        // A known waiting task with no ask in view (the waiting list unread) is held.
        expect(showRows(sessionRows([{ ...QUEUED, state: 'waiting' } as WorkTask], [], null), 'held')).toHaveLength(1);
        expect(
            SESSIONS_SHOW.flatMap((choice) => (choice.value === 'all' ? [] : showRows(unknown, choice.value))),
        ).toEqual([]);
    });
});

const QUEUED = {
    id: 't-q',
    parent: null,
    state: 'queued',
    kind: null,
    goal: 'Queued work',
    label: 'Ada',
    account: null,
    waitReason: null,
    sessionState: null,
    parkReason: null,
    turns: 0,
    pct5h: null,
    pct7d: null,
    updated: 0,
    open: true,
    chat: true,
};
const UNKNOWN_SESSION = {
    id: 's-x',
    name: 'Mystery',
    label: 'Ada',
    account: null,
    state: 'unknown',
    since: null,
    text: '',
    more: false,
    reply: false,
    undelivered: [],
} as unknown as FactorySession;

describe("C1's machine rows", () => {
    const machine = (over: Partial<Machine> = {}): Machine => ({
        id: 'local',
        label: null,
        state: 'ok',
        load5: 6,
        cores: 24,
        memoryUsed: 0.5,
        gatesRunning: 1,
        gatesQueued: null,
        readAt: 0,
        ...over,
    });
    const task = (id: string, state: string) => ({ id, state }) as WorkTask;
    const work = {
        tasks: [task('t-1', 'running'), task('t-2', 'waiting'), task('t-3', 'queued'), task('t-4@rog', 'running')],
    } as unknown as WorkList;

    it('counts the tasks and the interactive sessions on each machine, by the machine each names', () => {
        // A broker reached directly names no machine: everything is its own machine's.
        const direct = { sessions: [{}, {}, {}], now: 0 } as never;
        expect(machineSessions(machine(), work, direct)).toBe(5);
        expect(machineSessions(machine({ id: 'rog' }), work, direct)).toBe(1);
        // Through the plugin (its Live board, no machines read), each session names its machine.
        const plugin = { sessions: [{ machine: 'alpha' }, { machine: 'beta' }, { machine: 'beta' }], now: 0 } as never;
        const none = { tasks: [] } as unknown as WorkList;
        expect(machineSessions(machine({ id: 'alpha' }), none, plugin)).toBe(1);
        expect(machineSessions(machine({ id: 'beta' }), none, plugin)).toBe(2);
        expect(machineSessions(machine(), none, plugin)).toBe(0);
        expect(machineSessions(machine(), work, null)).toBeNull();
        expect(machineSessions(machine(), null, direct)).toBeNull();
    });

    it("takes a machine's own reading over the lists, and gives no count for one that doesn't answer", () => {
        const direct = { sessions: [{}], now: 0 } as never;
        expect(machineCount(machine({ sessions: 8 }), work, direct)).toBe(8);
        expect(machineCount(machine({ sessions: null }), work, direct)).toBe(3);
        expect(machineCount(machine({ state: 'offline', sessions: null }), work, direct)).toBeNull();
    });

    it('says its sessions and its load in a word, and why not when it does not answer', () => {
        expect(machineRowLine(machine(), 3, 0)).toBe('3 sessions · load OK');
        expect(machineRowLine(machine({ load5: 21 }), 1, 0)).toBe('1 session · load busy');
        expect(machineRowLine(machine({ load5: 30 }), null, 0)).toBe('overloaded');
        expect(machineRowLine(machine({ cores: null }), 0, 0)).toBe('0 sessions · Load 6.0');
        expect(machineRowLine(machine({ state: 'unreachable', readAt: null }), 2, 0)).toBe('Unreachable');
        expect(loadWord(machine({ load5: null }))).toBeNull();
    });
});

const bars: unknown[] = [];
vi.mock('../../src/navigation/native-bar', () => ({ useNativeBar: (bar: unknown) => bars.push(bar) }));
const scope = { open: false };
const SCOPE = { id: 'scope-1', workspace: { id: 'w-1', name: 'Ingenio', origin: 'https://ingenio.example' } };
vi.mock('../../src/live/scope-context', () => ({
    useHasWorkspaceScope: () => scope.open,
    useWorkspaceScope: () => SCOPE,
}));
const menus: { title?: string; actions: { name: string; label: string }[]; onAction: (name: string) => void }[] = [];
vi.mock('../../src/screens/action-menu', () => ({
    useActionMenu: () => ({ open: (request: (typeof menus)[number]) => menus.push(request), element: null }),
}));
const signOuts: string[] = [];
vi.mock('../../src/screens/sign-out-ask', () => ({
    askThenSignOut: (id: string) => {
        signOuts.push(id);
        return Promise.resolve();
    },
}));
vi.mock('../../src/ui', () => ({
    Squircle: (props: { color: unknown; children: ReactNode }) => h('tile', { color: props.color }, props.children),
    Text: (props: { children: ReactNode }) => h('letter', null, props.children),
}));
vi.mock('../../src/shell/account', () => ({
    workspaceName: (_state: unknown, workspace: { name: string }) => workspace.name,
}));
// The workspace's logo as the phone keeps it (null: none on the phone).
const logo = { path: null as string | null };
vi.mock('../../src/screens/workspace-logo', () => ({
    useWorkspaceLogoPath: () => logo.path,
    WorkspaceLogo: (props: { path: string; size: number }) => h('logo', { path: props.path, size: props.size }),
}));
vi.mock('../../src/factory/phone-ui', () => ({
    TapAvatar: (props: { children: ReactNode; label: string; onPress: () => void }) =>
        h('avatar', { label: props.label, onPress: props.onPress }, props.children),
}));

const { useTabRootBar } = await import('../../src/factory/tab-bar');

describe("the workspace tile's letter", () => {
    it("is the name's first letter or digit, upper-cased", () => {
        expect(workspaceLetter('ING')).toBe('I');
        expect(workspaceLetter('erden')).toBe('E');
        expect(workspaceLetter('  (7) labs')).toBe('7');
        expect(workspaceLetter('ñandú')).toBe('Ñ');
        expect(workspaceLetter('ing.socio.example')).toBe('I');
        expect(workspaceLetter(' — ')).toBe('?');
    });
});

describe("a tab root's bar", () => {
    it('leads with the avatar, then ⊕ at the end and the filter beside it, its choice checked', () => {
        const onChange = vi.fn();
        const add = vi.fn();
        function Root() {
            useTabRootBar({
                add: { id: 'inbox-new', label: 'New session', onPress: add },
                filter: { id: 'inbox', label: 'Show', choices: INBOX_SHOW, value: 'approvals', onChange },
            });
            return null;
        }
        bars.length = 0;
        act(() => {
            create(h(Root));
        });
        const bar = bars.at(-1) as {
            left: { id: string }[];
            right: {
                id: string;
                onPress: () => void;
                menu?: { actions: { name: string; checked: boolean }[]; onAction: (name: string) => void };
            }[];
        };
        expect(bar.left.map((item) => item.id)).toEqual(['factory-workspace']);
        expect(bar.right.map((item) => item.id)).toEqual(['inbox-new', 'inbox-filter']);
        bar.right[0]!.onPress();
        expect(add).toHaveBeenCalled();
        // A choice other than Everything is on: the filled symbol, and the label names it (socio-222).
        expect(bar.right[1]).toMatchObject({ symbol: FILTER_ON_SYMBOL, label: 'Show: Approvals' });
        const menu = bar.right[1]!.menu!;
        expect(menu.actions.filter((action) => action.checked).map((action) => action.name)).toEqual(['approvals']);
        menu.onAction('questions');
        expect(onChange).toHaveBeenCalledWith('questions');
    });

    it('has only the avatar on a tab with no button to show', () => {
        function Root() {
            useTabRootBar({});
            return null;
        }
        bars.length = 0;
        act(() => {
            create(h(Root));
        });
        expect(bars.at(-1)).toMatchObject({ left: [{ id: 'factory-workspace' }], right: [] });
    });

    it("opens the workspace's menu from the avatar, and signs out of that workspace", () => {
        function Root() {
            useTabRootBar({});
            return null;
        }
        bars.length = 0;
        act(() => {
            create(h(Root));
        });
        const item = (bars.at(-1) as { left: { element: () => ReturnType<typeof h> }[] }).left[0]!;
        scope.open = true;
        let tree!: ReturnType<typeof create>;
        act(() => {
            tree = create(item.element());
        });
        const avatar = tree.root.find((node) => (node.type as unknown) === 'avatar');
        expect(avatar.props.label).toBe('Ingenio, workspace');
        // No logo on the phone: the board's tile (I1, S1, P1), the name's letter on the teal gradient, never the mascot.
        expect(avatar.findByType('tile' as never).props.color).toEqual(WORKSPACE_TILE);
        expect(avatar.findByType('letter' as never).props.children).toBe('I');
        expect(avatar.findAllByType('logo' as never)).toEqual([]);
        act(() => (avatar.props.onPress as () => void)());
        const menu = menus.at(-1)!;
        expect(menu.title).toBe('Ingenio');
        expect(menu.actions.map((action) => action.label)).toEqual(['Sign out']);
        menu.onAction('sign-out');
        expect(signOuts).toEqual(['w-1']);
        scope.open = false;
    });

    it("shows the workspace's own logo in its own shape, as Socio does, with no glass circle behind it", () => {
        function Root() {
            useTabRootBar({});
            return null;
        }
        bars.length = 0;
        act(() => {
            create(h(Root));
        });
        const item = (bars.at(-1) as { left: { bare?: boolean; element: () => ReturnType<typeof h> }[] }).left[0]!;
        // `bare`: the bar draws no shared glass behind it (the 6053 feedback: a circle around the squircle).
        expect(item.bare).toBe(true);
        scope.open = true;
        logo.path = '/store/w-1/logo.png';
        let tree!: ReturnType<typeof create>;
        act(() => {
            tree = create(item.element());
        });
        const avatar = tree.root.find((node) => (node.type as unknown) === 'avatar');
        expect(avatar.findByType('logo' as never).props).toEqual({ path: '/store/w-1/logo.png', size: 32 });
        expect(avatar.findAllByType('tile' as never)).toEqual([]);
        scope.open = false;
        logo.path = null;
    });

    it("shows a tile, with no menu, where no workspace is open (the fixture build): the Factory's letter", () => {
        function Root() {
            useTabRootBar({});
            return null;
        }
        bars.length = 0;
        act(() => {
            create(h(Root));
        });
        const item = (bars.at(-1) as { left: { element: () => ReturnType<typeof h> }[] }).left[0]!;
        let tree!: ReturnType<typeof create>;
        act(() => {
            tree = create(item.element());
        });
        expect(tree.root.findAll((node) => (node.type as unknown) === 'avatar')).toEqual([]);
        expect(tree.root.findByType('letter' as never).props.children).toBe('F');
    });
});
