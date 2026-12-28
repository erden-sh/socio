import { createElement as h, type ReactNode } from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
    currentChoices,
    KIND_AUTO,
    kindChoices,
    PLACEMENT_NOTE,
    profileFolders,
} from '../../src/factory/new-session-view';
import type { WorkList } from '../../src/net/factory/work';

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
vi.mock('../../src/net/factory/work', () => ({
    startTask: (_connection: unknown, request: unknown) => {
        startAnswer.requests.push(request);
        return new Promise<string>((resolve, reject) => {
            startAnswer.resolve = resolve;
            startAnswer.reject = reject;
        });
    },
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
    Banner: ({ children }: { children: ReactNode }) => h('banner', null, children),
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
});
