import { createElement as h, type ReactNode } from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
    dismissAllProblem,
    FINISHED_RECENT_MS,
    finishedEarlierLine,
    finishedRowLine,
    finishedSplit,
} from '../../src/factory/inbox-view';
import type { BrokerConnection, WaitingResult } from '../../src/net/factory/waiting';

// The Inbox's Finished section (board I1): the last day's items, then the older ones folded into one
// line that opens on a tap, with Dismiss all, which dismisses each older one through its own ack.

const NOW = Date.UTC(2026, 11, 25, 22, 20);
const HOUR = 3_600_000;
const result = (task: string, hoursAgo: number, rev = 1): WaitingResult =>
    ({
        type: 'result',
        task,
        goal: `Goal of ${task}`,
        account: 'Claude main',
        label: 'Main',
        chat: true,
        state: 'done',
        rev,
        text: '',
        more: false,
        at: NOW - hoursAgo * HOUR,
    }) as WaitingResult;

describe('which finished items fold', () => {
    it('keeps the last day apart from older ones, each newest first', () => {
        const split = finishedSplit([result('a', 1), result('b', 23.9), result('c', 24), result('d', 72)], NOW);
        expect(split.recent.map((item) => item.task)).toEqual(['a', 'b']);
        expect(split.earlier.map((item) => item.task)).toEqual(['c', 'd']);
        expect(FINISHED_RECENT_MS).toBe(24 * HOUR);
    });

    it("words a row's second line from what it said and where, and Failed first when it failed", () => {
        expect(finishedRowLine({ ...result('a', 1), text: '\nPR #227 merged.\nmore', label: 'Factory Mobile' })).toBe(
            'PR #227 merged. · Factory Mobile',
        );
        expect(finishedRowLine({ ...result('a', 1), state: 'failed', text: 'Lint failed.', label: 'Gates' })).toBe(
            'Failed: Lint failed. · Gates',
        );
        expect(finishedRowLine({ ...result('a', 1), text: '', label: 'Main' })).toBe('Done · Main');
    });

    it('says how many folded, and how many Dismiss all could not dismiss', () => {
        expect(finishedEarlierLine(12)).toBe('12 finished earlier');
        expect(dismissAllProblem(1, 1, 'gone')).toBe('1 of 1 item was not dismissed: gone');
        expect(dismissAllProblem(2, 5, 'stale')).toBe('2 of 5 items were not dismissed: stale');
    });
});

