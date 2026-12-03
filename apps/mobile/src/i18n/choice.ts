import { flatten, pluralForm, type Dictionary } from '@socio/i18n/keys';
import { isEssentialNamespace, passesGate, type LocaleEntry } from '@socio/i18n/manifest';
import { negotiateLocale } from '@socio/i18n/negotiate';
import {
    isSupportedLocale,
    LOCALES,
    PSEUDO_LOCALE,
    resolutionChain,
    SOURCE_LOCALE,
    SUPPORTED_LOCALES,
} from '@socio/i18n/registry';

// Which language the app shows (docs/I18N.md, Locales and fallbacks), the
// same order as the web's: the person's saved preference on the open
// workspace's server, then the device's languages (each exactly, then its
// closest supported locale: es-MX reads es-419), then en-US. Every step
// chooses among the locales whose bundled words pass the coverage gate
// (`passesGate`, counted over the app's namespaces through each locale's
// fallback chain), so a partly translated locale is never picked; a saved
// preference may also name the pseudo-locale (en-XA), which is never
// negotiated. No React Native: tests/i18n runs it under Node.

type Bundled = Readonly<Record<string, Readonly<Record<string, Dictionary | undefined>>>>;

/** A plural group counts once (`items_one`, `items_other` are `items`), as the build counts them. */
const unitsOf = (dictionary: Dictionary | undefined) =>
    new Set(
        [...flatten(dictionary ?? {}).keys()].map((key) => {
            const form = pluralForm(key);
            return form ? `${form.base}${form.ordinal ? '#ordinal' : ''}` : key;
        }),
    );

/** `locale`'s coverage of the app's namespaces in `bundled`, through its fallback chain (catalog.ts' count). */
export function bundledEntry(bundled: Bundled, namespaces: readonly string[], locale: string): LocaleEntry {
    const chain = resolutionChain(locale).filter((tag) => tag !== SOURCE_LOCALE);
    let total = 0;
    let covered = 0;
    let missingEssential = 0;
    for (const ns of namespaces) {
        const translated = chain.map((tag) => unitsOf(bundled[tag]?.[ns]));
        for (const unit of unitsOf(bundled[SOURCE_LOCALE]?.[ns])) {
            total++;
            if (locale === SOURCE_LOCALE || translated.some((units) => units.has(unit))) {
                covered++;
            } else if (isEssentialNamespace(ns)) {
                missingEssential++;
            }
        }
    }
    return { coverage: total ? covered / total : 1, missingEssential, ns: {} };
}

export interface AppLocales {
    /** What the device's languages and a preference may resolve to: en-US, and each locale over the gate. */
    readonly eligible: readonly string[];
    /** What a saved preference may name: the eligible ones and the pseudo-locale. */
    readonly explicit: readonly string[];
}

/** The locales the app may show, from what it bundles. */
export function appLocales(bundled: Bundled, namespaces: readonly string[]): AppLocales {
    const eligible = SUPPORTED_LOCALES.filter(
        (locale) =>
            locale === SOURCE_LOCALE ||
            (!('pseudo' in LOCALES[locale]) && passesGate(bundledEntry(bundled, namespaces, locale))),
    );
    return { eligible, explicit: [...eligible, PSEUDO_LOCALE] };
}

/** Where the app's language comes from, strongest first. */
export interface AppLocaleSources {
    /** The open workspace's saved preference (`preferences.locale`); null or unset: match the device. */
    readonly preference?: string | null;
    /** The device's languages, most preferred first (expo-localization's `languageTag`s). */
    readonly device: readonly string[];
}

/** The language to show: the preference, then the device's languages, then en-US. */
export function resolveAppLocale(sources: AppLocaleSources, locales: AppLocales): string {
    const { preference } = sources;
    if (isSupportedLocale(preference) && locales.explicit.includes(preference)) {
        return preference;
    }
    return negotiateLocale(sources.device, locales.eligible, SOURCE_LOCALE);
}
