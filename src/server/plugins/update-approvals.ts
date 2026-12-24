/**
 * Plugin updates the site file approves (socio-146): a `file:` catalog
 * document may list, next to its `plugins`, the updates an operator approved
 * for this instance, so the plugins tick installs them without an admin's
 * tap. Each approval names the plugin, the exact version and image digest,
 * the additions it acknowledges and who approved it. Only the operator's
 * own files approve: a URL catalog's or an admin catalog's approvals are
 * ignored, each with a catalog problem. Releases before this one read only
 * `plugins` and ignore the key.
 */
import { createHash } from 'node:crypto';

import { PINNED_IMAGE, PLUGIN_ID } from '@socio/shared/plugins/plugin-service';
import {
    PLUGIN_UPDATE_ACK_MAX,
    type PluginUpdateHoldReason,
    type PluginUpdateReview,
} from '@socio/shared/plugins/plugin-update';
import type { PluginManifest } from '@socio/shared/plugins/plugins';

import type { ServerNoticeWords } from '../notifications/contract.js';

/** A notice to every admin (`AdminNotices.notifyAdmins`): in English, and the same by key. */
export interface PluginAdminNotice {
    trigger: string;
    title: string;
    message: string;
    words?: ServerNoticeWords;
    path: string;
}

/** The key of a catalog document that holds its approved updates. */
export const APPROVED_UPDATES_KEY = 'approvedUpdates';

/** Who the audit names for an update the plugins tick installs. */
export const APPROVED_UPDATE_ACTOR = 'system:plugin-updates';

/** The most approvals one catalog file may hold. */
export const APPROVED_UPDATES_MAX = 100;

const TEXT_MAX = 200;
const KEYS = ['id', 'version', 'image', 'acknowledged', 'approvedBy', 'note'];

/** One approved update, as a catalog file writes it. */
export interface PluginUpdateApproval {
    id: string;
    version: string;
    /** The exact image, pinned by digest (`name@sha256:<64 hex>`). */
    image: string;
    /** The addition keys (`PluginUpdateAddition.key`) it acknowledges. */
    acknowledged: string[];
    /** Who approved it, in their words ("owner in chat 2026-12-24"): copied into the audit. */
    approvedBy: string;
    note?: string;
}

/** An approval and where it was read. */
export interface FileUpdateApproval extends PluginUpdateApproval {
    /** The catalog's id in `PluginCatalogs` (`env-<n>`). */
    catalogId: string;
    /** The catalog file's path. */
    catalog: string;
    /** Its place in `approvedUpdates`, from 1. */
    entry: number;
}

/** An approval this build doesn't accept, and why, in English. */
export interface ApprovalProblem {
    entry: number;
    id?: string;
    reason: string;
}

/** Plain one-line text, at most 200 characters, with no control characters. */
const plainText = (value: unknown): value is string =>
    typeof value === 'string' &&
    value.trim().length > 0 &&
    value.length <= TEXT_MAX &&
    // oxlint-disable-next-line no-control-regex -- refusing control characters is the point
    !/[\u0000-\u001f\u007f]/.test(value);

/**
 * A catalog document's `approvedUpdates`: the well-formed approvals, and a
 * problem for each one that isn't. An approval repeated for the same plugin
 * and version is a problem, and only the first one counts.
 */
