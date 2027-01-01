import { createElement as h, type ReactNode } from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
    currentChoices,
    currentProject,
    KIND_AUTO,
    kindChoices,
    NO_REPO_WHY,
    PLACEMENT_NOTE,
    profileFolders,
    projectMenu,
    PROJECTS_NOTE,
    STARTING_LATE,
    STARTING_NOTE,
    STARTING_WAIT_MS,
    startedTask,
    startPlace,
} from '../../src/factory/new-session-view';
import type { BacklogAnswer } from '../../src/net/factory/backlog';
import { BrokerError } from '../../src/net/factory/waiting';
import { StartPendingError, type WorkList, type WorkTask } from '../../src/net/factory/work';

// New session's sheet (board N2): only the start route's fields, each a picker; Start in the sheet's
// top row, ready only with a profile, a folder and what to do; a start hands over before the form
// clears (Sol r2 on #247); a failure keeps the draft and says why.

const LIST = {
    now: 0,
    kinds: ['feature', 'fix'],
    profiles: [
        { label: 'Ada', cwds: ['/home/ada/code/web', '/home/ada/code/gates'] },
        { label: 'Bob', cwds: ['/home/bob/infra'] },
    ],
    tasks: [],
} as unknown as WorkList;

// A broker with projects (socio-plugins#321) and the backlog that names them: beastie's mapping today.
const PROJECTS = [
    { id: 'socio', repo: true },
    { id: 'factory', repo: true },
    { id: 'erden', repo: true },
    { id: 'lab', repo: true },
    { id: 'scout', repo: false },
];
// One profile, chosen already, as on beastie's phone view.
const PROJECT_LIST = {
    ...LIST,
    profiles: [{ label: 'Ada', cwds: ['/home/ada/code/web'] }],
    projects: PROJECTS,
} as unknown as WorkList;
const BACKLOG: BacklogAnswer = {
    available: true,
    streams: [
        { id: 'socio', name: 'Socio' },
        { id: 'factory', name: 'Factory' },
        { id: 'craft', name: 'Craft' },
        { id: 'scout', name: 'Scout' },
        { id: 'erden', name: 'Erden' },
    ],
    items: [],
    unreadable: 0,
    cut: false,
};