// The screen, with Socio's components and the Inbox's other parts stood in for by plain elements.
const acks: { task: string; rev: number }[] = [];
const refusing = new Set<string>();
// Acks held open until the test lets them go, for overlapping dismissals.
const held: { hold: boolean; release: (() => void)[] } = { hold: false, release: [] };
vi.mock('../../src/factory/tab-bar', () => ({ useTabRootBar: () => {} }));
vi.mock('../../src/net/factory/waiting', async (original) => ({
    ...(await original<object>()),
    acknowledgeResult: (_connection: unknown, item: WaitingResult) => {
        acks.push({ task: item.task, rev: item.rev });
        if (held.hold) {
            return new Promise<void>((resolve) => held.release.push(resolve));
        }
        return refusing.has(item.task) ? Promise.reject(new Error('the result changed')) : Promise.resolve();
    },
}));
const focus = { shown: true };
const navigated: unknown[][] = [];
vi.mock('@react-navigation/native', () => ({
    useNavigation: () => ({ getParent: () => undefined, navigate: (...args: unknown[]) => navigated.push(args) }),
    useIsFocused: () => focus.shown,
}));
// Whether the Inbox holds the backlog read open: only while it shows (a hidden tab stays mounted).
const backlogActive: boolean[] = [];
vi.mock('../../src/factory/use-backlog', () => ({
    useBacklog: (_connection: unknown, active = true) => {
        backlogActive.push(active);
        return { state: { kind: 'loading' }, refresh: () => Promise.resolve() };
    },
}));
const pushed: { sessions: unknown[] | null } = { sessions: null };
vi.mock('../../src/factory/use-sessions', () => ({
    useSessions: () => ({
        state: pushed.sessions === null ? { kind: 'loading' } : { kind: 'ready', list: { sessions: pushed.sessions } },
        refresh: () => Promise.resolve(),
    }),
}));
vi.mock('react-native', () => ({
    View: (props: Record<string, unknown>) => h('view', props),
    Pressable: (props: Record<string, unknown>) => h('pressable', props),
}));
vi.mock('../../src/ui', () => ({
    AppSymbol: ({ name }: { name: string }) => h('icon', { name }),
    Banner: ({ children, tone }: { children: ReactNode; tone: string }) => h('banner', { tone }, children),
    Text: ({ children, numberOfLines }: { children: ReactNode; numberOfLines?: number }) =>
        h('text', numberOfLines === undefined ? null : { numberOfLines }, children),
    Screen: ({ children, scrollHandlers }: { children: ReactNode; scrollHandlers?: unknown }) =>
        h('screen', { scrollHandlers }, children),
    RowSeparator: () => h('separator'),
    useCardSurface: () => ({ backgroundColor: '#222' }),
    usePullToRefresh: () => undefined,
}));
const swipeGroup = { value: { group: 'finished' }, handlers: { scrollEventThrottle: 16 } };
vi.mock('../../src/screens/swipe-row', () => ({
    useSwipeGroup: () => swipeGroup,
    SwipeGroupProvider: ({ children, value }: { children: ReactNode; value: unknown }) =>
        h('swipe-group', { value }, children),
    SwipeRow: (props: { children: ReactNode; trailing: unknown; testID?: string }) =>
        h('swipe', { trailing: props.trailing, testID: props.testID }, props.children),
}));
vi.mock('../../src/factory/phone-ui', () => ({
    SectionTitle: ({ children }: { children: ReactNode }) => h('text', null, children),
    FactoryCard: ({ children, testID }: { children: ReactNode; testID?: string }) => h('card', { testID }, children),
    FactoryGroup: ({ children, testID }: { children: ReactNode; testID?: string }) => h('group', { testID }, children),
    TapCard: ({ children }: { children: ReactNode }) => h('tap-card', null, children),
    TapRow: (props: { children: ReactNode; label: string; onPress: () => void; testID?: string }) =>
        h('tap-row', { label: props.label, onPress: props.onPress, testID: props.testID }, props.children),
    // As phone-ui draws it: a button only where it opens, its actions passed through by name.
    TapSurface: (props: {
        children: ReactNode;
        onPress: (() => void) | null;
        hint?: string;
        onAction?: (name: string) => void;
        testID?: string;
    }) =>
        h(
            'pressable',
            {
                testID: props.testID,
                accessibilityRole: props.onPress === null ? undefined : 'button',
                accessibilityHint: props.onPress === null ? undefined : props.hint,
                disabled: props.onPress === null,
                onPress: props.onPress ?? undefined,
                onAccessibilityAction: (event: { nativeEvent: { actionName: string } }) =>
                    props.onAction?.(event.nativeEvent.actionName),
            },
            props.children,
        ),
    FactoryButton: (props: { label: string; onPress: () => void; testID?: string; busy?: boolean }) =>
        h('button', { label: props.label, onPress: props.onPress, testID: props.testID, busy: props.busy }),
}));
vi.mock('../../src/factory/inbox-kind', () => ({
    KindHead: ({ who, project = null }: { who: string; project?: string | null }) =>
        h('kind-head', { who: project === null ? who : `${who} · ${project}` }),
    ResultTile: () => h('tile'),
}));
const signedIn = { connection: null as BrokerConnection | null };
vi.mock('../../src/factory/connection', () => ({ useConnection: () => signedIn.connection }));
vi.mock('../../src/factory/failure-banners', () => ({ FailureBanners: () => null }));
vi.mock('../../src/factory/request-summary', () => ({ RequestSummary: () => null }));
vi.mock('../../src/factory/signin-card', () => ({ SigninCard: () => null }));
const waitingList = {
    now: NOW,
    unreadable: 0,
    items: [result('new', 2), result('old-1', 30, 4)],
    sessions: [] as unknown[],
    sessionApprovals: [],
    signins: [],
};
vi.mock('../../src/factory/use-waiting', () => ({
    useWaiting: () => ({ state: { kind: 'ready', list: waitingList }, refresh: () => Promise.resolve() }),
}));
vi.mock('../../src/factory/use-work', () => ({
    useWork: () => ({
        state: { kind: 'ready', list: { now: NOW, kinds: [], profiles: [], tasks: [] } },
        refresh: () => Promise.resolve(),
    }),
}));

