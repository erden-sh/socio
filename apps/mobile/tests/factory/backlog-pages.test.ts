import { createElement as h, type ReactNode } from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
    BACKLOG_UNAVAILABLE,
    DONE_SHOWN,
    itemFacts,
    itemLine,
    moreDoneLine,
    NOT_IN_WHAT_WAS_READ,
    projectSections,
    projectTone,
    pullRequestName,
    stateWord,
} from '../../src/factory/backlog-view';
import { type BacklogAnswer, readBacklogPage } from '../../src/net/factory/backlog';

import { BACKLOG_PAGE } from './fixtures/backlog-page';

// A project of the factory's backlog (board P2: its items by state, where the board has goals) and a work
// item (P4: what to do, who holds it, its pull requests).

const page = readBacklogPage(BACKLOG_PAGE);
const answer: BacklogAnswer = { available: true, streams: page.streams, items: page.items, unreadable: 0 };
const NOW = Date.UTC(2026, 11, 25, 22);

describe("a backlog item's words", () => {
    it('says its priority, state, whether it waits on you, and who holds it', () => {
        expect(page.items.map(itemLine)).toEqual([
            'P1 · Doing · Factory Mobile',
            'P2 · Done',
            'P2 · Inbox',
            'P0 · Review · Waiting on you',
            'P2 · Inbox',
        ]);
        expect(stateWord('in_review')).toBe('In review');
        expect(stateWord('')).toBe('Unknown');
    });

    it('lists the facts it has, and names a pull request by its repo and number', () => {
        expect(itemFacts(page.items[0]!, NOW)).toEqual([
            { label: 'State', value: 'Doing' },
            { label: 'Priority', value: 'P1' },
            { label: 'Kind', value: 'Feature' },
            { label: 'Held by', value: 'Factory Mobile' },
            { label: 'Changed', value: '2 h ago' },
            { label: 'Item', value: 'factory-231' },
        ]);
        expect(pullRequestName('https://github.com/example/socio/pull/231')).toBe('example/socio#231');
        expect(pullRequestName('https://gitlab.example/x/-/merge_requests/2')).toBe(
            'https://gitlab.example/x/-/merge_requests/2',
        );
    });

    it("gives a project's tile the same tone by its id, wherever it is listed", () => {
        expect(projectTone('factory')).toBe(projectTone('factory'));
        expect(new Set(['socio', 'factory', 'erden'].map(projectTone)).size).toBeGreaterThan(1);
    });

    it('shows the latest done ones and counts the rest', () => {
        const done = Array.from({ length: DONE_SHOWN + 2 }, (_, n) => ({
            id: `d-${n}`,
            stream: 'd',
            title: `Done ${n}`,
            category: 'closed',
            updated_at: NOW - n * 60_000,
        }));
        const many = readBacklogPage({ items: done });
        const sections = projectSections({ available: true, streams: [], items: many.items, unreadable: 0 }, 'd');
        expect(sections?.done.map((item) => item.id)).toEqual(['d-0', 'd-1', 'd-2', 'd-3', 'd-4']);
        expect(sections?.moreDone).toBe(2);
        expect(moreDoneLine(2)).toBe('2 more done');
    });
});

const navigate = vi.fn();
const openURL = vi.fn((_url: string) => Promise.resolve(true));
const shown = { answer: answer as BacklogAnswer, focused: true, active: [] as boolean[] };
vi.mock('../../src/factory/use-backlog', () => ({
    useBacklog: (_connection: unknown, active: boolean) => {
        shown.active.push(active);
        return { state: { kind: 'ready', list: shown.answer }, refresh: () => Promise.resolve() };
    },
}));
vi.mock('../../src/factory/connection', () => ({ useConnection: () => ({ origin: 'https://factory.example' }) }));
vi.mock('@react-navigation/native', () => ({ useNavigation: () => ({ navigate }), useIsFocused: () => shown.focused }));
vi.mock('../../src/navigation/native-bar', () => ({ useNativeBar: () => {} }));
vi.mock('../../src/factory/failure-banners', () => ({ FailureBanners: () => null }));
vi.mock('react-native', () => ({
    View: (props: Record<string, unknown>) => h('view', props),
    Linking: { openURL: (url: string) => openURL(url) },
}));
vi.mock('../../src/ui', () => ({
    Banner: ({ children }: { children: ReactNode }) => h('banner', null, h('text', null, children)),
    GroupedCard: ({ children }: { children: ReactNode }) => h('grouped', null, children),
    RowSeparator: () => h('separator'),
    ROW_INSET: 16,
    Screen: ({ children }: { children: ReactNode }) => h('screen', null, children),
    Text: ({ children }: { children: ReactNode }) => h('text', null, children),
    usePullToRefresh: () => null,
}));
vi.mock('../../src/factory/phone-ui', () => ({
    FactoryCard: ({ children, testID }: { children: ReactNode; testID?: string }) => h('card', { testID }, children),
    TapRow: (props: { children: ReactNode; label: string; testID: string; onPress: () => void }) =>
        h('tap-row', { label: props.label, testID: props.testID, onPress: props.onPress }, props.children),
}));

