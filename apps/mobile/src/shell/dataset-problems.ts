import type { InvalidWrite } from '@socio/shared/dataset-views/contract';

import { BUNDLED } from '../i18n/bundled';
import { datasets, type Words } from '../i18n/words';

// What the server says is wrong with a value, a row or a stored view's part (a 400's `problems`, a
// view's `skipped`), in the reader's words: by each problem's `code` and `params`, as the web's
// useProblemText says them, never by its English `message`. No React Native: tests/shell runs it
// under Node.

/** A problem as the server sends it: its `code` and `params` are worded, its English `message` never shown. */
export type WriteProblem = InvalidWrite['problems'][number];

/** The web's words for a problem's code (`dataspace.views:problems.<code>`), en-US's being every code's. */
const PROBLEM_WORDS = (BUNDLED['en-US']?.['dataspace.views'] as { problems?: Record<string, unknown> } | undefined)
    ?.problems;

/** A problem with no code, or one this build has no words for (a newer server's). */
export const PROBLEM_UNKNOWN: Words = datasets('problems.unknown');

/**
 * The words at `key`, whose en-US text is `template`, with a server's params; null when this build has
 * no such words, or the params lack something they name.
 */
export function wordsWith(key: string, template: unknown, given: unknown): Words | null {
    if (typeof template !== 'string') {
        return null;
    }
    const values: Record<string, string | number> = {};
    const params =
        given !== null && typeof given === 'object' && !Array.isArray(given) ? (given as Record<string, unknown>) : {};
    for (const [name, value] of Object.entries(params)) {
        if (typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value))) {
            values[name] = value;
        }
    }
    for (const [, name] of template.matchAll(/\{\{\s*([A-Za-z0-9_]+)/g)) {
        if (name !== undefined && !(name in values)) {
            return null;
        }
    }
    return Object.keys(values).length === 0 ? { key } : { key, values };
}

/**
 * A problem in the reader's words, as the web says it: `dataspace.views:problems.<code>` with its
 * params. A problem with no code, a code this build doesn't know, or params missing what its words
 * name says only that the value can't be saved (`PROBLEM_UNKNOWN`), never the server's English.
 */
export function problemWords(problem: { readonly code?: unknown; readonly params?: unknown }): Words {
    const code = problem.code;
    const template =
        typeof code === 'string' && PROBLEM_WORDS !== undefined && Object.hasOwn(PROBLEM_WORDS, code)
            ? PROBLEM_WORDS[code]
            : undefined;
    // The web's `unknown` words quote the server's English (`{{message}}`), as would any other
    // template naming `message`: those say only PROBLEM_UNKNOWN.
    if (
        typeof code !== 'string' ||
        code === 'unknown' ||
        typeof template !== 'string' ||
        /\{\{\s*message\b/.test(template)
    ) {
        return PROBLEM_UNKNOWN;
    }
    return wordsWith(`dataspace.views:problems.${code}`, template, problem.params) ?? PROBLEM_UNKNOWN;
}

/** A 400's first problem in words (a refused cell edit); null when it sent none. */
export function firstProblem(body: unknown): Words | null {
    const problems = (body as { problems?: unknown } | null)?.problems;
    const first: unknown = Array.isArray(problems) ? problems[0] : undefined;
    if (first === null || typeof first !== 'object') {
        return null;
    }
    return problemWords(first as { code?: unknown; params?: unknown });
}
