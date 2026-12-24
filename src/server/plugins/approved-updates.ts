/**
 * The plugins tick's approved updates (socio-146, socio-62): for every
 * installed plugin whose catalog file approves the update the catalog
 * offers, or that an admin set to install updates automatically, install
 * it through the same path as an admin's **Update** (the same review, an
 * acknowledgment of exactly its additions, the same audit line), or hold it
 * for a tap. A hold is audited and told to the admins once per approval and
 * revision, never on every tick, and is not retried until the approval or
 * the catalog changes (or an admin updates it).
 */
import { createHash } from 'node:crypto';

import { redactAppLog } from '@socio/foundation/apps/log-redact';
import {
    pluginUpdateAck,
    pluginUpdateAdditionLabel,
    type PluginUpdateAddition,
} from '@socio/shared/plugins/plugin-update';
import type { PluginManifest } from '@socio/shared/plugins/plugins';

import type { AuditShape } from '../workspace/contract.js';

import type { PluginService, UpdateGrant } from './service.js';
import {
    APPROVED_UPDATE_ACTOR,
    approvalFingerprint,
    approvalHoldText,
    autoUpdateActor,
    type ApprovalHoldReason,
    type PluginAdminNotice,
} from './update-approvals.js';

/** The audit: `auditOf` tells a hold once (the plugins tick always has it). */
type Audit = Pick<AuditShape, 'audit'> & Partial<Pick<AuditShape, 'auditOf'>>;

/** An adopted update, as `PluginService.updateFromCatalog` answers it. */
interface Adopted {
    from: string;
    to: string;
    previous?: PluginManifest;
    manifest: PluginManifest;
    acknowledged?: PluginUpdateAddition[];
    revision?: string;
}

const webhookPaths = (manifest: PluginManifest | undefined) =>
    (manifest?.webhooks ?? []).map((hook) => `${hook.method ?? 'POST'} ${hook.path}`).join(', ') || 'none';

/** Who approved an update, for its audit line: the catalog file and the approval's own words, or the setting and who set it. */
function grantText(grant: UpdateGrant) {
    if (grant.kind === 'setting') {
        return `the setting Install updates automatically, turned on by ${grant.setBy} at ${new Date(grant.setAt).toISOString()}`;
    }
    const { approval } = grant;
    return `site file ${approval.catalog}: ${approval.approvedBy}${approval.note ? ` (${approval.note})` : ''}`;
}

/** Who the audit names for an update the plugins tick installs or holds. */
const grantActor = (grant: UpdateGrant) =>
    grant.kind === 'setting' ? autoUpdateActor(grant.setBy) : APPROVED_UPDATE_ACTOR;

/**
 * The detail of an update's audit line (CB-370, CB-531): both versions, the
 * webhook paths before and after, the additions acknowledged by key and in
 * the review's words, and the new revision; for an update the plugins tick
 * installed, what allowed it (socio-146, socio-62).
 */
export function updateAuditDetail(updated: Adopted, grant?: UpdateGrant) {
    const acknowledged = updated.acknowledged?.length
        ? updated.acknowledged.map((addition) => `${addition.key} (${pluginUpdateAdditionLabel(addition)})`).join('; ')
        : 'nothing (it adds nothing)';
    return `from ${updated.from} to ${updated.to}; webhooks ${webhookPaths(updated.previous)} -> ${webhookPaths(updated.manifest)}; acknowledged ${acknowledged}; revision ${updated.revision}${
        grant ? `; approved by ${grantText(grant)}` : ''
    }`;
}

/** What marks a hold in the audit, so it is told once per approval (or setting) and revision. */
function holdMark(grant: UpdateGrant, from: string, to: string) {
    const what =
        grant.kind === 'site'
            ? `approval ${approvalFingerprint(grant.approval)}`
            : `setting ${createHash('sha256').update(`${grant.setBy} ${grant.setAt}`).digest('hex').slice(0, 16)}`;
    return `${what}; revision ${from} -> ${to}`;
}

