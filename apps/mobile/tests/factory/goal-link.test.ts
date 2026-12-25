import { createRequire } from 'node:module';

import { createElement as h, type ReactNode } from 'react';
import { act, create } from 'react-test-renderer';
import { describe, expect, it } from 'vitest';

import { goalRoute } from '../../src/factory/goal-link';

// The goal chip's route (Sol r1 on #487), through React Navigation's own core and routers: the app's
// navigators (a root stack over tabs, each tab a stack) stood in for by minimal ones built on
// useNavigationBuilder, which handles nested navigation and params as the native ones do.

// @react-navigation/core, as @react-navigation/native resolves it (the app doesn't list it itself).
const fromNative = createRequire(createRequire(import.meta.url).resolve('@react-navigation/native'));
const core = (await import(fromNative.resolve('@react-navigation/core'))) as typeof import('@react-navigation/native');
const { BaseNavigationContainer, createNavigatorFactory, StackRouter, TabRouter, useNavigation, useNavigationBuilder } =
    core;

type Children = { children: ReactNode; initialRouteName?: string };
/**
 * A navigator on the router given: a stack draws its focused screen, tabs keep every visited tab drawn
 * (as native tabs keep them mounted), so a tab's stack keeps its state while another shows.
 */
function navigator(router: typeof StackRouter | typeof TabRouter, all = false) {
    function Navigator({ children, initialRouteName }: Children) {
        const { state, descriptors, NavigationContent } = useNavigationBuilder(router as typeof StackRouter, {
            children,
            initialRouteName,
        });
        const shown = all
            ? state.routes.filter((route, index) => index === state.index || route.state !== undefined)
            : [state.routes[state.index]!];
        return h(
            NavigationContent,
            null,
            ...shown.map((route) => h('view', { key: route.key }, descriptors[route.key]!.render())),
        );
    }
    return createNavigatorFactory(Navigator)();
}
const Root = navigator(StackRouter);
const Tabs = navigator(TabRouter, true);
const Inbox = navigator(StackRouter);
const Projects = navigator(StackRouter);

/** Each screen hands out its navigation, by name, to drive it from the test. */
type Nav = { readonly dispatch: (action: object) => void };
const handles = new Map<string, Nav>();
const screen = (name: string) =>
    function Screen() {
        handles.set(name, useNavigation() as Nav);
        return h('screen', { name });
    };
const InboxStack = () =>
    h(
        Inbox.Navigator,
        null,
        h(Inbox.Screen, { name: 'InboxRoot', component: screen('InboxRoot') }),
        h(Inbox.Screen, { name: 'InboxSession', component: screen('InboxSession') }),
    );
const ProjectsStack = () =>
    h(
        Projects.Navigator,
        null,
        h(Projects.Screen, { name: 'ProjectsRoot', component: screen('ProjectsRoot') }),
        h(Projects.Screen, { name: 'ProjectsProject', component: screen('ProjectsProject') }),
        h(Projects.Screen, { name: 'ProjectsGoal', component: screen('ProjectsGoal') }),
    );
const Home = () =>
    h(
        Tabs.Navigator,
        null,
        h(Tabs.Screen, { name: 'Inbox', component: InboxStack }),
        h(Tabs.Screen, { name: 'Projects', component: ProjectsStack }),
    );

type Shown = { name: string; params?: unknown; state?: Shown2 };
type Shown2 = { index: number; routes: Shown[] };
/** The navigation state, names, params and nested states only. */
const shape = (state: { index: number; routes: readonly Shown[] }): Shown2 => ({
    index: state.index,
    routes: state.routes.map((route) => ({
        name: route.name,
        ...(route.params === undefined ? {} : { params: route.params }),
        ...(route.state === undefined ? {} : { state: shape(route.state) }),
    })),
});

async function app() {
    const ref = core.createNavigationContainerRef();
    await act(async () => {
        create(
            h(BaseNavigationContainer, {
                ref,
                children: h(
                    Root.Navigator,
                    null,
                    h(Root.Screen, { name: 'Home', component: Home }),
                    h(Root.Screen, { name: 'Chat', component: screen('Chat') }),
                ),
            }),
        );
    });
    const go = async (name: string, action: object) => {
        await act(async () => {
            handles.get(name)!.dispatch(action);
        });
    };
    const root = () => shape(ref.getRootState() as never);
    /** The Projects tab's stack, by its routes' names. */
    const projects = () => {
        const home = root().routes.find((route) => route.name === 'Home')!.state!;
        return home.routes.find((route) => route.name === 'Projects')?.state;
    };
    return { go, root, projects };
}
const navigate = (name: string, params?: object) => ({ type: 'NAVIGATE' as const, payload: { name, params } });

describe('the goal chip (board S2)', () => {
    it('opens the goal over the projects list from a root chat, leaving the chat, never a second Home', async () => {
        const { go, root, projects } = await app();
        await go('InboxRoot', navigate('Chat', { task: 't-1' }));
        expect(root().routes.map((route) => route.name)).toEqual(['Home', 'Chat']);
        await go('Chat', goalRoute('p-web', 'g-1'));
        expect(root().routes.map((route) => route.name)).toEqual(['Home']);
        expect(root().routes[0]!.state!.routes[root().routes[0]!.state!.index]!.name).toBe('Projects');
        expect(projects()).toEqual({
            index: 1,
            routes: [{ name: 'ProjectsRoot' }, { name: 'ProjectsGoal', params: { project: 'p-web', goal: 'g-1' } }],
        });
    });

    it("puts the list under the goal when the Projects tab was left on another project's page", async () => {
        const { go, projects } = await app();
        await go(
            'InboxRoot',
            navigate('Projects', { screen: 'ProjectsProject', params: { project: 'p-old' }, initial: false }),
        );
        expect(projects()?.routes.map((route) => route.name)).toEqual(['ProjectsRoot', 'ProjectsProject']);
        // From a chat in the Inbox tab's own stack (the tabs stay; Home is already shown).
        await go('ProjectsProject', navigate('Inbox', { screen: 'InboxSession', params: { task: 't-1' } }));
        await go('InboxSession', goalRoute('p-web', 'g-1'));
        expect(projects()).toEqual({
            index: 1,
            routes: [{ name: 'ProjectsRoot' }, { name: 'ProjectsGoal', params: { project: 'p-web', goal: 'g-1' } }],
        });
    });

    it('opens it again after Back, each tap a fresh pair', async () => {
        const { go, root, projects } = await app();
        await go('InboxRoot', navigate('Chat', { task: 't-1' }));
        await go('Chat', goalRoute('p-web', 'g-1'));
        await go('ProjectsGoal', { type: 'GO_BACK' });
        expect(projects()?.routes.map((route) => route.name)).toEqual(['ProjectsRoot']);
        await go('ProjectsRoot', navigate('Chat', { task: 't-2' }));
        await go('Chat', goalRoute('p-gates', 'g-3'));
        expect(root().routes.map((route) => route.name)).toEqual(['Home']);
        expect(projects()?.routes.at(-1)).toEqual({
            name: 'ProjectsGoal',
            params: { project: 'p-gates', goal: 'g-3' },
        });
        expect(projects()?.routes).toHaveLength(2);
    });
});
