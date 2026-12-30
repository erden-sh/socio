import { createElement as h, Fragment, type ReactNode, useEffect, useRef } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, describe, expect, it } from 'vitest';

import { I18nextProvider } from '@socio/i18n/react';

import { createAppI18n } from '../../src/i18n/instance';
import { TabWords } from '../../src/navigation/tab-words';
import {
    ATTENTION_PARAM,
    chatAction,
    datasetAction,
    datasetNewRowAction,
    datasetViewAction,
    restoreChatAction,
    restoreAction,
    restoreDashboardAction,
    restoreErdenProjectAction,
    restoreSpaceAction,
    tabParamsAction,
} from '../../src/navigation/tabs';
import { navigationCore } from '../helpers/navigation-core';

// A tab's route keeps the params of the navigate that opened a page in it from outside its stack:
// Home's restore of a kept Space or chat (`inTabAction`: `screen`, `params`, `initial`), and a
// link. React Navigation reads those nested params again, as a new navigate inside the tab's
// stack, each time the route's params become a new object that it hasn't consumed yet (it
// remembers consumed params by identity). The shell's own writes to a tab's params (the
// words, `TabWords`; the badges, `useTabBadge`) made such a new object: after a cold start onto
// a kept Space, a language change pushed that Space again over whatever the Spaces tab showed (a
// dataset's New row with text typed in it, socio-152). These run the real routers and
// `useNavigationBuilder` under Node, with the tabs' layout rendering `TabWords` as shell-tabs.tsx does.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const {
    BaseNavigationContainer,
    createNavigatorFactory,
    getActionFromState,
    getStateFromPath,
    useNavigationBuilder,
    StackRouter,
    TabRouter,
} = navigationCore;

type AnyAction = {
    readonly type: string;
    readonly payload?: object;
    readonly source?: string;
    readonly target?: string;
};
type Navigation = { dispatch(action: AnyAction): void; isFocused(): boolean };
type Route = { key: string; name: string; params?: object; state?: object };
type BuilderResult = {
    state: { key: string; index: number; routes: Route[] };
    descriptors: Record<string, { render(): ReactNode }>;
    navigation: { dispatch(action: AnyAction): void };
    NavigationContent: (props: { children: ReactNode }) => ReactNode;
};
const build = useNavigationBuilder as unknown as (router: unknown, options: object) => BuilderResult;

/** A stack that renders its routes, top last, as the native stack keeps them mounted. */
function Stack(props: { children: ReactNode; initialRouteName?: string }) {
    const { state, descriptors, NavigationContent } = build(StackRouter, props);
    return h(
        NavigationContent,
        null,
        state.routes.map((route) => h(Fragment, { key: route.key }, descriptors[route.key]!.render())),
    );
}

/** Tabs that keep every tab they have shown mounted, with the shell's TabWords in their layout. */
function Tabs(props: { children: ReactNode; initialRouteName?: string; onBadge?: (dispatch: Badge) => void }) {
    const { state, descriptors, navigation, NavigationContent } = build(TabRouter, props);
    const shown = useRef(new Set<string>());
    shown.current.add(state.routes[state.index]!.key);
    const { onBadge } = props;
    useEffect(() => {
        onBadge?.((name, count) => {
            const route = state.routes.find((item) => item.name === name)!;
            // As useTabBadge (screens/attention.tsx) dispatches it.
            navigation.dispatch(tabParamsAction(state.key, route, { [ATTENTION_PARAM]: count }));
        });
    });
    return h(
        NavigationContent,
        null,
        state.routes
            .filter((route) => shown.current.has(route.key))
            .map((route) => h(Fragment, { key: route.key }, descriptors[route.key]!.render())),
        h(TabWords, { navigator: state.key, routes: state.routes, dispatch: navigation.dispatch }),
    );
}

type Badge = (tab: string, count: number) => void;

const stack = createNavigatorFactory(Stack as never)() as unknown as {
    Navigator: (props: Record<string, unknown>) => ReactNode;
    Screen: (props: Record<string, unknown>) => ReactNode;
};
const tabs = createNavigatorFactory(Tabs as never)() as unknown as {
    Navigator: (props: Record<string, unknown>) => ReactNode;
    Screen: (props: Record<string, unknown>) => ReactNode;
};

let home: Navigation | null = null;
const pages = new Map<string, Navigation>();

/** Home, which opens the kept screen as it mounts (screens/home.tsx). */
function Home(props: { navigation: Navigation; kept: (focused: boolean) => AnyAction | null }) {
    home = props.navigation;
    const { navigation, kept } = props;
    useEffect(() => {
        const action = kept(navigation.isFocused());
        if (action) {
            navigation.dispatch(action);
        }
    }, [navigation, kept]);
    return null;
}

