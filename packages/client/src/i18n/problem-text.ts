import { useCallback } from 'react';

import { useTranslation } from '@socio/i18n/react';

/** A problem as the server sends it: English `message`, and a `code` with `params` a screen translates. */
export interface ServerProblem {
    message: string;
    code?: string | undefined;
    params?: Record<string, string | number> | undefined;
}

/** The namespaces that hold `problems.<code>` words. */
export type ProblemNamespace = 'dashboards' | 'erden' | 'dataspace.views' | 'dataspace.fields';

/**
 * A problem's words in the reader's language (`<ns>:problems.<code>` with
 * the problem's params). A problem with no code, or one this build has no
 * words for (a newer server's), says it isn't valid and gives the
 * server's English as detail, so it never goes unsaid.
 */
export function useProblemText(ns: ProblemNamespace) {
    const { t, i18n } = useTranslation([ns]);
    const say = t as unknown as (key: string, options?: Record<string, unknown>) => string;
    return useCallback(
        (problem: ServerProblem): string => {
            const key = `problems.${problem.code ?? ''}`;
            if (problem.code && i18n.exists(key, { ns })) {
                return say(`${ns}:${key}`, { ...problem.params });
            }
            return say(`${ns}:problems.unknown`, { message: problem.message });
        },
        [i18n, ns, say],
    );
}
