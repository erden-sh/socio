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
vi.mock('../../src/net/factory/waiting', async (original) => ({
    ...(await original<object>()),
    acknowledgeResult: (_connection: unknown, item: WaitingResult) => {
        acks.push({ task: item.task, rev: item.rev });
        return refusing.has(item.task) ? Promise.reject(new Error('the result changed')) : Promise.resolve();
    },
}));
vi.mock('@react-navigation/native', () => ({ useNavigation: () => ({}) }));
vi.mock('react-native', () => ({ View: (props: Record<string, unknown>) => h('view', props) }));
vi.mock('../../src/ui', () => ({
    AppSymbol: ({ name }: { name: string }) => h('icon', { name }),
    Banner: ({ children, tone }: { children: ReactNode; tone: string }) => h('banner', { tone }, children),
    Text: ({ children }: { children: ReactNode }) => h('text', null, children),
    Screen: ({ children }: { children: ReactNode }) => h('screen', null, children),
    RowSeparator: () => h('separator'),
    useCardSurface: () => ({ backgroundColor: '#222' }),
    usePullToRefresh: () => undefined,
}));
vi.mock('../../src/screens/swipe-row', () => ({
    SwipeRow: (props: { children: ReactNode; trailing: unknown; testID?: string }) =>
        h('swipe', { trailing: props.trailing, testID: props.testID }, props.children),
}));
vi.mock('../../src/factory/phone-ui', () => ({
    FactoryCard: ({ children, testID }: { children: ReactNode; testID?: string }) => h('card', { testID }, children),
    FactoryGroup: ({ children, testID }: { children: ReactNode; testID?: string }) => h('group', { testID }, children),
    TapCard: ({ children }: { children: ReactNode }) => h('tap-card', null, children),
    TapRow: (props: { children: ReactNode; label: string; onPress: () => void; testID?: string }) =>
        h('tap-row', { label: props.label, onPress: props.onPress, testID: props.testID }, props.children),
    FactoryButton: (props: { label: string; onPress: () => void; testID?: string; busy?: boolean }) =>
        h('button', { label: props.label, onPress: props.onPress, testID: props.testID, busy: props.busy }),
}));
vi.mock('../../src/factory/inbox-kind', () => ({ KindHead: () => null, ResultTile: () => h('tile') }));
vi.mock('../../src/factory/connection', () => ({ useConnection: () => null }));
vi.mock('../../src/factory/failure-banners', () => ({ FailureBanners: () => null }));
vi.mock('../../src/factory/request-summary', () => ({ RequestSummary: () => null }));
vi.mock('../../src/factory/signin-card', () => ({ SigninCard: () => null }));
vi.mock('../../src/factory/use-waiting', () => ({ useWaiting: () => ({}) }));
vi.mock('../../src/factory/use-work', () => ({ useWork: () => ({}) }));

const { FinishedSection } = await import('../../src/factory/inbox-screen');
const connection = {} as BrokerConnection;
const done = vi.fn(() => Promise.resolve());

async function render(finished: readonly WaitingResult[]): Promise<ReactTestRenderer> {
    let tree!: ReactTestRenderer;
    await act(async () => {
        tree = create(h(FinishedSection, { finished, now: NOW, connection, done }));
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
        done.mockClear();
    });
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
});
