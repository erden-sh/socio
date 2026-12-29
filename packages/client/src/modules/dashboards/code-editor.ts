import { lazy, useState } from 'react';

import type { SpecProblem } from '@socio/shared/dataset-query/spec';

import { useHydrated } from '../../lib/client-only';
import { importOrReload } from '../../shell/chunk-reload';

export interface CodeEditorProps {
    value: string;
    onChange: (text: string) => void;
    readOnly: boolean;
    label: string;
    /** The id of the line that says which keys do what. */
    describedBy: string;
    /** The server's problems with the text, and one in the reader's words. */
    problems: readonly SpecProblem[] | undefined;
    say: (problem: SpecProblem) => string;
}

/** Monaco and its workers, on demand: only an open definition editor asks for them. */
export const CodeEditor = lazy(() => importOrReload(() => import('./CodeEditor.client')));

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