describe('the projects New session offers (socio-228)', () => {
    it("lists the backlog's streams in its order, joined with the broker's projects by id", () => {
        const place = startPlace(PROJECT_LIST, BACKLOG, false);
        expect(place).toEqual({
            by: 'project',
            reading: false,
            projects: [
                { id: 'socio', name: 'Socio', repo: true },
                { id: 'factory', name: 'Factory', repo: true },
                // Not mapped by the broker, or mapped to a repo it can't use: no repo yet.
                { id: 'craft', name: 'Craft', repo: false },
                { id: 'scout', name: 'Scout', repo: false },
                { id: 'erden', name: 'Erden', repo: true },
            ],
        });
        // lab has a repo but no backlog stream: backlog streams only (the owner's choice).
        expect(projectMenu(place).map((item) => item.label)).toEqual([
            'Socio',
            'Factory',
            'Craft · No repo yet',
            'Scout · No repo yet',
            'Erden',
        ]);
        expect(PROJECTS_NOTE).toMatch(/backlog/);
    });

    it('keeps the folders for an older broker, which lists no projects', () => {
        expect(startPlace(LIST, BACKLOG, false)).toEqual({ by: 'folder' });
        expect(startPlace(null, null, false)).toEqual({ by: 'folder' });
    });

    it("waits for the backlog to name them, and without one offers the broker's projects with a repo by id", () => {
        expect(startPlace(PROJECT_LIST, null, true)).toEqual({ by: 'project', projects: [], reading: true });
        const missing = startPlace(PROJECT_LIST, { available: false, why: 'missing' }, false);
        expect(missing.by === 'project' && missing.projects.map((project) => project.id)).toEqual([
            'socio',
            'factory',
            'erden',
            'lab',
        ]);
    });

    it('keeps a chosen project while it is listed, and picks the only one with a repo', () => {
        const place = startPlace(PROJECT_LIST, BACKLOG, false);
        expect(currentProject(place, 'craft')).toEqual({ id: 'craft', name: 'Craft', repo: false });
        expect(currentProject(place, 'gone')).toBeNull();
        const one = startPlace(PROJECT_LIST, { ...BACKLOG, streams: [{ id: 'factory', name: 'Factory' }] }, false);
        expect(currentProject(one, null)?.id).toBe('factory');
        const none = startPlace(PROJECT_LIST, { ...BACKLOG, streams: [{ id: 'craft', name: 'Craft' }] }, false);
        expect(currentProject(none, null)).toBeNull();
    });

    it('finds the task a start made once the list shows it: new, of its profile and goal, its goal cut or not', () => {
        const listed = (id: string, goal: string, label = 'Ada', updated = 1) =>
            ({ id, goal, label, updated }) as unknown as WorkTask;
        const long = 'x'.repeat(200);
        const watch = { profile: 'Ada', goal: 'Rebuild the docs index', before: new Set(['t-1']) };
        const list = (tasks: WorkTask[]) => ({ ...LIST, tasks }) as unknown as WorkList;
        expect(startedTask(list([listed('t-1', 'Rebuild the docs index')]), watch)).toBeNull();
        expect(startedTask(list([listed('t-2', 'Rebuild the docs index', 'Bob')]), watch)).toBeNull();
        expect(startedTask(list([listed('t-2', 'Something else')]), watch)).toBeNull();
        expect(
            startedTask(
                list([listed('t-2', 'Rebuild the docs index'), listed('t-3', 'Rebuild the docs index', 'Ada', 5)]),
                watch,
            ),
        ).toBe('t-3');
        expect(startedTask(list([listed('t-4', `${'x'.repeat(159)}…`)]), { ...watch, goal: long })).toBe('t-4');
        expect(startedTask(null, watch)).toBeNull();
    });
});

describe('what New session offers', () => {
    it("lists a profile's folders, and none before a profile", () => {
        expect(profileFolders(LIST, 'Ada')).toEqual(['/home/ada/code/web', '/home/ada/code/gates']);
        expect(profileFolders(LIST, null)).toEqual([]);
        expect(profileFolders(null, 'Ada')).toEqual([]);
        expect(profileFolders(LIST, 'Nobody')).toEqual([]);
    });

    it("offers Auto, then the broker's own kinds", () => {
        expect(kindChoices(LIST).map((choice) => choice.name)).toEqual([KIND_AUTO, 'feature', 'fix']);
        expect(kindChoices(null)).toEqual([{ name: KIND_AUTO, label: KIND_AUTO }]);
    });

    it('drops a choice the list no longer has, and a folder chosen under another profile (Sol r1 on #250)', () => {
        const only = (label: string, cwds: string[]) =>
            ({ ...LIST, profiles: [{ label, cwds }] }) as unknown as WorkList;
        const chosen = { profile: 'Ada', folder: { profile: 'Ada', cwd: '/home/ada/code/gates' }, kind: 'fix' };
        expect(currentChoices(LIST, chosen)).toEqual({ profile: 'Ada', cwd: '/home/ada/code/gates', kind: 'fix' });
        // Ada is gone: Bob, the one profile left, with his one folder, never Ada's.
        expect(currentChoices(only('Bob', ['/home/bob/infra']), chosen)).toEqual({
            profile: 'Bob',
            cwd: '/home/bob/infra',
            kind: 'fix',
        });
        expect(currentChoices(only('Bob', ['/a', '/b']), chosen).cwd).toBeNull();
        // Ada stays but no longer has that folder.
        expect(currentChoices(only('Ada', ['/home/ada/code/web', '/x']), chosen).cwd).toBeNull();
        // A kind the broker dropped is Auto again.
        expect(currentChoices({ ...LIST, kinds: ['feature'] } as unknown as WorkList, chosen).kind).toBeNull();
        expect(currentChoices(null, chosen)).toEqual({ profile: null, cwd: null, kind: null });
    });

    it("says where it runs in the broker's words, promising no account or machine", () => {
        expect(PLACEMENT_NOTE).toBe('The factory places it on an account with room.');
    });
});