export function parseUpdateApprovals(value: unknown): {
    /** With each one's place in `approvedUpdates`, from 1 (malformed ones keep their numbers). */
    approvals: Array<PluginUpdateApproval & { entry: number }>;
    problems: ApprovalProblem[];
} {
    const approvals: Array<PluginUpdateApproval & { entry: number }> = [];
    const problems: ApprovalProblem[] = [];
    if (value === undefined) {
        return { approvals, problems };
    }
    if (!Array.isArray(value)) {
        return { approvals, problems: [{ entry: 0, reason: `${APPROVED_UPDATES_KEY} must be a list.` }] };
    }
    const seen = new Set<string>();
    value.forEach((item: unknown, index) => {
        const entry = index + 1;
        if (index >= APPROVED_UPDATES_MAX) {
            problems.push({ entry, reason: `At most ${APPROVED_UPDATES_MAX} approved updates are read.` });
            return;
        }
        const row = item && typeof item === 'object' && !Array.isArray(item) ? (item as Record<string, unknown>) : {};
        const id = typeof row.id === 'string' && PLUGIN_ID.test(row.id) ? row.id : undefined;
        const fail = (reason: string) => problems.push({ entry, ...(id ? { id } : {}), reason });
        const unknown = Object.keys(row).filter((key) => !KEYS.includes(key));
        if (unknown.length) {
            return fail(`Approved update ${entry} has fields this build doesn't know: ${unknown.join(', ')}.`);
        }
        if (!id) {
            return fail(`Approved update ${entry} needs a plugin id.`);
        }
        if (!plainText(row.version)) {
            return fail(`Approved update ${entry} (${id}) needs the version it approves.`);
        }
        if (typeof row.image !== 'string' || !PINNED_IMAGE.test(row.image)) {
            return fail(`Approved update ${entry} (${id}) needs its image pinned by digest (name@sha256:…).`);
        }
        if (!plainText(row.approvedBy)) {
            return fail(`Approved update ${entry} (${id}) needs approvedBy: who approved it.`);
        }
        if (row.note !== undefined && !plainText(row.note)) {
            return fail(`Approved update ${entry} (${id}) has a note that isn't plain one-line text.`);
        }
        const acknowledged = row.acknowledged ?? [];
        if (
            !Array.isArray(acknowledged) ||
            acknowledged.length > PLUGIN_UPDATE_ACK_MAX ||
            !acknowledged.every((key) => typeof key === 'string' && key.length > 0 && key.length <= 1000)
        ) {
            return fail(
                `Approved update ${entry} (${id}) has an acknowledged list that isn't a list of addition keys.`,
            );
        }
        const key = `${id}@${row.version}`;
        if (seen.has(key)) {
            return fail(`Approved update ${entry} repeats ${id} ${row.version}; the first one counts.`);
        }
        seen.add(key);
        approvals.push({
            id,
            version: row.version,
            image: row.image,
            acknowledged: [...(acknowledged as string[])],
            approvedBy: row.approvedBy.trim(),
            ...(row.note !== undefined ? { note: (row.note as string).trim() } : {}),
            entry,
        });
    });
    return { approvals, problems };
}

/**
 * The registries only our own release workflows publish plugin images to:
 * erden-sh's GitHub packages (Socio's release workflows) and dcr.erden.sh
 * (erden-sh/socio-plugins' factory-image workflow). Compiled in, so no
 * site file, setting or manifest can widen it. Compared lowercased, with
 * the trailing slash, so `ghcr.io/erden-sh-other/` never matches.
 */
export const FIRST_PARTY_PLUGIN_IMAGES: readonly string[] = ['ghcr.io/erden-sh/', 'dcr.erden.sh/'];

/** Whether `image` is pinned by digest under a first-party registry. */
export function isFirstPartyPluginImage(image: string | undefined) {
    if (!image || !PINNED_IMAGE.test(image)) {
        return false;
    }
    const lower = image.toLowerCase();
    return FIRST_PARTY_PLUGIN_IMAGES.some((prefix) => lower.startsWith(prefix));
}

/**
 * The one place that says whether a site file may approve what an update
 * adds (socio-146): only for our own plugins, where both the installed and
 * the new image are pinned by digest under a first-party registry. A
 * third-party plugin's additions always need an admin's tap; an update of
 * one that adds nothing may still be approved.
 */
export function siteFileMayApproveAdditions(installed: PluginManifest, next: PluginManifest) {
    return isFirstPartyPluginImage(installed.service?.image) && isFirstPartyPluginImage(next.service?.image);
}

/** Why an approved update wasn't installed on its own. */
export type ApprovalHoldReason = PluginUpdateHoldReason;

/** What `approvalDecision` answers: install it, or hold it for a tap and why. */
export type ApprovalDecision =
    | { install: true }
    | { install: false; reason: ApprovalHoldReason; missing?: string[]; error?: string };

const RELEASE = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/;

/** Whether version `next` is above `installed`, both `MAJOR.MINOR.PATCH`; false when either isn't. */
export function isNewerVersion(next: string, installed: string) {
    if (!RELEASE.test(next) || !RELEASE.test(installed)) {
        return false;
    }
    const a = next.split('.').map(Number);
    const b = installed.split('.').map(Number);
    for (let i = 0; i < 3; i++) {
        if (a[i] !== b[i]) {
            return a[i]! > b[i]!;
        }
    }
    return false;
}

