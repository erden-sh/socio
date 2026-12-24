/**
 * Rollback (socio-173): the audit line and the admins' notices of an admin's
 * **Roll back**, and the plugins tick's automatic rollback of an update the
 * plugin's Install updates automatically installed when it isn't running at
 * the first full check at least 10 minutes later. An update the site file
 * approved only gets a notice. A rollback is never rolled back, and each
 * update is decided once. A second automatic rollback within 7 days turns
 * Install updates automatically off until an admin turns it on again.
 */
import { redactAppLog } from '@socio/foundation/apps/log-redact';
import { pluginUpdateAdditionLabel, type PluginRollbackReview } from '@socio/shared/plugins/plugin-update';

import type { AuditShape } from '../workspace/contract.js';

import { AUTO_ROLLBACK_STOP_WINDOW_MS, type HistoryRow } from './infra/history.js';
import { manifestRevision, type PluginService } from './service.js';
import type { PluginAdminNotice } from './update-approvals.js';

type Audit = Pick<AuditShape, 'audit'> & Partial<Pick<AuditShape, 'auditOf'>>;

/** Who the audit names for an automatic rollback. */
export const AUTO_ROLLBACK_ACTOR = 'system:plugin-auto-rollback';
/** The first full check this long after an update decides whether it runs. */
export const AUTO_ROLLBACK_GRACE_MS = 10 * 60_000;
/** The minute samples start this long after the update. */
export const AUTO_ROLLBACK_SAMPLE_AFTER_MS = 5 * 60_000;
/** Samples needed before a full check decides (a leader that just took over waits for its own). */
export const AUTO_ROLLBACK_SAMPLES = 3;
/** After this, an update that ran at its checks is no longer watched. */
export const AUTO_ROLLBACK_WINDOW_MS = 40 * 60_000;

/** Why an update that isn't running wasn't rolled back on its own. */
export type AutoRollbackHold =
    | 'site_file'
    | 'prior_not_running'
    | 'unlabeled'
    | 'changed'
    | 'needs_admin'
    | 'unavailable'
    | 'refused';

const HOLD_TEXT: Record<AutoRollbackHold, string> = {
    site_file: 'the site file approved it, so an admin decides.',
    prior_not_running: 'the version before it wasn’t running either.',
    unlabeled: 'the runtime can’t say which version it runs.',
    changed: 'its settings or state changed since it was installed.',
    needs_admin: 'going back needs an admin’s review.',
    unavailable: 'there is no earlier version it can go back to.',
    refused: 'going back failed: {{error}}.',
};

const holdText = (reason: AutoRollbackHold, error?: string) =>
    HOLD_TEXT[reason].replace('{{error}}', error ?? 'the runtime refused it');

const iso = (ms: number) => new Date(ms).toISOString();

/** The detail of a rollback's audit line: both versions with their images, why, what was acknowledged and deleted, the revisions. */
export function rollbackAuditDetail(
    done: { from: string; to: string; fromImage: string; toImage: string; review: PluginRollbackReview },
    why: string,
) {
    const { review } = done;
    const acknowledged = review.additions.length
        ? review.additions.map((addition) => `${addition.key} (${pluginUpdateAdditionLabel(addition)})`).join('; ')
        : 'nothing (it adds nothing)';
    return `rolled back from ${done.from} (${done.fromImage}) to ${done.to} (${done.toImage}); why: ${why}; acknowledged ${acknowledged}; settings deleted ${
        review.removedSettings.join(', ') || 'none'
    }; revision ${review.from} -> ${review.to}`;
}

/** What admins are told of a rollback: an admin's (`person`), or the plugins tick's. */
export function rolledBackNotice(
    id: string,
    name: string,
    from: string,
    to: string,
    person?: string,
): PluginAdminNotice {
    return {
        trigger: 'plugin_rolled_back',
        title: `${name} rolled back to ${to}`,
        message: person
            ? `${person} rolled ${name} back from ${from} to ${to}.`
            : `${name} ${from} wasn’t running after it was installed automatically, so it was rolled back to ${to}. ${from} won’t be installed on its own again; an admin can press Update on its page.`,
        words: {
            title: { key: 'notifications:app.plugin.rolledBack.title', values: { plugin: name, version: to } },
            message: person
                ? { key: 'notifications:app.plugin.rolledBack.message', values: { plugin: name, from, to, person } }
                : { key: 'notifications:app.plugin.rolledBack.messageAuto', values: { plugin: name, from, to } },
        },
        path: `/settings/plugins/${id}`,
    };
}

