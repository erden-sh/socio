import { createNavigationContainerRef, createStaticNavigation, StackActions } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import * as SplashScreen from 'expo-splash-screen';
import { useEffect, useSyncExternalStore } from 'react';
import { Alert, Platform } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { KeyboardProvider } from 'react-native-keyboard-controller';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { clearWebViewData } from '../../modules/socio-device';
import { setCommitGuard } from '../data';
import { ActiveWorkspace } from '../live/active-scope';
import { onPlatform, page, pageSheet, sheet } from '../navigation/presets';
import { useRootGate } from '../navigation/root-gate';
import { setScannedLinkOpener } from '../navigation/scanned-link';
import { ScreenBoundary } from '../navigation/screen-boundary';
import { nativePluginOpener } from '../net/factory/plugin-open';
import type { BrokerConnection } from '../net/factory/waiting';
import { activeScope } from '../platform/active-scope';
import { launchStatus, startLaunch } from '../platform/device-store';
import { appFetch } from '../platform/fetch';
import { signOutStatus } from '../platform/sign-out';
import { APP_USER_AGENT } from '../platform/user-agent';
import { setWorkspaceScreenOpener, workspaceLinks } from '../platform/workspace-link';
import { AppLockLayer } from '../screens/app-lock';
import { I18nRoot } from '../screens/i18n-root';
import { SigningOut } from '../screens/signing-out';
import { WorkspaceFailed } from '../screens/workspace-failed';
import { applySystemColors } from '../theme/native-colors';
import { navigationTheme } from '../theme/navigation-theme';
import { useScheme } from '../theme/scheme';
import { SystemBars } from '../theme/system-bars';
import { Banner, hasLiquidGlass, Screen, Text } from '../ui';

import { ChatScreen } from './chat-screen';
import { ConnectionProvider } from './connection';
import { FactoryHome } from './factory-home';
import { SOCIO_SIGN_IN } from './flags';
import { LiveSessionScreen } from './live-session-screen';
import { NewSessionSheet } from './new-session-sheet';
import { FactoryNotificationAskSheet, NotificationAskLayout } from './notification-ask';
import { FactoryLocked, FactoryOnboarding } from './onboarding';
import { FactoryButton } from './phone-ui';
import { pluginGuard, pluginState } from './plugin-gate';
import { PluginCoverLayer } from './plugin-screens';
import { retireAccess } from './retire-access';
import { scannedLinkOpener } from './scanned-link';
import { SessionInfoSheet } from './session-info-sheet';
import { FactoryGate } from './sign-in';
import { factoryWayOut, hasFactoryTabs } from './tabs';

import '../../global.css';

import { FactoryTabs } from './tabs-navigator';
import { ToolDetailsSheet } from './tool-details-sheet';
import { TranscriptImageViewer } from './transcript-image-viewer';
import { WorkspaceScreens } from './workspace-screens';

// The Factory app's root (variant.ts `factory`; a Socio-family app for agent sessions,
// memos/FACTORY-MOBILE-APP.md). It is compiled into the factory build alone: src/entry.ts
// is replaced by src/factory/entry.ts when APP_VARIANT is factory (metro.config.js), so Socio's
// bundles never contain this folder. It shares the theme, the primitives and the workspace store with Socio.
//
// With SOCIO_SIGN_IN off (flags.ts, the default until socio-78 PR 6), the app signs in once, through
// Cloudflare Access and its pairing (sign-in.tsx), and nothing below about the Socio workspace runs: no store
// is opened, no commit guard is set, no workspace link is handled, and no onboarding, lock, checking or stop
// screen can show. With it on:
// A person signs in to a Socio workspace first (onboarding.tsx: Socio's own add-workspace screens), and the
// sign-in commits only when the workspace has the Factory plugin for them (plugin-gate.ts: a commit guard on
// Socio's sign-in, which launches the plugin natively, src/net/factory/plugin-open.ts, and reads its
// /api/status; the checking and stop screens draw over everything, plugin-screens.tsx). Once a workspace is on
// the phone the Factory's screens show, reading through the workspace's Factory plugin with the workspace's own
// sign-in (plugin-connection.tsx: the plugin session held natively, src/net/factory/plugin-session.ts, and the
// transport, plugin-transport.ts), never through Access: Access and its pairing are the flag-off path only.

const fonts = Platform.OS === 'ios' ? 'ios' : 'android';
const THEMES = { light: navigationTheme('light', fonts), dark: navigationTheme('dark', fonts) };

