import { createElement as h, type ReactNode } from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

// The Workspaces sheet on the screen (board U1; socio-226, socio-221): a tap switches to another workspace, a
// long-press removes one from the phone, Add a workspace starts Socio's add-workspace screens, and Sign out leaves
// only the open workspace.

const W1 = '1'.repeat(64);
const W2 = '2'.repeat(64);
const calls: string[] = [];
const state = {
    permission: 'granted' as string | null,
    lock: { required: [] as { id: string; name: string }[], chosen: false, method: 'face-id' },
    rows: [
        {
            id: W2,
            origin: 'https://acme.example.com',
            state: 'ready',
            name: 'Acme Labs',
            personName: null,
            personEmail: 'ada.l@acme.example',
            lastUsed: 0,
            endedAt: null,
            leaseLockedAt: null,
            unread: 4,
            waiting: null,
            position: 1,
            logo: null,
        },
        {
            id: W1,
            origin: 'https://ingenio.example.com',
            state: 'ready',
            name: 'Ingenio',
            personName: 'Ada L.',
            personEmail: 'ada@example.com',
            lastUsed: 0,
            endedAt: null,
            leaseLockedAt: null,
            unread: null,
            waiting: null,
            position: 0,
            logo: null,
        },
    ],
};

vi.mock('react-native', () => ({
    View: (props: Record<string, unknown>) => h('view', props),
    Pressable: (props: Record<string, unknown>) => h('press', props),
    Switch: (props: Record<string, unknown>) => h('switch', props),
    Linking: { openSettings: () => calls.push('settings') },
}));
vi.mock('@react-navigation/native', () => ({ useNavigation: () => ({ goBack: () => calls.push('close') }) }));
vi.mock('../../src/live', () => ({
    useHasWorkspaceScope: () => true,
    useWorkspaceScope: () => ({
        workspace: {
            id: W1,
            origin: 'https://ingenio.example.com',
            name: 'Ingenio',
            personName: 'Ada L.',
            personEmail: 'ada@example.com',
        },
    }),
    useCollections: () => ({}),
    useLiveQuery: () => ({ data: [] }),
}));
vi.mock('../../src/shell/queries', () => ({
    shellQuery: () => null,
    shellRows: () => ({ state: null, workspace: { user: { name: 'Ada L.', role: 'member' } } }),
}));
vi.mock('../../src/platform/active-scope', () => ({
    listWorkspaces: () => Promise.resolve(state.rows),
    storeRoot: () => '/docs',
    startAdding: () => calls.push('add'),
    switchTo: (id: string) => {
        calls.push(`switch ${id === W2 ? 'acme' : id}`);
        return Promise.resolve();
    },
}));
vi.mock('../../src/platform/app-lock', () => ({
    APP_LOCK_OS: 'ios',
    useAppLockSettings: () => state.lock,
    chooseAppLock: (on: boolean) => {
        calls.push(`lock ${on}`);
        return Promise.resolve(true);
    },
}));
vi.mock('../../src/platform/notification-ask', () => ({
    useNotificationAsk: () => ({ availability: 'available', permission: state.permission, showing: null }),
    notificationAsk: { turnOn: () => calls.push('ask') },
}));
vi.mock('../../src/screens/action-menu', () => ({
    ActionMenu: (props: { request: unknown; children: ReactNode }) =>
        h('menu', { request: props.request }, props.children),
}));
vi.mock('../../src/screens/remove-workspace', () => ({
    askThenRemoveWorkspace: (id: string) => {
        calls.push(`remove ${id === W2 ? 'acme' : id}`);
        return Promise.resolve();
    },
}));
vi.mock('../../src/screens/sign-out-ask', () => ({
    askThenSignOut: (id: string) => {
        calls.push(`sign out ${id === W1 ? 'ingenio' : id}`);
        return Promise.resolve();
    },
}));
vi.mock('../../src/screens/shell-parts', () => ({
    CountBadge: ({ label }: { label: string }) => h('badge', { label }),
}));
vi.mock('../../src/i18n/use-t', () => ({ useSay: () => (line: unknown) => String(line) }));
vi.mock('../../src/theme/scheme', () => ({ useScheme: () => 'dark' }));
vi.mock('../../src/theme/theme', () => ({ colorsOf: () => ({ input: '#333', primary: '#4f9d90' }) }));
vi.mock('../../src/ui', () => ({
    AppSymbol: ({ name }: { name: string }) => h('icon', { name }),
    RowSeparator: () => h('separator'),
    Text: ({ children, testID }: { children: ReactNode; testID?: string }) => h('text', { testID }, children),
}));
vi.mock('../../src/factory/phone-ui', () => ({
    FactoryGroup: ({ children, testID }: { children: ReactNode; testID?: string }) => h('group', { testID }, children),
    SectionTitle: ({ children }: { children: ReactNode }) => h('text', null, children),
    TapSurface: (props: { children: ReactNode; label: string; testID: string; onPress: () => void }) =>
        h('press', { testID: props.testID, accessibilityLabel: props.label, onPress: props.onPress }, props.children),
    TapAvatar: (props: { children: ReactNode; label: string; testID: string; onPress: () => void }) =>
        h('press', { testID: props.testID, accessibilityLabel: props.label, onPress: props.onPress }, props.children),
    TapSwitchRow: (props: {
        children: ReactNode;
        label: string;
        hint: string;
        on: boolean;
        disabled: boolean;
        testID: string;
        onToggle: () => void;
    }) =>
        h(
            'press',
            {
                testID: props.testID,
                accessibilityRole: 'switch',
                accessibilityLabel: props.label,
                accessibilityHint: props.hint,
                accessibilityState: { checked: props.on, disabled: props.disabled },
                onPress: props.onToggle,
            },
            props.children,
        ),
}));
vi.mock('../../src/factory/sheet-parts', () => ({
    SheetBody: ({ children }: { children: ReactNode }) => h('sheet', null, children),
}));
vi.mock('../../src/factory/workspace-tile', () => ({
    WorkspacePicture: ({ name }: { name: string }) => h('picture', { name }),
}));

