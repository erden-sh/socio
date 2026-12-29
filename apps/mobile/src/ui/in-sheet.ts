import { createContext } from 'react';

/**
 * Whether what is drawn is in a shared sheet (screens/route-sheet.tsx, which says so for its whole content).
 * There a field that is as tall as its text leaves the scrolling to the sheet (field.tsx).
 */
export const InSheet = createContext(false);
