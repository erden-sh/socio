import type { DatabaseSync } from 'node:sqlite';

import { transaction } from '@socio/data/open';
import { redactAppLog } from '@socio/foundation/apps/log-redact';
import {
    PLUGIN_JOB_DROP_AFTER_MS,
    PLUGIN_JOB_REASON_MAX,
    PLUGIN_JOB_REPORTS_PER_MINUTE,
    PLUGIN_JOBS_MAX,
    pluginJobStaleAfterMs,
    pluginJobView,
    type PluginJobRecord,
    type PluginJobView,
} from '@socio/shared/plugins/plugin-jobs';

import type { ServerNoticeWords } from '../notifications/contract.js';

import { SqlitePluginJobs, type PluginJobNoticeRecord } from './infra/jobs.js';

const MINUTE = 60_000;
const DAY = 24 * 3_600_000;
/** How often the leader's plugins tick checks the jobs for notices. */
export const PLUGIN_JOBS_CHECK_EVERY_MS = 5 * MINUTE;
/** At most one failing or stale notice per plugin a day: first, then reminders; a flap within a day is quiet. */
export const PLUGIN_JOB_NOTICE_EVERY_MS = DAY;

/** One report, as the route read it. */
export type PluginJobOutcome = { ok: true } | { ok: false; code: string; reason?: string };

export type PluginJobReportResult =
    | { ok: true }
    | { ok: false; status: 409; code: 'plugins.jobs_limit'; error: string; params: { max: number } }
    | {
          ok: false;
          status: 429;
          code: 'plugins.job_reports_limited';
          error: string;
          params: { max: number };
          retryAfterSeconds: number;
      };

/** A notice to a plugin's admins about its jobs (trigger `plugin_job`). */
export interface PluginJobNotice {
    id: string;
    kind: 'failing' | 'stale' | 'both' | 'recovered';
    reminder: boolean;
    /** In English; `words` the same by key, written in each admin's language. */
    title: string;
    message: string;
    words: ServerNoticeWords;
    path: string;
}

/** How a notice went (`AdminNotices.deliverToAdmins`): `reached`, the admins it actually reached (CB-644). */
export interface PluginJobDelivery {
    sent: number;
    failed: number;
    reached: number;
}

/** An installed plugin, as the checks name it. */
export interface PluginJobOwner {
    id: string;
    name: string;
}

