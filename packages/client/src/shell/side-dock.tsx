import { createContext, useContext } from 'react';

/**
 * Where a side panel docks beside the view (Ask a socio, CB-584): an
 * element at the end of the app's body, after the view. A panel put there
 * takes its own width and the view narrows to make room: nothing is
 * covered, and working in the view leaves the panel open. Null until the
 * shell has mounted it (and outside the shell).
 */
export const SideDock = createContext<HTMLElement | null>(null);

export const useSideDock = () => useContext(SideDock);