const { FinishedSection, InboxScreen } = await import('../../src/factory/inbox-screen');
const connection = {} as BrokerConnection;
const done = vi.fn(() => Promise.resolve());

async function render(
    finished: readonly WaitingResult[],
    onOpen?: (item: WaitingResult) => void,
): Promise<ReactTestRenderer> {
    let tree!: ReactTestRenderer;
    await act(async () => {
        tree = create(h(FinishedSection, { finished, now: NOW, connection, done, onOpen }));
    });
    return tree;
}
const byId = (tree: ReactTestRenderer, id: string) =>
    tree.root.findAll((node) => typeof node.type === 'string' && node.props.testID === id);
const rows = (tree: ReactTestRenderer): string[] =>
    tree.root
        .findAll(
            (node) =>
                typeof node.type === 'string' && /^inbox-result-[^-]+(-\d)?$/.test(String(node.props.testID ?? '')),
        )
        .map((node: ReactTestInstance) => String(node.props.testID).replace('inbox-result-', ''));

describe('the Finished section', () => {
    beforeEach(() => {
        acks.length = 0;
        refusing.clear();
        held.hold = false;
        held.release.length = 0;
        done.mockClear();
    });
    const releaseAll = async () => {
        await act(async () => {
            // Each ack let go starts the next one a few turns later: keep letting go until none comes.
            for (let round = 0; round < 10; round += 1) {
                held.release.splice(0).forEach((release) => release());
                await new Promise((resolve) => setTimeout(resolve, 0));
            }
        });
    };
    const list = [result('new', 2), result('old-1', 30, 4), result('old-2', 80, 7)];

    it('shows the last day, folds the rest into one line, and opens it on a tap', async () => {
        const tree = await render(list);
        expect(rows(tree)).toEqual(['new']);
        const [toggle] = byId(tree, 'inbox-finished-earlier-toggle');
        expect(toggle!.props.label).toBe('2 finished earlier');
        act(() => (toggle!.props.onPress as () => void)());
        expect(rows(tree)).toEqual(['new', 'old-1', 'old-2']);
        act(() => (byId(tree, 'inbox-finished-earlier-toggle')[0]!.props.onPress as () => void)());
        expect(rows(tree)).toEqual(['new']);
    });

    it('shows each as one compact row, what it said and where, with no Dismiss button', async () => {
        const said = { ...result('new', 2), text: 'PR #227 merged into main.\nMore after.', label: 'Factory Mobile' };
        const tree = await render([said]);
        const row = byId(tree, 'inbox-result-new')[0]!;
        expect(row.findAll((node) => (node.type as unknown) === 'text').map((node) => node.props.children)).toEqual([
            'Goal of new',
            'PR #227 merged into main. · Factory Mobile',
            '2 h',
        ]);
        expect(tree.root.findAll((node) => (node.type as unknown) === 'button')).toEqual([]);
    });

    it('opens a finished item to its transcript on a tap, and never clips its words', async () => {
        const opened: string[] = [];
        const long = { ...result('new', 2), goal: 'A goal long enough to wrap onto a second line on a phone' };
        const tree = await render([long, { ...result('hidden', 3), chat: false }], (item) => opened.push(item.task));
        const row = byId(tree, 'inbox-result-new')[0]!;
        expect(row.props.accessibilityRole).toBe('button');
        expect(row.props.accessibilityHint).toBe('Opens its transcript.');
        act(() => (row.props.onPress as () => void)());
        expect(opened).toEqual(['new']);
        expect(
            row.findAll((node) => (node.type as unknown) === 'text' && node.props.numberOfLines !== undefined),
        ).toEqual([]);
        // A chat the phone may not open: the row shows, and a tap does nothing.
        const hidden = byId(tree, 'inbox-result-hidden')[0]!;
        expect(hidden.props.disabled).toBe(true);
        expect(hidden.props.onPress).toBeUndefined();
        expect(hidden.props.accessibilityRole).toBeUndefined();
    });

    it('dismisses one row by its swipe, or its accessibility action, with its own rev', async () => {
        const tree = await render(list);
        const swipe = byId(tree, 'inbox-result-new-swipe')[0]!;
        const [action] = swipe.props.trailing as { onPress: () => void; name: string }[];
        expect(action!.name).toBe('dismiss');
        await act(async () => action!.onPress());
        expect(acks).toEqual([{ task: 'new', rev: 1 }]);
        const row = byId(tree, 'inbox-result-new')[0]!;
        await act(async () =>
            (row.props.onAccessibilityAction as (event: unknown) => void)({ nativeEvent: { actionName: 'dismiss' } }),
        );
        expect(acks).toHaveLength(2);
        expect(done).toHaveBeenCalledTimes(2);
    });

    it('has no folded line when nothing is a day old', async () => {
        const tree = await render([result('new', 2)]);
        expect(byId(tree, 'inbox-finished-earlier')).toEqual([]);
    });

    it('dismisses only the older ones on Dismiss all, each with its own rev, then reads the list again', async () => {
        const tree = await render(list);
        await act(async () => {
            (byId(tree, 'inbox-finished-dismiss-all')[0]!.props.onPress as () => void)();
        });
        expect(acks).toEqual([
            { task: 'old-1', rev: 4 },
            { task: 'old-2', rev: 7 },
        ]);
        expect(done).toHaveBeenCalledTimes(1);
        expect(tree.root.findAll((node) => (node.type as unknown) === 'banner')).toEqual([]);
    });

    it('goes on past one it could not dismiss, and says how many and why', async () => {
        refusing.add('old-1');
        const tree = await render(list);
        await act(async () => {
            (byId(tree, 'inbox-finished-dismiss-all')[0]!.props.onPress as () => void)();
        });
        expect(acks.map((ack) => ack.task)).toEqual(['old-1', 'old-2']);
        const banners = tree.root.findAll((node) => (node.type as unknown) === 'banner');
        expect(banners.map((node) => node.props.children)).toEqual([
            '1 of 2 items were not dismissed: the result changed',
        ]);
    });

    it('sends one ack for a row however often it is swiped while its ack is out', async () => {
        held.hold = true;
        const tree = await render(list);
        const [action] = byId(tree, 'inbox-result-new-swipe')[0]!.props.trailing as { onPress: () => void }[];
        const row = byId(tree, 'inbox-result-new')[0]!;
        await act(async () => {
            action!.onPress();
            action!.onPress();
            (row.props.onAccessibilityAction as (event: unknown) => void)({ nativeEvent: { actionName: 'dismiss' } });
        });
        expect(acks).toEqual([{ task: 'new', rev: 1 }]);
        await releaseAll();
        expect(done).toHaveBeenCalledTimes(1);
    });

    it('keeps Dismiss all busy, and sends no second run, while a row dismissed meanwhile finishes first', async () => {
        held.hold = true;
        const tree = await render(list);
        const dismissAll = () => byId(tree, 'inbox-finished-dismiss-all')[0]!;
        await act(async () => (dismissAll().props.onPress as () => void)());
        expect(dismissAll().props.busy).toBe(true);
        const [action] = byId(tree, 'inbox-result-new-swipe')[0]!.props.trailing as { onPress: () => void }[];
        await act(async () => action!.onPress());
        expect(acks.map((ack) => ack.task)).toEqual(['old-1', 'new']);
        // The row's ack ends first; Dismiss all is still on its first item.
        await act(async () => {
            held.release.pop()!();
            await Promise.resolve();
        });
        expect(dismissAll().props.busy).toBe(true);
        await act(async () => (dismissAll().props.onPress as () => void)());
        expect(acks.map((ack) => ack.task)).toEqual(['old-1', 'new']);
        await releaseAll();
        expect(acks.map((ack) => ack.task)).toEqual(['old-1', 'new', 'old-2']);
        expect(dismissAll().props.busy).toBe(false);
    });
});

