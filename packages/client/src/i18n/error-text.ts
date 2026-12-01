import type { i18n as I18n } from 'i18next';
import { useCallback, useEffect, useRef, useState } from 'react';

import { SOURCE_LOCALE } from '@socio/i18n';
import { useTranslation } from '@socio/i18n/react';
import type { EnglishResources } from '@socio/i18n/resources.gen';
import { errorEntry, errorKey, type ErrorParams } from '@socio/shared/api-error';

import { ApiError } from '../lib/api';

import { betterAuthErrorKey } from './better-auth-errors';
import { RETRY_AFTER_MS } from './on-demand';
import { browserPageInstance } from './page-instance';

/** A feature with error messages of its own: `auth` for `errors.auth`, `common` for the codes from before. */
export type ErrorFeature = keyof EnglishResources extends infer Name
    ? Name extends `errors.${infer Feature}`
        ? Feature
        : never
    : never;

/** What `errorText` needs of i18next: the reader's languages, a resource lookup and a translation. */
export interface ErrorTranslator {
    /** The reader's locale and its fallbacks, in order (`i18n.languages`). */
    readonly languages: readonly string[] | undefined;
    /** The string `key` has in `lng`'s namespace `ns`, if any (`i18n.getResource`). */
    readonly lookup: (lng: string, ns: string, key: string) => unknown;
    /** `<ns>:<key>` with `params` placed. */
    readonly translate: (ns: string, key: string, params: ErrorParams) => string;
    /** Told the namespace a code's words would be in when no translation was found, so it can load for next time. */
    readonly missed?: (ns: string) => void;
}

/**
 * What to show for a failed request (docs/I18N.md, "Error codes"):
 *
 * - an `ApiError` with a code that the reader's locale, or a fallback before
 *   en-US, translates: the code's words from its feature's namespace
 *   (`errors.<feature>`, `errorEntry`), with the error's params as values.
 *   Better Auth's own codes are translated only when they are on
 *   `BETTER_AUTH_ERROR_KEYS`, by the key it gives them;
 * - otherwise the server's own English (`message`): en-US's words are the
 *   server's, so the source locale always shows what the server said, which
 *   may be more exact than a code shared by several features. A code this
 *   build doesn't know, from a newer server, is shown the same way, and so is
 *   one whose params the client rejected (`paramsRejected`), one whose
 *   namespace hasn't loaded or failed to, and one whose key it lacks;
 * - for anything else, an `Error`'s message, else `fallback`.
 *
 * Never a key and never an empty message: a translation that comes back
 * empty or as its own key shows the English too.
 */
export function errorText(error: unknown, fallback: string, translator: ErrorTranslator): string {
    if (!(error instanceof ApiError)) {
        return error instanceof Error && error.message ? error.message : fallback;
    }
    const english = error.message || fallback;
    if (!error.code || error.paramsRejected) {
        return english;
    }
    const entry = errorEntry(betterAuthErrorKey(error.code) ?? errorKey(error.code));
    if (!entry) {
        return english;
    }
    const { ns, key } = entry;
    const translated = translator.languages?.find((lng) => typeof translator.lookup(lng, ns, key) === 'string');
    if (!translated) {
        translator.missed?.(ns);
        return english;
    }
    if (translated === SOURCE_LOCALE) {
        return english;
    }
    const text = translator.translate(ns, key, error.params ?? {});
    return text && text !== key && text !== `${ns}:${key}` ? text : english;
}

/** The reader's languages before en-US: the only ones whose error words show (en-US shows the server's). */
const translatedLanguages = (languages: readonly string[] | undefined) => {
    const end = languages?.indexOf(SOURCE_LOCALE) ?? -1;
    return (end === -1 ? (languages ?? []) : languages!.slice(0, end)).filter((lng) => lng !== 'cimode');
};

