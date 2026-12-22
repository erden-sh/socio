import { useCallback } from 'react';

import { useTranslation } from '@socio/i18n/react';
import { parsePluginScope, pluginScopeLabel } from '@socio/shared/plugins/plugins';

/** The built-in scopes' words, in `settings.shared` (translated; one key per scope). */
export const SCOPE_KEYS = {
    'issues:read': 'settings.shared:agents.scopes.issues-read',
    'issues:write': 'settings.shared:agents.scopes.issues-write',
    'pages:read': 'settings.shared:agents.scopes.pages-read',
    'pages:write': 'settings.shared:agents.scopes.pages-write',
    'docs:read': 'settings.shared:agents.scopes.docs-read',
    'data:read': 'settings.shared:agents.scopes.data-read',
    'dashboards:write': 'settings.shared:agents.scopes.dashboards-write',
    'plugins:read': 'settings.shared:agents.scopes.plugins-read',
    'plugins:write': 'settings.shared:agents.scopes.plugins-write',
    offline_access: 'settings.shared:agents.scopes.offline-access',
} as const;

/**
 * A connected agent's scope in plain words, in the reader's language: the
 * built-in list (`SCOPE_KEYS`), then the labels the server sent (a plugin's
 * own scopes, named after the plugin), then words made from a per-plugin
 * scope's id (`plugins:social-strategy:write`). Needs `settings.shared`.
 */
export function useScopeLabel() {
    const { t } = useTranslation(['settings.shared']);
    return useCallback(
        (scope: string, labels?: Readonly<Record<string, string>>) => {
            if (Object.hasOwn(SCOPE_KEYS, scope)) {
                return t(SCOPE_KEYS[scope as keyof typeof SCOPE_KEYS]);
            }
            const known = labels?.[scope];
            if (known) {
                return known;
            }
            const plugin = parsePluginScope(scope);
            return plugin ? pluginScopeLabel(plugin.id, plugin.access) : scope;
        },
        [t],
    );
}
