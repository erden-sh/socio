import { type ReactElement, type ReactNode, useContext, useRef, useState } from 'react';
import {
    type NativeScrollEvent,
    type NativeSyntheticEvent,
    Platform,
    type RefreshControlProps,
    View,
} from 'react-native';
import { KeyboardAwareScrollView } from 'react-native-keyboard-controller';
import type { KeyboardAwareScrollViewRef } from 'react-native-keyboard-controller';
import { type Edge, useSafeAreaInsets } from 'react-native-safe-area-context';

import { useBarInset } from '../navigation/bar-inset';
import { useScreenFocused } from '../navigation/screen-focus';
import { OpensAtTop, useTopOnTab } from '../navigation/screen-top-on-tab';

import { cx } from './cx';
import type { EmptyFill } from './empty-state';
import { GroupedPage, useGroupedColor } from './grouped';
import { keyboardFollow, keyboardScroll } from './keyboard-scroll';
import { nearEnd } from './near-end';
import { fillCovers, keyboardInset, uikitInsets } from './screen-insets';
import { createScreenTopTracker } from './screen-top';

// A screen's frame: the scheme's screen color edge to edge, its content inside
// the safe areas, and the web's page spacing (px-4, --page-top, --page-gap).
// It scrolls by default, so large text and the keyboard never cut anything off:
// taps reach the fields and buttons while the keyboard is up and never dismiss
// it, a downward swipe does (keyboard-scroll.ts, CB-418), and the focused field
// always scrolls into view above it. On iOS UIKit insets the content
// (automaticallyAdjustKeyboardInsets); on Android, where nothing resizes under
// keyboard-controller's edge-to-edge window, keyboard-controller's
// KeyboardAwareScrollView does (CB-418: a focused field sat behind the keyboard).
// A screen that lifts itself with a KeyboardAvoidingView turns that off
// (`keyboardAware={false}`), or the two would move it twice. Only the focused
// screen follows the keyboard (CB-461): a list under a pushed page took the
// page's keyboard too, and came back scrolled under the bar.
//
// A screen under a native bar (CB-420) leaves out the top edge. On iOS the bar
// lies over it, transparent: UIKit insets the scroll content by the bar and the
// home indicator (`contentInsetAdjustmentBehavior="automatic"`), so the content
// starts below the bar, scrolls under it, and a large title collapses as it
// scrolls; a screen that doesn't scroll pads by the bar's height. On Android
// the bar sits above the screen, which keeps its own bottom edge.
//
// Under `OpensAtTop` (the Factory app's tabs) a screen goes back to its top each time its tab is left and chosen
// again, if it is the page its tab shows (screen-top-on-tab.ts); the top is where its scroll view started
// (screen-top.ts), which under iOS's bar is past React Native's own clamp (`scrollToOverflowEnabled`).

/** The space kept between the focused field and the keyboard, in dp. */
export const KEYBOARD_GAP = 16;

const ALL_EDGES: readonly Edge[] = ['top', 'right', 'bottom', 'left'];

type ScrollEvent = NativeSyntheticEvent<NativeScrollEvent>;

/** The scroll events a list of swipe rows follows (swipe-row.tsx's `useSwipeGroup`). */
export interface ScrollHandlers {
    readonly scrollEventThrottle: number;
    readonly onScrollBeginDrag: (event: ScrollEvent) => void;
    readonly onScroll: (event: ScrollEvent) => void;
    readonly onScrollEndDrag: (event: ScrollEvent) => void;
    readonly onMomentumScrollEnd: (event: ScrollEvent) => void;
}

export interface ScreenProps {
    readonly children: ReactNode;
    readonly testID?: string;
    /** Scrolls its content (the default); off for a screen that lays out a fixed height itself. */
    readonly scroll?: boolean;
    /** Centers its content, for an empty state or a placeholder. */
    readonly centered?: boolean;
    /** The safe areas it keeps clear: all four by default; a screen under a native header leaves out the top. */
    readonly edges?: readonly Edge[];
    // (No top edge: the screen is under a native bar, which lies over it on iOS.)
    /** Scrolls the focused field above the keyboard (the default); off under a KeyboardAvoidingView. */
    readonly keyboardAware?: boolean;
    /** How far it has scrolled (its content offset), for a bar whose title comes in on scroll. */
    readonly onScrollY?: (y: number) => void;
    /** Called as a scroll comes near the content's end (`nearEnd`): the next page of a long list. */
    readonly onNearEnd?: () => void;
    /** A list's scroll handlers (`useSwipeGroup().handlers`): its swipe rows close as a scroll begins. */
    readonly scrollHandlers?: ScrollHandlers;
    /** An inset grouped page: the system's grouped background, its sections' rows on the grouped cell color. */
    readonly grouped?: boolean;
    /** Pull to refresh: a `RefreshControl` from `usePullToRefresh`, for a page that syncs. */
    readonly refreshControl?: ReactElement<RefreshControlProps>;
    /**
     * The keyboard (`useEmptyFill`), for a screen whose field is the bar's (iOS's search field): it
     * pads its bottom for it (`keyboardInset`) instead of following the keyboard with UIKit's insets,
     * which scrolled it under the bar (CB-552; keyboard-scroll.ts).
     */
    readonly barKeyboard?: EmptyFill;
    /**
     * Content as tall as it is, not grown to the frame (CB-552). Under UIKit's insets a content grown
     * to the frame is taller than what shows by the bars' height, so a screen with little on it
     * still scrolls (VoiceOver: "2 pages"). For a screen that fills what shows itself (Search's
     * empty state, `useEmptyFill`).
     */
    readonly fit?: boolean;
}