// The sheet, with Socio's components stood in for by plain elements.

const startAnswer = { resolve: (_task: string) => {}, reject: (_error: Error) => {}, requests: [] as unknown[] };
vi.mock('../../src/net/factory/work', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../../src/net/factory/work')>()),
    startTask: (_connection: unknown, request: unknown) => {
        startAnswer.requests.push(request);
        return new Promise<string>((resolve, reject) => {
            startAnswer.resolve = resolve;
            startAnswer.reject = reject;
        });
    },
}));
const backlog = { state: { kind: 'ready', list: BACKLOG } as { kind: string; list?: BacklogAnswer } };
vi.mock('../../src/factory/use-backlog', () => ({
    useBacklog: () => ({ state: backlog.state, refresh: () => Promise.resolve() }),
}));
const events: string[] = [];
const work = { refresh: vi.fn(() => Promise.resolve()), list: LIST };
vi.mock('../../src/factory/use-work', () => ({
    useWork: () => ({ state: { kind: 'ready', list: work.list }, refresh: work.refresh }),
}));
vi.mock('../../src/factory/connection', () => ({
    useConnection: () => ({ origin: 'https://factory.example', fetch: vi.fn(), headers: () => ({}) }),
}));
const menu = { request: null as null | { title?: string; actions: { name: string }[]; onAction: (n: string) => void } };
vi.mock('../../src/screens/action-menu', () => ({
    useActionMenu: () => ({
        open: (request: typeof menu.request) => {
            menu.request = request;
        },
        element: null,
    }),
}));
const dispatched: unknown[] = [];
const navigation = {
    goBack: vi.fn(),
    dispatch: (action: unknown) => {
        events.push('replace');
        dispatched.push(action);
    },
    getState: () => ({ key: 'root', routes: [{ key: 'sheet-1' }] }),
};
vi.mock('@react-navigation/native', () => ({
    StackActions: { replace: (name: string, params: unknown) => ({ type: 'REPLACE', payload: { name, params } }) },
    useNavigation: () => navigation,
    useRoute: () => ({ key: 'sheet-1' }),
    usePreventRemove: () => {},
}));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0 }) }));
vi.mock('../../src/navigation/presets', () => ({ pageSheetTopInset: () => 0 }));
vi.mock('react-native', () => ({
    Platform: { OS: 'ios' },
    View: ({ children }: { children: ReactNode }) => h('view', null, children),
}));
vi.mock('../../src/ui', () => ({
    Banner: ({ children, ...props }: { children: ReactNode }) => h('banner', props, children),
    Text: ({ children }: { children: ReactNode }) => h('text', null, children),
    Screen: ({ children }: { children: ReactNode }) => h('screen', null, children),
    GroupedCard: ({ children }: { children: ReactNode }) => h('grouped', null, children),
    RowSeparator: () => null,
    ROW_INSET: 16,
}));
vi.mock('../../src/factory/phone-ui', () => ({
    FactoryCard: (props: Record<string, unknown>) => h('factory-card', props),
    FactoryButton: (props: Record<string, unknown>) => h('factory-button', props),
    FactoryField: (props: Record<string, unknown>) => h('factory-field', props),
    PickerRow: (props: Record<string, unknown>) => h('picker-row', props),
}));

const { NewSessionSheet } = await import('../../src/factory/new-session-sheet');

const find = (tree: ReactTestRenderer, type: string, key: string, value: string): ReactTestInstance =>
    tree.root.find((node) => (node.type as unknown) === type && node.props[key] === value);
