import { createElement as h, type ReactNode } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The Factory app's root with SOCIO_SIGN_IN (src/factory/flags.ts) off and on. Off, the default until the
// app reads the factory through the plugin (socio-78 PR 6): the app signs in once, through Cloudflare
// Access and pairing, and nothing of the Socio sign-in runs or shows, even with a workspace a tester
// added on an earlier build on the phone. On: #470's first launch, as it was. app.tsx's neighbors are
// stood in for by named elements, and each case loads app.tsx afresh with the flag it names.

const calls = {
    startLaunch: vi.fn(),
    setCommitGuard: vi.fn(),
    setWorkspaceScreenOpener: vi.fn(),
    setScannedLinkOpener: vi.fn(),
    clearWebViewData: vi.fn(() => Promise.resolve(true)),
    admitWorkspace: vi.fn(() => Promise.resolve('found')),
};
/** The order the launch's first steps ran in. */
const order: string[] = [];
/** What the stood-in store says: open with a workspace on the phone, or on its first launch. */
const store = {
    gate: 'app' as 'app' | 'add-workspace' | 'locked',
    /** The open workspace's session (sync/session.ts): still good, or past its expiry. */
    session: 'signed-in' as 'signed-in' | 'expired',
};
/** The open workspace, as a copy an earlier build kept (5806 or 5832). */
const KEPT = { origin: 'https://acme.example.com', name: 'Acme' };
const SCOPE = { fetch: vi.fn(), workspace: KEPT };

const OPEN = { kind: 'open' };
const IDLE = { kind: 'idle' };
const PLUGIN_IDLE = { status: { kind: 'idle' }, resets: 0 };

const stub =
    (name: string) =>
    ({ children }: { children?: ReactNode }) =>
        h(name, null, children);

function mockNeighbors(socioSignIn: boolean) {
    vi.doMock('../../src/factory/flags', () => ({ SOCIO_SIGN_IN: socioSignIn }));
    vi.doMock('@react-navigation/native', () => ({
        createNavigationContainerRef: () => ({ isReady: () => false, dispatch: vi.fn() }),
        createStaticNavigation: (tree: { name: string }) => () => h(tree.name),
        StackActions: { popTo: vi.fn() },
    }));
    vi.doMock('@react-navigation/native-stack', () => ({
        createNativeStackNavigator: () => ({ name: 'factory-screens' }),
    }));
    vi.doMock('expo-splash-screen', () => ({
        preventAutoHideAsync: () => Promise.resolve(),
        hideAsync: () => Promise.resolve(),
    }));
    vi.doMock('react-native', () => ({ Alert: { alert: vi.fn() }, Platform: { OS: 'ios' } }));
    vi.doMock('react-native-gesture-handler', () => ({ GestureHandlerRootView: stub('gestures') }));
    vi.doMock('react-native-keyboard-controller', () => ({ KeyboardProvider: stub('keyboard') }));
    vi.doMock('react-native-safe-area-context', () => ({ SafeAreaProvider: stub('safe-area') }));
    vi.doMock('../../src/data', () => ({ setCommitGuard: calls.setCommitGuard }));
    vi.doMock('../../src/live/active-scope', () => ({ ActiveWorkspace: stub('active-workspace') }));
    vi.doMock('../../src/navigation/presets', () => ({
        onPlatform: (options: unknown) => options,
        page: () => ({}),
        pageSheet: () => ({}),
        sheet: () => ({}),
    }));
    vi.doMock('../../src/navigation/root-gate', () => ({ useRootGate: () => store.gate }));
    vi.doMock('../../src/navigation/scanned-link', () => ({ setScannedLinkOpener: calls.setScannedLinkOpener }));
    vi.doMock('../../src/navigation/screen-boundary', () => ({ ScreenBoundary: stub('boundary') }));
    vi.doMock('../../src/platform/active-scope', () => ({ activeScope: {} }));
    vi.doMock('../../src/platform/device-store', () => ({
        launchStatus: { subscribe: () => () => undefined, get: () => OPEN },
        startLaunch: calls.startLaunch,
    }));
    vi.doMock('../../src/platform/sign-out', () => ({
        signOutStatus: { subscribe: () => () => undefined, get: () => IDLE },
    }));
    vi.doMock('../../src/platform/workspace-link', () => ({
        setWorkspaceScreenOpener: calls.setWorkspaceScreenOpener,
        workspaceLinks: { receive: vi.fn() },
    }));
    vi.doMock('../../src/screens/app-lock', () => ({ AppLockLayer: stub('app-lock') }));
    vi.doMock('../../src/screens/i18n-root', () => ({ I18nRoot: stub('i18n') }));
    vi.doMock('../../src/screens/signing-out', () => ({ SigningOut: stub('signing-out') }));
    vi.doMock('../../src/screens/workspace-failed', () => ({ WorkspaceFailed: stub('workspace-failed') }));
    vi.doMock('../../src/theme/native-colors', () => ({ applySystemColors: vi.fn() }));
    vi.doMock('../../src/theme/navigation-theme', () => ({ navigationTheme: () => ({}) }));
    vi.doMock('../../src/theme/scheme', () => ({ useScheme: () => 'light' }));
    vi.doMock('../../src/theme/system-bars', () => ({ SystemBars: stub('system-bars') }));
    vi.doMock('../../src/ui', () => ({
        Banner: stub('banner'),
        hasLiquidGlass: () => false,
        Screen: stub('screen'),
        Text: stub('text'),
    }));
    vi.doMock('../../src/factory/chat-screen', () => ({ ChatScreen: stub('chat') }));
    vi.doMock('../../src/factory/connection', () => ({ ConnectionProvider: stub('connection') }));
    vi.doMock('../../src/factory/factory-home', () => ({ FactoryHome: stub('home') }));
    vi.doMock('../../src/factory/live-session-screen', () => ({ LiveSessionScreen: stub('live') }));
    vi.doMock('../../src/factory/new-session-sheet', () => ({ NewSessionSheet: stub('new-session') }));
    vi.doMock('../../src/factory/notification-ask', () => ({
        FactoryNotificationAskSheet: stub('notification-ask'),
        NotificationAskLayout: stub('notification-ask-layout'),
    }));
    vi.doMock('../../src/factory/onboarding', () => ({
        FactoryOnboarding: { name: 'socio-onboarding' },
        FactoryLocked: { name: 'socio-locked' },
    }));
    vi.doMock('../../src/factory/phone-ui', () => ({ FactoryButton: stub('button') }));
    vi.doMock('../../src/factory/plugin-connection', () => ({ PluginConnectionProvider: stub('plugin-connection') }));
    vi.doMock('../../src/factory/plugin-gate', () => ({
        pluginGuard: () => 'plugin-guard',
        pluginState: { subscribe: () => () => undefined, get: () => PLUGIN_IDLE },
        admitWorkspace: calls.admitWorkspace,
    }));
    vi.doMock('../../modules/socio-device', () => ({ clearWebViewData: calls.clearWebViewData }));
    vi.doMock('../../src/live', () => ({
        useWorkspaceScope: () => SCOPE,
        useSessionState: () => store.session,
    }));
    vi.doMock('../../src/platform/fetch', () => ({ appFetch: vi.fn() }));
    vi.doMock('../../src/platform/user-agent', () => ({ APP_USER_AGENT: 'Socio-test/1' }));
    vi.doMock('../../src/factory/plugin-screens', () => ({ PluginCoverLayer: stub('plugin-cover') }));
    vi.doMock('../../src/factory/scanned-link', () => ({ scannedLinkOpener: () => vi.fn() }));
    vi.doMock('../../src/factory/session-info-sheet', () => ({ SessionInfoSheet: stub('session-info') }));
    vi.doMock('../../src/factory/sign-in', () => ({ FactoryGate: stub('access-gate') }));
    vi.doMock('../../src/factory/tabs', () => ({ factoryWayOut: vi.fn(), hasFactoryTabs: () => true }));
    vi.doMock('../../src/factory/tabs-navigator', () => ({ FactoryTabs: stub('tabs') }));
    vi.doMock('../../src/factory/tool-details-sheet', () => ({ ToolDetailsSheet: stub('tool-details') }));
    vi.doMock('../../src/factory/transcript-image-viewer', () => ({ TranscriptImageViewer: stub('transcript-image') }));
    vi.doMock('../../global.css', () => ({}));
}