/** The hold already audited for this approval and revision, with its reason, if any. */
function heldBefore(audit: Audit | undefined, id: string, mark: string) {
    const line = audit
        ?.auditOf?.('plugin', id)
        ?.findLast((entry) => entry.action === 'hold' && entry.detail?.includes(mark));
    if (!line) {
        return undefined;
    }
    return (/^held \(([a-z_]+)\)/.exec(line.detail ?? '')?.[1] ?? 'refused') as ApprovalHoldReason;
}

/**
 * The update's state for a plugin's page when the plugins tick may install
 * it (socio-146, socio-62): `pending` when it installs at the next check,
 * `held` (and why) when an admin's tap is needed; undefined when neither a
 * site-file approval nor the plugin's setting applies.
 */
export function approvalState(plugins: PluginService, id: string, audit?: Audit) {
    const approved = plugins.approvedUpdate(id);
    if (!approved) {
        return undefined;
    }
    const { grant, review, decision } = approved;
    const refused = heldBefore(audit, id, holdMark(grant, review.from, review.to));
    const reason = !decision.install ? decision.reason : refused;
    return {
        source: grant.kind,
        approvedBy: grant.kind === 'site' ? grant.approval.approvedBy : plugins.personName(grant.setBy),
        state: reason ? ('held' as const) : ('pending' as const),
        ...(reason ? { reason } : {}),
        ...(!decision.install && decision.missing ? { missing: decision.missing } : {}),
    };
}

/** What admins are told when an update the plugins tick may install is held for a tap: the English, and the same by key. */
export function heldNotice(
    id: string,
    name: string,
    version: string,
    reason: ApprovalHoldReason,
    missing: readonly string[] = [],
    error?: string,
    source: UpdateGrant['kind'] = 'site',
): PluginAdminNotice {
    const detail: Record<string, string> = {
        ...(missing.length ? { missing: missing.join(', ') } : {}),
        // The runtime's own English, kept as it is.
        ...(error ? { error } : {}),
    };
    const why = approvalHoldText(reason, missing, error);
    return {
        trigger: 'plugin_update_held',
        title: `${name} ${version} needs an admin`,
        message:
            source === 'site'
                ? `${name} ${version} is approved in the site file, but it wasn’t installed on its own: ${why} An admin can review it and press Update on its page.`
                : `${name} is set to install updates automatically, but ${version} wasn’t installed on its own: ${why} An admin can review it and press Update on its page.`,
        words: {
            title: { key: 'notifications:app.plugin.updateHeld.title', values: { plugin: name, version } },
            message: {
                key:
                    source === 'site'
                        ? 'notifications:app.plugin.updateHeld.message'
                        : 'notifications:app.plugin.updateHeld.messageAuto',
                values: {
                    plugin: name,
                    version,
                    reason: { key: `notifications:app.plugin.updateHeld.reason.${reason}`, values: detail },
                },
            },
        },
        path: `/settings/plugins/${id}`,
    };
}

/** What admins are told when the plugins tick installed an update: the English, and the same by key. */
export function installedNotice(
    id: string,
    name: string,
    from: string,
    to: string,
    approvedBy: string,
    source: UpdateGrant['kind'] = 'site',
): PluginAdminNotice {
    return {
        trigger: 'plugin_update_installed',
        title: `${name} updated to ${to}`,
        message:
            source === 'site'
                ? `${name} was updated from ${from} to ${to} on its own, as the site file approved (${approvedBy}).`
                : `${name} was updated from ${from} to ${to} on its own: ${approvedBy} set it to install updates automatically.`,
        words: {
            title: { key: 'notifications:app.plugin.updateInstalled.title', values: { plugin: name, version: to } },
            message: {
                key:
                    source === 'site'
                        ? 'notifications:app.plugin.updateInstalled.message'
                        : 'notifications:app.plugin.updateInstalled.messageAuto',
                values: { plugin: name, from, to, approvedBy },
            },
        },
        path: `/settings/plugins/${id}`,
    };
}

