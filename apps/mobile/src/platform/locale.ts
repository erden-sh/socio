import { getLocales } from 'expo-localization';

import type { LocaleStore } from '../i18n/app-locale';
import { createAppLocale } from '../i18n/app-locale';
import { APP_NAMESPACES, BUNDLED } from '../i18n/bundled';
import { appLocales } from '../i18n/choice';
import { createAppI18n } from '../i18n/instance';
import { say, type Translate, type Words } from '../i18n/words';

import { appState } from './app-state';

// The app's language, bound: the device's languages from expo-localization
// (`getLocales()`, which reads iOS's and Android 13's per-app language too),
// read at launch and again on each return to the foreground, since the
// person may change either in the phone's Settings meanwhile; the registry
// keeps what was resolved (migration 12) and launch loads it before the
// first frame (device-store.ts). The open workspace's preference comes from
// its shell row (screens/workspace-language.tsx). The supported locales are
// declared to both systems by plugins/locales.ts.

/** The device's languages, most preferred first. */
export function deviceLanguages(): string[] {
    try {
        return getLocales()
            .map((locale) => locale.languageTag)
            .filter((tag): tag is string => typeof tag === 'string' && tag !== '');
    } catch {
        return [];
    }
}

/** The locales this build may show (choice.ts): what a preference may name, and Settings' Language offers. */
export const APP_LOCALES = appLocales(BUNDLED, APP_NAMESPACES);

export const appLocale = createAppLocale(APP_LOCALES, (error) =>
    console.warn('[i18n] the language was not kept', error),
);

/** The app's i18next instance: the provider's (screens/i18n-root.tsx) and the server words' (server-words.ts). */
export const appI18n = createAppI18n(appLocale.get());

appLocale.subscribe(() => appI18n.setLanguage(appLocale.get()));

const translate: Translate = (key, options) => appI18n.i18n.t(key, options as never) as unknown as string;

/**
 * A line in the app's language now, outside a component: what the navigator's options say as they
 * render (the tabs' labels and their roots' titles, navigation/shell-tabs.tsx and tab-stack.tsx). A
 * component says lines with `useSay` (use-t.ts), which follows a language change by itself.
 */
export const sayNow = (line: Words): string => say(translate, line);

let following = false;

/** Loads the kept language before the first frame, then follows the device's on each return to the foreground. */
export async function loadAppLocale(store: LocaleStore): Promise<void> {
    await appLocale.load(store, deviceLanguages());
    appI18n.setLanguage(appLocale.get());
    if (!following) {
        following = true;
        appState.subscribe((state) => {
            if (state === 'active') {
                appLocale.setDevice(deviceLanguages());
            }
        });
    }
}
