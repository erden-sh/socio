import { useContext } from 'react';

import { createI18n } from '@socio/i18n/create';
import ENGLISH from '@socio/i18n/locales/en-US/plugin-ui.json';
import { getI18n, I18nContext, useTranslation } from '@socio/i18n/react';
import { SOURCE_LOCALE } from '@socio/i18n/registry';

/** The calendar's and the editor's own words. */
export const PLUGIN_UI_NAMESPACE = 'plugin-ui';

type PluginUiT = ReturnType<typeof useTranslation<typeof PLUGIN_UI_NAMESPACE>>['t'];

/** `t`'s plain call shape: a key and its options. */
type Say = (key: string, options?: Record<string, unknown>) => string;

/**
 * i18next's `t` call forms: (key), (key, options), (key, defaultValue)
 * and (key, defaultValue, options), as one key and its options.
 */
function asOptions(
    defaultOrOptions?: string | Record<string, unknown>,
    options?: Record<string, unknown>,
): Record<string, unknown> | undefined {
    if (typeof defaultOrOptions === 'string') {
        // As in i18next, an options default value wins over the argument.
        return { defaultValue: defaultOrOptions, ...options };
    }
    return defaultOrOptions ?? options;
}

let standalone: ReturnType<typeof createI18n> | undefined;

/**
 * An i18next instance of its own, with only the en-US source strings, for
 * a page with none: a plugin's frame. Made once, on first use, and never
 * set as react-i18next's global instance.
 */
function englishOnly() {
    standalone ??= createI18n({
        locale: SOURCE_LOCALE,
        resources: { [SOURCE_LOCALE]: { [PLUGIN_UI_NAMESPACE]: ENGLISH } },
        namespaces: [PLUGIN_UI_NAMESPACE],
        // React escapes.
        escapeValue: false,
        react: { useSuspense: false },
    });
    return standalone;
}

/**
 * `t` for this package's default words (`plugin-ui`). Inside the
 * workspace, under its i18next instance, they are in the reader's
 * language; until the namespace is in (it loads on demand), and in a
 * plugin's frame, which has no instance, they are the en-US source
 * strings. A key the instance has no words for, in any language it reads,
 * is said in en-US too, never shown as a key. A caller's own label props
 * still win over both.
 */
export function usePluginUiText(): PluginUiT {
    const context = useContext(I18nContext);
    const host = context?.i18n ?? getI18n();
    const { t, i18n, ready } = useTranslation(PLUGIN_UI_NAMESPACE, host ? undefined : { i18n: englishOnly() });
    const english = englishOnly().getFixedT(SOURCE_LOCALE, PLUGIN_UI_NAMESPACE) as unknown as Say;
    const words = t as unknown as Say;
    // Ready alone isn't enough: an instance with inline resources and no
    // backend (a plugin page's own) is ready without this namespace, and
    // a partial dictionary lacks some keys. Each key is asked for, with
    // its options, so a plural or context form counts. A caller's default
    // value is said only for a key en-US lacks too.
    const say = (
        key: string,
        defaultOrOptions?: string | Record<string, unknown>,
        more?: Record<string, unknown>,
    ): string => {
        const options = asOptions(defaultOrOptions, more);
        return ready && i18n.exists(key, { ...options, ns: PLUGIN_UI_NAMESPACE })
            ? words(key, options)
            : english(key, options);
    };
    return say as unknown as PluginUiT;
}