/** What admins are told when an update isn't running and wasn't rolled back on its own. */
export function notRunningNotice(
    id: string,
    name: string,
    version: string,
    reason: AutoRollbackHold,
    error?: string,
): PluginAdminNotice {
    const site = reason === 'site_file';
    return {
        trigger: 'plugin_update_not_running',
        title: `${name} ${version} isn’t running`,
        message: site
            ? `${name} ${version}, approved in the site file, isn’t running. An admin can check it and press Roll back on its page.`
            : `${name} ${version} was installed automatically but isn’t running, and it wasn’t rolled back on its own: ${holdText(reason, error)} An admin can check it on its page.`,
        words: {
            title: { key: 'notifications:app.plugin.notRunning.title', values: { plugin: name, version } },
            message: site
                ? { key: 'notifications:app.plugin.notRunning.messageSite', values: { plugin: name, version } }
                : {
                      key: 'notifications:app.plugin.notRunning.message',
                      values: {
                          plugin: name,
                          version,
                          reason: {
                              key: `notifications:app.plugin.notRunning.reason.${reason}`,
                              values: error ? { error } : {},
                          },
                      },
                  },
        },
        path: `/settings/plugins/${id}`,
    };
}

/** What admins are told when a second automatic rollback within 7 days turned Install updates automatically off. */
export function autoUpdateStoppedNotice(id: string, name: string): PluginAdminNotice {
    return {
        trigger: 'plugin_auto_update_stopped',
        title: `${name}: Install updates automatically is off`,
        message: `${name} was rolled back automatically twice within 7 days, so Install updates automatically was turned off. An admin can turn it on again on its page.`,
        words: {
            title: { key: 'notifications:app.plugin.autoUpdateStopped.title', values: { plugin: name } },
            message: { key: 'notifications:app.plugin.autoUpdateStopped.message', values: { plugin: name } },
        },
        path: `/settings/plugins/${id}`,
    };
}

/** The update the plugins tick watches for an install: its history row when it is an update the setting or the site file installed, still running as installed. */
function watched(plugins: PluginService, id: string, now: number) {
    const row = plugins.current(id);
    if (!row || row.mode !== 'service' || !row.enabled || !plugins.history.exists()) {
        return undefined;
    }
    const latest = plugins.history.latest(id, row.installedAt ?? 0);
    if (
        !latest ||
        (latest.how !== 'auto' && latest.how !== 'site') ||
        latest.revision !== manifestRevision(row.manifest) ||
        now - latest.adoptedAt > AUTO_ROLLBACK_WINDOW_MS
    ) {
        return undefined;
    }
    return { row, latest };
}

/**
 * Every minute, on the leader: whether each watched update has a running
 * task, from 5 minutes after it was installed, so a full check never
 * decides on one sample.
 */
export async function sampleRollbackWindows(plugins: PluginService, now = Date.now()) {
    for (const install of plugins.list()) {
        const found = watched(plugins, install.id, now);
        if (!found || now - found.latest.adoptedAt < AUTO_ROLLBACK_SAMPLE_AFTER_MS) {
            continue;
        }
        const status = await plugins.status(install.id).catch(() => undefined);
        if (!status) {
            continue;
        }
        const seen = plugins.rollbackWatch.get(install.id);
        const watch = seen?.seq === found.latest.seq ? seen : { seq: found.latest.seq, samples: 0, sawRunning: false };
        watch.samples += 1;
        watch.sawRunning ||= status.running > 0;
        plugins.rollbackWatch.set(install.id, watch);
    }
}

/** The mark that tells an update's decision once, in the audit. */
const decisionMark = (latest: HistoryRow) => `history ${latest.seq}`;

function decidedBefore(audit: Audit | undefined, id: string, latest: HistoryRow) {
    const mark = decisionMark(latest);
    return !!audit
        ?.auditOf?.('plugin', id)
        ?.some(
            (line) =>
                line.action === 'hold' && line.detail?.startsWith('not rolled back') && line.detail.includes(mark),
        );
}

const failure = (error: unknown) =>
    error instanceof Error && error.message ? redactAppLog(error.message).slice(0, 300) : 'unknown error';

/**
 * After the full check (`reconcileAll`), on the leader: each watched
 * update at least 10 minutes old that isn't running (the runtime answered,
 * its service runs the installed revision, no task runs, and no minute
 * sample saw one) is rolled back when the setting installed it and it is
 * safe to, or told to the admins once otherwise.
 */