const { ItemPage, ProjectPage } = await import('../../src/factory/backlog-pages');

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
            ['project-in-progress', ['Rulo icon, P1 · Doing · Factory Mobile']],
            ['project-to-do', ['Native tabs, P2 · Inbox']],
            ['project-done', ['Sign-in screen, P2 · Done']],
        ]);
        const row = tree.root.find(
            (node) => node.props.testID === 'backlog-item-factory-231' && (node.type as unknown) === 'tap-row',
        );
        act(() => (row.props.onPress as () => void)());
        expect(navigate).toHaveBeenCalledWith('ProjectsItem', { item: 'factory-231' });
    });

    it("says the project is gone when the backlog doesn't have it", () => {
        const tree = render(h(ProjectPage, { route: { params: { project: 'nope' } } } as never));
        expect(
            tree.root.findAll((node) => (node.type as unknown) === 'text').map((node) => node.props.children),
        ).toEqual(["This project isn't in the backlog anymore."]);
    });
});

describe('an item page (P4)', () => {
    it('says what to do, its facts, and opens each pull request in the browser', () => {
        const tree = render(h(ItemPage, { route: { params: { item: 'factory-227' } } } as never));
        const words = tree.root.findAll((node) => (node.type as unknown) === 'text').map((node) => node.props.children);
        expect(words.slice(0, 2)).toEqual(['Sign-in screen', 'Factory · Done']);
        const prs = tree.root.findAll(
            (node) => (node.type as unknown) === 'tap-row' && String(node.props.testID).startsWith('item-pr-'),
        );
        expect(prs.map((node) => node.props.label)).toEqual(['example/socio#227', 'example/socio#229']);
        act(() => (prs[1]!.props.onPress as () => void)());
        expect(openURL).toHaveBeenCalledWith('https://github.com/example/socio/pull/229');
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
        const card = tree.root.find((node) => (node.type as unknown) === 'card');
        expect(card.findAll((node) => (node.type as unknown) === 'text').map((node) => node.props.children)).toEqual([
            'Render Rulo at rest pose on charcoal, check it at 60 px, and wire it into the app config.',
        ]);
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

    it('says the backlog is not shared, never that the project or item is gone', () => {
        shown.answer = { available: false };
        expect(words(projectPage('factory'))).toEqual([BACKLOG_UNAVAILABLE]);
        expect(words(itemPage('factory-231'))).toEqual([BACKLOG_UNAVAILABLE]);
    });

    it('counts every done item in its heading, not only the rows shown', () => {
        const done = Array.from({ length: DONE_SHOWN + 2 }, (_, n) => ({
            id: `d-${n}`,
            stream: 'factory',
            title: `Done ${n}`,
            category: 'closed',
            updated_at: NOW - n * 60_000,
        }));
        shown.answer = { ...answer, items: readBacklogPage({ items: done }).items };
        const tree = projectPage('factory');
        const section = tree.root.find(
            (node) => node.props.testID === 'project-done' && (node.type as unknown) === 'view',
        );
        expect(words({ root: section } as never).slice(0, 2)).toEqual(['Done', '7']);
        expect(section.findAll((node) => (node.type as unknown) === 'tap-row')).toHaveLength(DONE_SHOWN);
    });

    it('reads the backlog only while the page shows', () => {
        shown.focused = false;
        projectPage('factory');
        itemPage('factory-231');
        expect(shown.active).toEqual([false, false]);
    });
});
