// Plugin job health (socio-157): the states a job's reports leave it in
// (pending, failing, stale), the 16-job cap and the per-plugin rate
// limit, reason masking, the admins' notices (first, daily, recovered, no
// flapping, sent again when no admin was reached), the migration, and
// what `/metrics` shows.
import { DatabaseSync } from 'node:sqlite';

import { afterEach, describe, expect, it } from 'vitest';

import {
    PLUGIN_JOB_DROP_AFTER_MS,
    PLUGIN_JOB_REPORTS_PER_MINUTE,
    PLUGIN_JOBS_MAX,
    pluginJobView,
    type PluginJobRecord,
} from '@socio/shared/plugins/plugin-jobs';

import { renderMetrics } from '../src/server/composition/http/metrics.js';
import { maskJobReason, PluginJobs, type PluginJobNotice } from '../src/server/plugins/jobs.js';
import { pluginsSchema } from '../src/server/plugins/migrations.js';

import { testDatabase } from './helpers/test-database.js';

const cleanup: (() => unknown)[] = [];
afterEach(() => {
    for (const step of cleanup.splice(0).reverse()) {
        step();
    }
});

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const T0 = Date.UTC(2026, 11, 24, 6, 0);
const FAIL = { ok: false, code: 'unauthorized', reason: 'Notion said no.' } as const;

function setup(installed = [{ id: 'lab-events', name: 'Lab events' }]) {
    const db = testDatabase();
    cleanup.push(() => db.close());
    const clock = { now: T0 };
    const lines: string[] = [];
    const sent: PluginJobNotice[] = [];
    const delivery = { sent: 2, failed: 0, reached: 2 };
    const jobs = new PluginJobs(db, { installed: () => installed, log: (line) => lines.push(line) }, () => clock.now);
    jobs.useNotices(async (notice) => {
        if (delivery.reached > 0) {
            sent.push(notice);
        }
        return { ...delivery };
    });
    /** Moves the clock, then runs one check. */
    const checkAt = async (at: number) => {
        clock.now = at;
        await jobs.check();
    };
    const report = async (at: number, outcome: Parameters<PluginJobs['report']>[2], job = 'notion-sync') => {
        clock.now = at;
        return jobs.report('lab-events', job, outcome, 900);
    };
    const state = (job = 'notion-sync') => jobs.views('lab-events').find((view) => view.job === job)?.state;
    return { db, jobs, clock, lines, sent, delivery, checkAt, report, state };
}

const record = (patch: Partial<PluginJobRecord>): PluginJobRecord => ({
    job: 'sync',
    everySeconds: 900,
    lastReportAt: T0,
    lastSuccessAt: T0,
    lastFailureAt: null,
    streak: 0,
    failingSince: null,
    code: null,
    reason: null,
    ...patch,
});

describe('a job’s state', () => {
    it('is pending after one or two failures, failing at the third', async () => {
        const f = setup();
        await f.report(T0, { ok: true });
        expect(f.state()).toBe('ok');
        await f.report(T0 + 15 * MINUTE, FAIL);
        expect(f.state()).toBe('pending');
        await f.report(T0 + 30 * MINUTE, FAIL);
        expect(f.state()).toBe('pending');
        await f.report(T0 + 45 * MINUTE, FAIL);
        expect(f.state()).toBe('failing');
        expect(f.jobs.views('lab-events')[0]).toMatchObject({
            streak: 3,
            failingSince: T0 + 15 * MINUTE,
            lastSuccessAt: T0,
            code: 'unauthorized',
            reason: 'Notion said no.',
        });
        await f.report(T0 + HOUR, { ok: true });
        expect(f.jobs.views('lab-events')[0]).toMatchObject({
            state: 'ok',
            streak: 0,
            failingSince: null,
            code: null,
            reason: null,
            lastFailureAt: T0 + 45 * MINUTE,
        });
    });

    it('is failing an hour after a single failure, with no other report', () => {
        const once = record({ streak: 1, failingSince: T0, lastFailureAt: T0, everySeconds: 86_400 });
        expect(pluginJobView(once, T0 + HOUR - 1).state).toBe('pending');
        expect(pluginJobView(once, T0 + HOUR)).toMatchObject({ state: 'failing', failing: true });
    });

    it('is stale after twice its interval without a report, never sooner than 10 minutes', () => {
        const job = record({ everySeconds: 900 });
        expect(pluginJobView(job, T0 + 30 * MINUTE).stale).toBe(false);
        expect(pluginJobView(job, T0 + 30 * MINUTE + 1)).toMatchObject({ state: 'stale', stale: true });
        const quick = record({ everySeconds: 60 });
        expect(pluginJobView(quick, T0 + 10 * MINUTE).stale).toBe(false);
        expect(pluginJobView(quick, T0 + 10 * MINUTE + 1).stale).toBe(true);
        // Failing, then silent: both, shown as stale.
        const both = pluginJobView(record({ streak: 3, failingSince: T0 }), T0 + DAY);
        expect(both).toMatchObject({ state: 'stale', failing: true, stale: true });
    });
});