export function Screen({
    children,
    testID,
    scroll = true,
    centered = false,
    edges = ALL_EDGES,
    keyboardAware = true,
    onScrollY,
    onNearEnd,
    scrollHandlers,
    grouped = false,
    refreshControl,
    barKeyboard,
    fit = false,
}: ScreenProps) {
    const insets = useSafeAreaInsets();
    const groupedPage = useGroupedColor('page');
    const content = cx(!fit && 'grow', 'gap-5 px-4 pt-4 pb-4', centered && 'items-center justify-center');
    const uikit = uikitInsets(edges, Platform.OS);
    const follow = keyboardFollow(Platform.OS, keyboardAware, useScreenFocused(), barKeyboard !== undefined);
    const opensAtTop = useContext(OpensAtTop) && scroll;
    const scroller = useRef<KeyboardAwareScrollViewRef>(null);
    const [tracker] = useState(() => createScreenTopTracker(Platform.OS));
    useTopOnTab(opensAtTop, () => {
        const y = tracker.top();
        if (y !== null) {
            scroller.current?.scrollTo({ x: 0, y, animated: false });
        }
    });
    const tracks = opensAtTop || onScrollY !== undefined || onNearEnd !== undefined || scrollHandlers !== undefined;
    const frame = (
        // `collapsable={false}`: a View with only a background forms no stacking context, so
        // Fabric mounts its children beside it, and UIKit's walk down the first subviews meets
        // the empty background before the scroll view: the large title never collapses and the
        // scroll edge effect finds nothing (CB-420). Every page's root View says it too.
        <View
            testID={testID}
            className="flex-1 bg-screen"
            collapsable={false}
            style={{
                ...(grouped ? { backgroundColor: groupedPage } : {}),
                paddingTop: edges.includes('top') ? insets.top : 0,
                paddingRight: edges.includes('right') ? insets.right : 0,
                paddingBottom: edges.includes('bottom') && !(uikit && scroll) ? insets.bottom : 0,
                paddingLeft: edges.includes('left') ? insets.left : 0,
            }}
        >
            {scroll ? (
                <KeyboardAwareScrollView
                    ref={scroller}
                    className="flex-1"
                    contentContainerClassName={content}
                    {...keyboardScroll(Platform.OS)}
                    enabled={follow.controller}
                    bottomOffset={KEYBOARD_GAP}
                    {...(refreshControl === undefined ? {} : { refreshControl })}
                    automaticallyAdjustKeyboardInsets={follow.uikit}
                    {...(follow.inset && barKeyboard !== undefined
                        ? { contentInset: { bottom: barKeyboardInset(barKeyboard, insets.bottom) } }
                        : {})}
                    // A tab screen (no bottom edge) scrolls under iOS 26's glass tab bar: let UIKit
                    // inset its content by the bar, so the last row can rest above it (owner,
                    // 2026-11-08). The native tabs only set this when the ScrollView is the
                    // first in the screen's first-child chain; set it here so it never depends on that.
                    // Under a native bar, UIKit insets it by the bar too (CB-420).
                    contentInsetAdjustmentBehavior={uikit || !edges.includes('bottom') ? 'automatic' : 'never'}
                    {...(opensAtTop ? { scrollToOverflowEnabled: true } : {})}
                    {...(scrollHandlers === undefined && !opensAtTop
                        ? {}
                        : {
                              onScrollBeginDrag: (event: ScrollEvent) => {
                                  tracker.dragged();
                                  scrollHandlers?.onScrollBeginDrag(event);
                              },
                          })}
                    {...(scrollHandlers === undefined
                        ? {}
                        : {
                              onScrollEndDrag: scrollHandlers.onScrollEndDrag,
                              onMomentumScrollEnd: scrollHandlers.onMomentumScrollEnd,
                          })}
                    {...(!tracks
                        ? {}
                        : {
                              scrollEventThrottle: scrollHandlers?.scrollEventThrottle ?? 32,
                              onScroll: (event: ScrollEvent) => {
                                  tracker.scrolled(event.nativeEvent.contentOffset.y);
                                  scrollHandlers?.onScroll(event);
                                  onScrollY?.(event.nativeEvent.contentOffset.y);
                                  if (onNearEnd !== undefined && nearEnd(event.nativeEvent)) {
                                      onNearEnd();
                                  }
                              },
                          })}
                >
                    {children}
                </KeyboardAwareScrollView>
            ) : uikit ? (
                <BarPadded className={cx('flex-1', content)}>{children}</BarPadded>
            ) : (
                <View className={cx('flex-1', content)}>{children}</View>
            )}
        </View>
    );
    return grouped ? <GroupedPage>{frame}</GroupedPage> : frame;
}

/** What the keyboard covers past the safe area UIKit already insets by: the bottom inset kept for it. */
const barKeyboardInset = (fill: EmptyFill, safeBottom: number) =>
    keyboardInset(
        fillCovers(Platform.OS, { safeBottom, keyboard: fill.keyboard, searchTab: fill.searchTab }),
        safeBottom,
    );

/** A screen that doesn't scroll, under iOS's native bar: its content starts below the bar. */
function BarPadded({ className, children }: { className: string; children: ReactNode }) {
    const inset = useBarInset();
    return (
        <View className={className} style={{ marginTop: inset }}>
            {children}
        </View>
    );
}
