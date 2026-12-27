import { NavigationContext, NavigationRouteContext } from '@react-navigation/native';
import { createContext, useContext, useEffect, useRef } from 'react';

import { isShownRoute, shownKey } from '../ui/screen-top';

// A screen that opens at its top each time its tab is chosen (owner, Factory build 6023), for the apps that ask for
// it (`OpensAtTop`, the Factory app's tab stacks). The native tabs keep each tab's pages mounted, so a tab chosen
// again showed its page where it was last left. As the tab is left for another and as it is chosen again, the page
// its stack shows goes back to its top; the pages under it stay where they were, so Back from a pushed page still
// finds a list where it was left. Only a change of the chosen tab counts: the tab's focus and blur also come when
// a screen of the root stack covers the tabs and leaves (a chat, a sheet; Sol r1 on #526), which moves nothing.
// A screen outside a tab (the root stack's) has no tab to choose, and opens at its top as it mounts.

/** Whether the Screens under it open at their top each time their tab is chosen. */
export const OpensAtTop = createContext(false);

/** Calls `toTop` as the surrounding screen's tab is left and chosen again, while that screen is its stack's shown one. */
export function useTopOnTab(on: boolean, toTop: () => void): void {
    const navigation = useContext(NavigationContext);
    const route = useContext(NavigationRouteContext);
    const latest = useRef(toTop);
    useEffect(() => {
        latest.current = toTop;
    });
    const key = route?.key;
    useEffect(() => {
        const tab = navigation?.getParent();
        if (!on || navigation === undefined || tab === undefined) {
            return undefined;
        }
        // The tab chosen when last looked at: a focus or blur with the same one chosen is the root stack's.
        let chosen = shownKey(tab.getState());
        const run = () => {
            const now = shownKey(tab.getState());
            if (now === chosen) {
                return;
            }
            chosen = now;
            if (isShownRoute(navigation.getState(), key)) {
                latest.current();
            }
        };
        const offBlur = tab.addListener('blur', run);
        const offFocus = tab.addListener('focus', run);
        return () => {
            offBlur();
            offFocus();
        };
    }, [on, navigation, key]);
}
