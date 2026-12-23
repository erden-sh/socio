import { useEffect } from 'react';

import { useSay } from '../i18n/use-t';
import type { Words } from '../i18n/words';

import { TAB_NAMES, TAB_WORDS_PARAM, type TabName, tabParamsAction, type TabRoute, TABS } from './tabs';

/** The tabs' labels as they are said now, one per line: what a tab's options show. */
export const tabWords = (say: (line: Words) => string): string =>
    TAB_NAMES.map((name) => say(TABS[name].label)).join('\n');

/**
 * A tab's label in its options, said now: `title`, and `tabBarLabel`, which the native tabs show in
 * place of a system item's own label (Search's on iOS, `tabBarSystemItem: 'search'`, ignores `title`),
 * so every tab follows the app's language rather than the phone's.
 */
export const tabLabelOptions = (name: TabName, say: (line: Words) => string) => {
    const label = say(TABS[name].label);
    return { title: label, tabBarLabel: label };
};

/** A navigation action, as the tabs' layout hands `navigation.dispatch` one. */
export interface TabWordsAction {
    readonly type: 'SET_PARAMS';
    readonly payload: { readonly params: Readonly<Record<string, string | undefined>> };
    readonly source: string;
    readonly target: string;
}

/**
 * Puts the tabs' labels as said now on every tab's route's params (`TAB_WORDS_PARAM`) where they
 * differ, so the tabs (their labels) and each tab's stack (its root's large title) render again with
 * the words in use: after a language change, and when a server's dictionary comes in, which changes
 * the words but not the language. `useSay` renders this again on both (the app's instance binds
 * `languageChanged` and the store's `added removed`). Rendered in the tabs' layout (shell-tabs.tsx).
 */
export function TabWords(props: {
    readonly navigator: string;
    readonly routes: readonly (TabRoute & { readonly name: string })[];
    readonly dispatch: (action: TabWordsAction) => void;
}) {
    const { navigator, routes, dispatch } = props;
    const words = tabWords(useSay());
    // Each stale tab's key, and whether its stack has mounted (`tabParamsAction`), as one string the effect keys on.
    const stale = routes
        .filter((route) => (TAB_NAMES as readonly string[]).includes(route.name))
        .filter((route) => (route.params as Record<string, unknown> | undefined)?.[TAB_WORDS_PARAM] !== words)
        .map((route) => `${route.key}${route.state === undefined ? '' : '+'}`)
        .join(' ');
    useEffect(() => {
        for (const item of stale === '' ? [] : stale.split(' ')) {
            const mounted = item.endsWith('+');
            const key = mounted ? item.slice(0, -1) : item;
            dispatch(tabParamsAction(navigator, mounted ? { key, state: {} } : { key }, { [TAB_WORDS_PARAM]: words }));
        }
    }, [stale, words, navigator, dispatch]);
    return null;
}
