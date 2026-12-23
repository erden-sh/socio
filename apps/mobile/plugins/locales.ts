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
//
// The app sets Android's per-app language itself (socio-147, src/i18n/android-locale.ts), so
// MainActivity declares it handles a change of locale and of layout direction (which a change of
// language can bring) itself: Android then doesn't recreate the activity, which would drop unsent
// text and could bring up the app lock.

export const APP_LOCALES = ['en-US', 'es-419', 'es-US', 'pt-BR'] as const;

export const LOCALES_CONFIG = 'locales_config';

/** What MainActivity's `android:configChanges` gains, beside Expo's own. */
export const LOCALE_CONFIG_CHANGES = ['locale', 'layoutDirection'] as const;

/** `android:configChanges` with the locale's changes added to what it already lists, each once. */
export function withLocaleConfigChanges(configChanges: string | undefined): string {
    const listed = (configChanges ?? '').split('|').filter((change) => change !== '');
    return [...new Set([...listed, ...LOCALE_CONFIG_CHANGES])].join('|');
}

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
        const activity = AndroidConfig.Manifest.getMainActivityOrThrow(next.modResults);
        activity.$['android:configChanges'] = withLocaleConfigChanges(activity.$['android:configChanges']);
        return next;
    });
    return withResXml(withManifest, LOCALES_CONFIG, localesConfigXml());
};

export default withLocales;
