import type { i18n as I18n } from 'i18next';
import { useEffect, useState, type ComponentType } from 'react';

import { useTranslation } from '@socio/i18n/react';
import { SOURCE_LOCALE } from '@socio/i18n/registry';

import { useHydrated } from '../lib/client-only';

type Namespaces = Parameters<typeof useTranslation>[0];

const nonEmpty = (bundle: unknown) => typeof bundle === 'object' && bundle !== null && Object.keys(bundle).length > 0;

/**
 * Whether `ns` has words in this instance, for every key `t` may ask for.
 * en-US is the complete dictionary every language falls back to: its
 * words are enough. Without them, the page's language (or a fallback
 * before en-US) is enough only while en-US's own load didn't fail: a
 * locale's file may be sparse, and its missing keys would show as keys.
 * i18next calls a namespace ready once its load has *ended*, and a failed
 * load ends too (a proxy's sign-in redirect, a 404, bad JSON), so its
 * `ready` alone would let a component print its keys.
 */
export function hasWords(i18n: I18n, ns: string): boolean {
    if (nonEmpty(i18n.getResourceBundle(SOURCE_LOCALE, ns))) {
        return true;
    }
    const state = (i18n.services?.backendConnector as { state?: Record<string, number> } | undefined)?.state;
    // -1: failed for good; 0: failed after the backend's retries (a network error).
    const source = state?.[`${SOURCE_LOCALE}|${ns}`];
    if (source === -1 || source === 0) {
        return false;
    }
    return (i18n.languages ?? []).some((lng) => nonEmpty(i18n.getResourceBundle(lng, ns)));
}

/** How long a namespace whose load failed waits before the next page, or a component mounting, tries it again. */
export const RETRY_AFTER_MS = 15_000;

/**
 * Each instance's namespaces whose load failed, and when each was last
 * tried. They belong to the instance, not to a component, and nothing
 * waits on a timer: a retry starts on the next page (`retryFailedNamespaces`,
 * from I18nRoot) or when a component that needs one mounts, so one that
 * unmounts (or StrictMode's second effect run) can't cancel it.
 */
const failures = new WeakMap<object, Map<string, number>>();

const failuresOf = (i18n: I18n) => {
    const key = (i18n as { __original?: object }).__original ?? i18n;
    let found = failures.get(key);
    if (!found) {
        const created = new Map<string, number>();
        found = created;
        failures.set(key, created);
        // Every failed load, whether or not a component is waiting for it
        // (it may have unmounted while the file was on its way): the next
        // page retries it.
        i18n.on('failedLoading', (_lng: string, ns: string) => created.set(ns, Date.now()));
    }
    return found;
};

/** Starts recording `i18n`'s failed loads (the page's instance, as it's made). */
export function trackLoadFailures(i18n: I18n) {
    failuresOf(i18n);
}

/** Loads `ns` again, in the page's language and its fallbacks; never throws. */
function reload(i18n: I18n, ns: string) {
    try {
        void Promise.resolve(i18n.reloadResources([...(i18n.languages ?? [])], [ns])).catch(() => undefined);
    } catch {
        // A load that can't start counts as failed; the next page tries again.
    }
}

/** Tries `ns` again if its last try is RETRY_AFTER_MS old; records a first failure. */
function retryIfDue(i18n: I18n, ns: string, failed: Map<string, number>, now: number) {
    const last = failed.get(ns);
    if (last === undefined) {
        failed.set(ns, now);
    } else if (now - last >= RETRY_AFTER_MS) {
        failed.set(ns, now);
        reload(i18n, ns);
    }
}

/**
 * On each page: tries again the namespaces whose load failed (at most
 * every RETRY_AFTER_MS each), and forgets those that have their words now.
 */
export function retryFailedNamespaces(i18n: I18n) {
    const failed = failuresOf(i18n);
    const now = Date.now();
    for (const ns of [...failed.keys()]) {
        if (hasWords(i18n, ns)) {
            failed.delete(ns);
        } else {
            retryIfDue(i18n, ns, failed, now);
        }
    }
}

