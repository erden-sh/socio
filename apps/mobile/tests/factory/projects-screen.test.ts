import { createElement as h, type ReactNode } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

import { NO_PROJECTS, PROJECTS_UNAVAILABLE } from '../../src/factory/projects-view';

// The Projects tab before the broker has the route (a 404, `available: false`), with none, and with some.

const state = { projects: { kind: 'loading' } as unknown };
const ready = (list: unknown) => ({ state: { kind: 'ready', list }, refresh: () => Promise.resolve() });
vi.mock('../../src/factory/tab-bar', () => ({ useTabRootBar: () => {} }));
vi.mock('../../src/factory/use-projects', () => ({
    useProjects: () => ({ state: state.projects, refresh: () => Promise.resolve() }),
}));
vi.mock('../../src/factory/use-work', () => ({
    useWork: () => ready({ now: 0, kinds: [], profiles: [], tasks: [] }),
}));
vi.mock('../../src/factory/use-waiting', () => ({
    useWaiting: () => ready({ now: 0, unreadable: 0, items: [], sessions: [], sessionApprovals: [], signins: [] }),
}));
vi.mock('../../src/factory/connection', () => ({ useConnection: () => ({ origin: 'https://factory.example' }) }));
vi.mock('@react-navigation/native', () => ({ useNavigation: () => ({ navigate: vi.fn() }) }));
vi.mock('../../src/factory/failure-banners', () => ({ FailureBanners: () => null }));
vi.mock('../../src/ui', () => ({
    Banner: ({ children }: { children: ReactNode }) => h('banner', null, children),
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
    state.projects = { kind: 'ready', list: answer };
    let tree!: ReactTestRenderer;
    act(() => {
        tree = create(h(ProjectsScreen));
    });
    return {
        texts: tree.root.findAll((node) => (node.type as unknown) === 'text').map((node) => node.props.children),
        rows: tree.root.findAll((node) => (node.type as unknown) === 'tap-row').map((node) => node.props.label),
    };
};

describe('the Projects tab', () => {
    it("says the factory doesn't keep projects yet before the route is there", () => {
        expect(texts({ available: false })).toEqual({ texts: [PROJECTS_UNAVAILABLE], rows: [] });
    });

    it('says how projects are added when there are none', () => {
        expect(texts({ available: true, rev: 0, now: 0, projects: [] })).toEqual({ texts: [NO_PROJECTS], rows: [] });
    });

    it('lists each project with its line', () => {
        const project = { id: 'p-1', name: 'Web', state: 'active', goals: [] };
        expect(texts({ available: true, rev: 1, now: 0, projects: [project] }).rows).toEqual(['Web, No goals yet']);
    });
});
