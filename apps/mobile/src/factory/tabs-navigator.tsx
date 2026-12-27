import { createNativeBottomTabNavigator } from '@react-navigation/bottom-tabs/unstable';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import type { ComponentType } from 'react';
import { Platform } from 'react-native';

import { onPlatform, page, type Preset, sheet, tabRoot } from '../navigation/presets';
import { ScreenBoundary } from '../navigation/screen-boundary';
import { OpensAtTop } from '../navigation/screen-top-on-tab';
import type { NativeTabIcon } from '../navigation/tabs';
import { hasLiquidGlass } from '../ui';

import { ItemPage, ProjectPage, SectionPage } from './backlog-pages';
import { AccountPage, MachinePage } from './capacity-pages';
import { CapacityScreen } from './capacity-screen';
import { ChatScreen } from './chat-screen';
import { InboxScreen } from './inbox-screen';
import { AnswerSheet, ApprovalSheet } from './inbox-sheets';
import { GoalPage, GoalsProjectPage, TaskPage } from './projects-pages';
import { ProjectsScreen } from './projects-screen';
import { SessionAskSheet } from './session-ask-sheet';
import { SessionsScreen } from './sessions-screen';
import { FACTORY_TABS, factoryWayOut, type FactoryScreenId, type FactoryTab } from './tabs';

// The Factory app's native tab bar (iOS), built from the tab list in tabs.ts: the system draws it
// (iOS 26's glass), each tab is its own native stack so its root has a large title, and each has an
// error boundary. A chat stays on the app's root stack (app.tsx), over the bar. Each tab's shown page opens at its
// top when the tab is chosen again (`OpensAtTop`; owner, build 6023), never where it was left.

const SCREENS: Readonly<Record<FactoryScreenId, ComponentType>> = {
    inbox: InboxScreen,
    sessions: SessionsScreen,
    projects: ProjectsScreen,
    capacity: CapacityScreen,
};

const glass = () => hasLiquidGlass();

/** The pages and sheets a tab's stack opens over its root, by the tab's screen. */
interface TabRoute {
    // oxlint-disable-next-line typescript/no-explicit-any -- each route's own params; the static config checks names, not props
    readonly screen: ComponentType<any>;
    readonly options: () => Preset;
}

const MORE: Readonly<Partial<Record<FactoryScreenId, Readonly<Record<string, TabRoute>>>>> = {
    // Board I2–I4: the answer and approval sheets at the medium height, the session pushed in the tab.
    inbox: {
        InboxAnswer: { screen: AnswerSheet, options: () => onPlatform(sheet({ detent: 0.6 }), Platform.OS, glass()) },
        InboxApproval: {
            screen: ApprovalSheet,
            options: () => onPlatform(sheet({ detent: 0.6 }), Platform.OS, glass()),
        },
        InboxSessionAsk: {
            screen: SessionAskSheet,
            options: () => onPlatform(sheet({ detent: 0.6 }), Platform.OS, glass()),
        },
        InboxSession: {
            screen: ChatScreen,
            options: () => onPlatform(page({ title: 'Session' }), Platform.OS, glass()),
        },
    },
    // Board P2–P4: a project's, a goal's and a task's page, pushed in the tab.
    projects: {
        ProjectsProject: {
            screen: ProjectPage,
            options: () => onPlatform(page({ title: 'Project', header: 'large' }), Platform.OS, glass()),
        },
        ProjectsGoals: {
            screen: GoalsProjectPage,
            options: () => onPlatform(page({ title: 'Project', header: 'large' }), Platform.OS, glass()),
        },
        ProjectsSection: {
            screen: SectionPage,
            options: () => onPlatform(page({ title: 'Project' }), Platform.OS, glass()),
        },
        ProjectsItem: { screen: ItemPage, options: () => onPlatform(page({ title: 'Task' }), Platform.OS, glass()) },
        ProjectsGoal: { screen: GoalPage, options: () => onPlatform(page({ title: 'Goal' }), Platform.OS, glass()) },
        ProjectsTask: { screen: TaskPage, options: () => onPlatform(page({ title: 'Task' }), Platform.OS, glass()) },
    },
    // Board C2, C3: an account's and a machine's page, pushed in the tab (its bar stays).
    capacity: {
        CapacityAccount: {
            screen: AccountPage,
            options: () => onPlatform(page({ title: 'Account' }), Platform.OS, glass()),
        },
        CapacityMachine: {
            screen: MachinePage,
            options: () => onPlatform(page({ title: 'Machine' }), Platform.OS, glass()),
        },
    },
};

function tabStack(tab: FactoryTab) {
    return createNativeStackNavigator({
        screenOptions: ({ theme }) => ({ headerTintColor: theme.colors.text }),
        screenLayout: (props) => (
            <OpensAtTop value>
                <ScreenBoundary {...props} findWayOut={factoryWayOut} appName="Factory" />
            </OpensAtTop>
        ),
        screens: {
            [`${tab.name}Root`]: {
                screen: SCREENS[tab.screen],
                options: () => onPlatform(tabRoot(tab.title), Platform.OS, hasLiquidGlass()),
            },
            ...MORE[tab.screen],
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
