import { negotiateLocale } from '@socio/i18n/negotiate';
import { intlLocale, isSupportedLocale, LOCALES, SOURCE_LOCALE, SUPPORTED_LOCALES } from '@socio/i18n/registry';

// The locale the system date picker is told (socio-145), so its month and day
// names are in the app's language, not the phone's: iOS's UIDatePicker takes
// it as `locale` (an NSLocale identifier, which reads BCP-47 tags such as
// es-419 and pt-BR). Android's dialog has no such setting: it speaks the
// app's per-app language as Android knows it (Settings, or the phone's own),
// which the app's language setting doesn't change. No React Native, so
// tests/i18n runs it under Node.

/** Registered locales with words of their own (the pseudo-locale left out). */
const REAL_LOCALES = SUPPORTED_LOCALES.filter((locale) => !('pseudo' in LOCALES[locale]));

/**
 * The picker's locale for the app's language: a registered locale as it is,
 * en-XA as en-US (its words are pseudo, its dates en-US's, as `intlLocale`
 * formats them); any other tag its closest registered locale (es-MX reads
 * es-419, pt-PT pt-BR), else en-US, the language the app's words fall back to.
 */
export function pickerLocale(language: string | undefined): string {
    if (isSupportedLocale(language)) {
        return intlLocale(language);
    }
    return negotiateLocale(language ? [language] : [], REAL_LOCALES, SOURCE_LOCALE);
}
