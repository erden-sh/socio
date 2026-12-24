// `GET /metrics` (socio-157): off (404, as any unknown path) unless
// METRICS_TOKEN or METRICS_TOKEN_FILE is set; then only the bearer token
// reads it (401 otherwise, with nothing about the site), compared in
// constant time; the token never reaches the logs. Mounted beside
// `/healthz` by the process routes.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Hono } from 'hono';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { AppEnv } from '@socio/foundation/http/app-env';
import { loadSecretFiles } from '@socio/foundation/keys/secret-files';

import { mountProcessRoutes } from '../src/server/composition/http/index.js';
import { bearerMatches, metricsRoute, metricsToken } from '../src/server/composition/http/metrics.js';
import type { PluginJobs } from '../src/server/plugins/jobs.js';
import type { LeaderLease } from '../src/server/runtime/background.js';

import { makeTestRuntime } from './helpers/test-runtime.js';

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
    vi.restoreAllMocks();
    for (const step of cleanup.splice(0).reverse()) {
        await step();
    }
});

const TOKEN = 'metrics-test-token-0123456789abcdef';
const jobs: Pick<PluginJobs, 'metrics'> = {
    metrics: () => [
        {
            pluginId: 'lab-events',
            job: 'notion-sync',
            everySeconds: 900,
            lastReportAt: 1,
            lastSuccessAt: null,
            lastFailureAt: 1,
            streak: 3,
            failingSince: 1_000,
            code: 'unauthorized',
            reason: 'secret reason',
            state: 'failing',
            failing: true,
            stale: false,
        },
    ],
};

function served(env: Record<string, string | undefined>) {
    const app = new Hono<AppEnv>();
    metricsRoute(app, jobs, env, '9.9.9');
    return (headers: Record<string, string> = {}) => app.request('/metrics', { headers });
}

describe('/metrics', () => {
    it('is 404 while no token is set, showing nothing', async () => {
        const get = served({});
        const answer = await get({ authorization: `Bearer ${TOKEN}` });
        expect(answer.status).toBe(404);
        expect(await answer.text()).not.toMatch(/lab-events|socio_/);
    });

    it('stays off with a token shorter than 24 characters, and says so once', async () => {
        const warned: string[] = [];
        expect(metricsToken({ METRICS_TOKEN: 'short' }, (line) => warned.push(line))).toBeUndefined();
        expect(warned).toEqual(['METRICS_TOKEN is shorter than 24 characters: /metrics stays off.']);
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        expect((await served({ METRICS_TOKEN: 'short' })({ authorization: 'Bearer short' })).status).toBe(404);
    });

    it('is 401 without the right bearer token, showing nothing', async () => {
        const get = served({ METRICS_TOKEN: TOKEN });
        const cases: Record<string, string>[] = [
            {},
            { authorization: TOKEN },
            { authorization: `Bearer ${TOKEN}x` },
            { authorization: `Bearer ${TOKEN.slice(0, -1)}` },
            { authorization: `Basic ${TOKEN}` },
            { authorization: `Bearer ${TOKEN} extra` },
        ];
        for (const headers of cases) {
            const answer = await get(headers);
            expect(answer.status, JSON.stringify(headers)).toBe(401);
            expect(answer.headers.get('www-authenticate')).toBe('Bearer');
            expect(await answer.json()).toEqual({
                error: 'Send the metrics token.',
                code: 'http.metrics_token_refused',
            });
        }
    });

    it('answers the text format with the right token, labels only, never a reason or code', async () => {
        const answer = await served({ METRICS_TOKEN: TOKEN })({ authorization: `Bearer ${TOKEN}` });
        expect(answer.status).toBe(200);
        expect(answer.headers.get('content-type')).toBe('text/plain; version=0.0.4; charset=utf-8');
        expect(answer.headers.get('cache-control')).toBe('no-store');
        const text = await answer.text();
        expect(text).toContain('socio_plugin_job_failing{plugin="lab-events",plugin_job="notion-sync"} 1');
        expect(text).toContain(
            'socio_plugin_job_failing_since_timestamp_seconds{plugin="lab-events",plugin_job="notion-sync"} 1',
        );
        expect(text).toContain('socio_build_info{version="9.9.9"} 1');
        expect(text).not.toMatch(/unauthorized|secret reason/);
        // `job` is Prometheus's own label: never ours.
        expect(text).not.toMatch(/[{,]job="/);
    });

    it('compares tokens in constant time, whatever their lengths', () => {
        expect(bearerMatches(`Bearer ${TOKEN}`, TOKEN)).toBe(true);
        expect(bearerMatches(`bearer ${TOKEN}`, TOKEN)).toBe(true);
        expect(bearerMatches(undefined, TOKEN)).toBe(false);
        expect(bearerMatches('Bearer ', TOKEN)).toBe(false);
        expect(bearerMatches('Bearer a', TOKEN)).toBe(false);
    });

    it('reads the token from METRICS_TOKEN_FILE, as other secrets', () => {
        const dir = mkdtempSync(join(tmpdir(), 'socio-metrics-'));
        cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
        const file = join(dir, 'metrics_token');
        writeFileSync(file, `${TOKEN}\n`);
        const env: Record<string, string | undefined> = { METRICS_TOKEN_FILE: file };
        loadSecretFiles(env);
        expect(env.METRICS_TOKEN).toBe(TOKEN);
        expect(metricsToken(env)).toBe(TOKEN);
    });

    it('is mounted beside /healthz, and the token reaches no log', async () => {
        const lines: string[] = [];
        const keep = (...args: unknown[]) => void lines.push(args.map(String).join(' '));
        for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
            vi.spyOn(console, level).mockImplementation(keep);
        }
        const t = await makeTestRuntime({ app: {} });
        cleanup.push(() => t.dispose());
        mountProcessRoutes(t.app, t.edge, { state: 'leader' } as LeaderLease, { METRICS_TOKEN: TOKEN });
        const read = (authorization?: string) =>
            t.app.request('/metrics', { headers: authorization ? { authorization } : {} });
        expect((await read(`Bearer ${TOKEN}`)).status).toBe(200);
        expect((await read(`Bearer wrong-${TOKEN}`)).status).toBe(401);
        expect((await read()).status).toBe(401);
        expect(lines.join('\n')).not.toContain(TOKEN);
        const off = await makeTestRuntime({ app: {} });
        cleanup.push(() => off.dispose());
        mountProcessRoutes(off.app, off.edge, { state: 'leader' } as LeaderLease, {});
        expect((await off.app.request('/metrics', { headers: { authorization: `Bearer ${TOKEN}` } })).status).toBe(404);
    });
});
