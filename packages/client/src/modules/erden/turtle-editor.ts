import { lazy } from 'react';

import type { SpecProblem } from '@socio/shared/dataset-query/spec';

import { importOrReload } from '../../shell/chunk-reload';

export interface TurtleEditorProps {
    /** The file's name, as its problems have it. A text from elsewhere needs a new `key`. */
    file: string;
    value: string;
    onChange: (text: string) => void;
    readOnly: boolean;
    label: string;
    describedBy: string;
    /** The text the problems and `seek` count the lines of: what was checked, or sent. */
    origin: string;
    /** The server's problems with this file, and one in the reader's words. */
    problems: readonly SpecProblem[] | undefined;
    say: (problem: SpecProblem) => string;
    /** The line to go to; a new object goes there again. */
    seek: { line: number } | undefined;
}

/** Monaco with Turtle, on demand: only someone who edits asks for it. */
export const TurtleEditor = lazy(() => importOrReload(() => import('./TurtleEditor.client')));