describe('limits', () => {
    it('refuses a 17th job, and takes reports on the 16 it has', async () => {
        const f = setup();
        for (let i = 0; i < PLUGIN_JOBS_MAX; i++) {
            expect(await f.report(T0 + i * 1000, { ok: true }, `job-${i}`)).toEqual({ ok: true });
        }
        expect(await f.report(T0 + 20_000, { ok: true }, 'job-16')).toEqual({
            ok: false,
            status: 409,
            code: 'plugins.jobs_limit',
            error: 'A plugin reports on at most 16 jobs; retire one first.',
            params: { max: 16 },
        });
        expect(await f.report(T0 + 21_000, FAIL, 'job-3')).toEqual({ ok: true });
        expect(await f.jobs.retire('lab-events', 'job-3')).toBe(true);
        expect(await f.report(T0 + 22_000, { ok: true }, 'job-16')).toEqual({ ok: true });
        expect(f.jobs.views('lab-events')).toHaveLength(16);
    });

    it('takes 60 reports a minute per plugin, then says when to try again', async () => {
        const f = setup([
            { id: 'lab-events', name: 'Lab events' },
            { id: 'other', name: 'Other' },
        ]);
        for (let i = 0; i < PLUGIN_JOB_REPORTS_PER_MINUTE; i++) {
            expect((await f.report(T0 + i * 100, { ok: true })).ok).toBe(true);
        }
        const refused = await f.report(T0 + 10_000, { ok: true });
        expect(refused).toMatchObject({ ok: false, status: 429, code: 'plugins.job_reports_limited' });
        expect(refused.ok === false && refused.status === 429 && refused.retryAfterSeconds).toBe(50);
        // Another plugin has its own minute.
        expect(await f.jobs.report('other', 'sync', { ok: true }, 900)).toEqual({ ok: true });
        // A minute after the first, one more goes.
        expect((await f.report(T0 + MINUTE, { ok: true })).ok).toBe(true);
    });
});

describe('masking a reason', () => {
    it('keeps plain words and masks credentials, URLs, emails, paths and tokens', () => {
        expect(maskJobReason('Notion answered 401 unauthorized')).toBe('Notion answered 401 unauthorized');
        expect(maskJobReason('GET https://ada:pw@api.example.com/v1/pages?token=abc failed')).toBe(
            'GET api.example.com failed',
        );
        expect(maskJobReason('Authorization: Bearer abc.def-123 refused')).toBe(
            'Authorization: Bearer [redacted] refused',
        );
        expect(maskJobReason('login failed for ada@example.com')).toBe('login failed for [email]');
        expect(maskJobReason('cannot open /home/ada/.config/lab/state.json (EACCES)')).toBe(
            'cannot open [path] (EACCES)',
        );
        expect(maskJobReason('read C:\\Users\\ada\\key.txt')).toBe('read [path]');
        expect(maskJobReason('password=hunter2 api_key: "x y"')).not.toMatch(/hunter2|x y/);
        expect(maskJobReason('key ntn_4f7a9b2c1d0e8f7a6b5c4d3e2f1a0b9c rejected')).toBe('key [redacted] rejected');
        expect(maskJobReason('sk-abcdefghijklmnopqrstuvwxyz012345')).toBe('[redacted]');
        // Words that only look long stay.
        expect(maskJobReason('internationalization-is-hard-to-spell')).toBe('internationalization-is-hard-to-spell');
    });

    it('turns control characters into spaces, trims, and cuts to 200 characters', () => {
        expect(maskJobReason('line one\nline\u0000two\t ')).toBe('line one line two');
        const long = maskJobReason('word '.repeat(100))!;
        expect(long.length).toBe(200);
        expect(long.endsWith('…')).toBe(true);
        expect(maskJobReason('   ')).toBeUndefined();
        expect(maskJobReason(42)).toBeUndefined();
    });

    it('stays fast on a long hostile line', () => {
        const started = performance.now();
        maskJobReason(`${'a1'.repeat(5000)} ${'/x'.repeat(5000)} ${'@a.'.repeat(5000)}`);
        expect(performance.now() - started).toBeLessThan(200);
    });
});

