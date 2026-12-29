import type { FlagDefinition, FlagEvaluation, FlagTargets } from '@socio/shared/flags';
import type { Role } from '@socio/shared/types';

import type { FlagLayers } from './contract.js';

/** Who a flag is evaluated for; a person the workspace doesn't know has no role. */
export interface FlagSubject {
    userId: string;
    role?: Role;
}

/** Whether a rule turns the flag on for this person, or for `anyone` at all. */
export const targets = (rule: FlagTargets, subject: FlagSubject | 'anyone') =>
    rule.enabled ||
    (subject === 'anyone'
        ? rule.roles.length > 0 || rule.people.length > 0
        : (!!subject.role && rule.roles.includes(subject.role)) || rule.people.includes(subject.userId));

/** Whether this deployment has the flag at all: a `dev` flag only an internal one (CB-503). */
export const available = (flag: Pick<FlagDefinition, 'stage'>, internal: boolean) => internal || flag.stage !== 'dev';

/** Why the workspace's admins can't set a flag (`workspaceBlocked`). */
export const NOT_IN_DEPLOYMENT = 'Not available in this deployment.';
export const SERVER_LOCKED = 'Set by this server’s configuration: admins can’t change it.';
export const NOT_IN_PLAN = 'Set by this server’s configuration: not part of this workspace’s plan.';

/** Each reason's error code, for the routes' answers (docs/I18N.md, "Error codes"). */
export const BLOCKED_CODES = {
    [NOT_IN_DEPLOYMENT]: 'flags.not_in_deployment',
    [SERVER_LOCKED]: 'flags.server_locked',
    [NOT_IN_PLAN]: 'flags.not_in_plan',
} as const satisfies Record<string, `flags.${string}`>;
export type FlagBlocked = keyof typeof BLOCKED_CODES;

/**
 * Why the workspace's admins can't set this flag, or null. This server's
 * configuration decides a locked server rule and what a plan leaves out;
 * Settings shows it read-only and names no role (CB-503). A `dev` flag in
 * a customer deployment isn't there at all.
 */
export function workspaceBlocked(
    flag: Pick<FlagDefinition, 'stage'>,
    layers: Pick<FlagLayers, 'instance' | 'tier'>,
    internal: boolean,
): FlagBlocked | null {
    if (!available(flag, internal)) {
        return NOT_IN_DEPLOYMENT;
    }
    if (layers.instance?.locked) {
        return SERVER_LOCKED;
    }
    if (layers.tier === false) {
        return NOT_IN_PLAN;
    }
    return null;
}

/**
 * A flag's value for one person (server-side only). First, a `dev` flag
 * in a customer deployment is off, whatever any layer says (CB-503). Then
 * each layer replaces the one before: default, env, instance rule, plan,
 * workspace rule. A locked instance rule and a plan that leaves the flag
 * out end it there. Nothing the person stores takes part (CB-503): only
 * this server's configuration and the workspace's admins decide who has a
 * flag, whatever its stage.
 */
export function evaluateFlag(
    flag: Pick<FlagDefinition, 'stage' | 'default'>,
    layers: FlagLayers,
    subject: FlagSubject | 'anyone',
    internal: boolean,
): FlagEvaluation {
    if (!available(flag, internal)) {
        return { enabled: false, source: 'deployment' };
    }
    let result: FlagEvaluation = { enabled: flag.default, source: 'default' };
    if (layers.env !== undefined) {
        result = { enabled: layers.env, source: 'env' };
    }
    if (layers.instance) {
        result = { enabled: targets(layers.instance, subject), source: 'instance' };
    }
    if (layers.instance?.locked) {
        return result;
    }
    if (layers.tier === false) {
        return { enabled: false, source: 'tier' };
    }
    if (layers.tier === true) {
        result = { enabled: true, source: 'tier' };
    }
    if (layers.workspace) {
        result = { enabled: targets(layers.workspace, subject), source: 'workspace' };
    }
    return result;
}
