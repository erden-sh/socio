import type { i18n as I18n, Resource } from 'i18next';

import type { Dictionary } from '@socio/i18n/keys';
import { pseudoDictionary } from '@socio/i18n/pseudo';
import { createReactI18n } from '@socio/i18n/react';
import { intlLocale, PSEUDO_LOCALE, SOURCE_LOCALE } from '@socio/i18n/registry';
import { setActiveLocale } from '@socio/shared/locale';

import { APP_NAMESPACES, BUNDLED } from './bundled';

// The app's one i18next instance: Socio's settings (`createI18n`: en-US as
// every locale's last fallback, so a key missing in es-419 shows en-US's
// words, never the key; no empty strings), bound to react-i18next with no
// HTML escaping (React escapes). Every shipped locale is in it from the
// start, so nothing loads and nothing suspends. Components take `t` from the
// hook (`useT`, use-t.ts), never from this instance: the React Compiler would
// keep a captured `t` across a language change.
//
// Intl follows the language too (`setActiveLocale`, so `@socio/shared/locale`'s
// helpers format in it), except that en-XA formats as en-US (`intlLocale`).

export interface AppI18n {
    readonly i18n: I18n;
    /** Shows `locale` (its pseudo words made first for en-XA). */
    setLanguage(locale: string): void;
    /**
     * Puts a workspace server's copy of `ns` in `locale` in place of the
     * bundled one, whole; null puts the bundled one back.
     */
    setServerWords(locale: string, ns: string, dictionary: Dictionary | null): void;
    /** Puts every bundled namespace back (the workspace's scope closed). */
    resetServerWords(): void;
}

type Bundled = Readonly<Record<string, Readonly<Record<string, Dictionary | undefined>>>>;

const copy = (dictionary: Dictionary): Dictionary => JSON.parse(JSON.stringify(dictionary)) as Dictionary;

export function createAppI18n(
    locale: string,
    bundled: Bundled = BUNDLED,
    namespaces: readonly string[] = APP_NAMESPACES,
): AppI18n {
    const resources: Resource = {};
    for (const [tag, files] of Object.entries(bundled)) {
        resources[tag] = {};
        for (const [ns, dictionary] of Object.entries(files)) {
            if (dictionary) {
                resources[tag][ns] = copy(dictionary);
            }
        }
    }
    const i18n = createReactI18n({
        locale: SOURCE_LOCALE,
        resources,
        namespaces,
        // A server's copy of a namespace renders as it comes in.
        react: { bindI18n: 'languageChanged', bindI18nStore: 'added removed' },
    });
    /** The server copies in use, as `locale/ns`. */
    const served = new Set<string>();

    const put = (tag: string, ns: string, dictionary: Dictionary | undefined) => {
        if (i18n.hasResourceBundle(tag, ns)) {
            i18n.removeResourceBundle(tag, ns);
        }
        if (dictionary) {
            i18n.addResourceBundle(tag, ns, copy(dictionary), false, true);
        }
    };
    /** en-XA's words, made from en-US's as they are now. */
    const makePseudo = (only?: string) => {
        for (const ns of namespaces) {
            if (only !== undefined && ns !== only) {
                continue;
            }
            const english = i18n.getResourceBundle(SOURCE_LOCALE, ns) as Dictionary | undefined;
            put(PSEUDO_LOCALE, ns, english && pseudoDictionary(english));
        }
    };

    const setLanguage = (next: string) => {
        if (next === PSEUDO_LOCALE) {
            makePseudo();
        }
        setActiveLocale(intlLocale(next));
        if (i18n.language !== next) {
            void i18n.changeLanguage(next);
        }
    };
    setLanguage(locale);

    return {
        i18n,
        setLanguage,
        setServerWords: (tag, ns, dictionary) => {
            const key = `${tag}/${ns}`;
            if (dictionary === null) {
                served.delete(key);
            } else {
                served.add(key);
            }
            put(tag, ns, dictionary ?? bundled[tag]?.[ns]);
            if (tag === SOURCE_LOCALE && i18n.language === PSEUDO_LOCALE) {
                makePseudo(ns);
            }
        },
        resetServerWords: () => {
            for (const key of [...served]) {
                const [tag = '', ns = ''] = key.split('/');
                served.delete(key);
                put(tag, ns, bundled[tag]?.[ns]);
                if (tag === SOURCE_LOCALE && i18n.language === PSEUDO_LOCALE) {
                    makePseudo(ns);
                }
            }
        },
    };
}