/** One language's error namespace, in one page instance: its load, and how it ended. */
interface ErrorLoad {
    readonly promise: Promise<void>;
    /** When it ended; undefined while it runs. */
    ended?: number;
    /** Whether it ended without words (a failed request: no bundle at all). */
    failed?: boolean;
}

/** Each page instance's loads, by `<language>|<namespace>`. */
const errorLoads = new WeakMap<object, Map<string, ErrorLoad>>();

/** The page instance itself: each `useTranslation()` caller gets its own proxy of it. */
const instanceOf = (i18n: I18n): object => (i18n as { __original?: object }).__original ?? i18n;

/** Whether `ns` holds error messages, which load in translated languages only. */
export const isErrorNamespace = (ns: string) => ns.startsWith('errors.');

type Connector = {
    backend?: unknown;
    load?: (languages: string[], namespaces: string[], done: () => void) => void;
    reload?: (languages: string[], namespaces: string[], done: () => void) => void;
};

/**
 * Loads error namespaces in the reader's translated languages only, never
 * en-US's (its words are the server's) and nothing for an en-US reader.
 * Each language's namespace loads once a page, and every caller waits for
 * the same load (a remounted component, StrictMode's replayed effect). A
 * load that fails is tried again by a caller after RETRY_AFTER_MS, and by
 * the next page (`retryFailedErrorNamespaces`, beside on-demand.tsx's
 * retries, which leave error namespaces to this, so en-US's are never
 * fetched); until then its English shows.
 * Resolves true once what it started or waited for has ended, never
 * rejects; false at once when there was nothing to wait for. In the
 * browser only; the server's instance has no backend.
 */
export function loadErrorNamespaces(i18n: I18n, namespaces: readonly string[]): Promise<boolean> {
    const languages = translatedLanguages(i18n.languages);
    const connector = (i18n.services as { backendConnector?: Connector } | undefined)?.backendConnector;
    if (typeof document === 'undefined' || !languages.length || !namespaces.length || !connector?.backend) {
        return Promise.resolve(false);
    }
    const loads = errorLoads.get(instanceOf(i18n)) ?? new Map<string, ErrorLoad>();
    errorLoads.set(instanceOf(i18n), loads);
    const now = Date.now();
    const waits: Promise<void>[] = [];
    const fresh: string[] = [];
    const again: string[] = [];
    for (const ns of namespaces) {
        for (const lng of languages) {
            const load = loads.get(`${lng}|${ns}`);
            if (!load) {
                fresh.push(ns);
            } else if (load.ended === undefined) {
                waits.push(load.promise);
            } else if (load.failed && now - load.ended >= RETRY_AFTER_MS) {
                again.push(ns);
            }
        }
    }
    const start = (list: string[], how: 'load' | 'reload') => {
        const names = [...new Set(list)];
        if (!names.length) {
            return;
        }
        const promise = new Promise<void>((resolve) => {
            try {
                // i18next's connector skips a name whose load failed unless asked to reload it.
                connector[how]!([...languages], names, () => resolve());
            } catch {
                resolve();
            }
        });
        const started = names.flatMap((ns) => languages.map((lng) => ({ key: `${lng}|${ns}`, lng, ns })));
        for (const { key } of started) {
            loads.set(key, { promise });
        }
        void promise.then(() => {
            const ended = Date.now();
            for (const { key, lng, ns } of started) {
                // A file the locale doesn't have loads as {}: words or not, it ended well.
                loads.set(key, { promise, ended, failed: !i18n.hasResourceBundle(lng, ns) });
            }
        });
        waits.push(promise);
    };
    start(fresh, 'load');
    start(again, 'reload');
    return waits.length ? Promise.all(waits).then(() => true) : Promise.resolve(false);
}

/**
 * On each page: tries again the error namespaces whose load failed, at
 * most every RETRY_AFTER_MS each, in the reader's translated languages
 * only (nothing for an en-US reader). The components showing their errors
 * render again when the words arrive (`useErrorText`).
 */
