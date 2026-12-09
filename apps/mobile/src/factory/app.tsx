import { createNavigationContainerRef, createStaticNavigation, StackActions } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import * as SplashScreen from 'expo-splash-screen';
import { useEffect, useSyncExternalStore } from 'react';
import { Alert, Platform } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { KeyboardProvider } from 'react-native-keyboard-controller';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { setCommitGuard } from '../data';
import { ActiveWorkspace } from '../live/active-scope';
import { onPlatform, page } from '../navigation/presets';
import { useRootGate } from '../navigation/root-gate';
import { setScannedLinkOpener } from '../navigation/scanned-link';
import { activeScope } from '../platform/active-scope';
import { launchStatus, startLaunch } from '../platform/device-store';
import { setWorkspaceScreenOpener, workspaceLinks } from '../platform/workspace-link';
import { I18nRoot } from '../screens/i18n-root';
import { WorkspaceFailed } from '../screens/workspace-failed';
import { applySystemColors } from '../theme/native-colors';
import { navigationTheme } from '../theme/navigation-theme';
import { useScheme } from '../theme/scheme';
import { SystemBars } from '../theme/system-bars';
import { Banner, Button, hasLiquidGlass, Screen, Text } from '../ui';

import { ChatScreen } from './chat-screen';
import { FactoryHome } from './factory-home';
import { FactoryLocked, FactoryOnboarding } from './onboarding';
import { pluginGuard, pluginState } from './plugin-gate';
import { PluginOverlay } from './plugin-screens';
import { scannedLinkOpener } from './scanned-link';
import { FactoryGate } from './sign-in';

import '../../global.css';

// The Factory app's root (variant.ts `factory`; a Socio-family app for agent sessions,
// memos/FACTORY-MOBILE-APP.md). It is compiled into the factory build alone: src/entry.ts
// is replaced by src/factory/entry.ts when APP_VARIANT is factory (metro.config.js), so Socio's
// bundles never contain this folder. It shares the theme, the primitives and the workspace store with Socio.
//
// A person signs in to a Socio workspace first (onboarding.tsx: Socio's own add-workspace screens), and the
// sign-in commits only when the workspace has the Factory plugin (plugin-gate.ts: a commit guard on Socio's
// sign-in; the plugin-check and no-plugin screens draw over everything, plugin-screens.tsx). Once a workspace is
// on the phone the Factory's screens show, still reaching the broker through Cloudflare Access and its pairing
// (sign-in.tsx): that path is temporary, until the plugin carries the factory's data.

const fonts = Platform.OS === 'ios' ? 'ios' : 'android';
const THEMES = { light: navigationTheme('light', fonts), dark: navigationTheme('dark', fonts) };

const Stack = createNativeStackNavigator({
    screens: {
        Home: {
            screen: FactoryHome,
            options: onPlatform(page({ title: 'Factory', header: 'large' }), Platform.OS, hasLiquidGlass()),
        },
        Chat: {
            screen: ChatScreen,
            options: onPlatform(page({ title: 'Chat' }), Platform.OS, hasLiquidGlass()),
        },
    },
});
const Navigation = createStaticNavigation(Stack);
const OnboardingNavigation = createStaticNavigation(FactoryOnboarding);
const LockedNavigation = createStaticNavigation(FactoryLocked);

applySystemColors();
SplashScreen.preventAutoHideAsync().catch(() => {});
startLaunch();
// A sign-in is committed only when the workspace has the Factory plugin.
setCommitGuard(pluginGuard());

/** The onboarding stack's container, so a scanned workspace link can bring Add a workspace back to the top. */
const onboardingRef = createNavigationContainerRef();
const openAddWorkspace = () => {
    if (onboardingRef.isReady()) {
        onboardingRef.dispatch(StackActions.popTo('AddWorkspace'));
    }
};
// A workspace link the QR scanner reads: held for the first screen, which probes its host.
setWorkspaceScreenOpener(openAddWorkspace);
setScannedLinkOpener(
    scannedLinkOpener({
        receive: (url) => workspaceLinks.receive(url),
        notice: (title, message) => Alert.alert(title, message),
    }),
);

export function FactoryApp() {
    const scheme = useScheme();
    const launch = useSyncExternalStore(launchStatus.subscribe, launchStatus.get);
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
        <I18nRoot>
            <GestureHandlerRootView style={{ flex: 1 }}>
                <KeyboardProvider>
                    <SafeAreaProvider>
                        {launch.kind !== 'open' ? (
                            <LaunchFailed />
                        ) : (
                            <ActiveWorkspace
                                source={activeScope}
                                failed={(workspaceId) => <WorkspaceFailed workspaceId={workspaceId} />}
                            >
                                <Gate theme={THEMES[scheme]} />
                            </ActiveWorkspace>
                        )}
                        {/* The plugin check, while it asks and when it said no: over everything. */}
                        <PluginOverlay />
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
    // Switch workspace on the no-plugin screen starts the sign-in screens over: a new key is a new stack.
    const { resets } = useSyncExternalStore(pluginState.subscribe, pluginState.get);
    if (gate === 'add-workspace') {
        return <OnboardingNavigation key={resets} ref={onboardingRef} theme={theme} />;
    }
    if (gate === 'locked') {
        return <LockedNavigation theme={theme} />;
    }
    return (
        <FactoryGate>
            <Navigation theme={theme} />
        </FactoryGate>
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
            <Button label="Try again" icon="rotate-ccw" onPress={startLaunch} testID="launch-try-again" />
        </Screen>
    );
}
