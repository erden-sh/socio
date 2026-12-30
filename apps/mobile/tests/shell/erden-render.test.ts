import { createElement as h, type ReactElement, type ReactNode } from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ErdenProject } from '@socio/shared/erden/api';

import type { BoundedItem, BoundedItemState } from '../../src/sync/bounded-kind';

// The Erden projects rendered over copies the test holds, offline and refused ones too. React
// Native's views and the primitives are host elements with their props as given.

let copies: Record<string, unknown> = {};

const { hosts } = await vi.hoisted(async () => {
    const react = await import('react');
    const made =
        (name: string) =>
        (props: Record<string, unknown>): ReactNode =>
            react.createElement(name, props);
    return { hosts: (...names: string[]) => Object.fromEntries(names.map((name) => [name, made(name)])) };
});

vi.mock('react-native', () => ({ View: 'View' }));
vi.mock('../../src/ui', () => ({
    ...hosts('Banner', 'GroupedCard', 'Screen', 'Text'),
    usePullToRefresh: () => null,
}));
vi.mock('../../src/ui/empty-state', () => hosts('EmptyState'));
vi.mock('../../src/ui/use-announcement', () => ({ useAnnouncement: () => {} }));
vi.mock('../../src/screens/shell-parts', () => ({
    ...hosts('ListRow', 'PageIntro', 'Section', 'StatusBanners'),
    useRememberScreen: () => {},
}));
vi.mock('../../src/screens/module-icons', () => ({ MODULE_ICONS: {} }));
vi.mock('../../src/screens/use-catch-up', () => ({ useCatchUp: () => {} }));
vi.mock('../../src/navigation/native-bar', () => ({ useNativeBar: () => {} }));
vi.mock('../../src/live', async () => {
    const { useSyncExternalStore } = await import('react');
    return {
        useHasWorkspaceScope: () => true,
        useWorkspaceScope: () => ({ erdenProjects: copies }),
        useBoundedState: (item: BoundedItem<unknown>) =>
            useSyncExternalStore(
                (listener) => item.subscribe(listener),
                () => item.state,
            ),
    };
});
vi.mock('../../src/i18n/use-t', async () => {
    const { en } = await import('../helpers/words');
    return {
        useSay: () => (line: Parameters<typeof en>[0]) => (typeof line === 'string' ? line : en(line)),
    };
});

const { ErdenScreen } = await import('../../src/screens/erden');

/** A copy as the store holds one, which the test moves on. */
function held<T>(state: Partial<BoundedItemState<T>> = {}) {
    const listeners = new Set<() => void>();
    const item = {
        key: 'copy',
        state: {
            value: null,
            fetchedAt: null,
            loaded: true,
            settled: true,
            refreshing: false,
            failed: false,
            gone: false,
            ...state,
        } as BoundedItemState<T>,
        loaded: Promise.resolve(),
        subscribe: (listener: () => void) => {
            listeners.add(listener);
            return () => void listeners.delete(listener);
        },
        use: () => () => {},
        refresh: vi.fn(async () => ({ outcome: 'closed' as const })),
        becomes(next: Partial<BoundedItemState<T>>) {
            item.state = { ...item.state, ...next };
            for (const listener of listeners) {
                listener();
            }
        },
    };
    return item;
}

const READ_AT = Date.UTC(2026, 11, 30, 15);
const read = <T>(value: T) => held<T>({ value, fetchedAt: READ_AT });
const project = (over: Partial<ErdenProject> = {}): ErdenProject => ({
    id: 'p1',
    name: 'Shop words',
    namespace: 'https://example.com/shop#',
    revision: 3,
    latestRevision: 3,
    createdAt: READ_AT,
    updatedAt: READ_AT,
    archivedAt: null,
    canEdit: false,
    files: {},
    ...over,
});

let renderer: ReactTestRenderer | null = null;
afterEach(() => {
    act(() => renderer?.unmount());
    renderer = null;
});
const tree = () => renderer!.root;
const drawn = (screen: ReactElement) => act(() => void (renderer = create(screen)));
const byId = (testID: string) =>
    tree().findAll((node) => node.props.testID === testID && typeof node.type === 'string');
const textOf = (node: ReactTestInstance | string): string =>
    typeof node === 'string' ? node : node.children.map(textOf).join('');

describe('the list', () => {
    it('shows the projects, then the archived ones, each with its day', () => {
        const current = read([project()]);
        copies = {
            list: (archived?: boolean) =>
                archived === true ? read([project({ id: 'p2', name: 'Old', archivedAt: READ_AT })]) : current,
        };
        drawn(h(ErdenScreen));
        const [row] = byId('erden-project-p1');
        expect(row!.props.accessibilityLabel).toMatch(/^Shop words, Changed Dec 30, 2026$/);
        expect(byId('erden-project-p2')[0]!.props.subtitle).toBe('Archived Dec 30, 2026');
        // No answer: what the phone holds stays, and the line says so.
        act(() => current.becomes({ failed: true }));
        expect(textOf(byId('erden-offline')[0]!)).toMatch(/^Offline\. Updated Dec 30/);
        expect(byId('erden-project-p1')).toHaveLength(1);
    });

    it('says what a project is when there is none, and starts with a new copy after a refused one', async () => {
        const list = vi.fn((archived?: boolean) => (archived === true ? read([]) : held({ gone: true })));
        copies = { list };
        drawn(h(ErdenScreen));
        expect(byId('erden-empty')).toHaveLength(0);
        list.mockImplementation(() => read([]) as never);
        await act(async () => byId('erden-failed')[0]!.props.action.onPress());
        expect(byId('erden-empty')).toHaveLength(1);
    });
});