export function retryFailedErrorNamespaces(i18n: I18n) {
    const failed = [...(errorLoads.get(instanceOf(i18n)) ?? new Map<string, ErrorLoad>()).entries()]
        .filter(([, load]) => load.failed)
        .map(([key]) => key.slice(key.indexOf('|') + 1));
    if (failed.length) {
        void loadErrorNamespaces(i18n, [...new Set(failed)]);
    }
}

/**
 * Starts loading `features`' error messages in the page's language, outside
 * React: from a route's `clientLoader`, so they come with the route's data
 * rather than after it (`preloadNamespaces`). Never rejects; nothing for an
 * en-US reader or before the page has its instance.
 */
export function preloadErrors(features: readonly ErrorFeature[]): Promise<boolean> {
    const i18n = browserPageInstance();
    return i18n
        ? loadErrorNamespaces(
              i18n,
              features.map((feature) => `errors.${feature}`),
          )
        : Promise.resolve(false);
}

/**
 * `errorText` for a component: `(error, fallback) => string`, in the
 * reader's language. A code's words are in its feature's namespace
 * (`errors.<feature>`), loaded on demand: `features` are loaded when the
 * component mounts, so they're in by the time a request fails, and any
 * other code's namespace starts loading the first time it is missed, for
 * the next time. Until a namespace is in, or when it fails to load, the
 * server's English shows. An en-US reader loads nothing: en-US shows the
 * server's words. The function stays the same across renders and reads the
 * latest translation when called, so a load callback or an effect that
 * lists it doesn't run again when a dictionary arrives; the component
 * renders again then, for words shown while rendering.
 */
export function useErrorText(features: readonly ErrorFeature[] = []) {
    const { t, i18n } = useTranslation();
    const [, setLoads] = useState(0);
    const latest = useRef({ t, i18n });
    latest.current = { t, i18n };
    const language = i18n.language;
    const wanted = features.join(' ');
    useEffect(() => {
        if (!wanted) {
            return;
        }
        let live = true;
        void loadErrorNamespaces(
            i18n,
            wanted.split(' ').map((feature) => `errors.${feature}`),
        ).then((loaded) => {
            if (live && loaded) {
                setLoads((n) => n + 1);
            }
        });
        return () => {
            live = false;
        };
    }, [i18n, language, wanted]);
    // Error words that arrive from a load this hook didn't start (the next
    // page's retry, another component's) render it again too.
    useEffect(() => {
        const arrived = (loaded: Record<string, Record<string, unknown> | readonly string[]>) => {
            const names = Object.values(loaded ?? {}).flatMap((one) => (Array.isArray(one) ? one : Object.keys(one)));
            if (names.some((ns) => typeof ns === 'string' && isErrorNamespace(ns))) {
                setLoads((n) => n + 1);
            }
        };
        i18n.on('loaded', arrived);
        return () => i18n.off('loaded', arrived);
    }, [i18n]);
    return useCallback((error: unknown, fallback: string) => {
        const { t, i18n } = latest.current;
        return errorText(
            error,
            fallback,
            errorTranslator(i18n, t, (ns) =>
                // Called while rendering too: the load starts after it.
                queueMicrotask(() => {
                    void loadErrorNamespaces(i18n, [ns]).then((loaded) => {
                        if (loaded) {
                            setLoads((n) => n + 1);
                        }
                    });
                }),
            ),
        );
    }, []);
}

/** The `ErrorTranslator` of an i18next instance and its `t`; `missed` as `ErrorTranslator.missed`. */
export function errorTranslator(i18n: I18n, t: unknown, missed?: (ns: string) => void): ErrorTranslator {
    return {
        languages: i18n.languages,
        lookup: (lng, ns, key) => i18n.getResource(lng, ns, key),
        // The code is the server's, so the key is checked at run time (`lookup`), not by tsc.
        translate: (ns, key, params) => (t as (key: string, options: object) => string)(`${ns}:${key}`, params),
        ...(missed && { missed }),
    };
}
