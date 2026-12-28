import { createElement as h, Fragment, type ReactNode, useRef } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { navigationCore } from '../helpers/navigation-core';

// A Factory tab chosen again opens its shown page at its top (owner, build 6023; screen-top-on-tab.ts), and nothing
// else moves a page: a push and Back inside a tab, nor a screen of the root stack covering the tabs and leaving (a
// chat, a sheet; Sol r1 on #526), whose focus and blur reach the tab too. These run React Navigation's real routers,
// focus events and `useNavigationBuilder` under Node: a root stack holding the tabs and a Chat, each tab a stack.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// The hook takes the contexts from @react-navigation/native, which loads React Native: hand it core's own.
vi.mock('@react-navigation/native', async () => {
    const { navigationCore: core } = await import('../helpers/navigation-core');
    const contexts = core as unknown as { NavigationContext: unknown; NavigationRouteContext: unknown };
    return { NavigationContext: contexts.NavigationContext, NavigationRouteContext: contexts.NavigationRouteContext };
});

const { useTopOnTab } = await import('../../src/navigation/screen-top-on-tab');

const { BaseNavigationContainer, createNavigatorFactory, useNavigationBuilder, StackRouter, TabRouter } =
    navigationCore;

type AnyAction = { readonly type: string; readonly payload?: object };
type Navigation = { dispatch(action: AnyAction): void; navigate(name: string): void; goBack(): void };
type Route = { key: string; name: string };
type BuilderResult = {
    state: { key: string; index: number; routes: Route[] };
    descriptors: Record<string, { render(): ReactNode }>;
    NavigationContent: (props: { children: ReactNode }) => ReactNode;
};
const build = useNavigationBuilder as unknown as (router: unknown, options: object) => BuilderResult;

/** A stack that keeps every route mounted, as the native stack does. */
function Stack(props: { children: ReactNode; initialRouteName?: string }) {
    const { state, descriptors, NavigationContent } = build(StackRouter, props);
    return h(
        NavigationContent,
        null,
        state.routes.map((route) => h(Fragment, { key: route.key }, descriptors[route.key]!.render())),
    );
}

/** Tabs that keep every tab they have shown mounted, as the native tabs do. */
function Tabs(props: { children: ReactNode; initialRouteName?: string }) {
    const { state, descriptors, NavigationContent } = build(TabRouter, props);
    const shown = useRef(new Set<string>());
    shown.current.add(state.routes[state.index]!.key);
    return h(
        NavigationContent,
        null,
        state.routes
            .filter((route) => shown.current.has(route.key))
            .map((route) => h(Fragment, { key: route.key }, descriptors[route.key]!.render())),
    );
}

type Factory = {
    Navigator: (props: Record<string, unknown>) => ReactNode;
    Screen: (props: Record<string, unknown>) => ReactNode;
};
const stack = createNavigatorFactory(Stack as never)() as unknown as Factory;
const tabs = createNavigatorFactory(Tabs as never)() as unknown as Factory;

/** How many times each page went back to its top, by its route's name. */
const tops = new Map<string, number>();
const pages = new Map<string, Navigation>();

/** A page whose Screen opens at its top (`Screen` under `OpensAtTop` calls the hook the same way). */
function Page(props: { navigation: Navigation; route: Route }) {
    pages.set(props.route.name, props.navigation);
    const name = props.route.name;
    useTopOnTab(true, () => tops.set(name, (tops.get(name) ?? 0) + 1));
    return null;
}

const tabStack = (tab: string) => () =>
    h(
        stack.Navigator,
        { initialRouteName: `${tab}Root` },
        h(stack.Screen, { name: `${tab}Root`, component: Page }),
        h(stack.Screen, { name: `${tab}Page`, component: Page }),
    );
const sessionsStack = tabStack('Sessions');
const capacityStack = tabStack('Capacity');
const tabsScreen = () =>
    h(
        tabs.Navigator,
        { initialRouteName: 'Sessions' },
        h(tabs.Screen, { name: 'Sessions', component: sessionsStack }),
        h(tabs.Screen, { name: 'Capacity', component: capacityStack }),
    );
const chat = () => null;

let renderer: ReactTestRenderer | null = null;

afterEach(() => {
    act(() => renderer?.unmount());
    renderer = null;
    tops.clear();
    pages.clear();
});

function mount() {
    act(() => {
        renderer = create(
            h(
                BaseNavigationContainer as never,
                null,
                h(
                    stack.Navigator,
                    { initialRouteName: 'Tabs' },
                    h(stack.Screen, { name: 'Tabs', component: tabsScreen }),
                    h(stack.Screen, { name: 'Chat', component: chat }),
                ),
            ),
        );
    });
    return (name: string, go: (navigation: Navigation) => void) => act(() => go(pages.get(name)!));
}

describe('a Factory tab chosen again', () => {
    it('opens its shown page at its top, as it is left and as it is chosen again', () => {
        const go = mount();
        go('SessionsRoot', (navigation) => navigation.navigate('Capacity'));
        // Sessions' list went to its top as its tab was left; Capacity is new, so nothing to move.
        expect(tops.get('SessionsRoot')).toBe(1);
        go('CapacityRoot', (navigation) => navigation.navigate('Sessions'));
        expect(tops.get('SessionsRoot')).toBe(2);
        expect(tops.get('CapacityRoot')).toBe(1);
    });

    it('moves only the page its stack shows: the list under a pushed page keeps its place for Back', () => {
        const go = mount();
        go('SessionsRoot', (navigation) => navigation.navigate('SessionsPage'));
        expect(tops.size).toBe(0);
        go('SessionsPage', (navigation) => navigation.navigate('Capacity'));
        go('CapacityRoot', (navigation) => navigation.navigate('Sessions'));
        expect(tops.get('SessionsPage')).toBe(2);
        expect(tops.get('SessionsRoot')).toBeUndefined();
        go('SessionsPage', (navigation) => navigation.goBack());
        expect(tops.get('SessionsRoot')).toBeUndefined();
    });

    it('moves nothing when a screen of the root stack covers the tabs and leaves (a chat, a sheet)', () => {
        const go = mount();
        go('SessionsRoot', (navigation) => navigation.navigate('Chat'));
        go('SessionsRoot', (navigation) => navigation.goBack());
        expect(tops.size).toBe(0);
        go('SessionsRoot', (navigation) => navigation.navigate('SessionsPage'));
        go('SessionsPage', (navigation) => navigation.navigate('Chat'));
        go('SessionsPage', (navigation) => navigation.goBack());
        expect(tops.size).toBe(0);
    });
});
