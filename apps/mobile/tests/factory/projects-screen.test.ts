import { createElement as h, type ReactNode } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

import {
    BACKLOG_ADMINS_ONLY,
    BACKLOG_CUT,
    NO_BACKLOG_PROJECTS,
    PROJECTS_EXPLAINED,
} from '../../src/factory/backlog-view';
import { PROJECTS_UNAVAILABLE } from '../../src/factory/projects-view';
import { readBacklogPage } from '../../src/net/factory/backlog';

import { BACKLOG_PAGE } from './fixtures/backlog-page';

// The Projects tab (board P1) on the factory's backlog: with no projects, and with the backlog's projects, each
// with its counts; kept to admins (403); and on an older plugin without the read (404), the broker's own projects.

const state = {
    backlog: { kind: 'loading' } as unknown,
    projects: { kind: 'loading' } as unknown,
    focused: true,
    active: [] as boolean[],
};
const ready = (list: unknown) => ({ state: { kind: 'ready', list }, refresh: () => Promise.resolve() });
vi.mock('../../src/factory/use-projects', () => ({
    useProjects: () => ({ state: state.projects, refresh: () => Promise.resolve() }),
}));
vi.mock('../../src/factory/use-work', () => ({
    useWork: () => ready({ now: 0, kinds: [], profiles: [], tasks: [] }),
}));
vi.mock('../../src/factory/use-waiting', () => ({
    useWaiting: () => ready({ now: 0, unreadable: 0, items: [], sessions: [], sessionApprovals: [], signins: [] }),
}));
vi.mock('../../src/factory/use-backlog', () => ({
    useBacklog: (_connection: unknown, active: boolean) => {
        state.active.push(active);
        return { state: state.backlog, refresh: () => Promise.resolve() };
    },
}));
vi.mock('../../src/factory/tab-bar', () => ({ useTabRootBar: () => {} }));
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
    SectionTitle: ({ children }: { children: ReactNode }) => h('text', null, children),
    FactoryCard: (props: Record<string, unknown>) => h('factory-card', props),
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
    it("shows the broker's own projects, as before, on a plugin without the read (404)", () => {
        const project = { id: 'p-1', name: 'Web', state: 'active', goals: [] };
        state.projects = { kind: 'ready', list: { available: true, rev: 1, now: 0, projects: [project] } };
        expect(texts({ available: false, why: 'missing' })).toEqual({ texts: [], rows: ['Web, No goals yet'] });
        state.projects = { kind: 'ready', list: { available: false } };
        expect(texts({ available: false, why: 'missing' })).toEqual({ texts: [PROJECTS_UNAVAILABLE], rows: [] });
    });

    it('says only admins see the projects when the plugin keeps the backlog to them (403)', () => {
        expect(texts({ available: false, why: 'refused' })).toEqual({ texts: [BACKLOG_ADMINS_ONLY], rows: [] });
    });

    it('says there are no projects when the backlog has none, and what the list is (socio-224)', () => {
        expect(texts({ available: true, streams: [], items: [], unreadable: 0, cut: false })).toEqual({
            texts: [NO_BACKLOG_PROJECTS, PROJECTS_EXPLAINED],
            rows: [],
        });
    });

    it('says under the list that projects are the backlog streams the lead adds (socio-224)', () => {
        const shown = texts({ available: true, streams: page.streams, items: page.items, unreadable: 0, cut: false });
        expect(shown.texts).toEqual([PROJECTS_EXPLAINED]);
        expect(PROJECTS_EXPLAINED).toBe("Projects are the factory's backlog streams. Ask the lead to add one.");
        // Not while only admins may read the backlog, and not over the broker's own projects (404).
        expect(texts({ available: false, why: 'refused' }).texts).not.toContain(PROJECTS_EXPLAINED);
    });

    it("lists the backlog's projects, each with what's in progress and to do", () => {
        expect(
            texts({ available: true, streams: page.streams, items: page.items, unreadable: 0, cut: false }).rows,
        ).toEqual([
            'Erden, 0 in progress · 1 to do',
            'Factory, 1 in progress · 1 to do · 1 session working',
            'Socio, 1 in progress · 0 to do',
        ]);
    });

    it('counts the distinct holders of the in-progress items as sessions working, and none when nobody holds one', () => {
        const items = readBacklogPage({
            tasks: [
                {
                    id: 's-1',
                    stream: 'socio',
                    title: 'One',
                    state: 'doing',
                    category: 'in_progress',
                    holder: 'socio-main',
                },
                {
                    id: 's-2',
                    stream: 'socio',
                    title: 'Two',
                    state: 'review',
                    category: 'in_progress',
                    holder: 'socio-main',
                },
                {
                    id: 's-3',
                    stream: 'socio',
                    title: 'Three',
                    state: 'doing',
                    category: 'in_progress',
                    holder: 'socio-data',
                },
                { id: 's-4', stream: 'socio', title: 'Four', state: 'doing', category: 'in_progress' },
                // Held but not in progress: not working on it.
                {
                    id: 's-5',
                    stream: 'socio',
                    title: 'Five',
                    state: 'inbox',
                    category: 'not_started',
                    holder: 'socio-cloud',
                },
                {
                    id: 'e-1',
                    stream: 'erden',
                    title: 'Six',
                    state: 'doing',
                    category: 'in_progress',
                    holder: 'erden-1',
                },
            ],
        }).items;
        const streams = [
            { id: 'erden', name: 'Erden' },
            { id: 'factory', name: 'Factory' },
            { id: 'socio', name: 'Socio' },
        ];
        expect(texts({ available: true, streams, items, unreadable: 0, cut: false }).rows).toEqual([
            'Erden, 1 in progress · 0 to do · 1 session working',
            'Factory, 0 in progress · 0 to do',
            'Socio, 4 in progress · 1 to do · 2 sessions working',
        ]);
    });

    it('warns when the backlog was too big to read whole', () => {
        const shown = texts({ available: true, streams: page.streams, items: page.items, unreadable: 0, cut: true });
        expect(shown.texts).toEqual([BACKLOG_CUT, PROJECTS_EXPLAINED]);
        expect(shown.rows).toHaveLength(3);
    });

    it('warns when items could not be read, and does not say there are no projects', () => {
        expect(texts({ available: true, streams: [], items: [], unreadable: 3, cut: false }).texts).toEqual([
            "3 items in the backlog couldn't be read, so what shows here may be short.",
            PROJECTS_EXPLAINED,
        ]);
    });

    it('reads the backlog only while the tab shows', () => {
        state.focused = false;
        state.active.length = 0;
        texts({ available: false, why: 'refused' });
        state.focused = true;
        expect(state.active).toEqual([false]);
    });

    it('puts a chevron on each row', () => {
        state.backlog = {
            kind: 'ready',
            list: { available: true, streams: page.streams, items: page.items, unreadable: 0, cut: false },
        };
        let tree!: ReactTestRenderer;
        act(() => {
            tree = create(h(ProjectsScreen));
        });
        const socio = tree.root.find(
            (node) => (node.type as unknown) === 'tap-row' && node.props.testID === 'projects-socio',
        );
        const lines = socio.findAll((node) => (node.type as unknown) === 'text').map((node) => node.props.children);
        expect(lines).toEqual(['S', 'Socio', '1 in progress · 0 to do']);
        const rows = tree.root.findAll((node) => (node.type as unknown) === 'tap-row');
        expect(
            rows.map((row) => row.findAll((node) => (node.type as unknown) === 'icon').map((icon) => icon.props.name)),
        ).toEqual([['chevron-right'], ['chevron-right'], ['chevron-right']]);
    });
});