describe('the admins’ notices', () => {
    /** Three failures in a row from `at`, 15 minutes apart. */
    const failThrice = async (f: ReturnType<typeof setup>, at: number) => {
        for (let i = 0; i < 3; i++) {
            await f.report(at + i * 15 * MINUTE, FAIL);
        }
    };

    it('tells them on the first failing check, daily while it lasts, and once when it works again', async () => {
        const f = setup();
        await f.report(T0, FAIL);
        await f.checkAt(T0 + MINUTE);
        expect(f.sent).toEqual([]);
        await failThrice(f, T0 + 15 * MINUTE);
        await f.checkAt(T0 + 46 * MINUTE);
        expect(f.sent).toMatchObject([
            {
                id: 'lab-events',
                kind: 'failing',
                reminder: false,
                title: 'Plugin job failing: Lab events',
                message:
                    'Lab events’s job notion-sync (unauthorized) keeps failing. Open the plugin’s page for the reason. The plugin keeps running.',
                path: '/settings/plugins/lab-events',
            },
        ]);
        // No reason in what leaves Socio: the code only.
        expect(JSON.stringify(f.sent)).not.toContain('Notion said no');
        // Still failing an hour later: nothing new.
        await f.report(T0 + 2 * HOUR, FAIL);
        await f.checkAt(T0 + 2 * HOUR);
        expect(f.sent).toHaveLength(1);
        // A day after the first notice: the reminder.
        await f.report(T0 + DAY + 46 * MINUTE, FAIL);
        await f.checkAt(T0 + DAY + 46 * MINUTE);
        expect(f.sent.map((notice) => [notice.kind, notice.reminder, notice.title])).toEqual([
            ['failing', false, 'Plugin job failing: Lab events'],
            ['failing', true, 'Plugin job still failing: Lab events'],
        ]);
        await f.report(T0 + DAY + HOUR, { ok: true });
        await f.checkAt(T0 + DAY + HOUR);
        expect(f.sent.at(-1)).toMatchObject({
            kind: 'recovered',
            title: 'Plugin jobs working again: Lab events',
            message: 'Every job of Lab events reports success again.',
        });
        await f.checkAt(T0 + DAY + 2 * HOUR);
        expect(f.sent).toHaveLength(3);
    });

    it('stays quiet when a job flaps within a day of the last notice, then reminds a day after it', async () => {
        const f = setup();
        await failThrice(f, T0);
        await f.checkAt(T0 + 31 * MINUTE);
        expect(f.sent.map((notice) => notice.kind)).toEqual(['failing']);
        // Recovers: told once.
        await f.report(T0 + HOUR, { ok: true });
        await f.checkAt(T0 + HOUR);
        expect(f.sent.map((notice) => notice.kind)).toEqual(['failing', 'recovered']);
        // Fails and recovers again, twice, within the day: no notices.
        for (const start of [T0 + 2 * HOUR, T0 + 6 * HOUR]) {
            await failThrice(f, start);
            await f.checkAt(start + 31 * MINUTE);
            await f.report(start + HOUR, { ok: true });
            await f.checkAt(start + HOUR);
        }
        expect(f.sent.map((notice) => notice.kind)).toEqual(['failing', 'recovered']);
        // Failing again, past a day since the first notice: a first notice, not a reminder.
        await failThrice(f, T0 + 23 * HOUR);
        await f.checkAt(T0 + 23 * HOUR + 31 * MINUTE);
        expect(f.sent).toHaveLength(2);
        await f.report(T0 + DAY + 31 * MINUTE, FAIL);
        await f.checkAt(T0 + DAY + 31 * MINUTE);
        expect(f.sent.map((notice) => [notice.kind, notice.reminder])).toEqual([
            ['failing', false],
            ['recovered', false],
            ['failing', false],
        ]);
    });

    it('tells of a job that stopped reporting, and of failing and stale jobs together', async () => {
        const f = setup();
        await f.report(T0, { ok: true }, 'notion-sync');
        await f.report(T0, { ok: true }, 'highlevel-sync');
        await f.checkAt(T0 + 31 * MINUTE);
        expect(f.sent).toMatchObject([
            {
                kind: 'stale',
                title: 'Plugin job not running: Lab events',
                message:
                    '2 jobs of Lab events haven’t reported for more than two of their intervals: highlevel-sync, notion-sync. They may have stopped running.',
            },
        ]);
        const g = setup();
        await g.report(T0, { ok: true }, 'highlevel-sync');
        await failThrice(g, T0 + 20 * MINUTE);
        await g.checkAt(T0 + 51 * MINUTE);
        expect(g.sent).toMatchObject([
            {
                kind: 'both',
                title: 'Plugin job failing: Lab events',
                message:
                    'Lab events has jobs that keep failing (notion-sync (unauthorized)) and jobs that stopped reporting (highlevel-sync). Open the plugin’s page for the details.',
            },
        ]);
    });

    it('sends a notice that reached no admin again with the next check', async () => {
        const f = setup();
        await failThrice(f, T0);
        // Failed outright; handed to an away admin whose channels all failed; no admin at all.
        const misses = [
            { sent: 0, failed: 2, reached: 0 },
            { sent: 1, failed: 0, reached: 0 },
            { sent: 0, failed: 0, reached: 0 },
        ];
        for (const [i, miss] of misses.entries()) {
            Object.assign(f.delivery, miss);
            await f.checkAt(T0 + (31 + i) * MINUTE);
            expect(f.sent).toEqual([]);
            expect(f.lines.at(-1)).toContain('reached no admin');
        }
        Object.assign(f.delivery, { sent: 2, failed: 0, reached: 1 });
        await f.checkAt(T0 + 40 * MINUTE);
        expect(f.sent.map((notice) => notice.kind)).toEqual(['failing']);
    });

    it('tells of recovery only once every job’s last report succeeded', async () => {
        const f = setup();
        await f.report(T0, { ok: true });
        await f.checkAt(T0 + 31 * MINUTE);
        expect(f.sent.map((notice) => notice.kind)).toEqual(['stale']);
        // Back from silence with a failure: pending, not recovered.
        await f.report(T0 + HOUR, FAIL);
        await f.checkAt(T0 + HOUR);
        expect(f.state()).toBe('pending');
        expect(f.sent.map((notice) => notice.kind)).toEqual(['stale']);
        // Failing now, within the day: still open, no new notice.
        await f.report(T0 + HOUR + 15 * MINUTE, FAIL);
        await f.report(T0 + HOUR + 30 * MINUTE, FAIL);
        await f.checkAt(T0 + HOUR + 30 * MINUTE);
        expect(f.sent.map((notice) => notice.kind)).toEqual(['stale']);
        // A day after the stale notice, still failing: the reminder says so.
        await f.report(T0 + DAY + 31 * MINUTE, FAIL);
        await f.checkAt(T0 + DAY + 31 * MINUTE);
        expect(f.sent.map((notice) => [notice.kind, notice.reminder])).toEqual([
            ['stale', false],
            ['failing', true],
        ]);
        await f.report(T0 + DAY + HOUR, { ok: true });
        await f.checkAt(T0 + DAY + HOUR);
        expect(f.sent.map((notice) => notice.kind)).toEqual(['stale', 'failing', 'recovered']);
    });

    it('keeps a job whose report landed after the check saw it stale', async () => {
        const f = setup();
        await f.report(T0, { ok: true });
        const late = T0 + 30 * MINUTE + PLUGIN_JOB_DROP_AFTER_MS + 1;
        // What the check read, before a fresh report committed.
        const seen = f.jobs.views('lab-events', late);
        await f.report(late, { ok: true });
        const views = f.jobs.views.bind(f.jobs);
        let first = true;
        f.jobs.views = (id: string, at?: number) => (first ? ((first = false), seen) : views(id, at));
        await f.checkAt(late);
        expect(f.jobs.views('lab-events')).toMatchObject([{ job: 'notion-sync', lastReportAt: late, state: 'ok' }]);
        expect(f.lines.some((line) => line.includes('were forgotten'))).toBe(false);
    });

    it('checks every five minutes, and forgets jobs of plugins that are gone or silent for 14 days', async () => {
        const installed = [{ id: 'lab-events', name: 'Lab events' }];
        const f = setup(installed);
        await f.report(T0, { ok: true }, 'notion-sync');
        await f.jobs.report('gone', 'sync', { ok: true }, 900);
        await f.checkAt(T0);
        expect(f.jobs.checkDue(T0 + 4 * MINUTE)).toBe(false);
        expect(f.jobs.checkDue(T0 + 5 * MINUTE)).toBe(true);
        expect(f.db.prepare("SELECT COUNT(*) AS n FROM plugin_jobs WHERE pluginId='gone'").get()).toEqual({ n: 0 });
        await f.checkAt(T0 + 30 * MINUTE + PLUGIN_JOB_DROP_AFTER_MS + 1);
        expect(f.jobs.views('lab-events')).toEqual([]);
        expect(f.lines.some((line) => line.includes('notion-sync sent no report for over 14 days'))).toBe(true);
    });

    it('forgets a plugin’s jobs and notice when it is uninstalled', async () => {
        const f = setup();
        await failThrice(f, T0);
        await f.checkAt(T0 + 31 * MINUTE);
        await f.jobs.forget('lab-events');
        expect(f.db.prepare('SELECT COUNT(*) AS n FROM plugin_jobs').get()).toEqual({ n: 0 });
        expect(f.db.prepare('SELECT COUNT(*) AS n FROM plugin_job_notices').get()).toEqual({ n: 0 });
    });
});

