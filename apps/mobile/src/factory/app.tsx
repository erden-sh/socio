import { createStaticNavigation } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import * as SplashScreen from 'expo-splash-screen';
import { useEffect } from 'react';
import { Platform } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { KeyboardProvider } from 'react-native-keyboard-controller';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { onPlatform, page } from '../navigation/presets';
import { ScreenBoundary } from '../navigation/screen-boundary';
import { applySystemColors } from '../theme/native-colors';
import { navigationTheme } from '../theme/navigation-theme';
import { useScheme } from '../theme/scheme';
import { SystemBars } from '../theme/system-bars';
import { hasLiquidGlass } from '../ui';

import { ChatScreen } from './chat-screen';
import { FactoryHome } from './factory-home';
import { FactoryGate } from './sign-in';
import { factoryWayOut, hasFactoryTabs } from './tabs';
import { FactoryTabs } from './tabs-navigator';

import '../../global.css';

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
        Chat: {
            screen: ChatScreen,
            options: onPlatform(page({ title: 'Chat' }), Platform.OS, hasLiquidGlass()),
        },
    },
});
const Navigation = createStaticNavigation(Stack);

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
                    <FactoryGate>
                        <Navigation theme={THEMES[scheme]} />
                    </FactoryGate>
                    <SystemBars />
                </SafeAreaProvider>
            </KeyboardProvider>
        </GestureHandlerRootView>
    );
}
