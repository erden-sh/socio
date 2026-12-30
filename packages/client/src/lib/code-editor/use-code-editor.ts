import { useState } from 'react';

import { useHydrated } from '../client-only';

/** A screen with the room and the pointer Monaco needs: not a phone or a tablet, where a plain text box works better. */
const roomy = () =>
    typeof matchMedia === 'function' && matchMedia('(min-width: 768px) and (not (pointer: coarse))').matches;

/**
 * Whether to edit in Monaco, decided once as the editor opens: a window
 * resized while typing keeps its editor, its cursor and its Undo.
 */
export function useCodeEditor(): boolean {
    const [fits] = useState(roomy);
    return useHydrated() && fits;
}
