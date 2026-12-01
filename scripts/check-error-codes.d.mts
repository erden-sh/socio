import type { API } from 'typescript/sync';

export const ROOTS: readonly string[];

export function uncodedAnswers(api: API, path: string, text: string): number[];
export function scan(root: string): Map<string, number[]>;
/** One line per uncoded answer, `<file>:<line>: …`; empty when every answer has a code. */
export function problemsOf(found: Map<string, number[]>): string[];
