import type { Edge } from 'react-native-safe-area-context';

/**
 * A tab's safe areas: the native tab bar keeps the bottom one clear (on iOS its
 * scroll view insets itself under the glass bar; src/navigation/shell-tabs.tsx).
 */
export const TAB_EDGES: readonly Edge[] = ['top', 'right', 'left'];

/**
 * A tab in its own stack (Home, Spaces, More, Search; navigation/tab-stack.tsx): the tab's bar
 * keeps the top clear. The bottom edge is the tab bar's: on iOS a scrolling Screen under a bar
 * leaves it to UIKit, which insets the content by the glass tab bar and the home indicator (CB-420;
 * ui/screen.tsx), and on Android the Screen pads by it, where the tab's safe area counts Material's
 * bottom navigation (navigation/tab-bar-inset.ts), so the last rows end above the bar.
 */
export const TAB_STACK_EDGES: readonly Edge[] = ['right', 'bottom', 'left'];

/**
 * Whether a tab's root follows the keyboard: never, unless it has a field of its own
 * (Search). A tab switch is native first: iOS shows Search's keyboard as its tab is
 * chosen (`tabBarSearchAutoFocus`), and the tab that was showing hears that keyboard
 * before React Navigation tells it it lost focus, so the focus rule (CB-461) comes too
 * late, and React Native's keyboard insets scrolled the list under its bar (CB-462).
 * With no field, a tab's root has nothing to lift, so it never listens.
 */
export const TAB_ROOT_KEYBOARD = false;