/** app.tsx loaded afresh with the flag, and its root rendered: the element names, in order. */
async function launched(socioSignIn: boolean) {
    vi.resetModules();
    vi.stubGlobal('__DEV__', false);
    mockNeighbors(socioSignIn);
    const { FactoryApp } = await import('../../src/factory/app');
    let tree!: ReactTestRenderer;
    await act(() => {
        tree = create(h(FactoryApp));
    });
    const names = tree.root.findAll((node) => typeof node.type === 'string').map((node) => node.type as string);
    return names;
}

const SOCIO_SIGN_IN_PARTS = ['app-lock', 'plugin-cover', 'socio-onboarding', 'socio-locked'];

beforeEach(() => {
    for (const call of Object.values(calls)) {
        call.mockClear();
    }
    order.length = 0;
    calls.clearWebViewData.mockImplementation(() => {
        order.push('clear-web-data');
        return Promise.resolve(true);
    });
    calls.startLaunch.mockImplementation(() => {
        order.push('start-launch');
    });
    calls.admitWorkspace.mockImplementation(() => Promise.resolve('found'));
    store.gate = 'app';
    store.session = 'signed-in';
});
afterEach(() => {
    vi.resetModules();
    vi.unstubAllGlobals();
});

describe('SOCIO_SIGN_IN off (the default until socio-78 PR 6)', () => {
    it('is off in this build', async () => {
        vi.resetModules();
        vi.doUnmock('../../src/factory/flags');
        const { SOCIO_SIGN_IN } = await import('../../src/factory/flags');
        expect(SOCIO_SIGN_IN).toBe(false);
    });

    it('signs in through Access alone, then the Factory’s screens', async () => {
        const names = await launched(false);
        expect(names.indexOf('access-gate')).toBeGreaterThan(-1);
        expect(names.indexOf('access-gate')).toBeLessThan(names.indexOf('factory-screens'));
        expect(names.filter((name) => SOCIO_SIGN_IN_PARTS.includes(name))).toEqual([]);
    });

    it('opens no store, sets no commit guard and handles no workspace link', async () => {
        await launched(false);
        expect(calls.startLaunch).not.toHaveBeenCalled();
        expect(calls.setCommitGuard).not.toHaveBeenCalled();
        expect(calls.setWorkspaceScreenOpener).not.toHaveBeenCalled();
        expect(calls.setScannedLinkOpener).not.toHaveBeenCalled();
        // Access's cookies are its sign-in while it is the way in: nothing clears them.
        expect(calls.clearWebViewData).not.toHaveBeenCalled();
    });

    it('lands a tester who signed in to a workspace on 5806 or 5832, or none, on Access, never Add a workspace', async () => {
        for (const gate of ['app', 'add-workspace', 'locked'] as const) {
            store.gate = gate;
            const names = await launched(false);
            expect(names).toContain('access-gate');
            expect(names.filter((name) => SOCIO_SIGN_IN_PARTS.includes(name))).toEqual([]);
        }
    });
});