describe("the Inbox's swipe rows", () => {
    it('swipe as one group, which the page closes as a scroll begins', async () => {
        signedIn.connection = connection;
        let tree!: ReactTestRenderer;
        await act(async () => {
            tree = create(h(InboxScreen));
        });
        signedIn.connection = null;
        const screen = tree.root.find((node) => (node.type as unknown) === 'screen');
        expect(screen.props.scrollHandlers).toBe(swipeGroup.handlers);
        const group = tree.root.find((node) => (node.type as unknown) === 'swipe-group');
        expect(group.props.value).toBe(swipeGroup.value);
        expect(group.findAll((node) => (node.type as unknown) === 'swipe').length).toBeGreaterThan(0);
    });
});

describe("the Inbox's finished rows", () => {
    it("open the item's session, pushed in the Inbox tab", async () => {
        signedIn.connection = connection;
        let tree!: ReactTestRenderer;
        await act(async () => {
            tree = create(h(InboxScreen));
        });
        signedIn.connection = null;
        navigated.length = 0;
        act(() => (byId(tree, 'inbox-result-new')[0]!.props.onPress as () => void)());
        expect(navigated).toEqual([['InboxSession', { task: 'new' }]]);
    });
});

describe("the Inbox's backlog read", () => {
    it('is held open only while the Inbox shows, and let go when its tab is hidden', async () => {
        signedIn.connection = connection;
        const screen = () => h(InboxScreen);
        let tree!: ReactTestRenderer;
        backlogActive.length = 0;
        focus.shown = true;
        await act(async () => {
            tree = create(screen());
        });
        expect(backlogActive.at(-1)).toBe(true);
        focus.shown = false;
        await act(async () => {
            tree.update(screen());
        });
        expect(backlogActive.at(-1)).toBe(false);
        focus.shown = true;
        signedIn.connection = null;
    });
});

describe("a session's Got it card", () => {
    it('heads with the session and its project, not the profile label (board I1)', async () => {
        waitingList.sessions = [
            {
                type: 'session',
                session: 's-3',
                name: 'registry-cleanup',
                state: 'needs-you',
                rev: 1,
                account: 'Codex',
                label: 'Alice · Registry',
                text: '',
                more: false,
                at: NOW - 60_000,
            },
        ];
        pushed.sessions = [{ id: 's-3', name: 'registry-cleanup', project: { id: 'p', name: 'erden', letter: 'E' } }];
        signedIn.connection = connection;
        let tree!: ReactTestRenderer;
        await act(async () => {
            tree = create(h(InboxScreen));
        });
        const heads = tree.root.findAll((node) => (node.type as unknown) === 'kind-head').map((node) => node.props.who);
        expect(heads).toContain('registry-cleanup · Erden');
        expect(heads.some((who) => String(who).includes('Alice'))).toBe(false);
        waitingList.sessions = [];
        pushed.sessions = null;
        signedIn.connection = null;
    });
});