/** A page that hands out its navigation, by its route's name. */
const Page = (props: { navigation: Navigation; route: Route }) => {
    pages.set(props.route.name, props.navigation);
    return null;
};

const PAGE_NAMES = [
    'Space',
    'Dataset',
    'DatasetView',
    'DatasetNewRow',
    'Chat',
    'Dashboards',
    'Dashboard',
    'Erden',
    'ErdenProject',
];

/** A tab's stack: its root, then the pages the shell's tab stacks hold (tab-stack.tsx). */
const tabStack = (tab: string, kept: (focused: boolean) => AnyAction | null) => () =>
    h(
        stack.Navigator,
        { initialRouteName: `${tab}Root` },
        h(stack.Screen, {
            name: `${tab}Root`,
            component: tab === 'Home' ? (props: { navigation: Navigation }) => h(Home, { ...props, kept }) : Page,
        }),
        ...PAGE_NAMES.map((name) => h(stack.Screen, { key: name, name, component: Page })),
    );

let renderer: ReactTestRenderer | null = null;
type Container = {
    getRootState(): { key: string; routes: Route[]; index: number };
    dispatch(action: AnyAction): void;
};

afterEach(() => {
    act(() => renderer?.unmount());
    renderer = null;
    home = null;
    pages.clear();
});

/** The app, cold started with Home opening `kept`, in `locale`. */
function mount(locale: string, kept: (focused: boolean) => AnyAction | null) {
    const app = createAppI18n(locale);
    const ref: { current: Container | null } = { current: null };
    let badge: Badge = () => {};
    const screens = ['Home', 'Chats', 'Spaces', 'More'].map((tab) =>
        h(tabs.Screen, { key: tab, name: tab, component: tabStack(tab, kept) }),
    );
    act(() => {
        renderer = create(
            h(
                I18nextProvider,
                { i18n: app.i18n },
                h(
                    BaseNavigationContainer as never,
                    { ref },
                    // The root stack's Tabs route, as root-stack.tsx has it, so a link's NAVIGATE Tabs lands as the app's does.
                    h(
                        stack.Navigator,
                        { initialRouteName: 'Tabs' },
                        h(stack.Screen, {
                            name: 'Tabs',
                            component: () =>
                                h(
                                    tabs.Navigator,
                                    { initialRouteName: 'Home', onBadge: (set: Badge) => (badge = set) },
                                    ...screens,
                                ),
                        }),
                    ),
                ),
            ),
        );
    });
    /** The pages of tab `tab`'s stack, its root first. */
    const stackOf = (tab: string) => {
        const root = ref.current!.getRootState().routes.find((item) => item.name === 'Tabs')!.state as {
            routes: Route[];
        };
        const route = root.routes.find((item) => item.name === tab)!;
        return ((route.state as { routes: Route[] } | undefined)?.routes ?? []).map((item) => ({
            name: item.name,
            params: item.params,
        }));
    };
    const dispatch = (name: string, action: AnyAction) => act(() => pages.get(name)!.dispatch(action));
    /** A link from outside the app, as links.ts dispatches it: React Navigation's action for the path, at the root. */
    const link = (path: string) => {
        const state = getStateFromPath(path, LINKING as never)!;
        const action = getActionFromState(state, LINKING as never) as AnyAction;
        act(() => ref.current!.dispatch({ ...action, target: ref.current!.getRootState().key }));
    };
    return { app, stackOf, dispatch, link, badge: (tab: string, count: number) => act(() => badge(tab, count)) };
}

/** The links' config for these routes, as the app's (tabLinking: each tab's root first, then the page's path). */
const LINKING = {
    screens: {
        Tabs: {
            screens: {
                Spaces: { initialRouteName: 'SpacesRoot', screens: { Space: 'spaces/:spaceId' } },
                Chats: { initialRouteName: 'ChatsRoot', screens: { Chat: 'chats/:id' } },
            },
        },
    },
};

const SPACE = 'space-a';
const DATASET = { datasetId: 'ds-1', table: 'bookings', viewId: 'largest' };

/** A cold start onto kept Space A, then its dataset, a view and New row, as the Maestro flow does. */
function ontoNewRow(locale: string) {
    const app = mount(locale, (focused) => restoreSpaceAction(SPACE, focused));
    expect(app.stackOf('Spaces').map((page) => page.name)).toEqual(['SpacesRoot', 'Space']);
    app.dispatch('Space', datasetAction(DATASET.datasetId, SPACE));
    app.dispatch('Dataset', datasetViewAction({ ...DATASET, spaceId: SPACE }));
    app.dispatch('DatasetView', datasetNewRowAction(DATASET));
    expect(app.stackOf('Spaces').map((page) => page.name)).toEqual([
        'SpacesRoot',
        'Space',
        'Dataset',
        'DatasetView',
        'DatasetNewRow',
    ]);
    return app;
}

