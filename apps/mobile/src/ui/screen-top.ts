// Where a Screen's scroll view starts, so a screen can open at its top again (owner, Factory build 6023: every
// screen opens at its top, never partly scrolled). Under iOS's native bar UIKit insets the content by the bar
// (`contentInsetAdjustmentBehavior="automatic"`), so the top is a negative offset only UIKit knows: React
// Native's scroll events don't carry the adjusted inset, and its scrollTo clamps at the unadjusted one, which
// would leave the first rows under the bar and a large title collapsed. A new scroll view starts at that top,
// and UIKit's move there is a scroll event before any touch: the tracker keeps the lowest offset seen before
// the first drag as the top. A pull to refresh or a bounce, below the top, only comes after a drag. On Android
// the bar sits above the page, so the top is 0.

/** Follows one scroll view's offsets until its first drag; `top()` is where it started. */
export interface ScreenTopTracker {
    /** A scroll event's `contentOffset.y`. */
    readonly scrolled: (y: number) => void;
    /** The person started dragging it: what moves it from here on is theirs. */
    readonly dragged: () => void;
    /** The offset to scroll to for the top; null when it isn't known yet (no event before the first drag). */
    readonly top: () => number | null;
}

export function createScreenTopTracker(os: string): ScreenTopTracker {
    let seen: number | null = null;
    let touched = false;
    return {
        scrolled: (y) => {
            if (!touched && Number.isFinite(y)) {
                seen = seen === null ? y : Math.min(seen, y);
            }
        },
        dragged: () => {
            touched = true;
        },
        top: () => (os === 'ios' ? seen : 0),
    };
}

/**
 * Whether the route `key` is the one its stack shows (`routes[index]`), so a tab chosen again opens that page at
 * its top and leaves the pages under it as they were (Back still finds a list where it was left).
 */
export function isShownRoute(
    state: { readonly index: number; readonly routes: readonly { readonly key: string }[] } | undefined,
    key: string | undefined,
): boolean {
    return state !== undefined && key !== undefined && state.routes[state.index]?.key === key;
}

/** The key of the route a navigator shows (`routes[index]`), or null. */
export function shownKey(
    state: { readonly index: number; readonly routes: readonly { readonly key: string }[] } | undefined,
): string | null {
    return state?.routes[state.index]?.key ?? null;
}