describe('SOCIO_SIGN_IN on (#470, for socio-78 PR 6)', () => {
    it('opens the store, sets the plugin check as the commit guard, and handles workspace links', async () => {
        await launched(true);
        expect(calls.startLaunch).toHaveBeenCalledTimes(1);
        expect(calls.setCommitGuard).toHaveBeenCalledWith('plugin-guard');
        expect(calls.setWorkspaceScreenOpener).toHaveBeenCalledTimes(1);
        expect(calls.setScannedLinkOpener).toHaveBeenCalledTimes(1);
    });

    it('shows Add a workspace on a first launch, under the plugin check’s cover', async () => {
        store.gate = 'add-workspace';
        const names = await launched(true);
        expect(names).toEqual(expect.arrayContaining(['app-lock', 'plugin-cover', 'socio-onboarding']));
        expect(names).not.toContain('access-gate');
    });

    it('shows the Factory’s screens through the workspace’s plugin, never Access, once a workspace is on the phone', async () => {
        const names = await launched(true);
        expect(names.indexOf('plugin-cover')).toBeLessThan(names.indexOf('plugin-connection'));
        expect(names.indexOf('plugin-connection')).toBeLessThan(names.indexOf('factory-screens'));
        expect(names).not.toContain('access-gate');
    });
});

describe('the first launch of the Socio-only build, from each state a tester’s phone can be in', () => {
    it('Access-paired (5834 to 5901): the web views’ stores are cleared before anything else runs', async () => {
        await launched(true);
        expect(calls.clearWebViewData).toHaveBeenCalledTimes(1);
        expect(order).toEqual(['clear-web-data', 'start-launch']);
    });

    it('a clearing that fails holds nothing up: the launch goes on, with no error screen', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        calls.clearWebViewData.mockImplementation(() => Promise.reject(new Error('no context')));
        try {
            store.gate = 'add-workspace';
            const names = await launched(true);
            expect(calls.startLaunch).toHaveBeenCalledTimes(1);
            expect(names).toContain('socio-onboarding');
            expect(names).not.toContain('launch-failed');
            expect(warn).toHaveBeenCalledTimes(1);
        } finally {
            warn.mockRestore();
        }
    });

    it('no stored workspace: one Socio sign-in, Add a workspace, with no error or lock screen', async () => {
        store.gate = 'add-workspace';
        const names = await launched(true);
        expect(names).toContain('socio-onboarding');
        for (const other of ['socio-locked', 'factory-screens', 'workspace-failed', 'signing-out']) {
            expect(names).not.toContain(other);
        }
        expect(calls.admitWorkspace).not.toHaveBeenCalled();
    });

    it('a stored workspace whose session is good goes straight in, and the plugin check runs behind it', async () => {
        const names = await launched(true);
        expect(names).toContain('factory-screens');
        expect(names).not.toContain('socio-locked');
        expect(calls.admitWorkspace).toHaveBeenCalledTimes(1);
        const [deps, signal] = calls.admitWorkspace.mock.calls[0] as unknown as [Record<string, unknown>, AbortSignal];
        expect(deps).toMatchObject({ request: SCOPE.fetch, origin: KEPT.origin, workspace: KEPT.name });
        expect(typeof deps.open).toBe('function');
        expect(signal.aborted).toBe(false);
    });

    it('a stored workspace whose session ran out shows the sign-in for it, and reads nothing through the plugin', async () => {
        store.session = 'expired';
        const names = await launched(true);
        expect(names).toContain('socio-locked');
        expect(names).not.toContain('plugin-connection');
        expect(names).not.toContain('factory-screens');
        expect(calls.admitWorkspace).not.toHaveBeenCalled();
    });

    it('a stored workspace the server ended or locked shows the same sign-in, never the Factory', async () => {
        store.gate = 'locked';
        const names = await launched(true);
        expect(names).toContain('socio-locked');
        expect(names).not.toContain('factory-screens');
        expect(calls.admitWorkspace).not.toHaveBeenCalled();
    });
});