describe('a tab’s stack after its route’s params change (socio-152)', () => {
    it('keeps the pages over a restored Space through a language change', () => {
        const app = ontoNewRow('en-US');
        act(() => app.app.setLanguage('en-XA'));
        expect(app.stackOf('Spaces').map((page) => page.name)).toEqual([
            'SpacesRoot',
            'Space',
            'Dataset',
            'DatasetView',
            'DatasetNewRow',
        ]);
    });

    it('keeps them through a change of the Spaces badge', () => {
        const app = ontoNewRow('en-US');
        app.badge('Spaces', 2);
        expect(app.stackOf('Spaces').map((page) => page.name)).toEqual([
            'SpacesRoot',
            'Space',
            'Dataset',
            'DatasetView',
            'DatasetNewRow',
        ]);
    });

    it('keeps the chat open in Chats, not the restored one, through a change of the Chats badge', () => {
        const app = mount('en-US', (focused) => restoreChatAction('chat-kept', focused));
        expect(app.stackOf('Chats')).toEqual([
            { name: 'ChatsRoot', params: undefined },
            { name: 'Chat', params: { id: 'chat-kept' } },
        ]);
        // Another chat, opened from the kept one's link (a NAVIGATE to the Chat on top: new params).
        app.dispatch('Chat', chatAction('chat-other'));
        app.badge('Chats', 3);
        expect(app.stackOf('Chats').at(-1)).toEqual({ name: 'Chat', params: { id: 'chat-other' } });
    });

    it('keeps the pages over a Space a link opened through a language change and a badge change', () => {
        const app = mount('en-US', () => null);
        app.link('/spaces/space-a');
        expect(app.stackOf('Spaces').map((page) => page.name)).toEqual(['SpacesRoot', 'Space']);
        app.dispatch('Space', datasetAction(DATASET.datasetId, SPACE));
        app.dispatch('Dataset', datasetViewAction({ ...DATASET, spaceId: SPACE }));
        app.dispatch('DatasetView', datasetNewRowAction(DATASET));
        act(() => app.app.setLanguage('en-XA'));
        app.badge('Spaces', 1);
        expect(app.stackOf('Spaces').map((page) => page.name)).toEqual([
            'SpacesRoot',
            'Space',
            'Dataset',
            'DatasetView',
            'DatasetNewRow',
        ]);
    });

    it('opens a restored dashboard over its list, and keeps the list once Back leads there', () => {
        const app = mount('en-US', (focused) => restoreDashboardAction('db1', focused));
        expect(app.stackOf('More')).toEqual([
            { name: 'MoreRoot', params: undefined },
            { name: 'Dashboards', params: undefined },
            { name: 'Dashboard', params: { id: 'db1' } },
        ]);
        app.dispatch('Dashboard', { type: 'GO_BACK' });
        act(() => app.app.setLanguage('en-XA'));
        expect(app.stackOf('More').map((page) => page.name)).toEqual(['MoreRoot', 'Dashboards']);
    });

    it('opens a restored list in the tab it was left in, over its root, so Back leads there', () => {
        const app = mount('en-US', (focused) => restoreAction('Dashboards', 'More', focused));
        expect(app.stackOf('More').map((page) => page.name)).toEqual(['MoreRoot', 'Dashboards']);
        expect(app.stackOf('Home').map((page) => page.name)).toEqual(['HomeRoot']);
        app.dispatch('Dashboards', { type: 'GO_BACK' });
        expect(app.stackOf('More').map((page) => page.name)).toEqual(['MoreRoot']);
    });

    it('opens a restored Erden project over its list', () => {
        const app = mount('en-US', (focused) => restoreErdenProjectAction('p1', focused));
        expect(app.stackOf('More')).toEqual([
            { name: 'MoreRoot', params: undefined },
            { name: 'Erden', params: undefined },
            { name: 'ErdenProject', params: { id: 'p1' } },
        ]);
    });

    it('still opens a restored Space when the words change before the Spaces tab has mounted', () => {
        // The words go on every tab once at mount, Spaces' included, before its stack exists.
        const app = mount('en-US', (focused) => restoreSpaceAction(SPACE, focused));
        expect(app.stackOf('Spaces').map((page) => page.name)).toEqual(['SpacesRoot', 'Space']);
        expect(home).not.toBeNull();
    });
});
