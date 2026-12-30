import { createContext } from 'react';
import type { ViewInstance } from 'react-native';

/**
 * Whether what is drawn is in a shared sheet (screens/route-sheet.tsx, which says so for its whole content).
 * There a field that is as tall as its text leaves the scrolling to the sheet (field.tsx).
 */
export const InSheet = createContext(false);

/**
 * How far a button's words grow, where it stands beside a title that stops growing (a sheet's title row,
 * screens/route-sheet.tsx); undefined elsewhere. Its touch target stays 44 pt at least (button.tsx).
 */
export const ButtonTextLimit = createContext<number | undefined>(undefined);

/**
 * Says which part of the sheet has just opened, so that it comes into view as the sheet's content grows;
 * the function it gives back lets go of it. Null outside a sheet.
 */
export const SheetReveal = createContext<((part: ViewInstance) => () => void) | null>(null);

/**
 * How far a sheet scrolls to show the part from `top` to `end` of its content, or null when all of it shows.
 * `room` is the sheet's height over the keyboard, `title` that of the title row that stays over the content.
 * Of a part taller than the room, its beginning.
 */
export function revealOffset(
    part: { readonly top: number; readonly end: number },
    sheet: { readonly offset: number; readonly room: number; readonly title: number },
): number | null {
    const first = Math.max(0, part.top - sheet.title);
    const y = Math.min(first, Math.max(sheet.offset, part.end - sheet.room));
    return y === sheet.offset ? null : y;
}