const URL_LIKE = /(?<![A-Za-z0-9+.-])[a-z][a-z0-9+.-]{1,15}:\/\/[^\s"'<>]{1,2048}/gi;
const EMAIL = /(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63}){1,8}/g;
/** An absolute path: `/x`, `/x/y`, `~/x` or `C:\x`, at the start or after a space, quote, bracket or `=`. */
const PATH = /(^|[\s("'=[])(?:~|[A-Za-z]:)?[\\/][\w.@~-]{1,255}(?:[\\/][\w.@~-]{0,255}){0,64}/g;
/** A run of 20 or more key-like characters that mixes letters and digits: a token, a key, a hash. */
const TOKEN_LIKE = /(?<![A-Za-z0-9+/_=-])[A-Za-z0-9+/_=-]{20,512}(?![A-Za-z0-9+/_=-])/g;
const mixed = (run: string) => /\d/.test(run) && /[A-Za-z]/.test(run);

/** A URL's host alone, without its credentials, path or query. */
function hostOf(url: string) {
    try {
        return new URL(url).host || '[url]';
    } catch {
        return '[url]';
    }
}

/**
 * A failure's reason as Socio keeps it (socio-157), for the plugin's page
 * only: control characters become spaces; credentials go as in app logs
 * (`redactAppLog`: known token shapes, `Bearer …`, `key=…`); then URLs
 * (down to their host), email addresses, absolute paths and token-like
 * strings are masked, spaces collapse and the text is cut to
 * `PLUGIN_JOB_REASON_MAX`. Undefined for anything but a string, or
 * nothing left. Every pass is linear in the (bounded) text.
 */
export function maskJobReason(value: unknown): string | undefined {
    if (typeof value !== 'string') {
        return undefined;
    }
    const text = redactAppLog(
        // oxlint-disable-next-line no-control-regex -- control characters are what it strips
        value.slice(0, 4 * PLUGIN_JOB_REASON_MAX).replace(/[\u0000-\u001f\u007f]/g, ' '),
    )
        .replace(URL_LIKE, (url) => hostOf(url))
        .replace(EMAIL, '[email]')
        .replace(PATH, '$1[path]')
        .replace(TOKEN_LIKE, (run) => (mixed(run) ? '[redacted]' : run))
        .replace(/\s+/g, ' ')
        .trim();
    if (!text) {
        return undefined;
    }
    return text.length > PLUGIN_JOB_REASON_MAX ? `${text.slice(0, PLUGIN_JOB_REASON_MAX - 1)}…` : text;
}

/**
 * A failing job as notices list it, its id with its code (`notion-sync
 * (unauthorized)` in English), by key so each language orders it; the id
 * and code are the plugin's own, never translated.
 */
const failingItem = (view: PluginJobView) =>
    view.code
        ? {
              english: `${view.job} (${view.code})`,
              words: { key: 'notifications:app.plugins.job.item', values: { job: view.job, code: view.code } } as const,
          }
        : { english: view.job, words: view.job };

/**
 * The notice about `plugin`'s jobs: `failing` (some job keeps failing),
 * `stale` (some job stopped reporting), `both`, or `recovered`. Names
 * jobs and codes only: a reason stays on the plugin's page, never in a
 * notice that leaves Socio.
 */
export function pluginJobNotice(
    plugin: PluginJobOwner,
    kind: PluginJobNotice['kind'],
    reminder: boolean,
    failing: readonly PluginJobView[] = [],
    stale: readonly PluginJobView[] = [],
): PluginJobNotice {
    const path = `/settings/plugins/${encodeURIComponent(plugin.id)}`;
    const name = plugin.name;
    const base = { id: plugin.id, kind, reminder, path };
    if (kind === 'recovered') {
        return {
            ...base,
            title: `Plugin jobs working again: ${name}`,
            message: `Every job of ${name} reports success again.`,
            words: {
                title: { key: 'notifications:app.plugins.job.recovered.title', values: { plugin: name } },
                message: { key: 'notifications:app.plugins.job.recovered.message', values: { plugin: name } },
            },
        };
    }
    const failingItems = failing.map(failingItem);
    const failingJobs = failingItems.map((item) => item.english);
    const failingWords = failingItems.map((item) => item.words);
    const staleJobs = stale.map((view) => view.job);
    const titleKind = kind === 'stale' ? 'stale' : 'failing';
    const titles = {
        failing: [`Plugin job failing: ${name}`, `Plugin job still failing: ${name}`],
        stale: [`Plugin job not running: ${name}`, `Plugin job still not running: ${name}`],
    } as const;
    const title = titles[titleKind][reminder ? 1 : 0];
    const titleWords = {
        key: `notifications:app.plugins.job.${titleKind}.${reminder ? 'reminder' : 'title'}`,
        values: { plugin: name },
    } as const;
    const list = (items: readonly string[]) => new Intl.ListFormat('en-US', { type: 'unit' }).format(items);
    const SEE = 'Open the plugin’s page for the reason. The plugin keeps running.';
    if (kind === 'failing') {
        const count = failingJobs.length;
        return {
            ...base,
            title,
            message:
                count === 1
                    ? `${name}’s job ${list(failingJobs)} keeps failing. ${SEE}`
                    : `${count} jobs of ${name} keep failing: ${list(failingJobs)}. ${SEE}`,
            words: {
                title: titleWords,
                message: {
                    key: 'notifications:app.plugins.job.failing.message',
                    values: { plugin: name, count, jobs: failingWords },
                },
            },
        };
    }
    if (kind === 'stale') {
        const count = staleJobs.length;
        const message =
            count === 1
                ? `${name}’s job ${list(staleJobs)} hasn’t reported for more than two of its intervals: it may have stopped running.`
                : `${count} jobs of ${name} haven’t reported for more than two of their intervals: ${list(staleJobs)}. They may have stopped running.`;
        return {
            ...base,
            title,
            message,
            words: {
                title: titleWords,
                message: {
                    key: 'notifications:app.plugins.job.stale.message',
                    values: { plugin: name, count, jobs: staleJobs },
                },
            },
        };
    }
    return {
        ...base,
        title,
        message: `${name} has jobs that keep failing (${list(failingJobs)}) and jobs that stopped reporting (${list(staleJobs)}). Open the plugin’s page for the details.`,
        words: {
            title: titleWords,
            message: {
                key: 'notifications:app.plugins.job.both.message',
                values: { plugin: name, failing: failingWords, stale: staleJobs },
            },
        },
    };
}

/**
 * Where one plugin's notice goes next, from its jobs' views and its
 * record: the notice owed now (if any), and the record once it is
 * delivered. Pure.
 *
 * - A problem (a failing or stale job) that wasn't open: the first
 *   notice; but within a day of the last one (it recovered and came back)
 *   it opens quietly, and the reminder comes a day after that last one.
 * - While it stays open: a reminder at most once a day.
 * - Every job fine again: `recovered`, only when a notice announced it.
 */
export function nextPluginJobNotice(
    plugin: PluginJobOwner,
    views: readonly PluginJobView[],
    record: PluginJobNoticeRecord,
    now: number,
): { notice?: PluginJobNotice; record: PluginJobNoticeRecord } {
    const failing = views.filter((view) => view.failing);
    const stale = views.filter((view) => view.stale && !view.failing);
    const bad = failing.length + stale.length > 0;
    if (!bad) {
        // Open until every job's last report succeeded: a job back from
        // silence with a failure (pending) hasn't recovered.
        if (!record.open || views.some((view) => view.streak > 0)) {
            return { record };
        }
        const after = { open: false, announced: false, noticedAt: record.noticedAt };
        return record.announced
            ? { notice: pluginJobNotice(plugin, 'recovered', false), record: after }
            : { record: after };
    }
    const kind = failing.length && stale.length ? 'both' : failing.length ? 'failing' : 'stale';
    const recent = record.noticedAt !== null && now - record.noticedAt < PLUGIN_JOB_NOTICE_EVERY_MS;
    if (recent) {
        return record.open ? { record } : { record: { ...record, open: true, announced: false } };
    }
    // Open but never announced (a quiet flap): its first notice is no reminder.
    const reminder = record.open && record.announced;
    return {
        notice: pluginJobNotice(plugin, kind, reminder, failing, stale),
        record: { open: true, announced: true, noticedAt: now },
    };
}

/**
 * Plugin job health (socio-157): what service plugins report of their own
 * jobs (`socio.jobs.report`), each job's state (`pluginJobView`), the
 * admins' notices (`check`, on the leader's plugins tick) and what
 * `/metrics` shows (`metrics`). Reports from any runtime land in the
 * shared database, each as one read-modify-write; the rate limit is this
 * process's.
 */
export class PluginJobs {
    private rows: SqlitePluginJobs;
    /** Each plugin's reports in the last minute, on this process. */
    private recent = new Map<string, number[]>();
    private checkedAt = 0;
    private deliver?: (notice: PluginJobNotice) => Promise<PluginJobDelivery>;

    constructor(
        private db: DatabaseSync,
        private hooks: {
            /** Installed plugins, with their names. */
            installed: () => readonly PluginJobOwner[];
            log: (line: string) => void;
        },
        private now: () => number = Date.now,
    ) {
        this.rows = new SqlitePluginJobs(db);
    }

    /** The admins' notices (`AdminNotices.deliverToAdmins`), bound once the platform has them. */
    useNotices(deliver: (notice: PluginJobNotice) => Promise<PluginJobDelivery>) {
        this.deliver = deliver;
    }

    /** Whether the store's tables are there (an older schema has none). */
    ready() {
        return this.rows.exists();
    }

    /** Counts one report against the plugin's minute; a refusal says when to try again. */
    private allow(pluginId: string, now: number): { ok: true } | { ok: false; retryAfterSeconds: number } {
        const within = (this.recent.get(pluginId) ?? []).filter((at) => now - at < MINUTE);
        if (within.length >= PLUGIN_JOB_REPORTS_PER_MINUTE) {
            this.recent.set(pluginId, within);
            return { ok: false, retryAfterSeconds: Math.max(1, Math.ceil((within[0]! + MINUTE - now) / 1000)) };
        }
        within.push(now);
        this.recent.set(pluginId, within);
        return { ok: true };
    }

    /** One report on `job`, already checked by the route; `reason` already masked. */
    async report(
        pluginId: string,
        job: string,
        outcome: PluginJobOutcome,
        everySeconds: number,
    ): Promise<PluginJobReportResult> {
        const now = this.now();
        const allowed = this.allow(pluginId, now);
        if (!allowed.ok) {
            return {
                ok: false,
                status: 429,
                code: 'plugins.job_reports_limited',
                error: `Too many job reports: at most ${PLUGIN_JOB_REPORTS_PER_MINUTE} a minute.`,
                params: { max: PLUGIN_JOB_REPORTS_PER_MINUTE },
                retryAfterSeconds: allowed.retryAfterSeconds,
            };
        }
        return transaction(this.db, 'plugin job report', (): PluginJobReportResult => {
            const before = this.rows.get(pluginId, job);
            if (!before && this.rows.count(pluginId) >= PLUGIN_JOBS_MAX) {
                return {
                    ok: false,
                    status: 409,
                    code: 'plugins.jobs_limit',
                    error: `A plugin reports on at most ${PLUGIN_JOBS_MAX} jobs; retire one first.`,
                    params: { max: PLUGIN_JOBS_MAX },
                };
            }
            const record: PluginJobRecord = outcome.ok
                ? {
                      job,
                      everySeconds,
                      lastReportAt: now,
                      lastSuccessAt: now,
                      lastFailureAt: before?.lastFailureAt ?? null,
                      streak: 0,
                      failingSince: null,
                      code: null,
                      reason: null,
                  }
                : {
                      job,
                      everySeconds,
                      lastReportAt: now,
                      lastSuccessAt: before?.lastSuccessAt ?? null,
                      lastFailureAt: now,
                      streak: (before?.streak ?? 0) + 1,
                      failingSince: before?.failingSince ?? now,
                      code: outcome.code,
                      reason: outcome.reason ?? null,
                  };
            this.rows.put(pluginId, record);
            return { ok: true };
        });
    }

    /** The plugin no longer runs `job`: it is forgotten. Whether there was one. */
    async retire(pluginId: string, job: string) {
        return transaction(this.db, 'plugin job retire', () => this.rows.remove(pluginId, job) > 0);
    }

    /** Uninstalled: its jobs and notice go with it. */
    async forget(pluginId: string) {
        if (!this.ready()) {
            return;
        }
        await transaction(this.db, 'forget plugin jobs', () => this.rows.forget(pluginId)).catch(() =>
            this.hooks.log(`Plugins: forgetting ${pluginId}'s jobs failed.`),
        );
    }

    /** A plugin's jobs at `now`, by id. */
    views(pluginId: string, now = this.now()): PluginJobView[] {
        if (!this.ready()) {
            return [];
        }
        return this.rows.jobs(pluginId).map((record) => pluginJobView(record, now));
    }

    /** Whether the plugins tick should check now. */
    checkDue(now = this.now()) {
        return now - this.checkedAt >= PLUGIN_JOBS_CHECK_EVERY_MS;
    }

    /**
     * One check: jobs of plugins that are gone, and jobs stale for
     * `PLUGIN_JOB_DROP_AFTER_MS`, are forgotten; each installed plugin's
     * admins get the notice it owes (`nextPluginJobNotice`). A notice
     * that reached no admin is not recorded, so it goes again next check.
     */
    async check() {
        const now = this.now();
        this.checkedAt = now;
        if (!this.ready()) {
            return;
        }
        const installed = new Map(this.hooks.installed().map((plugin) => [plugin.id, plugin]));
        for (const pluginId of this.rows.plugins()) {
            const plugin = installed.get(pluginId);
            if (!plugin) {
                await transaction(this.db, 'forget plugin jobs', () => this.rows.forget(pluginId));
                continue;
            }
            const dropped: Array<{ job: string; lastReportAt: number }> = [];
            for (const view of this.views(pluginId, now)) {
                if (
                    view.stale &&
                    now - view.lastReportAt > pluginJobStaleAfterMs(view.everySeconds) + PLUGIN_JOB_DROP_AFTER_MS
                ) {
                    dropped.push({ job: view.job, lastReportAt: view.lastReportAt });
                }
            }
            if (dropped.length) {
                // Only as observed: a report that landed since keeps its job.
                const kept = await transaction(this.db, 'drop stale plugin jobs', () =>
                    dropped.filter(({ job, lastReportAt }) => this.rows.removeIfUnchanged(pluginId, job, lastReportAt)),
                );
                dropped.splice(0, dropped.length, ...kept);
                if (dropped.length) {
                    this.hooks.log(
                        `Plugins: ${pluginId}'s job(s) ${dropped.map(({ job }) => job).join(', ')} sent no report for over 14 days and were forgotten.`,
                    );
                }
            }
            const record = this.rows.notice(pluginId);
            const next = nextPluginJobNotice(plugin, this.views(pluginId, now), record, now);
            if (next.notice) {
                if (!this.deliver) {
                    continue;
                }
                const notice = next.notice;
                // Delivered only once it reached an admin (CB-644): handed to an
                // away admin whose channels all failed, or to nobody, it goes again.
                const delivered = await this.deliver(notice).then(
                    ({ reached }) => reached > 0,
                    () => false,
                );
                if (!delivered) {
                    this.hooks.log(
                        `Plugins: the notice about ${pluginId}'s jobs reached no admin; it is sent again with the next check.`,
                    );
                    continue;
                }
                this.hooks.log(
                    `Plugins: told admins ${pluginId}'s jobs are ${notice.kind}${notice.reminder ? ' (reminder)' : ''}.`,
                );
            }
            if (JSON.stringify(next.record) !== JSON.stringify(record)) {
                await transaction(this.db, 'plugin job notice', () => this.rows.setNotice(pluginId, next.record));
            }
        }
    }

    /** Installed plugins' jobs at `now`, for `/metrics`. */
    metrics(now = this.now()): Array<PluginJobView & { pluginId: string }> {
        if (!this.ready()) {
            return [];
        }
        return this.hooks
            .installed()
            .flatMap((plugin) => this.views(plugin.id, now).map((view) => ({ ...view, pluginId: plugin.id })));
    }
}
