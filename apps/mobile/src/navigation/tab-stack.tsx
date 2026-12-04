import { createNativeStackNavigator } from '@react-navigation/native-stack';
import type { ComponentType, ReactNode } from 'react';
import { Platform } from 'react-native';
import { SafeAreaInsetsContext, SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';

import type { Words } from '../i18n/words';
import { sayNow } from '../platform/locale';
import { BUILD_VARIANT } from '../platform/variant';
import { hasLiquidGlass } from '../ui/glass';

import { onPlatform, tabRoot } from './presets';
import { hidesTabBar, staticTabScreens } from './routes';
import { ScreenBoundary } from './screen-boundary';
import { tabScreenInsets, withTabBar } from './tab-bar-inset';
import { TAB_ROUTE_COMPONENTS } from './tab-screens';
import { tabRootName, tabRootPath, type TabName } from './tabs';

// A tab's own native stack (CB-420 for its root's bar), as each tab of
// Music, Mail, Settings and the App Store has one: the tab's root under
// `<tab>Root` (so a tab's name means the tab alone, and a navigate to it goes
// up to the tab navigator), then every page of the route table with a `tab`
// (routes.ts, components in tab-screens.tsx), pushed here with the tab bar
// still under it. Each tab remembers where the person was; tapping the tab
// again pops it to its root (the native tabs' repeated press, which
// native-stack's `tabPress` listener follows on Android). A page's link path
// opens it in its own tab only (`staticTabScreens`). On iOS the stack is a
// UINavigationController inside the UITabBarController, so iOS 26's bar
// transitions run between its pages; on Android each tab keeps its own back
// stack, and Back pops it before it leaves the tab (Material's bottom
// navigation). Sheets, compose page sheets and the page editor stay on the
// root stack, over the tab bar.
//
// A page pushed in a tab lies under the tab bar, which floats over its bottom
// (iOS 26's glass, and Android's bottom navigation, edge to edge). Its bottom
// safe area counts the bar (`TabPageInsets`), so a bottom edge (the chat's
// composer, a page's own bottom bar), a padded page and a toast clear it: on
// iOS a safe area provider of the page's own, measured by UIKit, which counts
// the tab bar; on Android Material's navigation bar height on top of the
// window's. On Android the tab's root counts it too (tab-bar-inset.ts): its
// last rows and its toasts sat under the bar at 420 dpi. On iOS the root keeps
// the window's (UIKit insets its scroll view by the glass bar), and so do the
// pages that hide the tab bar (a chat, a room, New chat: CB-491) on both, whose
// composer sits on the home indicator and the keyboard with no tab bar's room
// left over.

/** A tab screen's safe area: the window's, with the tab bar in its bottom (`tabScreenInsets`). */
function TabPageInsets(props: { readonly children: ReactNode }) {
    const insets = useSafeAreaInsets();
    if (Platform.OS === 'ios') {
        return <SafeAreaProvider>{props.children}</SafeAreaProvider>;
    }
    return (
        <SafeAreaInsetsContext.Provider value={{ ...insets, bottom: withTabBar(insets.bottom) }}>
            {props.children}
        </SafeAreaInsetsContext.Provider>
    );
}

/**
 * The tab's own stack, its root titled with the tab's label: a large title unless `large: false`. The
 * label is said as the stack renders, which new words make it do (tabs.ts `TAB_WORDS_PARAM`).
 */
export function tabStack(tab: TabName, label: Words, Root: ComponentType, bar: { readonly large?: boolean } = {}) {
    const rootOptions = () => tabRoot(sayNow(label), bar);
    return createNativeStackNavigator({
        initialRouteName: tabRootName(tab),
        screenOptions: ({ theme }) => ({ headerTintColor: theme.colors.text }),
        screenLayout: (props) =>
            tabScreenInsets(Platform.OS, {
                root: props.route.name === tabRootName(tab),
                hidesTabBar: hidesTabBar(props.route.name),
            }) === 'window' ? (
                <ScreenBoundary {...props} />
            ) : (
                <TabPageInsets>
                    <ScreenBoundary {...props} />
                </TabPageInsets>
            ),
        screens: {
            [tabRootName(tab)]: {
                screen: Root,
                // Its own path, if any (the Spaces list's, CB-459); a link opens the tab on it.
                linking: tabRootPath(tab),
                options: () => onPlatform(rootOptions(), Platform.OS, hasLiquidGlass()),
            },
            ...staticTabScreens(tab, TAB_ROUTE_COMPONENTS, BUILD_VARIANT, Platform.OS, hasLiquidGlass()),
        },
    });
}
