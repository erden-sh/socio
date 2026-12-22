import { useContext } from 'react';

import { createI18n } from '@socio/i18n/create';
import ENGLISH from '@socio/i18n/locales/en-US/plugins.ui.json';
import { getI18n, I18nContext, useTranslation } from '@socio/i18n/react';
import { SOURCE_LOCALE } from '@socio/i18n/registry';

/** The calendar's and the editor's own words. */
export const PLUGIN_UI_NAMESPACE = 'plugins.ui';

type PluginUiT = ReturnType<typeof useTranslation<typeof PLUGIN_UI_NAMESPACE>>['t'];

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
 * `t` for this package's default words (`plugins.ui`). Inside the
 * workspace, under its i18next instance, they are in the reader's
 * language; until the namespace is in (it loads on demand), and in a
 * plugin's frame, which has no instance, they are the en-US source
 * strings. A caller's own label props still win over both.
 */
export function usePluginUiText(): PluginUiT {
    const context = useContext(I18nContext);
    const host = context?.i18n ?? getI18n();
    const { t, ready } = useTranslation(PLUGIN_UI_NAMESPACE, host ? undefined : { i18n: englishOnly() });
    return ready ? t : (englishOnly().getFixedT(SOURCE_LOCALE, PLUGIN_UI_NAMESPACE) as PluginUiT);
}