/**
 * Whether the plugins tick installs `next` over `installed` on the strength
 * of `approval` (for `next.id` and `next.version`). Never on its own: a
 * different image, a version that isn't newer (a replayed approval), an
 * update that deletes stored settings or adds `bridge.openAnyHttps`, a
 * third-party plugin's additions, or an addition the approval doesn't list.
 */
export function approvalDecision(
    approval: PluginUpdateApproval,
    installed: PluginManifest,
    next: PluginManifest,
    review: Pick<PluginUpdateReview, 'additions' | 'removedSettings' | 'addsOpenAnyHttps'>,
): ApprovalDecision {
    if (approval.image !== next.service?.image) {
        return { install: false, reason: 'image_mismatch' };
    }
    if (!isNewerVersion(next.version, installed.version)) {
        return { install: false, reason: 'not_newer' };
    }
    if (review.removedSettings.length) {
        return { install: false, reason: 'removes_settings' };
    }
    if (review.addsOpenAnyHttps) {
        return { install: false, reason: 'open_any_https' };
    }
    if (review.additions.length && !siteFileMayApproveAdditions(installed, next)) {
        return { install: false, reason: 'third_party_additions' };
    }
    const listed = new Set(approval.acknowledged);
    const missing = review.additions.map((addition) => addition.key).filter((key) => !listed.has(key));
    if (missing.length) {
        return { install: false, reason: 'not_acknowledged', missing };
    }
    return { install: true };
}

/** Who the audit names for an update the setting installs (socio-62): the setting, and who turned it on. */
export const autoUpdateActor = (setBy: string) => `system:plugin-auto-update:${setBy}`;

/**
 * Whether the plugins tick installs `next` over `installed` because the
 * plugin is set to install updates automatically (socio-62). Only an update
 * that adds nothing, from an image pinned by digest, to a newer version;
 * never one that deletes stored settings. Anything more waits for a tap
 * (or a site-file approval, which is checked first).
 */
export function autoUpdateDecision(
    installed: PluginManifest,
    next: PluginManifest,
    review: Pick<PluginUpdateReview, 'additions' | 'removedSettings' | 'addsOpenAnyHttps'>,
): ApprovalDecision {
    if (!next.service?.image || !PINNED_IMAGE.test(next.service.image)) {
        return { install: false, reason: 'not_digest' };
    }
    if (!isNewerVersion(next.version, installed.version)) {
        return { install: false, reason: 'not_newer' };
    }
    if (review.removedSettings.length) {
        return { install: false, reason: 'removes_settings' };
    }
    if (review.addsOpenAnyHttps) {
        return { install: false, reason: 'open_any_https' };
    }
    if (review.additions.length) {
        return { install: false, reason: 'adds_access' };
    }
    return { install: true };
}

/** A short fingerprint of an approval, so a hold is told once per approval and revision. */
export const approvalFingerprint = (approval: PluginUpdateApproval) =>
    createHash('sha256')
        .update(
            JSON.stringify([
                approval.id,
                approval.version,
                approval.image,
                [...approval.acknowledged].sort(),
                approval.approvedBy,
                approval.note ?? '',
            ]),
        )
        .digest('hex')
        .slice(0, 16);

/** A hold's reason in English, for the audit, the log and a notice's fallback. */
export function approvalHoldText(reason: ApprovalHoldReason, missing: readonly string[] = [], error?: string) {
    switch (reason) {
        case 'image_mismatch':
            return 'the catalog’s image isn’t the one the approval names.';
        case 'not_newer':
            return 'it isn’t newer than the installed version.';
        case 'removes_settings':
            return 'it deletes stored settings, which only an admin may confirm.';
        case 'open_any_https':
            return 'it lets the plugin open any https address, which only an admin may confirm.';
        case 'third_party_additions':
            return 'it adds access, and only an admin may approve that for a plugin from another publisher.';
        case 'not_acknowledged':
            return `it adds what the approval doesn’t list: ${missing.join(', ')}.`;
        case 'refused':
            return `installing it failed: ${error ?? 'the runtime refused it'}.`;
        case 'not_digest':
            return 'its image isn’t pinned by digest.';
        case 'adds_access':
            return 'it adds access, which only an admin may confirm.';
        case 'rolled_back':
            return 'this install was rolled back from it, so only an admin installs it again.';
    }
}
