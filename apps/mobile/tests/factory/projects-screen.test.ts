import { createElement as h, type ReactNode } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

import { BACKLOG_UNAVAILABLE, NO_BACKLOG_PROJECTS } from '../../src/factory/backlog-view';
import { readBacklogPage } from '../../src/net/factory/backlog';

import { BACKLOG_PAGE } from './fixtures/backlog-page';

// The Projects tab (board P1) on the factory's backlog: without the plugin's read, with no projects, and with
// the backlog's streams, each with its counts.

const state = { backlog: { kind: 'loading' } as unknown };
vi.mock('../../src/factory/use-backlog', () => ({
    useBacklog: () => ({ state: state.backlog, refresh: () => Promise.resolve() }),
}));
vi.mock('../../src/factory/connection', () => ({ useConnection: () => ({ origin: 'https://factory.example' }) }));
vi.mock('@react-navigation/native', () => ({ useNavigation: () => ({ navigate: vi.fn() }) }));
vi.mock('react-native', () => ({ View: (props: Record<string, unknown>) => h('view', props) }));
vi.mock('../../src/theme/native-colors', () => ({ useToneColor: () => '#fa0' }));
vi.mock('../../src/theme/scheme', () => ({ useScheme: () => 'dark' }));
vi.mock('../../src/factory/failure-banners', () => ({ FailureBanners: () => null }));
vi.mock('../../src/ui', () => ({
    Banner: ({ children }: { children: ReactNode }) => h('banner', null, children),
    GroupedCard: ({ children }: { children: ReactNode }) => h('grouped', null, children),
    Squircle: ({ children }: { children: ReactNode }) => h('tile', null, children),
    Screen: ({ children }: { children: ReactNode }) => h('screen', null, children),
    Text: ({ children, testID }: { children: ReactNode; testID?: string }) => h('text', { testID }, children),
    usePullToRefresh: () => null,
}));
vi.mock('../../src/factory/phone-ui', () => ({
    TapRow: ({ children, label, testID }: { children: ReactNode; label: string; testID: string }) =>
        h('tap-row', { label, testID }, children),
}));

const { ProjectsScreen } = await import('../../src/factory/projects-screen');

const texts = (answer: unknown) => {
    state.backlog = { kind: 'ready', list: answer };
    let tree!: ReactTestRenderer;
    act(() => {
        tree = create(h(ProjectsScreen));
    });
    return {
        texts: tree.root
            .findAll((node) => (node.type as unknown) === 'text' && node.props.testID !== undefined)
            .map((node) => node.props.children),
        rows: tree.root.findAll((node) => (node.type as unknown) === 'tap-row').map((node) => node.props.label),
    };
};
const page = readBacklogPage(BACKLOG_PAGE);

describe('the Projects tab', () => {
    it("says the workspace doesn't share its backlog when the plugin has no such read", () => {
        expect(texts({ available: false })).toEqual({ texts: [BACKLOG_UNAVAILABLE], rows: [] });
    });

    it('says there are no projects when the backlog has none', () => {
        expect(texts({ available: true, streams: [], items: [], unreadable: 0 })).toEqual({
            texts: [NO_BACKLOG_PROJECTS],
            rows: [],
        });
    });

    it("lists the backlog's projects, each with what's in progress, to do and waiting on you", () => {
        expect(texts({ available: true, streams: page.streams, items: page.items, unreadable: 0 }).rows).toEqual([
            'Erden, 0 in progress · 1 to do',
            'Factory, 1 in progress · 1 to do',
            'Socio, 1 in progress · 0 to do · 1 waiting on you',
        ]);
    });
});
