import { useTranslation } from '@socio/i18n/react';

import { APP_NAMESPACES } from './bundled';

/**
 * The app's `t`, for a component: `const t = useT()`, then
 * `t('common:product')`. Always from this hook, at each render, never kept
 * outside one: it follows a language change, and the React Compiler keeps
 * any `t` a memoized value captured. Keys name their namespace
 * (`ns:key`); `namespaces` defaults to every app namespace.
 */
export function useT(namespaces: readonly string[] = APP_NAMESPACES) {
    return useTranslation([...namespaces]).t;
}
