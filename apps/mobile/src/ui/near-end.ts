// Whether a scroll view is near its content's end, for a list that reads its next page
// before the person reaches the last row (Screen's `onNearEnd`, the dataset view's pages).
// No React Native: tests/ui runs it under Node.

/** How close to the end a scroll is "near" it, in points: a screen's height or so. */
export const NEAR_END = 600;

/** What a scroll event says of where it is. */
export interface ScrollMetrics {
    contentOffset: { y: number };
    contentSize: { height: number };
    layoutMeasurement: { height: number };
}

/** Whether a scroll view's offset is within `NEAR_END` of its content's end. */
export function nearEnd(event: ScrollMetrics): boolean {
    const { contentOffset, contentSize, layoutMeasurement } = event;
    return contentSize.height > 0 && contentOffset.y + layoutMeasurement.height >= contentSize.height - NEAR_END;
}
