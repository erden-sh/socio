import { lazy } from 'react';

import type { SpecProblem } from '@socio/shared/dataset-query/spec';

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