/**
 * Whether `namespaces` are in, for words no route inlines
 * (route-namespaces.json): false on the server and while the page
 * hydrates, then until they've loaded from this server. The server's
 * instance has no backend, so it would call a missing namespace ready and
 * render its keys, which the browser (still loading it) wouldn't match.
 * A load that failed (an auth proxy's redirect, the network) keeps it
 * false, never keys: the next page, or a component that needs it
 * mounting, tries it again (at most every `RETRY_AFTER_MS`).
 * For a component that shows something else meanwhile (a loading state);
 * `onDemand` renders nothing instead.
 */
export function useOnDemand(namespaces: Namespaces): boolean {
    const { ready, i18n } = useTranslation(namespaces);
    const hydrated = useHydrated();
    const [, setAttempt] = useState(0);
    const list = (typeof namespaces === 'string' ? [namespaces] : [...(namespaces ?? [])]).filter(
        (ns): ns is NonNullable<typeof ns> => !!ns,
    );
    const missing = ready ? list.filter((ns) => !hasWords(i18n, ns)) : [];
    const failed = hydrated && missing.length > 0;
    const missingKey = missing.join(' ');
    useEffect(() => {
        if (failed) {
            const failures = failuresOf(i18n);
            const now = Date.now();
            for (const ns of missingKey.split(' ')) {
                retryIfDue(i18n, ns, failures, now);
            }
        }
    }, [failed, i18n, missingKey]);
    const worded = hydrated && ready && !failed;
    // Until its words are in, any load ending (a retry another component
    // started too) renders it again.
    useEffect(() => {
        if (worded || !hydrated) {
            return;
        }
        const update = () => setAttempt((n) => n + 1);
        i18n.on('loaded', update);
        i18n.on('failedLoading', update);
        return () => {
            i18n.off('loaded', update);
            i18n.off('failedLoading', update);
        };
    }, [worded, hydrated, i18n]);
    return worded;
}

/**
 * `Component`, once its namespaces are in: for words no route inlines
 * (route-namespaces.json), so a page's inlined dictionaries stay within
 * the budget. Dialogs opened by a click, and cards below the fold, load
 * theirs from this server when they mount and render nothing until then
 * (docs/I18N.md). Nothing on the server or while the page hydrates either
 * (`useOnDemand`).
 */
export function onDemand<P extends object>(namespaces: Namespaces, Component: ComponentType<P>) {
    function OnDemand(props: P) {
        return useOnDemand(namespaces) ? <Component {...props} /> : null;
    }
    OnDemand.displayName = `OnDemand(${Component.displayName ?? Component.name})`;
    return OnDemand;
}

/**
 * `useOnDemand` for words some routes inline and other pages load on
 * demand (a module's card on its own page and in a chat): true at once,
 * on the server too, where the page inlined them (they are in the
 * instance, for its locale or a fallback); elsewhere, once they've loaded
 * after hydration. Either way the server and the hydrating browser agree.
 */
export function useInlinedOrOnDemand(namespaces: readonly string[]): boolean {
    const { i18n } = useTranslation();
    const loaded = useOnDemand(namespaces as Namespaces);
    const inlined = namespaces.every((ns) => hasWords(i18n, ns));
    return inlined || loaded;
}

/** `Component`, once its namespaces are in (`useInlinedOrOnDemand`); nothing until then. */
export function inlinedOrOnDemand<P extends object>(namespaces: readonly string[], Component: ComponentType<P>) {
    function InlinedOrOnDemand(props: P) {
        return useInlinedOrOnDemand(namespaces) ? <Component {...props} /> : null;
    }
    InlinedOrOnDemand.displayName = `InlinedOrOnDemand(${Component.displayName ?? Component.name})`;
    return InlinedOrOnDemand;
}
