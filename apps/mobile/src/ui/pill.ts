import { Platform, useWindowDimensions } from 'react-native';

import { stacksAccessory, type TextVariant, variantMetrics } from './type-scale';

// A button's or a choice's rounded ends (the shared Button, Google's, the filter and choice chips) are a
// capsule's, `rounded-full`: half its height. At the accessibility text sizes the words wrap, and half
// the height of three lines cut off the start and end of the last one, so there the corners stay those
// of one line. Below those sizes nothing is set: words fit inside a capsule's ends, whatever their lines.

/** The least height of what is tapped, in points (`min-h-11`), and an icon-only button's circle. */
export const MIN_HEIGHT = 44;

/**
 * The style beside `rounded-full`: null, or half the height of one line of `variant` with `padding` over and
 * under it. `limit`: how far its words grow, where they stop before the system's text size.
 */
export function pillRadius(
    variant: TextVariant,
    padding: number,
    fontScale: number,
    os: string,
    limit = Infinity,
): { readonly borderRadius: number } | null {
    const scale = Math.min(fontScale, limit);
    if (!stacksAccessory(scale)) {
        return null;
    }
    const line = variantMetrics(variant, fontScale, os).lineHeight * scale;
    // Rounded up: a corner over half the height is drawn as half of it, one under it isn't a capsule's.
    return { borderRadius: Math.ceil(Math.max(MIN_HEIGHT, line + 2 * padding) / 2) };
}

/** `pillRadius` at the reader's text size. */
export function usePillRadius(variant: TextVariant, padding: number, limit?: number) {
    return pillRadius(variant, padding, useWindowDimensions().fontScale, Platform.OS, limit);
}

/** The most an icon grows beside words, and alone in its circle of `MIN_HEIGHT`. */
const ICON_GROWS = 2;
const ALONE_GROWS = 1.5;

/**
 * The size of an icon of `size` points beside a button's or a pill's words: with them from the accessibility
 * text sizes on, to twice its own, which leaves the words their room. `alone`: with no words, to what its
 * circle holds. Below those sizes it is `size`. `limit`: as `pillRadius`'s.
 */
export function pillIcon(
    size: number,
    fontScale: number,
    { limit = Infinity, alone = false }: { limit?: number | undefined; alone?: boolean } = {},
): number {
    const scale = Math.min(fontScale, limit);
    return stacksAccessory(scale) ? Math.round(size * Math.min(scale, alone ? ALONE_GROWS : ICON_GROWS)) : size;
}

/** `pillIcon` at the reader's text size. */
export function usePillIcon(size: number, options?: { limit?: number | undefined; alone?: boolean }) {
    return pillIcon(size, useWindowDimensions().fontScale, options);
}
