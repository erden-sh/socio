import type { DatabaseSync } from 'node:sqlite';

import type { PluginJobRecord } from '@socio/shared/plugins/plugin-jobs';

/** Where the admins' notice about one plugin's jobs stands. */
export interface PluginJobNoticeRecord {
    /** A problem is open: some job is failing or stale. */
    open: boolean;
    /** That problem was announced by a notice (a flap within a day of the last one is not). */
    announced: boolean;
    /** When the last failing or stale notice was delivered. */
    noticedAt: number | null;
}

interface JobRow {
    job: string;
    everySeconds: number;
    lastReportAt: number;
    lastSuccessAt: number | null;
    lastFailureAt: number | null;
    streak: number;
    failingSince: number | null;
    code: string | null;
    reason: string | null;
}

const COLUMNS = 'job, everySeconds, lastReportAt, lastSuccessAt, lastFailureAt, streak, failingSince, code, reason';

/**
 * Plugin job health (plugins migration 8, socio-157): `plugin_jobs`, each
 * plugin's jobs as their last reports left them, and `plugin_job_notices`,
 * where each plugin's admin notice stands. Writes run inside the caller's
 * `transaction()`.
 */
export class SqlitePluginJobs {
    constructor(private db: DatabaseSync) {}

    exists() {
        return !!this.db
            .prepare("SELECT 1 AS n FROM sqlite_master WHERE type='table' AND name='plugin_job_notices'")
            .get();
    }

    jobs(pluginId: string): PluginJobRecord[] {
        const rows = this.db
            .prepare(`SELECT ${COLUMNS} FROM plugin_jobs WHERE pluginId=? ORDER BY job`)
            .all(pluginId) as unknown as JobRow[];
        return rows.map((row) => ({ ...row }));
    }

    /** Every plugin with a job or a notice record. */
    plugins(): string[] {
        return (
            this.db
                .prepare('SELECT pluginId FROM plugin_jobs UNION SELECT pluginId FROM plugin_job_notices ORDER BY 1')
                .all() as Array<{ pluginId: string }>
        ).map((row) => row.pluginId);
    }

    get(pluginId: string, job: string): PluginJobRecord | undefined {
        const row = this.db
            .prepare(`SELECT ${COLUMNS} FROM plugin_jobs WHERE pluginId=? AND job=?`)
            .get(pluginId, job) as unknown as JobRow | undefined;
        return row ? { ...row } : undefined;
    }

    count(pluginId: string) {
        return (
            this.db.prepare('SELECT COUNT(*) AS n FROM plugin_jobs WHERE pluginId=?').get(pluginId) as { n: number }
        ).n;
    }

    put(pluginId: string, record: PluginJobRecord) {
        this.db
            .prepare(
                `INSERT INTO plugin_jobs(pluginId, ${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(pluginId, job) DO UPDATE SET everySeconds=excluded.everySeconds, lastReportAt=excluded.lastReportAt, lastSuccessAt=excluded.lastSuccessAt, lastFailureAt=excluded.lastFailureAt, streak=excluded.streak, failingSince=excluded.failingSince, code=excluded.code, reason=excluded.reason`,
            )
            .run(
                pluginId,
                record.job,
                record.everySeconds,
                record.lastReportAt,
                record.lastSuccessAt,
                record.lastFailureAt,
                record.streak,
                record.failingSince,
                record.code,
                record.reason,
            );
    }

    /** Removes `job` only if its last report is still the one at `lastReportAt`. Whether it did. */
    removeIfUnchanged(pluginId: string, job: string, lastReportAt: number) {
        return (
            Number(
                this.db
                    .prepare('DELETE FROM plugin_jobs WHERE pluginId=? AND job=? AND lastReportAt=?')
                    .run(pluginId, job, lastReportAt).changes,
            ) > 0
        );
    }

    remove(pluginId: string, job: string) {
        return Number(this.db.prepare('DELETE FROM plugin_jobs WHERE pluginId=? AND job=?').run(pluginId, job).changes);
    }

    notice(pluginId: string): PluginJobNoticeRecord {
        const row = this.db
            .prepare('SELECT open, announced, noticedAt FROM plugin_job_notices WHERE pluginId=?')
            .get(pluginId) as { open: number; announced: number; noticedAt: number | null } | undefined;
        return { open: !!row?.open, announced: !!row?.announced, noticedAt: row?.noticedAt ?? null };
    }

    setNotice(pluginId: string, record: PluginJobNoticeRecord) {
        this.db
            .prepare(
                'INSERT INTO plugin_job_notices VALUES (?, ?, ?, ?) ON CONFLICT(pluginId) DO UPDATE SET open=excluded.open, announced=excluded.announced, noticedAt=excluded.noticedAt',
            )
            .run(pluginId, record.open ? 1 : 0, record.announced ? 1 : 0, record.noticedAt);
    }

    /** Uninstalled: its jobs and its notice go with it. */
    forget(pluginId: string) {
        this.db.prepare('DELETE FROM plugin_jobs WHERE pluginId=?').run(pluginId);
        this.db.prepare('DELETE FROM plugin_job_notices WHERE pluginId=?').run(pluginId);
    }
}