const start = (tree: ReactTestRenderer) => find(tree, 'factory-button', 'label', 'Start');
const field = (tree: ReactTestRenderer) => tree.root.find((node) => (node.type as unknown) === 'factory-field');
const choose = (tree: ReactTestRenderer, testID: string, name: string) => {
    act(() => find(tree, 'picker-row', 'testID', testID).props.onPress());
    act(() => menu.request?.onAction(name));
};

describe("New session's sheet", () => {
    beforeEach(() => {
        events.length = 0;
        dispatched.length = 0;
        startAnswer.requests.length = 0;
        menu.request = null;
        work.list = LIST;
        backlog.state = { kind: 'ready', list: BACKLOG };
        work.refresh.mockImplementation(() => {
            events.push('refresh');
            return Promise.resolve();
        });
    });

    const render = () => {
        let tree!: ReactTestRenderer;
        act(() => {
            tree = create(h(NewSessionSheet));
        });
        return tree;
    };

    it('is ready to start only with a profile, a folder and what to do', () => {
        const tree = render();
        expect(start(tree).props.disabled).toBe(true);
        act(() => field(tree).props.onChangeText('Rebuild the docs index'));
        expect(start(tree).props.disabled).toBe(true);
        choose(tree, 'new-session-profile', 'Ada');
        expect(start(tree).props.disabled).toBe(true);
        expect(menu.request?.actions.map((action) => action.name)).toEqual(['Ada', 'Bob']);
        choose(tree, 'new-session-folder', '/home/ada/code/gates');
        expect(start(tree).props.disabled).toBe(false);
    });

    it('chooses the one folder a profile has, and resets the folder when the profile changes', () => {
        const tree = render();
        choose(tree, 'new-session-profile', 'Ada');
        choose(tree, 'new-session-folder', '/home/ada/code/web');
        choose(tree, 'new-session-profile', 'Bob');
        expect(find(tree, 'picker-row', 'testID', 'new-session-folder').props.value).toBe('/home/bob/infra');
    });

    it('sends the kind only when one is chosen, and hands over before the form clears', async () => {
        const tree = render();
        act(() => field(tree).props.onChangeText('Rebuild the docs index'));
        choose(tree, 'new-session-profile', 'Bob');
        choose(tree, 'new-session-kind', 'fix');
        act(() => start(tree).props.onPress());
        expect(startAnswer.requests).toEqual([
            { profile: 'Bob', cwd: '/home/bob/infra', goal: 'Rebuild the docs index', kind: 'fix' },
        ]);
        expect(start(tree).props.busy).toBe(true);
        // While the start is out, the sheet can't be canceled.
        expect(find(tree, 'factory-button', 'label', 'Cancel').props.disabled).toBe(true);
        await act(async () => startAnswer.resolve('t-new-1'));
        // The chat replaces this sheet, once (the hand-over order itself: start-task.test.ts, through useStart).
        expect(events.filter((event) => event === 'replace')).toHaveLength(1);
        expect(dispatched).toEqual([
            {
                type: 'REPLACE',
                payload: { name: 'Chat', params: { task: 't-new-1' } },
                source: 'sheet-1',
                target: 'root',
            },
        ]);
    });

    it('keeps the draft and says why when the start fails', async () => {
        const tree = render();
        act(() => field(tree).props.onChangeText('Rebuild the docs index'));
        choose(tree, 'new-session-profile', 'Bob');
        choose(tree, 'new-session-kind', KIND_AUTO);
        act(() => start(tree).props.onPress());
        expect(startAnswer.requests).toEqual([
            { profile: 'Bob', cwd: '/home/bob/infra', goal: 'Rebuild the docs index' },
        ]);
        await act(async () => startAnswer.reject(new Error('That folder is not one this profile has used.')));
        expect(field(tree).props.value).toBe('Rebuild the docs index');
        expect(
            tree.root.findAll((node) => (node.type as unknown) === 'banner').map((node) => node.props.children),
        ).toContain('That folder is not one this profile has used.');
        expect(dispatched).toEqual([]);
        expect(start(tree).props.busy).toBe(false);
    });

    it('never starts in a folder a refresh took from the profile (Sol r1 on #250)', () => {
        work.list = {
            ...LIST,
            profiles: [{ label: 'Ada', cwds: ['/home/ada/code/web', '/home/ada/code/gates'] }],
        } as unknown as WorkList;
        const tree = render();
        act(() => field(tree).props.onChangeText('Rebuild the docs index'));
        choose(tree, 'new-session-folder', '/home/ada/code/gates');
        expect(start(tree).props.disabled).toBe(false);
        // A refresh: only Bob now, with two folders of his own.
        work.list = {
            ...LIST,
            profiles: [{ label: 'Bob', cwds: ['/home/bob/infra', '/home/bob/site'] }],
        } as unknown as WorkList;
        act(() => tree.update(h(NewSessionSheet)));
        expect(find(tree, 'picker-row', 'testID', 'new-session-profile').props.value).toBe('Bob');
        expect(find(tree, 'picker-row', 'testID', 'new-session-folder').props.value).toBeNull();
        expect(start(tree).props.disabled).toBe(true);
    });

    it('names unnamed profiles "Unnamed profile", numbered, and starts with the label (factory-393)', () => {
        work.list = {
            ...LIST,
            profiles: [
                { label: 'p-0123456789ab', cwds: ['/home/ada/code/web'] },
                { label: 'p-ba9876543210', cwds: ['/home/bob/infra'] },
            ],
        } as unknown as WorkList;
        const tree = render();
        act(() => field(tree).props.onChangeText('Rebuild the docs index'));
        choose(tree, 'new-session-profile', 'p-ba9876543210');
        expect(menu.request?.actions.map((action) => (action as { label?: string }).label)).toEqual([
            'Unnamed profile 1',
            'Unnamed profile 2',
        ]);
        expect(find(tree, 'picker-row', 'testID', 'new-session-profile').props.value).toBe('Unnamed profile 2');
        expect(JSON.stringify(tree.toJSON())).not.toMatch(/p-[0-9a-f]{12}/);
        act(() => start(tree).props.onPress());
        expect(startAnswer.requests.at(-1)).toMatchObject({ profile: 'p-ba9876543210', cwd: '/home/bob/infra' });
    });

    const banners = (tree: ReactTestRenderer) => tree.root.findAll((node) => (node.type as unknown) === 'banner');
    const texts = (tree: ReactTestRenderer) => JSON.stringify(tree.toJSON());

    it('keeps the folder row for a broker without projects, and shows no project row', () => {
        const tree = render();
        expect(tree.root.findAll((node) => node.props.testID === 'new-session-project')).toHaveLength(0);
        expect(find(tree, 'picker-row', 'testID', 'new-session-folder').props.title).toBe('Folder');
        expect(texts(tree)).not.toContain(PROJECTS_NOTE);
    });

    it("picks a project from the backlog's streams in place of a folder, and says what the list is", () => {
        work.list = PROJECT_LIST;
        const tree = render();
        expect(tree.root.findAll((node) => node.props.testID === 'new-session-folder')).toHaveLength(0);
        expect(texts(tree)).toContain(PROJECTS_NOTE);
        act(() => field(tree).props.onChangeText('Rebuild the docs index'));
        expect(start(tree).props.disabled).toBe(true);
        choose(tree, 'new-session-project', 'factory');
        expect(menu.request?.title).toBe('Project');
        expect(menu.request?.actions.map((action) => (action as { label?: string }).label)).toEqual([
            'Socio',
            'Factory',
            'Craft · No repo yet',
            'Scout · No repo yet',
            'Erden',
        ]);
        expect(find(tree, 'picker-row', 'testID', 'new-session-project').props.value).toBe('Factory');
        expect(start(tree).props.disabled).toBe(false);
        act(() => start(tree).props.onPress());
        // A project, never a folder: the broker makes the worktree.
        expect(startAnswer.requests).toEqual([{ profile: 'Ada', project: 'factory', goal: 'Rebuild the docs index' }]);
        // Starting says so while the start is out.
        expect(banners(tree).map((node) => node.props.children)).toContain(STARTING_NOTE);
    });

    it("says in one line why a project with no repo can't start, and keeps Start off", () => {
        work.list = PROJECT_LIST;
        const tree = render();
        act(() => field(tree).props.onChangeText('Rebuild the docs index'));
        choose(tree, 'new-session-project', 'craft');
        expect(find(tree, 'picker-row', 'testID', 'new-session-project').props.value).toBe('Craft');
        expect(tree.root.find((node) => node.props.testID === 'new-session-no-repo').props.children).toBe(NO_REPO_WHY);
        expect(start(tree).props.disabled).toBe(true);
        expect(start(tree).props.accessibilityHint).toBe(NO_REPO_WHY);
        act(() => start(tree).props.onPress());
        expect(startAnswer.requests).toEqual([]);
    });

    it('waits on the backlog before naming projects, and offers none to pick meanwhile', () => {
        work.list = PROJECT_LIST;
        backlog.state = { kind: 'loading' };
        const tree = render();
        const row = find(tree, 'picker-row', 'testID', 'new-session-project');
        expect(row.props.value).toBe('Reading…');
        expect(row.props.disabled).toBe(true);
    });

    for (const [why, failure] of [
        ['still under way (202)', () => new StartPendingError()],
        ['unanswered (504)', () => new BrokerError(504, 'a didn’t answer in time.')],
    ] as const) {
        it(`shows a slow start ${why} as starting, then opens the task once the list shows it`, async () => {
            work.list = PROJECT_LIST;
            const tree = render();
            act(() => field(tree).props.onChangeText('Rebuild the docs index'));
            choose(tree, 'new-session-project', 'factory');
            act(() => start(tree).props.onPress());
            await act(async () => startAnswer.reject(failure()));
            // No red banner: it may still be starting.
            expect(banners(tree).map((node) => node.props.children)).toEqual([STARTING_NOTE]);
            expect(start(tree).props.busy).toBe(true);
            expect(field(tree).props.editable).toBe(false);
            expect(dispatched).toEqual([]);
            // The broker added it: the list shows a new task of this start.
            work.list = {
                ...PROJECT_LIST,
                tasks: [{ id: 't-new-7', goal: 'Rebuild the docs index', label: 'Ada', updated: 5 }],
            } as unknown as WorkList;
            act(() => tree.update(h(NewSessionSheet)));
            expect(dispatched).toEqual([
                {
                    type: 'REPLACE',
                    payload: { name: 'Chat', params: { task: 't-new-7' } },
                    source: 'sheet-1',
                    target: 'root',
                },
            ]);
        });
    }

    it('reads the list while it waits, and past its wait offers Retry, never an error', async () => {
        vi.useFakeTimers();
        try {
            work.list = PROJECT_LIST;
            const tree = render();
            act(() => field(tree).props.onChangeText('Rebuild the docs index'));
            choose(tree, 'new-session-project', 'factory');
            act(() => start(tree).props.onPress());
            await act(async () => startAnswer.reject(new StartPendingError()));
            const reads = events.filter((event) => event === 'refresh').length;
            await act(async () => {
                vi.advanceTimersByTime(STARTING_WAIT_MS - 1);
            });
            expect(events.filter((event) => event === 'refresh').length).toBeGreaterThan(reads + 10);
            await act(async () => {
                vi.advanceTimersByTime(1);
            });
            const late = tree.root.find((node) => node.props.testID === 'new-session-starting-late');
            expect(late.props.children).toBe(STARTING_LATE);
            expect(banners(tree).map((node) => node.props.children)).toEqual([STARTING_LATE]);
            // The form is the person's again; Retry looks once more.
            expect(start(tree).props.busy).toBe(false);
            await act(async () => late.props.action.onPress());
            expect(banners(tree).map((node) => node.props.children)).toEqual([STARTING_NOTE]);
            expect(startAnswer.requests).toHaveLength(1);
        } finally {
            vi.useRealTimers();
        }
    });
});