vi.stubGlobal('__DEV__', false);
const { WorkspacesSheet } = await import('../../src/factory/workspaces-sheet');

async function render(): Promise<ReactTestRenderer> {
    let tree!: ReactTestRenderer;
    await act(async () => {
        tree = create(h(WorkspacesSheet));
        await Promise.resolve();
    });
    return tree;
}
const byID = (tree: ReactTestRenderer, testID: string): ReactTestInstance =>
    tree.root.find((node) => (node.type as unknown) === 'press' && node.props.testID === testID);
const press = (node: ReactTestInstance) => act(() => (node.props.onPress as () => void)());
const words = (node: ReactTestInstance) =>
    node.findAll((child) => (child.type as unknown) === 'text').map((child) => child.props.children as string);

describe('the Workspaces sheet', () => {
    it('lists each workspace with the account signed in there, the open one first and checked', async () => {
        const tree = await render();
        const ingenio = byID(tree, 'workspaces-ingenio.example.com');
        const acme = byID(tree, 'workspaces-acme.example.com');
        expect(words(ingenio)).toEqual(['Ingenio', 'ingenio.example.com', 'ada@example.com']);
        expect(
            ingenio.findAll((node) => (node.type as unknown) === 'icon' && node.props.name === 'check'),
        ).toHaveLength(1);
        expect(words(acme)).toEqual(['Acme Labs', 'acme.example.com', 'ada.l@acme.example']);
        expect(acme.findByType('badge' as never).props.label).toBe('4');
        expect(acme.findAll((node) => (node.type as unknown) === 'icon' && node.props.name === 'check')).toHaveLength(
            0,
        );
        const list = tree.root.find(
            (node) => (node.type as unknown) === 'group' && node.props.testID === 'workspaces-list',
        );
        const order = list.findAll((node) => (node.type as unknown) === 'press').map((node) => node.props.testID);
        expect(order).toEqual(['workspaces-ingenio.example.com', 'workspaces-acme.example.com', 'workspaces-add']);
    });

    it('switches to another workspace on a tap, and only closes on the open one', async () => {
        const tree = await render();
        calls.length = 0;
        press(byID(tree, 'workspaces-ingenio.example.com'));
        press(byID(tree, 'workspaces-acme.example.com'));
        press(byID(tree, 'workspaces-close'));
        expect(calls).toEqual(['close', 'close', 'switch acme', 'close']);
    });

    it('removes a workspace from the phone from its long-press menu, and adds one', async () => {
        const tree = await render();
        calls.length = 0;
        const menu = tree.root.findAll((node) => (node.type as unknown) === 'menu')[1]!;
        const request = menu.props.request as { actions: { label: string }[]; onAction: (name: string) => void };
        expect(request.actions.map((action) => action.label)).toEqual(['Remove from this phone']);
        act(() => request.onAction('remove'));
        press(byID(tree, 'workspaces-add'));
        expect(calls).toEqual(['close', 'remove acme', 'close', 'add']);
    });

    it('signs out of the open workspace alone, saying who is signed in there', async () => {
        const tree = await render();
        calls.length = 0;
        expect(tree.root.find((node) => node.props.testID === 'workspaces-signed-in').props.children).toBe(
            'Signed in as Ada L. · Member',
        );
        const signOut = byID(tree, 'workspaces-sign-out');
        expect(signOut.props.accessibilityLabel).toBe('Sign out of Ingenio');
        press(signOut);
        expect(calls).toEqual(['sign out ingenio']);
    });

    it("has this phone's Notifications and App lock", async () => {
        state.permission = 'undetermined';
        const tree = await render();
        calls.length = 0;
        const notifications = byID(tree, 'workspaces-notifications');
        expect(notifications.props.accessibilityLabel).toBe('Notifications, Turn on');
        press(notifications);
        // The whole row is the switch (TapSwitchRow), with the row's words.
        const lock = byID(tree, 'workspaces-app-lock');
        expect(lock.props).toMatchObject({
            accessibilityRole: 'switch',
            accessibilityLabel: 'App lock',
            accessibilityHint: 'Face ID when Factory opens',
            accessibilityState: { checked: false, disabled: false },
        });
        press(lock);
        expect(calls).toEqual(['ask', 'lock true']);
        state.permission = 'granted';
    });
});

describe("the fixture build's Workspaces sheet (no workspace open)", () => {
    it('shows the fixture workspaces and Sign out, as the U1 flow checks them', async () => {
        const { fixtureWorkspaces } = await import('../../src/factory/dev/fixture-workspaces');
        const { Workspaces } = await import('../../src/factory/workspaces-sheet');
        const signOut = vi.fn();
        let tree!: ReactTestRenderer;
        act(() => {
            tree = create(h(Workspaces, { data: fixtureWorkspaces(), signOut }));
        });
        // The flow matches the row's one label, and Sign out by its words.
        const acme = byID(tree, 'workspaces-acme.example.com');
        expect(acme.props.accessibilityLabel).toMatch(/^Acme Labs, acme\.example\.com, ada\.l@acme\.example/);
        const button = byID(tree, 'workspaces-sign-out');
        expect(button.props.accessibilityLabel).toBe('Sign out of Ingenio');
        press(button);
        expect(signOut).toHaveBeenCalledOnce();
    });
});
