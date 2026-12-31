import { useCallback } from 'react';

import { useTranslation } from '@socio/i18n/react';
import { parsePluginScope, pluginScopeLabel } from '@socio/shared/plugins/plugins';

import { useFlag } from '../shell/flags';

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

/** What these say where the person has metrics: the same scopes reach those too. */
export const METRIC_SCOPE_KEYS = {
    'data:read': 'settings.shared:agents.scopes.data-read-metrics',
    'dashboards:write': 'settings.shared:agents.scopes.dashboards-write-metrics',
} as const;

/**
 * A connected agent's scope in plain words, in the reader's language: the
 * built-in list (`SCOPE_KEYS`, with metrics for who has them), then the labels the server sent (a plugin's
 * own scopes, named after the plugin), then words made from a per-plugin
 * scope's id (`plugins:social-strategy:write`). Needs `settings.shared`.
 */
export function useScopeLabel() {
    const { t } = useTranslation(['settings.shared']);
    // Dashboards they have too: without them, neither scope is there to grant (`AGENT_SCOPE_FLAGS`).
    const metrics = useFlag('metrics');
    return useCallback(
        (scope: string, labels?: Readonly<Record<string, string>>) => {
            if (metrics && Object.hasOwn(METRIC_SCOPE_KEYS, scope)) {
                return t(METRIC_SCOPE_KEYS[scope as keyof typeof METRIC_SCOPE_KEYS]);
            }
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
        [t, metrics],
    );
}
