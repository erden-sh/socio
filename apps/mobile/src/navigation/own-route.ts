import { useNavigation, useRoute } from '@react-navigation/native';

// Navigation on behalf of the page a request started from (socio-155). An
// answer can land after the person moved on: the page gone (its tab popped to
// the root), or another page opened over it (a link, a notification, a chat
// from the list). A blind `goBack` then closes that newer page, and a push
// opens over whatever shows now. So a push waits for nothing and goes only
// while the page is still the one shown; a close takes out exactly that page
// by its route's key (the stack router's POP and REPLACE with `source` and
// `target`), leaving what opened over it; and once the page is gone, neither
// does anything.

type Action = { readonly type: string; readonly payload?: object; readonly source?: string; readonly target?: string };

/** The navigation of a screen, as `useNavigation` hands it to the page's own components. */
export interface PageNavigation {
    getState(): { readonly key: string; readonly index: number; readonly routes: readonly { readonly key: string }[] };
    dispatch(action: Action): void;
    isFocused(): boolean;
    canGoBack(): boolean;
    goBack(): void;
}

/** A page's own route, to navigate for it later. */
export interface OwnRoute {
    /** Dispatches `action` (a push over the page) only while the page is the one shown; whether it did. */
    pushIfShown(action: Action): boolean;
    /**
     * Takes exactly the page out of its stack, whatever opened over it since; whether it did. At its
     * stack's root it is replaced by `atRoot` if given, else goes back as the shown page would. Once
     * the page is gone, nothing.
     */
    close(atRoot?: { readonly name: string; readonly params?: object }): boolean;
}

/** `OwnRoute` for the page with route key `routeKey`, through its screen's `navigation`. */
export function ownRoute(navigation: PageNavigation, routeKey: string): OwnRoute {
    return {
        pushIfShown(action) {
            if (!navigation.isFocused()) {
                return false;
            }
            navigation.dispatch(action);
            return true;
        },
        close(atRoot) {
            const stack = navigation.getState();
            const index = stack.routes.findIndex((route) => route.key === routeKey);
            if (index === -1) {
                return false;
            }
            if (index > 0) {
                navigation.dispatch({ type: 'POP', payload: { count: 1 }, source: routeKey, target: stack.key });
                return true;
            }
            if (atRoot !== undefined) {
                navigation.dispatch({ type: 'REPLACE', payload: atRoot, source: routeKey, target: stack.key });
                return true;
            }
            // The stack's root: back leaves its navigator, which only the shown page may ask.
            if (navigation.isFocused() && navigation.canGoBack()) {
                navigation.goBack();
                return true;
            }
            return false;
        },
    };
}

/** The surrounding screen's `OwnRoute`. */
export function useOwnRoute(): OwnRoute {
    const navigation = useNavigation() as unknown as PageNavigation;
    const { key } = useRoute();
    return ownRoute(navigation, key);
}
