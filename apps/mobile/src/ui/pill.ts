import { Platform, useWindowDimensions } from 'react-native';

import { type TextVariant, variantMetrics } from './type-scale';

// A button's or a choice's rounded ends (the shared Button, Google's, the filter and choice chips). On
// one line they are half its height, a capsule's. Its words wrap at the large text sizes, and half the
// height of three lines cut off the start and end of the last one: so the corners stay those of one line.

/** The least height of what is tapped, in points (`min-h-11`). */
const MIN_HEIGHT = 44;

/**
 * Half the height of one line of `variant`, with `padding` over and under it. `limit`: how far its words
 * grow, where they stop before the system's text size.
 */
export function pillRadius(
    variant: TextVariant,
    padding: number,
    fontScale: number,
    os: string,
    limit = Infinity,
): number {
    const line = variantMetrics(variant, fontScale, os).lineHeight * Math.min(fontScale, limit);
    // Rounded up: a corner over half the height is drawn as half of it, one under it isn't a capsule's.
    return Math.ceil(Math.max(MIN_HEIGHT, line + 2 * padding) / 2);
}

/** `pillRadius` at the reader's text size. */
export function usePillRadius(variant: TextVariant, padding: number, limit?: number): number {
    return pillRadius(variant, padding, useWindowDimensions().fontScale, Platform.OS, limit);
}
