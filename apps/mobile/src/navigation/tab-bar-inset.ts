import { MATERIAL_NAVIGATION_BAR } from './presets';

// What the tab bar covers at the bottom of a tab's screens. No React Native
// here, so the Node tests read it as the app does.
//
// Android's bottom navigation lies over the bottom of every screen in a tab,
// edge to edge: the tab's root as well as the pages pushed in it. A screen
// that doesn't count it ends under the bar, so its last rows and a toast at
// its bottom take taps meant for them on the bar instead (at 420 dpi Home's
// Diagnostics link and a Space's "Cover removed" toast sat under Search). So
// on Android every screen in a tab while the bar shows counts the bar in its
// bottom safe area (tab-stack.tsx), and a tab's root keeps its bottom edge
// (screens/tab-edges.ts).
// iOS is unchanged: a pushed page gets a safe area of its own, measured by
// UIKit with the tab bar in it, and a tab's root scrolls under the glass bar,
// UIKit insetting its content by it (ui/screen.tsx).

/** The safe area a screen in a tab gets: the window's, UIKit's own (tab bar in it), or the window's plus Material's bar. */
export type TabScreenInsets = 'window' | 'uikit' | 'tab-bar';

/**
 * The safe area for a screen in a tab's stack on `os`: the window's under a page that hides the tab
 * bar (a chat, a room, New chat: CB-491) and under iOS's tab roots; on iOS a pushed page's own,
 * which UIKit measures with the tab bar; on Android the window's with Material's bar on top, root
 * or page.
 */
export function tabScreenInsets(
    os: string,
    screen: { readonly root: boolean; readonly hidesTabBar: boolean },
): TabScreenInsets {
    if (screen.hidesTabBar) {
        return 'window';
    }
    if (os === 'ios') {
        return screen.root ? 'window' : 'uikit';
    }
    return 'tab-bar';
}

/** Whether a tab's root pads its bottom by its safe area: on Android, where that counts the tab bar. */
export const tabRootPadsBottom = (os: string) => tabScreenInsets(os, { root: true, hidesTabBar: false }) === 'tab-bar';

/** The bottom safe area of an Android screen under the tab bar: the window's, with Material's bar on it. */
export const withTabBar = (windowBottom: number) => windowBottom + MATERIAL_NAVIGATION_BAR;

/** The page's margin (p-4) kept between what floats at a screen's bottom and what covers it. */
export const OVERLAY_MARGIN = 16;

/**
 * How far a toast or a refused change sits from the screen's bottom: the margin above the bottom
 * safe area, which under a tab counts the tab bar (`tabScreenInsets`). It used to sit 16 dp from
 * the screen's edge, under Android's bottom navigation, so Undo's tap landed on Search.
 */
export const overlayBottom = (safeBottom: number) => OVERLAY_MARGIN + safeBottom;
