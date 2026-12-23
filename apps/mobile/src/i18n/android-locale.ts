import { pickerLocale } from './picker-locale';

// Android's per-app language follows the app's own Language setting (socio-147), so what Android
// draws for the app, the date dialog above all (screens/dataset-date-field.tsx), speaks the app's
// language: a chosen language is set as the app's per-app language, and Match my device clears it.
// The native side is socio-device's `appLocales` and `setAppLocales` (its README.md); the binding
// is src/platform/locale.ts. No React Native, so tests/i18n runs it under Node.
//
// Once a per-app language is set, Android reports it as the app's languages (expo-localization's
// `getLocales()` too), so the device's languages are read from the phone's own list instead. A
// per-app language the app didn't set came from Android's Settings › Apps › Language: the
// person's, which still leads the device's languages, as it did before the app set any.

/** What Android holds, as socio-device's `appLocales()` reads it. */
export interface AndroidLocaleLists {
    /** The phone's languages, most preferred first, whatever the app's per-app language is. */
    readonly system: readonly string[];
    /** The app's per-app languages ([]: none, the phone's apply). */
    readonly app: readonly string[];
    /** What the app itself last set as its per-app languages ([]: nothing, or cleared). */
    readonly applied: readonly string[];
}

/** socio-device's two calls, as the binding passes them. */
export interface AndroidLocaleNative {
    appLocales(): AndroidLocaleLists;
    setAppLocales(tags: string[]): Promise<void>;
}

const sameTags = (a: readonly string[], b: readonly string[]) =>
    a.length === b.length && a.every((tag, index) => tag === b[index]);

/**
 * The per-app languages Android should hold for the app's chosen language: none for Match my device
 * (null), else the chosen one as the date picker reads it (`pickerLocale`): en-XA as en-US, since
 * Android has a pseudo-locale of its own under that tag that would turn every word it draws for the
 * app pseudo.
 */
export function androidAppLocales(chosen: string | null): string[] {
    return chosen === null ? [] : [pickerLocale(chosen)];
}

/** Whether the per-app languages are the person's, from Android's Settings, and not the app's own. */
export function setInAndroidSettings(lists: AndroidLocaleLists): boolean {
    return lists.app.length > 0 && !sameTags(lists.app, lists.applied);
}

/**
 * The device's languages as the app reads them on Android: the phone's, led by a per-app language
 * the person set in Android's Settings. One the app set itself is left out: it is the app's choice,
 * not the device's.
 */
export function androidDeviceLanguages(lists: AndroidLocaleLists): string[] {
    const tags = setInAndroidSettings(lists) ? [...lists.app, ...lists.system] : [...lists.system];
    return [...new Set(tags.filter((tag) => tag !== ''))];
}

/**
 * Sets Android's per-app languages to the app's chosen language, unless Android already holds
 * them as the app's own; with Match my device, a per-app language from Android's Settings stays.
 * A chosen language Android already holds from its Settings is set anyway, once, so the app owns
 * it and Match my device clears it later. Resolves to the languages it set, or null when it called
 * nothing.
 */
export async function followChosenLocale(native: AndroidLocaleNative, chosen: string | null): Promise<string[] | null> {
    const lists = native.appLocales();
    if (chosen === null && setInAndroidSettings(lists)) {
        return null;
    }
    const tags = androidAppLocales(chosen);
    if (sameTags(lists.app, tags) && (chosen === null || sameTags(lists.applied, tags))) {
        return null;
    }
    await native.setAppLocales(tags);
    return tags;
}
