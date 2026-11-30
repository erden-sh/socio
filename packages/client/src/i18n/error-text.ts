import { useCallback, useRef } from 'react';

import { SOURCE_LOCALE } from '@socio/i18n';
import { useTranslation } from '@socio/i18n/react';
import { errorKey, type ErrorParams } from '@socio/shared/api-error';

import { ApiError } from '../lib/api';

import { betterAuthErrorKey } from './better-auth-errors';

/** What `errorText` needs of i18next: the reader's languages, a resource lookup and a translation. */
export interface ErrorTranslator {
    /** The reader's locale and its fallbacks, in order (`i18n.languages`). */
    readonly languages: readonly string[] | undefined;
    /** The string `key` has in `lng`'s `errors` namespace, if any (`i18n.getResource`). */
    readonly lookup: (lng: string, key: string) => unknown;
    /** `errors:<key>` with `params` placed. */
    readonly translate: (key: string, params: ErrorParams) => string;
}

/**
 * What to show for a failed request (docs/I18N.md, "Error codes"):
 *
 * - an `ApiError` with a code that the reader's locale, or a fallback before
 *   en-US, translates: `errors:<code>`, with the error's params as values.
 *   Better Auth's own codes are translated only when they are on
 *   `BETTER_AUTH_ERROR_KEYS`, by the key it gives them;
 * - otherwise the server's own English (`message`): en-US's words are the
 *   server's, so the source locale always shows what the server said, which
 *   may be more exact than a code shared by several features. A code this
 *   build doesn't know, from a newer server, is shown the same way, and so is
 *   one whose params the client rejected (`paramsRejected`);
 * - for anything else, an `Error`'s message, else `fallback`.
 */
export function errorText(error: unknown, fallback: string, translator: ErrorTranslator): string {
    if (!(error instanceof ApiError)) {
        return error instanceof Error && error.message ? error.message : fallback;
    }
    const english = error.message || fallback;
    if (!error.code || error.paramsRejected) {
        return english;
    }
    const key = betterAuthErrorKey(error.code) ?? errorKey(error.code);
    const translated = translator.languages?.find((lng) => typeof translator.lookup(lng, key) === 'string');
    if (!translated || translated === SOURCE_LOCALE) {
        return english;
    }
    return translator.translate(key, error.params ?? {});
}

/**
 * `errorText` for a component: `(error, fallback) => string`, in the
 * reader's language. Loads the `errors` namespace on demand when the
 * component mounts, so it is in by the time a request fails; until then
 * the server's English shows. The function stays the same across renders
 * and reads the latest translation when called, so a load callback or an
 * effect that lists it doesn't run again when a dictionary arrives.
 */
export function useErrorText() {
    const { t, i18n } = useTranslation('errors');
    const latest = useRef({ t, i18n });
    latest.current = { t, i18n };
    return useCallback((error: unknown, fallback: string) => {
        const { t, i18n } = latest.current;
        return errorText(error, fallback, {
            languages: i18n.languages,
            lookup: (lng, key) => i18n.getResource(lng, 'errors', key),
            // The code is the server's, so the key is checked at run time (`lookup`), not by tsc.
            translate: (key, params) => (t as unknown as (key: string, options: object) => string)(key, params),
        });
    }, []);
}
