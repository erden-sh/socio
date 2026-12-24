/**
 * Plugin job health (socio-157): what a service plugin reports about its
 * own scheduled work (`socio.jobs.report`), and the state Socio reads from
 * it. Pure: the server's store, notices and `/metrics`, and the plugin's
 * page all read these.
 *
 * - **Failing:** failed reports in a row, once there are
 *   `PLUGIN_JOB_FAILING_STREAK` of them or the first is
 *   `PLUGIN_JOB_FAILING_AFTER_MS` old, whichever comes first.
 * - **Pending:** one or two failures, under an hour: shown on the
 *   plugin's page only.
 * - **Stale:** no report for twice the interval the job last declared,
 *   at least `PLUGIN_JOB_STALE_MIN_MS`: the job may have stopped running.
 *   A job can be failing and stale at once (it failed, then stopped).
 */

/** A job's id: lowercase letters, digits and dashes, at most 40. */
export const PLUGIN_JOB_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
/** A failure's machine code, such as `unauthorized`: shown in notices and on the plugin's page. */
export const PLUGIN_JOB_CODE = /^[a-z0-9_.-]{1,40}$/;
/** The longest reason kept, after masking. */
export const PLUGIN_JOB_REASON_MAX = 200;
/** Jobs one plugin may report on; a new job past this is refused. */
export const PLUGIN_JOBS_MAX = 16;
/** The interval a report may declare, in seconds: a minute to a week. */
export const PLUGIN_JOB_EVERY_MIN_SECONDS = 60;
export const PLUGIN_JOB_EVERY_MAX_SECONDS = 7 * 24 * 3600;
/** Failed reports in a row that make a job failing. */
export const PLUGIN_JOB_FAILING_STREAK = 3;
/** How long a run of failures lasts before the job is failing, however few. */
export const PLUGIN_JOB_FAILING_AFTER_MS = 3_600_000;
/** The shortest silence that makes a job stale. */
export const PLUGIN_JOB_STALE_MIN_MS = 10 * 60_000;
/** A stale job is forgotten this long after it went stale. */
export const PLUGIN_JOB_DROP_AFTER_MS = 14 * 24 * 3_600_000;
/** Reports one plugin may send in a minute, across its jobs. */
export const PLUGIN_JOB_REPORTS_PER_MINUTE = 60;

/** A job's state, as its page shows it. */
export type PluginJobState = 'ok' | 'pending' | 'failing' | 'stale';

/** What Socio keeps of one job. */
export interface PluginJobRecord {
    job: string;
    /** The interval its last report declared. */
    everySeconds: number;
    lastReportAt: number;
    lastSuccessAt: number | null;
    lastFailureAt: number | null;
    /** Failed reports in a row; 0 after a success. */
    streak: number;
    /** The first failure of the current run; null when the last report succeeded. */
    failingSince: number | null;
    /** The last failure's code and masked reason, while it keeps failing. */
    code: string | null;
    reason: string | null;
}

/** A job as the plugin's page and the notices read it. */
export interface PluginJobView extends PluginJobRecord {
    state: PluginJobState;
    failing: boolean;
    stale: boolean;
}

/** How long without a report makes a job stale. */
export const pluginJobStaleAfterMs = (everySeconds: number) =>
    Math.max(2 * everySeconds * 1000, PLUGIN_JOB_STALE_MIN_MS);

/** The state of `record` at `now`. */
export function pluginJobView(record: PluginJobRecord, now: number): PluginJobView {
    const failing =
        record.streak > 0 &&
        (record.streak >= PLUGIN_JOB_FAILING_STREAK ||
            (record.failingSince !== null && now - record.failingSince >= PLUGIN_JOB_FAILING_AFTER_MS));
    const stale = now - record.lastReportAt > pluginJobStaleAfterMs(record.everySeconds);
    const state: PluginJobState = stale ? 'stale' : failing ? 'failing' : record.streak > 0 ? 'pending' : 'ok';
    return { ...record, state, failing, stale };
}
