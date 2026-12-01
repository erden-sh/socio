import type { i18n as I18n } from 'i18next';
import { useEffect, useState, type ComponentType } from 'react';

import { useTranslation } from '@socio/i18n/react';

import { useHydrated } from '../lib/client-only';

type Namespaces = Parameters<typeof useTranslation>[0];

/**
 * Whether `ns` has words in this instance: a non-empty dictionary in the
 * page's language or one of its fallbacks (en-US last), which `t` reads
 * through. i18next calls a namespace ready once its load has *ended*, and
 * a failed load ends too (a proxy's sign-in redirect, a 404, bad JSON),
 * so its `ready` alone would let a component print its keys.
 */
export function hasWords(i18n: I18n, ns: string): boolean {
    return (i18n.languages ?? []).some((lng) => {
        const bundle: unknown = i18n.getResourceBundle(lng, ns);
        return typeof bundle === 'object' && bundle !== null && Object.keys(bundle).length > 0;
    });
}

/** How long after a failed load a component that mounts (the next page) tries again. */
export const RETRY_AFTER_MS = 15_000;
/** The one retry a failed load gets by itself, this long after it failed. */
export const RETRY_DELAY_MS = 5_000;

/** When each instance last failed or retried each namespace. */
const attempts = new WeakMap<object, Map<string, number>>();

/** Loads `namespaces` again; resolves once that has ended, whatever its result. */
function reload(i18n: I18n, namespaces: readonly string[]): Promise<void> {
    return new Promise((resolve) => {
        try {
            void Promise.resolve(i18n.reloadResources([...(i18n.languages ?? [])], [...namespaces])).then(
                () => resolve(),
                () => resolve(),
            );
        } catch {
            resolve();
        }
    });
}

/**
 * What to do about `missing` (namespaces whose load failed): a first
 * failure waits RETRY_DELAY_MS for its one retry ('later'); a later mount
 * (the next page) retries at once when the last try is RETRY_AFTER_MS
 * old ('now'); otherwise nothing yet.
 */
function retryPlan(i18n: I18n, missing: readonly string[]): 'later' | 'now' | undefined {
    const key = (i18n as { __original?: object }).__original ?? i18n;
    const times = attempts.get(key) ?? new Map<string, number>();
    attempts.set(key, times);
    const now = Date.now();
    if (missing.some((ns) => !times.has(ns))) {
        for (const ns of missing) {
            times.set(ns, now);
        }
        return 'later';
    }
    if (missing.some((ns) => now - times.get(ns)! >= RETRY_AFTER_MS)) {
        for (const ns of missing) {
            times.set(ns, now);
        }
        return 'now';
    }
    return undefined;
}

/**
 * Whether `namespaces` are in, for words no route inlines
 * (route-namespaces.json): false on the server and while the page
 * hydrates, then until they've loaded from this server. The server's
 * instance has no backend, so it would call a missing namespace ready and
 * render its keys, which the browser (still loading it) wouldn't match.
 * A load that failed (an auth proxy's redirect, the network) keeps it
 * false, never keys: it is retried once a little later, and again when
 * the next page mounts a component that needs it (`RETRY_AFTER_MS`).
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
        if (!failed) {
            return;
        }
        let alive = true;
        const missing = missingKey.split(' ');
        const again = () => void reload(i18n, missing).then(() => alive && setAttempt((n) => n + 1));
        const plan = retryPlan(i18n, missing);
        if (plan === 'now') {
            again();
        }
        const timer = plan === 'later' ? setTimeout(again, RETRY_DELAY_MS) : undefined;
        return () => {
            alive = false;
            clearTimeout(timer);
        };
    }, [failed, i18n, missingKey]);
    // A retry another component started ends here too.
    useEffect(() => {
        if (!failed) {
            return;
        }
        const update = () => setAttempt((n) => n + 1);
        i18n.on('loaded', update);
        i18n.on('failedLoading', update);
        return () => {
            i18n.off('loaded', update);
            i18n.off('failedLoading', update);
        };
    }, [failed, i18n]);
    return hydrated && ready && !failed;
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
