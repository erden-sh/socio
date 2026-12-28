import { createElement as h, type ReactNode } from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

import type { WorkList } from '../../src/net/factory/work';

// Start's hand-over (Sol r2 on #247): a start that went through calls `started` at once, while the
// list is still being read again, so New session's sheet never becomes dismissible between the answer
// and the hand-over to the chat. Socio's components are stood in for by plain elements.

const startAnswer = { resolve: (_task: string) => {} };
vi.mock('../../src/factory/tab-bar', () => ({ useTabRootBar: () => {} }));
vi.mock('../../src/net/factory/work', () => ({
    startTask: () =>
        new Promise<string>((resolve) => {
            startAnswer.resolve = resolve;
        }),
    cancelTask: () => Promise.resolve(),
}));
vi.mock('react-native', () => ({
    View: ({ children }: { children: ReactNode }) => h('view', null, children),
}));
vi.mock('../../src/ui', () => ({
    Banner: ({ children }: { children: ReactNode }) => h('banner', null, children),
    Text: ({ children }: { children: ReactNode }) => h('text', null, children),
    Screen: ({ children }: { children: ReactNode }) => h('screen', null, children),
    usePullToRefresh: () => undefined,
}));
vi.mock('../../src/factory/phone-ui', () => ({
    SectionTitle: ({ children }: { children: ReactNode }) => h('text', null, children),
    FactoryCard: (props: Record<string, unknown>) => h('factory-card', props),
    FactoryButton: (props: Record<string, unknown>) => h('factory-button', props),
    FactoryField: (props: Record<string, unknown>) => h('factory-field', props),
}));
vi.mock('../../src/factory/connection', () => ({ useConnection: () => null }));
vi.mock('../../src/factory/use-work', () => ({ useWork: () => ({ state: { kind: 'loading' }, refresh: vi.fn() }) }));
vi.mock('@react-navigation/native', () => ({ useNavigation: () => ({ navigate: vi.fn() }) }));

const { StartTask } = await import('../../src/factory/work-screen');

const LIST: WorkList = {
    now: 0,
    kinds: [],
    profiles: [{ label: 'Ada', cwds: ['/home/ada/code/web'] }],
    tasks: [],
} as unknown as WorkList;

const button = (tree: ReactTestRenderer, label: string): ReactTestInstance =>
    tree.root.find((node) => (node.type as unknown) === 'factory-button' && node.props.label === label);

describe('Start hands over at once', () => {
    it('calls started while the list is still being read again, and reports busy until then', async () => {
        const events: string[] = [];
        let finishRefresh = () => {};
        const done = () =>
            new Promise<void>((resolve) => {
                events.push('refresh asked');
                finishRefresh = () => {
                    events.push('refresh done');
                    resolve();
                };
            });
        const states: { draft: boolean; busy: boolean }[] = [];
        let tree!: ReactTestRenderer;
        act(() => {
            tree = create(
                h(StartTask, {
                    connection: { origin: 'https://factory.example', fetch: vi.fn(), headers: () => ({}) },
                    list: LIST,
                    done,
                    started: (task: string) => events.push(`started ${task}`),
                    onState: (state: { draft: boolean; busy: boolean }) => states.push(state),
                }),
            );
        });
        act(() => button(tree, '/home/ada/code/web').props.onPress());
        act(() =>
            tree.root
                .find((node) => (node.type as unknown) === 'factory-field')
                .props.onChangeText('Rebuild the docs index'),
        );
        await act(async () => {
            button(tree, 'Start').props.onPress();
        });
        expect(states.at(-1)).toEqual({ draft: true, busy: true });
        await act(async () => {
            startAnswer.resolve('t-new-1');
        });
        // Handed over before the refresh was even asked, and the refresh is still out.
        expect(events).toEqual(['started t-new-1', 'refresh asked']);
        await act(async () => finishRefresh());
        expect(events.at(-1)).toBe('refresh done');
    });
});

describe("Start a task's profiles (factory-393)", () => {
    it('names unnamed profiles "Unnamed profile", numbered, and still starts with the label', () => {
        const list = {
            ...LIST,
            profiles: [
                { label: 'p-0123456789ab', cwds: ['/home/ada/code/web'] },
                { label: 'Ada', cwds: ['/home/ada/code/web'] },
                { label: 'p-ba9876543210', cwds: ['/home/ada/code/docs'] },
            ],
        } as unknown as WorkList;
        let tree!: ReactTestRenderer;
        act(() => {
            tree = create(
                h(StartTask, {
                    connection: { origin: 'https://factory.example', fetch: vi.fn(), headers: () => ({}) },
                    list,
                    done: () => Promise.resolve(),
                    started: () => {},
                    onState: () => {},
                }),
            );
        });
        const labels = tree.root
            .findAll((node) => (node.type as unknown) === 'factory-button')
            .map((node) => String(node.props.label));
        expect(labels.slice(0, 3)).toEqual(['Unnamed profile 1', 'Ada', 'Unnamed profile 2']);
        expect(JSON.stringify(tree.toJSON())).not.toMatch(/p-[0-9a-f]{12}/);
        // The choice is still the label: its folders follow.
        act(() => button(tree, 'Unnamed profile 2').props.onPress());
        expect(() => button(tree, '/home/ada/code/docs')).not.toThrow();
    });
});
