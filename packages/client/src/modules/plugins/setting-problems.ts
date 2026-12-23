import { useCallback, useRef } from 'react';

import { useTranslation } from '@socio/i18n/react';
import {
    isPluginConfigFieldProblem,
    isPluginConfigProblem,
    type PluginConfigProblemParams,
} from '@socio/shared/plugins/plugin-config';

import { useErrorText } from '../../i18n/error-text';
import { ApiError } from '../../lib/api';

/** A problem by code, as the shared check (`@socio/shared/plugins/plugin-config`) or the server gives it. */
export interface CodedProblem {
    readonly code: string;
    readonly params?: PluginConfigProblemParams;
}

type Lookup = (key: string, params: PluginConfigProblemParams) => string;

/**
 * What a setting's value problem says in the reader's language
 * (`plugins.config:<code>`), which a locale that lacks a key takes from
 * en-US; undefined for a code this build has no words for (a newer
 * server's). The namespace is inlined on the Plugins pages
 * (route-namespaces.json).
 */
export function useSettingProblemText() {
    const { t, i18n } = useTranslation(['plugins.config']);
    return useCallback(
        (problem: CodedProblem): string | undefined => {
            const key = `plugins.config:${problem.code}`;
            // The code may be the server's, so the key is checked at run time, not by tsc.
            return isPluginConfigProblem(problem.code) && i18n.exists(key)
                ? (t as Lookup)(key, problem.params ?? {})
                : undefined;
        },
        [t, i18n],
    );
}

/**
 * `useErrorText(['plugins'])` for the settings form's saves: a refused
 * value (`plugins.setting_invalid`) with a `reason` this build knows says
 * that reason in the reader's language too, not only the layout around the
 * server's English. Anything else, and en-US, as `useErrorText` has it.
 */
export function useSettingsErrorText() {
    const errorText = useErrorText(['plugins']);
    // The latest words, read at call time: the function stays the same
    // across renders and language changes, as `useErrorText`'s does, so the
    // form's save and leave effects don't run again when the language changes.
    const problemText = useSettingProblemText();
    const latest = useRef(problemText);
    latest.current = problemText;
    return useCallback(
        (error: unknown, fallback: string) => {
            if (error instanceof ApiError && error.code === 'plugins.setting_invalid' && !error.paramsRejected) {
                const { reason, ...params } = error.params ?? {};
                const problem = typeof reason === 'string' ? latest.current({ code: reason, params }) : undefined;
                if (problem) {
                    return errorText(
                        new ApiError(error.message, error.status, error.code, { ...error.params, problem }),
                        fallback,
                    );
                }
            }
            return errorText(error, fallback);
        },
        [errorText],
    );
}

/** A skipped catalog entry's setting problem, as `/api/plugins` gives it (`CatalogSettingProblem`). */
export interface CatalogSettingProblemRow {
    key: string;
    code: string;
    params?: PluginConfigProblemParams;
    /** `default-does-not-fit`: why the default doesn't fit. */
    value?: CodedProblem;
}

/**
 * What is wrong with a skipped catalog entry's setting, in the reader's
 * language (`plugins.catalog:setting-problem.<code>`), or undefined when
 * this build has no words for it (the page shows the server's reason).
 */
export function useCatalogSettingProblemText() {
    const { t, i18n } = useTranslation(['plugins.catalog']);
    const problemText = useSettingProblemText();
    return useCallback(
        (setting: CatalogSettingProblemRow): string | undefined => {
            const key = `plugins.catalog:setting-problem.${setting.code}`;
            if (!isPluginConfigFieldProblem(setting.code) || !i18n.exists(key)) {
                return undefined;
            }
            const params = { ...setting.params };
            if (setting.code === 'default-does-not-fit') {
                const problem = setting.value && problemText(setting.value);
                if (!problem) {
                    return undefined;
                }
                params.problem = problem;
            }
            return (t as Lookup)(key, params);
        },
        [t, i18n, problemText],
    );
}
