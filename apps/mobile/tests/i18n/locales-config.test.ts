import { describe, expect, it } from 'vitest';

import { LOCALES, PSEUDO_LOCALE } from '@socio/i18n/registry';

import {
    APP_LOCALES,
    LOCALE_CONFIG_CHANGES,
    LOCALES_CONFIG,
    localesConfigXml,
    withLocaleConfigChanges,
} from '../../plugins/locales';
import { androidAppLocales } from '../../src/i18n/android-locale';

// The languages plugins/locales.ts declares to iOS and Android are Socio's
// registered locales but the pseudo-locale.
describe('the declared languages', () => {
    it('are the registered locales, en-XA left out', () => {
        expect([...APP_LOCALES]).toEqual(Object.keys(LOCALES).filter((locale) => locale !== PSEUDO_LOCALE));
    });

    it('write Android’s locales_config.xml', () => {
        expect(LOCALES_CONFIG).toBe('locales_config');
        expect(localesConfigXml()).toBe(
            [
                '<?xml version="1.0" encoding="utf-8"?>',
                '<locale-config xmlns:android="http://schemas.android.com/apk/res/android">',
                '  <locale android:name="en-US" />',
                '  <locale android:name="es-419" />',
                '  <locale android:name="es-US" />',
                '  <locale android:name="pt-BR" />',
                '</locale-config>',
                '',
            ].join('\n'),
        );
    });
});

// The app sets Android's per-app language (socio-147): MainActivity handles the change itself,
// so Android doesn't recreate it.
describe('MainActivity’s configChanges and the per-app language', () => {
    it('gain locale and layoutDirection beside what they list, each once', () => {
        expect(LOCALE_CONFIG_CHANGES).toEqual(['locale', 'layoutDirection']);
        expect(withLocaleConfigChanges('keyboard|keyboardHidden|orientation|screenSize|screenLayout|uiMode')).toBe(
            'keyboard|keyboardHidden|orientation|screenSize|screenLayout|uiMode|locale|layoutDirection',
        );
        expect(withLocaleConfigChanges('locale|uiMode')).toBe('locale|uiMode|layoutDirection');
        expect(withLocaleConfigChanges(undefined)).toBe('locale|layoutDirection');
        expect(withLocaleConfigChanges('')).toBe('locale|layoutDirection');
    });

    it('give Android only declared languages: en-XA goes as en-US', () => {
        for (const locale of Object.keys(LOCALES)) {
            for (const tag of androidAppLocales(locale)) {
                expect(APP_LOCALES, locale).toContain(tag);
            }
        }
        expect(androidAppLocales(PSEUDO_LOCALE)).toEqual(['en-US']);
    });
});
