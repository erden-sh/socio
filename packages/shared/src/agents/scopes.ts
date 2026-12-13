/**
 * Connected agents' scopes (CB-90): what a grant may reach. Moved from
 * `src/server/agents/actor.ts`, which re-exports them.
 */
import type { FlagKey } from '../flags.js';
import { parsePluginScope } from '../plugins/plugins.js';

/** What a grant may reach. Effective access is these ∩ the person's role. */
export const AGENT_SCOPES = [
    'issues:read',
    'issues:write',
    'pages:read',
    'pages:write',
    'docs:read',
    // Datasets and dashboards, read only (CB-452, decision 10): behind its flag (AGENT_SCOPE_FLAGS).
    'data:read',
    // Draft dashboards and views for the person to publish (CB-452 step 14, decision 9): behind the same flag.
    'dashboards:write',
    // Legacy plugin scopes (v0.22.0): the social planner's tools only
    // (LEGACY_SCOPE_PLUGINS). Every other plugin has its own scopes,
    // `plugins:<id>:read|write` (isGrantableScope).
    'plugins:read',
    'plugins:write',
] as const;
export type AgentScope = (typeof AGENT_SCOPES)[number];

/**
 * Per-plugin scopes of plugins Socio removed: the calendar (CB-254). No
 * instance offers them any more: they are not advertised and the consent
 * screen drops them. Connected agents approved before the removal still
 * hold them, so the authorization server keeps them as scopes a client
 * registration may carry; otherwise refreshing the client's metadata
 * would drop them and every refresh of such a grant would fail with
 * `invalid_scope`. They grant nothing.
 */
export const RETIRED_PLUGIN_SCOPES: readonly string[] = ['plugins:calendar:read', 'plugins:calendar:write'];

/**
 * Scopes behind a flag while it is in development: a person may grant one,
 * and a connection uses it, only while its flag is on for them.
 */
export const AGENT_SCOPE_FLAGS: Partial<Record<AgentScope, FlagKey>> = {
    'data:read': 'dashboards',
    'dashboards:write': 'dashboards',
};

/** Whether a scope is usable now: it has no flag, or `enabled` says its flag is on (for the person asking). */
export function scopeFlagOn(scope: string, enabled: (flag: FlagKey) => boolean) {
    const flag = Object.hasOwn(AGENT_SCOPE_FLAGS, scope) ? AGENT_SCOPE_FLAGS[scope as AgentScope] : undefined;
    return !flag || enabled(flag);
}

/**
 * A scope a grant may hold: one of `AGENT_SCOPES`, or one plugin's own
 * (`plugins:<id>:read|write`, CB-254). The authorization server offers
 * only the per-plugin scopes of this instance's catalog; a tool still
 * needs its plugin installed and the person in its audience.
 */
export function isGrantableScope(scope: string) {
    return (AGENT_SCOPES as readonly string[]).includes(scope) || !!parsePluginScope(scope);
}
