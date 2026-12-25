import { createElement as h, type ReactNode } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createFixtureBroker, fixtureAnswers } from '../../src/factory/dev/fixture-broker';
import { goalOfTask } from '../../src/factory/projects-view';
import { readProjects } from '../../src/net/factory/projects';
import { readWaiting } from '../../src/net/factory/waiting';
import { readWork } from '../../src/net/factory/work';

// A task chat's top (board S2): (i) opening its info next to ⋯ (Stop) in the bar, and the goal the task
// works toward as a chip under it, opening the goal in Projects on iOS. Drawn against the fixture
// broker's answers; Socio's components and the chat's other parts are stood in for by plain elements.

const NOW = Date.UTC(2026, 11, 25, 9, 41);
const answers = fixtureAnswers(NOW);
const broker = createFixtureBroker(() => NOW);
const navigate = vi.fn();
const dispatch = vi.fn();
const os = { value: 'ios' };
const projects: { state: unknown } = { state: { kind: 'ready', list: readProjects(answers.projects) } };
type Item = { id: string; symbol?: string; icon?: string; label: string; onPress: () => void; menu?: unknown };
const bar: { right: readonly Item[] } = { right: [] };

vi.mock('react-native', () => ({
    View: (props: Record<string, unknown>) => h('view', props),
    Platform: {
        get OS() {
            return os.value;
        },
    },
}));
vi.mock('@react-navigation/native', () => ({
    useNavigation: () => ({ navigate, dispatch }),
    CommonActions: { navigate: (action: unknown) => ({ type: 'NAVIGATE', payload: action }) },
}));
vi.mock('../../src/navigation/native-bar', () => ({
    useNativeBar: (options: { right?: readonly Item[] }) => {
        bar.right = options.right ?? [];
    },
}));
vi.mock('../../src/factory/connection', () => ({ useConnection: () => broker }));
vi.mock('../../src/factory/use-work', () => ({
    useWork: () => ({ state: { kind: 'ready', list: readWork(answers.work) }, refresh: () => Promise.resolve() }),
}));
vi.mock('../../src/factory/use-waiting', () => ({
    REFRESH_MS: 10_000,
    useWaiting: () => ({
        state: { kind: 'ready', list: readWaiting(answers.waiting) },
        refresh: () => Promise.resolve(),
    }),
}));
vi.mock('../../src/factory/use-accounts', () => ({ useAccounts: () => ({ state: { kind: 'loading' } }) }));
vi.mock('../../src/factory/use-projects', () => ({ useProjects: () => ({ state: projects.state }) }));
vi.mock('../../src/factory/use-changes', () => ({ useRefreshOnChange: () => {} }));
vi.mock('../../src/factory/chat-notices', () => ({ ChatNotices: () => null }));
vi.mock('../../src/factory/approval-panel', () => ({ ApprovalPanel: () => null }));
vi.mock('../../src/factory/question-panel', () => ({ QuestionPanel: () => null, askedLine: () => null }));
vi.mock('../../src/ui', () => ({
    Banner: ({ children }: { children: ReactNode }) => h('banner', null, children),
    Screen: ({ children }: { children: ReactNode }) => h('screen', null, children),
    Text: ({ children }: { children: ReactNode }) => h('text', null, children),
    usePullToRefresh: () => undefined,
}));
vi.mock('../../src/factory/phone-ui', () => ({
    FactoryButton: () => null,
    FactoryCard: ({ children }: { children: ReactNode }) => h('card', null, children),
    FactoryField: () => null,
    WideBox: ({ children }: { children: ReactNode }) => h('wide', null, children),
    TapTitle: ({ children }: { children: ReactNode }) => h('title', null, children),
    TapChip: (props: Record<string, unknown>) => h('chip', props),
}));

const { ChatScreen } = await import('../../src/factory/chat-screen');

