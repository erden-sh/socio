import { createStaticNavigation } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import * as SplashScreen from 'expo-splash-screen';
import { useEffect } from 'react';
import { Platform } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { KeyboardProvider } from 'react-native-keyboard-controller';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { onPlatform, page, pageSheet, sheet } from '../navigation/presets';
import { ScreenBoundary } from '../navigation/screen-boundary';
import type { BrokerConnection } from '../net/factory/waiting';
import { I18nRoot } from '../screens/i18n-root';
import { applySystemColors } from '../theme/native-colors';
import { navigationTheme } from '../theme/navigation-theme';
import { useScheme } from '../theme/scheme';
import { SystemBars } from '../theme/system-bars';
import { hasLiquidGlass } from '../ui';

import { ChatScreen } from './chat-screen';
import { ConnectionProvider } from './connection';
import { FactoryHome } from './factory-home';
import { LiveSessionScreen } from './live-session-screen';
import { NewSessionSheet } from './new-session-sheet';
import { SessionInfoSheet } from './session-info-sheet';
import { FactoryGate } from './sign-in';
import { factoryWayOut, hasFactoryTabs } from './tabs';

import '../../global.css';

import { FactoryTabs } from './tabs-navigator';
import { ToolDetailsSheet } from './tool-details-sheet';

// The Factory app's root (variant.ts `factory`; a Socio-family app for agent sessions,
// memos/FACTORY-MOBILE-APP.md). It is compiled into the factory build alone: src/entry.ts
// is replaced by src/factory/entry.ts when APP_VARIANT is factory (metro.config.js), so Socio's
// bundles never contain this folder. It shares the theme and primitives with Socio. It does not open
// a Socio workspace or sign in yet; it will sign in with Socio accounts.

const fonts = Platform.OS === 'ios' ? 'ios' : 'android';
const THEMES = { light: navigationTheme('light', fonts), dark: navigationTheme('dark', fonts) };

const Stack = createNativeStackNavigator({
    // Every screen has an error boundary, with the Factory app's way out (no root gate: back, or none).
    screenLayout: (props) => <ScreenBoundary {...props} findWayOut={factoryWayOut} appName="Factory" />,
    screens: {
        // iOS: the native tabs (tabs.ts), each with its own bar. Android: the one-page home.
        Home: hasFactoryTabs(Platform.OS)
            ? { screen: FactoryTabs, options: { headerShown: false } }
            : {
                  screen: FactoryHome,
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
    },
});
const Navigation = createStaticNavigation(Stack);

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

export function FactoryApp() {
    const scheme = useScheme();
    // The splash stays until the first frame: the gate draws its own state at once.
    useEffect(() => {
        void SplashScreen.hideAsync();
    }, []);
    return (
        <GestureHandlerRootView style={{ flex: 1 }}>
            <KeyboardProvider>
                <SafeAreaProvider>
                    {/* Socio's words for the shared components (the action menu's Cancel, the error
                        boundary), which would show their keys without it. In English: the Factory app
                        doesn't load a language (loadAppLocale), and its own words are English too. */}
                    <I18nRoot>
                        {FIXTURE === null ? (
                            <FactoryGate>
                                <Navigation theme={THEMES[scheme]} />
                            </FactoryGate>
                        ) : (
                            <ConnectionProvider value={FIXTURE}>
                                <Navigation theme={THEMES[scheme]} />
                            </ConnectionProvider>
                        )}
                    </I18nRoot>
                    <SystemBars />
                </SafeAreaProvider>
            </KeyboardProvider>
        </GestureHandlerRootView>
    );
}