const Stack = createNativeStackNavigator({
    // Every screen has an error boundary, with the Factory app's way out (no root gate: back, or none).
    screenLayout: (props) => <ScreenBoundary {...props} findWayOut={factoryWayOut} appName="Factory" />,
    screens: {
        // iOS: the native tabs (tabs.ts), each with its own bar. Android: the one-page home.
        // With the notification ask beside it (notification-ask.tsx).
        Home: hasFactoryTabs(Platform.OS)
            ? { screen: FactoryTabs, layout: NotificationAskLayout, options: { headerShown: false } }
            : {
                  screen: FactoryHome,
                  layout: NotificationAskLayout,
                  options: onPlatform(page({ title: 'Factory', header: 'large' }), Platform.OS, hasLiquidGlass()),
              },
        // Board S2: a task's chat is pushed over the tabs (the bar hides); so is an interactive session.
        Chat: {
            screen: ChatScreen,
            options: onPlatform(page({ title: 'Chat' }), Platform.OS, hasLiquidGlass()),
        },
        LiveSession: {
            screen: LiveSessionScreen,
            options: onPlatform(page({ title: 'Session' }), Platform.OS, hasLiquidGlass()),
        },
        // Board N2: New session is a page sheet from + on a tab.
        NewSession: {
            screen: NewSessionSheet,
            options: onPlatform(pageSheet(), Platform.OS, hasLiquidGlass()),
        },
        // Board S3: a task's info is a sheet at the medium height over its chat (from the chat's title,
        // in the root stack or the Inbox tab's), so it is the root's: it covers the tabs either way.
        SessionInfo: {
            screen: SessionInfoSheet,
            options: onPlatform(sheet({ detent: 0.6 }), Platform.OS, hasLiquidGlass()),
        },
        // Board S5: a session's tool calls open at the medium height and drag to large, over the session.
        ToolDetails: {
            screen: ToolDetailsSheet,
            options: onPlatform(sheet({ detent: 0.6 }), Platform.OS, hasLiquidGlass()),
        },
        // The notification ask's explanation, sized to its words, as Socio's is.
        NotificationAsk: {
            screen: FactoryNotificationAskSheet,
            options: onPlatform(sheet({ detent: 'fit' }), Platform.OS, hasLiquidGlass()),
        },
        // A transcript picture whole, over the session (its own black page; a tap closes it).
        TranscriptImage: {
            screen: TranscriptImageViewer,
            options: { presentation: 'fullScreenModal', headerShown: false, animation: 'fade' },
        },
    },
});
const Navigation = createStaticNavigation(Stack);
const OnboardingNavigation = createStaticNavigation(FactoryOnboarding);
const LockedNavigation = createStaticNavigation(FactoryLocked);

// Development builds only: EXPO_PUBLIC_FACTORY_FIXTURE=1 puts the fixture broker (dev/fixture-broker.ts) in
// place of the sign-in, to see the screens on a simulator. The require sits behind __DEV__, which a
// release bundle compiles to false, so the fixtures are dropped from it.
const FIXTURE: BrokerConnection | null =
    __DEV__ && process.env.EXPO_PUBLIC_FACTORY_FIXTURE === '1'
        ? // oxlint-disable-next-line typescript/no-require-imports -- a static import would keep the fixtures in release bundles
          (require('./dev/fixture-broker') as typeof import('./dev/fixture-broker')).createFixtureBroker()
        : null;

applySystemColors();
SplashScreen.preventAutoHideAsync().catch(() => {});
/** How the plugin check opens the plugin: natively, with the app's fetch. */
const openPlugin = nativePluginOpener({ fetch: appFetch, userAgent: APP_USER_AGENT });
if (SOCIO_SIGN_IN) {
    // What the old Cloudflare Access sign-in left in the web views' stores goes first (retire-access.ts). Only
    // with the flag on: off, Access is still the way in, and its cookies are its sign-in.
    void retireAccess(clearWebViewData);
    startLaunch();
    // A sign-in is committed only when the workspace has the Factory plugin for this person.
    setCommitGuard(pluginGuard(openPlugin));
}

/** The onboarding stack's container, so a scanned workspace link can bring Add a workspace back to the top. */
const onboardingRef = createNavigationContainerRef();
const openAddWorkspace = () => {
    if (onboardingRef.isReady()) {
        onboardingRef.dispatch(StackActions.popTo('AddWorkspace'));
    }
};
// A workspace link the QR scanner reads: held for the first screen, which probes its host.
if (SOCIO_SIGN_IN) {
    setWorkspaceScreenOpener(openAddWorkspace);
    setScannedLinkOpener(
        scannedLinkOpener({
            receive: (url) => workspaceLinks.receive(url),
            notice: (title, message) => Alert.alert(title, message),
        }),
    );
}

/** The Factory app's root: the Socio workspace sign-in first when SOCIO_SIGN_IN is on, else Access alone. */
export function FactoryApp() {
    return SOCIO_SIGN_IN ? <WorkspaceApp /> : <AccessApp />;
}

