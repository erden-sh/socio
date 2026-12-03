import type { ReactNode } from 'react';

import { I18nextProvider } from '@socio/i18n/react';

import { appI18n } from '../platform/locale';

// The app's words for every screen (src/i18n): the one i18next instance,
// already in the language launch loaded (platform/locale.ts), so the first
// frame draws in it. Screens take `t` from `useT()` (src/i18n/use-t.ts).

export function I18nRoot({ children }: { readonly children: ReactNode }) {
    return <I18nextProvider i18n={appI18n.i18n}>{children}</I18nextProvider>;
}