/** What admins are told when an admin turns automatic updates on or off (socio-62). */
export function autoUpdateNotice(id: string, name: string, on: boolean, person: string): PluginAdminNotice {
    return {
        trigger: 'plugin_auto_update_changed',
        title: `${name}: Install updates automatically is ${on ? 'on' : 'off'}`,
        message: on
            ? `${person} turned on Install updates automatically for ${name}. Its updates that add nothing now install on their own; others wait for Update unless the site file approves them.`
            : `${person} turned off Install updates automatically for ${name}. Its updates wait for Update again, unless the site file approves them.`,
        words: {
            title: { key: `notifications:app.plugin.autoUpdate.${on ? 'on' : 'off'}.title`, values: { plugin: name } },
            message: {
                key: `notifications:app.plugin.autoUpdate.${on ? 'on' : 'off'}.message`,
                values: { plugin: name, person },
            },
        },
        path: `/settings/plugins/${id}`,
    };
}

/** Why an update failed, for the audit and the notice: the error's own words, redacted. */
const failure = (error: unknown) =>
    error instanceof Error && error.message ? redactAppLog(error.message).slice(0, 300) : 'unknown error';

/** Codes that mean the install or the catalog changed meanwhile: the next check sees it again. */
const RACES = new Set(['plugins.update_unacknowledged', 'plugins.changed_while_updating', 'plugins.not_installed']);

/**
 * Installs every update the plugins tick may (a site-file approval,
 * socio-146; or the plugin's Install updates automatically, socio-62), and
 * holds the rest. On the leader only (the plugins tick); a second
 * runtime's update meanwhile is the same update, which `updateFromCatalog`
 * allows. Answers what it did, by plugin id.
 */
export async function runApprovedUpdates(
    plugins: PluginService,
    audit: Audit | undefined,
    log: (line: string) => void = () => {},
) {
    const done: Array<{ id: string; outcome: 'installed' | 'held'; reason?: ApprovalHoldReason }> = [];
    for (const row of plugins.list()) {
        const approved = plugins.approvedUpdate(row.id);
        if (!approved) {
            continue;
        }
        const { grant, review, decision, name, from } = approved;
        const actor = grantActor(grant);
        const by = grant.kind === 'site' ? grant.approval.approvedBy : plugins.personName(grant.setBy);
        const mark = holdMark(grant, review.from, review.to);
        if (heldBefore(audit, row.id, mark)) {
            continue;
        }
        const hold = (reason: ApprovalHoldReason, missing: readonly string[] = [], error?: string) => {
            const text = approvalHoldText(reason, missing, error);
            audit?.audit({
                actor,
                action: 'hold',
                targetKind: 'plugin',
                targetId: row.id,
                // The reason first, so any version label reads back (`heldBefore`).
                detail: `held (${reason}) ${review.version}: ${text} Approved by ${grantText(grant)}; ${mark}`,
            });
            log(`Plugins: held the update of ${row.id} to ${review.version}: ${text}`);
            // socio-173: the rollback's own notice already said it won't come back on its own.
            if (reason !== 'rolled_back') {
                void plugins.tellAdmins(heldNotice(row.id, name, review.version, reason, missing, error, grant.kind));
            }
            done.push({ id: row.id, outcome: 'held', reason });
        };
        if (!decision.install) {
            hold(decision.reason, decision.missing);
            continue;
        }
        let updated;
        try {
            updated = await plugins.updateFromCatalog(row.id, actor, {
                acknowledged: pluginUpdateAck(review),
                // Only over the revisions reviewed here, and never deleting a
                // setting saved meanwhile: the next check sees either again.
                unattended: true,
                how: grant.kind === 'site' ? 'site' : 'auto',
            });
        } catch (error) {
            const code = (error as { code?: unknown }).code;
            if (typeof code === 'string' && RACES.has(code)) {
                continue;
            }
            hold('refused', [], failure(error));
            continue;
        }
        if (!updated.changed) {
            continue;
        }
        audit?.audit({
            actor,
            action: 'update',
            targetKind: 'plugin',
            targetId: row.id,
            detail: updateAuditDetail(updated, grant),
        });
        void plugins.tellAdmins(installedNotice(row.id, name, from, updated.to, by, grant.kind));
        done.push({ id: row.id, outcome: 'installed' });
    }
    return done;
}
