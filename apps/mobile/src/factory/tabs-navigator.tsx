import { createNativeBottomTabNavigator } from '@react-navigation/bottom-tabs/unstable';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import type { ComponentType } from 'react';
import { Platform } from 'react-native';

import { onPlatform, tabRoot } from '../navigation/presets';
import { ScreenBoundary } from '../navigation/screen-boundary';
import type { NativeTabIcon } from '../navigation/tabs';
import { hasLiquidGlass } from '../ui';

import { AccountsScreen } from './accounts-screen';
import { FACTORY_TABS, factoryWayOut, type FactoryScreenId, type FactoryTab } from './tabs';
import { WaitingScreen } from './waiting-screen';
import { WorkScreen } from './work-screen';

// The Factory app's native tab bar (iOS), built from the tab list in tabs.ts: the system draws it
// (iOS 26's glass), each tab is its own native stack so its root has a large title, and each has an
// error boundary. A chat stays on the app's root stack (app.tsx), over the bar.

const SCREENS: Readonly<Record<FactoryScreenId, ComponentType>> = {
    waiting: WaitingScreen,
    work: WorkScreen,
    accounts: AccountsScreen,
};

function tabStack(tab: FactoryTab) {
    return createNativeStackNavigator({
        screenOptions: ({ theme }) => ({ headerTintColor: theme.colors.text }),
        screenLayout: (props) => <ScreenBoundary {...props} findWayOut={factoryWayOut} appName="Factory" />,
        screens: {
            [`${tab.name}Root`]: {
                screen: SCREENS[tab.screen],
                options: () => onPlatform(tabRoot(tab.title), Platform.OS, hasLiquidGlass()),
            },
        },
    });
}

const icon = (tab: FactoryTab, focused: boolean): NativeTabIcon =>
    ({ type: 'sfSymbol', name: focused ? tab.sfSymbol.selected : tab.sfSymbol.normal }) as NativeTabIcon;

export const FactoryTabs = createNativeBottomTabNavigator({
    screenOptions: { headerShown: false, tabBarLabelVisibilityMode: 'labeled' },
    screenLayout: (props) => <ScreenBoundary {...props} findWayOut={factoryWayOut} appName="Factory" />,
    screens: Object.fromEntries(
        FACTORY_TABS.map((tab) => [
            tab.name,
            {
                screen: tabStack(tab),
                options: {
                    title: tab.title,
                    tabBarButtonTestID: tab.testID,
                    tabBarIcon: ({ focused }: { focused: boolean }) => icon(tab, focused),
                },
            },
        ]),
    ),
});
