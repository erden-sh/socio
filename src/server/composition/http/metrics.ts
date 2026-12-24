/**
 * `GET /metrics` (socio-157): what Prometheus scrapes from a site, in its
 * text format (0.0.4). Off unless `METRICS_TOKEN` (or `METRICS_TOKEN_FILE`)
 * is set: then 404, the same as any unknown path, so nothing about the
 * site shows. With it set, only `Authorization: Bearer <METRICS_TOKEN>`
 * reads it (compared in constant time); any other request gets 401 and
 * nothing else. The header is never logged.
 *
 * What it shows: plugins' job health (`socio_plugin_job_*`, labels
 * `plugin` and `plugin_job` only; never a reason, a code or a path) and
 * the Socio version (`socio_build_info`). The scrape adds `site`.
 * socio-173: each installed service plugin's last automatic rollback
 * (`socio_plugin_auto_rollback_last_timestamp_seconds`, absent when it had
 * none) and whether the 7-day guard turned its automatic updates off
 * (`socio_plugin_auto_update_disabled`), label `plugin` only.
 */
import { createHash, timingSafeEqual } from 'node:crypto';

import { Context } from 'effect';
import type { Hono } from 'hono';

import type { AppEnv } from '@socio/foundation/http/app-env';

import type { AppEdge } from '../../main.js';
import type { PluginJobs } from '../../plugins/jobs.js';
import { releaseData } from '../../updates/releases.js';
import { LegacyPlugins } from '../plugins.js';

/** The shortest token `/metrics` accepts; a shorter one leaves it off. */
export const METRICS_TOKEN_MIN_LENGTH = 24;

/** The token in force, or undefined (off). */
export function metricsToken(env: Record<string, string | undefined>, warn: (line: string) => void = console.warn) {
    const token = env.METRICS_TOKEN?.trim();
    if (!token) {
        return undefined;
    }
    if (token.length < METRICS_TOKEN_MIN_LENGTH) {
        warn(`METRICS_TOKEN is shorter than ${METRICS_TOKEN_MIN_LENGTH} characters: /metrics stays off.`);
        return undefined;
    }
    return token;
}

const digest = (value: string) => createHash('sha256').update(value).digest();

/** Whether `header` is `Bearer <token>`, in time that doesn't depend on where they differ. */
export function bearerMatches(header: string | undefined, token: string) {
    const match = /^Bearer[ \t]+(\S+)[ \t]*$/i.exec(header ?? '');
    // Both sides hashed to one length, so neither length nor content leaks.
    return timingSafeEqual(digest(match?.[1] ?? ''), digest(token)) && !!match;
}

/** A label value in the text format: backslash, quote and newline escaped. */
const label = (value: string) => value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');

/** The gauges, in the order they print. */
const GAUGES = [
    [
        'socio_plugin_job_failing',
        '1 while a plugin job keeps failing (3 failed reports in a row, or failing for an hour).',
    ],
    ['socio_plugin_job_stale', '1 while a plugin job has sent no report for twice its interval (at least 10 minutes).'],
    ['socio_plugin_job_failure_streak', 'Failed reports in a row; 0 after a success.'],
    [
        'socio_plugin_job_last_success_timestamp_seconds',
        'When the job last reported success, in Unix seconds; 0 if never.',
    ],
    [
        'socio_plugin_job_failing_since_timestamp_seconds',
        'When the current run of failures began, in Unix seconds, while the job is failing; 0 otherwise.',
    ],
] as const;

const seconds = (ms: number | null) => (ms === null ? 0 : Math.floor(ms / 1000));

/** socio-173: what `/metrics` shows of plugins' automatic rollbacks (`PluginService.rollbackMetrics`). */
export interface RollbackMetricsSource {
    rollbackMetrics(): Array<{ pluginId: string; lastAutoRollbackAt?: number; autoUpdateStopped: boolean }>;
}

function rollbackLines(source: RollbackMetricsSource | undefined) {
    if (!source) {
        return [];
    }
    const views = source.rollbackMetrics();
    const last = 'socio_plugin_auto_rollback_last_timestamp_seconds';
    const disabled = 'socio_plugin_auto_update_disabled';
    return [
        `# HELP ${last} When the plugin was last rolled back automatically, in Unix seconds; absent if never.`,
        `# TYPE ${last} gauge`,
        ...views.flatMap((view) =>
            view.lastAutoRollbackAt === undefined
                ? []
                : [`${last}{plugin="${label(view.pluginId)}"} ${seconds(view.lastAutoRollbackAt)}`],
        ),
        `# HELP ${disabled} 1 while Install updates automatically is off because the plugin was rolled back automatically twice within 7 days.`,
        `# TYPE ${disabled} gauge`,
        ...views.map((view) => `${disabled}{plugin="${label(view.pluginId)}"} ${Number(view.autoUpdateStopped)}`),
    ];
}

/** The whole exposition, from the plugins' jobs at `now` and the running version. */
export function renderMetrics(
    jobs: Pick<PluginJobs, 'metrics'>,
    version: string,
    now = Date.now(),
    rollbacks?: RollbackMetricsSource,
) {
    const views = jobs.metrics(now);
    const lines: string[] = [];
    for (const [name, help] of GAUGES) {
        lines.push(`# HELP ${name} ${help}`, `# TYPE ${name} gauge`);
        for (const view of views) {
            const value =
                name === 'socio_plugin_job_failing'
                    ? Number(view.failing)
                    : name === 'socio_plugin_job_stale'
                      ? Number(view.stale)
                      : name === 'socio_plugin_job_failure_streak'
                        ? view.streak
                        : name === 'socio_plugin_job_last_success_timestamp_seconds'
                          ? seconds(view.lastSuccessAt)
                          : view.failing
                            ? seconds(view.failingSince)
                            : 0;
            lines.push(`${name}{plugin="${label(view.pluginId)}",plugin_job="${label(view.job)}"} ${value}`);
        }
    }
    lines.push(...rollbackLines(rollbacks));
    lines.push(
        '# HELP socio_build_info The running Socio version.',
        '# TYPE socio_build_info gauge',
        `socio_build_info{version="${label(version)}"} 1`,
    );
    return `${lines.join('\n')}\n`;
}

/** `GET /metrics` over `jobs`, with the token `env` holds (or off). */
export function metricsRoute(
    app: Hono<AppEnv>,
    jobs: Pick<PluginJobs, 'metrics'>,
    env: Record<string, string | undefined>,
    version = releaseData().version,
    rollbacks?: RollbackMetricsSource,
) {
    const token = metricsToken(env);
    app.get('/metrics', function metrics(c) {
        c.header('Cache-Control', 'no-store');
        if (!token) {
            return c.json({ error: 'Not found.', code: 'api.not_found' }, 404);
        }
        if (!bearerMatches(c.req.header('authorization'), token)) {
            c.header('WWW-Authenticate', 'Bearer');
            return c.json({ error: 'Send the metrics token.', code: 'http.metrics_token_refused' }, 401);
        }
        return c.body(renderMetrics(jobs, version, Date.now(), rollbacks), 200, {
            'content-type': 'text/plain; version=0.0.4; charset=utf-8',
        });
    });
}

/** `GET /metrics`, beside `/healthz` (index.ts `mountProcessRoutes`). */
export function mountMetrics(app: Hono<AppEnv>, edge: AppEdge, env: Record<string, string | undefined> = process.env) {
    const plugins = Context.get(edge.services, LegacyPlugins);
    metricsRoute(app, plugins.jobs, env, undefined, plugins);
}

/** The step, as index.ts mounts it. */
export const metricsRoutes = { metrics: mountMetrics };