/**
 * The app as before #470 (SOCIO_SIGN_IN off): Access and pairing (sign-in.tsx), then the Factory's screens.
 * Nothing on the phone from the Socio sign-in is read, so a tester who added a workspace on an earlier
 * build lands on the Access sign-in, or straight in when still paired.
 */
function AccessApp() {
    const scheme = useScheme();
    useEffect(() => {
        void SplashScreen.hideAsync();
    }, []);
    return (
        <I18nRoot>
            <GestureHandlerRootView style={{ flex: 1 }}>
                <KeyboardProvider>
                    <SafeAreaProvider>
                        {FIXTURE !== null ? (
                            <ConnectionProvider value={FIXTURE}>
                                <Navigation theme={THEMES[scheme]} />
                            </ConnectionProvider>
                        ) : (
                            <FactoryGate>
                                <Navigation theme={THEMES[scheme]} />
                            </FactoryGate>
                        )}
                        <SystemBars />
                    </SafeAreaProvider>
                </KeyboardProvider>
            </GestureHandlerRootView>
        </I18nRoot>
    );
}

/** The app with the Socio workspace sign-in in front (SOCIO_SIGN_IN on). */
function WorkspaceApp() {
    const scheme = useScheme();
    const launch = useSyncExternalStore(launchStatus.subscribe, launchStatus.get);
    const signingOut = useSyncExternalStore(signOutStatus.subscribe, signOutStatus.get);
    const opening = launch.kind === 'opening';
    // The splash stays until the store has opened: the gate then knows what to show.
    useEffect(() => {
        if (!opening) {
            void SplashScreen.hideAsync();
        }
    }, [opening]);
    if (opening) {
        return null;
    }
    return (
        // Socio's words for the shared components (the action menu's Cancel, the error boundary, the sign-in
        // screens), which would show their keys without it.
        <I18nRoot>
            <GestureHandlerRootView style={{ flex: 1 }}>
                <KeyboardProvider>
                    <SafeAreaProvider>
                        {/* A workspace that requires the app lock gets it here too, as in Socio. */}
                        <AppLockLayer launched={launch.kind === 'open'}>
                            {/* The plugin check, while it asks and when it said no: a cover over everything. */}
                            <PluginCoverLayer>
                                {FIXTURE !== null ? (
                                    <ConnectionProvider value={FIXTURE}>
                                        <Navigation theme={THEMES[scheme]} />
                                    </ConnectionProvider>
                                ) : launch.kind !== 'open' ? (
                                    <LaunchFailed />
                                ) : signingOut.kind !== 'idle' ? (
                                    <SigningOut status={signingOut} />
                                ) : (
                                    <ActiveWorkspace
                                        source={activeScope}
                                        failed={(workspaceId) => <WorkspaceFailed workspaceId={workspaceId} />}
                                    >
                                        <Gate theme={THEMES[scheme]} />
                                    </ActiveWorkspace>
                                )}
                            </PluginCoverLayer>
                        </AppLockLayer>
                        <SystemBars />
                    </SafeAreaProvider>
                </KeyboardProvider>
            </GestureHandlerRootView>
        </I18nRoot>
    );
}

/** What shows by the root gate (navigation/root-gate.ts): onboarding, the lock screen, or the Factory's screens. */
function Gate({ theme }: { readonly theme: (typeof THEMES)['light'] }) {
    const gate = useRootGate();
    // Switch workspace on the stop screen starts the sign-in screens over: a new key is a new stack.
    const { resets } = useSyncExternalStore(pluginState.subscribe, pluginState.get);
    if (gate === 'add-workspace') {
        return <OnboardingNavigation key={resets} ref={onboardingRef} theme={theme} />;
    }
    if (gate === 'locked') {
        return <LockedNavigation theme={theme} />;
    }
    // The Factory's screens read the workspace's Factory plugin with the workspace's sign-in, checked as they open.
    return (
        <WorkspaceScreens open={openPlugin} locked={<LockedNavigation theme={theme} />}>
            <Navigation theme={theme} />
        </WorkspaceScreens>
    );
}

/** The store didn't open: nothing on the phone was deleted, and Try again opens it again. */
function LaunchFailed() {
    return (
        <Screen testID="launch-failed-screen" centered>
            <Text accessibilityRole="header" variant="heading" className="text-center">
                Factory couldn’t open
            </Text>
            <Banner tone="error">Your data on this phone couldn’t be read. Nothing was deleted.</Banner>
            <FactoryButton label="Try again" icon="rotate-ccw" onPress={startLaunch} testID="launch-try-again" />
        </Screen>
    );
}