describe('/metrics’ text', () => {
    it('shows installed plugins’ jobs by plugin and plugin_job, with no reason or code', async () => {
        const f = setup();
        await f.report(T0, { ok: true }, 'highlevel-sync');
        await f.report(T0 + MINUTE, FAIL, 'notion-sync');
        await f.report(T0 + 2 * MINUTE, FAIL, 'notion-sync');
        await f.report(T0 + 3 * MINUTE, FAIL, 'notion-sync');
        await f.jobs.report('gone', 'sync', { ok: true }, 900);
        const text = renderMetrics(f.jobs, '0.74.0', T0 + 4 * MINUTE);
        const samples = text.split('\n').filter((line) => line && !line.startsWith('#'));
        expect(samples).toEqual([
            'socio_plugin_job_failing{plugin="lab-events",plugin_job="highlevel-sync"} 0',
            'socio_plugin_job_failing{plugin="lab-events",plugin_job="notion-sync"} 1',
            'socio_plugin_job_stale{plugin="lab-events",plugin_job="highlevel-sync"} 0',
            'socio_plugin_job_stale{plugin="lab-events",plugin_job="notion-sync"} 0',
            'socio_plugin_job_failure_streak{plugin="lab-events",plugin_job="highlevel-sync"} 0',
            'socio_plugin_job_failure_streak{plugin="lab-events",plugin_job="notion-sync"} 3',
            `socio_plugin_job_last_success_timestamp_seconds{plugin="lab-events",plugin_job="highlevel-sync"} ${T0 / 1000}`,
            'socio_plugin_job_last_success_timestamp_seconds{plugin="lab-events",plugin_job="notion-sync"} 0',
            'socio_plugin_job_failing_since_timestamp_seconds{plugin="lab-events",plugin_job="highlevel-sync"} 0',
            `socio_plugin_job_failing_since_timestamp_seconds{plugin="lab-events",plugin_job="notion-sync"} ${(T0 + MINUTE) / 1000}`,
            'socio_build_info{version="0.74.0"} 1',
        ]);
        expect(text).toContain('# TYPE socio_plugin_job_failing gauge');
        expect(text).not.toMatch(/unauthorized|Notion said no|gone/);
    });
});

it('adds only the plugin_jobs and plugin_job_notices tables', () => {
    const migrations = pluginsSchema.migrations ?? [];
    const at = migrations.findIndex((migration) => migration.version === 8);
    expect(migrations[at]).toMatchObject({ version: 8, phase: 'expand' });
    const db = new DatabaseSync(':memory:');
    cleanup.push(() => db.close());
    const names = () =>
        (
            db.prepare("SELECT name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY name").all() as {
                name: string;
            }[]
        ).map((row) => row.name);
    for (const migration of migrations.slice(0, at)) {
        db.exec(migration.up as string);
    }
    const before = names();
    db.exec(migrations[at]!.up as string);
    expect(names().filter((name) => !before.includes(name))).toEqual(['plugin_job_notices', 'plugin_jobs']);
    expect(before.filter((name) => !names().includes(name))).toEqual([]);
});