export async function runAutoRollbacks(
    plugins: PluginService,
    audit: Audit | undefined,
    now = Date.now(),
    log: (line: string) => void = () => {},
) {
    const done: Array<{ id: string; outcome: 'rolled_back' | 'told'; reason?: AutoRollbackHold }> = [];
    for (const install of plugins.list()) {
        const found = watched(plugins, install.id, now);
        if (!found || now - found.latest.adoptedAt < AUTO_ROLLBACK_GRACE_MS) {
            continue;
        }
        const { row, latest } = found;
        const id = row.id;
        if (decidedBefore(audit, id, latest) || plugins.rollbackWatch.get(id)?.decided) {
            continue;
        }
        const status = await plugins.status(id).catch(() => undefined);
        const watch = plugins.rollbackWatch.get(id);
        // Unknown (no answer, scaled to 0), running, or not yet sampled enough here: no decision now.
        if (!status || status.replicas === 0 || status.running > 0) {
            continue;
        }
        if (watch?.seq !== latest.seq || watch.samples < AUTO_ROLLBACK_SAMPLES || watch.sawRunning) {
            continue;
        }
        // Not yet on the installed revision: the reconcile is still at it.
        if (status.revision !== undefined && status.revision !== row.revision) {
            continue;
        }
        const name = row.manifest.name || id;
        const tell = (reason: AutoRollbackHold, error?: string) => {
            audit?.audit({
                actor: AUTO_ROLLBACK_ACTOR,
                action: 'hold',
                targetKind: 'plugin',
                targetId: id,
                detail: `not rolled back (${reason}) ${row.version}: it isn’t running, and ${holdText(reason, error)} ${decisionMark(latest)}`,
            });
            log(`Plugins: ${id} ${row.version} isn't running; not rolled back (${reason}).`);
            void plugins.tellAdmins(notRunningNotice(id, name, row.version, reason, error));
            if (watch) {
                watch.decided = true;
            }
            done.push({ id, outcome: 'told', reason });
        };
        if (latest.how === 'site') {
            tell('site_file');
            continue;
        }
        if (status.revision === undefined) {
            tell('unlabeled');
            continue;
        }
        if (latest.priorRunning !== 1) {
            tell('prior_not_running');
            continue;
        }
        if (plugins.installChangedAt(id) !== latest.adoptedAt) {
            tell('changed');
            continue;
        }
        const plan = plugins.rollbackPlan(id);
        if (!plan || 'unavailable' in plan) {
            tell('unavailable');
            continue;
        }
        const { review } = plan;
        const additions = new Set(review.additions.map((addition) => addition.key));
        if (
            review.keys.some((key) => !additions.has(key)) ||
            review.additions.some((addition) => addition.kind === 'bridge-open-any-https')
        ) {
            tell('needs_admin');
            continue;
        }
        const why = `not running at the full check at ${iso(now)}: 0 of ${status.replicas} tasks, none seen since ${iso(latest.adoptedAt + AUTO_ROLLBACK_SAMPLE_AFTER_MS)}`;
        let rolled;
        try {
            rolled = await plugins.rollback(id, AUTO_ROLLBACK_ACTOR, {
                acknowledged: { from: review.from, to: review.to, keys: review.keys },
                reason: why,
            });
        } catch (error) {
            tell('refused', failure(error));
            continue;
        }
        plugins.rollbackWatch.delete(id);
        audit?.audit({
            actor: AUTO_ROLLBACK_ACTOR,
            action: 'rollback',
            targetKind: 'plugin',
            targetId: id,
            detail: rollbackAuditDetail(rolled, why),
        });
        log(`Plugins: rolled ${id} back from ${rolled.from} to ${rolled.to}: ${why}.`);
        void plugins.tellAdmins(rolledBackNotice(id, name, rolled.from, rolled.to));
        done.push({ id, outcome: 'rolled_back' });
        await stopAfterRepeat(plugins, audit, id, name, row.installedAt ?? 0, log);
    }
    return done;
}

/**
 * The 7-day guard: when this automatic rollback is the second within 7
 * days (inclusive) of the same install, Install updates automatically is
 * turned off until an admin turns it on again, audited and told.
 */
async function stopAfterRepeat(
    plugins: PluginService,
    audit: Audit | undefined,
    id: string,
    name: string,
    installedAt: number,
    log: (line: string) => void,
) {
    const times = plugins.history.autoRollbacks(id, installedAt);
    const last = times.at(-1);
    const before = times.at(-2);
    if (last === undefined || before === undefined || last - before > AUTO_ROLLBACK_STOP_WINDOW_MS) {
        return;
    }
    const reason = `rolled back automatically twice within 7 days (${iso(before)}, ${iso(last)})`;
    const changed = await plugins.setAutoUpdate(id, false, AUTO_ROLLBACK_ACTOR).catch(() => ({ changed: false }));
    if (!changed.changed) {
        return;
    }
    await plugins.history.setStop(id, last, reason);
    audit?.audit({
        actor: AUTO_ROLLBACK_ACTOR,
        action: 'update',
        targetKind: 'plugin_update_policy',
        targetId: id,
        detail: `install updates automatically off: ${reason}`,
    });
    log(`Plugins: ${id} no longer installs updates on its own: ${reason}.`);
    void plugins.tellAdmins(autoUpdateStoppedNotice(id, name));
}
