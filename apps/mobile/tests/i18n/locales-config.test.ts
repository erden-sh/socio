import { describe, expect, it } from 'vitest';

import { LOCALES, PSEUDO_LOCALE } from '@socio/i18n/registry';

import { APP_LOCALES, LOCALES_CONFIG, localesConfigXml } from '../../plugins/locales';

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
