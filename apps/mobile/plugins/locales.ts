import { AndroidConfig, type ConfigPlugin, withAndroidManifest, withInfoPlist } from 'expo/config-plugins';

import { withResXml } from './res-xml.ts';

// The languages the app declares to each system (docs/I18N.md), so iOS's and
// Android 13's per-app language settings offer them and expo-localization's
// `getLocales()` reads the choice (src/platform/locale.ts):
// - iOS: CFBundleLocalizations in Info.plist.
// - Android: `res/xml/locales_config.xml`, which the application's
//   `android:localeConfig` names.
// Socio's registered locales, the pseudo-locale left out
// (packages/i18n/src/registry.ts; tests/i18n/locales-config.test.ts holds the
// two lists together). expo-localization's own plugin isn't used: it also
// limits Android's resources to these languages (`resourceConfigurations`),
// which would drop the system's and libraries' words in every other one, and
// it sets RTL support.

export const APP_LOCALES = ['en-US', 'es-419', 'es-US', 'pt-BR'] as const;

export const LOCALES_CONFIG = 'locales_config';

/** `res/xml/locales_config.xml`: Android's list of the app's languages. */
export function localesConfigXml(locales: readonly string[] = APP_LOCALES): string {
    return [
        '<?xml version="1.0" encoding="utf-8"?>',
        '<locale-config xmlns:android="http://schemas.android.com/apk/res/android">',
        ...locales.map((locale) => `  <locale android:name="${locale}" />`),
        '</locale-config>',
        '',
    ].join('\n');
}

const withLocales: ConfigPlugin = (config) => {
    const withIos = withInfoPlist(config, (next) => {
        next.modResults.CFBundleLocalizations = [...APP_LOCALES];
        return next;
    });
    const withManifest = withAndroidManifest(withIos, (next) => {
        const application = AndroidConfig.Manifest.getMainApplicationOrThrow(next.modResults);
        application.$['android:localeConfig'] = `@xml/${LOCALES_CONFIG}`;
        return next;
    });
    return withResXml(withManifest, LOCALES_CONFIG, localesConfigXml());
};

export default withLocales;
