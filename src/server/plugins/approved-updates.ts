/**
 * The plugins tick's approved updates (socio-146): for every installed
 * plugin whose catalog file approves the update the catalog offers, install
 * it through the same path as an admin's **Update** (the same review, an
 * acknowledgment of exactly its additions, the same audit line), or hold it
 * for a tap. A hold is audited and told to the admins once per approval and
 * revision, never on every tick, and is not retried until the approval or
 * the catalog changes (or an admin updates it).
 */
import { redactAppLog } from '@socio/foundation/apps/log-redact';
import {
    pluginUpdateAck,
    pluginUpdateAdditionLabel,
    type PluginUpdateAddition,
} from '@socio/shared/plugins/plugin-update';
import type { PluginManifest } from '@socio/shared/plugins/plugins';

import type { AuditShape } from '../workspace/contract.js';

import type { PluginService } from './service.js';
import {
    APPROVED_UPDATE_ACTOR,
    approvalFingerprint,
    approvalHoldText,
    type ApprovalHoldReason,
    type FileUpdateApproval,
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

/** Who approved an update, for its audit line: the catalog file and the approval's own words. */
const approvedByText = (approval: FileUpdateApproval) =>
    `site file ${approval.catalog}: ${approval.approvedBy}${approval.note ? ` (${approval.note})` : ''}`;

/**
 * The detail of an update's audit line (CB-370, CB-531): both versions, the
 * webhook paths before and after, the additions acknowledged by key and in
 * the review's words, and the new revision; for an approved update, who
 * approved it (socio-146).
 */
export function updateAuditDetail(updated: Adopted, approval?: FileUpdateApproval) {
    const acknowledged = updated.acknowledged?.length
        ? updated.acknowledged.map((addition) => `${addition.key} (${pluginUpdateAdditionLabel(addition)})`).join('; ')
        : 'nothing (it adds nothing)';
    return `from ${updated.from} to ${updated.to}; webhooks ${webhookPaths(updated.previous)} -> ${webhookPaths(updated.manifest)}; acknowledged ${acknowledged}; revision ${updated.revision}${
        approval ? `; approved by ${approvedByText(approval)}` : ''
    }`;
}

/** What marks a hold in the audit, so it is told once per approval and revision. */
const holdMark = (approval: FileUpdateApproval, from: string, to: string) =>
    `approval ${approvalFingerprint(approval)}; revision ${from} -> ${to}`;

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
 * The approved update's state for a plugin's page (socio-146): `pending`
 * when the plugins tick installs it at its next check, `held` (and why)
 * when an admin's tap is needed; undefined when no catalog file approves
 * the update offered.
 */
export function approvalState(plugins: PluginService, id: string, audit?: Audit) {
    const approved = plugins.approvedUpdate(id);
    if (!approved) {
        return undefined;
    }
    const { approval, review, decision } = approved;
    const refused = heldBefore(audit, id, holdMark(approval, review.from, review.to));
    const reason = !decision.install ? decision.reason : refused;
    return {
        approvedBy: approval.approvedBy,
        state: reason ? ('held' as const) : ('pending' as const),
        ...(reason ? { reason } : {}),
        ...(!decision.install && decision.missing ? { missing: decision.missing } : {}),
    };
}

/** What admins are told when an approved update is held for a tap: the English, and the same by key. */
export function heldNotice(
    id: string,
    name: string,
    version: string,
    reason: ApprovalHoldReason,
    missing: readonly string[] = [],
    error?: string,
): PluginAdminNotice {
    const detail: Record<string, string> = {
        ...(missing.length ? { missing: missing.join(', ') } : {}),
        // The runtime's own English, kept as it is.
        ...(error ? { error } : {}),
    };
    return {
        trigger: 'plugin_update_held',
        title: `${name} ${version} needs an admin`,
        message: `${name} ${version} is approved in the site file, but it wasn’t installed on its own: ${approvalHoldText(reason, missing, error)} An admin can review it and press Update on its page.`,
        words: {
            title: { key: 'notifications:app.plugin.updateHeld.title', values: { plugin: name, version } },
            message: {
                key: 'notifications:app.plugin.updateHeld.message',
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

/** What admins are told when an approved update was installed: the English, and the same by key. */
export function installedNotice(
    id: string,
    name: string,
    from: string,
    to: string,
    approvedBy: string,
): PluginAdminNotice {
    return {
        trigger: 'plugin_update_installed',
        title: `${name} updated to ${to}`,
        message: `${name} was updated from ${from} to ${to} on its own, as the site file approved (${approvedBy}).`,
        words: {
            title: { key: 'notifications:app.plugin.updateInstalled.title', values: { plugin: name, version: to } },
            message: {
                key: 'notifications:app.plugin.updateInstalled.message',
                values: { plugin: name, from, to, approvedBy },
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
 * Installs every approved update the plugins tick may, and holds the rest
 * (socio-146). On the leader only (the plugins tick); a second runtime's
 * update meanwhile is the same update, which `updateFromCatalog` allows.
 * Answers what it did, by plugin id.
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
        const { approval, review, decision, name, from } = approved;
        const mark = holdMark(approval, review.from, review.to);
        if (heldBefore(audit, row.id, mark)) {
            continue;
        }
        const hold = (reason: ApprovalHoldReason, missing: readonly string[] = [], error?: string) => {
            const text = approvalHoldText(reason, missing, error);
            audit?.audit({
                actor: APPROVED_UPDATE_ACTOR,
                action: 'hold',
                targetKind: 'plugin',
                targetId: row.id,
                // The reason first, so any version label reads back (`heldBefore`).
                detail: `held (${reason}) ${review.version}: ${text} Approved by ${approvedByText(approval)}; ${mark}`,
            });
            log(`Plugins: held the approved update of ${row.id} to ${review.version}: ${text}`);
            void plugins.tellAdmins(heldNotice(row.id, name, review.version, reason, missing, error));
            done.push({ id: row.id, outcome: 'held', reason });
        };
        if (!decision.install) {
            hold(decision.reason, decision.missing);
            continue;
        }
        let updated;
        try {
            updated = await plugins.updateFromCatalog(row.id, APPROVED_UPDATE_ACTOR, {
                acknowledged: pluginUpdateAck(review),
                // Only over the revisions reviewed here, and never deleting a
                // setting saved meanwhile: the next check sees either again.
                unattended: true,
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
            actor: APPROVED_UPDATE_ACTOR,
            action: 'update',
            targetKind: 'plugin',
            targetId: row.id,
            detail: updateAuditDetail(updated, approval),
        });
        void plugins.tellAdmins(installedNotice(row.id, name, from, updated.to, approval.approvedBy));
        done.push({ id: row.id, outcome: 'installed' });
    }
    return done;
}