async function open(task: string) {
    let tree!: ReactTestRenderer;
    await act(async () => {
        tree = create(h(ChatScreen, { route: { params: { task } } }));
        await new Promise((resolve) => setTimeout(resolve, 0));
    });
    return tree;
}
const chips = (tree: ReactTestRenderer) => tree.root.findAll((node) => (node.type as unknown) === 'chip');

beforeEach(() => {
    navigate.mockClear();
    dispatch.mockClear();
    os.value = 'ios';
    projects.state = { kind: 'ready', list: readProjects(answers.projects) };
});

describe("a task chat's bar (board S2)", () => {
    it('has ⋯ at its edge and (i) next to it while the task is open; (i) opens its info', async () => {
        await open('t-ada-1');
        expect(bar.right.map((item) => [item.id, item.symbol])).toEqual([
            ['chat-more', 'ellipsis'],
            ['chat-info', 'info.circle'],
        ]);
        const info = bar.right[1]!;
        expect(info).toMatchObject({ label: 'Details', icon: 'info' });
        act(() => info.onPress());
        expect(navigate).toHaveBeenCalledWith('SessionInfo', { task: 't-ada-1' });
    });

    it('keeps only (i) once the task has ended: nothing left to stop', async () => {
        await open('t-ada-4');
        expect(bar.right.map((item) => item.id)).toEqual(['chat-info']);
    });

    it('has neither while the work list lacks the task', async () => {
        await open('t-nowhere');
        expect(bar.right).toEqual([]);
    });
});

describe("a task chat's goal chip (board S2)", () => {
    it("shows the goal the task works toward, and opens it in the Projects tab on iOS, back to Projects' list", async () => {
        const tree = await open('t-ada-1');
        const [chip] = chips(tree);
        expect(chip?.props).toMatchObject({ icon: 'flag', label: 'Ship the sign-in screen', testID: 'chat-goal' });
        act(() => (chip!.props.onPress as () => void)());
        expect(dispatch).toHaveBeenCalledWith({
            type: 'NAVIGATE',
            payload: {
                name: 'Home',
                params: {
                    screen: 'Projects',
                    params: { screen: 'ProjectsGoal', params: { project: 'p-web', goal: 'g-1' }, initial: false },
                },
            },
        });
    });

    it('only shows on Android, whose home has no goal pages', async () => {
        os.value = 'android';
        const [chip] = chips(await open('t-ada-1'));
        expect(chip?.props.onPress).toBe(null);
    });

    it('is left out for a task no goal holds, and while projects are loading or not offered', async () => {
        expect(chips(await open('t-new-1'))).toHaveLength(0);
        projects.state = { kind: 'loading' };
        expect(chips(await open('t-ada-1'))).toHaveLength(0);
        projects.state = { kind: 'ready', list: { available: false } };
        expect(chips(await open('t-ada-1'))).toHaveLength(0);
    });
});

describe('goalOfTask', () => {
    it("finds the task's goal and project, the first when several goals hold it, or null", () => {
        const answer = readProjects(answers.projects);
        expect(goalOfTask(answer, 't-bob-2')).toMatchObject({ project: { id: 'p-gates' }, goal: { id: 'g-3' } });
        const twice = readProjects({
            ...(answers.projects as Record<string, unknown>),
            projects: [
                {
                    id: 'a',
                    name: 'A',
                    state: 'active',
                    goals: [{ id: 'ga', title: 'First', state: 'open', task_ids: ['t'] }],
                },
                {
                    id: 'b',
                    name: 'B',
                    state: 'active',
                    goals: [{ id: 'gb', title: 'Then', state: 'open', task_ids: ['t'] }],
                },
            ],
        });
        expect(goalOfTask(twice, 't')?.goal.id).toBe('ga');
        expect(goalOfTask(answer, 't-none')).toBe(null);
        expect(goalOfTask(null, 't-ada-1')).toBe(null);
        expect(goalOfTask({ available: false }, 't-ada-1')).toBe(null);
    });
});
