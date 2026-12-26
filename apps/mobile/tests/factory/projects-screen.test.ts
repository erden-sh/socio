import { createElement as h, type ReactNode } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

import { BACKLOG_UNAVAILABLE, NO_BACKLOG_PROJECTS } from '../../src/factory/backlog-view';
import { readBacklogPage } from '../../src/net/factory/backlog';

import { BACKLOG_PAGE } from './fixtures/backlog-page';

// The Projects tab (board P1) on the factory's backlog: without the plugin's read, with no projects, and with
// the backlog's streams, each with its counts.

const state = { backlog: { kind: 'loading' } as unknown, focused: true, active: [] as boolean[] };
vi.mock('../../src/factory/use-backlog', () => ({
    useBacklog: (_connection: unknown, active: boolean) => {
        state.active.push(active);
        return { state: state.backlog, refresh: () => Promise.resolve() };
    },
}));
vi.mock('../../src/factory/connection', () => ({ useConnection: () => ({ origin: 'https://factory.example' }) }));
vi.mock('@react-navigation/native', () => ({
    useNavigation: () => ({ navigate: vi.fn() }),
    useIsFocused: () => state.focused,
}));
vi.mock('react-native', () => ({ View: (props: Record<string, unknown>) => h('view', props) }));
vi.mock('../../src/theme/native-colors', () => ({ useToneColor: () => '#fa0' }));
vi.mock('../../src/theme/scheme', () => ({ useScheme: () => 'dark' }));
vi.mock('../../src/factory/failure-banners', () => ({ FailureBanners: () => null }));
vi.mock('../../src/ui', () => ({
    AppSymbol: ({ name }: { name: string }) => h('icon', { name }),
    Banner: ({ children, testID }: { children: ReactNode; testID?: string }) => h('text', { testID }, children),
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

    it('warns when items could not be read, and does not say there are no projects', () => {
        expect(texts({ available: true, streams: [], items: [], unreadable: 3 }).texts).toEqual([
            "3 items in the backlog couldn't be read, so what shows here may be short.",
        ]);
    });

    it('reads the backlog only while the tab shows', () => {
        state.focused = false;
        state.active.length = 0;
        texts({ available: false });
        state.focused = true;
        expect(state.active).toEqual([false]);
    });

    it('puts what waits on you on its own amber line, and a chevron on each row', () => {
        state.backlog = {
            kind: 'ready',
            list: { available: true, streams: page.streams, items: page.items, unreadable: 0 },
        };
        let tree!: ReactTestRenderer;
        act(() => {
            tree = create(h(ProjectsScreen));
        });
        const socio = tree.root.find(
            (node) => (node.type as unknown) === 'tap-row' && node.props.testID === 'projects-socio',
        );
        const lines = socio.findAll((node) => (node.type as unknown) === 'text').map((node) => node.props.children);
        expect(lines).toEqual(['S', 'Socio', '1 in progress · 0 to do', '1 waiting on you']);
        expect(socio.findAll((node) => node.props.testID === 'project-waiting')).not.toHaveLength(0);
        const rows = tree.root.findAll((node) => (node.type as unknown) === 'tap-row');
        expect(
            rows.map((row) => row.findAll((node) => (node.type as unknown) === 'icon').map((icon) => icon.props.name)),
        ).toEqual([['chevron-right'], ['chevron-right'], ['chevron-right']]);
        const erden = rows.find((row) => row.props.testID === 'projects-erden')!;
        expect(erden.findAll((node) => node.props.testID === 'project-waiting')).toHaveLength(0);
    });
});
